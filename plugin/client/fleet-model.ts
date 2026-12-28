import type { ObservationRecord } from "../shared/contracts.ts";
import type { KitProfile, KitProfileOverride } from "../shared/kit-profile.ts";
import { DEFAULT_SHARED_PROFILES } from "../shared/manifest.ts";
import type { ExtendsConfig, Operation, UpstreamLayerInfo } from "../shared/contracts.ts";
import { isRepositoryConfigured, type EnrollmentPolicy } from "../shared/settings.ts";
import type {
  AutoModelMatch,
  CatalogRefreshOutcome,
  SuggestedModelMatch,
  ModelCandidate,
  ProviderCatalogEntry,
  RoleInspection,
} from "../shared/remote-ops.ts";
import { createStaticTranslator, type TranslateFn } from "./i18n-resources.ts";

const defaultZhTranslator = createStaticTranslator("zh-CN");

export type FilterKind =
  | "all"
  | "attention"
  | "synced"
  | "scheduled"
  | "unconfirmed"
  | "offline_excluded";

interface InspectionBlocker {
  code: string;
  profileId: string;
  profileName: string;
  provider: string;
  candidates: ModelCandidate[];
  autoMatch: AutoModelMatch | null;
  suggestedMatch?: SuggestedModelMatch | null;
}

export interface LiveHostInspection {
  inspectedAt: string;
  refreshOutcome?: CatalogRefreshOutcome;
  paseoHome?: string;
  installedDigest?: string;
  skillMounted: boolean;
  mcpEnabled: boolean;
  roleStatuses: RoleInspection[];
  detectedOverrides: Record<string, AutoModelMatch>;
  autoMatchedOverrides?: Record<string, AutoModelMatch>;
  blockers: InspectionBlocker[];
  catalog: Record<string, ModelCandidate[]>;
  providers?: ProviderCatalogEntry[];
}

type InspectionPayload = Omit<LiveHostInspection, "blockers" | "catalog"> & {
  blockers: unknown[];
  catalog: Record<string, unknown[]>;
};

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function optionalString(value: unknown) {
  return typeof value === "string" ? value : undefined;
}

function readModels(values: readonly unknown[]): ModelCandidate[] {
  return values.flatMap((value) => {
    const model = record(value);
    const id = typeof value === "string" ? value : optionalString(model.id);
    if (!id) return [];
    const options: unknown[] = Array.isArray(model.thinkingOptions) ? model.thinkingOptions : [];
    return [
      {
        ...model,
        id,
        label: optionalString(model.label),
        description: optionalString(model.description),
        isDefault: model.isDefault === true,
        defaultThinkingOptionId: optionalString(model.defaultThinkingOptionId),
        thinkingOptions: options.flatMap((value) => {
          const option = record(value);
          const optionId = typeof value === "string" ? value : optionalString(option.id);
          return optionId
            ? [{ ...option, id: optionId, label: optionalString(option.label) || optionId }]
            : [];
        }),
      },
    ];
  });
}

function readMatch(value: unknown): AutoModelMatch | null {
  const match = record(value);
  if (typeof match.provider !== "string" || typeof match.model !== "string") return null;
  return {
    ...match,
    provider: match.provider,
    model: match.model,
    thinkingOptionId: optionalString(match.thinkingOptionId) ?? null,
    modeId: match.modeId === null ? null : optionalString(match.modeId),
  };
}

function readBlocker(value: unknown): InspectionBlocker | null {
  const blocker = record(value);
  if (typeof blocker.code !== "string") return null;
  const suggested = readMatch(blocker.suggestedMatch);
  return {
    ...blocker,
    code: blocker.code,
    profileId: optionalString(blocker.profileId) ?? "",
    profileName: optionalString(blocker.profileName) ?? "",
    provider: optionalString(blocker.provider) ?? "",
    candidates: readModels(Array.isArray(blocker.candidates) ? blocker.candidates : []),
    autoMatch: readMatch(blocker.autoMatch),
    suggestedMatch: suggested && { ...suggested, modeId: suggested.modeId ?? undefined },
  };
}

export function readHostInspection(raw: InspectionPayload, startedAt: string): LiveHostInspection {
  return {
    inspectedAt: raw?.inspectedAt ?? startedAt,
    ...(raw?.refreshOutcome ? { refreshOutcome: raw.refreshOutcome } : {}),
    paseoHome: raw?.paseoHome,
    installedDigest: raw?.installedDigest,
    skillMounted: Boolean(raw?.skillMounted ?? raw?.installedDigest),
    mcpEnabled: Boolean(raw?.mcpEnabled),
    roleStatuses: raw?.roleStatuses ?? [],
    detectedOverrides: raw?.detectedOverrides ?? {},
    autoMatchedOverrides: raw?.autoMatchedOverrides ?? {},
    blockers: (raw?.blockers ?? []).map(readBlocker).filter((item) => item !== null),
    catalog: Object.fromEntries(
      Object.entries(raw?.catalog ?? {}).map(([provider, list]) => [provider, readModels(list)]),
    ),
    ...(Array.isArray(raw?.providers) ? { providers: raw.providers } : {}),
  };
}

function haveSameExpectedRoles(prev: RoleInspection[], next: RoleInspection[]): boolean {
  if (prev.length !== next.length) return false;
  const byId = new Map(prev.map((role) => [role.id, role]));
  return next.every((role) => {
    const old = byId.get(role.id);
    byId.delete(role.id);
    return old !== undefined &&
      old.expectedProvider === role.expectedProvider &&
      old.expectedModel === role.expectedModel &&
      (old.expectedModeId ?? null) === (role.expectedModeId ?? null) &&
      (old.expectedThinking ?? null) === (role.expectedThinking ?? null);
  });
}

export function mergeInspectionPreservingCatalog(
  prev: LiveHostInspection | undefined,
  next: LiveHostInspection,
  refreshedProviders?: readonly string[],
): LiveHostInspection {
  if (!prev || (next.refreshOutcome !== "provider_error" && next.refreshOutcome !== "timeout")) {
    return next;
  }
  const catalog = { ...next.catalog };
  const providers = [...(next.providers ?? [])];
  let preservedAny = false;
  for (const pid of refreshedProviders?.length ? refreshedProviders : Object.keys(prev.catalog)) {
    if (catalog[pid]?.length || !prev.catalog[pid]?.length) continue;
    if (providers.some((p) => p.id === pid && p.enabled === false)) continue;
    catalog[pid] = prev.catalog[pid];
    preservedAny = true;
    const previous = prev.providers?.find((p) => p.id === pid);
    if (previous) {
      const index = providers.findIndex((p) => p.id === pid);
      if (index === -1) providers.push(previous);
      else providers[index] = previous;
    }
  }
  if (!preservedAny) return next;
  const merged = { ...next, catalog, ...(providers.length ? { providers } : {}) };
  if (!haveSameExpectedRoles(prev.roleStatuses, next.roleStatuses)) return merged;
  return {
    ...merged,
    roleStatuses: prev.roleStatuses,
    blockers: prev.blockers,
    detectedOverrides: prev.detectedOverrides,
    autoMatchedOverrides: prev.autoMatchedOverrides,
  };
}

export interface HubHost {
  serverId: string;
  hasRealServerId: boolean;
  label: string;
  status: "connecting" | "online" | "offline" | "error" | "disabled";
  isSelf: boolean;
  autoAligning?: boolean;
  registrationId: string | null;
  targetDescription?: string;
  errorMessage?: string | null;
}

export interface HubSourceInfo {
  repository: string;
  branch: string;
  sourceRevision: string | null;
  privateRevision?: string | null;
  fetchedAt: string | null;
  error: string | null;
  profiles?: KitProfile[];
  skills?: string[];
  enablePaseoTools?: boolean;
  extends?: ExtendsConfig | null;
  upstream?: UpstreamLayerInfo | null;
}

export interface HubDirectoryState {
  supported: boolean;
  self: { serverId: string; label: string } | null;
  hosts: Array<{
    registrationId: string | null;
    serverId: string | null;
    label: string;
    status: "online" | "offline" | "connecting" | "error" | "disabled";
    enabled: boolean;
    isSelf: boolean;
    autoAligning?: boolean;
    targetDescription?: string;
    lastOnlineAt?: string | null;
    errorMessage?: string | null;
  }>;
  hubSource: HubSourceInfo | null;
}

export interface InspectState {
  state: "loading" | "ready" | "error";
  error?: string;
}

export interface HostBusyState {
  operation: Operation | "remove";
  label: string;
}

export interface HostNote {
  ok: boolean;
  text: string;
  at: string;
}

export interface BatchOutcome {
  finishedAt: string;
  total: number;
  succeeded: number;
  failedServerIds: string[];
  anchorNeededServerIds?: string[];
}

export interface AnchorPromptState {
  serverId: string;
  hostLabel: string;
  overridePatch?: Record<string, KitProfileOverride | null>;
  forceRefreshSnapshot?: boolean;
}

export interface HostViewModel {
  host: HubHost;
  r: ObservationRecord | undefined;
  live: LiveHostInspection | undefined;
  inspectState: InspectState | undefined;
  online: boolean;
  excluded: boolean;
  hubPushPaused: boolean;
  hubPushIncluded: boolean;
  hubAutoPushOn: boolean;
  effectiveDigest: string | null | undefined;
  hasDeployment: boolean;
  targetRev: string | null;
  sourceRev: string | null;
  versionBehind: boolean;
  isPausedBehind: boolean;
  hasFailure: boolean;
  needsAnchorConfirmation: boolean;
  allBlockers: string[];
  unresolvedModelBlockers: InspectionBlocker[];
  autoAdaptableBlockers: InspectionBlocker[];
  hostHasAnyModels: boolean;
  hasPendingOverrideEdits: boolean;
  expectedRolesCount: number;
  rolesReadyCount: number;
  allRolesHealthy: boolean;
  adaptedRoles: RoleInspection[];
  driftedRoles: RoleInspection[];
  isConfirmedSynced: boolean;
  needsAttention: boolean;
  isUnconfirmed: boolean;
}

export interface FleetStats {
  syncableTargets: HostViewModel[];
  attentionCount: number;
  syncedCount: number;
  unconfirmedCount: number;
  pausedHubCount: number;
  offlineOrExcludedCount: number;
  onlineActiveCount: number;
  managedTotalCount: number;
  autoPushActiveCount: number;
}

export function shortSha(sha?: string | null): string | null {
  if (!sha || typeof sha !== "string") return null;
  if (sha.includes("+")) {
    const parts = sha.split("+").filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0].slice(0, 7)}+${parts[1].slice(0, 7)}`;
    }
  }
  return sha.slice(0, 7);
}

export function shortRepo(url: string): string {
  return url
    .replace(/^https?:\/\//, "")
    .replace(/^git@([^:]+):/, "$1/")
    .replace(/\.git$/, "");
}

export function formatLocalTime(iso?: string | null, t?: TranslateFn, locale?: string): string {
  const tr = t ?? defaultZhTranslator;
  if (!iso) return tr("time.noRecord");
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  const timeStr = date.toLocaleTimeString(locale ? [locale] : [], {
    hour: "2-digit",
    minute: "2-digit",
  });
  if (sameDay) return tr("time.todayAt", { time: timeStr });
  return tr("time.monthDayAt", {
    month: date.getMonth() + 1,
    day: date.getDate(),
    time: timeStr,
  });
}

export function describeBlocker(code: string, t?: TranslateFn): string {
  const tr = t ?? defaultZhTranslator;
  switch (code) {
    case "MODEL_OVERRIDE_REQUIRED":
      return tr("errors.blocker.MODEL_OVERRIDE_REQUIRED");
    case "PASEO_CLI_MISSING":
      return tr("errors.blocker.PASEO_CLI_MISSING");
    case "PENDING_CONFLICT":
      return tr("errors.blocker.PENDING_CONFLICT");
    default:
      return code;
  }
}

export function translateBlockers(codes?: readonly string[], t?: TranslateFn): string | null {
  if (!codes || codes.length === 0) return null;
  const tr = t ?? defaultZhTranslator;
  return codes.map((code) => describeBlocker(code, tr)).join(tr("common.listSeparator"));
}

export function describeSyncStatus(status: string, t?: TranslateFn): string {
  const tr = t ?? defaultZhTranslator;
  switch (status) {
    case "applied":
      return tr("errors.syncStatus.applied");
    case "unchanged":
      return tr("errors.syncStatus.unchanged");
    case "recovered":
      return tr("errors.syncStatus.recovered");
    case "failed":
      return tr("errors.syncStatus.failed");
    case "recovery_required":
      return tr("errors.syncStatus.recovery_required");
    default:
      return status;
  }
}

export function describeOperation(operation: Operation, t?: TranslateFn): string {
  const tr = t ?? defaultZhTranslator;
  switch (operation) {
    case "hub_push":
      return tr("errors.operation.hub_push");
    default:
      return String(operation);
  }
}

export function buildHostStatusText(
  vm: HostViewModel,
  options?: { busy?: HostBusyState; t?: TranslateFn; repoConfigured?: boolean },
): string {
  const tr = options?.t ?? defaultZhTranslator;
  if (options?.busy?.label) return options.busy.label;
  if (vm.excluded) return tr("devices.statusExcluded");
  if (vm.host.status === "error") return tr("devices.statusError");
  if (vm.host.status === "connecting" || !vm.host.hasRealServerId)
    return tr("devices.statusConnecting");
  if (vm.host.status === "disabled") return tr("devices.statusDisabled");
  if (!vm.online) return tr("devices.statusOffline");
  if (options?.repoConfigured === false) return tr("devices.statusUnconfigured");
  if (vm.host.autoAligning) return tr("devices.statusAutoAligning");
  if (vm.isPausedBehind) return tr("devices.statusPausedBehind");
  if (vm.needsAttention) {
    return vm.versionBehind &&
      !vm.hasFailure &&
      vm.allBlockers.length === 0 &&
      vm.driftedRoles.length === 0
      ? tr("devices.statusBehind")
      : tr("devices.statusAttention");
  }
  if (vm.isConfirmedSynced) return tr("devices.statusSynced");
  if (vm.isUnconfirmed) return tr("devices.statusUnconfirmed");
  return tr("devices.statusOnline");
}

/**
 * Compares two ISO-8601 timestamps accurately across '+00:00' vs 'Z' and timezone offsets.
 * Returns > 0 if a is newer than b, < 0 if older, 0 if equal.
 */
export function compareIsoTime(a?: string | null, b?: string | null): number {
  const sa = typeof a === "string" ? a : "";
  const sb = typeof b === "string" ? b : "";
  if (!sa && !sb) return 0;
  if (!sa) return -1;
  if (!sb) return 1;
  const ta = Date.parse(sa);
  const tb = Date.parse(sb);
  if (!Number.isNaN(ta) && !Number.isNaN(tb)) {
    return ta === tb ? 0 : ta > tb ? 1 : -1;
  }
  return sa.localeCompare(sb);
}

/**
 * Monotonic merge: ignores stale observations whose lastObservedAt is older than the existing record.
 */
export function mergeObservationRecord(
  existing: ObservationRecord | undefined,
  incoming: ObservationRecord,
): ObservationRecord;
export function mergeObservationRecord(
  existing: ObservationRecord,
  incoming: ObservationRecord | undefined,
): ObservationRecord;
export function mergeObservationRecord(
  existing: ObservationRecord | undefined,
  incoming: ObservationRecord | undefined,
) {
  if (!incoming) return existing;
  if (!existing) return incoming;
  if (
    typeof incoming.lastObservedAt === "string" &&
    incoming.lastObservedAt.length > 0 &&
    typeof existing.lastObservedAt === "string" &&
    existing.lastObservedAt.length > 0 &&
    compareIsoTime(incoming.lastObservedAt, existing.lastObservedAt) < 0
  ) {
    return existing;
  }
  return { ...existing, ...incoming };
}

export function computeFleetTargetRevision(
  cache: Record<string, ObservationRecord>,
  hubSource: HubSourceInfo | null,
): { revision: string | null; observedAt: string } {
  const obsTargetTimestamp = (r: ObservationRecord): string =>
    typeof r?.lastSyncAt === "string" && r.lastSyncAt.length > 0
      ? r.lastSyncAt
      : typeof r?.lastObservedAt === "string"
        ? r.lastObservedAt
        : "";
  const sortedTargetObs = Object.values(cache)
    .filter((r) => typeof r?.targetRevision === "string" && r.targetRevision.length >= 7)
    .sort((a, b) => compareIsoTime(obsTargetTimestamp(b), obsTargetTimestamp(a)));

  if (hubSource?.sourceRevision) {
    // Pure Hub-First: hubSource is authoritative unless an observation records a strictly newer push (lastSyncAt).
    const newestSyncedObs = sortedTargetObs.find(
      (r) => typeof r?.lastSyncAt === "string" && r.lastSyncAt.length > 0,
    );
    if (
      newestSyncedObs &&
      hubSource.fetchedAt &&
      compareIsoTime(newestSyncedObs.lastSyncAt, hubSource.fetchedAt) > 0
    ) {
      return {
        revision: newestSyncedObs.targetRevision ?? null,
        observedAt: obsTargetTimestamp(newestSyncedObs),
      };
    }
    return { revision: hubSource.sourceRevision, observedAt: hubSource.fetchedAt ?? "" };
  }
  if (sortedTargetObs[0]?.targetRevision) {
    return {
      revision: sortedTargetObs[0].targetRevision,
      observedAt: obsTargetTimestamp(sortedTargetObs[0]),
    };
  }
  return {
    revision: null,
    observedAt: "",
  };
}

export function buildHubHosts(hubDirectory: HubDirectoryState): HubHost[] {
  if (!hubDirectory.supported) return [];
  const out: HubHost[] = [];
  const seen = new Set<string>();
  for (const h of hubDirectory.hosts) {
    const hasReal = Boolean(h.serverId);
    const key = h.serverId ?? `reg:${h.registrationId ?? h.label}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      serverId: key,
      hasRealServerId: hasReal,
      label: h.label || key,
      status: h.status,
      isSelf: h.isSelf,
      autoAligning: Boolean(h.autoAligning),
      registrationId: h.registrationId,
      targetDescription: h.targetDescription,
      errorMessage: h.errorMessage,
    });
  }
  return out;
}

interface HostViewInput {
  host: HubHost;
  observation: ObservationRecord | undefined;
  live: LiveHostInspection | undefined;
  inspectState: InspectState | undefined;
  policy: EnrollmentPolicy;
  hubProfilesCount: number;
  expectedMcpEnabled?: boolean;
  fleetTargetRevision: string | null;
  fleetTargetObservedAt: string;
  pendingOverrides: Record<string, KitProfileOverride | null> | undefined;
}

function deploymentState({
  observation: r,
  live,
  fleetTargetRevision,
  fleetTargetObservedAt,
}: HostViewInput) {
  const cacheNewer =
    Boolean(r?.installedDigest) &&
    (!live?.installedDigest || compareIsoTime(r?.lastObservedAt, live?.inspectedAt) >= 0);
  const effectiveDigest: string | null | undefined = cacheNewer
    ? r?.installedDigest
    : (live?.installedDigest ?? r?.installedDigest);

  const hasDeployment = Boolean(effectiveDigest || r?.sourceRevision);

  const obsTargetStrictlyNewer = Boolean(
    r?.targetRevision &&
      r?.lastSyncAt &&
      fleetTargetObservedAt &&
      compareIsoTime(r.lastSyncAt, fleetTargetObservedAt) > 0,
  );
  const targetRev: string | null =
    fleetTargetRevision && !obsTargetStrictlyNewer
      ? fleetTargetRevision
      : (r?.targetRevision ?? fleetTargetRevision);
  const sourceRev: string | null = r?.sourceRevision ?? null;
  const versionBehind = Boolean(hasDeployment && sourceRev && targetRev && sourceRev !== targetRev);
  const needsAnchorConfirmation = Boolean(
    r?.lastError && /ANCHOR_CONFIRMATION_REQUIRED|初始化工作区/.test(String(r.lastError)),
  );
  const hasFailure = Boolean(r?.lastError) || r?.status === "failed";
  return {
    effectiveDigest,
    hasDeployment,
    targetRev,
    sourceRev,
    versionBehind,
    needsAnchorConfirmation,
    hasFailure,
  };
}

function blockerState({ observation: r, live, pendingOverrides }: HostViewInput) {
  const hardLiveBlockers = (live?.blockers ?? []).filter((b) => !b.autoMatch);
  const allBlockers: string[] = [
    ...new Set([...(r?.blockers ?? []), ...hardLiveBlockers.map((b) => b.code)]),
  ];
  const unresolvedModelBlockers = (live?.blockers ?? []).filter((b) => {
    const staged = pendingOverrides?.[b.profileId];
    if (staged && typeof staged === "object" && staged.model && (staged.provider ?? b.provider)) {
      return false;
    }
    return !b.autoMatch?.model;
  });
  const autoAdaptableBlockers = (live?.blockers ?? []).filter(
    (b) => !pendingOverrides?.[b.profileId]?.model && Boolean(b.autoMatch?.model),
  );
  const hostHasAnyModels = Boolean(
    Object.values(live?.catalog ?? {}).some((arr) => Array.isArray(arr) && arr.length > 0) ||
      (live?.providers ?? []).some((p) => p.available && p.modelCount > 0),
  );
  const hasPendingOverrideEdits = Boolean(
    pendingOverrides && Object.keys(pendingOverrides).length > 0,
  );
  return {
    allBlockers,
    unresolvedModelBlockers,
    autoAdaptableBlockers,
    hostHasAnyModels,
    hasPendingOverrideEdits,
  };
}

function roleHealth({ live, hubProfilesCount, expectedMcpEnabled = true }: HostViewInput) {
  const activeStatuses = live?.roleStatuses?.filter((role) => role.state !== "skipped") ?? [];
  const expectedRolesCount =
    live && live.roleStatuses.length > 0
      ? activeStatuses.length
      : hubProfilesCount || DEFAULT_SHARED_PROFILES.length;
  const rolesReadyCount =
    activeStatuses.filter(
      (role) => role.installed && (role.state === "synced" || role.state === "adapted"),
    ).length;
  const skippedClean =
    live?.roleStatuses?.every((role) => role.state !== "skipped" || !role.installed) ?? true;
  const allRolesHealthy =
    Boolean(live) &&
    expectedRolesCount > 0 &&
    rolesReadyCount === expectedRolesCount &&
    skippedClean &&
    live!.skillMounted &&
    (!expectedMcpEnabled || live!.mcpEnabled);
  const adaptedRoles = activeStatuses.filter((role) => role.state === "adapted");
  const driftedRoles = activeStatuses.filter((role) => role.state === "drifted");
  return { expectedRolesCount, rolesReadyCount, allRolesHealthy, adaptedRoles, driftedRoles };
}

function deploymentHasIssues(
  deployment: ReturnType<typeof deploymentState>,
  blockers: ReturnType<typeof blockerState>,
  roles: ReturnType<typeof roleHealth>,
) {
  return !deployment.hasDeployment || deployment.hasFailure || blockers.allBlockers.length > 0 ||
    blockers.autoAdaptableBlockers.length > 0 || roles.driftedRoles.length > 0;
}

export function deriveHostViewModel(params: HostViewInput): HostViewModel {
  const { host: h, observation: r, live, inspectState, policy: values } = params;
  const deployment = deploymentState(params);
  const { targetRev, sourceRev, versionBehind } = deployment;
  const blockers = blockerState(params);
  const roles = roleHealth(params);
  const hasIssues = deploymentHasIssues(deployment, blockers, roles);
  const { allRolesHealthy } = roles;
  const online = h.status === "online" && h.hasRealServerId;
  const excluded = (values.excludedServerIds ?? []).includes(h.serverId);

  const repoConfigured = isRepositoryConfigured(values.repository);
  const hubPushPaused = (values.hubAutoPushPausedServerIds ?? []).includes(h.serverId);
  const hubPushIncluded = Boolean(h.hasRealServerId && !excluded && !hubPushPaused);
  const hubAutoPushOn = Boolean(hubPushIncluded && values.hubAutoPush);

  const managed = repoConfigured && !excluded;
  const isPausedBehind = managed && hubPushPaused && versionBehind;
  const liveUnhealthy = Boolean(repoConfigured && live && !allRolesHealthy && !isPausedBehind);

  const isConfirmedSynced = Boolean(
    managed &&
      h.status !== "error" &&
      !hasIssues &&
      !versionBehind &&
      sourceRev &&
      sourceRev === targetRev &&
      (!live || allRolesHealthy),
  );

  const needsAttention = Boolean(
    !excluded &&
      (h.status === "error" ||
        (repoConfigured &&
          online &&
          !h.autoAligning &&
          (hasIssues || (versionBehind && !hubPushPaused) || liveUnhealthy))),
  );

  const isUnconfirmed = Boolean(
    managed &&
      !needsAttention &&
      !isConfirmedSynced &&
      !isPausedBehind &&
      online &&
      !h.autoAligning,
  );

  return {
    host: h,
    r,
    live,
    inspectState,
    online,
    excluded,
    hubPushPaused,
    hubPushIncluded,
    hubAutoPushOn,
    ...deployment,
    ...blockers,
    ...roles,
    isPausedBehind,
    isConfirmedSynced,
    needsAttention,
    isUnconfirmed,
  };
}

export function sortHostModels(models: readonly HostViewModel[]): HostViewModel[] {
  const tierOf = (m: HostViewModel): number => {
    if (m.excluded) return 4;
    if (m.host.status === "error") return 0;
    if (!m.host.hasRealServerId) return 1;
    if (!m.online) return 3;
    if (m.needsAttention) return 0;
    return 2;
  };
  const isHardIssue = (m: HostViewModel): boolean =>
    m.host.status === "error" ||
    m.unresolvedModelBlockers.length > 0 ||
    m.hasFailure ||
    m.allBlockers.length > 0;

  return [...models].sort((a, b) => {
    const ta = tierOf(a);
    const tb = tierOf(b);
    if (ta !== tb) return ta - tb;
    if (ta === 0) {
      const ha = isHardIssue(a) ? 0 : 1;
      const hb = isHardIssue(b) ? 0 : 1;
      if (ha !== hb) return ha - hb;
    }
    if (a.host.isSelf !== b.host.isSelf) return a.host.isSelf ? -1 : 1;
    const byLabel = a.host.label.localeCompare(b.host.label, undefined, { numeric: true });
    if (byLabel !== 0) return byLabel;
    return a.host.serverId.localeCompare(b.host.serverId);
  });
}

export function computeFleetStats(models: readonly HostViewModel[]): FleetStats {
  const syncableTargets = models.filter(
    (m) => m.online && m.host.hasRealServerId && !m.excluded && !m.hubPushPaused,
  );
  return {
    syncableTargets,
    attentionCount: models.filter((m) => m.needsAttention).length,
    syncedCount: models.filter((m) => m.isConfirmedSynced).length,
    unconfirmedCount: models.filter((m) => m.isUnconfirmed).length,
    pausedHubCount: models.filter((m) => m.host.hasRealServerId && !m.excluded && m.hubPushPaused)
      .length,
    offlineOrExcludedCount: models.filter((m) => !m.online || m.excluded).length,
    onlineActiveCount: models.filter((m) => m.online && !m.excluded).length,
    managedTotalCount: models.filter((m) => !m.excluded).length,
    autoPushActiveCount: models.filter((m) => m.hubAutoPushOn).length,
  };
}
