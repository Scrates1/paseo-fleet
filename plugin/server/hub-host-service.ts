import { readDeviceQuota } from "../shared/remote-ops-quota.ts";
import { executeHubSnapshotPush, inspectHostViaRpc } from "../shared/remote-ops.ts";
import type { HostInspectionResult } from "../shared/remote-ops.ts";
import { normalizeRefreshProviders } from "../shared/remote-ops-catalog.ts";
import * as c from "../shared/contracts.ts";
import type {
  HubPushStartInput,
  HubPushStartOutput,
  HubPushStatusInput,
  HubPushStatusOutput,
} from "../shared/contracts-push.ts";
import { isRepositoryConfigured } from "../shared/settings.ts";
import type { EnrollmentPolicy } from "../shared/settings.ts";
import { buildCompressedPushPayload, readCachedMirrorSummary } from "./hub-sync.ts";
import type { HubSnapshot } from "./hub-sync.ts";

import { collectRoutedProfileIds, type KitProfileOverride } from "../shared/kit-profile.ts";
import type { PaseoApi, HubHostItem } from "./hub-manager-types.ts";
import {
  sanitizeErrorMessage,
  computeProviderCatalogFingerprint,
  isModelOverrideErrorMessage,
  isMirroredPinResolvingBlocker,
  validateRoleAvailability,
} from "./hub-host-overrides.ts";
import { buildPushOverridePayloads, enrichInspectionWithOverrides } from "./override-intents.ts";
import { HubKitService } from "./hub-kit-service.ts";

interface InspectInput {
  targetServerId: string;
  label?: string;
  refreshProviders?: string[];
}

interface Inspection extends HostInspectionResult {
  inspectedAt: string;
  observation?: c.ObservationRecord;
  [key: string]: unknown;
}

export abstract class HubHostService extends HubKitService {
  private readonly inFlightCatalogRefreshes = new Map<string, Promise<Inspection>>();

  protected abstract pruneExpiredPendingRegs(): void;
  protected abstract scheduleAutoAlignHost(paseo: PaseoApi, serverId: string, label: string): void;
  protected abstract ensurePendingAutoAlignWatcher(): void;

  async deviceQuota(paseo: PaseoApi, input: { targetServerId: string; refresh: boolean }) {
    const serverId = input.targetServerId;
    const gen = this.hostGen(serverId);
    const assertActive = () => this.assertPushHostActive(serverId, gen);
    try {
      assertActive();
      const projection = await this.withHostClient(paseo, serverId, api =>
        readDeviceQuota(api, this.localRpc(), input, assertActive));
      assertActive();
      return { serverId, projection };
    } catch {
      return { serverId, projection: { version: 1 as const, pools: [] } };
    }
  }

  async listHosts(paseo: PaseoApi, input: { refreshSnapshot?: boolean } = {}) {
    this.bindRuntime(paseo);
    const policy = await this.readPolicy();
    const repoConfigured = isRepositoryConfigured(policy.repository);
    await this.refreshListingSource(policy, repoConfigured, input);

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
      if (h.registrationId && h.serverId) {
        this.registrationToServerId.set(h.registrationId, h.serverId);
      }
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
    this.alignListedHosts(paseo, hosts);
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
      if (result.registrationId && result.serverId) {
        this.registrationToServerId.set(result.registrationId, result.serverId);
      }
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
        const found = (dir?.hosts ?? []).find((h) => h.registrationId === input.registrationId);
        if (found?.serverId) targetServerId = found.serverId;
      } catch {
        // Best-effort lookup before removal.
      }
    }
    if (!targetServerId) {
      targetServerId = this.registrationToServerId.get(input.registrationId);
    }
    await paseo.hosts.remove(input.registrationId);
    this.registrationToServerId.delete(input.registrationId);
    this.pendingAutoAlignRegs.delete(input.registrationId);
    if (this.pendingAutoAlignRegs.size === 0) {
      this.stopPendingAutoAlignWatcher();
    }
    if (targetServerId) {
      this.hostGenerations.set(targetServerId, this.hostGen(targetServerId) + 1);
      this.pushJobs.cancelForHost(targetServerId);
      this.modelBlockedRevisions.delete(targetServerId);
      this.convergeableRevisions.delete(targetServerId);
      this.overrideStore.remove(targetServerId);
      this.store.remove(targetServerId);
    }
    return { removed: true, registrationId: input.registrationId };
  }

  override dispose(): void {
    this.inFlightCatalogRefreshes.clear();
    super.dispose();
  }

  inspectHost(paseo: PaseoApi, input: InspectInput): Promise<Inspection> {
    this.bindRuntime(paseo);
    const gen = this.hostGen(input.targetServerId);
    const providers = normalizeRefreshProviders(input.refreshProviders).sort();
    if (!providers.length) return this.runInspection(paseo, input, gen, providers);

    // Provider IDs are arbitrary strings, so escape separators in the key.
    const scope = providers.map((id) => id.replaceAll("%", "%25").replaceAll(",", "%2C")).join(",");
    const key = `${input.targetServerId}::${gen}::${scope}`;
    const pending = this.inFlightCatalogRefreshes.get(key);
    if (pending) return pending;
    const refresh = this.runInspection(paseo, input, gen, providers).finally(() => {
      if (this.inFlightCatalogRefreshes.get(key) === refresh) this.inFlightCatalogRefreshes.delete(key);
    });
    if (!this.disposed) this.inFlightCatalogRefreshes.set(key, refresh);
    return refresh;
  }

  private async runInspection(
    paseo: PaseoApi,
    input: InspectInput,
    gen: number,
    refreshProviders: string[],
  ): Promise<Inspection> {
    const policy = await this.readPolicy();
    const kit = await this.getExpectedKit(policy);
    const startedAt = refreshProviders.length ? undefined : new Date().toISOString();
    const rawInspection = await this.withHostClient(paseo, input.targetServerId, (api) =>
      inspectHostViaRpc(api, kit.profiles, kit.skills, {
        refreshProviders,
        overrideRecord: this.overrideStore.get(input.targetServerId),
        routedProfileIds: collectRoutedProfileIds(kit.roleRoutes),
      }),
    );
    const inspectedAt = startedAt ?? new Date().toISOString();
    const active = !this.disposed && this.hostGen(input.targetServerId) === gen;
    if (!active && refreshProviders.length) return { inspectedAt, ...rawInspection };

    const overrideRecord = this.overrideStore.get(input.targetServerId);
    const inspection = enrichInspectionWithOverrides(rawInspection, overrideRecord);
    const prevObs = this.store.list().find((r) => r.serverId === input.targetServerId);
    if (rawInspection.refreshOutcome === "timeout" || rawInspection.refreshOutcome === "provider_error") {
      return { inspectedAt, ...inspection, ...(prevObs && active ? { observation: prevObs } : {}) };
    }

    const hardRpcBlockers = [
      ...new Set(
        inspection.blockers
          .filter((b) => !b.autoMatch && !isMirroredPinResolvingBlocker(b.profileId, inspection, overrideRecord))
          .map((b) => b.code),
      ),
    ];
    const providerFingerprint = computeProviderCatalogFingerprint(inspection);
    const isModelBlocked = hardRpcBlockers.includes("MODEL_OVERRIDE_REQUIRED");
    const hasAutoHealable = inspection.roleStatuses.some(
      (r) => r.overrideSource === "auto" && r.defaultAvailable === true,
    );
    let clearStaleModelFailure = false;
    if (active) {
      if (isModelBlocked) {
        this.convergeableRevisions.delete(input.targetServerId);
        if (kit.sourceRevision) {
          this.modelBlockedRevisions.set(input.targetServerId, {
            targetRevision: kit.sourceRevision,
            providerFingerprint,
          });
        }
      } else {
        this.modelBlockedRevisions.delete(input.targetServerId);
        if (hasAutoHealable) {
          this.convergeableRevisions.set(input.targetServerId, providerFingerprint);
        } else {
          this.convergeableRevisions.delete(input.targetServerId);
        }
        if (
          prevObs?.status === "failed" &&
          (isModelOverrideErrorMessage(prevObs.lastError) || prevObs.rpcBlockers?.includes("MODEL_OVERRIDE_REQUIRED"))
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
      lastObservedAt: inspectedAt,
      ...(inspection.installedDigest ? { installedDigest: inspection.installedDigest } : {}),
      ...(isModelBlocked && kit.sourceRevision ? { targetRevision: kit.sourceRevision } : {}),
      ...(clearStaleModelFailure ? { status: null, lastError: null } : {}),
      rpcBlockers: hardRpcBlockers,
      blockers: hardRpcBlockers,
    };
    const observation = active ? this.store.record(rawObs) : c.sanitizeObservationRecord(rawObs);
    return { inspectedAt, ...inspection, observation };
  }

  private assertPushHostActive(targetServerId: string, gen: number): void {
    if (this.disposed || this.hostGen(targetServerId) !== gen) {
      throw Error("Host removed while push was running");
    }
  }

  async pushHost(
    paseo: PaseoApi,
    input: {
      targetServerId: string;
      clientInstanceId: string;
      label?: string;
      forceRefresh?: boolean;
      fallbackAnchorPath?: string;
      profileOverrides?: Record<string, KitProfileOverride | null>;
      autoAdaptModels?: boolean;
      snapshotOverride?: HubSnapshot;
      expectedGen?: number;
    },
  ) {
    this.bindRuntime(paseo);
    const gen = input.expectedGen ?? this.hostGen(input.targetServerId);
    this.assertPushHostActive(input.targetServerId, gen);
    const isAutomatedPush = input.clientInstanceId === "hub_autopush" || input.clientInstanceId === "hub_autoalign";
    if (!isAutomatedPush) {
      this.modelBlockedRevisions.delete(input.targetServerId);
    }
    const snapshot = input.snapshotOverride ?? (await this.ensureSnapshot(Boolean(input.forceRefresh)));
    this.assertPushHostActive(input.targetServerId, gen);
    return this.withHostClient(paseo, input.targetServerId, async (api) => {
      const mirroredRecord = this.overrideStore.get(input.targetServerId);
      const routedProfileIds = collectRoutedProfileIds(snapshot.roleRoutes);
      const inspection = await inspectHostViaRpc(api, snapshot.bundle.profiles, snapshot.skills, {
        overrideRecord: mirroredRecord,
        routedProfileIds,
      });
      this.assertPushHostActive(input.targetServerId, gen);
      const explicitOverrides = input.profileOverrides ?? {};
      const autoAdapt = input.autoAdaptModels !== false;

      validateRoleAvailability(inspection, explicitOverrides, autoAdapt, mirroredRecord);

      const { legacyProfileOverrides, overrideIntents, appliedOverrides } = buildPushOverridePayloads(
        snapshot,
        inspection,
        explicitOverrides,
        autoAdapt,
        mirroredRecord,
      );
      const compressedPayload = buildCompressedPushPayload(snapshot, legacyProfileOverrides, {
        overrideIntents,
      });
      let observation;
      try {
        observation = await executeHubSnapshotPush(api, this.localRpc({ serverId: input.targetServerId, gen }), {
          targetServerId: input.targetServerId,
          clientInstanceId: input.clientInstanceId,
          label: input.label,
          compressedPayload,
          sourceRevision: snapshot.sourceRevision,
          fallbackAnchorPath: input.fallbackAnchorPath,
          paseoHome: inspection.paseoHome,
          onTargetOverrides: (overrideMeta) => {
            if (!this.disposed && this.hostGen(input.targetServerId) === gen) {
              this.overrideStore.syncFromTarget(input.targetServerId, overrideMeta);
            }
          },
        });
      } finally {
        this.convergeableRevisions.delete(input.targetServerId);
      }

      if (!this.disposed && this.hostGen(input.targetServerId) === gen && observation?.status !== "failed" && !observation?.lastError) {
        this.modelBlockedRevisions.delete(input.targetServerId);
      }

      const rawRefreshed =
        !this.disposed && this.hostGen(input.targetServerId) === gen
          ? await inspectHostViaRpc(api, snapshot.bundle.profiles, snapshot.skills, {
              overrideRecord: this.overrideStore.get(input.targetServerId),
              routedProfileIds,
              cachedCatalog: { catalog: inspection.catalog, providers: inspection.providers },
            }).catch(() => null)
          : null;
      const refreshedInspection = rawRefreshed
        ? enrichInspectionWithOverrides(rawRefreshed, this.overrideStore.get(input.targetServerId))
        : null;
      const hubSource = this.sameSource(this.lastSource, snapshot) ? this.lastSource : null;
      return {
        observation,
        sourceRevision: snapshot.sourceRevision,
        appliedOverrides,
        inspection: refreshedInspection ? { inspectedAt: new Date().toISOString(), ...refreshedInspection } : null,
        hubSource,
      };
    });
  }

  async startPushHost(paseo: PaseoApi, input: HubPushStartInput): Promise<HubPushStartOutput> {
    this.bindRuntime(paseo);
    return this.pushJobs.start(
      input,
      (expectedGen) => this.pushHost(paseo, { ...input, expectedGen }),
      (serverId) => this.hostGen(serverId),
    );
  }

  async getPushHostStatus(paseo: PaseoApi, input: HubPushStatusInput): Promise<HubPushStatusOutput> {
    this.bindRuntime(paseo);
    return this.pushJobs.getStatus(input);
  }

  async flushPushJobs(): Promise<void> {
    await this.pushJobs.flush();
  }

  private async refreshListingSource(
    policy: EnrollmentPolicy,
    repoConfigured: boolean,
    input: { refreshSnapshot?: boolean },
  ) {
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
            ...(cached.roleRoutes ? { roleRoutes: cached.roleRoutes } : {}),
            ...(cached.skills ? { skills: cached.skills } : {}),
            ...(cached.enablePaseoTools !== undefined ? { enablePaseoTools: cached.enablePaseoTools } : {}),
            ...(cached.extends !== undefined ? { extends: cached.extends } : {}),
            ...(cached.upstream !== undefined ? { upstream: cached.upstream } : {}),
          };
          this.lastSourceLocale = policy.locale;
        }
      }
    }
  }

  private alignListedHosts(paseo: PaseoApi, hosts: HubHostItem[]) {
    if (this.pendingAutoAlignRegs.size > 0) {
      this.pruneExpiredPendingRegs();
      const presentRegs = new Set(hosts.map((h) => h.registrationId).filter((id): id is string => Boolean(id)));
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
  }
}
