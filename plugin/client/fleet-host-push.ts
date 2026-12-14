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
import type { HubPushInput, HubPushOutput } from "../shared/contracts-push-shared.ts";
import { hubPushStartRpc, hubPushStatusRpc } from "../shared/contracts-push.ts";
import { HOST_PUSH_CONCURRENCY, type HostPushResult } from "./kit-publish-runner.ts";
import type { KitProfileOverride } from "../shared/kit-profile.ts";

import { clientInstanceId } from "./sidebar-observer.tsx";
import { observationSyncFingerprint } from "./fleet-controller-model.ts";

type Setter<T> = Dispatch<SetStateAction<T>>;

interface FleetRuntimeAux {
  latestInspections: Record<string, LiveHostInspection | undefined>;
  inFlightModelRefreshes: Record<string, number>;
  inFlightPushes: Record<string, Promise<HostPushResult> | undefined>;
  canShowInteractiveAnchor: ((serverId: string) => boolean) | null;
}

const FLEET_RUNTIME_AUX = new WeakMap<object, FleetRuntimeAux>();

export function getFleetAux(
  key: object,
  initialInspections: Record<string, LiveHostInspection> = {},
): FleetRuntimeAux {
  let aux = FLEET_RUNTIME_AUX.get(key);
  if (!aux) {
    aux = {
      latestInspections: { ...initialInspections },
      inFlightModelRefreshes: {},
      inFlightPushes: {},
      canShowInteractiveAnchor: null,
    };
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
  reqRpcId: unknown;
  wasInDirectory: boolean;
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
  pushDeadlineMs?: number;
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

function isHostRemovedFromDirectory(
  ctx: PushContext,
  serverId: string,
  wasInDirectory: boolean,
): boolean {
  return (
    (wasInDirectory || ctx.hubHostsRef.current.length > 0) &&
    !ctx.hubHostsRef.current.some((h) => h.serverId === serverId)
  );
}

function reportPushError(ctx: PushContext, request: StartedPush, e: unknown): HostPushResult {
  const {
    serverId,
    hostLabel,
    quietToast,
    translate,
    overridePatch,
    forceRefreshSnapshot,
    reqRpcId,
    wasInDirectory,
  } = request;
  if (resolveObserverRpcIdentity(ctx.activeRpcRef.current) !== reqRpcId) {
    return { ok: false, message: "" };
  }
  const aux = getFleetAux(ctx.busyTokensRef);
  const msg = String(caughtMessage(e) ?? e);
  const nowIso = new Date().toISOString();
  if (isHostRemovedFromDirectory(ctx, serverId, wasInDirectory)) {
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

const ASYNC_PUSH_STATUS_WAIT_MS = 6_000;
const ASYNC_PUSH_DEADLINE_MS = 240_000;
const ASYNC_PUSH_MAX_POLL_ERRORS = 6;
const UNSUPPORTED_PUSH_START_RE =
  /(?:does not contribute rpc|unknown (?:rpc )?method|rpc method .* not found|method not found|unregistered (?:rpc|method)|unsupported (?:(?:client )?rpc|method))/i;

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function raceWithDeadline<T>(promise: Promise<T>, remainingMs: number): Promise<T> {
  if (remainingMs <= 0) {
    return Promise.reject(Error("Remote push result timeout"));
  }
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Error("Remote push result timeout")), remainingMs);
    if (timer && typeof timer === "object" && "unref" in timer && typeof timer.unref === "function") {
      timer.unref();
    }
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  });
}

function isUnsupportedPushStartError(error: unknown): boolean {
  return UNSUPPORTED_PUSH_START_RE.test(String(caughtMessage(error) ?? error));
}

function extractPushStartJobId(raw: unknown): string | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = (raw as { jobId?: unknown }).jobId;
  if (typeof candidate !== "string") return null;
  const trimmed = candidate.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isMissingJobIdIssue(issue: unknown): boolean {
  if (!issue || typeof issue !== "object") return false;
  const item = issue as { code?: unknown; path?: unknown; message?: unknown };
  if (item.code !== "invalid_type" || !Array.isArray(item.path)) return false;
  if (item.path.length === 0) return true;
  if (item.path.length === 1 && item.path[0] === "jobId") {
    const msg = typeof item.message === "string" ? item.message : "";
    return /received\s+(?:undefined|null)\b/i.test(msg) || /\brequired\b/i.test(msg);
  }
  return false;
}

function isEmptyStartOutputValidationError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const errObj = error as { name?: unknown; issues?: unknown };
  if (Array.isArray(errObj.issues)) {
    return errObj.issues.some(isMissingJobIdIssue);
  }
  const msg = String(caughtMessage(error) ?? error);
  return (
    errObj.name === "ZodError" &&
    /expected object,\s*received\s+(?:undefined|null)|jobId.*received\s+(?:undefined|null)/i.test(msg)
  );
}

function isPushAborted(
  ctx: PushContext,
  serverId: string,
  reqRpcId: unknown,
  wasInDirectory: boolean,
): boolean {
  if (resolveObserverRpcIdentity(ctx.activeRpcRef.current) !== reqRpcId) {
    return true;
  }
  return isHostRemovedFromDirectory(ctx, serverId, wasInDirectory);
}

interface PollPushJobParams {
  serverId: string;
  jobId: string;
  idempotencyKey: string;
  reqRpcId: unknown;
  wasInDirectory: boolean;
  deadlineAt: number;
}

async function pollPushJobUntilSettled(
  ctx: PushContext,
  currentRpc: Rpc,
  params: PollPushJobParams,
): Promise<HubPushOutput | null> {
  const { serverId, jobId, idempotencyKey, reqRpcId, wasInDirectory, deadlineAt } = params;
  let consecutiveErrors = 0;

  while (Date.now() < deadlineAt) {
    if (isPushAborted(ctx, serverId, reqRpcId, wasInDirectory)) return null;
    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 0) break;
    const waitMs = Math.min(ASYNC_PUSH_STATUS_WAIT_MS, Math.max(0, remainingMs));
    let statusRaw: unknown;
    try {
      statusRaw = await raceWithDeadline(
        currentRpc(hubPushStatusRpc, {
          targetServerId: serverId,
          clientInstanceId,
          jobId,
          idempotencyKey,
          waitMs,
        }),
        remainingMs,
      );
    } catch (error) {
      if (isPushAborted(ctx, serverId, reqRpcId, wasInDirectory)) return null;
      if (Date.now() >= deadlineAt) throw Error("Remote push result timeout");
      consecutiveErrors += 1;
      if (consecutiveErrors >= ASYNC_PUSH_MAX_POLL_ERRORS) throw error;
      const backoffMs = Math.min(1_500, 150 * consecutiveErrors, Math.max(0, deadlineAt - Date.now()));
      if (backoffMs > 0) await sleepMs(backoffMs);
      continue;
    }
    if (isPushAborted(ctx, serverId, reqRpcId, wasInDirectory)) return null;
    if (Date.now() > deadlineAt) {
      throw Error("Remote push result timeout");
    }
    const parsed = hubPushStatusRpc.output.safeParse(statusRaw);
    if (!parsed.success) {
      consecutiveErrors += 1;
      if (consecutiveErrors >= ASYNC_PUSH_MAX_POLL_ERRORS) {
        throw Error("Invalid push job status response");
      }
      const backoffMs = Math.min(1_500, 150 * consecutiveErrors, Math.max(0, deadlineAt - Date.now()));
      if (backoffMs > 0) await sleepMs(backoffMs);
      continue;
    }
    consecutiveErrors = 0;
    const status = parsed.data;
    if (!status.found) {
      throw Error("Push job lost on hub server");
    }
    if (status.status === "succeeded") {
      if (!status.result) throw Error("Push job succeeded without result");
      return status.result;
    }
    if (status.status === "failed" || status.status === "cancelled") {
      throw Error(
        status.error || (status.status === "cancelled" ? "Push cancelled" : "Push failed"),
      );
    }
  }
  throw Error("Remote push result timeout");
}

async function runLegacyPushFallback(
  ctx: PushContext,
  currentRpc: Rpc,
  pushInput: HubPushInput,
  guard: { reqRpcId: unknown; wasInDirectory: boolean; deadlineAt: number },
): Promise<{ aborted: true } | { aborted: false; pushed: HubPushOutput }> {
  if (isPushAborted(ctx, pushInput.targetServerId, guard.reqRpcId, guard.wasInDirectory)) {
    return { aborted: true };
  }
  const remainingMs = guard.deadlineAt - Date.now();
  if (remainingMs <= 0) {
    throw Error("Remote push result timeout");
  }
  const legacyPushed = await raceWithDeadline(currentRpc(hubPushRpc, pushInput), remainingMs);
  return { aborted: false, pushed: legacyPushed };
}

async function invokeHubPush(
  ctx: PushContext,
  currentRpc: Rpc,
  pushInput: HubPushInput,
  guard: { reqRpcId: unknown; wasInDirectory: boolean },
): Promise<{ aborted: true } | { aborted: false; pushed: HubPushOutput }> {
  const deadlineAt = Date.now() + (ctx.pushDeadlineMs ?? ASYNC_PUSH_DEADLINE_MS);
  const fullGuard = { ...guard, deadlineAt };
  const idempotencyKey = `push_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  let startRaw: unknown;
  try {
    startRaw = await raceWithDeadline(
      currentRpc(hubPushStartRpc, {
        ...pushInput,
        idempotencyKey,
      }),
      Math.max(0, deadlineAt - Date.now()),
    );
  } catch (error) {
    if (isPushAborted(ctx, pushInput.targetServerId, guard.reqRpcId, guard.wasInDirectory)) {
      return { aborted: true };
    }
    if (isUnsupportedPushStartError(error) || isEmptyStartOutputValidationError(error)) {
      return runLegacyPushFallback(ctx, currentRpc, pushInput, fullGuard);
    }
    throw error;
  }
  if (isPushAborted(ctx, pushInput.targetServerId, guard.reqRpcId, guard.wasInDirectory)) {
    return { aborted: true };
  }
  const parsedStart = hubPushStartRpc.output.safeParse(startRaw);
  const jobId = parsedStart.success ? parsedStart.data.jobId : extractPushStartJobId(startRaw);
  if (!jobId) {
    return runLegacyPushFallback(ctx, currentRpc, pushInput, fullGuard);
  }
  const result = await pollPushJobUntilSettled(ctx, currentRpc, {
    serverId: pushInput.targetServerId,
    jobId,
    idempotencyKey,
    reqRpcId: guard.reqRpcId,
    wasInDirectory: guard.wasInDirectory,
    deadlineAt,
  });
  if (!result) return { aborted: true };
  return { aborted: false, pushed: result };
}

async function executePush(ctx: PushContext, request: StartedPush): Promise<HostPushResult> {
  const {
    serverId,
    hostLabel,
    allowHomeAnchor,
    overridePatch,
    forceRefreshSnapshot,
    includeStagedOverrides,
    reqRpcId,
    wasInDirectory,
  } = request;
  const currentRpc = ctx.activeRpcRef.current;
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
  const pushOutcome = await invokeHubPush(
    ctx,
    currentRpc,
    {
      targetServerId: serverId,
      clientInstanceId,
      label: hostLabel,
      forceRefresh: forceRefreshSnapshot,
      fallbackAnchorPath: useAnchor ? "~" : undefined,
      profileOverrides: hasExplicitOverrides ? mergedExplicitOverrides : undefined,
      autoAdaptModels: true,
    },
    { reqRpcId, wasInDirectory },
  );
  if (pushOutcome.aborted || resolveObserverRpcIdentity(ctx.activeRpcRef.current) !== reqRpcId) {
    return { ok: false, message: "" };
  }
  const pushed = pushOutcome.pushed;
  const hostWasRemoved = isHostRemovedFromDirectory(ctx, serverId, wasInDirectory);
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
    getFleetAux(ctx.busyTokensRef).latestInspections[serverId] = inspection;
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
  const reqRpcId = resolveObserverRpcIdentity(ctx.activeRpcRef.current);
  const wasInDirectory = ctx.hubHostsRef.current.some((h) => h.serverId === serverId);
  ctx.inspectSeq[serverId] = (ctx.inspectSeq[serverId] ?? 0) + 1;
  ctx.clearHostNote(serverId);
  const started: StartedPush = {
    ...request,
    hostLabel,
    translate,
    reqRpcId,
    wasInDirectory,
  };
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
