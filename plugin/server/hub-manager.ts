import type { PluginHandlerContext, PluginSettings } from "@getpaseo/plugin/server";
import {
  executeHubSnapshotPush,
  inspectHostViaRpc,
  resolveModeIdForProvider,
  type Rpc,
} from "../shared/remote-ops.ts";
import * as c from "../shared/contracts.ts";
import { DEFAULT_SHARED_PROFILES } from "../shared/manifest.ts";
import {
  canonicalRepoId,
  DEFAULT_UPSTREAM_REPOSITORY,
  isRepositoryConfigured,
  PolicySchema,
  type EnrollmentPolicy,
} from "../shared/settings.ts";
import type { EnrollmentLeaseCoordinator, ObservationStore } from "./coordinator.ts";
import {
  buildCompressedPushPayload,
  clearHubSnapshotCache,
  clearHubWriteProbeCache,
  extractKitSkillsFromSnapshot,
  fetchHubSnapshot,
  formatShortRevision,
  getWriteProbeCacheGeneration,
  hasLocalMirrorCheckout,
  HubRepoUninitializedError,
  initHubKit,
  peekCachedWriteProbe,
  probeGitWriteAccess,
  publishHubKit,
  readCachedMirrorSnapshot,
  readCachedMirrorSummary,
  UpstreamFetchError,
  type CachedMirrorSummary,
  type FetchHubSnapshotOptions,
  type GitWriteProbeResult,
  type HubInitKind,
  type HubSnapshot,
  type InitHubKitOptions,
  type InitHubKitResult,
  type ProbeGitWriteAccessOptions,
  type PublishHubKitOptions,
  type PublishHubKitResult,
  type StarterProfileSeed,
} from "./hub-sync.ts";
import { PluginVersionChecker } from "./version-check.ts";

type PaseoApi = PluginHandlerContext["paseo"];

export interface HubHostItem {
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
  [key: string]: unknown;
}

export interface HubSourceSummary {
  repository: string;
  branch: string;
  sourceRevision: string | null;
  privateRevision?: string | null;
  fetchedAt: string | null;
  error: string | null;
  profiles?: any[];
  skills?: string[];
  enablePaseoTools?: boolean;
  extends?: c.ExtendsConfig | null;
  upstream?: c.UpstreamLayerInfo | null;
  [key: string]: unknown;
}

export interface HubManagerDeps {
  leases: EnrollmentLeaseCoordinator;
  store: ObservationStore;
  settings: PluginSettings<typeof PolicySchema>;
  fetchSnapshot?: (options: FetchHubSnapshotOptions) => Promise<HubSnapshot>;
  probeWriteAccess?: (options: ProbeGitWriteAccessOptions) => Promise<GitWriteProbeResult>;
  publishKitFn?: (options: PublishHubKitOptions) => Promise<PublishHubKitResult>;
  initKitFn?: (options: InitHubKitOptions) => Promise<InitHubKitResult>;
  readCachedSnapshot?: (
    repository: string,
    branch: string,
    options?: { allowLocalForTesting?: boolean; locale?: c.ExtendsLocale },
  ) => Promise<HubSnapshot | null>;
  peekWriteProbe?: (
    repository: string,
    branch: string,
  ) => { result: GitWriteProbeResult; fresh: boolean } | null;
  hasLocalMirror?: (repository: string, branch: string) => boolean;
  prewarmWriteProbe?: boolean;
  autoPushPollMs?: number;
  pendingAutoAlignPollMs?: number;
  allowLocalExtendsForTesting?: boolean;
  versionChecker?: PluginVersionChecker;
}

function sanitizeErrorMessage(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  const cleaned = raw.replace(/\s+/g, " ").trim();
  if (!cleaned) return fallback;
  if (/password|token|secret|private.?key|authorization|cookie|paseo:\/\//i.test(cleaned)) {
    return fallback;
  }
  return cleaned.slice(0, 240);
}

const ANCHOR_CONFIRMATION_HINT = "空设备首次推送需点「初始化目录」确认以 ~ 初始化工作区";
const AUTO_PUSH_CONCURRENCY = 4;

class ModelOverrideRequiredError extends Error {
  readonly code = "MODEL_OVERRIDE_REQUIRED" as const;
  readonly providerFingerprint: string;
  constructor(message: string, providerFingerprint: string) {
    super(message);
    this.name = "ModelOverrideRequiredError";
    this.providerFingerprint = providerFingerprint;
  }
}

function computeProviderCatalogFingerprint(inspection: {
  catalog?: Record<string, Array<{ id: string; thinkingOptions?: Array<{ id: string }> }>>;
  providers?: Array<{ id: string; available: boolean; status?: string; enabled?: boolean; modelCount?: number }>;
}): string {
  const provParts = [...(inspection.providers ?? [])]
    .map(
      (p) =>
        `${p.id}:${p.available ? 1 : 0}:${p.status ?? ""}:${p.enabled === false ? 0 : 1}:${p.modelCount ?? 0}`,
    )
    .sort();
  const catParts = Object.keys(inspection.catalog ?? {})
    .sort()
    .map((pid) => {
      const models = (inspection.catalog?.[pid] ?? [])
        .map((m) => {
          const th = (m.thinkingOptions ?? []).map((t) => t.id).sort().join(",");
          return `${m.id}(${th})`;
        })
        .sort()
        .join("|");
      return `${pid}=[${models}]`;
    });
  return `${provParts.join(";")}##${catParts.join(";")}`;
}

function isModelOverrideErrorMessage(msg: string | null | undefined): boolean {
  if (!msg) return false;
  return /默认\s*Provider\s*不可用|缺少可用模型|MODEL_OVERRIDE_REQUIRED/.test(msg);
}

function formatAutoPushError(error: unknown, fallback: string): string {
  const rawMsg = error instanceof Error ? error.message : String(error ?? "");
  if (/ANCHOR_CONFIRMATION_REQUIRED/.test(rawMsg)) {
    return ANCHOR_CONFIRMATION_HINT;
  }
  return sanitizeErrorMessage(error, fallback);
}

function mergeRoleOverrides(
  inspection: {
    roleStatuses: Array<{ id: string; state: string; defaultAvailable?: boolean }>;
    detectedOverrides: Record<string, any>;
    autoMatchedOverrides: Record<string, any>;
  },
  explicitOverrides: Record<string, any>,
  autoAdapt: boolean,
): Record<string, any> {
  const clearOverrides: Record<string, null> = {};
  for (const role of inspection.roleStatuses) {
    if (
      role.state === "synced" ||
      role.state === "drifted" ||
      (role.state === "missing" && role.defaultAvailable)
    ) {
      clearOverrides[role.id] = null;
    }
  }
  const effective: Record<string, any> = {
    ...clearOverrides,
    ...inspection.detectedOverrides,
    ...(autoAdapt ? inspection.autoMatchedOverrides : {}),
  };
  for (const [roleId, patch] of Object.entries(explicitOverrides)) {
    if (patch === null) {
      effective[roleId] = null;
    } else if (patch && typeof patch === "object") {
      const isFullReplace =
        typeof patch.provider === "string" &&
        patch.provider.trim().length > 0 &&
        typeof patch.model === "string" &&
        patch.model.trim().length > 0;
      const base = effective[roleId];
      effective[roleId] =
        !isFullReplace && base && typeof base === "object"
          ? { ...base, ...patch }
          : { ...patch };
    }
  }
  return effective;
}

export class HubManager {
  private readonly leases: EnrollmentLeaseCoordinator;
  private readonly store: ObservationStore;
  private readonly settings: PluginSettings<typeof PolicySchema>;
  private readonly fetchSnapshotFn: (options: FetchHubSnapshotOptions) => Promise<HubSnapshot>;
  private readonly probeWriteAccessFn: (options: ProbeGitWriteAccessOptions) => Promise<GitWriteProbeResult>;
  private readonly publishKitFn: (options: PublishHubKitOptions) => Promise<PublishHubKitResult>;
  private readonly initKitFn: (options: InitHubKitOptions) => Promise<InitHubKitResult>;
  private readonly readCachedSnapshotFn: (
    repository: string,
    branch: string,
    options?: { allowLocalForTesting?: boolean; locale?: c.ExtendsLocale },
  ) => Promise<HubSnapshot | null>;
  private readonly peekWriteProbeFn: (
    repository: string,
    branch: string,
  ) => { result: GitWriteProbeResult; fresh: boolean } | null;
  private readonly hasLocalMirrorFn: (repository: string, branch: string) => boolean;
  private readonly prewarmWriteProbeEnabled: boolean;
  private readonly allowLocalExtendsForTesting: boolean;
  private readonly versionChecker: PluginVersionChecker;
  private readonly unsubscribeSettings: (() => void) | null = null;
  private lastPolicyKey: string | null = null;
  private lastSource: HubSourceSummary | null = null;
  private lastSourceLocale: c.ExtendsLocale | undefined = undefined;
  private lastSnapshot: HubSnapshot | null = null;
  private lastSnapshotLocale: c.ExtendsLocale | undefined = undefined;
  private capturedPaseo: PaseoApi | null = null;
  private autoPushTimer: ReturnType<typeof setInterval> | null = null;
  private initialAutoPushTimer: ReturnType<typeof setTimeout> | null = null;
  private autoPushRunning = false;
  private lastAutoPushRunAt = 0;
  private readonly autoPushPollMs: number;
  private readonly pendingAutoAlignPollMs: number;
  private pendingAutoAlignTimer: ReturnType<typeof setInterval> | null = null;
  private pendingAutoAlignPolling = false;
  private disposed = false;
  private hostGenerations = new Map<string, number>();
  private modelBlockedRevisions = new Map<
    string,
    { targetRevision: string; providerFingerprint: string | null }
  >();
  private pendingAutoAlignRegs = new Map<string, number>();
  private autoAlignInFlight = new Set<string>();
  private autoAlignPromises = new Set<Promise<void>>();
  private writeProbeMemory = new Map<
    string,
    { gen: number; expiresAt: number; result: GitWriteProbeResult }
  >();
  private prewarmInFlight = new Set<string>();
  private prewarmPromises = new Set<Promise<void>>();
  private prewarmFailCooldown = new Map<string, number>();

  constructor(deps: HubManagerDeps) {
    this.leases = deps.leases;
    this.store = deps.store;
    this.settings = deps.settings;
    this.fetchSnapshotFn = deps.fetchSnapshot ?? fetchHubSnapshot;
    this.probeWriteAccessFn = deps.probeWriteAccess ?? probeGitWriteAccess;
    this.publishKitFn = deps.publishKitFn ?? publishHubKit;
    this.initKitFn = deps.initKitFn ?? initHubKit;
    this.readCachedSnapshotFn =
      deps.readCachedSnapshot ??
      ((repo, branch, opts) => readCachedMirrorSnapshot(repo, branch, undefined, "git", opts));
    this.peekWriteProbeFn = deps.peekWriteProbe ?? peekCachedWriteProbe;
    this.hasLocalMirrorFn = deps.hasLocalMirror ?? hasLocalMirrorCheckout;
    this.autoPushPollMs = deps.autoPushPollMs ?? 60_000;
    this.prewarmWriteProbeEnabled = deps.prewarmWriteProbe ?? this.autoPushPollMs > 0;
    this.allowLocalExtendsForTesting = Boolean(deps.allowLocalExtendsForTesting);
    this.versionChecker = deps.versionChecker ?? new PluginVersionChecker();
    this.pendingAutoAlignPollMs =
      deps.pendingAutoAlignPollMs ?? (this.autoPushPollMs > 0 ? Math.min(3_000, this.autoPushPollMs) : 0);
    if (typeof this.settings.subscribe === "function") {
      this.unsubscribeSettings = this.settings.subscribe((state: any) => {
        if (state?.status === "ready" && state.values) {
          const nextKey = `${state.values.repository}\0${state.values.branch}`;
          if (this.lastPolicyKey !== null && this.lastPolicyKey !== nextKey) {
            clearHubWriteProbeCache();
            this.writeProbeMemory.clear();
            this.prewarmFailCooldown.clear();
          }
          this.lastPolicyKey = nextKey;
        } else {
          this.lastPolicyKey = null;
          clearHubWriteProbeCache();
          this.writeProbeMemory.clear();
          this.prewarmFailCooldown.clear();
        }
      });
    }
  }

  private hostGen(serverId: string): number {
    return this.hostGenerations.get(serverId) ?? 0;
  }

  private sameSource(
    item: { repository: string; branch: string } | null,
    policy: { repository: string; branch: string },
  ): boolean {
    return item !== null && item.repository === policy.repository && item.branch === policy.branch;
  }

  private sameSnapshotForPolicy(
    policy: Pick<EnrollmentPolicy, "repository" | "branch" | "locale">,
  ): boolean {
    return this.sameSource(this.lastSnapshot, policy) && this.lastSnapshotLocale === policy.locale;
  }

  private sameSourceForPolicy(
    policy: Pick<EnrollmentPolicy, "repository" | "branch" | "locale">,
  ): boolean {
    return this.sameSource(this.lastSource, policy) && this.lastSourceLocale === policy.locale;
  }

  private buildCacheReadOpts(
    policy: Pick<EnrollmentPolicy, "locale">,
  ): { allowLocalForTesting?: boolean; locale?: c.ExtendsLocale } | undefined {
    if (!this.allowLocalExtendsForTesting && !policy.locale) return undefined;
    return {
      ...(this.allowLocalExtendsForTesting ? { allowLocalForTesting: true } : {}),
      ...(policy.locale ? { locale: policy.locale } : {}),
    };
  }

  private shouldSkipModelBlockedAutoPush(
    serverId: string,
    obs: c.ObservationRecord | undefined,
    targetRevision: string,
  ): boolean {
    const mem = this.modelBlockedRevisions.get(serverId);
    if (mem && mem.targetRevision === targetRevision) {
      return true;
    }
    if (!obs) return false;
    const sameRevision =
      obs.targetRevision === targetRevision || obs.sourceRevision === targetRevision;
    if (!sameRevision) return false;
    return (
      Boolean(obs.blockers?.includes("MODEL_OVERRIDE_REQUIRED")) ||
      Boolean(obs.rpcBlockers?.includes("MODEL_OVERRIDE_REQUIRED")) ||
      (obs.status === "failed" && isModelOverrideErrorMessage(obs.lastError))
    );
  }

  private localRpc(guard?: { serverId: string; gen: number }): Rpc {
    const dispatch = async (name: string, input: unknown) => {
      switch (name) {
        case c.leaseClaimRpc.name:
          return this.leases.claim(c.leaseClaimRpc.input.parse(input));
        case c.leaseRenewRpc.name:
          return this.leases.renew(c.leaseRenewRpc.input.parse(input));
        case c.leaseReleaseRpc.name:
          return this.leases.release(c.leaseReleaseRpc.input.parse(input));
        case c.observationRecordRpc.name: {
          const record = c.sanitizeObservationRecord(input);
          if (guard && record.serverId === guard.serverId && this.hostGen(guard.serverId) !== guard.gen) return record;
          return this.store.record(record);
        }
        case c.observationListRpc.name:
          return this.store.list();
        default:
          throw Error(`Unsupported internal RPC: ${name}`);
      }
    };
    return async (contract, input) => contract.output.parse(await dispatch(contract.name, input));
  }

  private async readPolicy(): Promise<EnrollmentPolicy> {
    const state = await this.settings.read();
    const values = state.status === "ready" ? state.values : PolicySchema.parse({});
    const nextKey = `${values.repository}\0${values.branch}`;
    if (this.lastPolicyKey !== null && this.lastPolicyKey !== nextKey) {
      clearHubWriteProbeCache();
      this.writeProbeMemory.clear();
      this.prewarmFailCooldown.clear();
    }
    this.lastPolicyKey = nextKey;
    return values;
  }

  private peekWriteProbe(
    repository: string,
    branch: string,
  ): { result: GitWriteProbeResult; fresh: boolean } | null {
    const direct = this.peekWriteProbeFn(repository, branch);
    if (direct?.fresh) return direct;
    const key = `${repository}\0${branch}`;
    const mem = this.writeProbeMemory.get(key);
    if (mem && mem.gen === getWriteProbeCacheGeneration()) {
      return { result: mem.result, fresh: mem.expiresAt > Date.now() };
    }
    return direct ?? null;
  }

  private recordWriteProbeMemory(
    repository: string,
    branch: string,
    result: GitWriteProbeResult,
    capturedGen: number,
  ): void {
    if (this.disposed || capturedGen !== getWriteProbeCacheGeneration()) return;
    const ttl = result.writable ? 5 * 60_000 : 10_000;
    this.writeProbeMemory.set(`${repository}\0${branch}`, {
      gen: capturedGen,
      expiresAt: Date.now() + ttl,
      result,
    });
  }

  private async runWriteProbe(
    policy: { repository: string; branch: string },
    forceRefresh: boolean,
  ): Promise<GitWriteProbeResult> {
    const capturedGen = getWriteProbeCacheGeneration();
    const res = await this.probeWriteAccessFn({
      repository: policy.repository,
      branch: policy.branch,
      forceRefresh,
    });
    this.recordWriteProbeMemory(policy.repository, policy.branch, res, capturedGen);
    return res;
  }

  private schedulePrewarmWriteProbe(policy: { repository: string; branch: string }): void {
    if (this.disposed || !this.prewarmWriteProbeEnabled || !this.capturedPaseo?.hosts?.list) {
      return;
    }
    const existing = this.peekWriteProbe(policy.repository, policy.branch);
    if (existing?.fresh) return;
    const mirrorExists =
      this.sameSource(this.lastSnapshot, policy) ||
      this.hasLocalMirrorFn(policy.repository, policy.branch);
    if (!mirrorExists) return;
    const key = `${policy.repository}\0${policy.branch}`;
    if (this.prewarmInFlight.has(key)) return;
    if ((this.prewarmFailCooldown.get(key) ?? 0) > Date.now()) return;

    this.prewarmInFlight.add(key);
    const capturedGen = getWriteProbeCacheGeneration();
    const task = (async () => {
      try {
        const res = await this.runWriteProbe(policy, false);
        if (!this.disposed && capturedGen === getWriteProbeCacheGeneration()) {
          if (!res.writable) {
            this.prewarmFailCooldown.set(key, Date.now() + 60_000);
          } else {
            this.prewarmFailCooldown.delete(key);
          }
        }
      } catch {
        if (!this.disposed && capturedGen === getWriteProbeCacheGeneration()) {
          this.prewarmFailCooldown.set(key, Date.now() + 60_000);
        }
      } finally {
        this.prewarmInFlight.delete(key);
      }
    })();
    this.prewarmPromises.add(task);
    void task.finally(() => {
      this.prewarmPromises.delete(task);
    });
  }

  async flushPrewarmWriteProbes(): Promise<void> {
    while (this.prewarmPromises.size > 0) {
      await Promise.allSettled([...this.prewarmPromises]);
    }
  }

  private async getExpectedKit(
    policy: EnrollmentPolicy,
  ): Promise<{ profiles: any[]; skills?: string[]; sourceRevision?: string | null }> {
    if (!isRepositoryConfigured(policy.repository)) {
      return { profiles: DEFAULT_SHARED_PROFILES as any[], sourceRevision: null };
    }
    if (this.sameSnapshotForPolicy(policy)) {
      return {
        profiles: this.lastSnapshot!.bundle.profiles,
        skills: this.lastSnapshot!.skills,
        sourceRevision: this.lastSnapshot!.sourceRevision,
      };
    }
    if (this.sameSourceForPolicy(policy) && this.lastSource!.profiles?.length) {
      return {
        profiles: this.lastSource!.profiles,
        skills: this.lastSource!.skills,
        sourceRevision: this.lastSource!.sourceRevision,
      };
    }
    const cached: CachedMirrorSummary = await readCachedMirrorSummary(
      policy.repository,
      policy.branch,
      undefined,
      "git",
      this.buildCacheReadOpts(policy),
    ).catch((): CachedMirrorSummary => ({
      sourceRevision: null,
    }));
    if (cached.profiles?.length) {
      return {
        profiles: cached.profiles,
        skills: cached.skills,
        sourceRevision: cached.sourceRevision,
      };
    }
    try {
      const snap = await this.ensureSnapshot(false);
      return {
        profiles: snap.bundle.profiles,
        skills: snap.skills,
        sourceRevision: snap.sourceRevision,
      };
    } catch {
      return { profiles: DEFAULT_SHARED_PROFILES as any[], sourceRevision: null };
    }
  }

  bindRuntime(paseo?: PaseoApi | null): void {
    if (!paseo || this.disposed) return;
    const firstBind = !this.capturedPaseo;
    this.capturedPaseo = paseo;
    if (!this.autoPushTimer && this.autoPushPollMs > 0) {
      this.autoPushTimer = setInterval(() => {
        void this.maybeRunScheduledAutoPush().catch((err) => {
          console.error(
            `[paseo-fleet] scheduled auto-push tick error: ${sanitizeErrorMessage(err, "auto-push tick failed")}`,
          );
        });
      }, this.autoPushPollMs);
      this.autoPushTimer.unref?.();
    }
    if (firstBind && !this.initialAutoPushTimer && this.autoPushPollMs > 0) {
      this.initialAutoPushTimer = setTimeout(() => {
        this.initialAutoPushTimer = null;
        void this.maybeRunScheduledAutoPush().catch((err) => {
          console.error(
            `[paseo-fleet] initial auto-push tick error: ${sanitizeErrorMessage(err, "auto-push tick failed")}`,
          );
        });
      }, Math.min(3_000, this.autoPushPollMs));
      this.initialAutoPushTimer.unref?.();
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.unsubscribeSettings) {
      try {
        this.unsubscribeSettings();
      } catch {
        // Ignore settings unsubscribe errors on teardown.
      }
    }
    if (this.initialAutoPushTimer) {
      clearTimeout(this.initialAutoPushTimer);
      this.initialAutoPushTimer = null;
    }
    if (this.autoPushTimer) {
      clearInterval(this.autoPushTimer);
      this.autoPushTimer = null;
    }
    this.stopPendingAutoAlignWatcher();
    this.capturedPaseo = null;
    this.pendingAutoAlignRegs.clear();
    this.modelBlockedRevisions.clear();
    this.writeProbeMemory.clear();
    this.prewarmInFlight.clear();
    this.prewarmFailCooldown.clear();
    clearHubSnapshotCache();
  }

  private stopPendingAutoAlignWatcher(): void {
    if (this.pendingAutoAlignTimer) {
      clearInterval(this.pendingAutoAlignTimer);
      this.pendingAutoAlignTimer = null;
    }
  }

  private pruneExpiredPendingRegs(): void {
    const now = Date.now();
    for (const [regId, exp] of this.pendingAutoAlignRegs.entries()) {
      if (exp <= now) this.pendingAutoAlignRegs.delete(regId);
    }
    if (this.pendingAutoAlignRegs.size === 0) {
      this.stopPendingAutoAlignWatcher();
    }
  }

  private ensurePendingAutoAlignWatcher(): void {
    if (this.disposed || this.pendingAutoAlignRegs.size === 0 || this.pendingAutoAlignPollMs <= 0) {
      return;
    }
    if (this.pendingAutoAlignTimer) return;
    this.pendingAutoAlignTimer = setInterval(() => {
      this.pruneExpiredPendingRegs();
      if (this.disposed || this.pendingAutoAlignRegs.size === 0 || !this.capturedPaseo) {
        this.stopPendingAutoAlignWatcher();
        return;
      }
      if (this.pendingAutoAlignPolling) return;
      this.pendingAutoAlignPolling = true;
      void this.listHosts(this.capturedPaseo, { refreshSnapshot: false })
        .catch(() => {
          // Transient poll error; retry on next tick until TTL expires.
        })
        .finally(() => {
          this.pendingAutoAlignPolling = false;
          this.pruneExpiredPendingRegs();
        });
    }, this.pendingAutoAlignPollMs);
    this.pendingAutoAlignTimer.unref?.();
  }

  async flushPendingAutoAlign(): Promise<void> {
    if (this.autoAlignPromises.size === 0) return;
    await Promise.allSettled([...this.autoAlignPromises]);
  }

  private scheduleAutoAlignHost(paseo: PaseoApi, serverId: string, label: string): void {
    if (this.disposed || this.autoAlignInFlight.has(serverId)) return;
    const gen = this.hostGen(serverId);
    this.autoAlignInFlight.add(serverId);
    const task = (async () => {
      try {
        const policy = await this.readPolicy();
        if (
          this.disposed ||
          this.hostGen(serverId) !== gen ||
          !policy.hubAutoPush ||
          !isRepositoryConfigured(policy.repository) ||
          policy.excludedServerIds.includes(serverId) ||
          policy.hubAutoPushPausedServerIds.includes(serverId)
        ) {
          return;
        }
        let snapshot: HubSnapshot;
        try {
          snapshot = await this.ensureSnapshot(false);
        } catch (snapErr) {
          if (this.disposed || this.hostGen(serverId) !== gen) return;
          if (this.sameSnapshotForPolicy(policy)) {
            snapshot = this.lastSnapshot!;
          } else {
            const msg = sanitizeErrorMessage(snapErr, "新设备自动首推拉取配置源失败");
            console.error(`[paseo-fleet] auto-align snapshot fetch failed for ${label} (${serverId}): ${msg}`);
            try {
              this.store.record({
                serverId,
                label,
                online: true,
                observationKind: "remote",
                syncMode: "hub_push",
                status: "failed",
                probeBlockers: [],
                lastObservedAt: new Date().toISOString(),
                lastError: msg,
              });
            } catch {
              // Non-fatal observation write error.
            }
            return;
          }
        }
        if (this.disposed || this.hostGen(serverId) !== gen || !this.sameSource(snapshot, policy)) return;
        const existing = this.store.list().find((r) => r.serverId === serverId);
        if (
          existing?.sourceRevision === snapshot.sourceRevision &&
          !existing?.lastError &&
          existing?.status !== "failed" &&
          !(existing?.blockers?.length)
        ) {
          return;
        }
        try {
          const pushed = await this.pushHost(paseo, {
            targetServerId: serverId,
            clientInstanceId: "hub_autoalign",
            label,
            forceRefresh: false,
            autoAdaptModels: true,
            snapshotOverride: snapshot,
          });
          if (pushed.observation?.status !== "failed" && !pushed.observation?.lastError) {
            console.log(
              `[paseo-fleet] auto-aligned new host ${label} (${serverId}) -> ${formatShortRevision(snapshot.sourceRevision)}`,
            );
          }
        } catch (err) {
          if (this.disposed) return;
          const rawMsg = err instanceof Error ? err.message : String(err ?? "");
          if (/Host lease busy|Another configuration update is running/i.test(rawMsg)) {
            return;
          }
          const msg = formatAutoPushError(err, "新设备自动首推失败");
          console.error(`[paseo-fleet] auto-align failed for ${label} (${serverId}): ${msg}`);
          if (!this.disposed && this.hostGen(serverId) === gen) {
            try {
              const nowIso = new Date().toISOString();
              if (err instanceof ModelOverrideRequiredError) {
                this.modelBlockedRevisions.set(serverId, {
                  targetRevision: snapshot.sourceRevision,
                  providerFingerprint: err.providerFingerprint,
                });
                this.store.record({
                  serverId,
                  label,
                  online: true,
                  observationKind: "rpc",
                  lastObservedAt: nowIso,
                  rpcBlockers: ["MODEL_OVERRIDE_REQUIRED"],
                  blockers: ["MODEL_OVERRIDE_REQUIRED"],
                });
              }
              this.store.record({
                serverId,
                label,
                online: true,
                observationKind: "remote",
                syncMode: "hub_push",
                status: "failed",
                probeBlockers: [],
                targetRevision: snapshot.sourceRevision,
                lastObservedAt: nowIso,
                lastError: msg,
              });
            } catch {
              // Non-fatal observation write error.
            }
          }
        }
      } finally {
        this.autoAlignInFlight.delete(serverId);
      }
    })();
    this.autoAlignPromises.add(task);
    void task.finally(() => {
      this.autoAlignPromises.delete(task);
    });
  }

  private async withHostClient<T>(
    paseo: PaseoApi,
    targetServerId: string,
    fn: (api: PaseoApi) => Promise<T>,
  ): Promise<T> {
    if (!paseo?.hosts?.client) {
      throw Error("Hub host routing API is unavailable on this Paseo runtime");
    }
    const api = await paseo.hosts.client(targetServerId);
    try {
      return await fn(api);
    } finally {
      try {
        await api.dispose?.();
      } catch {
        // Best-effort cleanup of routed host channel.
      }
    }
  }

  private buildHubSourceFromSnapshot(
    policy: { repository: string; branch: string },
    snapshot: HubSnapshot,
  ): HubSourceSummary {
    const privateRevision = snapshot.privateRevision ?? snapshot.sourceRevision.split("+")[0];
    return {
      repository: policy.repository,
      branch: policy.branch,
      sourceRevision: snapshot.sourceRevision,
      privateRevision,
      fetchedAt: snapshot.fetchedAt,
      error: null,
      profiles: snapshot.bundle.profiles,
      skills: snapshot.skills,
      enablePaseoTools: snapshot.bundle.enable_paseo_tools,
      ...(snapshot.extends !== undefined ? { extends: snapshot.extends } : {}),
      ...(snapshot.upstream !== undefined ? { upstream: snapshot.upstream } : {}),
    };
  }

  async ensureSnapshot(forceRefresh = false): Promise<HubSnapshot> {
    const policy = await this.readPolicy();
    if (!isRepositoryConfigured(policy.repository)) {
      this.lastSnapshot = null;
      this.lastSnapshotLocale = undefined;
      this.lastSource = {
        repository: "",
        branch: policy.branch,
        sourceRevision: null,
        privateRevision: null,
        fetchedAt: null,
        error: null,
      };
      this.lastSourceLocale = policy.locale;
      throw Error("尚未配置 Git 配置仓库，请先在「同步设置」填写你的配置仓库地址");
    }
    try {
      const snapshot = await this.fetchSnapshotFn({
        repository: policy.repository,
        branch: policy.branch,
        ...(policy.locale ? { locale: policy.locale } : {}),
        forceRefresh,
        ...(this.allowLocalExtendsForTesting ? { allowLocalForTesting: true } : {}),
      });
      this.lastSnapshot = snapshot;
      this.lastSnapshotLocale = policy.locale;
      this.lastSource = this.buildHubSourceFromSnapshot(policy, snapshot);
      this.lastSourceLocale = policy.locale;
      return snapshot;
    } catch (error) {
      if (error instanceof HubRepoUninitializedError) {
        this.lastSnapshot = null;
        this.lastSnapshotLocale = undefined;
        this.lastSource = {
          repository: policy.repository,
          branch: policy.branch,
          sourceRevision: null,
          privateRevision: null,
          fetchedAt: null,
          error: null,
        };
        this.lastSourceLocale = policy.locale;
        throw error;
      }
      const message = sanitizeErrorMessage(error, "主控中枢拉取共享 Git 仓库失败，请检查中枢机 Git 权限与网络");
      const sameSnap = this.sameSnapshotForPolicy(policy);
      const samePrevSource = this.sameSourceForPolicy(policy);
      if (!sameSnap) {
        this.lastSnapshot = null;
        this.lastSnapshotLocale = undefined;
      }
      this.lastSource = {
        repository: policy.repository,
        branch: policy.branch,
        sourceRevision: sameSnap
          ? this.lastSnapshot!.sourceRevision
          : samePrevSource
            ? this.lastSource!.sourceRevision
            : null,
        privateRevision: sameSnap
          ? (this.lastSnapshot!.privateRevision ?? this.lastSnapshot!.sourceRevision.split("+")[0])
          : samePrevSource
            ? (this.lastSource!.privateRevision ?? null)
            : null,
        fetchedAt: sameSnap ? this.lastSnapshot!.fetchedAt : null,
        error: message,
        ...(sameSnap
          ? {
              profiles: this.lastSnapshot!.bundle.profiles,
              skills: this.lastSnapshot!.skills,
              enablePaseoTools: this.lastSnapshot!.bundle.enable_paseo_tools,
              ...(this.lastSnapshot!.extends !== undefined ? { extends: this.lastSnapshot!.extends } : {}),
              ...(this.lastSnapshot!.upstream !== undefined ? { upstream: this.lastSnapshot!.upstream } : {}),
            }
          : samePrevSource && this.lastSource?.profiles
            ? {
                profiles: this.lastSource.profiles,
                skills: this.lastSource.skills,
                ...(this.lastSource.enablePaseoTools !== undefined
                  ? { enablePaseoTools: this.lastSource.enablePaseoTools }
                  : {}),
                ...(this.lastSource.extends !== undefined ? { extends: this.lastSource.extends } : {}),
                ...(this.lastSource.upstream !== undefined ? { upstream: this.lastSource.upstream } : {}),
              }
            : {}),
      };
      this.lastSourceLocale = policy.locale;
      if (error instanceof UpstreamFetchError) {
        throw error;
      }
      throw Error(message);
    }
  }

  async listHosts(paseo: PaseoApi, input: { refreshSnapshot?: boolean } = {}) {
    this.bindRuntime(paseo);
    const policy = await this.readPolicy();
    const repoConfigured = isRepositoryConfigured(policy.repository);
    if (!this.sameSnapshotForPolicy(policy)) {
      this.lastSnapshot = null;
      this.lastSnapshotLocale = undefined;
    }
    if (!repoConfigured) {
      this.lastSource = {
        repository: "",
        branch: policy.branch,
        sourceRevision: null,
        fetchedAt: null,
        error: null,
      };
      this.lastSourceLocale = policy.locale;
    } else if (input.refreshSnapshot) {
      try {
        await this.ensureSnapshot(true);
      } catch {
        // Error recorded in this.lastSource for UI visibility without breaking host list.
      }
    } else if (!this.sameSourceForPolicy(policy)) {
      if (this.sameSnapshotForPolicy(policy)) {
        this.lastSource = this.buildHubSourceFromSnapshot(policy, this.lastSnapshot!);
        this.lastSourceLocale = policy.locale;
      } else {
        const cached = await readCachedMirrorSummary(
          policy.repository,
          policy.branch,
          undefined,
          "git",
          this.buildCacheReadOpts(policy),
        );
        // Avoid clobbering a fresher ensureSnapshot() that completed concurrently while reading disk cache.
        if (!this.sameSourceForPolicy(policy) || !this.lastSource?.fetchedAt) {
          this.lastSource = {
            repository: policy.repository,
            branch: policy.branch,
            sourceRevision: cached.sourceRevision,
            ...(cached.privateRevision !== undefined ? { privateRevision: cached.privateRevision } : {}),
            fetchedAt: null,
            error: null,
            ...(cached.profiles ? { profiles: cached.profiles } : {}),
            ...(cached.skills ? { skills: cached.skills } : {}),
            ...(cached.enablePaseoTools !== undefined ? { enablePaseoTools: cached.enablePaseoTools } : {}),
            ...(cached.extends !== undefined ? { extends: cached.extends } : {}),
            ...(cached.upstream !== undefined ? { upstream: cached.upstream } : {}),
          };
          this.lastSourceLocale = policy.locale;
        }
      }
    }

    const hubSource = this.sameSourceForPolicy(policy) ? this.lastSource : null;

    if (!paseo?.hosts?.list) {
      return {
        supported: false,
        self: null,
        hosts: [] as HubHostItem[],
        hubSource,
      };
    }

    const directory = await paseo.hosts.list();
    const seen = new Set<string>();
    const hosts: HubHostItem[] = [];
    const normalizedSelf = directory?.self?.serverId
      ? {
          serverId: directory.self.serverId,
          label:
            typeof directory.self.label === "string" && directory.self.label.trim()
              ? directory.self.label.trim()
              : directory.self.serverId,
        }
      : null;

    if (normalizedSelf) {
      seen.add(normalizedSelf.serverId);
      hosts.push({
        registrationId: null,
        serverId: normalizedSelf.serverId,
        label: normalizedSelf.label,
        status: "online",
        enabled: true,
        isSelf: true,
        targetDescription: "Hub (Local)",
        lastOnlineAt: new Date().toISOString(),
        errorMessage: null,
      });
    }
    for (const h of directory?.hosts ?? []) {
      if (h.serverId && seen.has(h.serverId)) continue;
      if (h.serverId) seen.add(h.serverId);
      hosts.push({
        registrationId: h.registrationId,
        serverId: h.serverId ?? null,
        label: h.label || h.serverId || h.targetDescription || h.registrationId,
        status: h.status,
        enabled: h.enabled,
        isSelf: false,
        targetDescription: h.targetDescription,
        lastOnlineAt: h.lastOnlineAt ?? null,
        errorMessage: h.error?.message ? sanitizeErrorMessage(h.error.message, "Host connection error") : null,
      });
    }
    if (this.pendingAutoAlignRegs.size > 0) {
      this.pruneExpiredPendingRegs();
      const presentRegs = new Set(
        hosts.map((h) => h.registrationId).filter((id): id is string => Boolean(id)),
      );
      for (const regId of [...this.pendingAutoAlignRegs.keys()]) {
        if (!presentRegs.has(regId)) this.pendingAutoAlignRegs.delete(regId);
      }
      for (const h of hosts) {
        if (
          h.registrationId &&
          this.pendingAutoAlignRegs.has(h.registrationId) &&
          h.status === "online" &&
          h.enabled &&
          h.serverId
        ) {
          this.pendingAutoAlignRegs.delete(h.registrationId);
          this.scheduleAutoAlignHost(paseo, h.serverId, h.label);
        }
      }
      if (this.pendingAutoAlignRegs.size === 0) {
        this.stopPendingAutoAlignWatcher();
      }
    }
    for (const h of hosts) {
      h.autoAligning = Boolean(h.serverId && this.autoAlignInFlight.has(h.serverId));
    }
    if (repoConfigured && (hubSource?.sourceRevision || this.hasLocalMirrorFn(policy.repository, policy.branch))) {
      this.schedulePrewarmWriteProbe(policy);
    }
    return {
      supported: true,
      self: normalizedSelf,
      hosts,
      hubSource,
    };
  }

  private resolveReadOnlyCode(
    repository: string,
    writable: boolean,
    extra?: {
      stale?: boolean;
      writableStatus?: c.KitWritableStatus;
      readOnlyCode?: c.KitReadOnlyCode | null;
    },
  ): c.KitReadOnlyCode | null {
    if (writable) return null;
    if (extra?.writableStatus === "checking" || extra?.writableStatus === "unknown") {
      return null;
    }
    if (extra?.stale) return "STALE_CACHE";
    if (
      isRepositoryConfigured(repository) &&
      canonicalRepoId(repository) === canonicalRepoId(DEFAULT_UPSTREAM_REPOSITORY)
    ) {
      return "TRIAL_UPSTREAM_ONLY";
    }
    return extra?.readOnlyCode ?? "UNKNOWN";
  }

  private buildKitPayload(
    snapshot: HubSnapshot,
    writable: boolean,
    readOnlyReason: string | null,
    extra?: {
      gitIdentityFallback?: boolean;
      stale?: boolean;
      error?: string | null;
      writableStatus?: c.KitWritableStatus;
      fromCache?: boolean;
      readOnlyCode?: c.KitReadOnlyCode | null;
    },
  ): c.HubKitGetOutput {
    const privateRevision = snapshot.privateRevision ?? snapshot.sourceRevision.split("+")[0];
    const readOnlyCode = this.resolveReadOnlyCode(snapshot.repository, writable, extra);
    return {
      repository: snapshot.repository,
      branch: snapshot.branch,
      baseRevision: privateRevision,
      effectiveRevision: snapshot.sourceRevision,
      fetchedAt: snapshot.fetchedAt,
      enablePaseoTools: snapshot.bundle.enable_paseo_tools,
      profiles: snapshot.bundle.profiles,
      ...(snapshot.profileOrigins !== undefined ? { profileOrigins: snapshot.profileOrigins } : {}),
      skills: extractKitSkillsFromSnapshot(snapshot),
      ...(snapshot.extends !== undefined ? { extends: snapshot.extends } : {}),
      ...(snapshot.upstream !== undefined ? { upstream: snapshot.upstream } : {}),
      ...(snapshot.disabledUpstreamProfiles !== undefined
        ? { disabledUpstreamProfiles: snapshot.disabledUpstreamProfiles }
        : {}),
      ...(snapshot.disabledUpstreamSkills !== undefined
        ? { disabledUpstreamSkills: snapshot.disabledUpstreamSkills }
        : {}),
      writable,
      ...(extra?.writableStatus !== undefined ? { writableStatus: extra.writableStatus } : {}),
      ...(extra?.fromCache !== undefined ? { fromCache: extra.fromCache } : {}),
      readOnlyReason,
      readOnlyCode,
      ...(extra?.gitIdentityFallback !== undefined
        ? { gitIdentityFallback: extra.gitIdentityFallback }
        : {}),
      ...(extra?.stale !== undefined ? { stale: extra.stale } : {}),
      ...(extra?.error !== undefined ? { error: extra.error } : {}),
    };
  }

  async getKit(
    paseo: PaseoApi,
    input: { forceRefresh?: boolean; checkWritable?: boolean; mode?: "cache_first" | "refresh" } = {},
  ): Promise<c.HubKitGetOutput> {
    this.bindRuntime(paseo);
    const policy = await this.readPolicy();
    if (!isRepositoryConfigured(policy.repository)) {
      return {
        repository: "",
        branch: policy.branch,
        baseRevision: null,
        fetchedAt: null,
        enablePaseoTools: true,
        profiles: [],
        skills: [],
        writable: false,
        writableStatus: "ready",
        fromCache: false,
        readOnlyReason: "尚未配置 Git 配置仓库，请先在「同步设置」填写你的配置仓库地址",
        stale: false,
        error: null,
      };
    }
    const mode = input.mode;
    const forceRefresh = mode === "refresh" ? true : (input.forceRefresh ?? true);
    const checkWritable = input.checkWritable ?? true;
    const hubSupported = Boolean(paseo?.hosts?.list);

    // Fast path: cache_first returns local memory/SSD mirror immediately with ZERO remote Git I/O.
    if (mode === "cache_first") {
      try {
        let snapshot: HubSnapshot | null = this.sameSnapshotForPolicy(policy)
          ? this.lastSnapshot
          : await this.readCachedSnapshotFn(
              policy.repository,
              policy.branch,
              this.buildCacheReadOpts(policy),
            ).catch(() => null);
        let fromCache = true;
        if (!snapshot) {
          fromCache = false;
          snapshot = await this.ensureSnapshot(false);
        }
        if (!hubSupported) {
          return this.buildKitPayload(
            snapshot,
            false,
            "当前 Paseo 运行环境不支持主控中枢多机路由，仅支持只读预览",
            { writableStatus: "ready", fromCache, readOnlyCode: "UNKNOWN" },
          );
        }
        if (!checkWritable) {
          return this.buildKitPayload(snapshot, false, null, {
            writableStatus: "unknown",
            fromCache,
          });
        }
        const cachedProbe = this.peekWriteProbe(policy.repository, policy.branch);
        if (cachedProbe?.fresh) {
          return this.buildKitPayload(snapshot, cachedProbe.result.writable, cachedProbe.result.reason, {
            gitIdentityFallback: cachedProbe.result.gitIdentityFallback,
            writableStatus: "ready",
            fromCache,
            readOnlyCode: cachedProbe.result.readOnlyCode,
          });
        }
        return this.buildKitPayload(snapshot, false, null, {
          writableStatus: "checking",
          fromCache,
        });
      } catch (error) {
        if (error instanceof HubRepoUninitializedError) {
          return this.buildUninitializedKitPayload(policy, error.initKind, hubSupported);
        }
        const errMsg = sanitizeErrorMessage(
          error,
          "主控中枢拉取共享 Git 仓库失败，请检查中枢机 Git 权限与网络",
        );
        return {
          repository: policy.repository,
          branch: policy.branch,
          baseRevision: null,
          effectiveRevision: null,
          fetchedAt: null,
          enablePaseoTools: true,
          profiles: [...DEFAULT_SHARED_PROFILES],
          skills: [],
          writable: false,
          writableStatus: "ready",
          fromCache: false,
          readOnlyReason: `尚未拉取到共享配置源镜像（${errMsg}），暂不可编辑`,
          readOnlyCode: error instanceof UpstreamFetchError ? "NETWORK_UNREACHABLE" : "UNKNOWN",
          stale: true,
          error: errMsg,
        };
      }
    }

    // Refresh / legacy path: parallelize snapshot fetch & write probe when local mirror exists,
    // and reuse fresh 5-minute writable cache on mode="refresh".
    try {
      if (!hubSupported) {
        const snapshot = await this.ensureSnapshot(forceRefresh);
        return this.buildKitPayload(
          snapshot,
          false,
          "当前 Paseo 运行环境不支持主控中枢多机路由，仅支持只读预览",
          { writableStatus: "ready", fromCache: false, readOnlyCode: "UNKNOWN" },
        );
      }
      if (!checkWritable) {
        const snapshot = await this.ensureSnapshot(forceRefresh);
        return this.buildKitPayload(snapshot, false, null, {
          writableStatus: "unknown",
          fromCache: false,
        });
      }

      const cachedProbe = this.peekWriteProbe(policy.repository, policy.branch);
      if (mode === "refresh" && cachedProbe?.fresh && cachedProbe.result.writable) {
        const snapshot = await this.ensureSnapshot(forceRefresh);
        return this.buildKitPayload(snapshot, cachedProbe.result.writable, cachedProbe.result.reason, {
          gitIdentityFallback: cachedProbe.result.gitIdentityFallback,
          writableStatus: "ready",
          fromCache: false,
          readOnlyCode: cachedProbe.result.readOnlyCode,
        });
      }

      const probeForce =
        mode === "refresh" ? Boolean(cachedProbe && !cachedProbe.result.writable) : forceRefresh;
      const mirrorExists =
        this.sameSource(this.lastSnapshot, policy) ||
        this.hasLocalMirrorFn(policy.repository, policy.branch);

      let snapshot: HubSnapshot;
      let probe: GitWriteProbeResult;
      if (mirrorExists) {
        const [snapRes, probeRes] = await Promise.all([
          this.ensureSnapshot(forceRefresh),
          this.runWriteProbe(policy, probeForce).catch(() => null),
        ]);
        snapshot = snapRes;
        if (probeRes && probeRes.reason !== "中枢本地配置源镜像尚未就绪，请先刷新后再编辑") {
          probe = probeRes;
        } else {
          probe = await this.runWriteProbe(policy, true);
        }
      } else {
        snapshot = await this.ensureSnapshot(forceRefresh);
        probe = await this.runWriteProbe(policy, probeForce);
      }

      return this.buildKitPayload(snapshot, probe.writable, probe.reason, {
        gitIdentityFallback: probe.gitIdentityFallback,
        writableStatus: "ready",
        fromCache: false,
        readOnlyCode: probe.readOnlyCode,
      });
    } catch (error) {
      if (error instanceof HubRepoUninitializedError) {
        return this.buildUninitializedKitPayload(policy, error.initKind, hubSupported);
      }
      const errMsg = sanitizeErrorMessage(
        error,
        "主控中枢拉取共享 Git 仓库失败，请检查中枢机 Git 权限与网络",
      );
      const cached =
        (this.sameSnapshotForPolicy(policy) ? this.lastSnapshot : null) ??
        (await this.readCachedSnapshotFn(
          policy.repository,
          policy.branch,
          this.buildCacheReadOpts(policy),
        ).catch(() => null));
      if (cached) {
        return this.buildKitPayload(
          cached,
          false,
          `无法连接远端仓库（${errMsg}），当前仅支持只读预览本地缓存`,
          { stale: true, error: errMsg, writableStatus: "ready", fromCache: true, readOnlyCode: "STALE_CACHE" },
        );
      }
      return {
        repository: policy.repository,
        branch: policy.branch,
        baseRevision: null,
        effectiveRevision: null,
        fetchedAt: null,
        enablePaseoTools: true,
        profiles: [...DEFAULT_SHARED_PROFILES],
        skills: [],
        writable: false,
        writableStatus: "ready",
        fromCache: false,
        readOnlyReason: `尚未拉取到共享配置源镜像（${errMsg}），暂不可编辑`,
        readOnlyCode: error instanceof UpstreamFetchError ? "NETWORK_UNREACHABLE" : "UNKNOWN",
        stale: true,
        error: errMsg,
      };
    }
  }

  async publishKit(
    paseo: PaseoApi,
    input: c.HubKitPublishInput,
  ): Promise<c.HubKitPublishOutput> {
    this.bindRuntime(paseo);
    if (!paseo?.hosts?.list) {
      return {
        ok: false,
        code: "READ_ONLY",
        message: "当前 Paseo 运行环境不支持主控中枢多机路由，不支持直接修改并提交远端共享套件",
      };
    }
    const policy = await this.readPolicy();
    if (!isRepositoryConfigured(policy.repository)) {
      return {
        ok: false,
        code: "READ_ONLY",
        message: "尚未配置 Git 配置仓库，请先在「同步设置」填写你的配置仓库地址",
      };
    }
    const res = await this.publishKitFn({
      repository: policy.repository,
      branch: policy.branch,
      baseRevision: input.baseRevision,
      enablePaseoTools: input.enablePaseoTools,
      ...(input.profiles !== undefined ? { profiles: input.profiles } : {}),
      ...(input.upsertedProfiles !== undefined ? { upsertedProfiles: input.upsertedProfiles } : {}),
      ...(input.deletedProfiles !== undefined ? { deletedProfiles: input.deletedProfiles } : {}),
      ...(input.resetProfiles !== undefined ? { resetProfiles: input.resetProfiles } : {}),
      ...(input.profileOrder !== undefined ? { profileOrder: input.profileOrder } : {}),
      upsertedSkills: input.upsertedSkills ?? [],
      deletedSkills: input.deletedSkills ?? [],
      ...(input.resetSkills !== undefined ? { resetSkills: input.resetSkills } : {}),
      ...(input.disabledUpstreamProfiles !== undefined
        ? { disabledUpstreamProfiles: input.disabledUpstreamProfiles }
        : {}),
      ...(input.disabledUpstreamSkills !== undefined
        ? { disabledUpstreamSkills: input.disabledUpstreamSkills }
        : {}),
      ...(input.extends !== undefined ? { extends: input.extends } : {}),
      ...(input.materializeOnDisconnect !== undefined
        ? { materializeOnDisconnect: input.materializeOnDisconnect }
        : {}),
      commitMessage: input.commitMessage,
      ...(this.allowLocalExtendsForTesting ? { allowLocalForTesting: true } : {}),
    });
    if (!res.ok) {
      if (res.code === "AUTH_FAILED" || res.code === "PROTECTED_BRANCH" || res.code === "READ_ONLY") {
        clearHubWriteProbeCache();
        this.writeProbeMemory.clear();
      }
      return {
        ok: false,
        code: res.code,
        message: sanitizeErrorMessage(res.message, "保存共享套件失败"),
        ...(res.remoteRevision ? { remoteRevision: res.remoteRevision } : {}),
      };
    }
    this.lastSnapshot = res.snapshot;
    this.lastSnapshotLocale = policy.locale;
    this.lastSource = this.buildHubSourceFromSnapshot(policy, res.snapshot);
    this.lastSourceLocale = policy.locale;
    if (!res.unchanged) {
      this.recordWriteProbeMemory(
        policy.repository,
        policy.branch,
        { writable: true, reason: null, readOnlyCode: null, gitIdentityFallback: res.gitIdentityFallback },
        getWriteProbeCacheGeneration(),
      );
    }
    return {
      ok: true,
      unchanged: res.unchanged,
      previousRevision: res.previousRevision,
      newRevision: res.newRevision,
      commitShortSha: res.newRevision.slice(0, 7),
      hubSource: this.lastSource,
      kit: this.buildKitPayload(res.snapshot, true, null, {
        gitIdentityFallback: res.gitIdentityFallback,
        writableStatus: "ready",
        fromCache: false,
      }),
    };
  }

  private buildUninitializedKitPayload(
    policy: EnrollmentPolicy,
    initKind: HubInitKind,
    hubSupported: boolean,
  ): c.HubKitGetOutput {
    return {
      repository: policy.repository,
      branch: policy.branch,
      baseRevision: null,
      fetchedAt: null,
      enablePaseoTools: true,
      profiles: [],
      skills: [],
      writable: hubSupported,
      writableStatus: "ready",
      fromCache: false,
      needsInit: true,
      initKind,
      readOnlyReason: hubSupported
        ? null
        : "当前 Paseo 运行环境不支持主控中枢多机路由，请在主控中枢机初始化该仓库",
      stale: false,
      error: null,
    };
  }

  private async discoverStarterProfileFromHub(paseo: PaseoApi): Promise<StarterProfileSeed | null> {
    if (!paseo?.hosts?.list || !paseo?.hosts?.client) return null;
    try {
      const dir = await paseo.hosts.list();
      const selfId = dir?.self?.serverId;
      if (!selfId) return null;
      return await this.withHostClient(paseo, selfId, async (api) => {
        const inspected = await inspectHostViaRpc(api, [], undefined);
        const readyProvider = (inspected.providers ?? []).find(
          (p) => p.available && (inspected.catalog?.[p.id]?.length ?? 0) > 0,
        );
        if (!readyProvider) return null;
        const models = inspected.catalog[readyProvider.id] ?? [];
        const chosen = models.find((m) => m.isDefault) ?? models[0];
        if (!chosen?.id) return null;
        const modeId = readyProvider.defaultModeId ?? readyProvider.modes?.[0]?.id ?? undefined;
        const thinkingOptionId =
          chosen.defaultThinkingOptionId ?? chosen.thinkingOptions?.[0]?.id ?? null;
        return {
          provider: readyProvider.id,
          model: chosen.id,
          ...(modeId ? { modeId } : {}),
          ...(thinkingOptionId ? { thinkingOptionId } : {}),
        };
      });
    } catch {
      return null;
    }
  }

  async initKit(
    paseo: PaseoApi,
    input?: Partial<c.HubKitInitInput>,
  ): Promise<c.HubKitInitOutput> {
    this.bindRuntime(paseo);
    if (!paseo?.hosts?.list) {
      return {
        ok: false,
        code: "READ_ONLY",
        message: "当前 Paseo 运行环境不支持主控中枢多机路由，请在主控中枢机初始化该配置仓库",
      };
    }
    const policy = await this.readPolicy();
    if (!isRepositoryConfigured(policy.repository)) {
      return {
        ok: false,
        code: "READ_ONLY",
        message: "尚未配置 Git 配置仓库，请先在「同步设置」填写你的配置仓库地址",
      };
    }
    const mode = input?.mode ?? "extends";
    const locale = input?.locale ?? "en";
    const starterProfile = mode === "minimal" ? await this.discoverStarterProfileFromHub(paseo) : null;
    const res = await this.initKitFn({
      repository: policy.repository,
      branch: policy.branch,
      mode,
      locale,
      ...(input?.upstreamRepository !== undefined ? { upstreamRepository: input.upstreamRepository } : {}),
      ...(input?.upstreamBranch !== undefined ? { upstreamBranch: input.upstreamBranch } : {}),
      starterProfile,
      ...(this.allowLocalExtendsForTesting ? { allowLocalForTesting: true } : {}),
    });
    if (!res.ok) {
      if (res.code === "AUTH_FAILED" || res.code === "PROTECTED_BRANCH" || res.code === "READ_ONLY") {
        clearHubWriteProbeCache();
        this.writeProbeMemory.clear();
      }
      return {
        ok: false,
        code: res.code,
        message: sanitizeErrorMessage(res.message, "初始化配置仓库失败"),
      };
    }
    this.lastSnapshot = res.snapshot;
    this.lastSnapshotLocale = policy.locale;
    this.lastSource = this.buildHubSourceFromSnapshot(policy, res.snapshot);
    this.lastSourceLocale = policy.locale;
    this.recordWriteProbeMemory(
      policy.repository,
      policy.branch,
      { writable: true, reason: null, readOnlyCode: null, gitIdentityFallback: res.gitIdentityFallback },
      getWriteProbeCacheGeneration(),
    );
    return {
      ok: true,
      newRevision: res.newRevision,
      commitShortSha: res.newRevision.slice(0, 7),
      hubSource: this.lastSource,
      kit: this.buildKitPayload(res.snapshot, true, null, {
        gitIdentityFallback: res.gitIdentityFallback,
        writableStatus: "ready",
        fromCache: false,
      }),
    };
  }

  async addHost(paseo: PaseoApi, input: { connection: string; label?: string }) {
    this.bindRuntime(paseo);
    if (!paseo?.hosts?.add) {
      throw Error("当前 Paseo 版本不支持通过中枢添加设备");
    }
    try {
      const added = await paseo.hosts.add({
        connection: input.connection,
        ...(input.label ? { label: input.label } : {}),
      });
      const result = {
        registrationId: added.registrationId,
        serverId: added.serverId ?? null,
        label: added.label || added.serverId || added.targetDescription || added.registrationId,
        status: added.status,
        enabled: added.enabled,
        targetDescription: added.targetDescription,
      };
      if (result.enabled) {
        this.pruneExpiredPendingRegs();
        if (result.serverId && result.status === "online") {
          this.scheduleAutoAlignHost(paseo, result.serverId, result.label);
        } else if (result.registrationId) {
          this.pendingAutoAlignRegs.set(result.registrationId, Date.now() + 30 * 60_000);
          this.ensurePendingAutoAlignWatcher();
        }
      }
      return result;
    } catch (error) {
      throw Error(sanitizeErrorMessage(error, "添加设备失败，请确认配对链接或连接地址有效"));
    }
  }

  async removeHost(paseo: PaseoApi, input: { registrationId: string; serverId?: string }) {
    this.bindRuntime(paseo);
    if (!paseo?.hosts?.remove) {
      throw Error("当前 Paseo 版本不支持移除中枢设备");
    }
    let targetServerId = input.serverId;
    if (!targetServerId && typeof paseo.hosts.list === "function") {
      try {
        const dir = await paseo.hosts.list();
        const found = (dir?.hosts ?? []).find((h: any) => h.registrationId === input.registrationId);
        if (found?.serverId) targetServerId = found.serverId;
      } catch {
        // Best-effort lookup before removal.
      }
    }
    await paseo.hosts.remove(input.registrationId);
    this.pendingAutoAlignRegs.delete(input.registrationId);
    if (this.pendingAutoAlignRegs.size === 0) {
      this.stopPendingAutoAlignWatcher();
    }
    if (targetServerId) {
      this.hostGenerations.set(targetServerId, this.hostGen(targetServerId) + 1);
      this.modelBlockedRevisions.delete(targetServerId);
      this.store.remove(targetServerId);
    }
    return { removed: true, registrationId: input.registrationId };
  }

  async inspectHost(paseo: PaseoApi, input: { targetServerId: string; label?: string }) {
    this.bindRuntime(paseo);
    const gen = this.hostGen(input.targetServerId);
    const policy = await this.readPolicy();
    const kit = await this.getExpectedKit(policy);
    const startedAt = new Date().toISOString();
    const inspection = await this.withHostClient(paseo, input.targetServerId, (api) =>
      inspectHostViaRpc(api, kit.profiles, kit.skills),
    );
    const hardRpcBlockers = [
      ...new Set(inspection.blockers.filter((b: any) => !b.autoMatch).map((b: any) => b.code)),
    ];
    const providerFingerprint = computeProviderCatalogFingerprint(inspection);
    const isModelBlocked = hardRpcBlockers.includes("MODEL_OVERRIDE_REQUIRED");
    const prevObs = this.store.list().find((r) => r.serverId === input.targetServerId);
    let clearStaleModelFailure = false;
    if (this.hostGen(input.targetServerId) === gen) {
      if (isModelBlocked) {
        if (kit.sourceRevision) {
          this.modelBlockedRevisions.set(input.targetServerId, {
            targetRevision: kit.sourceRevision,
            providerFingerprint,
          });
        }
      } else {
        this.modelBlockedRevisions.delete(input.targetServerId);
        if (
          prevObs?.status === "failed" &&
          (isModelOverrideErrorMessage(prevObs.lastError) ||
            prevObs.rpcBlockers?.includes("MODEL_OVERRIDE_REQUIRED"))
        ) {
          clearStaleModelFailure = true;
        }
      }
    }
    const rawObs = {
      serverId: input.targetServerId,
      ...(input.label ? { label: input.label } : {}),
      online: true,
      observationKind: "rpc" as const,
      lastObservedAt: startedAt,
      ...(inspection.installedDigest ? { installedDigest: inspection.installedDigest } : {}),
      ...(isModelBlocked && kit.sourceRevision ? { targetRevision: kit.sourceRevision } : {}),
      ...(clearStaleModelFailure ? { status: null, lastError: null } : {}),
      rpcBlockers: hardRpcBlockers,
      blockers: hardRpcBlockers,
    };
    const observation =
      this.hostGen(input.targetServerId) === gen
        ? this.store.record(rawObs)
        : c.sanitizeObservationRecord(rawObs);
    return {
      inspectedAt: startedAt,
      ...inspection,
      observation,
    };
  }

  async pushHost(
    paseo: PaseoApi,
    input: {
      targetServerId: string;
      clientInstanceId: string;
      label?: string;
      forceRefresh?: boolean;
      fallbackAnchorPath?: string;
      profileOverrides?: Record<string, any>;
      autoAdaptModels?: boolean;
      snapshotOverride?: HubSnapshot;
    },
  ) {
    this.bindRuntime(paseo);
    const gen = this.hostGen(input.targetServerId);
    const isAutomatedPush =
      input.clientInstanceId === "hub_autopush" || input.clientInstanceId === "hub_autoalign";
    if (!isAutomatedPush) {
      this.modelBlockedRevisions.delete(input.targetServerId);
    }
    const snapshot = input.snapshotOverride ?? (await this.ensureSnapshot(Boolean(input.forceRefresh)));
    return this.withHostClient(paseo, input.targetServerId, async (api) => {
      const inspection = await inspectHostViaRpc(api, snapshot.bundle.profiles, snapshot.skills);
      const explicitOverrides = input.profileOverrides ?? {};
      const autoAdapt = input.autoAdaptModels !== false;

      // Guard explicit null reset when default model is unavailable on this host.
      for (const role of inspection.roleStatuses) {
        if (explicitOverrides[role.id] === null && role.defaultAvailable === false) {
          throw Error(`默认模型 ${role.expectedModel} 在该设备上暂不可用，无法为「${role.name}」恢复默认`);
        }
      }

      // Reject only if a role has NO available model at all and no explicit override was provided.
      const unresolvable = inspection.blockers.filter((b: any) => {
        if (explicitOverrides[b.profileId]?.model) return false;
        if (autoAdapt && b.autoMatch?.model) return false;
        return true;
      });
      if (unresolvable.length > 0) {
        const providerFingerprint = computeProviderCatalogFingerprint(inspection);
        const names = unresolvable.map((b: any) => b.profileName ?? b.profileId).join("、");
        const otherProviders = (inspection.providers ?? []).filter(
          (p) => p.available && p.modelCount > 0,
        );
        if (otherProviders.length > 0) {
          const otherLabels = otherProviders.map((p) => p.label).join("、");
          throw new ModelOverrideRequiredError(
            `默认 Provider 不可用（${names}），本机存在其他可用 Provider（${otherLabels}），请在「同步设备」中手动选择替代模型`,
            providerFingerprint,
          );
        }
        throw new ModelOverrideRequiredError(
          `目标设备缺少可用模型（${names}），请先检查该设备的 Provider 登录状态`,
          providerFingerprint,
        );
      }

      const effectiveOverrides = mergeRoleOverrides(inspection, explicitOverrides, autoAdapt);
      const expectedById = new Map<string, any>(
        (snapshot.bundle.profiles ?? []).map((p: any) => [p.id, p]),
      );
      const providerMetaById = new Map((inspection.providers ?? []).map((p) => [p.id, p]));
      for (const [roleId, ov] of Object.entries(effectiveOverrides)) {
        if (!ov || typeof ov !== "object") continue;
        const expected = expectedById.get(roleId);
        if (!expected) continue;
        const targetProvider =
          typeof ov.provider === "string" && ov.provider.trim()
            ? ov.provider.trim()
            : expected.provider;
        const targetModel =
          typeof ov.model === "string" && ov.model.trim() ? ov.model.trim() : expected.model;
        const models = inspection.catalog[targetProvider];
        if (!models) {
          throw Error(
            `目标设备暂未启用 Provider「${targetProvider}」，无法为「${expected.name ?? roleId}」应用此配置`,
          );
        }
        const matchedModel = models.find((m) => m.id === targetModel);
        if (!matchedModel) {
          throw Error(
            `目标设备的 ${targetProvider} 不支持模型 ${targetModel}，请刷新模型列表后重新选择`,
          );
        }
        const nextOv: Record<string, any> = { ...ov };
        const providerChanged = targetProvider !== expected.provider;
        const effectiveThinking =
          nextOv.thinkingOptionId !== undefined
            ? nextOv.thinkingOptionId
            : (expected.thinkingOptionId ?? null);
        const thinkingSupported =
          !effectiveThinking ||
          (matchedModel.thinkingOptions ?? []).some((t) => t.id === effectiveThinking);
        if (!thinkingSupported) {
          if (
            typeof explicitOverrides[roleId]?.thinkingOptionId === "string" &&
            explicitOverrides[roleId].thinkingOptionId.trim()
          ) {
            throw Error(
              `模型 ${targetProvider}/${targetModel} 不支持思考强度 ${effectiveThinking}`,
            );
          }
          nextOv.thinkingOptionId = null;
        }
        const targetProviderMeta = providerMetaById.get(targetProvider);
        const targetModes = targetProviderMeta?.modes ?? [];
        const expectedMode =
          typeof expected.modeId === "string" && expected.modeId.trim()
            ? expected.modeId.trim()
            : null;
        if (typeof nextOv.modeId === "string" && nextOv.modeId.trim()) {
          const requestedMode = nextOv.modeId.trim();
          if (targetModes.length > 0 && !targetModes.some((m) => m.id === requestedMode)) {
            const validList = targetModes.map((m) => m.id).join(" / ");
            throw Error(
              `Provider ${targetProvider} 不支持权限模式 ${requestedMode}（可用：${validList}）`,
            );
          }
          nextOv.modeId = requestedMode;
        } else if (nextOv.modeId === undefined) {
          const needsModeReconcile =
            providerChanged ||
            Boolean(expectedMode && targetModes.length > 0 && !targetModes.some((m) => m.id === expectedMode));
          if (needsModeReconcile) {
            const resolved = resolveModeIdForProvider(expectedMode, targetProviderMeta);
            if (resolved !== expectedMode) {
              nextOv.modeId = resolved;
            }
          }
        }
        effectiveOverrides[roleId] = nextOv;
      }
      const compressedPayload = buildCompressedPushPayload(snapshot, effectiveOverrides);
      const observation = await executeHubSnapshotPush(api, this.localRpc({ serverId: input.targetServerId, gen }), {
        targetServerId: input.targetServerId,
        clientInstanceId: input.clientInstanceId,
        label: input.label,
        compressedPayload,
        sourceRevision: snapshot.sourceRevision,
        fallbackAnchorPath: input.fallbackAnchorPath,
        paseoHome: inspection.paseoHome,
      });

      if (observation?.status !== "failed" && !observation?.lastError) {
        this.modelBlockedRevisions.delete(input.targetServerId);
      }

      const refreshedInspection = await inspectHostViaRpc(
        api,
        snapshot.bundle.profiles,
        snapshot.skills,
      ).catch(() => null);
      const hubSource = this.sameSource(this.lastSource, snapshot) ? this.lastSource : null;
      return {
        observation,
        sourceRevision: snapshot.sourceRevision,
        appliedOverrides: effectiveOverrides,
        inspection: refreshedInspection
          ? { inspectedAt: new Date().toISOString(), ...refreshedInspection }
          : null,
        hubSource,
      };
    });
  }

  async maybeRunScheduledAutoPush(force = false): Promise<{ pushed: string[]; skipped: string[]; failed: string[] }> {
    const result = { pushed: [] as string[], skipped: [] as string[], failed: [] as string[] };
    if (this.disposed || this.autoPushRunning || !this.capturedPaseo) return result;
    // Acquire re-entrancy lock synchronously before any await.
    this.autoPushRunning = true;
    try {
      const policy = await this.readPolicy();
      if (this.disposed || !policy.hubAutoPush || !isRepositoryConfigured(policy.repository)) return result;
      const intervalMs = Math.max(1, policy.intervalMinutes) * 60_000;
      const now = Date.now();
      if (!force && now - this.lastAutoPushRunAt < intervalMs) return result;

      const paseo = this.capturedPaseo;
      if (!paseo) return result;

      // Fetch directly so transient Git outages never advance watermark or push stale/old-repo snapshots.
      let snapshot: HubSnapshot;
      try {
        snapshot = await this.ensureSnapshot(true);
      } catch {
        return result;
      }
      if (this.disposed || !this.sameSource(snapshot, policy)) return result;

      this.lastAutoPushRunAt = Date.now();
      const listing = await this.listHosts(paseo, { refreshSnapshot: false });
      if (this.disposed) return result;

      const obsById = new Map(this.store.list().map((r) => [r.serverId, r]));
      const genById = new Map(
        listing.hosts
          .filter((h): h is HubHostItem & { serverId: string } => Boolean(h.serverId))
          .map((h) => [h.serverId, this.hostGen(h.serverId)]),
      );

      const candidates: Array<{ host: HubHostItem & { serverId: string }; gen: number }> = [];
      for (const h of listing.hosts) {
        if (this.disposed) break;
        if (!h.serverId || h.status !== "online" || !h.enabled) continue;
        const gen = genById.get(h.serverId) ?? this.hostGen(h.serverId);
        if (this.hostGen(h.serverId) !== gen) continue;
        if (
          this.autoAlignInFlight.has(h.serverId) ||
          policy.excludedServerIds.includes(h.serverId) ||
          policy.hubAutoPushPausedServerIds.includes(h.serverId)
        ) {
          result.skipped.push(h.serverId);
          continue;
        }
        const obs = obsById.get(h.serverId);
        if (
          obs?.sourceRevision === snapshot.sourceRevision &&
          !obs?.lastError &&
          obs?.status !== "failed" &&
          !(obs?.blockers?.length)
        ) {
          result.skipped.push(h.serverId);
          continue;
        }
        if (this.shouldSkipModelBlockedAutoPush(h.serverId, obs, snapshot.sourceRevision)) {
          result.skipped.push(h.serverId);
          continue;
        }
        candidates.push({ host: h as HubHostItem & { serverId: string }, gen });
      }

      if (candidates.length > 0 && !this.disposed) {
        type AutoPushOutcome = { serverId: string; kind: "pushed" | "skipped" | "failed" } | null;
        const outcomes: AutoPushOutcome[] = new Array(candidates.length).fill(null);
        let nextIdx = 0;
        const workerCount = Math.min(AUTO_PUSH_CONCURRENCY, candidates.length);
        const workers = Array.from({ length: workerCount }, async () => {
          while (!this.disposed) {
            const idx = nextIdx++;
            if (idx >= candidates.length) break;
            const { host: h, gen } = candidates[idx];
            if (this.hostGen(h.serverId) !== gen) continue;
            try {
              const pushed = await this.pushHost(paseo, {
                targetServerId: h.serverId,
                clientInstanceId: "hub_autopush",
                label: h.label,
                forceRefresh: false,
                autoAdaptModels: true,
                snapshotOverride: snapshot,
              });
              if (pushed.observation?.status === "failed" || pushed.observation?.lastError) {
                outcomes[idx] = { serverId: h.serverId, kind: "failed" };
              } else {
                outcomes[idx] = { serverId: h.serverId, kind: "pushed" };
                console.log(
                  `[paseo-fleet] auto-pushed ${h.label} (${h.serverId}) -> ${formatShortRevision(snapshot.sourceRevision)}`,
                );
              }
            } catch (err) {
              if (this.disposed) break;
              const rawMsg = err instanceof Error ? err.message : String(err ?? "");
              if (/Host lease busy|Another configuration update is running/i.test(rawMsg)) {
                outcomes[idx] = { serverId: h.serverId, kind: "skipped" };
                continue;
              }
              const msg = formatAutoPushError(err, "自动推送失败");
              console.error(`[paseo-fleet] auto-push failed for ${h.label} (${h.serverId}): ${msg}`);
              if (!this.disposed && this.hostGen(h.serverId) === gen) {
                try {
                  const nowIso = new Date().toISOString();
                  if (err instanceof ModelOverrideRequiredError) {
                    this.modelBlockedRevisions.set(h.serverId, {
                      targetRevision: snapshot.sourceRevision,
                      providerFingerprint: err.providerFingerprint,
                    });
                    this.store.record({
                      serverId: h.serverId,
                      label: h.label,
                      online: true,
                      observationKind: "rpc",
                      lastObservedAt: nowIso,
                      rpcBlockers: ["MODEL_OVERRIDE_REQUIRED"],
                      blockers: ["MODEL_OVERRIDE_REQUIRED"],
                    });
                  }
                  this.store.record({
                    serverId: h.serverId,
                    label: h.label,
                    online: true,
                    observationKind: "remote",
                    syncMode: "hub_push",
                    status: "failed",
                    probeBlockers: [],
                    targetRevision: snapshot.sourceRevision,
                    lastObservedAt: nowIso,
                    lastError: msg,
                  });
                } catch {
                  // Non-fatal observation write error.
                }
              }
              outcomes[idx] = { serverId: h.serverId, kind: "failed" };
            }
          }
        });
        await Promise.all(workers);
        for (const outcome of outcomes) {
          if (!outcome) continue;
          if (outcome.kind === "pushed") result.pushed.push(outcome.serverId);
          else if (outcome.kind === "skipped") result.skipped.push(outcome.serverId);
          else result.failed.push(outcome.serverId);
        }
      }
      return result;
    } finally {
      this.autoPushRunning = false;
    }
  }

  async checkPluginVersion(
    paseo: PaseoApi,
    input?: c.HubPluginVersionInput,
  ): Promise<c.HubPluginVersionOutput> {
    this.bindRuntime(paseo);
    return this.versionChecker.check(paseo, input);
  }
}
