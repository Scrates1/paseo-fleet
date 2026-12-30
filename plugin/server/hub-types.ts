import type {
  DisabledProfileItem,
  DisabledSkillItem,
  DisabledUpstreamProfile,
  DisabledUpstreamSkill,
  ExtendsConfig,
  ExtendsLocale,
  KitItemOrigin,
  KitPublishErrorCode,
  KitReadOnlyCode,
  SkillWorkflow,
  UpstreamLayerInfo,
  UpstreamWarningCode,
} from "../shared/contracts.ts";
import type { KitProfile } from "../shared/kit-profile.ts";
import type { RoleRoutes } from "../shared/role-routes.ts";

export type HubInitKind = "empty_repo" | "missing_kit";

export class HubRepoUninitializedError extends Error {
  readonly initKind: HubInitKind;
  constructor(initKind: HubInitKind, message: string) {
    super(message);
    this.name = "HubRepoUninitializedError";
    this.initKind = initKind;
  }
}

export class UpstreamFetchError extends Error {
  readonly repository: string;
  readonly branch: string;
  constructor(repository: string, branch: string, message: string) {
    super(message);
    this.name = "UpstreamFetchError";
    this.repository = repository;
    this.branch = branch;
  }
}

export class KitValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KitValidationError";
  }
}

export function composeRevision(privateRevision: string, upstreamRevision: string | null): string {
  return upstreamRevision ? `${privateRevision}+${upstreamRevision}` : privateRevision;
}

export function formatShortRevision(rev: string): string {
  if (rev.includes("+")) {
    const [p, u] = rev.split("+", 2);
    return `${p.slice(0, 7)}+${u.slice(0, 7)}`;
  }
  return rev.slice(0, 7);
}

export interface StarterProfileSeed {
  provider: string;
  model: string;
  modeId?: string;
  thinkingOptionId?: string | null;
}

export interface InitHubKitOptions {
  repository: string;
  branch: string;
  mode?: "extends" | "minimal";
  locale?: ExtendsLocale;
  upstreamRepository?: string;
  upstreamBranch?: string;
  starterProfile?: StarterProfileSeed | null;
  mirrorRoot?: string;
  cacheTtlMs?: number;
  gitBin?: string;
  allowLocalForTesting?: boolean;
}

export type InitHubKitResult =
  | {
      ok: true;
      newRevision: string;
      snapshot: HubSnapshot;
      gitIdentityFallback: boolean;
    }
  | {
      ok: false;
      code: KitPublishErrorCode;
      message: string;
    };

export interface HubSnapshotBundle {
  version: number;
  enable_paseo_tools: boolean;
  profiles: HubProfile[];
  files: Record<string, string>;
  source_revision: string;
  append_system_prompt?: string;
  skill_targets?: string[];
  prompt_locale?: ExtendsLocale;
  personal_agent_plugin?: Readonly<Record<string, string>>;
}

export interface HubSnapshot {
  version: 1;
  repository: string;
  branch: string;
  sourceRevision: string;
  privateRevision?: string;
  fetchedAt: string;
  syncPy: string;
  bundle: HubSnapshotBundle;
  skills: string[];
  payloadSha256: string;
  roleRoutes?: RoleRoutes;
  roleRoutesOverridden?: boolean;
  profileOrigins?: Record<string, KitItemOrigin>;
  skillOrigins?: Record<string, KitItemOrigin>;
  extends?: ExtendsConfig | null;
  upstream?: UpstreamLayerInfo | null;
  disabledProfiles?: DisabledProfileItem[];
  disabledSkills?: DisabledSkillItem[];
  disabledUpstreamProfiles?: DisabledUpstreamProfile[];
  disabledUpstreamSkills?: DisabledUpstreamSkill[];
  skillWorkflows?: Record<string, SkillWorkflow>;
  appendSystemPromptOrigin?: KitItemOrigin;
  upstreamAppendSystemPrompt?: string;
}

export interface CachedMirrorSummary {
  sourceRevision: string | null;
  privateRevision?: string | null;
  profiles?: HubProfile[];
  roleRoutes?: RoleRoutes;
  skills?: string[];
  enablePaseoTools?: boolean;
  extends?: ExtendsConfig | null;
  upstream?: UpstreamLayerInfo | null;
}

export interface FetchHubSnapshotOptions {
  repository: string;
  branch: string;
  locale?: ExtendsLocale;
  mirrorRoot?: string;
  forceRefresh?: boolean;
  cacheTtlMs?: number;
  gitBin?: string;
  allowLocalForTesting?: boolean;
}

export interface GitWriteProbeResult {
  writable: boolean;
  reason: string | null;
  readOnlyCode?: KitReadOnlyCode | null;
  gitIdentityFallback: boolean;
}

export interface ProbeGitWriteAccessOptions {
  repository: string;
  branch: string;
  mirrorRoot?: string;
  forceRefresh?: boolean;
  gitBin?: string;
}

export interface PublishHubKitOptions {
  repository: string;
  branch: string;
  baseRevision: string;
  enablePaseoTools: boolean;
  profiles?: Record<string, unknown>[];
  upsertedProfiles?: Record<string, unknown>[];
  deletedProfiles?: string[];
  resetProfiles?: string[];
  profileOrder?: string[] | null;
  roleRoutes?: RoleRoutes | null;
  roleRoutesBaseRevision?: string;
  upsertedSkills: Array<{
    name: string;
    skillMd?: string;
    workflow?: SkillWorkflow;
    preserveDisabled?: boolean;
  }>;
  deletedSkills: string[];
  resetSkills?: string[];
  disabledSkills?: string[];
  disabledUpstreamProfiles?: string[];
  disabledUpstreamSkills?: string[];
  extends?: ExtendsConfig | null;
  appendSystemPrompt?: string | null;
  materializeOnDisconnect?: boolean;
  commitMessage?: string;
  mirrorRoot?: string;
  cacheTtlMs?: number;
  gitBin?: string;
  allowLocalForTesting?: boolean;
}

export type PublishHubKitResult =
  | {
      ok: true;
      unchanged: boolean;
      previousRevision: string;
      newRevision: string;
      snapshot: HubSnapshot;
      gitIdentityFallback: boolean;
    }
  | {
      ok: false;
      code: KitPublishErrorCode;
      message: string;
      remoteRevision?: string;
    };

export type HubProfile = KitProfile & { name: string; modeId?: string };

export interface RawLayerData {
  revision: string;
  version: number;
  enablePaseoTools: boolean;
  profiles: HubProfile[];
  files: Record<string, string>;
  skills: string[];
  syncPy: string | null;
  appendSystemPrompt?: string;
  skillTargets?: string[];
  extends?: ExtendsConfig;
  profileOrder?: string[];
  roleRoutes?: RoleRoutes;
  disabledSkills?: string[];
  disabledUpstreamProfiles?: string[];
  disabledUpstreamSkills?: string[];
  requestedLocale?: ExtendsLocale;
  localeFallbackWarning?: { warning: string; warningCode: "UPSTREAM_LOCALE_FALLBACK" };
}

export interface UpstreamMirrorResult {
  layer: RawLayerData;
  fetchedAt: string | null;
  stale: boolean;
  warning: string | null;
  warningCode: UpstreamWarningCode | null;
}

export type ValidatedPublishOptions = Omit<PublishHubKitOptions, "profiles" | "upsertedProfiles"> & {
  profiles?: HubProfile[];
  upsertedProfiles?: HubProfile[];
};

export interface PublishLayers {
  prevPrivateLayer: RawLayerData | null;
  prevExtends: ExtendsConfig | null;
  nextExtends: ExtendsConfig | null;
  prevUpstreamResult: UpstreamMirrorResult | null;
  nextUpstreamResult: UpstreamMirrorResult | null;
}
