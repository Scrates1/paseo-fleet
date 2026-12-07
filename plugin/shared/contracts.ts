import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { GIT_BRANCH_INVALID_RE, validateExtendsRepositoryUrl } from "./settings.ts";

export const OperationSchema = z.enum(["hub_push"]);
export type Operation = z.infer<typeof OperationSchema>;

const id = z.string().regex(/^[\w.-]{1,128}$/);
const ttl = z.number().int().min(1).max(3600);
const lease = z.object({ targetServerId: id, leaseId: id });

const profileOverrideValue = z
  .object({
    provider: z.string().min(1).max(128).optional(),
    model: z.string().min(1).max(256).optional(),
    modeId: z.string().min(1).max(128).nullable().optional(),
    thinkingOptionId: z.string().min(1).max(128).nullable().optional(),
  })
  .strict();
const profileOverridesSchema = z.record(id, profileOverrideValue.nullable()).optional();

const SharedProfileSchema = z
  .object({
    id: z.string(),
    name: z.string().optional(),
    provider: z.string(),
    model: z.string(),
    modeId: z.string().optional(),
    thinkingOptionId: z.string().nullable().optional(),
    notes: z.string().optional(),
  })
  .passthrough();

const AutoModelMatchSchema = z.object({
  provider: z.string(),
  model: z.string(),
  thinkingOptionId: z.string().nullable(),
  modeId: z.string().nullable().optional(),
});

export const SuggestedModelMatchSchema = z.object({
  provider: z.string(),
  model: z.string(),
  modeId: z.string().optional(),
  thinkingOptionId: z.string().nullable().optional(),
});
export type SuggestedModelMatch = z.infer<typeof SuggestedModelMatchSchema>;

const ProviderModeOptionSchema = z
  .object({
    id: z.string(),
    label: z.string(),
    description: z.string().optional(),
  })
  .passthrough();

const ProviderCatalogEntrySchema = z
  .object({
    id: z.string(),
    label: z.string(),
    available: z.boolean(),
    status: z.enum(["ready", "loading", "error", "unavailable"]),
    enabled: z.boolean(),
    source: z.enum(["builtin", "custom"]).optional(),
    defaultModeId: z.string().nullable(),
    modes: z.array(ProviderModeOptionSchema),
    modelCount: z.number().int().nonnegative(),
    error: z.string().nullable().optional(),
  })
  .passthrough();

const RoleInspectionSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    expectedProvider: z.string(),
    expectedModel: z.string(),
    expectedThinking: z.string().nullable(),
    expectedModeId: z.string().nullable().optional(),
    installed: z.boolean(),
    actualProvider: z.string().nullable(),
    actualModel: z.string().nullable(),
    actualThinking: z.string().nullable(),
    actualModeId: z.string().nullable().optional(),
    state: z.enum(["synced", "adapted", "drifted", "missing", "blocked"]),
    defaultAvailable: z.boolean().optional(),
    autoMatch: AutoModelMatchSchema.nullable().optional(),
    suggestedMatch: SuggestedModelMatchSchema.nullable().optional(),
  })
  .passthrough();

export const ModelBlockerSchema = z
  .object({
    code: z.literal("MODEL_OVERRIDE_REQUIRED"),
    profileId: z.string(),
    profileName: z.string(),
    provider: z.string(),
    candidates: z.array(z.unknown()),
    autoMatch: AutoModelMatchSchema.nullable(),
    suggestedMatch: SuggestedModelMatchSchema.nullable().optional(),
  })
  .passthrough();

export const ObservationRecordSchema = z
  .object({
    serverId: id,
    label: z.string().nullable().optional(),
    lastObservedAt: z.string().nullable().optional(),
    online: z.boolean().nullable().optional(),
    installedDigest: z.string().nullable().optional(),
    sourceRevision: z.string().nullable().optional(),
    targetRevision: z.string().nullable().optional(),
    lastSyncAt: z.string().nullable().optional(),
    lastSyncStatus: z.string().nullable().optional(),
    blockers: z.array(z.string()).optional(),
    probeBlockers: z.array(z.string()).optional(),
    rpcBlockers: z.array(z.string()).optional(),
    observationKind: z.enum(["rpc", "remote"]).optional(),
    lastError: z.string().nullable().optional(),
    status: z.string().nullable().optional(),
    syncMode: z.enum(["hub_push"]).nullable().optional(),
  })
  .passthrough();
export type ObservationRecord = z.infer<typeof ObservationRecordSchema>;

const LeaseClaimOutputSchema = z
  .object({
    granted: z.boolean(),
    leaseId: z.string().optional(),
    requestId: z.string().optional(),
    holderClientId: z.string().optional(),
    operation: OperationSchema.optional(),
    expiresAt: z.string().optional(),
  })
  .passthrough();
const LeaseRenewOutputSchema = z
  .object({
    renewed: z.boolean(),
    expiresAt: z.string().optional(),
  })
  .passthrough();
const LeaseReleaseOutputSchema = z
  .object({
    released: z.boolean(),
  })
  .passthrough();

export const KitItemOriginSchema = z.enum(["private", "upstream", "override"]);
export type KitItemOrigin = z.infer<typeof KitItemOriginSchema>;

export const ExtendsLocaleSchema = z.enum(["en", "zh-CN"]);
export type ExtendsLocale = z.infer<typeof ExtendsLocaleSchema>;

export const ExtendsConfigSchema = z
  .object({
    repository: z.string(),
    branch: z.string().default("main"),
    locale: ExtendsLocaleSchema.default("en"),
  })
  .strict();
export type ExtendsConfig = z.infer<typeof ExtendsConfigSchema>;

export const UpstreamWarningCodeSchema = z.enum([
  "UPSTREAM_FETCH_FAILED_USING_CACHE",
  "UPSTREAM_LOCALE_FALLBACK",
  "UPSTREAM_PROMPT_DROPPED_SKILL_DISABLED",
]);
export type UpstreamWarningCode = z.infer<typeof UpstreamWarningCodeSchema>;

export const UpstreamLayerInfoSchema = z
  .object({
    repository: z.string(),
    branch: z.string(),
    locale: ExtendsLocaleSchema,
    revision: z.string().nullable(),
    fetchedAt: z.string().nullable(),
    stale: z.boolean().optional(),
    warning: z.string().nullable().optional(),
    warningCode: UpstreamWarningCodeSchema.nullable().optional(),
  })
  .passthrough();
export type UpstreamLayerInfo = z.infer<typeof UpstreamLayerInfoSchema>;

export const DisabledUpstreamProfileSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    provider: z.string(),
    model: z.string(),
    modeId: z.string().optional(),
    thinkingOptionId: z.string().nullable().optional(),
    notes: z.string().optional(),
    missingFromUpstream: z.boolean().optional(),
  })
  .passthrough();
export type DisabledUpstreamProfile = z.infer<typeof DisabledUpstreamProfileSchema>;

export const DisabledUpstreamSkillSchema = z
  .object({
    name: z.string(),
    description: z.string().optional(),
    companionFiles: z.array(z.string()).default([]),
    missingFromUpstream: z.boolean().optional(),
  })
  .passthrough();
export type DisabledUpstreamSkill = z.infer<typeof DisabledUpstreamSkillSchema>;

export const KitReadOnlyCodeSchema = z.enum([
  "PROTECTED_BRANCH",
  "NO_WRITE_PERMISSION",
  "NETWORK_UNREACHABLE",
  "STALE_CACHE",
  "TRIAL_UPSTREAM_ONLY",
  "UNKNOWN",
]);
export type KitReadOnlyCode = z.infer<typeof KitReadOnlyCodeSchema>;

const HubSourceSchema = z
  .object({
    repository: z.string(),
    branch: z.string(),
    sourceRevision: z.string().nullable(),
    privateRevision: z.string().nullable().optional(),
    fetchedAt: z.string().nullable(),
    error: z.string().nullable(),
    profiles: z.array(SharedProfileSchema).optional(),
    skills: z.array(z.string()).optional(),
    enablePaseoTools: z.boolean().optional(),
    extends: ExtendsConfigSchema.nullable().optional(),
    upstream: UpstreamLayerInfoSchema.nullable().optional(),
  })
  .passthrough();

const HubHostItemSchema = z
  .object({
    registrationId: z.string().nullable(),
    serverId: z.string().nullable(),
    label: z.string(),
    status: z.enum(["online", "offline", "connecting", "error", "disabled"]),
    enabled: z.boolean(),
    isSelf: z.boolean(),
    autoAligning: z.boolean().optional(),
    targetDescription: z.string().optional(),
    lastOnlineAt: z.string().nullable().optional(),
    errorMessage: z.string().nullable().optional(),
  })
  .passthrough();

const HubHostsListOutputSchema = z
  .object({
    supported: z.boolean(),
    self: z.object({ serverId: z.string(), label: z.string() }).nullable(),
    hosts: z.array(HubHostItemSchema),
    hubSource: HubSourceSchema.nullable(),
  })
  .passthrough();

const HubHostAddOutputSchema = z
  .object({
    registrationId: z.string(),
    serverId: z.string().nullable(),
    label: z.string(),
    status: z.string(),
    enabled: z.boolean(),
    targetDescription: z.string().optional(),
  })
  .passthrough();

const HubHostRemoveOutputSchema = z
  .object({
    removed: z.boolean(),
    registrationId: z.string(),
  })
  .passthrough();

const HubInspectOutputSchema = z
  .object({
    inspectedAt: z.string(),
    paseoHome: z.string().optional(),
    installedDigest: z.string().optional(),
    skillMounted: z.boolean(),
    mcpEnabled: z.boolean(),
    roleStatuses: z.array(RoleInspectionSchema),
    detectedOverrides: z.record(z.string(), AutoModelMatchSchema),
    autoMatchedOverrides: z.record(z.string(), AutoModelMatchSchema),
    blockers: z.array(z.unknown()),
    catalog: z.record(z.string(), z.array(z.unknown())),
    providers: z.array(ProviderCatalogEntrySchema).optional(),
    observation: ObservationRecordSchema.optional(),
  })
  .passthrough();

const HubPushOutputSchema = z
  .object({
    observation: ObservationRecordSchema,
    sourceRevision: z.string(),
    appliedOverrides: z.record(z.string(), z.unknown()),
    inspection: HubInspectOutputSchema.nullable(),
    hubSource: HubSourceSchema.nullable(),
  })
  .passthrough();

const allowedObservationKeys = new Set([
  "serverId",
  "label",
  "lastObservedAt",
  "online",
  "installedDigest",
  "sourceRevision",
  "targetRevision",
  "lastSyncAt",
  "lastSyncStatus",
  "blockers",
  "probeBlockers",
  "rpcBlockers",
  "observationKind",
  "lastError",
  "status",
  "syncMode",
]);
const blockerKeys = new Set(["blockers", "probeBlockers", "rpcBlockers"]);
const RETIRED_LEGACY_BLOCKERS = new Set([
  "GIT_MISSING",
  "CHEZMOI_MISSING",
  "REPO_UNAUTHORIZED",
  "CONFLICTING_INSTALL",
  "PROBE_FAILED",
  "REMOTE_OPERATION_FAILED",
]);
const stringNullableKeys = new Set([
  "label",
  "lastObservedAt",
  "installedDigest",
  "sourceRevision",
  "targetRevision",
  "lastSyncAt",
  "lastSyncStatus",
  "lastError",
  "status",
]);
const boolNullableKeys = new Set(["online"]);

export function sanitizeObservationRecord(input: unknown): ObservationRecord {
  const scan = (v: any, depth = 0): void => {
    if (depth > 10) throw Error("Observation too deep");
    if (typeof v === "string" && v.length > 2048) throw Error("Oversized observation");
    if (v && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) {
        if (/password|token|secret|private.?key|authorization|cookie|env/i.test(k)) {
          throw Error("Sensitive observation key");
        }
        scan(x, depth + 1);
      }
    }
  };
  scan(input);
  if (!input || typeof input !== "object" || Array.isArray(input) || JSON.stringify(input).length > 16384) {
    throw Error("Invalid observation");
  }
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(input)) {
    if (!allowedObservationKeys.has(k) || v === undefined) continue;
    if (k === "serverId") {
      if (typeof v !== "string" || !/^[\w.-]{1,128}$/.test(v)) throw Error("Invalid serverId");
    } else if (blockerKeys.has(k)) {
      if (!Array.isArray(v) || v.some((x) => typeof x !== "string" || !/^[A-Z_]{1,80}$/.test(x))) {
        throw Error("Invalid blockers");
      }
      out[k] = [...new Set(v.filter((x) => !RETIRED_LEGACY_BLOCKERS.has(x)))];
      continue;
    } else if (k === "observationKind") {
      if (v !== "rpc" && v !== "remote") throw Error("Invalid observationKind");
    } else if (k === "syncMode") {
      // Strip legacy git_pull syncMode seamlessly on live upgrade from dual-track builds.
      if (v === "git_pull") continue;
      if (v !== null && v !== "hub_push") throw Error("Invalid syncMode");
    } else if (stringNullableKeys.has(k)) {
      if (v !== null && typeof v !== "string") throw Error(`Invalid ${k}`);
    } else if (boolNullableKeys.has(k)) {
      if (v !== null && typeof v !== "boolean") throw Error(`Invalid ${k}`);
    } else {
      throw Error("Invalid summary field");
    }
    out[k] = v;
  }
  if (typeof out.serverId !== "string" || !/^[\w.-]{1,128}$/.test(out.serverId)) {
    throw Error("Invalid serverId");
  }
  return structuredClone(out) as ObservationRecord;
}

export const SKILL_SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const PROFILE_ID_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
const GIT_REV_RE = /^[a-f0-9]{40,64}$/;
export const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;
const FORBIDDEN_JSON_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const MAX_PROFILE_BYTES = 32 * 1024;
const MAX_SKILL_MD_BYTES = 256 * 1024;
const MAX_PUBLISH_SKILLS_BYTES = 2 * 1024 * 1024;
const utf8Encoder = new TextEncoder();

export function utf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).byteLength;
}

function assertSafeText(value: string, label: string): void {
  if (value.includes("\0")) throw Error(`${label} contains NUL byte`);
  if (LONE_SURROGATE_RE.test(value)) throw Error(`${label} contains invalid UTF-16 surrogate`);
}

function sanitizeJsonValue(value: unknown, depth = 0): unknown {
  if (depth > 8) throw Error("Profile field nesting exceeds maximum depth");
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) {
      throw Error("Profile contains non-finite or unsafe number");
    }
    return value;
  }
  if (typeof value === "string") {
    assertSafeText(value, "Profile string");
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeJsonValue(item, depth + 1));
  }
  if (value && typeof value === "object") {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) throw Error("Profile must be a plain JSON object");
    for (const prop of Object.getOwnPropertyNames(value)) {
      if (FORBIDDEN_JSON_KEYS.has(prop)) throw Error(`Forbidden JSON key: ${prop}`);
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_JSON_KEYS.has(k)) throw Error(`Forbidden JSON key: ${k}`);
      if (v === undefined) continue;
      assertSafeText(k, "Profile key");
      out[k] = sanitizeJsonValue(v, depth + 1);
    }
    return out;
  }
  throw Error("Unsupported value in profile");
}

export function sanitizeKitProfile(input: unknown): Record<string, any> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw Error("Profile must be an object");
  const cleaned = sanitizeJsonValue(input, 0) as Record<string, any>;
  const req = (key: string, maxLen: number): string => {
    const raw = cleaned[key];
    if (typeof raw !== "string") throw Error(`Profile requires a string ${key}`);
    const trimmed = raw.trim();
    if (!trimmed) throw Error(`Profile requires a nonempty ${key}`);
    if (trimmed.length > maxLen) throw Error(`Profile ${key} exceeds ${maxLen} characters`);
    assertSafeText(trimmed, `Profile ${key}`);
    return trimmed;
  };
  const pid = req("id", 128);
  if (!PROFILE_ID_RE.test(pid)) throw Error(`Invalid profile id: ${pid}`);
  const name = req("name", 128);
  const provider = req("provider", 128);
  const model = req("model", 256);

  const out: Record<string, any> = { id: pid, name, provider, model };
  for (const [k, v] of Object.entries(cleaned)) {
    if (k === "id" || k === "name" || k === "provider" || k === "model") continue;
    if (k === "modeId") {
      if (v === null || v === undefined) continue;
      if (typeof v !== "string") throw Error("Profile modeId must be a string");
      const t = v.trim();
      if (!t) continue;
      if (t.length > 128) throw Error("Profile modeId exceeds 128 characters");
      out.modeId = t;
    } else if (k === "thinkingOptionId") {
      if (v === null || v === undefined) continue;
      if (typeof v !== "string") throw Error("Profile thinkingOptionId must be a string");
      const t = v.trim();
      if (!t) continue;
      if (t.length > 128) throw Error("Profile thinkingOptionId exceeds 128 characters");
      out.thinkingOptionId = t;
    } else if (k === "notes") {
      if (v === null || v === undefined) continue;
      if (typeof v !== "string") throw Error("Profile notes must be a string");
      if (v.length > 16384) throw Error("Profile notes exceeds 16384 characters");
      const normalized = v.replace(/\r\n?/g, "\n");
      if (!normalized.trim()) continue;
      out.notes = normalized;
    } else {
      out[k] = v;
    }
  }
  if (utf8ByteLength(JSON.stringify(out)) > MAX_PROFILE_BYTES) {
    throw Error(`Profile ${pid} exceeds 32KB limit`);
  }
  return out;
}

export function sanitizeCommitMessage(raw?: string): string | undefined {
  if (typeof raw !== "string") return undefined;
  const normalized = raw
    .replace(/\r\n?/g, "\n")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "")
    .trim();
  if (!normalized) return undefined;
  return normalized.slice(0, 500);
}

export const KitSkillItemSchema = z.object({
  name: z.string(),
  skillMd: z.string(),
  companionFiles: z.array(z.string()),
  sizeBytes: z.number().int().nonnegative(),
  origin: KitItemOriginSchema.optional(),
});
export type KitSkillItem = z.infer<typeof KitSkillItemSchema>;

export const KitWritableStatusSchema = z.enum(["ready", "checking", "unknown"]);
export type KitWritableStatus = z.infer<typeof KitWritableStatusSchema>;

export const HubKitGetOutputSchema = z
  .object({
    repository: z.string(),
    branch: z.string(),
    baseRevision: z.string().nullable(),
    effectiveRevision: z.string().nullable().optional(),
    fetchedAt: z.string().nullable(),
    enablePaseoTools: z.boolean(),
    profiles: z.array(SharedProfileSchema),
    profileOrigins: z.record(z.string(), KitItemOriginSchema).optional(),
    skills: z.array(KitSkillItemSchema),
    extends: ExtendsConfigSchema.nullable().optional(),
    upstream: UpstreamLayerInfoSchema.nullable().optional(),
    disabledUpstreamProfiles: z.array(DisabledUpstreamProfileSchema).optional(),
    disabledUpstreamSkills: z.array(DisabledUpstreamSkillSchema).optional(),
    writable: z.boolean(),
    writableStatus: KitWritableStatusSchema.optional(),
    fromCache: z.boolean().optional(),
    readOnlyReason: z.string().nullable(),
    readOnlyCode: KitReadOnlyCodeSchema.nullable().optional(),
    gitIdentityFallback: z.boolean().optional(),
    needsInit: z.boolean().optional(),
    initKind: z.enum(["empty_repo", "missing_kit"]).optional(),
    stale: z.boolean().optional(),
    error: z.string().nullable().optional(),
  })
  .passthrough();
export type HubKitGetOutput = z.infer<typeof HubKitGetOutputSchema>;

export const KitPublishErrorCodeSchema = z.enum([
  "READ_ONLY",
  "CONFLICT",
  "VALIDATION_ERROR",
  "AUTH_FAILED",
  "PROTECTED_BRANCH",
  "NETWORK_ERROR",
  "UPSTREAM_UNREACHABLE",
  "PUSH_FAILED",
]);
export type KitPublishErrorCode = z.infer<typeof KitPublishErrorCodeSchema>;

const KitProfileInputSchema = z.unknown().transform((value, ctx) => {
  try {
    return sanitizeKitProfile(value);
  } catch (err: any) {
    ctx.addIssue({ code: "custom", message: String(err?.message ?? "Invalid profile") });
    return z.NEVER;
  }
});

const UpsertedSkillInputSchema = z
  .object({
    name: z.string().regex(SKILL_SLUG_RE, "Invalid skill slug"),
    skillMd: z.string(),
  })
  .strict()
  .superRefine((item, ctx) => {
    if (!item.skillMd.trim()) {
      ctx.addIssue({ code: "custom", path: ["skillMd"], message: `Skill ${item.name} SKILL.md cannot be empty` });
      return;
    }
    if (item.skillMd.includes("\0") || LONE_SURROGATE_RE.test(item.skillMd)) {
      ctx.addIssue({ code: "custom", path: ["skillMd"], message: `Skill ${item.name} contains invalid characters` });
      return;
    }
    if (utf8ByteLength(item.skillMd) > MAX_SKILL_MD_BYTES) {
      ctx.addIssue({ code: "custom", path: ["skillMd"], message: `Skill ${item.name} SKILL.md exceeds 256KB limit` });
    }
  });

const ExtendsInputSchema = z
  .object({
    repository: z
      .string()
      .max(2048)
      .refine(
        (s) => validateExtendsRepositoryUrl(s) === null,
        "Extends repository must be a valid HTTPS (without credentials) or git@ SSH URL",
      ),
    branch: z
      .string()
      .min(1)
      .max(256)
      .refine((s) => !GIT_BRANCH_INVALID_RE.test(s), "Invalid extends branch name")
      .default("main"),
    locale: ExtendsLocaleSchema.default("en"),
  })
  .strict();

export const HubKitPublishInputSchema = z
  .object({
    baseRevision: z.string().regex(GIT_REV_RE, "Invalid baseRevision"),
    enablePaseoTools: z.boolean(),
    profiles: z
      .array(KitProfileInputSchema)
      .min(1, "At least one shared profile is required")
      .max(50, "Too many profiles")
      .optional(),
    upsertedProfiles: z.array(KitProfileInputSchema).max(50).optional(),
    deletedProfiles: z.array(z.string().regex(PROFILE_ID_RE, "Invalid deleted profile id")).max(50).optional(),
    resetProfiles: z.array(z.string().regex(PROFILE_ID_RE, "Invalid reset profile id")).max(50).optional(),
    profileOrder: z.array(z.string().regex(PROFILE_ID_RE, "Invalid profile id in profileOrder")).max(64).nullable().optional(),
    upsertedSkills: z.array(UpsertedSkillInputSchema).max(30).default([]),
    deletedSkills: z.array(z.string().regex(SKILL_SLUG_RE, "Invalid deleted skill slug")).max(30).default([]),
    resetSkills: z.array(z.string().regex(SKILL_SLUG_RE, "Invalid reset skill slug")).max(30).optional(),
    disabledUpstreamProfiles: z
      .array(z.string().regex(PROFILE_ID_RE, "Invalid disabled upstream profile id"))
      .max(50)
      .optional(),
    disabledUpstreamSkills: z
      .array(z.string().regex(SKILL_SLUG_RE, "Invalid disabled upstream skill slug"))
      .max(30)
      .optional(),
    extends: z.union([ExtendsInputSchema, z.null()]).optional(),
    materializeOnDisconnect: z.boolean().optional(),
    commitMessage: z.string().max(1000).optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (
      data.profiles !== undefined &&
      (data.upsertedProfiles !== undefined || data.deletedProfiles !== undefined)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["profiles"],
        message: "Cannot specify both full profiles and delta upsertedProfiles/deletedProfiles",
      });
    }

    const checkUniqueStrings = (items: readonly string[] | null | undefined, field: string) => {
      const seen = new Set<string>();
      if (!items) return seen;
      for (let i = 0; i < items.length; i++) {
        const val = items[i];
        if (seen.has(val)) {
          ctx.addIssue({ code: "custom", path: [field, i], message: `Duplicate entry in ${field}: ${val}` });
        }
        seen.add(val);
      }
      return seen;
    };

    if (data.profiles) {
      const seenIds = new Set<string>();
      for (let i = 0; i < data.profiles.length; i++) {
        const pid = data.profiles[i].id;
        if (seenIds.has(pid)) {
          ctx.addIssue({ code: "custom", path: ["profiles", i, "id"], message: `Duplicate profile id: ${pid}` });
        }
        seenIds.add(pid);
      }
    }

    const upsertedProfileIds = new Set<string>();
    if (data.upsertedProfiles) {
      for (let i = 0; i < data.upsertedProfiles.length; i++) {
        const pid = data.upsertedProfiles[i].id;
        if (upsertedProfileIds.has(pid)) {
          ctx.addIssue({
            code: "custom",
            path: ["upsertedProfiles", i, "id"],
            message: `Duplicate upserted profile id: ${pid}`,
          });
        }
        upsertedProfileIds.add(pid);
      }
    }

    const deletedProfileIds = checkUniqueStrings(data.deletedProfiles, "deletedProfiles");
    const resetProfileIds = checkUniqueStrings(data.resetProfiles, "resetProfiles");
    checkUniqueStrings(data.profileOrder, "profileOrder");
    checkUniqueStrings(data.disabledUpstreamProfiles, "disabledUpstreamProfiles");
    checkUniqueStrings(data.disabledUpstreamSkills, "disabledUpstreamSkills");

    if (data.deletedProfiles) {
      for (let i = 0; i < data.deletedProfiles.length; i++) {
        const pid = data.deletedProfiles[i];
        if (upsertedProfileIds.has(pid)) {
          ctx.addIssue({
            code: "custom",
            path: ["deletedProfiles", i],
            message: `Profile ${pid} cannot be both upserted and deleted`,
          });
        }
      }
    }
    if (data.resetProfiles) {
      for (let i = 0; i < data.resetProfiles.length; i++) {
        const pid = data.resetProfiles[i];
        if (upsertedProfileIds.has(pid)) {
          ctx.addIssue({
            code: "custom",
            path: ["resetProfiles", i],
            message: `Profile ${pid} cannot be both upserted and reset`,
          });
        }
        if (deletedProfileIds.has(pid)) {
          ctx.addIssue({
            code: "custom",
            path: ["resetProfiles", i],
            message: `Profile ${pid} cannot be both deleted and reset`,
          });
        }
      }
    }

    const upsertedNames = new Set<string>();
    let totalSkillBytes = 0;
    for (let i = 0; i < data.upsertedSkills.length; i++) {
      const item = data.upsertedSkills[i];
      if (upsertedNames.has(item.name)) {
        ctx.addIssue({
          code: "custom",
          path: ["upsertedSkills", i, "name"],
          message: `Duplicate upserted skill: ${item.name}`,
        });
      }
      upsertedNames.add(item.name);
      totalSkillBytes += utf8ByteLength(item.skillMd);
    }
    if (totalSkillBytes > MAX_PUBLISH_SKILLS_BYTES) {
      ctx.addIssue({ code: "custom", path: ["upsertedSkills"], message: "Total skill payload exceeds 2MB limit" });
    }
    const deletedNames = checkUniqueStrings(data.deletedSkills, "deletedSkills");
    for (let i = 0; i < data.deletedSkills.length; i++) {
      const name = data.deletedSkills[i];
      if (upsertedNames.has(name)) {
        ctx.addIssue({
          code: "custom",
          path: ["deletedSkills", i],
          message: `Skill ${name} cannot be both upserted and deleted`,
        });
      }
    }
    const resetSkillNames = checkUniqueStrings(data.resetSkills, "resetSkills");
    if (data.resetSkills) {
      for (let i = 0; i < data.resetSkills.length; i++) {
        const name = data.resetSkills[i];
        if (upsertedNames.has(name)) {
          ctx.addIssue({
            code: "custom",
            path: ["resetSkills", i],
            message: `Skill ${name} cannot be both upserted and reset`,
          });
        }
        if (deletedNames.has(name)) {
          ctx.addIssue({
            code: "custom",
            path: ["resetSkills", i],
            message: `Skill ${name} cannot be both deleted and reset`,
          });
        }
      }
    }
    void resetProfileIds;
    void resetSkillNames;
  });
export type HubKitPublishInput = z.infer<typeof HubKitPublishInputSchema>;

export const HubKitInitInputSchema = z
  .object({
    mode: z.enum(["extends", "minimal"]).default("extends"),
    locale: ExtendsLocaleSchema.default("en"),
    upstreamRepository: z
      .string()
      .max(2048)
      .refine(
        (s) => validateExtendsRepositoryUrl(s) === null,
        "Upstream repository must be a valid HTTPS (without credentials) or git@ SSH URL",
      )
      .optional(),
    upstreamBranch: z
      .string()
      .min(1)
      .max(256)
      .refine((s) => !GIT_BRANCH_INVALID_RE.test(s), "Invalid upstream branch name")
      .optional(),
  })
  .strict()
  .default({ mode: "extends", locale: "en" });
export type HubKitInitInput = z.infer<typeof HubKitInitInputSchema>;

export const HubKitPublishOutputSchema = z.discriminatedUnion("ok", [
  z
    .object({
      ok: z.literal(true),
      unchanged: z.boolean(),
      previousRevision: z.string(),
      newRevision: z.string(),
      commitShortSha: z.string(),
      hubSource: HubSourceSchema,
      kit: HubKitGetOutputSchema,
    })
    .passthrough(),
  z
    .object({
      ok: z.literal(false),
      code: KitPublishErrorCodeSchema,
      message: z.string(),
      remoteRevision: z.string().optional(),
    })
    .passthrough(),
]);
export type HubKitPublishOutput = z.infer<typeof HubKitPublishOutputSchema>;

export const HubKitInitOutputSchema = z.discriminatedUnion("ok", [
  z
    .object({
      ok: z.literal(true),
      newRevision: z.string(),
      commitShortSha: z.string(),
      hubSource: HubSourceSchema,
      kit: HubKitGetOutputSchema,
    })
    .passthrough(),
  z
    .object({
      ok: z.literal(false),
      code: KitPublishErrorCodeSchema,
      message: z.string(),
    })
    .passthrough(),
]);
export type HubKitInitOutput = z.infer<typeof HubKitInitOutputSchema>;

// 14 Pure-Hub RPC contracts
export const leaseClaimRpc = defineRpc({
  name: "paseoshared.lease.claim",
  input: z.object({
    targetServerId: id,
    clientInstanceId: id,
    operation: OperationSchema,
    ttlSeconds: ttl,
  }),
  output: LeaseClaimOutputSchema,
});
export const leaseRenewRpc = defineRpc({
  name: "paseoshared.lease.renew",
  input: lease.extend({ ttlSeconds: ttl }),
  output: LeaseRenewOutputSchema,
});
export const leaseReleaseRpc = defineRpc({
  name: "paseoshared.lease.release",
  input: lease,
  output: LeaseReleaseOutputSchema,
});
export const observationRecordRpc = defineRpc({
  name: "paseoshared.observation.record",
  input: z.unknown().transform((v) => sanitizeObservationRecord(v)),
  output: ObservationRecordSchema,
});
export const observationListRpc = defineRpc({
  name: "paseoshared.observation.list",
  input: z.object({}),
  output: z.array(ObservationRecordSchema),
});
export const hubHostsListRpc = defineRpc({
  name: "paseoshared.hub.hosts.list",
  input: z.object({ refreshSnapshot: z.boolean().optional() }),
  output: HubHostsListOutputSchema,
});
export const hubHostsAddRpc = defineRpc({
  name: "paseoshared.hub.hosts.add",
  input: z.object({
    connection: z.string().trim().min(1).max(2048),
    label: z.string().trim().min(1).max(128).optional(),
  }),
  output: HubHostAddOutputSchema,
});
export const hubHostsRemoveRpc = defineRpc({
  name: "paseoshared.hub.hosts.remove",
  input: z.object({ registrationId: z.string().min(1).max(256), serverId: id.optional() }),
  output: HubHostRemoveOutputSchema,
});
export const hubInspectRpc = defineRpc({
  name: "paseoshared.hub.inspect",
  input: z.object({ targetServerId: id, label: z.string().max(128).optional() }),
  output: HubInspectOutputSchema,
});
export const hubPushRpc = defineRpc({
  name: "paseoshared.hub.push",
  input: z.object({
    targetServerId: id,
    clientInstanceId: id,
    label: z.string().max(128).optional(),
    forceRefresh: z.boolean().optional(),
    fallbackAnchorPath: z.string().max(512).optional(),
    profileOverrides: profileOverridesSchema,
    autoAdaptModels: z.boolean().optional(),
  }),
  output: HubPushOutputSchema,
});
export const hubKitGetRpc = defineRpc({
  name: "paseoshared.hub.kit.get",
  input: z.object({
    forceRefresh: z.boolean().optional(),
    checkWritable: z.boolean().optional(),
    mode: z.enum(["cache_first", "refresh"]).optional(),
  }),
  output: HubKitGetOutputSchema,
});
export const hubKitPublishRpc = defineRpc({
  name: "paseoshared.hub.kit.publish",
  input: HubKitPublishInputSchema,
  output: HubKitPublishOutputSchema,
});
export const hubKitInitRpc = defineRpc({
  name: "paseoshared.hub.kit.init",
  input: HubKitInitInputSchema,
  output: HubKitInitOutputSchema,
});

const STABLE_SEMVER_CONTRACT_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export const PluginInstallKindSchema = z.enum([
  "managed_git",
  "managed_registry",
  "managed_npm",
  "local_dir",
  "unknown",
]);
export type PluginInstallKind = z.infer<typeof PluginInstallKindSchema>;

export const HubPluginVersionInputSchema = z
  .object({
    forceRefresh: z.boolean().optional(),
    dismissVersion: z
      .string()
      .trim()
      .regex(STABLE_SEMVER_CONTRACT_RE, "Invalid stable SemVer")
      .nullable()
      .optional(),
  })
  .strict();
export type HubPluginVersionInput = z.infer<typeof HubPluginVersionInputSchema>;

export const HubPluginVersionOutputSchema = z
  .object({
    currentVersion: z.string().min(1).max(64),
    latestStableVersion: z.string().regex(STABLE_SEMVER_CONTRACT_RE).nullable(),
    updateAvailable: z.boolean(),
    dismissedVersion: z.string().regex(STABLE_SEMVER_CONTRACT_RE).nullable(),
    shouldNotify: z.boolean(),
    checkedAt: z.string().nullable(),
    fromCache: z.boolean(),
    pluginId: z.string().min(1).max(128),
    installKind: PluginInstallKindSchema,
    updateCommand: z.string().min(1).max(512),
    releaseUrl: z.string().url().max(512),
    error: z.string().max(240).nullable(),
    checkDisabled: z.boolean().optional(),
  })
  .passthrough();
export type HubPluginVersionOutput = z.infer<typeof HubPluginVersionOutputSchema>;

export const hubPluginVersionRpc = defineRpc({
  name: "paseoshared.hub.plugin.version",
  input: HubPluginVersionInputSchema,
  output: HubPluginVersionOutputSchema,
});
