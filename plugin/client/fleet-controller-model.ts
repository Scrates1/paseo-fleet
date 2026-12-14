import type { Dispatch, SetStateAction, RefObject } from "react";
import type { Rpc } from "../shared/remote-ops.ts";
import type { ObservationRecord } from "../shared/contracts.ts";
import type { UseFleetControllerOptions } from "./use-fleet-controller.ts";
import type {
  HubHost,
  HubDirectoryState,
  HubSourceInfo,
  HostNote,
  InspectState,
  LiveHostInspection,
} from "./fleet-model.ts";
import {
  readHostInspection,
  buildHubHosts,
  compareIsoTime,
  mergeObservationRecord,
} from "./fleet-model.ts";
import {
  publishHubDirectoryUpdate,
  publishObservationUpdate,
  resolveObserverRpcIdentity,
  publishObservationSnapshot,
  publishSharedInspection,
} from "./observer-state.ts";
import { localizeServerMessage, type TranslateFn } from "./i18n-resources.ts";
import { caughtMessage } from "./kit-error.ts";
import { hubHostsListRpc, hubInspectRpc, observationListRpc } from "../shared/contracts.ts";

type Setter<T> = Dispatch<SetStateAction<T>>;

export function computeHubSourceSignature(hubSource: HubSourceInfo | null | undefined): string {
  if (!hubSource) return "";
  const rev = hubSource.sourceRevision ?? "";
  const profileIds = Array.isArray(hubSource.profiles)
    ? hubSource.profiles.map((p) => String(p?.id ?? "")).join(",")
    : "";
  const locale = hubSource.extends?.locale ?? hubSource.upstream?.locale ?? "";
  return `${hubSource.repository}|${hubSource.branch}|${rev}|${profileIds}|${locale}`;
}

export function observationSyncFingerprint(row: ObservationRecord | undefined): string {
  return `${row?.sourceRevision ?? ""}|${row?.lastSyncAt ?? ""}|${row?.installedDigest ?? ""}`;
}

interface ReadContext {
  activeRpcRef: RefObject<Rpc>;
  rpc: Rpc;
  tr: () => TranslateFn;
  optionsRef: RefObject<Pick<UseFleetControllerOptions, "toast">>;
  hubHostsRef: RefObject<HubHost[]>;
  hubDirectoryRef: RefObject<HubDirectoryState>;
  busyTokensRef: RefObject<Record<string, number>>;
  inspectSeq: Record<string, number>;
  lastRevSeen: Record<string, string | null>;
  setHubDirectory: Setter<HubDirectoryState>;
  setCache: Setter<Record<string, ObservationRecord>>;
  setInspection: Setter<Record<string, LiveHostInspection>>;
  setInspectStatus: Setter<Record<string, InspectState>>;
  setHubLoadError: Setter<string | null>;
  setHubLoaded: Setter<boolean>;
  setObsSettledState: Setter<boolean>;
  clearHostNote: (serverId: string) => void;
  clearStaleNoteIfNewer: (serverId: string, timestamp?: string | null) => void;
}

export async function readDirectory(
  ctx: ReadContext,
  refreshSnapshot = false,
): Promise<HubDirectoryState | null> {
  const callRpc = ctx.rpc;
  const reqRpcId = resolveObserverRpcIdentity(callRpc);
  try {
    const res = await callRpc(hubHostsListRpc, { refreshSnapshot });
    if (resolveObserverRpcIdentity(ctx.activeRpcRef.current) !== reqRpcId) return null;
    if (res && typeof res === "object" && typeof res.supported === "boolean") {
      const next: HubDirectoryState = {
        supported: res.supported,
        self: res.self ?? null,
        hosts: Array.isArray(res.hosts) ? res.hosts : [],
        hubSource: res.hubSource ?? null,
      };
      ctx.hubDirectoryRef.current = next;
      ctx.setHubDirectory(next);
      ctx.setHubLoadError(null);
      ctx.setHubLoaded(true);
      publishHubDirectoryUpdate(next);
      if (!next.supported) {
        ctx.setCache({});
        ctx.setInspection({});
        ctx.setInspectStatus({});
        ctx.setObsSettledState(true);
      }
      return next;
    }
  } catch (err) {
    if (resolveObserverRpcIdentity(ctx.activeRpcRef.current) !== reqRpcId) return null;
    ctx.setHubLoadError(
      localizeServerMessage(caughtMessage(err), "errors.fleet.hubConnectFailed", ctx.tr()).slice(
        0,
        140,
      ),
    );
  }
  if (resolveObserverRpcIdentity(ctx.activeRpcRef.current) === reqRpcId) {
    ctx.setHubLoaded(true);
  }
  return null;
}

export async function readObservations(ctx: ReadContext, silent = true) {
  const changedRevisions: string[] = [];
  const callRpc = ctx.rpc;
  const reqRpcId = resolveObserverRpcIdentity(callRpc);
  try {
    const rows: ObservationRecord[] = await callRpc(observationListRpc, {});
    if (resolveObserverRpcIdentity(ctx.activeRpcRef.current) !== reqRpcId) return changedRevisions;
    if (!Array.isArray(rows)) return changedRevisions;
    publishObservationSnapshot(rows);
    const serverIds = new Set<string>();
    for (const row of rows) {
      if (!row?.serverId) continue;
      serverIds.add(row.serverId);
      const hasPrev = Object.prototype.hasOwnProperty.call(ctx.lastRevSeen, row.serverId);
      const prevKey = ctx.lastRevSeen[row.serverId];
      const nextKey = observationSyncFingerprint(row);
      if (hasPrev && nextKey !== "||" && prevKey !== nextKey) {
        changedRevisions.push(row.serverId);
      }
      ctx.lastRevSeen[row.serverId] = nextKey;
      ctx.clearStaleNoteIfNewer(row.serverId, row.lastSyncAt ?? row.lastObservedAt);
    }
    ctx.setCache((old) => {
      const next: Record<string, ObservationRecord> = {};
      for (const [id, existing] of Object.entries(old)) {
        if (serverIds.has(id) || ctx.busyTokensRef.current[id]) {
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
    if (!silent && resolveObserverRpcIdentity(ctx.activeRpcRef.current) === reqRpcId) {
      ctx.optionsRef.current.toast.error(ctx.tr()("errors.fleet.loadObservationsFailed"));
    }
  } finally {
    if (resolveObserverRpcIdentity(ctx.activeRpcRef.current) === reqRpcId) {
      ctx.setObsSettledState(true);
    }
  }
  return changedRevisions;
}

export async function readInspection(
  ctx: ReadContext,
  serverId: string,
  label: string,
  silent = false,
) {
  const hostInfo = ctx.hubHostsRef.current.find((x) => x.serverId === serverId);
  if (hostInfo && !hostInfo.hasRealServerId) return null;
  if (silent && (ctx.busyTokensRef.current[serverId] || hostInfo?.autoAligning)) return null;
  const seq = (ctx.inspectSeq[serverId] = (ctx.inspectSeq[serverId] ?? 0) + 1);
  const callRpc = ctx.rpc;
  const reqRpcId = resolveObserverRpcIdentity(callRpc);
  const startedAt = new Date().toISOString();
  ctx.setInspectStatus((old) => ({ ...old, [serverId]: { state: "loading" } }));
  try {
    const raw = await callRpc(hubInspectRpc, { targetServerId: serverId, label });
    if (
      ctx.inspectSeq[serverId] !== seq ||
      resolveObserverRpcIdentity(ctx.activeRpcRef.current) !== reqRpcId
    ) {
      return null;
    }
    const enriched = readHostInspection(raw, startedAt);
    ctx.setInspection((old) => ({ ...old, [serverId]: enriched }));
    ctx.setInspectStatus((old) => ({ ...old, [serverId]: { state: "ready" } }));
    publishSharedInspection(
      serverId,
      enriched,
      ctx.hubDirectoryRef.current.hubSource?.sourceRevision ?? null,
    );
    if (!silent) ctx.clearHostNote(serverId);
    const observation = raw?.observation;
    if (observation) {
      if (
        !observation.lastSyncAt ||
        compareIsoTime(enriched.inspectedAt, observation.lastSyncAt) >= 0
      ) {
        ctx.lastRevSeen[serverId] = observationSyncFingerprint(observation);
      }
      ctx.setCache((old) => ({
        ...old,
        [serverId]: mergeObservationRecord(old[serverId], observation),
      }));
      publishObservationUpdate(observation);
    }
    return enriched;
  } catch (e) {
    if (
      ctx.inspectSeq[serverId] === seq &&
      resolveObserverRpcIdentity(ctx.activeRpcRef.current) === reqRpcId
    ) {
      const translate = ctx.tr();
      const errMsg = localizeServerMessage(
        caughtMessage(e),
        "errors.fleet.readConfigFailed",
        translate,
      ).slice(0, 140);
      ctx.setInspectStatus((old) => ({ ...old, [serverId]: { state: "error", error: errMsg } }));
      if (!silent) {
        ctx.optionsRef.current.toast.error(translate("errors.fleet.inspectFailed", { label }));
      }
    }
    return null;
  }
}

interface RefreshContext {
  tr: () => TranslateFn;
  optionsRef: RefObject<Pick<UseFleetControllerOptions, "toast">>;
  hubHostsRef: RefObject<HubHost[]>;
  busyTokensRef: RefObject<Record<string, number>>;
  batchBusyRef: RefObject<boolean>;
  publishInFlightRef: RefObject<boolean>;
  pollInFlightRef: RefObject<boolean>;
  refreshingRef: RefObject<boolean>;
  setRefreshing: Setter<boolean>;
  setLastHostNote: Setter<Record<string, HostNote>>;
  inspectHostRef: RefObject<
    (serverId: string, label: string, silent?: boolean) => Promise<LiveHostInspection | null>
  >;
  refreshHubDirectory: (refreshSnapshot?: boolean) => Promise<HubDirectoryState | null>;
  refreshObservations: (silent?: boolean) => Promise<string[]>;
}

export async function refreshFleet(ctx: RefreshContext, refreshKitFn: () => Promise<unknown>) {
  if (
    ctx.refreshingRef.current ||
    ctx.batchBusyRef.current ||
    ctx.publishInFlightRef.current ||
    Object.keys(ctx.busyTokensRef.current).length > 0
  ) {
    return;
  }
  ctx.refreshingRef.current = true;
  ctx.setRefreshing(true);
  ctx.setLastHostNote({});
  try {
    const translate = ctx.tr();
    // P1-3: Refresh kit first to warm the server snapshot cache once, then reuse it for hubHostsListRpc.
    const kitResult = await refreshKitFn();
    const latestDir = await ctx.refreshHubDirectory(!kitResult);
    await ctx.refreshObservations(true);
    const targets = latestDir?.supported
      ? latestDir.hosts
          .filter((h) => h.status === "online" && h.serverId)
          .map((h) => ({ serverId: h.serverId!, label: h.label || h.serverId! }))
      : [];
    let cursor = 0;
    const workers = Array.from({ length: Math.min(4, targets.length) }, async () => {
      while (cursor < targets.length) {
        const next = targets[cursor++];
        await ctx.inspectHostRef.current(next.serverId, next.label, true);
      }
    });
    await Promise.allSettled(workers);
    if (latestDir?.hubSource?.error) {
      ctx.optionsRef.current.toast.error(
        translate("errors.fleet.readRepoFailed", {
          reason: localizeServerMessage(
            latestDir.hubSource.error,
            "errors.fleet.gitFetchFailed",
            translate,
          ),
        }),
      );
    } else {
      ctx.optionsRef.current.toast.show(translate("devices.refreshedAllToast"));
    }
  } finally {
    ctx.refreshingRef.current = false;
    ctx.setRefreshing(false);
  }
}

export async function pollFleet(ctx: RefreshContext, isCancelled: () => boolean) {
  if (ctx.pollInFlightRef.current) return;
  ctx.pollInFlightRef.current = true;
  try {
    const latestDir = await ctx.refreshHubDirectory(false);
    if (isCancelled()) return;
    const changedIds = await ctx.refreshObservations(true);
    if (isCancelled() || changedIds.length === 0) return;
    const latestHosts = latestDir ? buildHubHosts(latestDir) : ctx.hubHostsRef.current;
    for (const id of changedIds) {
      if (isCancelled()) break;
      const target = latestHosts.find(
        (x) => x.serverId === id && x.status === "online" && x.hasRealServerId && !x.autoAligning,
      );
      if (target) {
        await ctx.inspectHostRef.current(target.serverId, target.label, true);
      }
    }
  } finally {
    ctx.pollInFlightRef.current = false;
  }
}
