import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import {
  parseSkillWorkflow,
  resolveBundlePromptLocale as resolveSharedPromptLocale,
  type DisabledProfileItem,
  type DisabledSkillItem,
  type DisabledUpstreamProfile,
  type DisabledUpstreamSkill,
  type ExtendsConfig,
  type ExtendsLocale,
  type KitItemOrigin,
  type KitSkillItem,
  type SkillWorkflow,
  type UpstreamLayerInfo,
  type UpstreamWarningCode,
} from "../shared/contracts.ts";
import { PERSONAL_AGENT_PLUGIN_FILES } from "./embedded-personal-agent-plugin.ts";
import { EMBEDDED_SYNC_PY } from "./embedded-sync-py.ts";
import { KitValidationError, composeRevision } from "./hub-types.ts";
import type { HubSnapshotBundle, HubSnapshot, HubProfile, RawLayerData, UpstreamMirrorResult } from "./hub-types.ts";
import { extractSkillDescription, extractSkillCompanionFiles, extractReferencedSkillsFromPrompt } from "./hub-files.ts";
import { readRawLayerFromCheckout } from "./hub-layer.ts";
import { applyRoleRoutes } from "./hub-role-routes.ts";

function resolveBundlePromptLocale(
  extendsCfg: ExtendsConfig | undefined,
  requestedLocale: ExtendsLocale | undefined,
  effectivePrompt: string | undefined,
  profiles: readonly HubProfile[],
): ExtendsLocale {
  return resolveSharedPromptLocale({
    extendsLocale: extendsCfg?.locale,
    requestedLocale,
    customPrompt: effectivePrompt,
    profiles,
  });
}

function composeAppendSystemPrompt(
  privateLayer: RawLayerData,
  upstreamResult: UpstreamMirrorResult | null,
  effectiveSkillSet: ReadonlySet<string>,
): {
  effectivePrompt: string | undefined;
  appendSystemPromptOrigin: KitItemOrigin | undefined;
  upstreamAppendSystemPrompt: string | undefined;
  promptDroppedWarning:
    | { warning: string; warningCode: "UPSTREAM_PROMPT_DROPPED_SKILL_DISABLED" }
    | undefined;
} {
  const upstreamAppendSystemPrompt = upstreamResult?.layer.appendSystemPrompt;
  let effectivePrompt: string | undefined;
  let appendSystemPromptOrigin: KitItemOrigin | undefined;
  let promptDroppedWarning:
    | { warning: string; warningCode: "UPSTREAM_PROMPT_DROPPED_SKILL_DISABLED" }
    | undefined;

  if (privateLayer.appendSystemPrompt !== undefined) {
    const referenced = extractReferencedSkillsFromPrompt(privateLayer.appendSystemPrompt);
    const missing = referenced.filter((name) => !effectiveSkillSet.has(name));
    if (missing.length > 0) {
      throw new KitValidationError(
        `append_system_prompt references missing or disabled skill: ${missing.join(", ")}`,
      );
    }
    if (privateLayer.appendSystemPrompt.includes("{{SKILL_PATH}}") && effectiveSkillSet.size === 0) {
      throw new KitValidationError(
        "append_system_prompt cannot expand {{SKILL_PATH}} without active skills",
      );
    }
    effectivePrompt = privateLayer.appendSystemPrompt;
    appendSystemPromptOrigin = upstreamAppendSystemPrompt !== undefined ? "override" : "private";
  } else if (upstreamAppendSystemPrompt !== undefined) {
    const referenced = extractReferencedSkillsFromPrompt(upstreamAppendSystemPrompt);
    const missing = referenced.filter((name) => !effectiveSkillSet.has(name));
    if (missing.length > 0) {
      effectivePrompt = undefined;
      promptDroppedWarning = {
        warning: `已停用上游技能（${missing.join(", ")}），继承的 append_system_prompt 已自动忽略`,
        warningCode: "UPSTREAM_PROMPT_DROPPED_SKILL_DISABLED",
      };
    } else {
      effectivePrompt = upstreamAppendSystemPrompt;
      appendSystemPromptOrigin = "upstream";
    }
  }

  return {
    effectivePrompt,
    appendSystemPromptOrigin,
    upstreamAppendSystemPrompt,
    promptDroppedWarning,
  };
}

function buildUpstreamLayerInfo(
  extendsCfg: ExtendsConfig | undefined,
  upstreamResult: UpstreamMirrorResult | null,
  promptDroppedWarning: { warning: string; warningCode: "UPSTREAM_PROMPT_DROPPED_SKILL_DISABLED" } | undefined,
): UpstreamLayerInfo | null {
  if (!extendsCfg || !upstreamResult) return null;
  const primaryWarning: { warning: string; warningCode: UpstreamWarningCode } | null =
    upstreamResult.stale && upstreamResult.warningCode
      ? {
          warning: upstreamResult.warning ?? "无法拉取上游仓库更新，当前已回退使用本地上游缓存",
          warningCode: upstreamResult.warningCode,
        }
      : promptDroppedWarning
        ? promptDroppedWarning
        : upstreamResult.layer.localeFallbackWarning
          ? upstreamResult.layer.localeFallbackWarning
          : upstreamResult.warningCode
            ? {
                warning: upstreamResult.warning ?? "",
                warningCode: upstreamResult.warningCode,
              }
            : null;
  return {
    repository: extendsCfg.repository,
    branch: extendsCfg.branch,
    locale: extendsCfg.locale,
    revision: upstreamResult.layer.revision,
    fetchedAt: upstreamResult.fetchedAt,
    stale: upstreamResult.stale,
    warning: primaryWarning ? primaryWarning.warning : null,
    warningCode: primaryWarning ? primaryWarning.warningCode : null,
  };
}

export function composeLayeredSnapshot(
  repository: string,
  branch: string,
  privateLayer: RawLayerData,
  upstreamResult: UpstreamMirrorResult | null,
  opts?: { locale?: ExtendsLocale; readingExisting?: boolean },
): HubSnapshot {
  const { cleanProfiles, profileOrigins, disabledProfiles, disabledUpstreamProfiles } = composeProfiles(
    privateLayer,
    upstreamResult,
  );

  const {
    effectiveSkills,
    effectiveFiles,
    skillOrigins,
    disabledSkills,
    disabledUpstreamSkills,
    skillWorkflows,
  } = composeSkills(privateLayer, upstreamResult);

  // Older kits could hide profiles before the upstream skill shipped default routes.
  // Verify those IDs on fetch only. Keep the actual bundle and UI profiles filtered so
  // dispatch sees unresolved entries and editors must repair them before publication.
  const inherited = opts?.readingExisting && !privateLayer.roleRoutes && skillOrigins["paseo-engineering"] === "upstream";
  const knownProfiles = inherited
    ? [...cleanProfiles, ...disabledUpstreamProfiles.filter(p => !p.missingFromUpstream)]
    : cleanProfiles;
  const routes = applyRoleRoutes(effectiveFiles, knownProfiles, privateLayer.roleRoutes);
  const effectiveSkillSet = new Set(effectiveSkills);
  const {
    effectivePrompt,
    appendSystemPromptOrigin,
    upstreamAppendSystemPrompt,
    promptDroppedWarning,
  } = composeAppendSystemPrompt(privateLayer, upstreamResult, effectiveSkillSet);

  const effectiveSkillTargets = privateLayer.skillTargets ?? upstreamResult?.layer.skillTargets;
  const upstreamRevision = upstreamResult ? upstreamResult.layer.revision : null;
  const sourceRevision = composeRevision(privateLayer.revision, upstreamRevision);
  const syncPy = privateLayer.syncPy ?? EMBEDDED_SYNC_PY;

  const upstreamInfo = buildUpstreamLayerInfo(
    privateLayer.extends,
    upstreamResult,
    promptDroppedWarning,
  );

  const promptLocale = resolveBundlePromptLocale(
    privateLayer.extends,
    opts?.locale ?? privateLayer.requestedLocale,
    effectivePrompt,
    cleanProfiles,
  );
  const bundle: HubSnapshotBundle = {
    version: privateLayer.version,
    enable_paseo_tools: privateLayer.enablePaseoTools,
    profiles: cleanProfiles,
    files: effectiveFiles,
    source_revision: sourceRevision,
    ...(effectivePrompt !== undefined ? { append_system_prompt: effectivePrompt } : {}),
    ...(effectiveSkillTargets !== undefined ? { skill_targets: effectiveSkillTargets } : {}),
    prompt_locale: promptLocale,
    personal_agent_plugin: PERSONAL_AGENT_PLUGIN_FILES,
  };
  const payloadSha256 = createHash("sha256").update(JSON.stringify({ syncPy, bundle })).digest("hex");

  return {
    version: 1,
    repository,
    branch,
    sourceRevision,
    privateRevision: privateLayer.revision,
    fetchedAt: new Date().toISOString(),
    syncPy,
    bundle,
    skills: effectiveSkills,
    payloadSha256,
    ...routes,
    profileOrigins,
    skillOrigins,
    extends: privateLayer.extends ?? null,
    upstream: upstreamInfo,
    disabledProfiles,
    disabledSkills,
    disabledUpstreamProfiles,
    disabledUpstreamSkills,
    ...(Object.keys(skillWorkflows).length > 0 ? { skillWorkflows } : {}),
    ...(appendSystemPromptOrigin !== undefined ? { appendSystemPromptOrigin } : {}),
    ...(upstreamAppendSystemPrompt !== undefined ? { upstreamAppendSystemPrompt } : {}),
  };
}

export function readSnapshotFromCheckout(
  checkoutDir: string,
  repository: string,
  branch: string,
  sourceRevision: string,
  opts?: { locale?: ExtendsLocale },
): HubSnapshot {
  const raw = readRawLayerFromCheckout(checkoutDir, repository, branch, sourceRevision, {
    role: "private",
    ...(opts?.locale ? { locale: opts.locale } : {}),
  });
  if (raw.extends) {
    throw new KitValidationError(
      "Layered repository with extends requires fetchHubSnapshot() to compose upstream layer",
    );
  }
  return composeLayeredSnapshot(repository, branch, raw, null, opts);
}

export function buildCompressedPushPayload(
  snapshot: HubSnapshot,
  explicitOverrides?: Record<string, unknown>,
  options?: { overrideIntents?: object },
): Uint8Array {
  const overrideIntents = options?.overrideIntents ?? {
    protocol: 2,
    auto_exclusions: [],
    explicit: explicitOverrides ?? {},
    default_ok: {},
    current_ok: {},
    auto: {},
    base: {},
  };
  const payload: Record<string, unknown> = {
    sync_py: snapshot.syncPy,
    bundle: snapshot.bundle,
    override_intents: overrideIntents,
  };
  const raw = JSON.stringify(payload);
  return new Uint8Array(gzipSync(Buffer.from(raw, "utf8"), { level: 9 }));
}

export function extractKitSkillsFromSnapshot(snapshot: HubSnapshot): KitSkillItem[] {
  const allPaths = Object.keys(snapshot.bundle.files);
  return snapshot.skills.map((name) => {
    const skillMdPath = `${name}/SKILL.md`;
    const skillMd = snapshot.bundle.files[skillMdPath] ?? "";
    const prefix = `${name}/`;
    const companionFiles = allPaths
      .filter((rel) => rel.startsWith(prefix) && rel !== skillMdPath)
      .map((rel) => rel.slice(prefix.length))
      .sort();
    const origin = snapshot.skillOrigins?.[name];
    return {
      name,
      skillMd,
      companionFiles,
      sizeBytes: Buffer.byteLength(skillMd, "utf8"),
      ...(origin ? { origin } : {}),
    };
  });
}

function composeProfiles(privateLayer: RawLayerData, upstreamResult: UpstreamMirrorResult | null) {
  const privateProfileMap = new Map(privateLayer.profiles.map((p) => [p.id, p]));
  const upstreamProfiles = upstreamResult?.layer.profiles ?? [];
  const upstreamProfileMap = new Map(upstreamProfiles.map((p) => [p.id, p]));
  const disabledProfileIds = new Set(privateLayer.extends ? (privateLayer.disabledUpstreamProfiles ?? []) : []);

  const profileOrigins: Record<string, KitItemOrigin> = {};
  const disabledProfiles: DisabledProfileItem[] = [];
  const disabledUpstreamProfiles: DisabledUpstreamProfile[] = [];
  const defaultOrderedProfiles: HubProfile[] = [];

  for (const up of upstreamProfiles) {
    if (privateProfileMap.has(up.id)) {
      const overrideProfile = privateProfileMap.get(up.id)!;
      if (overrideProfile.enabled === false) {
        disabledProfiles.push({ ...structuredClone(overrideProfile), origin: "override" });
      } else {
        defaultOrderedProfiles.push(overrideProfile);
        profileOrigins[up.id] = "override";
      }
    } else if (disabledProfileIds.has(up.id)) {
      disabledUpstreamProfiles.push({
        ...structuredClone(up),
        id: up.id,
        name: up.name,
        provider: up.provider,
        model: up.model,
      });
    } else {
      defaultOrderedProfiles.push(up);
      profileOrigins[up.id] = "upstream";
    }
  }
  for (const pr of privateLayer.profiles) {
    if (!upstreamProfileMap.has(pr.id)) {
      if (pr.enabled === false) {
        disabledProfiles.push({ ...structuredClone(pr), origin: "private" });
      } else {
        defaultOrderedProfiles.push(pr);
        profileOrigins[pr.id] = "private";
      }
    }
  }
  for (const disabledId of disabledProfileIds) {
    if (!upstreamProfileMap.has(disabledId) && !privateProfileMap.has(disabledId)) {
      disabledUpstreamProfiles.push({
        id: disabledId,
        name: disabledId,
        provider: "",
        model: "",
        missingFromUpstream: true,
      });
    }
  }

  let effectiveRawProfiles: HubProfile[];
  if (privateLayer.profileOrder && privateLayer.profileOrder.length > 0) {
    const byId = new Map(defaultOrderedProfiles.map((p) => [p.id, p]));
    const placed = new Set<string>();
    effectiveRawProfiles = [];
    for (const id of privateLayer.profileOrder) {
      const hit = byId.get(id);
      if (hit && !placed.has(id)) {
        placed.add(id);
        effectiveRawProfiles.push(hit);
      }
    }
    for (const p of defaultOrderedProfiles) {
      if (!placed.has(p.id)) {
        placed.add(p.id);
        effectiveRawProfiles.push(p);
      }
    }
  } else {
    effectiveRawProfiles = defaultOrderedProfiles;
  }

  // Strip transient origin/enabled keys so bundle.profiles stays 100% pure for sync.py
  const cleanProfiles = effectiveRawProfiles.map((p) => {
    const cloned = structuredClone(p);
    delete cloned.origin;
    delete cloned.enabled;
    return cloned;
  });

  if (cleanProfiles.length === 0) {
    throw new KitValidationError("至少需要保留 1 个有效共享角色");
  }
  return { cleanProfiles, profileOrigins, disabledProfiles, disabledUpstreamProfiles };
}

function buildDisabledSkillItem(
  sourceFiles: Record<string, string>,
  name: string,
  origin: KitItemOrigin,
): DisabledSkillItem {
  const skillMd = sourceFiles[`${name}/SKILL.md`] ?? "";
  const desc = extractSkillDescription(skillMd);
  const companionFiles = extractSkillCompanionFiles(sourceFiles, name);
  return {
    name,
    skillMd,
    ...(desc ? { description: desc } : {}),
    companionFiles,
    sizeBytes: Buffer.byteLength(skillMd, "utf8"),
    origin,
  };
}

function collectSkillWorkflows(
  privateLayer: RawLayerData,
  upstreamResult: UpstreamMirrorResult | null,
): Record<string, SkillWorkflow> {
  const privateSkillSet = new Set(privateLayer.skills);
  const allSkillNames = new Set<string>([...privateLayer.skills, ...(upstreamResult?.layer.skills ?? [])]);
  const workflows: Record<string, SkillWorkflow> = {};
  for (const name of [...allSkillNames].sort()) {
    const raw = privateSkillSet.has(name)
      ? privateLayer.files[`${name}/workflow.json`]
      : upstreamResult?.layer.files[`${name}/workflow.json`];
    const parsed = parseSkillWorkflow(raw);
    if (parsed) workflows[name] = parsed;
  }
  return workflows;
}

function composeSkills(privateLayer: RawLayerData, upstreamResult: UpstreamMirrorResult | null) {
  const privateSkillSet = new Set(privateLayer.skills);
  const upstreamSkillList = upstreamResult?.layer.skills ?? [];
  const upstreamSkillSet = new Set(upstreamSkillList);
  const disabledPrivateNames = new Set(privateLayer.disabledSkills ?? []);
  const disabledUpstreamNames = new Set(privateLayer.extends ? (privateLayer.disabledUpstreamSkills ?? []) : []);

  const effectiveFiles: Record<string, string> = {};
  const effectiveSkills: string[] = [];
  const skillOrigins: Record<string, KitItemOrigin> = {};
  const disabledSkills: DisabledSkillItem[] = [];
  const disabledUpstreamSkills: DisabledUpstreamSkill[] = [];

  const copySkillEntries = (sourceFiles: Record<string, string>, skillName: string) => {
    const prefix = `${skillName}/`;
    for (const [rel, content] of Object.entries(sourceFiles)) {
      if (rel.startsWith(prefix)) {
        effectiveFiles[rel] = content;
      }
    }
  };

  for (const name of upstreamSkillList) {
    if (privateSkillSet.has(name)) {
      if (disabledPrivateNames.has(name)) {
        disabledSkills.push(buildDisabledSkillItem(privateLayer.files, name, "override"));
      } else {
        copySkillEntries(privateLayer.files, name);
        skillOrigins[name] = "override";
        effectiveSkills.push(name);
      }
    } else if (disabledUpstreamNames.has(name) || disabledPrivateNames.has(name)) {
      const skillMd = upstreamResult!.layer.files[`${name}/SKILL.md`];
      const desc = extractSkillDescription(skillMd);
      const companionFiles = extractSkillCompanionFiles(upstreamResult!.layer.files, name);
      disabledUpstreamSkills.push({
        name,
        ...(skillMd ? { skillMd } : {}),
        ...(desc ? { description: desc } : {}),
        companionFiles,
      });
    } else {
      copySkillEntries(upstreamResult!.layer.files, name);
      skillOrigins[name] = "upstream";
      effectiveSkills.push(name);
    }
  }
  for (const name of privateLayer.skills) {
    if (!upstreamSkillSet.has(name)) {
      if (disabledPrivateNames.has(name)) {
        disabledSkills.push(buildDisabledSkillItem(privateLayer.files, name, "private"));
      } else {
        copySkillEntries(privateLayer.files, name);
        skillOrigins[name] = "private";
        effectiveSkills.push(name);
      }
    }
  }
  for (const disabledName of disabledUpstreamNames) {
    if (!upstreamSkillSet.has(disabledName) && !privateSkillSet.has(disabledName)) {
      disabledUpstreamSkills.push({
        name: disabledName,
        companionFiles: [],
        missingFromUpstream: true,
      });
    }
  }
  effectiveSkills.sort();

  if (effectiveSkills.length === 0) {
    throw new KitValidationError("Hub snapshot requires at least one skills/<name>/SKILL.md");
  }
  const skillWorkflows = collectSkillWorkflows(privateLayer, upstreamResult);
  return {
    effectiveSkills,
    effectiveFiles,
    skillOrigins,
    disabledSkills,
    disabledUpstreamSkills,
    skillWorkflows,
  };
}
