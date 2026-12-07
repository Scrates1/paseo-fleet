import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SettingsState } from "@getpaseo/plugin/client";
import {
  hubHostsAddRpc,
  hubHostsListRpc,
  hubHostsRemoveRpc,
  hubInspectRpc,
  hubPushRpc,
  observationListRpc,
} from "../shared/contracts.ts";
import type { PolicySchema } from "../shared/settings.ts";
import type { Rpc } from "../shared/remote-ops.ts";
import {
  SHARED_INSPECTION_SWR_TTL_MS,
  SHARED_INSPECTION_TTL_MS,
  clearSharedInspections,
  ensureObserverRpcBound,
  getFreshSharedInspections,
  getSharedHubDirectory,
  getSharedObservations,
  getSharedSourceEpoch,
  publishHubDirectoryUpdate,
  publishObservationRemoval,
  publishObservationSnapshot,
  publishObservationUpdate,
  publishSharedInspection,
  publishSharedPolicy,
  resolveObserverRpcIdentity,
  subscribeHubDirectoryUpdates,
  subscribeObservationRemovals,
  subscribeObservationUpdates,
} from "./observer-state.ts";
import { clientInstanceId } from "./sidebar-observer.tsx";
import {
  buildHubHosts,
  compareIsoTime,
  describeOperation,
  mergeObservationRecord,
  translateBlockers,
  type AnchorPromptState,
  type BatchOutcome,
  type FilterKind,
  type HostBusyState,
  type HostNote,
  type HubDirectoryState,
  type HubSourceInfo,
  type HostViewModel,
  type InspectState,
  type LiveHostInspection,
} from "./fleet-model.ts";
import {
  createStaticTranslator,
  localizeServerMessage,
  type TranslateFn,
} from "./i18n-resources.ts";
import type { HostManageTab } from "./host-row.tsx";
import { aggregateFleetCatalog } from "./kit-model.ts";
import { HOST_PUSH_CONCURRENCY, type HostPushResult } from "./kit-publish-runner.ts";

const defaultZhTranslator = createStaticTranslator("zh-CN");

function computeHubSourceSignature(hubSource: HubSourceInfo | null | undefined): string {
  if (!hubSource) return "";
  const rev = hubSource.sourceRevision ?? "";
  const profileIds = Array.isArray(hubSource.profiles)
    ? hubSource.profiles.map((p: any) => String(p?.id ?? "")).join(",")
    : "";
  const locale = hubSource.extends?.locale ?? hubSource.upstream?.locale ?? "";
  return `${hubSource.repository}|${hubSource.branch}|${rev}|${profileIds}|${locale}`;
}

export interface UseFleetControllerOptions {
  rpc: Rpc;
  policy: SettingsState<typeof PolicySchema>;
  toast: { show: (message: string) => void; error: (message: string) => void };
  t?: TranslateFn;
  locale?: string;
}

interface FleetRuntimeAux {
  inFlightPushes: Record<string, Promise<HostPushResult> | undefined>;
  canShowInteractiveAnchor: ((serverId: string) => boolean) | null;
}

const FLEET_RUNTIME_AUX = new WeakMap<object, FleetRuntimeAux>();

function getFleetAux(key: object): FleetRuntimeAux {
  let aux = FLEET_RUNTIME_AUX.get(key);
  if (!aux) {
    aux = { inFlightPushes: {}, canShowInteractiveAnchor: null };
    FLEET_RUNTIME_AUX.set(key, aux);
  }
  return aux;
}

/**
 * Encapsulates multi-host fleet directory, observation subscriptions, per-host inspection,
 * Hub snapshot pushes, batch sync (with `needsAnchor` tracking), host overrides, and Add/Remove host RPCs.
 *
 * State slot order is intentionally preserved (`states[0]=cache`, `states[1]=inspection`,
 * `hubDirectory` followed immediately by `hubLoaded`).
 */
export function useFleetController({ rpc, policy, toast, t, locale }: UseFleetControllerOptions) {
  ensureObserverRpcBound(rpc);
  if (policy.status === "ready") {
    publishSharedPolicy(policy.values);
  }
  const rpcIdentity = resolveObserverRpcIdentity(rpc);
  const currentSourceEpoch = getSharedSourceEpoch();
  const initialSharedDir = getSharedHubDirectory();
  const initialSharedObs = getSharedObservations();
  const initialSwrInspections = getFreshSharedInspections(
    SHARED_INSPECTION_SWR_TTL_MS,
    initialSharedDir?.hubSource?.sourceRevision ?? null,
  );
  const initialFreshInspections = getFreshSharedInspections(
    SHARED_INSPECTION_TTL_MS,
    initialSharedDir?.hubSource?.sourceRevision ?? null,
  );
  // Keep states[0]=cache, states[1]=inspection for predictable hook layout.
  const [cache, setCache] = useState<Record<string, any>>(() => initialSharedObs.records);
  const [inspection, setInspection] = useState<Record<string, LiveHostInspection>>(
    () => initialSwrInspections,
  );
  const [confirmedAnchors, setConfirmedAnchors] = useState<Record<string, boolean>>({});
  const [overrides, setOverrides] = useState<Record<string, Record<string, any>>>({});
  const [busyMap, setBusyMap] = useState<Record<string, HostBusyState>>({});
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchProgress, setBatchProgress] = useState<string | null>(null);
  const [batchOutcome, setBatchOutcome] = useState<BatchOutcome | null>(null);
  const [lastHostNote, setLastHostNote] = useState<Record<string, HostNote>>({});
  const [filter, setFilter] = useState<FilterKind>("all");
  const [search, setSearch] = useState("");
  const [anchorPrompt, setAnchorPrompt] = useState<AnchorPromptState | null>(null);
  const [managedHost, setManagedHost] = useState<{
    serverId: string;
    initialTab: HostManageTab;
  } | null>(null);
  const [inspectSeq] = useState<Record<string, number>>(() => ({}));
  const [lastRevSeen] = useState<Record<string, string | null>>(() => ({}));
  const [inspectStatus, setInspectStatus] = useState<Record<string, InspectState>>(() => {
    const initStatus: Record<string, InspectState> = {};
    for (const sid of Object.keys(initialSwrInspections)) {
      initStatus[sid] = { state: "ready" };
    }
    return initStatus;
  });
  const [obsSettledState, setObsSettledState] = useState<boolean>(
    () => initialSharedObs.loaded || Boolean(initialSharedDir && !initialSharedDir.supported),
  );
  const [hubDirectory, setHubDirectory] = useState<HubDirectoryState>(() =>
    initialSharedDir?.supported
      ? initialSharedDir
      : {
          supported: false,
          self: null,
          hosts: [],
          hubSource: null,
        },
  );
  const [hubLoaded, setHubLoaded] = useState(() => Boolean(initialSharedDir));
  const [hubLoadError, setHubLoadError] = useState<string | null>(null);
  const [addHostOpen, setAddHostOpen] = useState(false);
  const [addHostLabel, setAddHostLabel] = useState("");
  const [addHostConnection, setAddHostConnection] = useState("");
  const [addHostSaving, setAddHostSaving] = useState(false);
  const [addHostError, setAddHostError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const hubHostsRef = useRef<ReturnType<typeof buildHubHosts>>([]);
  const hubDirectoryRef = useRef(hubDirectory);
  const optionsRef = useRef({ policy, toast, t, locale });
  const inspectHostRef = useRef<
    (serverId: string, label: string, silent?: boolean) => Promise<LiveHostInspection | null>
  >(async () => null);
  const pollInFlightRef = useRef(false);
  const batchBusyRef = useRef(false);
  const refreshingRef = useRef(false);
  const policyMutationRef = useRef(false);
  const publishInFlightRef = useRef(false);
  const busyTokensRef = useRef<Record<string, number>>({});
  const nextBusyTokenRef = useRef(1);
  const prevOnlineIdsRef = useRef<Set<string>>(new Set());
  const prevAutoAlignIdsRef = useRef<Set<string>>(new Set());
  const hydratedFreshIdsRef = useRef<Set<string>>(new Set(Object.keys(initialFreshInspections)));
  const lastInspectedSourceSigRef = useRef<string>(
    computeHubSourceSignature(initialSharedDir?.hubSource),
  );
  const confirmedAnchorsRef = useRef<Record<string, boolean>>(confirmedAnchors);
  const overridesRef = useRef<Record<string, Record<string, any>>>(overrides);
  const prevRpcIdentityRef = useRef<unknown>(rpcIdentity);
  const prevSourceEpochRef = useRef<number>(currentSourceEpoch);
  const activeRpcRef = useRef<Rpc>(rpc);

  hubDirectoryRef.current = hubDirectory;
  optionsRef.current = { policy, toast, t, locale };
  confirmedAnchorsRef.current = confirmedAnchors;
  overridesRef.current = overrides;
  activeRpcRef.current = rpc;

  function updateConfirmedAnchors(
    updater:
      | Record<string, boolean>
      | ((prev: Record<string, boolean>) => Record<string, boolean>),
  ): void {
    const next = typeof updater === "function" ? updater(confirmedAnchorsRef.current) : updater;
    confirmedAnchorsRef.current = next;
    setConfirmedAnchors(next);
  }

  function updateOverrides(
    updater:
      | Record<string, Record<string, any>>
      | ((prev: Record<string, Record<string, any>>) => Record<string, Record<string, any>>),
  ): void {
    const next = typeof updater === "function" ? updater(overridesRef.current) : updater;
    overridesRef.current = next;
    setOverrides(next);
  }

  function resetInspectionsForSourceChange(): void {
    for (const key of Object.keys(inspectSeq)) {
      inspectSeq[key] = (inspectSeq[key] ?? 0) + 1;
    }
    hydratedFreshIdsRef.current.clear();
    lastInspectedSourceSigRef.current = "";
    clearSharedInspections();
    setInspection({});
    setInspectStatus({});
    setHubDirectory((prev) => {
      if (!prev.hubSource) return prev;
      const cleared: HubDirectoryState = { ...prev, hubSource: null };
      hubDirectoryRef.current = cleared;
      return cleared;
    });
  }

  if (prevRpcIdentityRef.current !== rpcIdentity) {
    prevRpcIdentityRef.current = rpcIdentity;
    prevSourceEpochRef.current = currentSourceEpoch;
    for (const key of Object.keys(inspectSeq)) {
      inspectSeq[key] = (inspectSeq[key] ?? 0) + 1;
    }
    for (const key of Object.keys(lastRevSeen)) {
      delete lastRevSeen[key];
    }
    hydratedFreshIdsRef.current.clear();
    prevOnlineIdsRef.current.clear();
    prevAutoAlignIdsRef.current.clear();
    lastInspectedSourceSigRef.current = "";
    busyTokensRef.current = {};
    const emptyDir: HubDirectoryState = {
      supported: false,
      self: null,
      hosts: [],
      hubSource: null,
    };
    hubDirectoryRef.current = emptyDir;
    setCache({});
    setInspection({});
    setInspectStatus({});
    updateConfirmedAnchors({});
    updateOverrides({});
    setBusyMap({});
    setLastHostNote({});
    setBatchOutcome(null);
    setAnchorPrompt(null);
    setManagedHost(null);
    setObsSettledState(getSharedObservations().loaded);
    setHubDirectory(emptyDir);
    setHubLoaded(false);
    setHubLoadError(null);
  } else if (prevSourceEpochRef.current !== currentSourceEpoch) {
    prevSourceEpochRef.current = currentSourceEpoch;
    resetInspectionsForSourceChange();
  }

  const tr = (): TranslateFn => optionsRef.current.t ?? defaultZhTranslator;

  const hubHosts = buildHubHosts(hubDirectory);
  hubHostsRef.current = hubHosts;

  async function inspectAllOnlineHosts(silent = true): Promise<void> {
    const targets = hubHostsRef.current
      .filter((h) => h.status === "online" && h.hasRealServerId && !h.autoAligning)
      .map((h) => ({ serverId: h.serverId, label: h.label }));
    if (targets.length === 0) return;
    let cursor = 0;
    const workers = Array.from({ length: Math.min(4, targets.length) }, async () => {
      while (cursor < targets.length) {
        const next = targets[cursor++];
        await inspectHostRef.current(next.serverId, next.label, silent);
      }
    });
    await Promise.allSettled(workers);
  }

  const handleHubSourceFromKit = useCallback((nextHubSource: any) => {
    const prevSig = computeHubSourceSignature(hubDirectoryRef.current.hubSource);
    const nextSig = computeHubSourceSignature(nextHubSource);
    setHubDirectory((prev) => {
      const updatedDir: HubDirectoryState = {
        ...prev,
        hubSource: nextHubSource,
      };
      hubDirectoryRef.current = updatedDir;
      if (updatedDir.supported) publishHubDirectoryUpdate(updatedDir);
      return updatedDir;
    });
    if (
      nextSig &&
      nextSig !== lastInspectedSourceSigRef.current &&
      (nextSig !== prevSig || !lastInspectedSourceSigRef.current)
    ) {
      lastInspectedSourceSigRef.current = nextSig;
      hydratedFreshIdsRef.current.clear();
      clearSharedInspections();
      // Defer to a microtask so any Save & Sync host push acquires busyTokensRef first.
      void Promise.resolve().then(() => {
        if (hubDirectoryRef.current.supported) {
          void inspectAllOnlineHosts(true);
        }
      });
    }
  }, []);

  function acquireHostBusy(key: string, state: HostBusyState): number | null {
    if (busyTokensRef.current[key]) return null;
    const token = nextBusyTokenRef.current++;
    busyTokensRef.current[key] = token;
    setBusyMap((old) => ({ ...old, [key]: state }));
    return token;
  }

  function releaseHostBusy(key: string, token: number): void {
    if (busyTokensRef.current[key] !== token) return;
    delete busyTokensRef.current[key];
    setBusyMap((old) => {
      if (!(key in old)) return old;
      const next = { ...old };
      delete next[key];
      return next;
    });
  }

  function clearHostNote(serverId: string): void {
    setLastHostNote((old) => {
      if (!(serverId in old)) return old;
      const next = { ...old };
      delete next[serverId];
      return next;
    });
  }

  function clearStaleNoteIfNewer(serverId: string, incomingTs?: string | null): void {
    if (!incomingTs) return;
    setLastHostNote((old) => {
      const existing = old[serverId];
      if (!existing || compareIsoTime(incomingTs, existing.at) <= 0) return old;
      const next = { ...old };
      delete next[serverId];
      return next;
    });
  }

  function observationSyncFingerprint(row: any): string {
    return `${row?.sourceRevision ?? ""}|${row?.lastSyncAt ?? ""}|${row?.installedDigest ?? ""}`;
  }

  async function refreshHubDirectory(refreshSnapshot = false): Promise<HubDirectoryState | null> {
    const callRpc = rpc;
    const reqRpcId = resolveObserverRpcIdentity(callRpc);
    try {
      const res = await callRpc(hubHostsListRpc, { refreshSnapshot });
      if (resolveObserverRpcIdentity(activeRpcRef.current) !== reqRpcId) return null;
      if (res && typeof res === "object" && typeof res.supported === "boolean") {
        const next: HubDirectoryState = {
          supported: res.supported,
          self: res.self ?? null,
          hosts: Array.isArray(res.hosts) ? res.hosts : [],
          hubSource: res.hubSource ?? null,
        };
        hubDirectoryRef.current = next;
        setHubDirectory(next);
        setHubLoadError(null);
        setHubLoaded(true);
        publishHubDirectoryUpdate(next);
        if (!next.supported) {
          setCache({});
          setInspection({});
          setInspectStatus({});
          setObsSettledState(true);
        }
        return next;
      }
    } catch (err: any) {
      if (resolveObserverRpcIdentity(activeRpcRef.current) !== reqRpcId) return null;
      setHubLoadError(
        localizeServerMessage(err?.message, "errors.fleet.hubConnectFailed", tr()).slice(0, 140),
      );
    }
    if (resolveObserverRpcIdentity(activeRpcRef.current) === reqRpcId) {
      setHubLoaded(true);
    }
    return null;
  }

  async function refreshObservations(silent = true): Promise<string[]> {
    const changedRevisions: string[] = [];
    const callRpc = rpc;
    const reqRpcId = resolveObserverRpcIdentity(callRpc);
    try {
      const rows: any[] = await callRpc(observationListRpc, {});
      if (resolveObserverRpcIdentity(activeRpcRef.current) !== reqRpcId) return changedRevisions;
      if (!Array.isArray(rows)) return changedRevisions;
      publishObservationSnapshot(rows);
      const serverIds = new Set<string>();
      for (const row of rows) {
        if (!row?.serverId) continue;
        serverIds.add(row.serverId);
        const hasPrev = Object.prototype.hasOwnProperty.call(lastRevSeen, row.serverId);
        const prevKey = lastRevSeen[row.serverId];
        const nextKey = observationSyncFingerprint(row);
        if (hasPrev && nextKey !== "||" && prevKey !== nextKey) {
          changedRevisions.push(row.serverId);
        }
        lastRevSeen[row.serverId] = nextKey;
        clearStaleNoteIfNewer(row.serverId, row.lastSyncAt ?? row.lastObservedAt);
      }
      setCache((old) => {
        const next: Record<string, any> = {};
        for (const [id, existing] of Object.entries(old)) {
          if (serverIds.has(id) || busyTokensRef.current[id]) {
            next[id] = existing;
          }
        }
        for (const row of rows) {
          if (!row?.serverId) continue;
          next[row.serverId] = mergeObservationRecord(next[row.serverId], row);
        }
        return next;
      });
    } catch {
      if (!silent && resolveObserverRpcIdentity(activeRpcRef.current) === reqRpcId) {
        optionsRef.current.toast.error(tr()("errors.fleet.loadObservationsFailed"));
      }
    } finally {
      if (resolveObserverRpcIdentity(activeRpcRef.current) === reqRpcId) {
        setObsSettledState(true);
      }
    }
    return changedRevisions;
  }

  async function inspectSingleHost(
    serverId: string,
    label: string,
    silent = false,
  ): Promise<LiveHostInspection | null> {
    const hostInfo = hubHostsRef.current.find((x) => x.serverId === serverId);
    if (hostInfo && !hostInfo.hasRealServerId) return null;
    if (silent && (busyTokensRef.current[serverId] || hostInfo?.autoAligning)) return null;
    const seq = (inspectSeq[serverId] = (inspectSeq[serverId] ?? 0) + 1);
    const callRpc = rpc;
    const reqRpcId = resolveObserverRpcIdentity(callRpc);
    const startedAt = new Date().toISOString();
    setInspectStatus((old) => ({ ...old, [serverId]: { state: "loading" } }));
    try {
      const raw = await callRpc(hubInspectRpc, { targetServerId: serverId, label });
      if (
        inspectSeq[serverId] !== seq ||
        resolveObserverRpcIdentity(activeRpcRef.current) !== reqRpcId
      ) {
        return null;
      }
      const enriched: LiveHostInspection = {
        inspectedAt: raw?.inspectedAt ?? startedAt,
        paseoHome: raw?.paseoHome,
        installedDigest: raw?.installedDigest,
        skillMounted: Boolean(raw?.skillMounted ?? raw?.installedDigest),
        mcpEnabled: Boolean(raw?.mcpEnabled),
        roleStatuses: raw?.roleStatuses ?? [],
        detectedOverrides: raw?.detectedOverrides ?? {},
        autoMatchedOverrides: raw?.autoMatchedOverrides ?? {},
        blockers: raw?.blockers ?? [],
        catalog: raw?.catalog ?? {},
        ...(Array.isArray(raw?.providers) ? { providers: raw.providers } : {}),
      };
      setInspection((old) => ({ ...old, [serverId]: enriched }));
      setInspectStatus((old) => ({ ...old, [serverId]: { state: "ready" } }));
      publishSharedInspection(
        serverId,
        enriched,
        hubDirectoryRef.current.hubSource?.sourceRevision ?? null,
      );
      if (!silent) clearHostNote(serverId);
      if (raw?.observation) {
        if (
          !raw.observation.lastSyncAt ||
          compareIsoTime(enriched.inspectedAt, raw.observation.lastSyncAt) >= 0
        ) {
          lastRevSeen[serverId] = observationSyncFingerprint(raw.observation);
        }
        setCache((old) => ({
          ...old,
          [serverId]: mergeObservationRecord(old[serverId], raw.observation),
        }));
        publishObservationUpdate(raw.observation);
      }
      return enriched;
    } catch (e: any) {
      if (
        inspectSeq[serverId] === seq &&
        resolveObserverRpcIdentity(activeRpcRef.current) === reqRpcId
      ) {
        const translate = tr();
        const errMsg = localizeServerMessage(
          e?.message,
          "errors.fleet.readConfigFailed",
          translate,
        ).slice(0, 140);
        setInspectStatus((old) => ({ ...old, [serverId]: { state: "error", error: errMsg } }));
        if (!silent) {
          optionsRef.current.toast.error(translate("errors.fleet.inspectFailed", { label }));
        }
      }
      return null;
    }
  }

  inspectHostRef.current = inspectSingleHost;

  // Initial load & shared observer subscriptions
  useEffect(() => {
    const shared = getSharedHubDirectory();
    if (shared) {
      setHubDirectory(
        shared.supported
          ? shared
          : {
              supported: false,
              self: null,
              hosts: [],
              hubSource: null,
            },
      );
      setHubLoaded(true);
      if (!shared.supported) {
        setObsSettledState(true);
      }
    }
    const sharedObs = getSharedObservations();
    if (sharedObs.loaded) {
      setCache(sharedObs.records);
      setObsSettledState(true);
    }
    void refreshHubDirectory(false);
    void refreshObservations(false);
  }, [rpc]);

  useEffect(() => {
    const unsubRecord = subscribeObservationUpdates((record) => {
      const nextKey = observationSyncFingerprint(record);
      const hasPrev = Object.prototype.hasOwnProperty.call(lastRevSeen, record.serverId);
      const revChanged = hasPrev && nextKey !== "||" && lastRevSeen[record.serverId] !== nextKey;
      lastRevSeen[record.serverId] = nextKey;
      clearStaleNoteIfNewer(record.serverId, record.lastSyncAt ?? record.lastObservedAt);
      setObsSettledState(true);
      setCache((old) => ({
        ...old,
        [record.serverId]: mergeObservationRecord(old[record.serverId], record),
      }));
      if (revChanged) {
        const target = hubHostsRef.current.find(
          (x) =>
            x.serverId === record.serverId &&
            x.status === "online" &&
            x.hasRealServerId &&
            !x.autoAligning,
        );
        if (target) {
          void inspectHostRef.current(target.serverId, target.label, true);
        }
      }
    });
    const unsubRemove = subscribeObservationRemovals((serverId) => {
      setCache((old) => {
        if (!(serverId in old)) return old;
        const next = { ...old };
        delete next[serverId];
        return next;
      });
    });
    const unsubHub = subscribeHubDirectoryUpdates((dir) => {
      setHubDirectory(dir);
      setHubLoaded(true);
      if (!dir.supported) {
        setCache({});
        setInspection({});
        setInspectStatus({});
        setObsSettledState(true);
      }
    });
    return () => {
      unsubRecord();
      unsubRemove();
      unsubHub();
    };
  }, []);

  const hostSignature = JSON.stringify(
    hubHosts.map((h) => [h.serverId, h.status, h.hasRealServerId, Boolean(h.autoAligning)]),
  );
  const hubSourceSignature = computeHubSourceSignature(hubDirectory.hubSource);

  // Auto-inspect hosts when they transition online, finish auto-aligning, or hubSource changes
  useEffect(() => {
    let cancelled = false;
    const currentOnline = new Set<string>();
    const currentAutoAlign = new Set<string>();
    const targets: Array<{ serverId: string; label: string }> = [];
    const sourceChanged = Boolean(
      hubSourceSignature &&
        lastInspectedSourceSigRef.current &&
        hubSourceSignature !== lastInspectedSourceSigRef.current,
    );
    if (hubSourceSignature) {
      lastInspectedSourceSigRef.current = hubSourceSignature;
    }
    if (sourceChanged) {
      hydratedFreshIdsRef.current.clear();
    }
    for (const item of hubHostsRef.current) {
      if (!item.hasRealServerId) continue;
      if (item.autoAligning) currentAutoAlign.add(item.serverId);
      if (item.status === "online") {
        currentOnline.add(item.serverId);
        const justCameOnline = !prevOnlineIdsRef.current.has(item.serverId);
        const justFinishedAutoAlign =
          prevAutoAlignIdsRef.current.has(item.serverId) && !item.autoAligning;
        const skipHydratedColdMount =
          justCameOnline &&
          !justFinishedAutoAlign &&
          !sourceChanged &&
          hydratedFreshIdsRef.current.has(item.serverId);
        if (skipHydratedColdMount) {
          hydratedFreshIdsRef.current.delete(item.serverId);
          continue;
        }
        if (!item.autoAligning && (justCameOnline || justFinishedAutoAlign || sourceChanged)) {
          targets.push({ serverId: item.serverId, label: item.label });
        }
      }
    }
    const anyAutoAlignFinished = [...prevAutoAlignIdsRef.current].some(
      (id) => !currentAutoAlign.has(id),
    );
    prevOnlineIdsRef.current = currentOnline;
    prevAutoAlignIdsRef.current = currentAutoAlign;
    if (anyAutoAlignFinished) {
      void refreshObservations(true);
    }
    if (targets.length === 0) return;
    let cursor = 0;
    const workers = Array.from({ length: Math.min(4, targets.length) }, async () => {
      while (!cancelled && cursor < targets.length) {
        const next = targets[cursor++];
        await inspectHostRef.current(next.serverId, next.label, true);
      }
    });
    void Promise.allSettled(workers);
    return () => {
      cancelled = true;
    };
  }, [hostSignature, hubSourceSignature]);

  useEffect(() => {
    if (managedHost && !hubHosts.some((h) => h.serverId === managedHost.serverId)) {
      setManagedHost(null);
    }
  }, [managedHost, hostSignature]);

  const fleetCatalog = useMemo(() => aggregateFleetCatalog(inspection), [inspection]);

  function clearHostRoleOverride(serverId: string, profileId: string) {
    updateOverrides((old) => {
      const hostMap = old[serverId];
      if (!hostMap || !(profileId in hostMap)) return old;
      const nextHost = { ...hostMap };
      delete nextHost[profileId];
      const next = { ...old };
      if (Object.keys(nextHost).length > 0) next[serverId] = nextHost;
      else delete next[serverId];
      return next;
    });
  }

  function clearAllHostOverrides(serverId: string) {
    updateOverrides((old) => {
      if (!(serverId in old)) return old;
      const next = { ...old };
      delete next[serverId];
      return next;
    });
  }

  async function pushHostDetailed(
    serverId: string,
    allowHomeAnchor = false,
    quietToast = false,
    forceRefreshSnapshot = true,
    overridePatch?: Record<string, any>,
    includeStagedOverrides = true,
    waitIfPushing = false,
  ): Promise<HostPushResult> {
    const aux = getFleetAux(busyTokensRef);
    let waitedRounds = 0;
    while (waitIfPushing && aux.inFlightPushes[serverId] && waitedRounds < 4) {
      waitedRounds += 1;
      try {
        await aux.inFlightPushes[serverId];
      } catch {
        // Previous background push settled; proceed to push the newer snapshot.
      }
    }

    const translate = tr();
    const hostMeta = hubHostsRef.current.find((h) => h.serverId === serverId);
    if (hostMeta && !hostMeta.hasRealServerId) {
      const message = translate("errors.fleet.hostConnecting");
      if (!quietToast) optionsRef.current.toast.error(message);
      return { ok: false, message };
    }
    const token = acquireHostBusy(serverId, {
      operation: "hub_push",
      label: describeOperation("hub_push", translate),
    });
    if (token === null) {
      const message = translate("errors.fleet.hostBusy");
      if (!quietToast) optionsRef.current.toast.error(message);
      return { ok: false, message };
    }
    const hostLabel = hostMeta?.label ?? serverId;
    inspectSeq[serverId] = (inspectSeq[serverId] ?? 0) + 1;
    clearHostNote(serverId);

    let runPromise: Promise<HostPushResult> | undefined;
    runPromise = (async (): Promise<HostPushResult> => {
      try {
        const currentRpc = activeRpcRef.current;
        const reqRpcId = resolveObserverRpcIdentity(currentRpc);
        const useAnchor = allowHomeAnchor || Boolean(confirmedAnchorsRef.current[serverId]);
        if (allowHomeAnchor && !confirmedAnchorsRef.current[serverId]) {
          updateConfirmedAnchors((old) => (old[serverId] ? old : { ...old, [serverId]: true }));
        }
        const sentStagedOverrides = includeStagedOverrides
          ? { ...(overridesRef.current[serverId] ?? {}) }
          : null;
        const mergedExplicitOverrides = {
          ...(sentStagedOverrides ?? {}),
          ...(overridePatch ?? {}),
        };
        const hasExplicitOverrides = Object.keys(mergedExplicitOverrides).length > 0;
        const pushed = await currentRpc(hubPushRpc, {
          targetServerId: serverId,
          clientInstanceId,
          label: hostLabel,
          forceRefresh: forceRefreshSnapshot,
          fallbackAnchorPath: useAnchor ? "~" : undefined,
          profileOverrides: hasExplicitOverrides ? mergedExplicitOverrides : undefined,
          autoAdaptModels: true,
        });
        if (resolveObserverRpcIdentity(activeRpcRef.current) !== reqRpcId) {
          return { ok: false, message: "" };
        }
        const hostWasRemoved =
          hubHostsRef.current.length > 0 &&
          !hubHostsRef.current.some((h) => h.serverId === serverId);
        const result = pushed?.observation ?? pushed;
        let serverReturnedInspection = false;

        if (pushed?.hubSource) {
          setHubDirectory((prev) => {
            const updatedDir: HubDirectoryState = {
              ...prev,
              hubSource: pushed.hubSource,
            };
            hubDirectoryRef.current = updatedDir;
            if (updatedDir.supported) publishHubDirectoryUpdate(updatedDir);
            return updatedDir;
          });
        }
        if (hostWasRemoved) {
          return { ok: true, message: "" };
        }
        if (pushed?.inspection) {
          serverReturnedInspection = true;
          inspectSeq[serverId] = (inspectSeq[serverId] ?? 0) + 1;
          setInspection((old) => ({ ...old, [serverId]: pushed.inspection }));
          setInspectStatus((old) => ({ ...old, [serverId]: { state: "ready" } }));
          publishSharedInspection(
            serverId,
            pushed.inspection,
            pushed?.hubSource?.sourceRevision ??
              hubDirectoryRef.current.hubSource?.sourceRevision ??
              null,
          );
        }

        if (result) lastRevSeen[serverId] = observationSyncFingerprint(result);
        setCache((old) => ({
          ...old,
          [serverId]: mergeObservationRecord(old[serverId], result),
        }));
        publishObservationUpdate(result);

        if (
          sentStagedOverrides &&
          Object.keys(sentStagedOverrides).length > 0 &&
          result.status !== "blocked" &&
          result.status !== "failed"
        ) {
          updateOverrides((old) => {
            const curHost = old[serverId];
            if (!curHost) return old;
            const nextHost = { ...curHost };
            let changed = false;
            for (const [roleId, sentVal] of Object.entries(sentStagedOverrides)) {
              if (
                roleId in nextHost &&
                JSON.stringify(nextHost[roleId]) === JSON.stringify(sentVal)
              ) {
                delete nextHost[roleId];
                changed = true;
              }
            }
            if (!changed) return old;
            const next = { ...old };
            if (Object.keys(nextHost).length > 0) next[serverId] = nextHost;
            else delete next[serverId];
            return next;
          });
        }
        if (!serverReturnedInspection) {
          await inspectSingleHost(serverId, hostLabel, true);
        }

        const nowIso = new Date().toISOString();
        if (result.status === "blocked") {
          const msg = translate("errors.fleet.needsAttentionPrefix", {
            detail:
              translateBlockers(result.blockers, translate) ??
              translate("errors.fleet.openDetailFallback"),
          });
          setLastHostNote((old) => ({ ...old, [serverId]: { ok: false, text: msg, at: nowIso } }));
          if (!quietToast) optionsRef.current.toast.error(`${hostLabel} ${msg}`);
          return { ok: false, message: msg };
        }
        if (result.lastError || result.status === "failed") {
          const localizedErr = result.lastError
            ? localizeServerMessage(result.lastError, "errors.fleet.genericPushFailed", translate)
            : null;
          const msg = localizedErr
            ? translate("errors.fleet.syncFailedPrefix", { detail: localizedErr })
            : translate("errors.fleet.syncFailedPrefix", {
                detail:
                  translateBlockers(result.blockers, translate) ??
                  translate("errors.fleet.checkDeviceFallback"),
              });
          setLastHostNote((old) => ({ ...old, [serverId]: { ok: false, text: msg, at: nowIso } }));
          if (!quietToast) optionsRef.current.toast.error(`${hostLabel} ${msg}`);
          return { ok: false, message: msg };
        }

        const noteText =
          result.status === "applied"
            ? translate("errors.fleet.syncedLatestNote")
            : translate("errors.fleet.alreadyLatestNote");
        setLastHostNote((old) => ({ ...old, [serverId]: { ok: true, text: noteText, at: nowIso } }));
        if (!quietToast) {
          optionsRef.current.toast.show(
            translate("errors.fleet.hostMessage", { label: hostLabel, message: noteText }),
          );
        }
        return { ok: true, message: noteText };
      } catch (e: any) {
        const msg = String(e?.message ?? e);
        const nowIso = new Date().toISOString();
        const hostWasRemoved =
          hubHostsRef.current.length > 0 &&
          !hubHostsRef.current.some((h) => h.serverId === serverId);
        if (hostWasRemoved) {
          return { ok: false, message: msg };
        }
        if (/ANCHOR_CONFIRMATION_REQUIRED/.test(msg)) {
          const canShowModal =
            !quietToast &&
            !batchBusyRef.current &&
            (aux.canShowInteractiveAnchor ? aux.canShowInteractiveAnchor(serverId) : true);
          if (canShowModal) {
            setAnchorPrompt({
              serverId,
              hostLabel,
              overridePatch,
              forceRefreshSnapshot,
            });
          }
          const anchorMsg = canShowModal
            ? translate("errors.fleet.anchorNeededWait")
            : translate("errors.fleet.anchorNeededBatch");
          setLastHostNote((old) => ({
            ...old,
            [serverId]: { ok: false, text: anchorMsg, at: nowIso },
          }));
          if (!quietToast && !batchBusyRef.current && !canShowModal) {
            optionsRef.current.toast.error(
              translate("errors.fleet.hostMessage", { label: hostLabel, message: anchorMsg }),
            );
          }
          return { ok: false, message: anchorMsg, needsAnchor: true };
        }
        const friendly = /lease busy/i.test(msg)
          ? translate("errors.fleet.leaseBusy")
          : /Another configuration update is running/i.test(msg)
            ? translate("errors.fleet.concurrentUpdate")
            : /lease lost/i.test(msg)
              ? translate("errors.fleet.leaseLost")
              : /timeout/i.test(msg)
                ? translate("errors.fleet.remoteTimeout")
                : /exited before/i.test(msg)
                  ? translate("errors.fleet.remoteExitedEarly")
                  : /identity mismatch/i.test(msg)
                    ? translate("errors.fleet.identityMismatch")
                    : /模型|Provider|Git|主控中枢|目标设备|远端|Python/.test(msg)
                      ? localizeServerMessage(msg, "errors.fleet.genericPushFailed", translate)
                      : translate("errors.fleet.genericPushFailed");
        setLastHostNote((old) => ({
          ...old,
          [serverId]: { ok: false, text: friendly, at: nowIso },
        }));
        if (!quietToast) {
          optionsRef.current.toast.error(
            translate("errors.fleet.hostMessage", { label: hostLabel, message: friendly }),
          );
        }
        return { ok: false, message: friendly };
      } finally {
        if (aux.inFlightPushes[serverId] === runPromise) {
          delete aux.inFlightPushes[serverId];
        }
        releaseHostBusy(serverId, token);
      }
    })();

    aux.inFlightPushes[serverId] = runPromise;
    return runPromise;
  }

  async function pushHost(
    serverId: string,
    allowHomeAnchor = false,
    quietToast = false,
    forceRefreshSnapshot = true,
    overridePatch?: Record<string, any>,
  ): Promise<boolean> {
    const res = await pushHostDetailed(
      serverId,
      allowHomeAnchor,
      quietToast,
      forceRefreshSnapshot,
      overridePatch,
    );
    return res.ok;
  }

  async function runBatchPush(syncableTargets: readonly HostViewModel[], targetIds?: string[]) {
    if (
      batchBusyRef.current ||
      publishInFlightRef.current ||
      Object.keys(busyTokensRef.current).length > 0
    ) {
      return;
    }
    const list = targetIds
      ? syncableTargets.filter((m) => targetIds.includes(m.host.serverId))
      : [...syncableTargets];
    if (list.length === 0) return;
    batchBusyRef.current = true;
    setBatchBusy(true);
    const failedServerIds: string[] = [];
    const anchorNeededServerIds: string[] = [];
    let succeeded = 0;
    try {
      const translate = tr();
      // Warm server snapshot cache once before fanning out bounded-parallel E2EE pushes.
      const warmedDir = list.length > 1 ? await refreshHubDirectory(true) : null;
      const snapshotWarmed = Boolean(warmedDir?.supported && !warmedDir.hubSource?.error);
      const outcomes = new Array<HostPushResult>(list.length);
      let cursor = 0;
      let completed = 0;
      const workerCount = Math.max(1, Math.min(HOST_PUSH_CONCURRENCY, list.length));
      const workers = Array.from({ length: workerCount }, async () => {
        while (cursor < list.length) {
          const idx = cursor++;
          const item = list[idx];
          setBatchProgress(
            translate("devices.batchProgress", {
              current: Math.min(completed + 1, list.length),
              total: list.length,
              label: item.host.label,
            }),
          );
          outcomes[idx] = await pushHostDetailed(
            item.host.serverId,
            false,
            true,
            !snapshotWarmed && idx === 0,
          );
          completed++;
        }
      });
      await Promise.all(workers);
      for (let i = 0; i < list.length; i++) {
        const res = outcomes[i];
        if (res?.ok) {
          succeeded++;
        } else {
          failedServerIds.push(list[i].host.serverId);
          if (res?.needsAnchor) anchorNeededServerIds.push(list[i].host.serverId);
        }
      }
      setBatchOutcome({
        finishedAt: new Date().toISOString(),
        total: list.length,
        succeeded,
        failedServerIds,
        ...(anchorNeededServerIds.length > 0 ? { anchorNeededServerIds } : {}),
      });
      if (failedServerIds.length === 0) {
        optionsRef.current.toast.show(
          translate("devices.batchAllSucceeded", { count: succeeded }),
        );
      } else {
        optionsRef.current.toast.error(
          translate("devices.batchPartialFailed", {
            succeeded,
            failed: failedServerIds.length,
          }),
        );
      }
    } finally {
      setBatchProgress(null);
      batchBusyRef.current = false;
      setBatchBusy(false);
    }
  }

  function closeAddHostModal() {
    setAddHostOpen(false);
    setAddHostLabel("");
    setAddHostConnection("");
    setAddHostError(null);
  }

  async function submitAddHost(hubAutoPush: boolean) {
    const translate = tr();
    const conn = addHostConnection.trim();
    if (!conn) {
      setAddHostError(translate("devices.addDeviceEmptyError"));
      return;
    }
    setAddHostSaving(true);
    setAddHostError(null);
    try {
      const added = await rpc(hubHostsAddRpc, {
        connection: conn,
        ...(addHostLabel.trim() ? { label: addHostLabel.trim() } : {}),
      });
      const addedName = added?.label || addHostLabel.trim() || translate("devices.addDeviceDefaultName");
      closeAddHostModal();
      optionsRef.current.toast.show(
        hubAutoPush
          ? translate("devices.addDeviceSuccessAuto", { name: addedName })
          : translate("devices.addDeviceSuccess", { name: addedName }),
      );
      await refreshHubDirectory(false);
      await refreshObservations(true);
    } catch (e: any) {
      setAddHostError(localizeServerMessage(e?.message, "devices.addDeviceFailed", translate));
    } finally {
      setAddHostSaving(false);
    }
  }

  async function removeHubHost(registrationId: string, label: string, serverId?: string) {
    const translate = tr();
    const busyKey = serverId ?? `reg:${registrationId}`;
    const token = acquireHostBusy(busyKey, {
      operation: "remove",
      label: translate("devices.removingDevice"),
    });
    if (token === null) return;
    try {
      await rpc(hubHostsRemoveRpc, {
        registrationId,
        ...(serverId ? { serverId } : {}),
      });
      setManagedHost(null);
      const keysToClean = serverId ? [serverId, busyKey] : [busyKey];
      for (const key of keysToClean) {
        inspectSeq[key] = (inspectSeq[key] ?? 0) + 1;
        delete lastRevSeen[key];
        hydratedFreshIdsRef.current.delete(key);
        clearSharedInspections(key);
      }
      const dropKeys = <T extends Record<string, any>>(old: T): T => {
        let changed = false;
        const next: Record<string, any> = { ...old };
        for (const key of keysToClean) {
          if (key in next) {
            delete next[key];
            changed = true;
          }
        }
        return changed ? (next as T) : old;
      };
      setCache(dropKeys);
      setInspection(dropKeys);
      setInspectStatus(dropKeys);
      updateConfirmedAnchors(dropKeys);
      updateOverrides(dropKeys);
      setLastHostNote(dropKeys);
      setAnchorPrompt((cur) => (cur && keysToClean.includes(cur.serverId) ? null : cur));
      setBatchOutcome((cur) =>
        cur
          ? {
              ...cur,
              failedServerIds: cur.failedServerIds.filter((id) => !keysToClean.includes(id)),
              ...(cur.anchorNeededServerIds
                ? {
                    anchorNeededServerIds: cur.anchorNeededServerIds.filter(
                      (id) => !keysToClean.includes(id),
                    ),
                  }
                : {}),
            }
          : cur,
      );
      if (serverId) publishObservationRemoval(serverId);
      optionsRef.current.toast.show(translate("devices.removedDevice", { name: label }));
      await refreshHubDirectory(false);
    } catch (e: any) {
      optionsRef.current.toast.error(
        localizeServerMessage(e?.message, "devices.removeDeviceFailed", translate),
      );
    } finally {
      releaseHostBusy(busyKey, token);
    }
  }

  async function toggleHubAutoPushHost(serverId: string, label: string, enable: boolean) {
    if (policyMutationRef.current) return;
    policyMutationRef.current = true;
    try {
      const translate = tr();
      const cur = optionsRef.current.policy;
      if (cur.status !== "ready") return;
      const nextPaused = enable
        ? cur.values.hubAutoPushPausedServerIds.filter((x) => x !== serverId)
        : [...new Set([...cur.values.hubAutoPushPausedServerIds, serverId])];
      const ok = await cur.save(
        { ...cur.values, hubAutoPushPausedServerIds: nextPaused },
        cur.revision,
      );
      if (!ok) {
        const errText =
          optionsRef.current.policy.status === "ready" ? optionsRef.current.policy.saveError : null;
        optionsRef.current.toast.error(errText ?? translate("settings.updateToggleFailed"));
        await cur.reload();
        return;
      }
      optionsRef.current.toast.show(
        enable
          ? translate("devices.autoPushEnabledToast", { label })
          : translate("devices.autoPushPausedToast", { label }),
      );
    } finally {
      policyMutationRef.current = false;
    }
  }

  async function toggleExcludeHost(serverId: string, exclude: boolean) {
    if (policyMutationRef.current) return;
    policyMutationRef.current = true;
    try {
      const translate = tr();
      const cur = optionsRef.current.policy;
      if (cur.status !== "ready") return;
      const nextExcluded = exclude
        ? [...new Set([...cur.values.excludedServerIds, serverId])]
        : cur.values.excludedServerIds.filter((x) => x !== serverId);
      const ok = await cur.save({ ...cur.values, excludedServerIds: nextExcluded }, cur.revision);
      if (!ok) {
        const errText =
          optionsRef.current.policy.status === "ready" ? optionsRef.current.policy.saveError : null;
        optionsRef.current.toast.error(errText ?? translate("settings.updateHostStateFailed"));
        await cur.reload();
        return;
      }
      clearHostNote(serverId);
      optionsRef.current.toast.show(
        exclude ? translate("devices.excludePausedToast") : translate("devices.excludeResumedToast"),
      );
    } finally {
      policyMutationRef.current = false;
    }
  }

  async function refreshAllNow(refreshKitFn: () => Promise<unknown>) {
    if (
      refreshingRef.current ||
      batchBusyRef.current ||
      publishInFlightRef.current ||
      Object.keys(busyTokensRef.current).length > 0
    ) {
      return;
    }
    refreshingRef.current = true;
    setRefreshing(true);
    setLastHostNote({});
    try {
      const translate = tr();
      // P1-3: Refresh kit first to warm the server snapshot cache once, then reuse it for hubHostsListRpc.
      const kitResult = await refreshKitFn();
      const latestDir = await refreshHubDirectory(!kitResult);
      await refreshObservations(true);
      const targets =
        latestDir?.supported
          ? latestDir.hosts
              .filter((h) => h.status === "online" && h.serverId)
              .map((h) => ({ serverId: h.serverId!, label: h.label || h.serverId! }))
          : [];
      let cursor = 0;
      const workers = Array.from({ length: Math.min(4, targets.length) }, async () => {
        while (cursor < targets.length) {
          const next = targets[cursor++];
          await inspectHostRef.current(next.serverId, next.label, true);
        }
      });
      await Promise.allSettled(workers);
      if (latestDir?.hubSource?.error) {
        optionsRef.current.toast.error(
          translate("errors.fleet.readRepoFailed", {
            reason: localizeServerMessage(
              latestDir.hubSource.error,
              "errors.fleet.gitFetchFailed",
              translate,
            ),
          }),
        );
      } else {
        optionsRef.current.toast.show(translate("devices.refreshedAllToast"));
      }
    } finally {
      refreshingRef.current = false;
      setRefreshing(false);
    }
  }

  async function runBackgroundPollTick(isCancelled: () => boolean) {
    if (pollInFlightRef.current) return;
    pollInFlightRef.current = true;
    try {
      const latestDir = await refreshHubDirectory(false);
      if (isCancelled()) return;
      const changedIds = await refreshObservations(true);
      if (isCancelled() || changedIds.length === 0) return;
      const latestHosts = latestDir ? buildHubHosts(latestDir) : hubHostsRef.current;
      for (const id of changedIds) {
        if (isCancelled()) break;
        const target = latestHosts.find(
          (x) =>
            x.serverId === id &&
            x.status === "online" &&
            x.hasRealServerId &&
            !x.autoAligning,
        );
        if (target) {
          await inspectHostRef.current(target.serverId, target.label, true);
        }
      }
    } finally {
      pollInFlightRef.current = false;
    }
  }

  function isAnyOperationBusy(): boolean {
    return (
      pollInFlightRef.current ||
      batchBusyRef.current ||
      refreshingRef.current ||
      Object.keys(busyTokensRef.current).length > 0
    );
  }

  const initialObsFetching =
    !obsSettledState && !getSharedObservations().loaded && !(hubLoaded && !hubDirectory.supported);

  return {
    cache,
    inspection,
    overrides,
    setOverrides: updateOverrides,
    busyMap,
    batchBusy,
    batchBusyRef,
    batchProgress,
    batchOutcome,
    setBatchOutcome,
    lastHostNote,
    filter,
    setFilter,
    search,
    setSearch,
    anchorPrompt,
    setAnchorPrompt,
    managedHost,
    setManagedHost,
    inspectStatus,
    hubDirectory,
    hubLoaded,
    hubLoadError,
    initialObsFetching,
    hubHosts,
    fleetCatalog,
    addHostOpen,
    setAddHostOpen,
    addHostLabel,
    setAddHostLabel,
    addHostConnection,
    setAddHostConnection,
    addHostSaving,
    addHostError,
    setAddHostError,
    refreshing,
    publishInFlightRef,
    inspectHostRef,
    setAnchorPromptChecker: (fn: ((serverId: string) => boolean) | null) => {
      getFleetAux(busyTokensRef).canShowInteractiveAnchor = fn;
    },
    handleHubSourceFromKit,
    resetInspectionsForSourceChange,
    refreshHubDirectory,
    inspectSingleHost,
    clearHostNote,
    clearHostRoleOverride,
    clearAllHostOverrides,
    pushHostDetailed,
    pushHost,
    runBatchPush,
    closeAddHostModal,
    submitAddHost,
    removeHubHost,
    toggleHubAutoPushHost,
    toggleExcludeHost,
    refreshAllNow,
    runBackgroundPollTick,
    isAnyOperationBusy,
    confirmAnchorTarget: (target: AnchorPromptState) => {
      updateConfirmedAnchors((old) => ({ ...old, [target.serverId]: true }));
      setAnchorPrompt(null);
      void pushHost(
        target.serverId,
        true,
        false,
        target.forceRefreshSnapshot ?? true,
        target.overridePatch,
      );
    },
    cancelAnchorTarget: () => {
      if (anchorPrompt) clearHostNote(anchorPrompt.serverId);
      setAnchorPrompt(null);
    },
  };
}
