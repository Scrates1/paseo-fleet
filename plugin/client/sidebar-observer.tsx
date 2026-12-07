import React, { useEffect, useRef, useState } from "react";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { useSettings, type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { hubHostsListRpc, hubInspectRpc, observationListRpc } from "../shared/contracts.ts";
import { isRepositoryConfigured, policySettings } from "../shared/settings.ts";
import {
  ensureObserverRpcBound,
  getSharedHubDirectory,
  getSharedObservations,
  observerStatus,
  publishHubDirectoryUpdate,
  publishObservationSnapshot,
  publishObservationUpdate,
  publishSharedInspection,
  publishSharedPolicy,
  resolveObserverRpcIdentity,
  subscribeHubDirectoryUpdates,
  subscribeObservationRemovals,
  subscribeObservationUpdates,
  updateObserverStatus,
} from "./observer-state.ts";
import {
  buildHubHosts,
  computeFleetTargetRevision,
  deriveHostViewModel,
  mergeObservationRecord,
  type HubDirectoryState,
  type LiveHostInspection,
} from "./fleet-model.ts";
import { useManagerRpc } from "./use-manager-rpc.ts";
import { useFleetTranslation } from "./i18n.ts";

export const clientInstanceId = "manager_" + Math.random().toString(36).slice(2);

const EMPTY_HUB_DIR: HubDirectoryState = {
  supported: false,
  self: null,
  hosts: [],
  hubSource: null,
};

export function SidebarObserver(props: PluginSidebarItemProps) {
  const { t } = useFleetTranslation();
  const settings = useSettings(policySettings);
  const rpc = useManagerRpc();
  ensureObserverRpcBound(rpc);
  const rpcIdentity = resolveObserverRpcIdentity(rpc);
  const [last, setLast] = useState<string | null>(observerStatus.lastScan);
  const [obsCache, setObsCache] = useState<Record<string, any>>(() => getSharedObservations().records);
  const [hubDirectory, setHubDirectory] = useState<HubDirectoryState>(() => {
    const shared = getSharedHubDirectory();
    return shared?.supported ? shared : EMPTY_HUB_DIR;
  });
  const [hubUnsupported, setHubUnsupported] = useState<boolean>(() => {
    const shared = getSharedHubDirectory();
    return Boolean(shared && !shared.supported);
  });
  const scanGenRef = useRef(0);
  const policyRef = useRef(settings.status === "ready" ? settings.values : null);
  const prevRpcIdentityRef = useRef<unknown>(rpcIdentity);
  if (prevRpcIdentityRef.current !== rpcIdentity) {
    prevRpcIdentityRef.current = rpcIdentity;
    scanGenRef.current++;
    setObsCache({});
    setHubDirectory(EMPTY_HUB_DIR);
    setHubUnsupported(false);
    setLast(null);
  }
  if (settings.status === "ready") {
    policyRef.current = settings.values;
    publishSharedPolicy(settings.values);
  }

  useEffect(() => {
    updateObserverStatus({ active: true });
    const shared = getSharedHubDirectory();
    if (shared) {
      setHubDirectory(shared.supported ? shared : EMPTY_HUB_DIR);
      setHubUnsupported(!shared.supported);
    }
    const unsubRecord = subscribeObservationUpdates((record) => {
      setObsCache((old) => ({
        ...old,
        [record.serverId]: mergeObservationRecord(old[record.serverId], record),
      }));
    });
    const unsubRemove = subscribeObservationRemovals((serverId) => {
      setObsCache((old) => {
        if (!(serverId in old)) return old;
        const next = { ...old };
        delete next[serverId];
        return next;
      });
    });
    const unsubHub = subscribeHubDirectoryUpdates((dir) => {
      setHubDirectory(dir.supported ? dir : EMPTY_HUB_DIR);
      setHubUnsupported(!dir.supported);
      if (!dir.supported) {
        setObsCache({});
      }
    });
    return () => {
      unsubRecord();
      unsubRemove();
      unsubHub();
      updateObserverStatus({ active: false, scanning: false });
    };
  }, []);

  const scanSourceKey =
    settings.status === "ready"
      ? `${settings.values.repository}\0${settings.values.branch}\0${settings.values.locale ?? ""}`
      : settings.status;

  useEffect(() => {
    if (settings.status !== "ready") return;
    let cancelled = false;
    const scanGen = ++scanGenRef.current;
    updateObserverStatus({ scanning: true });
    void (async () => {
      try {
        let activeHubDir: HubDirectoryState = EMPTY_HUB_DIR;
        let hubDirAuthoritative = false;
        try {
          const hubRes = await rpc(hubHostsListRpc, {});
          if (hubRes && typeof hubRes === "object" && typeof hubRes.supported === "boolean") {
            hubDirAuthoritative = true;
            if (hubRes.supported && Array.isArray(hubRes.hosts)) {
              activeHubDir = {
                supported: true,
                self: hubRes.self ?? null,
                hosts: hubRes.hosts,
                hubSource: hubRes.hubSource ?? null,
              };
              if (!cancelled) {
                setHubUnsupported(false);
                setHubDirectory(activeHubDir);
                publishHubDirectoryUpdate(activeHubDir);
              }
            } else if (!hubRes.supported && !cancelled) {
              setHubUnsupported(true);
              setHubDirectory(EMPTY_HUB_DIR);
              publishHubDirectoryUpdate(EMPTY_HUB_DIR);
            }
          }
        } catch {
          // Transient RPC error; keep previous directory.
        }

        const hubHosts = buildHubHosts(activeHubDir);
        const validIds = hubDirAuthoritative
          ? new Set(hubHosts.filter((h) => h.hasRealServerId).map((h) => h.serverId))
          : undefined;
        const obsMap: Record<string, any> = {};
        let obsListLoaded = false;
        try {
          const existingObs = await rpc(observationListRpc, {});
          if (Array.isArray(existingObs)) {
            obsListLoaded = true;
            for (const r of existingObs) {
              if (r?.serverId && (validIds === undefined || validIds.has(r.serverId))) {
                obsMap[r.serverId] = r;
              }
            }
            if (!cancelled) {
              publishObservationSnapshot(existingObs, validIds);
            }
          }
        } catch {
          // Non-fatal cache preload error.
        }

        const excludedIds = policyRef.current?.excludedServerIds ?? [];
        const onlineHosts = hubHosts.filter(
          (h) =>
            h.status === "online" &&
            h.hasRealServerId &&
            !h.autoAligning &&
            !excludedIds.includes(h.serverId),
        );
        let cursor = 0;
        const workers = Array.from({ length: Math.min(4, onlineHosts.length) }, async () => {
          while (!cancelled && cursor < onlineHosts.length) {
            const host = onlineHosts[cursor++];
            try {
              // Hub hosts are pushed centrally by server-side HubManager; sidebar performs read-only RPC inspection.
              const startedAt = new Date().toISOString();
              const res = await rpc(hubInspectRpc, { targetServerId: host.serverId, label: host.label });
              if (!cancelled && res) {
                const enriched: LiveHostInspection = {
                  inspectedAt: res.inspectedAt ?? startedAt,
                  paseoHome: res.paseoHome,
                  installedDigest: res.installedDigest,
                  skillMounted: Boolean(res.skillMounted ?? res.installedDigest),
                  mcpEnabled: Boolean(res.mcpEnabled),
                  roleStatuses: res.roleStatuses ?? [],
                  detectedOverrides: res.detectedOverrides ?? {},
                  autoMatchedOverrides: res.autoMatchedOverrides ?? {},
                  blockers: res.blockers ?? [],
                  catalog: res.catalog ?? {},
                  ...(Array.isArray(res.providers) ? { providers: res.providers } : {}),
                };
                publishSharedInspection(
                  host.serverId,
                  enriched,
                  activeHubDir.hubSource?.sourceRevision ?? null,
                );
                if (res.observation) {
                  obsMap[host.serverId] = mergeObservationRecord(obsMap[host.serverId], res.observation);
                  publishObservationUpdate(res.observation);
                }
              }
            } catch {
              // Manual dashboard inspection shows actionable errors; never retain raw exceptions.
            }
          }
        });
        await Promise.allSettled(workers);
        if (!cancelled) {
          setObsCache((old) => {
            const next: Record<string, any> = {};
            if (!obsListLoaded) {
              for (const [id, rec] of Object.entries(old)) {
                if (validIds === undefined || validIds.has(id)) next[id] = rec;
              }
            }
            for (const [id, rec] of Object.entries(obsMap)) {
              if (validIds !== undefined && !validIds.has(id)) continue;
              next[id] = mergeObservationRecord(next[id] ?? old[id], rec);
            }
            return next;
          });
          const ts = new Date().toISOString();
          if (scanGenRef.current === scanGen) {
            updateObserverStatus({ lastScan: ts, scanning: false });
          }
          setLast(ts);
        }
      } finally {
        if (cancelled && scanGenRef.current === scanGen) {
          updateObserverStatus({ scanning: false });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [scanSourceKey, rpc]);

  // Lightweight 60s observation refresh so sidebar badge stays fresh when Dashboard is closed.
  useEffect(() => {
    if (settings.status !== "ready") return;
    let cancelled = false;
    const timer = setInterval(() => {
      if (cancelled) return;
      void rpc(observationListRpc, {})
        .then((rows: any) => {
          if (cancelled || !Array.isArray(rows)) return;
          publishObservationSnapshot(rows);
          setObsCache((old) => {
            const next: Record<string, any> = {};
            for (const r of rows) {
              if (r?.serverId) {
                next[r.serverId] = mergeObservationRecord(next[r.serverId] ?? old[r.serverId], r);
              }
            }
            return next;
          });
        })
        .catch(() => {});
    }, 60_000);
    (timer as { unref?: () => void }).unref?.();
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [settings.status, rpc]);

  let suffix = t("surface.sidebarLoading");
  if (settings.status === "ready") {
    const policy = settings.values;
    const hubHosts = buildHubHosts(hubDirectory);
    const { revision: fleetTargetRev, observedAt: fleetTargetAt } = computeFleetTargetRevision(
      obsCache,
      hubDirectory.hubSource,
    );
    const hubProfilesCount = hubDirectory.hubSource?.profiles?.length ?? 0;
    const expectedMcpEnabled = hubDirectory.hubSource?.enablePaseoTools ?? true;
    const activeModels = hubHosts
      .map((h) =>
        deriveHostViewModel({
          host: h,
          observation: obsCache[h.serverId],
          live: undefined,
          inspectState: undefined,
          policy,
          hubProfilesCount,
          expectedMcpEnabled,
          fleetTargetRevision: fleetTargetRev,
          fleetTargetObservedAt: fleetTargetAt,
          pendingOverrides: undefined,
        }),
      )
      .filter((m) => !m.excluded);

    const total = activeModels.length;
    const online = activeModels.filter((m) => m.online).length;
    const connecting = activeModels.filter((m) => m.host.status === "connecting").length;
    const autoAligning = activeModels.filter((m) => Boolean(m.host.autoAligning)).length;
    const offline = activeModels.filter(
      (m) => !m.online && m.host.status !== "connecting" && m.host.status !== "error",
    ).length;
    const attention = activeModels.filter((m) => m.needsAttention).length;
    const pausedBehind = activeModels.filter((m) => m.isPausedBehind && !m.needsAttention).length;
    const unconfirmedOnline = activeModels.filter((m) => m.isUnconfirmed).length;

    if (!isRepositoryConfigured(policy.repository)) {
      suffix = t("surface.sidebarUnconfigured");
    } else if (!hubDirectory.supported && total === 0) {
      suffix = hubUnsupported
        ? t("surface.sidebarLocalPreview")
        : last
          ? t("surface.sidebarPendingConnect")
          : t("surface.sidebarConnecting");
    } else if (total === 0) {
      suffix = t("surface.sidebarNoDevices");
    } else if (!last && !activeModels.some((m) => Boolean(m.r))) {
      suffix = t("surface.sidebarChecking");
    } else if (attention > 0) {
      suffix = t("surface.sidebarAttention", { count: attention });
    } else if (autoAligning > 0) {
      suffix = t("surface.sidebarAutoSyncing");
    } else if (connecting > 0) {
      suffix = t("surface.sidebarConnectingCount", { count: connecting });
    } else if (online === 0) {
      suffix = t("surface.sidebarAllOffline", { total });
    } else if (unconfirmedOnline > 0) {
      suffix = t("surface.sidebarUnconfirmed", { count: unconfirmedOnline });
    } else if (pausedBehind > 0) {
      suffix = t("surface.sidebarPaused", { count: pausedBehind });
    } else if (offline > 0) {
      suffix = t("surface.sidebarPartialOnline", { online, total });
    } else {
      suffix = t("surface.sidebarAllSynced", { online, total });
    }
  }

  return (
    <SidebarRow
      icon="RefreshCw"
      label={t("surface.sidebarLabel", { status: suffix })}
      active={props.currentScreen?.screenId === "manager"}
      onPress={() => props.openScreen({ screenId: "manager" })}
    />
  );
}
