import type { PluginSettings } from "@getpaseo/plugin/server";
import type { Rpc } from "../shared/remote-ops.ts";
import * as c from "../shared/contracts.ts";
import { DEFAULT_SHARED_PROFILES } from "../shared/manifest.ts";
import { isRepositoryConfigured, PolicySchema } from "../shared/settings.ts";
import type { EnrollmentPolicy } from "../shared/settings.ts";
import { HostOverrideStore } from "./coordinator.ts";
import type { EnrollmentLeaseCoordinator, ObservationStore } from "./coordinator.ts";
import {
  clearHubSnapshotCache,
  clearHubWriteProbeCache,
  fetchHubSnapshot,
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
} from "./hub-sync.ts";
import type {
  CachedMirrorSummary,
  FetchHubSnapshotOptions,
  GitWriteProbeResult,
  HubSnapshot,
  InitHubKitOptions,
  InitHubKitResult,
  ProbeGitWriteAccessOptions,
  PublishHubKitOptions,
  PublishHubKitResult,
} from "./hub-sync.ts";
import { PluginVersionChecker } from "./version-check.ts";

import type { KitProfile } from "../shared/kit-profile.ts";
import type { PaseoApi, HubSourceSummary, HubManagerDeps } from "./hub-manager-types.ts";
import { sanitizeErrorMessage, isModelOverrideErrorMessage } from "./hub-host-overrides.ts";
import { PushJobManager } from "./hub-push-jobs.ts";

export abstract class HubManagerState {
  abstract bindRuntime(paseo?: PaseoApi | null): void;
  protected abstract stopPendingAutoAlignWatcher(): void;

  private readonly leases: EnrollmentLeaseCoordinator;
  protected readonly store: ObservationStore;
  protected readonly overrideStore: HostOverrideStore;
  protected readonly pushJobs = new PushJobManager();
  private readonly settings: PluginSettings<typeof PolicySchema>;
  private readonly fetchSnapshotFn: (options: FetchHubSnapshotOptions) => Promise<HubSnapshot>;
  private readonly probeWriteAccessFn: (options: ProbeGitWriteAccessOptions) => Promise<GitWriteProbeResult>;
  protected readonly publishKitFn: (options: PublishHubKitOptions) => Promise<PublishHubKitResult>;
  protected readonly initKitFn: (options: InitHubKitOptions) => Promise<InitHubKitResult>;
  protected readonly readCachedSnapshotFn: (
    repository: string,
    branch: string,
    options?: { allowLocalForTesting?: boolean; locale?: c.ExtendsLocale },
  ) => Promise<HubSnapshot | null>;
  private readonly peekWriteProbeFn: (
    repository: string,
    branch: string,
  ) => { result: GitWriteProbeResult; fresh: boolean } | null;
  protected readonly hasLocalMirrorFn: (repository: string, branch: string) => boolean;
  private readonly prewarmWriteProbeEnabled: boolean;
  protected readonly allowLocalExtendsForTesting: boolean;
  private readonly versionChecker: PluginVersionChecker;
  private readonly unsubscribeSettings: (() => void) | null = null;
  private lastPolicyKey: string | null = null;
  protected lastSource: HubSourceSummary | null = null;
  protected lastSourceLocale: c.ExtendsLocale | undefined = undefined;
  protected lastSnapshot: HubSnapshot | null = null;
  protected lastSnapshotLocale: c.ExtendsLocale | undefined = undefined;
  protected capturedPaseo: PaseoApi | null = null;
  protected autoPushTimer: ReturnType<typeof setInterval> | null = null;
  protected initialAutoPushTimer: ReturnType<typeof setTimeout> | null = null;
  protected autoPushRunning = false;
  protected lastAutoPushRunAt = 0;
  protected readonly autoPushPollMs: number;
  protected readonly pendingAutoAlignPollMs: number;
  protected pendingAutoAlignTimer: ReturnType<typeof setInterval> | null = null;
  protected pendingAutoAlignPolling = false;
  protected disposed = false;
  protected hostGenerations = new Map<string, number>();
  protected registrationToServerId = new Map<string, string>();
  protected modelBlockedRevisions = new Map<string, { targetRevision: string; providerFingerprint: string | null }>();
  protected convergeableRevisions = new Map<string, string>();
  protected pendingAutoAlignRegs = new Map<string, number>();
  protected autoAlignInFlight = new Set<string>();
  protected autoAlignPromises = new Set<Promise<void>>();
  protected writeProbeMemory = new Map<string, { gen: number; expiresAt: number; result: GitWriteProbeResult }>();
  private prewarmInFlight = new Set<string>();
  private prewarmPromises = new Set<Promise<void>>();
  private prewarmFailCooldown = new Map<string, number>();

  constructor(deps: HubManagerDeps) {
    this.leases = deps.leases;
    this.store = deps.store;
    this.overrideStore = deps.overrideStore ?? new HostOverrideStore(null);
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
      this.unsubscribeSettings = this.settings.subscribe((state) => {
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

  protected hostGen(serverId: string): number {
    return this.hostGenerations.get(serverId) ?? 0;
  }

  protected sameSource(
    item: { repository: string; branch: string } | null,
    policy: { repository: string; branch: string },
  ): boolean {
    return item !== null && item.repository === policy.repository && item.branch === policy.branch;
  }

  protected sameSnapshotForPolicy(policy: Pick<EnrollmentPolicy, "repository" | "branch" | "locale">): boolean {
    return this.sameSource(this.lastSnapshot, policy) && this.lastSnapshotLocale === policy.locale;
  }

  protected sameSourceForPolicy(policy: Pick<EnrollmentPolicy, "repository" | "branch" | "locale">): boolean {
    return this.sameSource(this.lastSource, policy) && this.lastSourceLocale === policy.locale;
  }

  protected buildCacheReadOpts(
    policy: Pick<EnrollmentPolicy, "locale">,
  ): { allowLocalForTesting?: boolean; locale?: c.ExtendsLocale } | undefined {
    if (!this.allowLocalExtendsForTesting && !policy.locale) return undefined;
    return {
      ...(this.allowLocalExtendsForTesting ? { allowLocalForTesting: true } : {}),
      ...(policy.locale ? { locale: policy.locale } : {}),
    };
  }

  protected shouldSkipModelBlockedAutoPush(
    serverId: string,
    obs: c.ObservationRecord | undefined,
    targetRevision: string,
  ): boolean {
    const mem = this.modelBlockedRevisions.get(serverId);
    if (mem && mem.targetRevision === targetRevision) {
      return true;
    }
    if (!obs) return false;
    const sameRevision = obs.targetRevision === targetRevision || obs.sourceRevision === targetRevision;
    if (!sameRevision) return false;
    return (
      Boolean(obs.blockers?.includes("MODEL_OVERRIDE_REQUIRED")) ||
      Boolean(obs.rpcBlockers?.includes("MODEL_OVERRIDE_REQUIRED")) ||
      (obs.status === "failed" && isModelOverrideErrorMessage(obs.lastError))
    );
  }

  protected localRpc(guard?: { serverId: string; gen: number }): Rpc {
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
          if (this.disposed) return record;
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

  protected async readPolicy(): Promise<EnrollmentPolicy> {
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

  protected peekWriteProbe(repository: string, branch: string): { result: GitWriteProbeResult; fresh: boolean } | null {
    const direct = this.peekWriteProbeFn(repository, branch);
    if (direct?.fresh) return direct;
    const key = `${repository}\0${branch}`;
    const mem = this.writeProbeMemory.get(key);
    if (mem && mem.gen === getWriteProbeCacheGeneration()) {
      return { result: mem.result, fresh: mem.expiresAt > Date.now() };
    }
    return direct ?? null;
  }

  protected recordWriteProbeMemory(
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

  protected async runWriteProbe(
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

  protected schedulePrewarmWriteProbe(policy: { repository: string; branch: string }): void {
    if (this.disposed || !this.prewarmWriteProbeEnabled || !this.capturedPaseo?.hosts?.list) {
      return;
    }
    const existing = this.peekWriteProbe(policy.repository, policy.branch);
    if (existing?.fresh) return;
    const mirrorExists =
      this.sameSource(this.lastSnapshot, policy) || this.hasLocalMirrorFn(policy.repository, policy.branch);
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

  protected async getExpectedKit(
    policy: EnrollmentPolicy,
  ): Promise<Pick<HubSourceSummary, "skills" | "sourceRevision" | "roleRoutes"> & { profiles: KitProfile[] }> {
    if (!isRepositoryConfigured(policy.repository)) {
      return { profiles: DEFAULT_SHARED_PROFILES as KitProfile[], sourceRevision: null };
    }
    if (this.sameSnapshotForPolicy(policy)) {
      return {
        profiles: this.lastSnapshot!.bundle.profiles,
        roleRoutes: this.lastSnapshot!.roleRoutes,
        skills: this.lastSnapshot!.skills,
        sourceRevision: this.lastSnapshot!.sourceRevision,
      };
    }
    if (this.sameSourceForPolicy(policy) && this.lastSource!.profiles?.length) {
      return {
        profiles: this.lastSource!.profiles,
        roleRoutes: this.lastSource!.roleRoutes,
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
    ).catch(
      (): CachedMirrorSummary => ({
        sourceRevision: null,
      }),
    );
    if (cached.profiles?.length) {
      return {
        profiles: cached.profiles,
        roleRoutes: cached.roleRoutes,
        skills: cached.skills,
        sourceRevision: cached.sourceRevision,
      };
    }
    try {
      const snap = await this.ensureSnapshot(false);
      return {
        profiles: snap.bundle.profiles,
        roleRoutes: snap.roleRoutes,
        skills: snap.skills,
        sourceRevision: snap.sourceRevision,
      };
    } catch {
      return { profiles: DEFAULT_SHARED_PROFILES as KitProfile[], sourceRevision: null };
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
    this.pushJobs.dispose();
    this.capturedPaseo = null;
    this.pendingAutoAlignRegs.clear();
    this.registrationToServerId.clear();
    this.modelBlockedRevisions.clear();
    this.convergeableRevisions.clear();
    this.writeProbeMemory.clear();
    this.prewarmInFlight.clear();
    this.prewarmFailCooldown.clear();
    clearHubSnapshotCache();
  }

  protected async withHostClient<T>(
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

  protected buildHubSourceFromSnapshot(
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
      ...(snapshot.roleRoutes ? { roleRoutes: snapshot.roleRoutes } : {}),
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
              roleRoutes: this.lastSnapshot!.roleRoutes,
              skills: this.lastSnapshot!.skills,
              enablePaseoTools: this.lastSnapshot!.bundle.enable_paseo_tools,
              ...(this.lastSnapshot!.extends !== undefined ? { extends: this.lastSnapshot!.extends } : {}),
              ...(this.lastSnapshot!.upstream !== undefined ? { upstream: this.lastSnapshot!.upstream } : {}),
            }
          : samePrevSource && this.lastSource?.profiles
            ? {
                profiles: this.lastSource.profiles,
                roleRoutes: this.lastSource.roleRoutes,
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

  async checkPluginVersion(paseo: PaseoApi, input?: c.HubPluginVersionInput): Promise<c.HubPluginVersionOutput> {
    this.bindRuntime(paseo);
    return this.versionChecker.check(paseo, input);
  }
}
