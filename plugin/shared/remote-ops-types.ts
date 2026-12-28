import type { KitProfileOverride } from "./kit-profile.ts";
import type { HostOverrideRecord, OverrideSource } from "./contracts-overrides.ts";

export interface AutoModelMatch {
  provider: string;
  model: string;
  thinkingOptionId: string | null;
  modeId?: string | null;
  [key: string]: unknown;
}

export interface SuggestedModelMatch {
  provider: string;
  model: string;
  modeId?: string;
  thinkingOptionId?: string | null;
  [key: string]: unknown;
}

export interface RoleInspection {
  id: string;
  name: string;
  expectedProvider: string;
  expectedModel: string;
  expectedThinking: string | null;
  expectedModeId?: string | null;
  installed: boolean;
  actualProvider: string | null;
  actualModel: string | null;
  actualThinking: string | null;
  actualModeId?: string | null;
  state: "synced" | "adapted" | "drifted" | "missing" | "blocked" | "skipped";
  optionalPreset?: boolean;
  defaultAvailable?: boolean;
  currentAvailable?: boolean;
  autoMatch?: AutoModelMatch | null;
  suggestedMatch?: SuggestedModelMatch | null;
  overrideSource?: OverrideSource | null;
  suspendedOverride?: KitProfileOverride | null;
  [key: string]: unknown;
}

export interface ModelThinkingOption {
  id: string;
  label: string;
  isDefault?: boolean;
  [key: string]: unknown;
}

export interface ModelCandidate {
  id: string;
  label?: string;
  description?: string;
  isDefault?: boolean;
  defaultThinkingOptionId?: string | null;
  thinkingOptions: ModelThinkingOption[];
  [key: string]: unknown;
}

export interface ProviderModeOption {
  id: string;
  label: string;
  description?: string;
  [key: string]: unknown;
}

export type CatalogRefreshOutcome = "refreshed" | "snapshot_only" | "timeout" | "provider_error";

export interface ProviderCatalogEntry {
  fetchedAt?: string | null;
  id: string;
  label: string;
  available: boolean;
  status: "ready" | "loading" | "error" | "unavailable";
  enabled: boolean;
  source?: "builtin" | "custom";
  defaultModeId: string | null;
  modes: ProviderModeOption[];
  modelCount: number;
  error?: string | null;
  [key: string]: unknown;
}

export interface ModelBlocker {
  code: "MODEL_OVERRIDE_REQUIRED";
  profileId: string;
  profileName: string;
  provider: string;
  candidates: ModelCandidate[];
  autoMatch: AutoModelMatch | null;
  suggestedMatch?: SuggestedModelMatch | null;
  [key: string]: unknown;
}

export interface HostInspectionResult {
  refreshOutcome?: CatalogRefreshOutcome;
  paseoHome?: string;
  installedDigest?: string;
  skillMounted: boolean;
  mcpEnabled: boolean;
  roleStatuses: RoleInspection[];
  detectedOverrides: Record<string, AutoModelMatch>;
  autoMatchedOverrides: Record<string, AutoModelMatch>;
  blockers: ModelBlocker[];
  catalog: Record<string, ModelCandidate[]>;
  providers: ProviderCatalogEntry[];
}

export interface InspectHostOptions {
  overrideRecord?: HostOverrideRecord | null;
  routedProfileIds?: ReadonlySet<string> | null;
  refreshProviders?: string[];
  refreshTimeoutMs?: number;
  snapshotTimeoutMs?: number;
  loadingWaitMs?: number;
  perProviderTimeoutMs?: number;
  concurrency?: number;
  cachedCatalog?: {
    catalog: Record<string, ModelCandidate[]>;
    providers: ProviderCatalogEntry[];
  };
}
