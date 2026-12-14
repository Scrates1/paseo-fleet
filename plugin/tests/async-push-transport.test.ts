import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import "./setup.ts";
import * as contracts from "../shared/contracts.ts";
import {
  hubPushStartRpc,
  hubPushStatusRpc,
  HubPushStartOutputSchema,
  HubPushStatusInputSchema,
  HubPushStatusOutputSchema,
} from "../shared/contracts-push.ts";
import { encodeFramedJson } from "../shared/frame-codec.ts";
import { PolicySchema } from "../shared/settings.ts";
import {
  EnrollmentLeaseCoordinator,
  HostOverrideStore,
  ObservationStore,
} from "../server/coordinator.ts";
import { HubManager } from "../server/hub-manager.ts";
import { PushJobManager } from "../server/hub-push-jobs.ts";
import type { HubSnapshot } from "../server/hub-sync.ts";
import type { PaseoApi } from "../server/hub-manager-types.ts";
import type { Rpc } from "../shared/remote-ops.ts";
import { createStaticTranslator } from "../client/i18n-resources.ts";
import type { HubDirectoryState, HubHost, LiveHostInspection } from "../client/fleet-model.ts";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith("/sidebar-observer.tsx") || specifier === "./sidebar-observer.tsx") {
      return {
        url:
          "data:text/javascript," +
          encodeURIComponent('export const clientInstanceId = "client_test_async";'),
        shortCircuit: true,
      };
    }
    return next(specifier, context);
  },
});

const { makeHostPush } = await import("../client/fleet-host-push.ts");

const TEST_REPO = "https://example.invalid/paseo-fleet-async-test.git";
const TEST_REV = "a".repeat(40);
const TEST_DIGEST = "b".repeat(64);

function makeTestSnapshot(): HubSnapshot {
  return {
    repository: TEST_REPO,
    branch: "main",
    sourceRevision: TEST_REV,
    privateRevision: TEST_REV,
    fetchedAt: "2026-12-14T00:00:00Z",
    skills: ["paseo-auto-dev"],
    bundle: {
      version: 1,
      source_revision: TEST_REV,
      enable_paseo_tools: true,
      profiles: [
        {
          id: "r1",
          name: "Worker",
          provider: "codex",
          model: "gpt-5.4",
        },
      ],
      files: {
        "paseo-auto-dev/SKILL.md": "# Paseo Auto Dev\n",
      },
    },
  };
}

function makeSuccessPushOutput(serverId: string) {
  return {
    observation: {
      serverId,
      online: true,
      status: "applied",
      syncMode: "hub_push" as const,
      sourceRevision: TEST_REV,
      targetRevision: TEST_REV,
      installedDigest: TEST_DIGEST,
      lastSyncAt: "2026-12-14T00:01:00Z",
      lastObservedAt: "2026-12-14T00:01:00Z",
      blockers: [],
      probeBlockers: [],
      lastError: null,
    },
    sourceRevision: TEST_REV,
    appliedOverrides: {},
    inspection: {
      inspectedAt: "2026-12-14T00:01:00Z",
      skillMounted: true,
      mcpEnabled: true,
      roleStatuses: [],
      detectedOverrides: {},
      autoMatchedOverrides: {},
      blockers: [],
      catalog: {},
    },
    hubSource: {
      repository: TEST_REPO,
      branch: "main",
      sourceRevision: TEST_REV,
      fetchedAt: "2026-12-14T00:00:00Z",
      error: null,
    },
  };
}

interface MockServerFixtureOptions {
  serverId: string;
  registrationId?: string;
  pausePush?: boolean;
  returnOverrideMeta?: Record<string, unknown>;
}

interface MockClientCounters {
  disposedClients: number;
  terminalCreates: number;
  configGetCount: number;
  snapshotCount: number;
  listAvailableCount: number;
  listModelsCount: number;
  appliedOnHost: boolean;
}

interface MockClientRuntime {
  serverId: string;
  returnOverrideMeta?: Record<string, unknown>;
  counters: MockClientCounters;
  getLastRequestId: () => string;
  onPushInFlight: () => void;
  getPushGate: () => Promise<void> | null;
}

function createMockHostClientApi(rt: MockClientRuntime): PaseoApi {
  const clientApi = {
    dispose: async () => {
      rt.counters.disposedClients += 1;
    },
    config: {
      get: async () => {
        rt.counters.configGetCount += 1;
        const applied = rt.counters.appliedOnHost;
        return {
          config: {
            appendSystemPrompt: applied
              ? `<!-- paseo-shared:start -->\nread /var/tmp/.paseo/shared-config/releases/${TEST_DIGEST}/skills/paseo-auto-dev/SKILL.md\n<!-- paseo-shared:end -->`
              : "",
            mcp: { enabled: applied, injectIntoAgents: applied },
            agentProfiles: applied
              ? [
                  {
                    id: "r1",
                    name: "Worker",
                    provider: "codex",
                    model: rt.returnOverrideMeta ? "gpt-5.2" : "gpt-5.4",
                  },
                ]
              : [],
          },
        };
      },
    },
    providers: {
      snapshot: async () => {
        rt.counters.snapshotCount += 1;
        return {
          entries: [
            {
              provider: "codex",
              label: "Codex",
              enabled: true,
              status: "ready",
              defaultModeId: null,
              modes: [],
              models: [
                { id: "gpt-5.4", thinkingOptions: [] },
                { id: "gpt-5.2", thinkingOptions: [] },
              ],
            },
          ],
        };
      },
      listAvailable: async () => {
        rt.counters.listAvailableCount += 1;
        return { providers: [] };
      },
      listModels: async () => {
        rt.counters.listModelsCount += 1;
        return { models: [] };
      },
    },
    workspaces: {
      list: async () => ({
        entries: [{ id: "w1", workspaceDirectory: "/var/tmp/work", archivingAt: null }],
      }),
    },
    projects: { list: async () => ({ projects: [] }) },
    terminals: {
      create: async () => {
        rt.counters.terminalCreates += 1;
        const requestId = rt.getLastRequestId() || "req_1";
        let receivedEnd = false;
        return {
          capture: async () => {
            if (!receivedEnd) {
              return { lines: [`@@PASEO_PUSH_READY:${requestId}@@`] };
            }
            rt.onPushInFlight();
            const gate = rt.getPushGate();
            if (gate) {
              await gate;
            }
            rt.counters.appliedOnHost = true;
            return {
              lines: encodeFramedJson(requestId, {
                status: "applied",
                digest: TEST_DIGEST,
                server_id: rt.serverId,
                source_revision: TEST_REV,
                ...(rt.returnOverrideMeta ? { override_meta: rt.returnOverrideMeta } : {}),
              }),
            };
          },
          refresh: async () => true,
          write: async (chunk: string) => {
            if (chunk.includes("@@PASEO_PUSH_END:")) receivedEnd = true;
            return chunk.length;
          },
          kill: async () => {},
        };
      },
    },
  };
  return clientApi as unknown as PaseoApi;
}

function createServerFixture(opts: MockServerFixtureOptions) {
  const { serverId, registrationId = `reg_${serverId}` } = opts;
  const leases = new EnrollmentLeaseCoordinator();
  let lastRequestId = "";
  const origClaim = leases.claim.bind(leases);
  leases.claim = (query) => {
    const res = origClaim(query);
    if (res.granted && res.requestId) {
      lastRequestId = res.requestId;
    }
    return res;
  };
  const store = new ObservationStore(null);
  const overrideStore = new HostOverrideStore(null);
  const policy = PolicySchema.parse({ repository: TEST_REPO, branch: "main", hubAutoPush: false });
  const snapshot = makeTestSnapshot();

  const state: MockClientCounters = {
    disposedClients: 0,
    terminalCreates: 0,
    configGetCount: 0,
    snapshotCount: 0,
    listAvailableCount: 0,
    listModelsCount: 0,
    appliedOnHost: false,
  };

  let gateResolve: (() => void) | null = null;
  let pushStartedResolve: (() => void) | null = null;
  let pushStartedPromise = new Promise<void>((resolve) => {
    pushStartedResolve = resolve;
  });

  const resetGate = () => {
    gateResolve = null;
    pushStartedPromise = new Promise<void>((resolve) => {
      pushStartedResolve = resolve;
    });
  };

  let pushGate: Promise<void> | null = opts.pausePush
    ? new Promise<void>((resolve) => {
        gateResolve = resolve;
      })
    : null;

  const armPauseGate = () => {
    resetGate();
    pushGate = new Promise<void>((resolve) => {
      gateResolve = resolve;
    });
  };

  const releasePush = () => {
    gateResolve?.();
    gateResolve = null;
    pushGate = null;
  };

  const removedRegs: string[] = [];

  const mockPaseo: PaseoApi = {
    hosts: {
      list: async () => ({
        self: { serverId: "srv_hub", label: "Hub" },
        hosts: [
          {
            registrationId,
            serverId,
            label: "Remote Host",
            status: "online",
            enabled: true,
          },
        ],
      }),
      remove: async (regId: string) => {
        removedRegs.push(regId);
      },
      client: async () =>
        createMockHostClientApi({
          serverId,
          returnOverrideMeta: opts.returnOverrideMeta,
          counters: state,
          getLastRequestId: () => lastRequestId,
          onPushInFlight: () => pushStartedResolve?.(),
          getPushGate: () => pushGate,
        }),
    },
  };

  const hub = new HubManager({
    leases,
    store,
    overrideStore,
    settings: {
      read: async () => ({ status: "ready" as const, revision: "r1", values: policy }),
      subscribe: () => () => {},
    } as unknown as ConstructorParameters<typeof HubManager>[0]["settings"],
    fetchSnapshot: async () => snapshot,
    autoPushPollMs: 0,
    prewarmWriteProbe: false,
  });

  return {
    hub,
    leases,
    store,
    overrideStore,
    mockPaseo,
    removedRegs,
    waitForPushInFlight: () => pushStartedPromise,
    armPauseGate,
    releasePush,
    counters: () => ({
      disposedClients: state.disposedClients,
      terminalCreates: state.terminalCreates,
      configGetCount: state.configGetCount,
      snapshotCount: state.snapshotCount,
      listAvailableCount: state.listAvailableCount,
      listModelsCount: state.listModelsCount,
    }),
  };
}

function createClientPushHarness(rpcImpl: Rpc, options?: { pushDeadlineMs?: number }) {
  let cache: Record<string, contracts.ObservationRecord> = {};
  let inspectionMap: Record<string, LiveHostInspection> = {};
  const toasts: Array<{ kind: "show" | "error"; msg: string }> = [];
  const notes: Record<string, { ok: boolean; text: string; at: string }> = {};
  const busyTokens: Record<string, number> = {};
  let nextToken = 1;
  let inspectFallbackCalls = 0;

  const hostEntry: HubHost = {
    registrationId: "reg_srv_1",
    serverId: "srv_1",
    label: "Host One",
    status: "online",
    enabled: true,
    isSelf: false,
    hasRealServerId: true,
  };

  const initialDir: HubDirectoryState = {
    supported: true,
    self: { serverId: "srv_hub", label: "Hub" },
    hosts: [hostEntry],
    hubSource: null,
  };

  const hubDirectoryRef = { current: initialDir };
  const activeRpcRef = { current: rpcImpl };
  const hubHostsRef = { current: [hostEntry] };
  const busyTokensRef = { current: busyTokens };
  const batchBusyRef = { current: false };
  const confirmedAnchorsRef = { current: {} as Record<string, boolean> };
  const overridesRef = { current: {} };

  const pushHost = makeHostPush({
    activeRpcRef,
    tr: () => createStaticTranslator("en"),
    optionsRef: {
      current: {
        toast: {
          show: (msg: string) => toasts.push({ kind: "show", msg }),
          error: (msg: string) => toasts.push({ kind: "error", msg }),
        },
      },
    },
    hubHostsRef,
    hubDirectoryRef,
    busyTokensRef,
    batchBusyRef,
    inspectSeq: {},
    lastRevSeen: {},
    setHubDirectory: (updater) => {
      hubDirectoryRef.current =
        typeof updater === "function" ? updater(hubDirectoryRef.current) : updater;
    },
    setCache: (updater) => {
      cache = typeof updater === "function" ? updater(cache) : updater;
    },
    setInspection: (updater) => {
      inspectionMap = typeof updater === "function" ? updater(inspectionMap) : updater;
    },
    setInspectStatus: () => {},
    setLastHostNote: (updater) => {
      const next = typeof updater === "function" ? updater(notes) : updater;
      Object.assign(notes, next);
    },
    setAnchorPrompt: () => {},
    clearHostNote: (sid: string) => {
      delete notes[sid];
    },
    acquireHostBusy: (sid: string) => {
      if (busyTokens[sid]) return null;
      const tok = nextToken++;
      busyTokens[sid] = tok;
      return tok;
    },
    releaseHostBusy: (sid: string, token: number) => {
      if (busyTokens[sid] === token) delete busyTokens[sid];
    },
    confirmedAnchorsRef,
    updateConfirmedAnchors: (updater) => {
      confirmedAnchorsRef.current =
        typeof updater === "function" ? updater(confirmedAnchorsRef.current) : updater;
    },
    overridesRef,
    updateOverrides: () => {},
    inspectSingleHost: async () => {
      inspectFallbackCalls += 1;
      return null;
    },
    ...(options?.pushDeadlineMs !== undefined ? { pushDeadlineMs: options.pushDeadlineMs } : {}),
  });

  return {
    pushHost,
    activeRpcRef,
    hubHostsRef,
    getCache: () => cache,
    getInspections: () => inspectionMap,
    getToasts: () => toasts,
    getNotes: () => notes,
    getBusyTokens: () => ({ ...busyTokens }),
    getInspectFallbackCalls: () => inspectFallbackCalls,
  };
}

test("contracts-push exports async push RPCs without circular imports while contracts.ts stays at 14 RPCs", () => {
  const contractRpcList = Object.values(contracts).filter(
    (v): v is { name: string; input: unknown; output: unknown } =>
      Boolean(v && typeof v === "object" && "name" in v && "input" in v && "output" in v),
  );
  assert.equal(contractRpcList.length, 14);
  assert.equal(hubPushStartRpc.name, "paseoshared.hub.push.start");
  assert.equal(hubPushStatusRpc.name, "paseoshared.hub.push.status");

  assert.equal(
    hubPushStartRpc.input.safeParse({
      targetServerId: "srv_1",
      clientInstanceId: "client_1",
      idempotencyKey: "push_1734144000_abcd1234",
    }).success,
    true,
  );
  assert.equal(HubPushStartOutputSchema.safeParse({}).success, false);
  assert.equal(
    HubPushStartOutputSchema.safeParse({
      jobId: "pushjob_1",
      targetServerId: "srv_1",
      status: "running",
      startedAt: "2026-12-14T00:00:00Z",
    }).success,
    true,
  );
  assert.equal(
    HubPushStatusInputSchema.safeParse({
      targetServerId: "srv_1",
      clientInstanceId: "client_1",
      jobId: "pushjob_1",
      waitMs: 8000,
    }).success,
    true,
  );
  // Keyless status lookup rejected
  assert.equal(
    HubPushStatusInputSchema.safeParse({
      targetServerId: "srv_1",
      clientInstanceId: "client_1",
      waitMs: 1000,
    }).success,
    false,
  );
  assert.equal(
    HubPushStatusInputSchema.safeParse({
      targetServerId: "srv_1",
      clientInstanceId: "client_1",
      jobId: "pushjob_1",
      waitMs: 8001,
    }).success,
    false,
  );
  assert.equal(
    HubPushStatusInputSchema.safeParse({
      targetServerId: "srv_1",
      clientInstanceId: "client_1",
      jobId: "pushjob_1",
      waitMs: -1,
    }).success,
    false,
  );
  // Discriminated union: found:true requires both jobId and status
  assert.equal(
    HubPushStatusOutputSchema.safeParse({ found: true, targetServerId: "srv_1" }).success,
    false,
  );
  assert.equal(
    HubPushStatusOutputSchema.safeParse({ found: false, targetServerId: "srv_1" }).success,
    true,
  );
  // Lens B #4: found:false branch is strict and rejects unexpected result field
  assert.equal(
    HubPushStatusOutputSchema.safeParse({
      found: false,
      targetServerId: "srv_1",
      result: makeSuccessPushOutput("srv_1"),
    }).success,
    false,
  );
});

test("P2 client executePush falls back only pre-jobId on unknown/stub RPC and never double-pushes after jobId exists", async () => {
  // 2a. Unknown RPC method error -> exactly 1 legacy hubPushRpc fallback
  let legacyCallsA = 0;
  const harnessA = createClientPushHarness((async (contract, input) => {
    if (contract.name === hubPushStartRpc.name) {
      throw Error("Unknown RPC method: paseoshared.hub.push.start");
    }
    if (contract.name === contracts.hubPushRpc.name) {
      legacyCallsA += 1;
      return makeSuccessPushOutput((input as { targetServerId: string }).targetServerId);
    }
    return {};
  }) as Rpc);
  const resA = await harnessA.pushHost("srv_1", false, true);
  assert.equal(resA.ok, true);
  assert.equal(legacyCallsA, 1);
  assert.equal(harnessA.getCache().srv_1?.status, "applied");

  // 2b. Stub returning {} -> fails safeParse -> exactly 1 legacy hubPushRpc fallback
  let legacyCallsB = 0;
  const harnessB = createClientPushHarness((async (contract, input) => {
    if (contract.name === hubPushStartRpc.name) {
      return {};
    }
    if (contract.name === contracts.hubPushRpc.name) {
      legacyCallsB += 1;
      return makeSuccessPushOutput((input as { targetServerId: string }).targetServerId);
    }
    return {};
  }) as Rpc);
  const resB = await harnessB.pushHost("srv_1", false, true);
  assert.equal(resB.ok, true);
  assert.equal(legacyCallsB, 1);

  // 2c. Valid jobId obtained -> transient poll errors retry status with same jobId & idempotencyKey and NEVER fall back to hubPushRpc
  let legacyCallsC = 0;
  let capturedIdemKey: string | undefined;
  let statusAttempts = 0;
  const seenJobIds: Array<string | undefined> = [];
  const seenIdemKeys: Array<string | undefined> = [];
  const seenWaitMs: Array<number | undefined> = [];
  const harnessC = createClientPushHarness((async (contract, input) => {
    if (contract.name === hubPushStartRpc.name) {
      const q = input as { targetServerId: string; idempotencyKey?: string };
      capturedIdemKey = q.idempotencyKey;
      return {
        jobId: "pushjob_p2_retry",
        targetServerId: q.targetServerId,
        status: "running",
        startedAt: "2026-12-14T00:00:00Z",
      };
    }
    if (contract.name === hubPushStatusRpc.name) {
      const q = input as { jobId?: string; idempotencyKey?: string; waitMs?: number; targetServerId: string };
      seenJobIds.push(q.jobId);
      seenIdemKeys.push(q.idempotencyKey);
      seenWaitMs.push(q.waitMs);
      statusAttempts += 1;
      if (statusAttempts <= 2) {
        throw Error("Plugin RPC timed out: relay transient");
      }
      if (statusAttempts === 3) {
        return {
          found: true,
          jobId: "pushjob_p2_retry",
          targetServerId: q.targetServerId,
          status: "running",
          updatedAt: "2026-12-14T00:00:05Z",
        };
      }
      return {
        found: true,
        jobId: "pushjob_p2_retry",
        targetServerId: q.targetServerId,
        status: "succeeded",
        result: makeSuccessPushOutput(q.targetServerId),
        updatedAt: "2026-12-14T00:00:10Z",
      };
    }
    if (contract.name === contracts.hubPushRpc.name) {
      legacyCallsC += 1;
      return makeSuccessPushOutput("srv_1");
    }
    return {};
  }) as Rpc);
  const resC = await harnessC.pushHost("srv_1", false, true);
  assert.equal(resC.ok, true);
  assert.equal(legacyCallsC, 0);
  assert.equal(statusAttempts, 4);
  assert.ok(capturedIdemKey && capturedIdemKey.startsWith("push_"));
  assert.deepEqual(seenJobIds, [
    "pushjob_p2_retry",
    "pushjob_p2_retry",
    "pushjob_p2_retry",
    "pushjob_p2_retry",
  ]);
  assert.deepEqual(seenIdemKeys, [
    capturedIdemKey,
    capturedIdemKey,
    capturedIdemKey,
    capturedIdemKey,
  ]);
  assert.ok(seenWaitMs.every((w) => typeof w === "number" && w > 0 && w <= 8000));

  // 2d. Non-unsupported start error ("Host lease busy") does NOT fall back to hubPushRpc
  let legacyCallsD = 0;
  const harnessD = createClientPushHarness((async (contract) => {
    if (contract.name === hubPushStartRpc.name) {
      throw Error("Host lease busy");
    }
    if (contract.name === contracts.hubPushRpc.name) {
      legacyCallsD += 1;
      return makeSuccessPushOutput("srv_1");
    }
    return {};
  }) as Rpc);
  const resD = await harnessD.pushHost("srv_1", false, true);
  assert.equal(resD.ok, false);
  assert.equal(legacyCallsD, 0);
});

test("P3 removeHost cancels in-flight async push job, holds slot until settled, prevents store writes, and disposes host client", async () => {
  const f = createServerFixture({
    serverId: "srv_cancel",
    pausePush: true,
    returnOverrideMeta: {
      r1: { source: "explicit", override: { provider: "codex", model: "gpt-5.2" } },
    },
  });
  try {
    const started = await f.hub.startPushHost(f.mockPaseo, {
      targetServerId: "srv_cancel",
      clientInstanceId: "client_a",
      idempotencyKey: "idem_cancel_1",
    });
    assert.equal(started.status, "running");

    await f.waitForPushInFlight();

    const longPollStartedAt = Date.now();
    const longPollPromise = f.hub.getPushHostStatus(f.mockPaseo, {
      targetServerId: "srv_cancel",
      clientInstanceId: "client_a",
      jobId: started.jobId,
      waitMs: 5000,
    });

    await f.hub.removeHost(f.mockPaseo, {
      registrationId: "reg_srv_cancel",
      serverId: "srv_cancel",
    });

    const pollStatus = await longPollPromise;
    assert.equal(pollStatus.found, true);
    assert.equal(pollStatus.status, "cancelled");
    assert.ok(Date.now() - longPollStartedAt < 2000, "long-poll must wake promptly on cancel");

    // Slot must remain occupied until underlying pushHost settles
    await assert.rejects(
      f.hub.startPushHost(f.mockPaseo, {
        targetServerId: "srv_cancel",
        clientInstanceId: "client_a",
        idempotencyKey: "idem_cancel_2",
      }),
      /Host lease busy/,
    );

    f.releasePush();
    await f.hub.flushPushJobs();

    const finalStatus = await f.hub.getPushHostStatus(f.mockPaseo, {
      targetServerId: "srv_cancel",
      clientInstanceId: "client_a",
      jobId: started.jobId,
    });
    assert.equal(finalStatus.found, true);
    assert.equal(finalStatus.status, "cancelled");
    assert.equal(finalStatus.result, undefined);
    assert.equal(
      f.store.list().some((r) => r.serverId === "srv_cancel"),
      false,
    );
    assert.equal(f.overrideStore.get("srv_cancel"), null);
    assert.equal(f.counters().disposedClients, 1);
  } finally {
    f.releasePush();
    f.hub.dispose();
  }
});

test("P4 idempotency dedupes same client+key, rejects keyless overlap, and isolates different clients", async () => {
  const f = createServerFixture({ serverId: "srv_p4", pausePush: true });
  try {
    const first = await f.hub.startPushHost(f.mockPaseo, {
      targetServerId: "srv_p4",
      clientInstanceId: "client_a",
      idempotencyKey: "idem_p4_1",
    });
    await f.waitForPushInFlight();

    // Same (targetServerId, clientInstanceId, idempotencyKey) returns same jobId without starting a second push
    const deduped = await f.hub.startPushHost(f.mockPaseo, {
      targetServerId: "srv_p4",
      clientInstanceId: "client_a",
      idempotencyKey: "idem_p4_1",
    });
    assert.equal(deduped.jobId, first.jobId);

    // Keyless start while an active keyed job is running MUST NOT hijack it
    await assert.rejects(
      f.hub.startPushHost(f.mockPaseo, {
        targetServerId: "srv_p4",
        clientInstanceId: "client_a",
      }),
      /Host lease busy/,
    );

    // Different client MUST NOT adopt client_a's job (with or without matching idempotencyKey)
    await assert.rejects(
      f.hub.startPushHost(f.mockPaseo, {
        targetServerId: "srv_p4",
        clientInstanceId: "client_b",
        idempotencyKey: "idem_p4_1",
      }),
      /Host lease busy/,
    );

    // Different client MUST NOT read client_a's job status; keyless lookup also returns found:false
    assert.deepEqual(
      await f.hub.getPushHostStatus(f.mockPaseo, {
        targetServerId: "srv_p4",
        clientInstanceId: "client_b",
        jobId: first.jobId,
      }),
      { found: false, targetServerId: "srv_p4" },
    );
    assert.deepEqual(
      await f.hub.getPushHostStatus(f.mockPaseo, {
        targetServerId: "srv_p4",
        clientInstanceId: "client_b",
        idempotencyKey: "idem_p4_1",
      }),
      { found: false, targetServerId: "srv_p4" },
    );
    assert.deepEqual(
      await f.hub.getPushHostStatus(f.mockPaseo, {
        targetServerId: "srv_p4",
        clientInstanceId: "client_a",
      }),
      { found: false, targetServerId: "srv_p4" },
    );

    f.releasePush();
    await f.hub.flushPushJobs();
    assert.equal(f.counters().terminalCreates, 1);

    // After completion, client_a gets succeeded result; client_b still gets found:false
    const doneA = await f.hub.getPushHostStatus(f.mockPaseo, {
      targetServerId: "srv_p4",
      clientInstanceId: "client_a",
      jobId: first.jobId,
    });
    assert.equal(doneA.found, true);
    assert.equal(doneA.status, "succeeded");
    assert.equal(doneA.result?.observation.status, "applied");

    const doneB = await f.hub.getPushHostStatus(f.mockPaseo, {
      targetServerId: "srv_p4",
      clientInstanceId: "client_b",
      jobId: first.jobId,
    });
    assert.equal(doneB.found, false);
    assert.equal((doneB as Record<string, unknown>).result, undefined);

    // Lens B #1: Post-completion replay with same idempotencyKey returns same jobId and triggers ZERO new executions after settling
    const dedupedAfterDone = await f.hub.startPushHost(f.mockPaseo, {
      targetServerId: "srv_p4",
      clientInstanceId: "client_a",
      idempotencyKey: "idem_p4_1",
    });
    await f.hub.flushPushJobs();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(dedupedAfterDone.jobId, first.jobId);
    assert.equal(dedupedAfterDone.status, "succeeded");
    assert.equal(f.counters().terminalCreates, 1);
  } finally {
    f.releasePush();
    f.hub.dispose();
  }
});

test("P5 waitMs long-poll honors cap tightly, wakes promptly on completion, and hub.dispose() calls clearTimeout on pending wait timer", async () => {
  const f = createServerFixture({ serverId: "srv_p5", pausePush: true });
  try {
    const job1 = await f.hub.startPushHost(f.mockPaseo, {
      targetServerId: "srv_p5",
      clientInstanceId: "client_a",
      idempotencyKey: "idem_p5_1",
    });
    await f.waitForPushInFlight();

    // Lens B #1: Both lower (>= 30ms) and upper (< 200ms) bounds for waitMs: 50
    const t0 = Date.now();
    const keepAlive = setTimeout(() => {}, 1000);
    let stillRunning;
    try {
      stillRunning = await f.hub.getPushHostStatus(f.mockPaseo, {
        targetServerId: "srv_p5",
        clientInstanceId: "client_a",
        jobId: job1.jobId,
        waitMs: 50,
      });
    } finally {
      clearTimeout(keepAlive);
    }
    const elapsedShort = Date.now() - t0;
    assert.equal(stillRunning.found, true);
    assert.equal(stillRunning.status, "running");
    assert.ok(
      elapsedShort >= 30 && elapsedShort < 200,
      `expected waitMs: 50 to return in [30ms, 200ms), got ${elapsedShort}ms`,
    );

    // 2. Long waitMs wakes immediately upon completion
    const t1 = Date.now();
    const waitComplete = f.hub.getPushHostStatus(f.mockPaseo, {
      targetServerId: "srv_p5",
      clientInstanceId: "client_a",
      jobId: job1.jobId,
      waitMs: 5000,
    });
    setTimeout(() => f.releasePush(), 20);
    const finished = await waitComplete;
    assert.equal(finished.found, true);
    assert.equal(finished.status, "succeeded");
    assert.ok(Date.now() - t1 < 500, "long-poll must wake immediately on completion");
    await f.hub.flushPushJobs();

    // Lens B #3: Spy setTimeout/clearTimeout to prove hub.dispose() clears the exact 8000ms wait timer
    f.armPauseGate();
    const job2 = await f.hub.startPushHost(f.mockPaseo, {
      targetServerId: "srv_p5",
      clientInstanceId: "client_a",
      idempotencyKey: "idem_p5_2",
    });
    await f.waitForPushInFlight();

    const origSetTimeout = globalThis.setTimeout;
    const origClearTimeout = globalThis.clearTimeout;
    const longPollTimers: ReturnType<typeof setTimeout>[] = [];
    const clearedTimers = new Set<unknown>();
    globalThis.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
      const handle = origSetTimeout(handler as (...a: unknown[]) => void, timeout, ...args);
      if (timeout === 8000) longPollTimers.push(handle);
      return handle;
    }) as typeof setTimeout;
    globalThis.clearTimeout = ((handle?: ReturnType<typeof setTimeout>) => {
      clearedTimers.add(handle);
      return origClearTimeout(handle);
    }) as typeof clearTimeout;

    let disposedRes;
    const t2 = Date.now();
    try {
      const waitDispose = f.hub.getPushHostStatus(f.mockPaseo, {
        targetServerId: "srv_p5",
        clientInstanceId: "client_a",
        jobId: job2.jobId,
        waitMs: 8000,
      });
      origSetTimeout(() => f.hub.dispose(), 20);
      disposedRes = await waitDispose;
    } finally {
      globalThis.setTimeout = origSetTimeout;
      globalThis.clearTimeout = origClearTimeout;
    }
    assert.equal(disposedRes.found, false);
    assert.ok(Date.now() - t2 < 500, "dispose() must immediately wake active long-pollers");
    assert.equal(longPollTimers.length, 1);
    assert.equal(clearedTimers.has(longPollTimers[0]), true, "dispose() must invoke clearTimeout on wait timer");

    const afterDispose = await f.hub.getPushHostStatus(f.mockPaseo, {
      targetServerId: "srv_p5",
      clientInstanceId: "client_a",
      jobId: job2.jobId,
    });
    assert.equal(afterDispose.found, false);
  } finally {
    f.releasePush();
    f.hub.dispose();
  }
});

test("P6 post-push inspect reuses pre-push cachedCatalog with intact models without re-running provider discovery", async () => {
  const f = createServerFixture({
    serverId: "srv_p6",
    pausePush: false,
    returnOverrideMeta: {
      r1: { source: "explicit", override: { provider: "codex", model: "gpt-5.2" } },
    },
  });
  try {
    const started = await f.hub.startPushHost(f.mockPaseo, {
      targetServerId: "srv_p6",
      clientInstanceId: "client_a",
      idempotencyKey: "idem_p6_1",
      profileOverrides: {
        r1: { provider: "codex", model: "gpt-5.2" },
      },
    });
    const settled = await f.hub.getPushHostStatus(f.mockPaseo, {
      targetServerId: "srv_p6",
      clientInstanceId: "client_a",
      jobId: started.jobId,
      waitMs: 5000,
    });
    assert.equal(settled.found, true);
    assert.equal(settled.status, "succeeded");
    assert.ok(settled.result?.inspection, "post-push inspection must be present");
    assert.equal(settled.result?.inspection?.skillMounted, true);
    assert.equal(settled.result?.inspection?.roleStatuses[0]?.installed, true);
    assert.equal(settled.result?.inspection?.roleStatuses[0]?.overrideSource, "explicit");
    // Lens B #4: Cached catalog preserves full pre-push model entries (non-empty and deepEqual)
    assert.deepEqual(settled.result?.inspection?.catalog?.codex, [
      { id: "gpt-5.4", thinkingOptions: [] },
      { id: "gpt-5.2", thinkingOptions: [] },
    ]);

    const c = f.counters();
    assert.equal(c.snapshotCount, 1);
    assert.equal(c.listAvailableCount, 0);
    assert.equal(c.listModelsCount, 0);
    assert.equal(c.configGetCount, 2);
    assert.equal(c.disposedClients, 1);
  } finally {
    f.hub.dispose();
  }
});

test("Lens A #1/#2/#9: exact unsupported-RPC matching, partial jobId no-double-push, and malformed status error cap", async () => {
  // Exact Paseo runtime error DOES fall back
  let legacyPaseo = 0;
  const hPaseo = createClientPushHarness((async (contract, input) => {
    if (contract.name === hubPushStartRpc.name) {
      throw Error("Plugin paseo-fleet does not contribute RPC paseoshared.hub.push.start");
    }
    if (contract.name === contracts.hubPushRpc.name) {
      legacyPaseo += 1;
      return makeSuccessPushOutput((input as { targetServerId: string }).targetServerId);
    }
    return {};
  }) as Rpc);
  assert.equal((await hPaseo.pushHost("srv_1", false, true)).ok, true);
  assert.equal(legacyPaseo, 1);

  // Generic "Target host not found" MUST NOT fall back to hubPushRpc
  let legacyNotFound = 0;
  const hNotFound = createClientPushHarness((async (contract) => {
    if (contract.name === hubPushStartRpc.name) {
      throw Error("Target host not found");
    }
    if (contract.name === contracts.hubPushRpc.name) {
      legacyNotFound += 1;
      return makeSuccessPushOutput("srv_1");
    }
    return {};
  }) as Rpc);
  assert.equal((await hNotFound.pushHost("srv_1", false, true)).ok, false);
  assert.equal(legacyNotFound, 0);

  // Partial start output { jobId: "j1" } without startedAt MUST NOT double-push; polls j1 instead
  let legacyPartial = 0;
  const polledIds: Array<string | undefined> = [];
  const hPartial = createClientPushHarness((async (contract, input) => {
    if (contract.name === hubPushStartRpc.name) {
      return { jobId: "pushjob_partial_1" };
    }
    if (contract.name === hubPushStatusRpc.name) {
      polledIds.push((input as { jobId?: string }).jobId);
      return {
        found: true,
        jobId: "pushjob_partial_1",
        targetServerId: "srv_1",
        status: "succeeded",
        result: makeSuccessPushOutput("srv_1"),
      };
    }
    if (contract.name === contracts.hubPushRpc.name) {
      legacyPartial += 1;
      return makeSuccessPushOutput("srv_1");
    }
    return {};
  }) as Rpc);
  assert.equal((await hPartial.pushHost("srv_1", false, true)).ok, true);
  assert.equal(legacyPartial, 0);
  assert.deepEqual(polledIds, ["pushjob_partial_1"]);

  // Lens A #9: Repeated malformed status responses ({ found: true, targetServerId }) hit the 6-error cap
  let malformedPolls = 0;
  const hMalformed = createClientPushHarness((async (contract) => {
    if (contract.name === hubPushStartRpc.name) {
      return {
        jobId: "pushjob_malformed",
        targetServerId: "srv_1",
        status: "running",
        startedAt: "2026-12-14T00:00:00Z",
      };
    }
    if (contract.name === hubPushStatusRpc.name) {
      malformedPolls += 1;
      return { found: true, targetServerId: "srv_1" };
    }
    return {};
  }) as Rpc);
  assert.equal((await hMalformed.pushHost("srv_1", false, true)).ok, false);
  assert.equal(malformedPolls, 6);
});

test("Lens A #3/#7/#8: Hub switch aborts fallback/error reporting, removing last host stops poll, and deadline clamps/rejects late result", async () => {
  // Lens A #3: Switch Hub while hubPushStartRpc is pending -> NO fallback call and NO error/toast leak
  let releaseStart: (() => void) | null = null;
  let legacyAfterSwitch = 0;
  const rpcHubA = (async (contract) => {
    if (contract.name === hubPushStartRpc.name) {
      await new Promise<void>((resolve) => {
        releaseStart = resolve;
      });
      throw Error("Plugin paseo-fleet does not contribute RPC paseoshared.hub.push.start");
    }
    if (contract.name === contracts.hubPushRpc.name) {
      legacyAfterSwitch += 1;
      return makeSuccessPushOutput("srv_1");
    }
    return {};
  }) as Rpc;
  const hSwitch = createClientPushHarness(rpcHubA);
  const pSwitch = hSwitch.pushHost("srv_1", false, false);
  hSwitch.activeRpcRef.current = (async () => ({})) as Rpc;
  (releaseStart as (() => void) | null)?.();
  const rSwitch = await pSwitch;
  assert.equal(rSwitch.ok, false);
  assert.equal(legacyAfterSwitch, 0);
  assert.equal(hSwitch.getToasts().length, 0);
  assert.equal(Object.keys(hSwitch.getNotes()).length, 0);

  // Lens A #7: Removing the LAST listed host (hubHostsRef becomes []) aborts polling & does not repopulate cache
  let pollsAfterLastRemove = 0;
  let harnessLastRef: ReturnType<typeof createClientPushHarness> | null = null;
  const hLast = createClientPushHarness((async (contract) => {
    if (contract.name === hubPushStartRpc.name) {
      return {
        jobId: "pushjob_last",
        targetServerId: "srv_1",
        status: "running",
        startedAt: "2026-12-14T00:00:00Z",
      };
    }
    if (contract.name === hubPushStatusRpc.name) {
      pollsAfterLastRemove += 1;
      if (harnessLastRef) harnessLastRef.hubHostsRef.current = [];
      return {
        found: true,
        jobId: "pushjob_last",
        targetServerId: "srv_1",
        status: "succeeded",
        result: makeSuccessPushOutput("srv_1"),
      };
    }
    return {};
  }) as Rpc);
  harnessLastRef = hLast;
  const rLast = await hLast.pushHost("srv_1", false, true);
  assert.equal(rLast.ok, false);
  assert.equal(pollsAfterLastRemove, 1);
  assert.equal(hLast.getCache().srv_1, undefined);

  // Lens A #8: End-to-end 240s deadline rejects late result when clock advances past deadline during status poll
  const origDateNow = Date.now;
  let fakeNow = 1_700_000_000_000;
  Date.now = () => fakeNow;
  let observedWaitMs = -1;
  try {
    const hDeadline = createClientPushHarness((async (contract, input) => {
      if (contract.name === hubPushStartRpc.name) {
        fakeNow += 238_000;
        return {
          jobId: "pushjob_deadline",
          targetServerId: "srv_1",
          status: "running",
          startedAt: "2026-12-14T00:00:00Z",
        };
      }
      if (contract.name === hubPushStatusRpc.name) {
        observedWaitMs = (input as { waitMs?: number }).waitMs ?? -1;
        fakeNow += 5_000;
        return {
          found: true,
          jobId: "pushjob_deadline",
          targetServerId: "srv_1",
          status: "succeeded",
          result: makeSuccessPushOutput("srv_1"),
        };
      }
      return {};
    }) as Rpc);
    const rDeadline = await hDeadline.pushHost("srv_1", false, true);
    assert.equal(observedWaitMs, 2000);
    assert.equal(rDeadline.ok, false);
    assert.equal(hDeadline.getCache().srv_1, undefined);
  } finally {
    Date.now = origDateNow;
  }
});

test("Lens A #4/#5/#6: registration-only removeHost fallback, pre-microtask cancel skips push, and dispose blocks unwinding writes", async () => {
  // Lens A #4: registration-only removeHost when hosts.list() throws still cancels job via registrationToServerId map
  const f4 = createServerFixture({ serverId: "srv_regmap", pausePush: true });
  try {
    await f4.hub.listHosts(f4.mockPaseo, { refreshSnapshot: false });
    const started = await f4.hub.startPushHost(f4.mockPaseo, {
      targetServerId: "srv_regmap",
      clientInstanceId: "client_a",
      idempotencyKey: "idem_regmap",
    });
    await f4.waitForPushInFlight();
    f4.mockPaseo.hosts!.list = async () => {
      throw Error("relay list unavailable");
    };
    await f4.hub.removeHost(f4.mockPaseo, { registrationId: "reg_srv_regmap" });
    const st = await f4.hub.getPushHostStatus(f4.mockPaseo, {
      targetServerId: "srv_regmap",
      clientInstanceId: "client_a",
      jobId: started.jobId,
    });
    assert.equal(st.found, true);
    assert.equal(st.status, "cancelled");
    f4.releasePush();
    await f4.hub.flushPushJobs();
    assert.equal(f4.store.list().some((r) => r.serverId === "srv_regmap"), false);
  } finally {
    f4.releasePush();
    f4.hub.dispose();
  }

  // Lens A #5: Cancel before queued microtask runs prevents runPush from executing against re-added host
  const f5 = createServerFixture({ serverId: "srv_micro", pausePush: false });
  try {
    const started = await f5.hub.startPushHost(f5.mockPaseo, {
      targetServerId: "srv_micro",
      clientInstanceId: "client_a",
      idempotencyKey: "idem_micro",
    });
    await f5.hub.removeHost(f5.mockPaseo, {
      registrationId: "reg_srv_micro",
      serverId: "srv_micro",
    });
    await f5.hub.flushPushJobs();
    assert.equal(f5.counters().terminalCreates, 0);
    const st = await f5.hub.getPushHostStatus(f5.mockPaseo, {
      targetServerId: "srv_micro",
      clientInstanceId: "client_a",
      jobId: started.jobId,
    });
    assert.equal(st.found, true);
    assert.equal(st.status, "cancelled");
  } finally {
    f5.hub.dispose();
  }

  // Lens A #6: Unwinding push after hub.dispose() cannot write to store or overrideStore
  const f6 = createServerFixture({
    serverId: "srv_disp",
    pausePush: true,
    returnOverrideMeta: {
      r1: { source: "explicit", override: { provider: "codex", model: "gpt-5.2" } },
    },
  });
  try {
    await f6.hub.startPushHost(f6.mockPaseo, {
      targetServerId: "srv_disp",
      clientInstanceId: "client_a",
      idempotencyKey: "idem_disp",
    });
    await f6.waitForPushInFlight();
    f6.hub.dispose();
    f6.releasePush();
    await f6.hub.flushPushJobs();
    assert.equal(f6.store.list().some((r) => r.serverId === "srv_disp"), false);
    assert.equal(f6.overrideStore.get("srv_disp"), null);
    assert.equal(f6.counters().disposedClients, 1);
  } finally {
    f6.releasePush();
    f6.hub.dispose();
  }
});

test("Final surgical fixes (A#1/#2): narrow unsupported-RPC regex and exact Zod v4 parseAsync start classification", async () => {
  // A#1: "Unknown RPC transport error" MUST NOT trigger legacy hubPushRpc fallback
  let legacyTransport = 0;
  const hTransport = createClientPushHarness((async (contract) => {
    if (contract.name === hubPushStartRpc.name) {
      throw Error("Unknown RPC transport error");
    }
    if (contract.name === contracts.hubPushRpc.name) {
      legacyTransport += 1;
      return makeSuccessPushOutput("srv_1");
    }
    return {};
  }) as Rpc);
  assert.equal((await hTransport.pushHost("srv_1", false, true)).ok, false);
  assert.equal(legacyTransport, 0);

  // A#2: Real HubPushStartOutputSchema.parseAsync(...) classification (matching SDK rpc.js)
  const runZodCase = async (rawStart: unknown) => {
    let legacyCalls = 0;
    const h = createClientPushHarness((async (contract, input) => {
      if (contract.name === hubPushStartRpc.name) {
        return HubPushStartOutputSchema.parseAsync(rawStart);
      }
      if (contract.name === contracts.hubPushRpc.name) {
        legacyCalls += 1;
        return makeSuccessPushOutput((input as { targetServerId: string }).targetServerId);
      }
      return {};
    }) as Rpc);
    const res = await h.pushHost("srv_1", false, true);
    return { ok: res.ok, legacyCalls };
  };
  assert.deepEqual(await runZodCase(null), { ok: true, legacyCalls: 1 });
  assert.deepEqual(await runZodCase({}), { ok: true, legacyCalls: 1 });
  assert.deepEqual(
    await runZodCase({
      jobId: "job/1",
      targetServerId: "srv_1",
      status: "running",
      startedAt: "2026-12-14T00:00:00Z",
    }),
    { ok: false, legacyCalls: 0 },
  );
  assert.deepEqual(await runZodCase({ jobId: "pushjob_1" }), { ok: false, legacyCalls: 0 });
});

test("Final surgical fixes (A#5/#7): deadline race interrupts hung poll/fallback and 201-job eviction protects queried job", async () => {
  // A#5a: Hung status RPC is interrupted at deadline and releases busy token
  const tHang = Date.now();
  const hHung = createClientPushHarness(
    (async (contract) => {
      if (contract.name === hubPushStartRpc.name) {
        return {
          jobId: "pushjob_hung",
          targetServerId: "srv_1",
          status: "running",
          startedAt: "2026-12-14T00:00:00Z",
        };
      }
      if (contract.name === hubPushStatusRpc.name) {
        return new Promise(() => {});
      }
      return {};
    }) as Rpc,
    { pushDeadlineMs: 80 },
  );
  const keepAlive = setTimeout(() => {}, 500);
  let hungRes;
  try {
    hungRes = await hHung.pushHost("srv_1", false, true);
  } finally {
    clearTimeout(keepAlive);
  }
  assert.equal(hungRes.ok, false);
  assert.ok(Date.now() - tHang < 500, "hung status RPC must be interrupted at deadline");
  assert.deepEqual(hHung.getBusyTokens(), {});

  // A#5b: Unsupported start error arriving past deadline MUST NOT launch legacy hubPushRpc
  let legacyExpired = 0;
  const hExpired = createClientPushHarness(
    (async (contract) => {
      if (contract.name === hubPushStartRpc.name) {
        await new Promise((r) => setTimeout(r, 40));
        throw Error("Plugin paseo-fleet does not contribute RPC paseoshared.hub.push.start");
      }
      if (contract.name === contracts.hubPushRpc.name) {
        legacyExpired += 1;
        return makeSuccessPushOutput("srv_1");
      }
      return {};
    }) as Rpc,
    { pushDeadlineMs: 15 },
  );
  assert.equal((await hExpired.pushHost("srv_1", false, true)).ok, false);
  assert.equal(legacyExpired, 0);

  // A#7: 201 jobs on distinct hosts -> completing 1st job must NOT be evicted before its status read or idempotent retry
  const mgr = new PushJobManager();
  const resolvers: Array<() => void> = [];
  let job0Runs = 0;
  try {
    let firstJobId = "";
    for (let i = 0; i < 201; i++) {
      const sid = `srv_cap_${i}`;
      const started = mgr.start(
        { targetServerId: sid, clientInstanceId: "client_cap", idempotencyKey: `idem_cap_${i}` },
        async () => {
          if (i === 0) job0Runs += 1;
          await new Promise<void>((resolve) => {
            resolvers[i] = resolve;
          });
          return makeSuccessPushOutput(sid);
        },
        () => 0,
      );
      if (i === 0) firstJobId = started.jobId;
    }
    await new Promise((r) => setTimeout(r, 15));
    resolvers[0]?.();
    await new Promise((r) => setTimeout(r, 15));

    const firstStatus = await mgr.getStatus({
      targetServerId: "srv_cap_0",
      clientInstanceId: "client_cap",
      jobId: firstJobId,
    });
    assert.equal(firstStatus.found, true);
    assert.equal(firstStatus.status, "succeeded");

    const retryStart = mgr.start(
      { targetServerId: "srv_cap_0", clientInstanceId: "client_cap", idempotencyKey: "idem_cap_0" },
      async () => {
        job0Runs += 1;
        return makeSuccessPushOutput("srv_cap_0");
      },
      () => 0,
    );
    assert.equal(retryStart.jobId, firstJobId);
    assert.equal(retryStart.status, "succeeded");
    assert.equal(job0Runs, 1);
  } finally {
    for (const r of resolvers) r?.();
    mgr.dispose();
  }
});

test("Round 2 Lens A fixes (#3/#4): Unsupported client RPC falls back, and hung start / slow legacy fallback obey deadline", async () => {
  // #4: Repo's own "Unsupported client RPC: paseoshared.hub.push.start" triggers legacy fallback
  let legacyUnsupportedClient = 0;
  const hUnsupportedClient = createClientPushHarness((async (contract, input) => {
    if (contract.name === hubPushStartRpc.name) {
      throw Error("Unsupported client RPC: paseoshared.hub.push.start");
    }
    if (contract.name === contracts.hubPushRpc.name) {
      legacyUnsupportedClient += 1;
      return makeSuccessPushOutput((input as { targetServerId: string }).targetServerId);
    }
    return {};
  }) as Rpc);
  assert.equal((await hUnsupportedClient.pushHost("srv_1", false, true)).ok, true);
  assert.equal(legacyUnsupportedClient, 1);

  // #3a: Hung hubPushStartRpc is interrupted at deadline and releases busy token without fallback
  let legacyOnHungStart = 0;
  const tStartHang = Date.now();
  const hHungStart = createClientPushHarness(
    (async (contract) => {
      if (contract.name === hubPushStartRpc.name) {
        return new Promise(() => {});
      }
      if (contract.name === contracts.hubPushRpc.name) {
        legacyOnHungStart += 1;
        return makeSuccessPushOutput("srv_1");
      }
      return {};
    }) as Rpc,
    { pushDeadlineMs: 70 },
  );
  const keepAliveStart = setTimeout(() => {}, 500);
  let startHangRes;
  try {
    startHangRes = await hHungStart.pushHost("srv_1", false, true);
  } finally {
    clearTimeout(keepAliveStart);
  }
  assert.equal(startHangRes.ok, false);
  assert.equal(legacyOnHungStart, 0);
  assert.ok(Date.now() - tStartHang < 400, "hung start RPC must be bounded by deadline");
  assert.deepEqual(hHungStart.getBusyTokens(), {});

  // #3b: Shared 200ms start+fallback deadline (start 120ms + fallback 120ms = 240ms > 200ms -> times out at ~200ms)
  let sharedFallbackCalls = 0;
  const tSharedDeadline = Date.now();
  const hSharedDeadline = createClientPushHarness(
    (async (contract) => {
      if (contract.name === hubPushStartRpc.name) {
        await new Promise((r) => setTimeout(r, 120));
        throw Error("Unsupported client RPC: paseoshared.hub.push.start");
      }
      if (contract.name === contracts.hubPushRpc.name) {
        sharedFallbackCalls += 1;
        await new Promise((r) => setTimeout(r, 120));
        return makeSuccessPushOutput("srv_1");
      }
      return {};
    }) as Rpc,
    { pushDeadlineMs: 200 },
  );
  const keepAliveFallback = setTimeout(() => {}, 500);
  let sharedDeadlineRes;
  try {
    sharedDeadlineRes = await hSharedDeadline.pushHost("srv_1", false, true);
  } finally {
    clearTimeout(keepAliveFallback);
  }
  const sharedElapsed = Date.now() - tSharedDeadline;
  assert.equal(sharedDeadlineRes.ok, false);
  assert.equal(sharedFallbackCalls, 1);
  assert.ok(
    sharedElapsed < 235,
    `fallback must share remaining ~80ms budget of 200ms deadline, elapsed ${sharedElapsed}ms`,
  );
  assert.deepEqual(hSharedDeadline.getBusyTokens(), {});
});

test("Round 2 Lens A fixes (#1/#2): concurrent waiter survives 201-job capacity pruning, and TTL expiry (>10m) always expires", async () => {
  // #2: 201 jobs, caller long-polling job A; A settles synchronously on tick 1 BEFORE A's waiter resumes on tick 2,
  // while getStatus(job B) runs pruneCapacity(job B) at the exact moment A.settled===true && A.pendingWaiters===1
  const mgr = new PushJobManager();
  const finishJobs: Array<() => void> = [];
  let jobARuns = 0;
  try {
    let jobAId = "";
    let jobBId = "";
    for (let i = 0; i < 201; i++) {
      const sid = `srv_wait_${i}`;
      const started = mgr.start(
        { targetServerId: sid, clientInstanceId: "client_w", idempotencyKey: `idem_w_${i}` },
        () => {
          if (i === 0) jobARuns += 1;
          return new Promise((resolve) => {
            finishJobs[i] = () => resolve(makeSuccessPushOutput(sid));
          });
        },
        () => 0,
      );
      if (i === 0) jobAId = started.jobId;
      if (i === 1) jobBId = started.jobId;
    }
    await new Promise((r) => setTimeout(r, 15));

    const waiterPromise = mgr.getStatus({
      targetServerId: "srv_wait_0",
      clientInstanceId: "client_w",
      jobId: jobAId,
      waitMs: 5000,
    });
    // Resolve A's runPush promise directly -> tick 1 runs executeJob.finally (settled=true, wakeJobWaiters),
    // THEN this continuation runs BEFORE tick 2 resumes waiterPromise (so A.settled===true && A.pendingWaiters===1).
    finishJobs[0]?.();
    await Promise.resolve();
    const statusBPromise = mgr.getStatus({
      targetServerId: "srv_wait_1",
      clientInstanceId: "client_w",
      jobId: jobBId,
    });
    assert.equal((await statusBPromise).found, true);

    const statusA = await waiterPromise;
    assert.equal(statusA.found, true);
    assert.equal(statusA.status, "succeeded");

    const retryA = mgr.start(
      { targetServerId: "srv_wait_0", clientInstanceId: "client_w", idempotencyKey: "idem_w_0" },
      async () => {
        jobARuns += 1;
        return makeSuccessPushOutput("srv_wait_0");
      },
      () => 0,
    );
    assert.equal(retryA.jobId, jobAId);
    assert.equal(retryA.status, "succeeded");
    assert.equal(jobARuns, 1);
  } finally {
    for (const finish of finishJobs) finish?.();
    mgr.dispose();
  }

  // #1: TTL expiry (>10m) expires on direct start() WITHOUT calling getStatus() first, AND on getStatus()
  const origNow = Date.now;
  let fakeNow = 1_700_000_000_000;
  Date.now = () => fakeNow;
  const ttlMgr = new PushJobManager();
  try {
    let directRunCount = 0;
    const directFirst = ttlMgr.start(
      { targetServerId: "srv_ttl_start", clientInstanceId: "client_t", idempotencyKey: "idem_ttl_start" },
      async () => {
        directRunCount += 1;
        return makeSuccessPushOutput("srv_ttl_start");
      },
      () => 0,
    );
    const statusFirst = ttlMgr.start(
      { targetServerId: "srv_ttl_status", clientInstanceId: "client_t", idempotencyKey: "idem_ttl_status" },
      async () => makeSuccessPushOutput("srv_ttl_status"),
      () => 0,
    );
    await ttlMgr.flush();
    assert.equal(directRunCount, 1);

    fakeNow += 10 * 60_000 + 1_000;

    // Direct start() without prior getStatus() must NOT reuse expired job
    const directFresh = ttlMgr.start(
      { targetServerId: "srv_ttl_start", clientInstanceId: "client_t", idempotencyKey: "idem_ttl_start" },
      async () => {
        directRunCount += 1;
        return makeSuccessPushOutput("srv_ttl_start");
      },
      () => 0,
    );
    assert.notEqual(directFresh.jobId, directFirst.jobId);
    await ttlMgr.flush();
    assert.equal(directRunCount, 2);

    // Separate expired job queried via getStatus() returns found:false
    const expiredStatus = await ttlMgr.getStatus({
      targetServerId: "srv_ttl_status",
      clientInstanceId: "client_t",
      jobId: statusFirst.jobId,
    });
    assert.deepEqual(expiredStatus, { found: false, targetServerId: "srv_ttl_status" });
  } finally {
    ttlMgr.dispose();
    Date.now = origNow;
  }
});
