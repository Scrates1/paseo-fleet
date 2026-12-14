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
  mergeInspectionPreservingCatalog,
  buildHubHosts,
  compareIsoTime,
  mergeObservationRecord,
} from "./fleet-model.ts";
import {
  getSharedPolicy,
  publishHubDirectoryUpdate,
  publishObservationUpdate,
  resolveObserverRpcIdentity,
  publishObservationSnapshot,
  publishSharedInspection,
} from "./observer-state.ts";
import { localizeServerMessage, type TranslateFn } from "./i18n-resources.ts";
import { caughtMessage } from "./kit-error.ts";
import { hubHostsAddRpc, hubHostsListRpc, hubInspectRpc, observationListRpc } from "../shared/contracts.ts";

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
  aux: {
    latestInspections: Record<string, LiveHostInspection | undefined>;
    inFlightModelRefreshes: Record<string, number>;
  };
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
        ctx.aux.latestInspections = {};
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
  // A passive read must not invalidate the sequence of a pending model refresh.
  if (silent && (ctx.aux.inFlightModelRefreshes[serverId] ?? 0) > 0) return null;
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
    storeInspection(
      ctx,
      serverId,
      enriched,
      ctx.hubDirectoryRef.current.hubSource?.sourceRevision ?? null,
    );
    ctx.setInspectStatus((old) => ({ ...old, [serverId]: { state: "ready" } }));
    if (!silent) ctx.clearHostNote(serverId);
    if (raw?.observation) recordInspectionObservation(ctx, serverId, enriched, raw.observation);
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
    await runHostWorkers(targets, (host) =>
      ctx.inspectHostRef.current(host.serverId, host.label, true),
    );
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

async function runHostWorkers<T>(targets: readonly T[], visit: (target: T) => Promise<unknown>) {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(4, targets.length) }, async () => {
    while (cursor < targets.length) await visit(targets[cursor++]);
  });
  await Promise.allSettled(workers);
}

export function inspectAllOnlineHosts(hosts: HubHost[], inspectHostRef: RefreshContext["inspectHostRef"]) {
  const targets = hosts.filter((h) => h.status === "online" && h.hasRealServerId && !h.autoAligning);
  return runHostWorkers(targets, (host) => inspectHostRef.current(host.serverId, host.label, true));
}

interface AddHostContext extends Pick<ReadContext, "tr" | "rpc" | "optionsRef"> {
  addHostConnection: string;
  addHostLabel: string;
  setAddHostError: Setter<string | null>;
  setAddHostSaving: Setter<boolean>;
  closeAddHostModal: () => void;
  refreshHubDirectory: RefreshContext["refreshHubDirectory"];
  refreshObservations: RefreshContext["refreshObservations"];
}

export async function submitAddHostOp(ctx: AddHostContext, hubAutoPush: boolean) {
  const {
    tr, rpc, optionsRef, addHostConnection, addHostLabel, setAddHostError, setAddHostSaving,
    closeAddHostModal, refreshHubDirectory, refreshObservations,
  } = ctx;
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

export interface ModelRefreshSummary {
  providerId: string;
  total: number;
  refreshed: number;
  snapshotOnly: number;
  timedOut: number;
  failed: number;
  offlineCount: number;
}

type ModelRefreshContext = Pick<ReadContext,
  "aux" | "activeRpcRef" | "rpc" | "hubHostsRef" | "hubDirectoryRef" | "inspectSeq" |
  "lastRevSeen" | "setCache" | "setInspection" | "setInspectStatus"
>;

function recordInspectionObservation(
  ctx: Pick<ReadContext, "lastRevSeen" | "setCache">,
  serverId: string,
  live: LiveHostInspection,
  observation: ObservationRecord,
) {
  if (!observation.lastSyncAt || compareIsoTime(live.inspectedAt, observation.lastSyncAt) >= 0) {
    ctx.lastRevSeen[serverId] = observationSyncFingerprint(observation);
  }
  ctx.setCache((old) => ({
    ...old,
    [serverId]: mergeObservationRecord(old[serverId], observation),
  }));
  publishObservationUpdate(observation);
}

export function catalogExcludedServerIds(policy: UseFleetControllerOptions["policy"]) {
  return policy.status === "ready" ? policy.values.excludedServerIds : getSharedPolicy()?.excludedServerIds;
}

function catalogTargets(hosts: HubHost[], excludedServerIds?: readonly string[]) {
  const excluded = new Set(excludedServerIds);
  const online: HubHost[] = [];
  let offlineCount = 0;
  for (const host of hosts) {
    if (excluded.has(host.serverId)) continue;
    if (host.hasRealServerId && host.status === "online") online.push(host);
    else offlineCount++;
  }
  return { online, offlineCount };
}

export function computeEligibleCatalogServerIds(
  directory: HubDirectoryState,
  excludedServerIds?: readonly string[],
): ReadonlySet<string> | undefined {
  if (!directory.hosts.length) return undefined;
  const { online } = catalogTargets(buildHubHosts(directory), excludedServerIds);
  return new Set(online.map((host) => host.serverId));
}

function emptySummary(providerId: string): ModelRefreshSummary {
  return { providerId, total: 0, refreshed: 0, snapshotOnly: 0, timedOut: 0, failed: 0, offlineCount: 0 };
}

function hostPresent(ctx: ModelRefreshContext, serverId: string): boolean {
  const dir = ctx.hubDirectoryRef.current;
  return dir.supported && dir.hosts.some((host) => host.serverId === serverId) &&
    ctx.hubHostsRef.current.some((host) => host.serverId === serverId && host.hasRealServerId);
}

function newerInspection(existing: LiveHostInspection | undefined, next: LiveHostInspection) {
  return existing && Date.parse(existing.inspectedAt) > Date.parse(next.inspectedAt);
}

function storeInspection(
  ctx: Pick<ReadContext, "aux" | "setInspection">,
  serverId: string,
  next: LiveHostInspection,
  revision: string | null,
) {
  if (newerInspection(ctx.aux.latestInspections[serverId], next)) return;
  ctx.aux.latestInspections[serverId] = next;
  ctx.setInspection((old) =>
    newerInspection(old[serverId], next) ? old : { ...old, [serverId]: next },
  );
  publishSharedInspection(serverId, next, revision);
}

export async function refreshHostModelsOp(
  ctx: ModelRefreshContext,
  serverId: string,
  providerId: string,
  label?: string,
): Promise<ModelRefreshSummary> {
  const pid = providerId.trim();
  const summary = emptySummary(pid);
  if (!pid) return summary;
  summary.total = 1;
  const failed = { ...summary, failed: 1 };
  const reqRpcId = resolveObserverRpcIdentity(ctx.rpc);
  if (resolveObserverRpcIdentity(ctx.activeRpcRef.current) !== reqRpcId || !hostPresent(ctx, serverId)) {
    return failed;
  }
  const revision = ctx.hubDirectoryRef.current.hubSource?.sourceRevision ?? null;
  const seq = (ctx.inspectSeq[serverId] = (ctx.inspectSeq[serverId] ?? 0) + 1);
  const isCurrent = () =>
    ctx.inspectSeq[serverId] === seq &&
    resolveObserverRpcIdentity(ctx.activeRpcRef.current) === reqRpcId &&
    (ctx.hubDirectoryRef.current.hubSource?.sourceRevision ?? null) === revision &&
    hostPresent(ctx, serverId);
  const startedAt = new Date().toISOString();
  const inFlight = ctx.aux.inFlightModelRefreshes;
  inFlight[serverId] = (inFlight[serverId] ?? 0) + 1;
  try {
    const raw = await ctx.rpc(hubInspectRpc, {
      targetServerId: serverId,
      ...(label ? { label } : {}),
      refreshProviders: [pid],
    });
    if (!isCurrent()) return failed;
    const prev = ctx.aux.latestInspections[serverId];
    const merged = mergeInspectionPreservingCatalog(prev, readHostInspection(raw, startedAt), [pid]);
    storeInspection(ctx, serverId, merged, revision);
    ctx.setInspectStatus((old) => ({ ...old, [serverId]: { state: "ready" } }));
    if (merged.refreshOutcome === "provider_error") return failed;
    if (merged.refreshOutcome === "timeout") return { ...summary, timedOut: 1 };
    if (raw.observation) recordInspectionObservation(ctx, serverId, merged, raw.observation);
    return merged.refreshOutcome === "refreshed"
      ? { ...summary, refreshed: 1 }
      : { ...summary, snapshotOnly: 1 };
  } catch {
    // A superseded normal inspection can no longer clear its loading indicator.
    if (isCurrent()) {
      ctx.setInspectStatus((old) => {
        if (old[serverId]?.state !== "loading") return old;
        const next = { ...old };
        delete next[serverId];
        return next;
      });
    }
    return failed;
  } finally {
    if (--inFlight[serverId] === 0) delete inFlight[serverId];
  }
}

export async function refreshFleetModelsOp(
  ctx: ModelRefreshContext & { optionsRef: RefObject<Pick<UseFleetControllerOptions, "policy">> },
  providerId: string,
): Promise<ModelRefreshSummary> {
  const summary = emptySummary(providerId.trim());
  if (!summary.providerId) return summary;
  const { policy } = ctx.optionsRef.current;
  const excluded = catalogExcludedServerIds(policy);
  const { online, offlineCount } = catalogTargets(ctx.hubHostsRef.current, excluded);
  summary.offlineCount = offlineCount;
  summary.total = online.length;
  await runHostWorkers(online, async ({ serverId, label }) => {
    const result = await refreshHostModelsOp(ctx, serverId, summary.providerId, label);
    summary.refreshed += result.refreshed;
    summary.snapshotOnly += result.snapshotOnly;
    summary.timedOut += result.timedOut;
    summary.failed += result.failed;
  });
  return summary;
}
