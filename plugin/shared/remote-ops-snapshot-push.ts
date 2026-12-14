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
      let payload: unknown;
      const readyMarker = `@@PASEO_PUSH_READY:${requestId}@@`;
      let ready = false;
      for (let i = 0; i < (input.readyAttempts ?? 300); i++) {
        assertLeaseActive();
        const captured = await leased(() => terminal.capture({ stripAnsi: true, start: 0 }));
        if (captured.lines.some((l: string) => l.trim() === readyMarker)) {
          ready = true;
          break;
        }
        if (captured.lines.some((l: string) => l.trim() === `@@PASEO_SHARED_END:${requestId}@@`)) {
          payload = decodeFramedJson(captured.lines, requestId);
          break;
        }
        const alive = await leased(() => terminal.refresh());
        if (!alive) {
          const finalCaptured = await leased(() => terminal.capture({ stripAnsi: true, start: 0 })).catch(() => null);
          if (finalCaptured?.lines?.some((l: string) => l.trim() === `@@PASEO_SHARED_END:${requestId}@@`)) {
            payload = decodeFramedJson(finalCaptured.lines, requestId);
            break;
          }
          if (finalCaptured?.lines?.some((l: string) => l.trim() === "PYTHON_MISSING")) {
            throw Error("目标设备未检测到可用的 Python 3.10+ 环境");
          }
          throw Error("Remote terminal exited before push ready");
        }
        await leased(() => wait(100));
      }
      if (!payload) {
        if (!ready) throw Error("Remote push handshake timeout");
        const isWin = platform === "win32";
        const frames = encodePushFrames(requestId, input.compressedPayload, isWin ? 180 : 200);
        const step = 4;
        const eol = isWin ? "\r\n" : "\n";
        for (let i = 0; i < frames.length; i += step) {
          assertLeaseActive();
          await leased(() => terminal.write(frames.slice(i, i + step).join(eol) + eol));
          if (i + step < frames.length) await leased(() => wait(isWin ? 20 : 10));
        }
        for (let i = 0; i < (input.pollAttempts ?? 3000); i++) {
          assertLeaseActive();
          const captured = await leased(() => terminal.capture({ stripAnsi: true, start: 0 }));
          if (captured.lines.some((l: string) => l.trim() === `@@PASEO_SHARED_END:${requestId}@@`)) {
            payload = decodeFramedJson(captured.lines, requestId);
            break;
          }
          const alive = await leased(() => terminal.refresh());
          if (!alive) {
            const finalCaptured = await leased(() => terminal.capture({ stripAnsi: true, start: 0 })).catch(() => null);
            if (finalCaptured?.lines?.some((l: string) => l.trim() === `@@PASEO_SHARED_END:${requestId}@@`)) {
              payload = decodeFramedJson(finalCaptured.lines, requestId);
              break;
            }
            throw Error("Remote terminal exited before returning push result");
          }
          await leased(() => wait(200));
        }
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
