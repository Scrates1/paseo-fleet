import { computeHubSourceSignature, observationSyncFingerprint, readDirectory, readObservations, readInspection, refreshFleet, pollFleet } from "./fleet-controller-model.ts";
import { getFleetAux, makeHostPush, batchPush } from "./fleet-host-push.ts";
import type { KitProfileOverride } from "../shared/kit-profile.ts";
import type { ObservationRecord } from "../shared/contracts.ts";
import { caughtMessage } from "./kit-error.ts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SettingsState } from "@getpaseo/plugin/client";
import { hubHostsAddRpc, hubHostsRemoveRpc } from "../shared/contracts.ts";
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
  publishSharedPolicy,
  resolveObserverRpcIdentity,
  subscribeHubDirectoryUpdates,
  subscribeObservationRemovals,
  subscribeObservationUpdates,
} from "./observer-state.ts";
import {
  buildHubHosts,
  compareIsoTime,
  mergeObservationRecord,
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

type OverridePatch = Record<string, KitProfileOverride | null>;

const defaultZhTranslator = createStaticTranslator("zh-CN");

export interface UseFleetControllerOptions {
  rpc: Rpc;
  policy: SettingsState<typeof PolicySchema>;
  toast: { show: (message: string) => void; error: (message: string) => void };
  t?: TranslateFn;
  locale?: string;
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
  const [cache, setCache] = useState<Record<string, ObservationRecord>>(() => initialSharedObs.records);
  const [inspection, setInspection] = useState<Record<string, LiveHostInspection>>(
    () => initialSwrInspections,
  );
  const [confirmedAnchors, setConfirmedAnchors] = useState<Record<string, boolean>>({});
  const [overrides, setOverrides] = useState<Record<string, OverridePatch>>({});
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
  const overridesRef = useRef<Record<string, OverridePatch>>(overrides);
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
      | Record<string, OverridePatch>
      | ((prev: Record<string, OverridePatch>) => Record<string, OverridePatch>),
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

  const handleHubSourceFromKit = useCallback((nextHubSource: HubSourceInfo) => {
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

  const readContext = {
    activeRpcRef,
    rpc,
    tr,
    optionsRef,
    hubHostsRef,
    hubDirectoryRef,
    busyTokensRef,
    inspectSeq,
    lastRevSeen,
    setHubDirectory,
    setCache,
    setInspection,
    setInspectStatus,
    setHubLoadError,
    setHubLoaded,
    setObsSettledState,
    clearHostNote,
    clearStaleNoteIfNewer,
  };
  const refreshHubDirectory = (refresh = false) => readDirectory(readContext, refresh);
  const refreshObservations = (silent = true) => readObservations(readContext, silent);
  const inspectSingleHost = (id: string, label: string, silent = false) =>
    readInspection(readContext, id, label, silent);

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

  const pushHostDetailed = makeHostPush({
    activeRpcRef,
    tr,
    optionsRef,
    hubHostsRef,
    hubDirectoryRef,
    busyTokensRef,
    batchBusyRef,
    inspectSeq,
    lastRevSeen,
    setHubDirectory,
    setCache,
    setInspection,
    setInspectStatus,
    setLastHostNote,
    setAnchorPrompt,
    clearHostNote,
    acquireHostBusy,
    releaseHostBusy,
    confirmedAnchorsRef,
    updateConfirmedAnchors,
    overridesRef,
    updateOverrides,
    inspectSingleHost,
  });

  async function pushHost(
    serverId: string,
    allowHomeAnchor = false,
    quietToast = false,
    forceRefreshSnapshot = true,
    overridePatch?: OverridePatch,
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

  function runBatchPush(syncableTargets: readonly HostViewModel[], targetIds?: string[]) {
    return batchPush({
      tr,
      optionsRef,
      busyTokensRef,
      batchBusyRef,
      publishInFlightRef,
      setBatchProgress,
      setBatchBusy,
      setBatchOutcome,
      refreshHubDirectory,
      pushHostDetailed,
    }, syncableTargets, targetIds);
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
    } catch (e) {
      setAddHostError(localizeServerMessage(caughtMessage(e), "devices.addDeviceFailed", translate));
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
      const dropKeys = <T extends Record<string, unknown>>(old: T): T => {
        let changed = false;
        const next = { ...old };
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
    } catch (e) {
      optionsRef.current.toast.error(
        localizeServerMessage(caughtMessage(e), "devices.removeDeviceFailed", translate),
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

  const refreshContext = {
    tr,
    optionsRef,
    hubHostsRef,
    busyTokensRef,
    batchBusyRef,
    publishInFlightRef,
    pollInFlightRef,
    refreshingRef,
    setRefreshing,
    setLastHostNote,
    inspectHostRef,
    refreshHubDirectory,
    refreshObservations,
  };
  const refreshAllNow = (refreshKit: () => Promise<unknown>) => refreshFleet(refreshContext, refreshKit);
  const runBackgroundPollTick = (isCancelled: () => boolean) => pollFleet(refreshContext, isCancelled);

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
