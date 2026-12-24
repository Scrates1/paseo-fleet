import type { RemoteApi, Rpc, RemoteTerminal, TemporaryWorkspace } from "./remote-api.ts";
import { assertSafeAnchor } from "./frame-codec.ts";
import * as c from "./contracts.ts";

interface LeasedTerminalContext {
  requestId: string;
  terminal: RemoteTerminal;
  platform: "win32" | "posix";
  leased: <T>(call: () => T | Promise<T>) => Promise<T>;
  assertLeaseActive: () => void;
}

function monitorLease(
  rpc: Rpc,
  params: { targetServerId: string; ttlSeconds: number; renewEveryMs: number },
  leaseId: string,
  claimStartedAt: number,
) {
  let leaseLost = false;
  let leaseExpiresAt = claimStartedAt + params.ttlSeconds * 1000;
  let renewInFlight = false;
  const renewal = setInterval(() => {
    if (renewInFlight || leaseLost) return;
    renewInFlight = true;
    const renewStartedAt = Date.now();
    rpc(c.leaseRenewRpc, {
      targetServerId: params.targetServerId,
      leaseId,
      ttlSeconds: params.ttlSeconds,
    })
      .then(
        (r) => {
          if (r?.renewed) {
            leaseExpiresAt = renewStartedAt + params.ttlSeconds * 1000;
          } else {
            leaseLost = true;
          }
        },
        () => {
          leaseLost = true;
        },
      )
      .finally(() => {
        renewInFlight = false;
      });
  }, params.renewEveryMs);
  if (renewal && typeof renewal === "object" && "unref" in renewal && typeof renewal.unref === "function") {
    renewal.unref();
  }
  const assertLeaseActive = () => {
    if (leaseLost || Date.now() >= leaseExpiresAt) {
      leaseLost = true;
      throw Error("Host lease lost; inspect remote state before retrying");
    }
  };
  const leased = async <R>(call: () => R | Promise<R>): Promise<R> => {
    assertLeaseActive();
    const result = await call();
    assertLeaseActive();
    return result;
  };
  return { renewal, leased, assertLeaseActive };
}

export async function withLeasedAnchorTerminal<T>(
  api: RemoteApi,
  rpc: Rpc,
  params: {
    targetServerId: string;
    clientInstanceId: string;
    operation: c.Operation;
    ttlSeconds: number;
    renewEveryMs: number;
    fallbackAnchorPath?: string;
    buildLauncher: (
      directory: string,
      requestId: string,
    ) => { platform: "win32" | "posix"; command: string; args: string[] };
  },
  body: (ctx: LeasedTerminalContext) => Promise<T>,
): Promise<T> {
  const claimStartedAt = Date.now();
  const lease = await rpc(c.leaseClaimRpc, {
    targetServerId: params.targetServerId,
    clientInstanceId: params.clientInstanceId,
    operation: params.operation,
    ttlSeconds: params.ttlSeconds,
  });
  if (!lease.granted) throw Error("Host lease busy; another client is operating this Host");
  if (!lease.leaseId) throw Error("Host lease missing lease ID");
  const { renewal, leased, assertLeaseActive } = monitorLease(rpc, params, lease.leaseId, claimStartedAt);
  let temporary: TemporaryWorkspace | undefined;
  let hasPrimaryError = false;
  try {
    if (!lease.requestId) throw Error("Host lease missing request ID");
    const workspaces = await leased(() => api.workspaces.list());
    let anchor: { id: string; directory?: string | null };
    const active = workspaces.entries.find(
      (w) =>
        !w.archivingAt &&
        w.workspaceDirectory &&
        (() => {
          try {
            assertSafeAnchor(w.workspaceDirectory);
            return true;
          } catch {
            return false;
          }
        })(),
    );
    if (active) {
      anchor = { id: active.id, directory: active.workspaceDirectory };
    } else {
      if (params.operation === "quota") throw Error("No existing anchor");
      const { projects } = await leased(() => api.projects.list());
      const project = projects.find((p) => {
        try {
          assertSafeAnchor(p.projectRootPath);
          return true;
        } catch {
          return false;
        }
      });
      if (project) {
        assertLeaseActive();
        temporary = await api.workspaces.create({
          source: { kind: "directory", path: project.projectRootPath, projectId: project.projectId },
          background: true,
        });
        assertLeaseActive();
        anchor = temporary;
      } else if (params.fallbackAnchorPath) {
        assertSafeAnchor(params.fallbackAnchorPath);
        anchor = await leased(() => api.workspaces.open(params.fallbackAnchorPath!));
      } else {
        throw Error("ANCHOR_CONFIRMATION_REQUIRED: confirm ~ for the first workspace");
      }
    }
    if (!anchor.directory) throw Error("Workspace has no directory");
    const launcher = params.buildLauncher(anchor.directory, lease.requestId);
    assertLeaseActive();
    const terminal = await api.terminals.create({
      workspaceId: anchor.id,
      command: launcher.command,
      args: launcher.args,
      size: { cols: 240, rows: 30 },
      name: "Paseo Shared " + params.operation,
    });
    const ackLine = launcher.platform === "win32" ? "ACK\r\n" : "ACK\n";
    try {
      return await body({
        requestId: lease.requestId,
        terminal,
        platform: launcher.platform,
        leased,
        assertLeaseActive,
      });
    } catch (err) {
      hasPrimaryError = true;
      throw err;
    } finally {
      let ackError: unknown = null;
      try {
        await terminal.write(ackLine);
      } catch (err) {
        ackError = err;
      }
      try {
        await terminal.kill();
      } catch {
        // Best-effort cleanup; never mask primaryError or ackError.
      }
      if (!hasPrimaryError && ackError) {
        hasPrimaryError = true;
        throw ackError;
      }
    }
  } catch (err) {
    hasPrimaryError = true;
    throw err;
  } finally {
    clearInterval(renewal);
    let archiveError: unknown = null;
    if (temporary) {
      try {
        const result = await temporary.archive();
        if (result?.error) archiveError = Error("Temporary workspace archive failed");
      } catch (err) {
        archiveError = err;
      }
    }
    try {
      await rpc(c.leaseReleaseRpc, {
        targetServerId: params.targetServerId,
        leaseId: lease.leaseId,
      });
    } catch {
      // Best-effort lease release; server TTL guarantees expiry without masking primaryError.
    }
    if (!hasPrimaryError && archiveError) {
      throw archiveError;
    }
  }
}
