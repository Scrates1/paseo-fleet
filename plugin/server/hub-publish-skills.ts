import type { ValidatedPublishOptions, PublishLayers } from "./hub-types.ts";
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { ExtendsConfig } from "../shared/contracts.ts";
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
  let preservedPrompt = prevPrivateLayer?.appendSystemPrompt;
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
    if (!SKILL_DIR_RE.test(item.name)) {
      throw new KitWriteError({ ok: false, code: "VALIDATION_ERROR", message: `非法技能名称：${item.name}` });
    }
    if (disabledSkills === undefined) {
      workingDisabledPrivateSkills.delete(item.name);
    }
    workingDisabledSkills.delete(item.name);
    const finalMd = normalizeSkillMd(item.skillMd);
    const skillDir = join(skillsRoot, item.name);
    const existsLocally = existsSync(skillDir);

    if (!existsLocally && nextExtends !== null && upstreamSkillSet.has(item.name)) {
      // Every entry in upsertedSkills is an explicit user upsert (edited skill or explicit
      // "Freeze as Private Override" pin). Copy ALL companion files (including executable
      // scripts with 0o755) from validated in-memory upstream BEFORE writing SKILL.md!
      writeSkillFilesFromMemory(skillsRoot, item.name, upstreamFiles);
    }

    assertDirNotSymlink(skillsRoot, "skills/");
    mkdirSync(skillsRoot, { recursive: true });
    assertDirNotSymlink(skillDir, `skills/${item.name}`);
    mkdirSync(skillDir, { recursive: true });
    const skillMdPath = join(skillDir, "SKILL.md");
    assertDirNotSymlink(skillMdPath, `skills/${item.name}/SKILL.md`);
    writeTextFileAtomicSync(skillMdPath, finalMd);
  }

  // Materialize inherited append_system_prompt on disconnect ONLY if all referenced skills remain active.
  if (
    prevExtends !== null &&
    nextExtends === null &&
    materializeOnDisconnect &&
    prevUpstreamResult &&
    preservedPrompt === undefined &&
    prevUpstreamResult.layer.appendSystemPrompt !== undefined
  ) {
    const afterSkills = new Set(collectOptionalSkills(skillsRoot).skills);
    const referenced = extractReferencedSkillsFromPrompt(prevUpstreamResult.layer.appendSystemPrompt);
    if (referenced.every((name) => afterSkills.has(name))) {
      preservedPrompt = prevUpstreamResult.layer.appendSystemPrompt;
    }
  }

  // Prune any stale disabled_skills entries whose local skill directory does not exist.
  const trackedLocalSkills = new Set(collectOptionalSkills(skillsRoot).skills);
  for (const name of [...workingDisabledPrivateSkills]) {
    if (!trackedLocalSkills.has(name)) {
      workingDisabledPrivateSkills.delete(name);
    }
  }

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
