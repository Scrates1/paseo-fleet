import type { ValidatedPublishOptions, PublishLayers } from "./hub-types.ts";
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { normalizeAppendSystemPrompt, type ExtendsConfig } from "../shared/contracts.ts";
import { writeTextFileAtomicSync } from "./atomic-fs.ts";
import type { UpstreamMirrorResult } from "./hub-types.ts";
import {
  SKILL_DIR_RE,
  assertDirNotSymlink,
  collectOptionalSkills,
  normalizeSkillMd,
  extractReferencedSkillsFromPrompt,
  writeSkillFilesFromMemory,
  removeSkillDirSafe,
} from "./hub-files.ts";
import { KitWriteError } from "./hub-write-error.ts";

function materializeInheritedSkills({
  prevExtends,
  nextExtends,
  materializeOnDisconnect,
  prevUpstreamResult,
  prevDisabledSkills,
  skillsRoot,
  preservedSkillTargets,
}: {
  prevExtends: ExtendsConfig | null;
  nextExtends: ExtendsConfig | null;
  materializeOnDisconnect: boolean | undefined;
  prevUpstreamResult: UpstreamMirrorResult | null;
  prevDisabledSkills: string[];
  skillsRoot: string;
  preservedSkillTargets: string[] | undefined;
}) {
  if (prevExtends !== null && nextExtends === null && materializeOnDisconnect && prevUpstreamResult) {
    const prevDisabledSet = new Set(prevDisabledSkills);
    for (const skillName of prevUpstreamResult.layer.skills) {
      if (!prevDisabledSet.has(skillName) && !existsSync(join(skillsRoot, skillName))) {
        writeSkillFilesFromMemory(skillsRoot, skillName, prevUpstreamResult.layer.files);
      }
    }
    if (preservedSkillTargets === undefined && prevUpstreamResult.layer.skillTargets) {
      preservedSkillTargets = prevUpstreamResult.layer.skillTargets;
    }
  }
  return preservedSkillTargets;
}

function computeEffectiveSkillsAfterOverlay(options: {
  localSkills: readonly string[];
  hasExtends: boolean;
  upstreamSkillSet: ReadonlySet<string>;
  workingDisabledPrivateSkills: ReadonlySet<string>;
  workingDisabledSkills: ReadonlySet<string>;
}): Set<string> {
  const {
    localSkills,
    hasExtends,
    upstreamSkillSet,
    workingDisabledPrivateSkills,
    workingDisabledSkills,
  } = options;
  const localSet = new Set(localSkills);
  const active = new Set<string>();
  for (const name of localSkills) {
    if (!workingDisabledPrivateSkills.has(name)) {
      active.add(name);
    }
  }
  if (hasExtends) {
    for (const name of upstreamSkillSet) {
      if (
        !localSet.has(name) &&
        !workingDisabledSkills.has(name) &&
        !workingDisabledPrivateSkills.has(name)
      ) {
        active.add(name);
      }
    }
  }
  return active;
}

function resolveNextAppendSystemPrompt(
  edits: ValidatedPublishOptions,
  layers: PublishLayers,
  afterSkills: ReadonlySet<string>,
): string | undefined {
  const { prevExtends, nextExtends, prevPrivateLayer, prevUpstreamResult } = layers;
  if (edits.appendSystemPrompt !== undefined) {
    if (edits.appendSystemPrompt === null) {
      return undefined;
    }
    let normalized: string | undefined;
    try {
      normalized = normalizeAppendSystemPrompt(edits.appendSystemPrompt);
    } catch (err) {
      throw new KitWriteError({
        ok: false,
        code: "VALIDATION_ERROR",
        message: err instanceof Error ? err.message : "Invalid append_system_prompt",
      });
    }
    if (normalized === undefined) {
      return undefined;
    }
    const referenced = extractReferencedSkillsFromPrompt(normalized);
    const missing = referenced.filter((name) => !afterSkills.has(name));
    if (missing.length > 0) {
      throw new KitWriteError({
        ok: false,
        code: "VALIDATION_ERROR",
        message: `append_system_prompt references missing or disabled skill: ${missing.join(", ")}`,
      });
    }
    if (normalized.includes("{{SKILL_PATH}}") && afterSkills.size === 0) {
      throw new KitWriteError({
        ok: false,
        code: "VALIDATION_ERROR",
        message: "append_system_prompt cannot expand {{SKILL_PATH}} without active skills",
      });
    }
    return normalized;
  }

  let preservedPrompt = prevPrivateLayer?.appendSystemPrompt;
  if (
    prevExtends !== null &&
    nextExtends === null &&
    edits.materializeOnDisconnect &&
    prevUpstreamResult &&
    preservedPrompt === undefined &&
    prevUpstreamResult.layer.appendSystemPrompt !== undefined
  ) {
    const referenced = extractReferencedSkillsFromPrompt(prevUpstreamResult.layer.appendSystemPrompt);
    const usesDefault = prevUpstreamResult.layer.appendSystemPrompt.includes("{{SKILL_PATH}}");
    if (referenced.every((name) => afterSkills.has(name)) && (!usesDefault || afterSkills.size > 0)) {
      preservedPrompt = prevUpstreamResult.layer.appendSystemPrompt;
    }
  }
  return preservedPrompt;
}

function upsertSingleSkillOverlay(options: {
  item: ValidatedPublishOptions["upsertedSkills"][number];
  skillsRoot: string;
  hasExtends: boolean;
  disabledSkillsExplicit: boolean;
  workingDisabledPrivateSkills: Set<string>;
  workingDisabledSkills: Set<string>;
  upstreamSkillSet: ReadonlySet<string>;
  upstreamFiles: Readonly<Record<string, string>>;
  prevPrivateFiles: Readonly<Record<string, string>> | undefined;
}): void {
  const {
    item,
    skillsRoot,
    hasExtends,
    disabledSkillsExplicit,
    workingDisabledPrivateSkills,
    workingDisabledSkills,
    upstreamSkillSet,
    upstreamFiles,
    prevPrivateFiles,
  } = options;
  if (!SKILL_DIR_RE.test(item.name)) {
    throw new KitWriteError({ ok: false, code: "VALIDATION_ERROR", message: `非法技能名称：${item.name}` });
  }
  const wasDisabled =
    workingDisabledPrivateSkills.has(item.name) || workingDisabledSkills.has(item.name);
  const keepDisabled = Boolean(item.preserveDisabled) || (wasDisabled && item.skillMd === undefined);
  workingDisabledSkills.delete(item.name);
  if (keepDisabled) {
    workingDisabledPrivateSkills.add(item.name);
  } else if (!disabledSkillsExplicit) {
    workingDisabledPrivateSkills.delete(item.name);
  }

  const skillDir = join(skillsRoot, item.name);
  if (!existsSync(skillDir) && hasExtends && upstreamSkillSet.has(item.name)) {
    writeSkillFilesFromMemory(skillsRoot, item.name, upstreamFiles);
  }

  const resolvedMdSource =
    item.skillMd ?? prevPrivateFiles?.[`${item.name}/SKILL.md`] ?? upstreamFiles[`${item.name}/SKILL.md`];
  if (resolvedMdSource === undefined) {
    throw new KitWriteError({
      ok: false,
      code: "VALIDATION_ERROR",
      message: `技能 ${item.name} 缺少 SKILL.md，无法仅保存流程图`,
    });
  }

  assertDirNotSymlink(skillsRoot, "skills/");
  mkdirSync(skillsRoot, { recursive: true });
  assertDirNotSymlink(skillDir, `skills/${item.name}`);
  mkdirSync(skillDir, { recursive: true });
  if (item.skillMd !== undefined || !existsSync(join(skillDir, "SKILL.md"))) {
    const skillMdPath = join(skillDir, "SKILL.md");
    assertDirNotSymlink(skillMdPath, `skills/${item.name}/SKILL.md`);
    writeTextFileAtomicSync(skillMdPath, normalizeSkillMd(resolvedMdSource));
  }
  if (item.workflow !== undefined) {
    const wfPath = join(skillDir, "workflow.json");
    assertDirNotSymlink(wfPath, `skills/${item.name}/workflow.json`);
    writeTextFileAtomicSync(wfPath, `${JSON.stringify(item.workflow, null, 2)}\n`);
  }
}

export function applySkillOverlay(edits: ValidatedPublishOptions, layers: PublishLayers, skillsRoot: string) {
  const { nextExtends, prevExtends, nextUpstreamResult, prevPrivateLayer, prevUpstreamResult } = layers;
  const {
    upsertedSkills,
    disabledSkills,
    disabledUpstreamSkills,
    materializeOnDisconnect,
    resetSkills,
    deletedSkills,
    profiles,
  } = edits;
  const prevDisabledPrivateSkills = prevPrivateLayer?.disabledSkills ?? [];
  const prevDisabledSkills = prevPrivateLayer?.disabledUpstreamSkills ?? [];
  let preservedSkillTargets = prevPrivateLayer?.skillTargets;
  // Step 3b: Apply skill mutations (with CoW companion preservation & disconnect materialization).
  const workingDisabledPrivateSkills = new Set<string>(disabledSkills ?? prevDisabledPrivateSkills);
  const workingDisabledSkills = new Set<string>(nextExtends ? (disabledUpstreamSkills ?? prevDisabledSkills) : []);
  const upstreamFiles = nextUpstreamResult?.layer.files ?? {};
  const upstreamSkillSet = new Set(nextUpstreamResult?.layer.skills ?? []);
  const upsertedSkillNames = new Set(upsertedSkills.map((s) => s.name));

  preservedSkillTargets = materializeInheritedSkills({
    prevExtends,
    nextExtends,
    materializeOnDisconnect,
    prevUpstreamResult,
    prevDisabledSkills,
    skillsRoot,
    preservedSkillTargets,
  });

  for (const skillName of resetSkills ?? []) {
    workingDisabledPrivateSkills.delete(skillName);
    const removed = removeSkillDirSafe(skillsRoot, skillName);
    if (!removed.ok) {
      throw new KitWriteError({ ok: false, code: "VALIDATION_ERROR", message: removed.message });
    }
  }

  for (const skillName of deletedSkills) {
    workingDisabledPrivateSkills.delete(skillName);
    const removed = removeSkillDirSafe(skillsRoot, skillName);
    if (!removed.ok) {
      throw new KitWriteError({ ok: false, code: "VALIDATION_ERROR", message: removed.message });
    }
    if (
      nextExtends !== null &&
      profiles !== undefined &&
      disabledUpstreamSkills === undefined &&
      upstreamSkillSet.has(skillName)
    ) {
      workingDisabledSkills.add(skillName);
    }
  }

  for (const skillName of workingDisabledSkills) {
    if (!upsertedSkillNames.has(skillName)) {
      const removed = removeSkillDirSafe(skillsRoot, skillName);
      if (!removed.ok) {
        throw new KitWriteError({ ok: false, code: "VALIDATION_ERROR", message: removed.message });
      }
    }
  }

  for (const item of upsertedSkills) {
    upsertSingleSkillOverlay({
      item,
      skillsRoot,
      hasExtends: nextExtends !== null,
      disabledSkillsExplicit: disabledSkills !== undefined,
      workingDisabledPrivateSkills,
      workingDisabledSkills,
      upstreamSkillSet,
      upstreamFiles,
      prevPrivateFiles: prevPrivateLayer?.files,
    });
  }

  // Prune any stale disabled_skills entries whose local skill directory does not exist.
  const localSkills = collectOptionalSkills(skillsRoot).skills;
  const trackedLocalSkills = new Set(localSkills);
  for (const name of [...workingDisabledPrivateSkills]) {
    if (!trackedLocalSkills.has(name)) {
      workingDisabledPrivateSkills.delete(name);
    }
  }

  const afterSkills = computeEffectiveSkillsAfterOverlay({
    localSkills,
    hasExtends: nextExtends !== null,
    upstreamSkillSet,
    workingDisabledPrivateSkills,
    workingDisabledSkills,
  });
  const preservedPrompt = resolveNextAppendSystemPrompt(edits, layers, afterSkills);

  // Clean up empty skills/ directory so thin overlay repos stay clean.
  if (existsSync(skillsRoot)) {
    const remainingEntries = readdirSync(skillsRoot);
    if (remainingEntries.length === 0) {
      rmSync(skillsRoot, { recursive: true, force: true });
    }
  }
  return {
    workingDisabledPrivateSkills,
    workingDisabledSkills,
    preservedSkillTargets,
    preservedPrompt,
  };
}
