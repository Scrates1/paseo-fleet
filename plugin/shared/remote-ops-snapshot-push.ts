import type { RemoteApi, Rpc } from "./remote-api.ts";
import { withLeasedAnchorTerminal } from "./remote-ops-anchor.ts";
import { buildRemotePushLauncher, decodeFramedJson, encodePushFrames } from "./frame-codec.ts";
import * as c from "./contracts.ts";

export interface PushOperationInput {
  targetServerId: string;
  clientInstanceId: string;
  label?: string;
  compressedPayload: Uint8Array;
  sourceRevision: string;
  fallbackAnchorPath?: string;
  stateDir?: string;
  paseoCli?: string;
  paseoHome?: string;
  readyAttempts?: number;
  pollAttempts?: number;
  sleep?: (ms: number) => Promise<void>;
  onTargetOverrides?: (overrideMeta: Record<string, unknown>) => void;
}

function pushObservation(value: unknown, input: PushOperationInput) {
  if (!value || typeof value !== "object") throw Error("Invalid remote push result");
  const payload = value as Record<string, unknown>;
  if (
    payload.error_code === "LOCK_BUSY" ||
    (typeof payload.error === "string" && /Another configuration update is running/i.test(payload.error))
  ) {
    throw Error("Another configuration update is running");
  }
  const runtime = payload.runtime;
  const actualId = payload.server_id ??
    (runtime && typeof runtime === "object" && "serverId" in runtime ? runtime.serverId : undefined);
  if (actualId && actualId !== input.targetServerId) throw Error("Remote Host identity mismatch");
  const status = typeof payload.status === "string" ? payload.status : undefined;
  const blockers: unknown = payload.blockers ?? [];
  if (!Array.isArray(blockers)) throw Error("Invalid blockers");
  const probeBlockers = blockers.map((blocker: unknown) => {
    if (typeof blocker === "string") return blocker;
    if (blocker && typeof blocker === "object" && "code" in blocker) return blocker.code;
    throw Error("Invalid blockers");
  });
  const lastError =
    status === "failed"
      ? typeof payload.error === "string" && payload.error.trim()
        ? payload.error.trim()
        : "中枢快照推送失败"
      : null;
  const fields: Record<string, unknown> = {
    serverId: input.targetServerId,
    ...(input.label ? { label: input.label } : {}),
    online: true,
    lastObservedAt: new Date().toISOString(),
    observationKind: "remote",
    syncMode: "hub_push",
    probeBlockers,
    blockers: probeBlockers,
    lastError,
  };
  const optional = {
    status,
    installedDigest: payload.installed_digest ?? payload.digest,
    sourceRevision: payload.source_revision ?? (status !== "failed" ? input.sourceRevision : undefined),
    targetRevision: payload.target_revision ?? input.sourceRevision,
    lastSyncAt: payload.last_sync_at,
    lastSyncStatus: payload.last_sync_status ?? (status !== "failed" ? status : undefined),
  };
  for (const [key, value] of Object.entries(optional)) if (value !== undefined) fields[key] = value;
  return c.sanitizeObservationRecord(fields);
}

export function shouldRefreshTerminal(
  attempt: number,
  maxAttempts: number,
  interval = 4,
): boolean {
  return attempt === 0 || attempt >= maxAttempts - 1 || (attempt + 1) % interval === 0;
}

interface PushLoopContext {
  requestId: string;
  terminal: {
    capture: (opts: { stripAnsi: boolean; start: number }) => Promise<{ lines: string[] }>;
    refresh: () => Promise<unknown>;
  };
  leased: <T>(fn: () => Promise<T>) => Promise<T>;
  assertLeaseActive: () => void;
  wait: (ms: number) => Promise<void>;
}

function hasMarkerLine(lines: readonly string[] | undefined, marker: string): boolean {
  return Boolean(lines?.some((line) => line.trim() === marker));
}

async function waitForPushReady(
  ctx: PushLoopContext,
  readyAttempts: number,
): Promise<{ ready: boolean; payload?: unknown }> {
  const readyMarker = `@@PASEO_PUSH_READY:${ctx.requestId}@@`;
  const endMarker = `@@PASEO_SHARED_END:${ctx.requestId}@@`;
  for (let i = 0; i < readyAttempts; i++) {
    ctx.assertLeaseActive();
    const captured = await ctx.leased(() => ctx.terminal.capture({ stripAnsi: true, start: 0 }));
    if (hasMarkerLine(captured.lines, readyMarker)) {
      return { ready: true };
    }
    if (hasMarkerLine(captured.lines, endMarker)) {
      return { ready: false, payload: decodeFramedJson(captured.lines, ctx.requestId) };
    }
    if (hasMarkerLine(captured.lines, "PYTHON_MISSING")) {
      throw Error("目标设备未检测到可用的 Python 3.10+ 环境");
    }
    if (shouldRefreshTerminal(i, readyAttempts)) {
      const alive = await ctx.leased(() => ctx.terminal.refresh());
      if (!alive) {
        const finalCaptured = await ctx
          .leased(() => ctx.terminal.capture({ stripAnsi: true, start: 0 }))
          .catch(() => null);
        if (hasMarkerLine(finalCaptured?.lines, endMarker)) {
          return { ready: false, payload: decodeFramedJson(finalCaptured!.lines, ctx.requestId) };
        }
        if (hasMarkerLine(finalCaptured?.lines, "PYTHON_MISSING")) {
          throw Error("目标设备未检测到可用的 Python 3.10+ 环境");
        }
        throw Error("Remote terminal exited before push ready");
      }
    }
    await ctx.leased(() => ctx.wait(100));
  }
  return { ready: false };
}

export async function pollFramedResult(ctx: PushLoopContext, pollAttempts: number): Promise<unknown> {
  const endMarker = `@@PASEO_SHARED_END:${ctx.requestId}@@`;
  for (let i = 0; i < pollAttempts; i++) {
    ctx.assertLeaseActive();
    const captured = await ctx.leased(() => ctx.terminal.capture({ stripAnsi: true, start: 0 }));
    if (hasMarkerLine(captured.lines, endMarker)) {
      return decodeFramedJson(captured.lines, ctx.requestId);
    }
    if (hasMarkerLine(captured.lines, "PYTHON_MISSING")) {
      throw Error("目标设备未检测到可用的 Python 3.10+ 环境");
    }
    if (shouldRefreshTerminal(i, pollAttempts)) {
      const alive = await ctx.leased(() => ctx.terminal.refresh());
      if (!alive) {
        const finalCaptured = await ctx
          .leased(() => ctx.terminal.capture({ stripAnsi: true, start: 0 }))
          .catch(() => null);
        if (hasMarkerLine(finalCaptured?.lines, endMarker)) {
          return decodeFramedJson(finalCaptured!.lines, ctx.requestId);
        }
        if (hasMarkerLine(finalCaptured?.lines, "PYTHON_MISSING")) {
          throw Error("目标设备未检测到可用的 Python 3.10+ 环境");
        }
        throw Error("Remote terminal exited before returning framed result");
      }
    }
    await ctx.leased(() => ctx.wait(200));
  }
  return undefined;
}

export async function executeHubSnapshotPush(api: RemoteApi, rpc: Rpc, input: PushOperationInput) {
  const wait = (ms: number) =>
    (input.sleep ?? ((t: number) => new Promise((r) => setTimeout(r, t))))(ms);
  return withLeasedAnchorTerminal(
    api,
    rpc,
    {
      targetServerId: input.targetServerId,
      clientInstanceId: input.clientInstanceId,
      operation: "hub_push",
      ttlSeconds: 90,
      renewEveryMs: 25000,
      fallbackAnchorPath: input.fallbackAnchorPath,
      buildLauncher: (directory, requestId) =>
        buildRemotePushLauncher(directory, {
          requestId,
          expectedServerId: input.targetServerId,
          stateDir: input.stateDir,
          paseoCli: input.paseoCli,
          paseoHome: input.paseoHome,
        }),
    },
    async ({ requestId, terminal, platform, leased, assertLeaseActive }) => {
      const loopCtx: PushLoopContext = { requestId, terminal, leased, assertLeaseActive, wait };
      const readyOutcome = await waitForPushReady(loopCtx, input.readyAttempts ?? 300);
      let payload = readyOutcome.payload;
      if (!payload) {
        if (!readyOutcome.ready) throw Error("Remote push handshake timeout");
        const isWin = platform === "win32";
        const frames = encodePushFrames(requestId, input.compressedPayload, isWin ? 180 : 200);
        const step = 4;
        const eol = isWin ? "\r\n" : "\n";
        for (let i = 0; i < frames.length; i += step) {
          assertLeaseActive();
          await leased(() => terminal.write(frames.slice(i, i + step).join(eol) + eol));
          if (i + step < frames.length) await leased(() => wait(isWin ? 20 : 10));
        }
        payload = await pollFramedResult(loopCtx, input.pollAttempts ?? 3000);
      }
      if (!payload) throw Error("Remote push result timeout");
      const summary = pushObservation(payload, input);
      const recorded = await leased(() => rpc(c.observationRecordRpc, summary));
      if (summary.status === "applied" || summary.status === "unchanged") {
        const rawMeta =
          payload && typeof payload === "object" && !Array.isArray(payload)
            ? (payload as Record<string, unknown>).override_meta
            : undefined;
        if (rawMeta && typeof rawMeta === "object" && !Array.isArray(rawMeta)) {
          input.onTargetOverrides?.(rawMeta as Record<string, unknown>);
        }
      }
      return recorded;
    },
  );
}
