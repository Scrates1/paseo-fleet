import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import type {
  DisabledUpstreamProfile,
  DisabledUpstreamSkill,
  ExtendsConfig,
  ExtendsLocale,
  KitItemOrigin,
  KitSkillItem,
  UpstreamLayerInfo,
  UpstreamWarningCode,
} from "../shared/contracts.ts";
import { EMBEDDED_SYNC_PY } from "./embedded-sync-py.ts";
import { KitValidationError, composeRevision } from "./hub-types.ts";
import type { HubSnapshotBundle, HubSnapshot, HubProfile, RawLayerData, UpstreamMirrorResult } from "./hub-types.ts";
import { extractSkillDescription, extractSkillCompanionFiles, extractReferencedSkillsFromPrompt } from "./hub-files.ts";
import { readRawLayerFromCheckout } from "./hub-layer.ts";
import { applyRoleRoutes } from "./hub-role-routes.ts";

const CJK_PROMPT_RE = /[\u4e00-\u9fff]/;

function resolveBundlePromptLocale(
  extendsCfg: ExtendsConfig | undefined,
  requestedLocale: ExtendsLocale | undefined,
  effectivePrompt: string | undefined,
  profiles: readonly HubProfile[],
): ExtendsLocale {
  if (extendsCfg?.locale) return extendsCfg.locale;
  if (requestedLocale) return requestedLocale;
  if (effectivePrompt && CJK_PROMPT_RE.test(effectivePrompt)) return "zh-CN";
  const firstName = typeof profiles[0]?.name === "string" ? profiles[0].name : "";
  if (firstName && CJK_PROMPT_RE.test(firstName)) return "zh-CN";
  return "en";
}

export function composeLayeredSnapshot(
  repository: string,
  branch: string,
  privateLayer: RawLayerData,
  upstreamResult: UpstreamMirrorResult | null,
  opts?: { locale?: ExtendsLocale; readingExisting?: boolean },
): HubSnapshot {
  const { cleanProfiles, profileOrigins, disabledUpstreamProfiles } = composeProfiles(privateLayer, upstreamResult);

  const { effectiveSkills, effectiveFiles, skillOrigins, disabledUpstreamSkills } = composeSkills(
    privateLayer,
    upstreamResult,
  );

  // Older kits could hide profiles before the upstream skill shipped default routes.
  // Verify those IDs on fetch only. Keep the actual bundle and UI profiles filtered so
  // dispatch sees unresolved entries and editors must repair them before publication.
  const inherited = opts?.readingExisting && !privateLayer.roleRoutes && skillOrigins["paseo-engineering"] === "upstream";
  const hidden = inherited ? disabledUpstreamProfiles.filter(p => !p.missingFromUpstream) : [];
  const knownProfiles = hidden.length ? [...cleanProfiles, ...hidden] : cleanProfiles;
  const routes = applyRoleRoutes(effectiveFiles, knownProfiles, privateLayer.roleRoutes);
  const effectiveSkillSet = new Set(effectiveSkills);
  let effectivePrompt: string | undefined;
  let promptDroppedWarning: { warning: string; warningCode: "UPSTREAM_PROMPT_DROPPED_SKILL_DISABLED" } | undefined;

  if (privateLayer.appendSystemPrompt !== undefined) {
    const referenced = extractReferencedSkillsFromPrompt(privateLayer.appendSystemPrompt);
    const missing = referenced.filter((name) => !effectiveSkillSet.has(name));
    if (missing.length > 0) {
      throw new KitValidationError(`append_system_prompt references missing or disabled skill: ${missing.join(", ")}`);
    }
    effectivePrompt = privateLayer.appendSystemPrompt;
  } else if (upstreamResult?.layer.appendSystemPrompt !== undefined) {
    const referenced = extractReferencedSkillsFromPrompt(upstreamResult.layer.appendSystemPrompt);
    const missing = referenced.filter((name) => !effectiveSkillSet.has(name));
    if (missing.length > 0) {
      effectivePrompt = undefined;
      promptDroppedWarning = {
        warning: `已停用上游技能（${missing.join(", ")}），继承的 append_system_prompt 已自动忽略`,
        warningCode: "UPSTREAM_PROMPT_DROPPED_SKILL_DISABLED",
      };
    } else {
      effectivePrompt = upstreamResult.layer.appendSystemPrompt;
    }
  }

  const effectiveSkillTargets = privateLayer.skillTargets ?? upstreamResult?.layer.skillTargets;
  const upstreamRevision = upstreamResult ? upstreamResult.layer.revision : null;
  const sourceRevision = composeRevision(privateLayer.revision, upstreamRevision);
  const syncPy = privateLayer.syncPy ?? EMBEDDED_SYNC_PY;

  let upstreamInfo: UpstreamLayerInfo | null = null;
  if (privateLayer.extends && upstreamResult) {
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

    upstreamInfo = {
      repository: privateLayer.extends.repository,
      branch: privateLayer.extends.branch,
      locale: privateLayer.extends.locale,
      revision: upstreamResult.layer.revision,
      fetchedAt: upstreamResult.fetchedAt,
      stale: upstreamResult.stale,
      warning: primaryWarning ? primaryWarning.warning : null,
      warningCode: primaryWarning ? primaryWarning.warningCode : null,
    };
  }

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
    // Validation metadata only. Never reinstall a hidden profile to satisfy an inherited default.
    ...(routes.roleRoutes && hidden.length ? {
      hidden_route_profiles: hidden.map(({ id, provider, model, thinkingOptionId }) => ({
        id, provider, model, ...(thinkingOptionId ? { thinkingOptionId } : {}),
      })),
    } : {}),
    source_revision: sourceRevision,
    ...(effectivePrompt !== undefined ? { append_system_prompt: effectivePrompt } : {}),
    ...(effectiveSkillTargets !== undefined ? { skill_targets: effectiveSkillTargets } : {}),
    prompt_locale: promptLocale,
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
    disabledUpstreamProfiles,
    disabledUpstreamSkills,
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
  profileOverrides?: Record<string, unknown>,
  options?: { overrideIntents?: object },
): Uint8Array {
  const payload: Record<string, unknown> = {
    sync_py: snapshot.syncPy,
    bundle: snapshot.bundle,
    profile_overrides: profileOverrides ?? {},
  };
  if (options?.overrideIntents) {
    payload.override_intents = options.overrideIntents;
  }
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
  const disabledUpstreamProfiles: DisabledUpstreamProfile[] = [];
  const defaultOrderedProfiles: HubProfile[] = [];

  for (const up of upstreamProfiles) {
    if (privateProfileMap.has(up.id)) {
      defaultOrderedProfiles.push(privateProfileMap.get(up.id)!);
      profileOrigins[up.id] = "override";
    } else if (disabledProfileIds.has(up.id)) {
      disabledUpstreamProfiles.push({
        ...up,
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
      defaultOrderedProfiles.push(pr);
      profileOrigins[pr.id] = "private";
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

  // Strip any stray origin key so bundle.profiles stays 100% pure for sync.py
  const cleanProfiles = effectiveRawProfiles.map((p) => {
    const cloned = structuredClone(p);
    delete cloned.origin;
    return cloned;
  });

  if (cleanProfiles.length === 0) {
    throw new KitValidationError("至少需要保留 1 个有效共享角色");
  }
  return { cleanProfiles, profileOrigins, disabledUpstreamProfiles };
}

function composeSkills(privateLayer: RawLayerData, upstreamResult: UpstreamMirrorResult | null) {
  const privateSkillSet = new Set(privateLayer.skills);
  const upstreamSkillList = upstreamResult?.layer.skills ?? [];
  const upstreamSkillSet = new Set(upstreamSkillList);
  const disabledSkillNames = new Set(privateLayer.extends ? (privateLayer.disabledUpstreamSkills ?? []) : []);

  const effectiveFiles: Record<string, string> = {};
  const effectiveSkills: string[] = [];
  const skillOrigins: Record<string, KitItemOrigin> = {};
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
      copySkillEntries(privateLayer.files, name);
      skillOrigins[name] = "override";
      effectiveSkills.push(name);
    } else if (disabledSkillNames.has(name)) {
      const desc = extractSkillDescription(upstreamResult!.layer.files[`${name}/SKILL.md`]);
      const companionFiles = extractSkillCompanionFiles(upstreamResult!.layer.files, name);
      disabledUpstreamSkills.push({
        name,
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
      copySkillEntries(privateLayer.files, name);
      skillOrigins[name] = "private";
      effectiveSkills.push(name);
    }
  }
  for (const disabledName of disabledSkillNames) {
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
  return { effectiveSkills, effectiveFiles, skillOrigins, disabledUpstreamSkills };
}
