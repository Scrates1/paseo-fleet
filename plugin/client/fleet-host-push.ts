import type { Dispatch, SetStateAction, RefObject } from "react";
import type { Rpc } from "../shared/remote-ops.ts";
import type { ObservationRecord } from "../shared/contracts.ts";
import type { UseFleetControllerOptions } from "./use-fleet-controller.ts";
import type {
  HubHost,
  HostViewModel,
  HubDirectoryState,
  HostBusyState,
  HostNote,
  InspectState,
  LiveHostInspection,
  BatchOutcome,
  AnchorPromptState,
} from "./fleet-model.ts";
import {
  readHostInspection,
  mergeObservationRecord,
  translateBlockers,
  describeOperation,
} from "./fleet-model.ts";
import {
  publishHubDirectoryUpdate,
  publishObservationUpdate,
  resolveObserverRpcIdentity,
  publishSharedInspection,
} from "./observer-state.ts";
import { localizeServerMessage, type TranslateFn } from "./i18n-resources.ts";
import { caughtMessage } from "./kit-error.ts";
import { hubPushRpc } from "../shared/contracts.ts";
import { HOST_PUSH_CONCURRENCY, type HostPushResult } from "./kit-publish-runner.ts";
import type { KitProfileOverride } from "../shared/kit-profile.ts";

import { clientInstanceId } from "./sidebar-observer.tsx";
import { observationSyncFingerprint } from "./fleet-controller-model.ts";

type Setter<T> = Dispatch<SetStateAction<T>>;

interface FleetRuntimeAux {
  inFlightPushes: Record<string, Promise<HostPushResult> | undefined>;
  canShowInteractiveAnchor: ((serverId: string) => boolean) | null;
}

const FLEET_RUNTIME_AUX = new WeakMap<object, FleetRuntimeAux>();

export function getFleetAux(key: object): FleetRuntimeAux {
  let aux = FLEET_RUNTIME_AUX.get(key);
  if (!aux) {
    aux = { inFlightPushes: {}, canShowInteractiveAnchor: null };
    FLEET_RUNTIME_AUX.set(key, aux);
  }
  return aux;
}

type OverridePatch = Record<string, KitProfileOverride | null>;
type PushArguments = [
  serverId: string,
  allowHomeAnchor?: boolean,
  quietToast?: boolean,
  forceRefreshSnapshot?: boolean,
  overridePatch?: OverridePatch,
  includeStagedOverrides?: boolean,
  waitIfPushing?: boolean,
];

interface PushRequest {
  serverId: string;
  allowHomeAnchor: boolean;
  quietToast: boolean;
  forceRefreshSnapshot: boolean;
  overridePatch?: OverridePatch;
  includeStagedOverrides: boolean;
  waitIfPushing: boolean;
}

interface StartedPush extends PushRequest {
  hostLabel: string;
  translate: TranslateFn;
}
interface PushContext {
  activeRpcRef: RefObject<Rpc>;
  tr: () => TranslateFn;
  optionsRef: RefObject<Pick<UseFleetControllerOptions, "toast">>;
  hubHostsRef: RefObject<HubHost[]>;
  hubDirectoryRef: RefObject<HubDirectoryState>;
  busyTokensRef: RefObject<Record<string, number>>;
  batchBusyRef: RefObject<boolean>;
  inspectSeq: Record<string, number>;
  lastRevSeen: Record<string, string | null>;
  setHubDirectory: Setter<HubDirectoryState>;
  setCache: Setter<Record<string, ObservationRecord>>;
  setInspection: Setter<Record<string, LiveHostInspection>>;
  setInspectStatus: Setter<Record<string, InspectState>>;
  setLastHostNote: Setter<Record<string, HostNote>>;
  setAnchorPrompt: Setter<AnchorPromptState | null>;
  clearHostNote: (serverId: string) => void;
  acquireHostBusy: (serverId: string, state: HostBusyState) => number | null;
  releaseHostBusy: (serverId: string, token: number) => void;
  confirmedAnchorsRef: RefObject<Record<string, boolean>>;
  updateConfirmedAnchors: Setter<Record<string, boolean>>;
  overridesRef: RefObject<Record<string, OverridePatch>>;
  updateOverrides: Setter<Record<string, OverridePatch>>;
  inspectSingleHost: (
    serverId: string,
    label: string,
    silent?: boolean,
  ) => Promise<LiveHostInspection | null>;
}

function reportPush(
  ctx: PushContext,
  request: StartedPush,
  result: ObservationRecord,
): HostPushResult {
  const { serverId, hostLabel, quietToast, translate } = request;
  const nowIso = new Date().toISOString();
  if (result.status === "blocked") {
    const msg = translate("errors.fleet.needsAttentionPrefix", {
      detail:
        translateBlockers(result.blockers, translate) ??
        translate("errors.fleet.openDetailFallback"),
    });
    ctx.setLastHostNote((old) => ({ ...old, [serverId]: { ok: false, text: msg, at: nowIso } }));
    if (!quietToast) ctx.optionsRef.current.toast.error(`${hostLabel} ${msg}`);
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
    ctx.setLastHostNote((old) => ({ ...old, [serverId]: { ok: false, text: msg, at: nowIso } }));
    if (!quietToast) ctx.optionsRef.current.toast.error(`${hostLabel} ${msg}`);
    return { ok: false, message: msg };
  }

  const noteText =
    result.status === "applied"
      ? translate("errors.fleet.syncedLatestNote")
      : translate("errors.fleet.alreadyLatestNote");
  ctx.setLastHostNote((old) => ({ ...old, [serverId]: { ok: true, text: noteText, at: nowIso } }));
  if (!quietToast) {
    ctx.optionsRef.current.toast.show(
      translate("errors.fleet.hostMessage", { label: hostLabel, message: noteText }),
    );
  }
  return { ok: true, message: noteText };
}

function reportPushError(ctx: PushContext, request: StartedPush, e: unknown): HostPushResult {
  const { serverId, hostLabel, quietToast, translate, overridePatch, forceRefreshSnapshot } =
    request;
  const aux = getFleetAux(ctx.busyTokensRef);
  const msg = String(caughtMessage(e) ?? e);
  const nowIso = new Date().toISOString();
  const hostWasRemoved =
    ctx.hubHostsRef.current.length > 0 &&
    !ctx.hubHostsRef.current.some((h) => h.serverId === serverId);
  if (hostWasRemoved) {
    return { ok: false, message: msg };
  }
  if (/ANCHOR_CONFIRMATION_REQUIRED/.test(msg)) {
    const canShowModal =
      !quietToast &&
      !ctx.batchBusyRef.current &&
      (aux.canShowInteractiveAnchor ? aux.canShowInteractiveAnchor(serverId) : true);
    if (canShowModal) {
      ctx.setAnchorPrompt({
        serverId,
        hostLabel,
        overridePatch,
        forceRefreshSnapshot,
      });
    }
    const anchorMsg = canShowModal
      ? translate("errors.fleet.anchorNeededWait")
      : translate("errors.fleet.anchorNeededBatch");
    ctx.setLastHostNote((old) => ({
      ...old,
      [serverId]: { ok: false, text: anchorMsg, at: nowIso },
    }));
    if (!quietToast && !ctx.batchBusyRef.current && !canShowModal) {
      ctx.optionsRef.current.toast.error(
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
  ctx.setLastHostNote((old) => ({
    ...old,
    [serverId]: { ok: false, text: friendly, at: nowIso },
  }));
  if (!quietToast) {
    ctx.optionsRef.current.toast.error(
      translate("errors.fleet.hostMessage", { label: hostLabel, message: friendly }),
    );
  }
  return { ok: false, message: friendly };
}

function clearSentOverrides(
  ctx: PushContext,
  serverId: string,
  sentStagedOverrides: OverridePatch,
) {
  ctx.updateOverrides((old) => {
    const curHost = old[serverId];
    if (!curHost) return old;
    const nextHost = { ...curHost };
    let changed = false;
    for (const [roleId, sentVal] of Object.entries(sentStagedOverrides)) {
      if (roleId in nextHost && JSON.stringify(nextHost[roleId]) === JSON.stringify(sentVal)) {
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

async function executePush(ctx: PushContext, request: StartedPush): Promise<HostPushResult> {
  const {
    serverId,
    hostLabel,
    allowHomeAnchor,
    overridePatch,
    forceRefreshSnapshot,
    includeStagedOverrides,
  } = request;
  const currentRpc = ctx.activeRpcRef.current;
  const reqRpcId = resolveObserverRpcIdentity(currentRpc);
  const useAnchor = allowHomeAnchor || Boolean(ctx.confirmedAnchorsRef.current[serverId]);
  if (allowHomeAnchor && !ctx.confirmedAnchorsRef.current[serverId]) {
    ctx.updateConfirmedAnchors((old) => (old[serverId] ? old : { ...old, [serverId]: true }));
  }
  const sentStagedOverrides = includeStagedOverrides
    ? { ...(ctx.overridesRef.current[serverId] ?? {}) }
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
  if (resolveObserverRpcIdentity(ctx.activeRpcRef.current) !== reqRpcId) {
    return { ok: false, message: "" };
  }
  const hostWasRemoved =
    ctx.hubHostsRef.current.length > 0 &&
    !ctx.hubHostsRef.current.some((h) => h.serverId === serverId);
  const result = pushed?.observation ?? pushed;

  if (pushed?.hubSource) {
    ctx.setHubDirectory((prev) => {
      const updatedDir: HubDirectoryState = {
        ...prev,
        hubSource: pushed.hubSource,
      };
      ctx.hubDirectoryRef.current = updatedDir;
      if (updatedDir.supported) publishHubDirectoryUpdate(updatedDir);
      return updatedDir;
    });
  }
  if (hostWasRemoved) {
    return { ok: true, message: "" };
  }

  const inspection =
    pushed?.inspection && readHostInspection(pushed.inspection, pushed.inspection.inspectedAt);
  if (inspection) {
    ctx.inspectSeq[serverId] = (ctx.inspectSeq[serverId] ?? 0) + 1;
    ctx.setInspection((old) => ({ ...old, [serverId]: inspection }));
    ctx.setInspectStatus((old) => ({ ...old, [serverId]: { state: "ready" } }));
    publishSharedInspection(
      serverId,
      inspection,
      pushed?.hubSource?.sourceRevision ??
        ctx.hubDirectoryRef.current.hubSource?.sourceRevision ??
        null,
    );
  }

  if (result) ctx.lastRevSeen[serverId] = observationSyncFingerprint(result);
  ctx.setCache((old) => ({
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
    clearSentOverrides(ctx, serverId, sentStagedOverrides);
  }
  if (!inspection) {
    await ctx.inspectSingleHost(serverId, hostLabel, true);
  }
  return reportPush(ctx, request, result);
}

async function startPush(ctx: PushContext, request: PushRequest): Promise<HostPushResult> {
  const { serverId, quietToast, waitIfPushing } = request;
  const aux = getFleetAux(ctx.busyTokensRef);
  let waitedRounds = 0;
  while (waitIfPushing && aux.inFlightPushes[serverId] && waitedRounds < 4) {
    waitedRounds += 1;
    // A failed earlier push must not prevent sending the newer snapshot.
    await Promise.allSettled([aux.inFlightPushes[serverId]]);
  }

  const translate = ctx.tr();
  const hostMeta = ctx.hubHostsRef.current.find((h) => h.serverId === serverId);
  if (hostMeta && !hostMeta.hasRealServerId) {
    const message = translate("errors.fleet.hostConnecting");
    if (!quietToast) ctx.optionsRef.current.toast.error(message);
    return { ok: false, message };
  }
  const token = ctx.acquireHostBusy(serverId, {
    operation: "hub_push",
    label: describeOperation("hub_push", translate),
  });
  if (token === null) {
    const message = translate("errors.fleet.hostBusy");
    if (!quietToast) ctx.optionsRef.current.toast.error(message);
    return { ok: false, message };
  }
  const hostLabel = hostMeta?.label ?? serverId;
  ctx.inspectSeq[serverId] = (ctx.inspectSeq[serverId] ?? 0) + 1;
  ctx.clearHostNote(serverId);
  const started = { ...request, hostLabel, translate };
  const runPromise = executePush(ctx, started)
    .catch((error: unknown) => reportPushError(ctx, started, error))
    .finally(() => {
      if (aux.inFlightPushes[serverId] === runPromise) delete aux.inFlightPushes[serverId];
      ctx.releaseHostBusy(serverId, token);
    });
  aux.inFlightPushes[serverId] = runPromise;
  return runPromise;
}

export function makeHostPush(ctx: PushContext) {
  return (
    ...[
      serverId,
      allowHomeAnchor = false,
      quietToast = false,
      forceRefreshSnapshot = true,
      overridePatch,
      includeStagedOverrides = true,
      waitIfPushing = false,
    ]: PushArguments
  ) =>
    startPush(ctx, {
      serverId,
      allowHomeAnchor,
      quietToast,
      forceRefreshSnapshot,
      overridePatch,
      includeStagedOverrides,
      waitIfPushing,
    });
}

interface BatchContext {
  tr: () => TranslateFn;
  optionsRef: RefObject<Pick<UseFleetControllerOptions, "toast">>;
  busyTokensRef: RefObject<Record<string, number>>;
  batchBusyRef: RefObject<boolean>;
  publishInFlightRef: RefObject<boolean>;
  setBatchProgress: Setter<string | null>;
  setBatchBusy: Setter<boolean>;
  setBatchOutcome: Setter<BatchOutcome | null>;
  refreshHubDirectory: (refreshSnapshot?: boolean) => Promise<HubDirectoryState | null>;
  pushHostDetailed: (...args: PushArguments) => Promise<HostPushResult>;
}

export async function batchPush(
  ctx: BatchContext,
  syncableTargets: readonly HostViewModel[],
  targetIds?: string[],
) {
  if (
    ctx.batchBusyRef.current ||
    ctx.publishInFlightRef.current ||
    Object.keys(ctx.busyTokensRef.current).length > 0
  ) {
    return;
  }
  const list = targetIds
    ? syncableTargets.filter((m) => targetIds.includes(m.host.serverId))
    : [...syncableTargets];
  if (list.length === 0) return;
  ctx.batchBusyRef.current = true;
  ctx.setBatchBusy(true);
  const failedServerIds: string[] = [];
  const anchorNeededServerIds: string[] = [];
  let succeeded = 0;
  try {
    const translate = ctx.tr();
    // Warm server snapshot cache once before fanning out bounded-parallel E2EE pushes.
    const warmedDir = list.length > 1 ? await ctx.refreshHubDirectory(true) : null;
    const snapshotWarmed = Boolean(warmedDir?.supported && !warmedDir.hubSource?.error);
    const outcomes = new Array<HostPushResult>(list.length);
    let cursor = 0;
    let completed = 0;
    const workerCount = Math.max(1, Math.min(HOST_PUSH_CONCURRENCY, list.length));
    const workers = Array.from({ length: workerCount }, async () => {
      while (cursor < list.length) {
        const idx = cursor++;
        const item = list[idx];
        ctx.setBatchProgress(
          translate("devices.batchProgress", {
            current: Math.min(completed + 1, list.length),
            total: list.length,
            label: item.host.label,
          }),
        );
        outcomes[idx] = await ctx.pushHostDetailed(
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
    ctx.setBatchOutcome({
      finishedAt: new Date().toISOString(),
      total: list.length,
      succeeded,
      failedServerIds,
      ...(anchorNeededServerIds.length > 0 ? { anchorNeededServerIds } : {}),
    });
    if (failedServerIds.length === 0) {
      ctx.optionsRef.current.toast.show(
        translate("devices.batchAllSucceeded", { count: succeeded }),
      );
    } else {
      ctx.optionsRef.current.toast.error(
        translate("devices.batchPartialFailed", {
          succeeded,
          failed: failedServerIds.length,
        }),
      );
    }
  } finally {
    ctx.setBatchProgress(null);
    ctx.batchBusyRef.current = false;
    ctx.setBatchBusy(false);
  }
}
