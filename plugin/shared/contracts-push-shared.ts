import { z } from "zod";
import { ObservationRecordSchema } from "./contracts-observation.ts";
import { OverrideSourceSchema, ProfileOverrideValueSchema } from "./contracts-overrides.ts";

export const contractIdSchema = z.string().regex(/^[\w.-]{1,128}$/);

export const profileOverridesSchema = z
  .record(contractIdSchema, ProfileOverrideValueSchema.nullable())
  .optional();

export const MAX_SYSTEM_PROMPT_CHARS = 16384;
const LONE_SURROGATE_CHECK_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;

export function normalizeSystemPrompt(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value !== "string") throw Error("Profile systemPrompt must be a string");
  if (value.includes("\0")) throw Error("Profile systemPrompt contains NUL byte");
  if (LONE_SURROGATE_CHECK_RE.test(value)) throw Error("Profile systemPrompt contains invalid UTF-16 surrogate");
  const normalized = value.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return undefined;
  if (normalized.length > MAX_SYSTEM_PROMPT_CHARS) {
    throw Error(`Profile systemPrompt exceeds ${MAX_SYSTEM_PROMPT_CHARS} characters`);
  }
  return normalized;
}

export const SharedProfileSchema = z
  .object({
    id: z.string(),
    name: z.string().optional(),
    provider: z.string(),
    model: z.string(),
    modeId: z.string().optional(),
    thinkingOptionId: z.string().nullable().optional(),
    systemPrompt: z.string().optional(),
    enabled: z.boolean().optional(),
  })
  .passthrough();

export const AutoModelMatchSchema = z.object({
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

export const ProviderModeOptionSchema = z
  .object({
    id: z.string(),
    label: z.string(),
    description: z.string().optional(),
  })
  .passthrough();

export const ProviderCatalogEntrySchema = z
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
    fetchedAt: z.string().nullable().optional(),
    error: z.string().nullable().optional(),
  })
  .passthrough();

export const RoleInspectionSchema = z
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
    state: z.enum(["synced", "adapted", "drifted", "missing", "blocked", "skipped"]),
    optionalPreset: z.boolean().optional(),
    defaultAvailable: z.boolean().optional(),
    autoMatch: AutoModelMatchSchema.nullable().optional(),
    suggestedMatch: SuggestedModelMatchSchema.nullable().optional(),
    overrideSource: OverrideSourceSchema.nullable().optional(),
    suspendedOverride: ProfileOverrideValueSchema.nullable().optional(),
  })
  .passthrough();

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

export const HubSourceSchema = z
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

export const CatalogRefreshOutcomeSchema = z.enum(["refreshed", "snapshot_only", "timeout", "provider_error"]);

export const HubInspectOutputSchema = z
  .object({
    inspectedAt: z.string(),
    refreshOutcome: CatalogRefreshOutcomeSchema.optional(),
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

export const HubPushInputSchema = z.object({
  targetServerId: contractIdSchema,
  clientInstanceId: contractIdSchema,
  label: z.string().max(128).optional(),
  forceRefresh: z.boolean().optional(),
  fallbackAnchorPath: z.string().max(512).optional(),
  profileOverrides: profileOverridesSchema,
  autoAdaptModels: z.boolean().optional(),
});
export type HubPushInput = z.infer<typeof HubPushInputSchema>;

export const HubPushOutputSchema = z
  .object({
    observation: ObservationRecordSchema,
    sourceRevision: z.string(),
    appliedOverrides: z.record(z.string(), z.unknown()),
    inspection: HubInspectOutputSchema.nullable(),
    hubSource: HubSourceSchema.nullable(),
  })
  .passthrough();
export type HubPushOutput = z.infer<typeof HubPushOutputSchema>;
