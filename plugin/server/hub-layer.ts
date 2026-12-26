import { lstatSync } from "node:fs";
import { join } from "node:path";
import { PROFILE_ID_RE, normalizeSystemPrompt } from "../shared/contracts.ts";
import type { ExtendsConfig, ExtendsLocale } from "../shared/contracts.ts";
import {
  canonicalRepoId,
  DEFAULT_UPSTREAM_BRANCH,
  GIT_BRANCH_INVALID_RE,
  validateExtendsRepositoryUrl,
} from "../shared/settings.ts";
import { EMBEDDED_SYNC_PY } from "./embedded-sync-py.ts";
import { KitValidationError } from "./hub-types.ts";
import type { HubProfile, RawLayerData } from "./hub-types.ts";
import { GIT_REV_RE } from "./hub-cache.ts";
import { parseRoleRoutes } from "./hub-role-routes.ts";
import { SKILL_DIR_RE, readRegularUtf8, collectOptionalSkills, collectAllSkills } from "./hub-files.ts";

const ALLOWED_SKILL_TARGETS = new Set(["paseo", "antigravity", "codex", "agents"]);
const ALLOWED_EXTENDS_KEYS = new Set(["repository", "branch", "locale"]);
const PROMPT_MARKER_RE = /<!--\s*paseo-shared:(?:start|end)\s*-->/;

interface LayerReadOptions {
  role: "private" | "upstream";
  locale?: ExtendsLocale;
  allowLocalForTesting?: boolean;
}

export function validateExtendsObject(
  rawExtends: unknown,
  privateRepository: string,
  allowLocalForTesting?: boolean,
): ExtendsConfig {
  if (!rawExtends || typeof rawExtends !== "object" || Array.isArray(rawExtends)) {
    throw new KitValidationError("Invalid extends block in profiles.json");
  }
  const ext = rawExtends as Record<string, unknown>;
  for (const key of Object.keys(ext)) {
    if (!ALLOWED_EXTENDS_KEYS.has(key)) {
      throw new KitValidationError(`Unsupported extends field in profiles.json: ${key}`);
    }
  }
  const urlErr = validateExtendsRepositoryUrl(ext.repository, { allowLocalForTesting });
  if (urlErr) {
    throw new KitValidationError(urlErr);
  }
  const upRepo = ext.repository as string;
  if (canonicalRepoId(upRepo) === canonicalRepoId(privateRepository)) {
    throw new KitValidationError("Configuration repository cannot extend itself");
  }
  let upBranch = DEFAULT_UPSTREAM_BRANCH;
  if (ext.branch !== undefined) {
    if (
      typeof ext.branch !== "string" ||
      !ext.branch ||
      ext.branch.length > 256 ||
      GIT_BRANCH_INVALID_RE.test(ext.branch)
    ) {
      throw new KitValidationError("Invalid extends branch in profiles.json");
    }
    upBranch = ext.branch;
  }
  let upLocale: ExtendsLocale = "en";
  if (ext.locale !== undefined) {
    if (ext.locale !== "en" && ext.locale !== "zh-CN") {
      throw new KitValidationError(`Unsupported extends locale in profiles.json: ${String(ext.locale)}`);
    }
    upLocale = ext.locale;
  }
  return { repository: upRepo, branch: upBranch, locale: upLocale };
}

function parseOptionalStringIdList(raw: unknown, field: string, pattern: RegExp): string[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) {
    throw new KitValidationError(`Invalid ${field} in profiles.json`);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string" || !pattern.test(item)) {
      throw new KitValidationError(`Invalid entry in ${field}: ${String(item)}`);
    }
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

function readLayerExclusions(parsedProfiles: Record<string, unknown>, role: LayerReadOptions["role"]) {
  if (role !== "private") return {};
  const profileOrder = parseOptionalStringIdList(parsedProfiles.profile_order, "profile_order", PROFILE_ID_RE);
  const disabledSkills = parseOptionalStringIdList(parsedProfiles.disabled_skills, "disabled_skills", SKILL_DIR_RE);
  const disabledUpstreamProfiles = parseOptionalStringIdList(
    parsedProfiles.disabled_upstream_profiles,
    "disabled_upstream_profiles",
    PROFILE_ID_RE,
  );
  const disabledUpstreamSkills = parseOptionalStringIdList(
    parsedProfiles.disabled_upstream_skills,
    "disabled_upstream_skills",
    SKILL_DIR_RE,
  );
  return {
    ...(profileOrder ? { profileOrder } : {}),
    ...(disabledSkills ? { disabledSkills } : {}),
    ...(disabledUpstreamProfiles ? { disabledUpstreamProfiles } : {}),
    ...(disabledUpstreamSkills ? { disabledUpstreamSkills } : {}),
  };
}

export function validateLayerProfiles(profiles: unknown[], allowEmpty: boolean): HubProfile[] {
  if (!allowEmpty && profiles.length === 0) {
    throw Error("Invalid profiles.json in Hub snapshot");
  }
  const seen = new Set<string>();
  const out: HubProfile[] = [];
  for (const p of profiles) {
    if (!p || typeof p !== "object" || Array.isArray(p)) {
      throw new KitValidationError("Invalid profile entry in profiles.json");
    }
    const rec = { ...(p as HubProfile) };
    delete rec.notes;
    for (const key of ["id", "name", "provider", "model"] as const) {
      if (typeof rec[key] !== "string" || !rec[key].trim()) {
        throw new KitValidationError(`Profile requires a nonempty ${key}`);
      }
    }
    if (!PROFILE_ID_RE.test(rec.id)) {
      throw new KitValidationError(`Invalid profile id: ${rec.id}`);
    }
    if (seen.has(rec.id)) {
      throw new KitValidationError(`Duplicate profile id: ${rec.id}`);
    }
    if (rec.systemPrompt !== undefined) {
      try {
        const normalizedPrompt = normalizeSystemPrompt(rec.systemPrompt);
        if (normalizedPrompt === undefined) delete rec.systemPrompt;
        else rec.systemPrompt = normalizedPrompt;
      } catch (err) {
        throw new KitValidationError(err instanceof Error ? err.message : "Invalid profile systemPrompt");
      }
    }
    if (rec.enabled !== undefined && rec.enabled !== null) {
      if (typeof rec.enabled !== "boolean") {
        throw new KitValidationError(`Invalid enabled flag on profile: ${rec.id}`);
      }
      if (rec.enabled) delete rec.enabled;
    } else if (rec.enabled === null) {
      delete rec.enabled;
    }
    seen.add(rec.id);
    out.push(rec);
  }
  return out;
}

export function readRawLayerFromCheckout(
  checkoutDir: string,
  repository: string,
  _branch: string,
  revision: string,
  opts: LayerReadOptions,
): RawLayerData {
  if (!GIT_REV_RE.test(revision)) {
    throw Error("Invalid Hub Git revision");
  }
  const { profilesFile, localeFallbackWarning } = selectProfileDocument(checkoutDir, opts);

  const profilesRaw = readRegularUtf8(join(checkoutDir, profilesFile), profilesFile);
  let parsedProfiles: Record<string, unknown>;
  try {
    parsedProfiles = JSON.parse(profilesRaw.replace(/^\uFEFF/, ""));
  } catch {
    throw new KitValidationError(`Invalid JSON in ${profilesFile}`);
  }
  if (
    !parsedProfiles ||
    typeof parsedProfiles !== "object" ||
    Array.isArray(parsedProfiles) ||
    parsedProfiles.version !== 1 ||
    !Array.isArray(parsedProfiles.profiles) ||
    typeof parsedProfiles.enable_paseo_tools !== "boolean"
  ) {
    throw new KitValidationError(`Invalid ${profilesFile} in Hub snapshot`);
  }

  let extendsConfig: ExtendsConfig | undefined;
  if (parsedProfiles.extends !== undefined && parsedProfiles.extends !== null) {
    if (opts.role === "upstream") {
      throw new KitValidationError("Upstream repository must not declare extends (maxDepth = 1)");
    }
    extendsConfig = validateExtendsObject(parsedProfiles.extends, repository, opts.allowLocalForTesting);
  }

  const allowEmptyProfiles = opts.role === "upstream" || Boolean(extendsConfig);
  const profiles = validateLayerProfiles(parsedProfiles.profiles, allowEmptyProfiles);

  const syncPy = readLayerSyncScript(checkoutDir, opts);

  const { appendSystemPrompt, skillTargets } = readLayerSettings(parsedProfiles);
  const exclusions = readLayerExclusions(parsedProfiles, opts.role);

  const { files, skills } =
    opts.role === "private" && !extendsConfig && !exclusions.disabledSkills?.length
      ? collectAllSkills(join(checkoutDir, "skills"))
      : collectOptionalSkills(join(checkoutDir, "skills"));

  return {
    revision,
    version: parsedProfiles.version,
    enablePaseoTools: parsedProfiles.enable_paseo_tools,
    profiles,
    files,
    skills,
    syncPy,
    ...(appendSystemPrompt !== undefined ? { appendSystemPrompt } : {}),
    ...(skillTargets !== undefined ? { skillTargets } : {}),
    ...(extendsConfig ? { extends: extendsConfig } : {}),
    ...exclusions,
    ...(opts.role === "private" && parsedProfiles.role_routes !== undefined
      ? { roleRoutes: parseRoleRoutes(parsedProfiles.role_routes) }
      : {}),
    ...(opts.locale ? { requestedLocale: opts.locale } : {}),
    ...(localeFallbackWarning ? { localeFallbackWarning } : {}),
  };
}

function selectProfileDocument(checkoutDir: string, opts: LayerReadOptions) {
  let profilesFile = "profiles.json";
  let localeFallbackWarning: { warning: string; warningCode: "UPSTREAM_LOCALE_FALLBACK" } | undefined;
  if (opts.locale === "zh-CN") {
    const localizedPath = join(checkoutDir, "profiles.zh-CN.json");
    let hasLocalized = true;
    try {
      lstatSync(localizedPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException | null)?.code === "ENOENT") {
        hasLocalized = false;
      } else {
        throw err;
      }
    }
    if (hasLocalized) {
      profilesFile = "profiles.zh-CN.json";
    } else if (opts.role === "upstream") {
      localeFallbackWarning = {
        warning: "上游仓库未提供 profiles.zh-CN.json，已回退使用默认 profiles.json",
        warningCode: "UPSTREAM_LOCALE_FALLBACK",
      };
    }
  }
  return { profilesFile, localeFallbackWarning };
}

function readLayerSyncScript(checkoutDir: string, opts: LayerReadOptions) {
  let syncPy: string | null = null;
  if (opts.role === "private") {
    const repoSyncPyPath = join(checkoutDir, "sync.py");
    let hasRepoSyncPy = true;
    try {
      lstatSync(repoSyncPyPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException | null)?.code === "ENOENT") {
        hasRepoSyncPy = false;
      } else {
        throw err;
      }
    }
    if (hasRepoSyncPy) {
      syncPy = readRegularUtf8(repoSyncPyPath, "sync.py");
      if (!syncPy.trim()) {
        throw Error("Empty sync.py in Hub snapshot");
      }
    } else {
      syncPy = EMBEDDED_SYNC_PY;
      if (!syncPy.trim()) {
        throw Error("Embedded sync.py is empty");
      }
    }
  }
  return syncPy;
}

function readLayerSettings(parsedProfiles: Record<string, unknown>) {
  let appendSystemPrompt: string | undefined;
  if (parsedProfiles.append_system_prompt !== undefined && parsedProfiles.append_system_prompt !== null) {
    if (typeof parsedProfiles.append_system_prompt !== "string") {
      throw new KitValidationError("Invalid append_system_prompt in profiles.json");
    }
    if (PROMPT_MARKER_RE.test(parsedProfiles.append_system_prompt)) {
      throw new KitValidationError("append_system_prompt must not contain paseo-shared markers");
    }
    const trimmedPrompt = parsedProfiles.append_system_prompt.trim();
    if (trimmedPrompt) appendSystemPrompt = trimmedPrompt;
  }

  let skillTargets: string[] | undefined;
  if (parsedProfiles.skill_targets !== undefined && parsedProfiles.skill_targets !== null) {
    if (!Array.isArray(parsedProfiles.skill_targets)) {
      throw new KitValidationError("Invalid skill_targets in profiles.json");
    }
    const deduped: string[] = [];
    for (const target of parsedProfiles.skill_targets) {
      if (typeof target !== "string" || !ALLOWED_SKILL_TARGETS.has(target)) {
        throw new KitValidationError(`Unsupported skill target in profiles.json: ${String(target)}`);
      }
      if (!deduped.includes(target)) deduped.push(target);
    }
    if (deduped.length > 0) skillTargets = deduped;
  }
  return { appendSystemPrompt, skillTargets };
}
