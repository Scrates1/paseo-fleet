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
} from "../shared/contracts-push.ts";
import { encodeFramedJson } from "../shared/frame-codec.ts";
import { PolicySchema } from "../shared/settings.ts";
import {
  EnrollmentLeaseCoordinator,
  HostOverrideStore,
  ObservationStore,
} from "../server/coordinator.ts";
import { HubManager } from "../server/hub-manager.ts";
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

function createClientPushHarness(rpcImpl: Rpc) {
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
  });

  return {
    pushHost,
    getCache: () => cache,
    getInspections: () => inspectionMap,
    getToasts: () => toasts,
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
      waitMs: 8000,
    }).success,
    true,
  );
  assert.equal(
    HubPushStatusInputSchema.safeParse({
      targetServerId: "srv_1",
      clientInstanceId: "client_1",
      waitMs: 8001,
    }).success,
    false,
  );
  assert.equal(
    HubPushStatusInputSchema.safeParse({
      targetServerId: "srv_1",
      clientInstanceId: "client_1",
      waitMs: -1,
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

test("P4 idempotency dedupes same client+key, allows same-client re-attach, and isolates different clients", async () => {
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

    // Same client without idempotencyKey re-attaches to its own running job
    const reattached = await f.hub.startPushHost(f.mockPaseo, {
      targetServerId: "srv_p4",
      clientInstanceId: "client_a",
    });
    assert.equal(reattached.jobId, first.jobId);

    // Different client MUST NOT adopt client_a's job (with or without matching idempotencyKey)
    await assert.rejects(
      f.hub.startPushHost(f.mockPaseo, {
        targetServerId: "srv_p4",
        clientInstanceId: "client_b",
        idempotencyKey: "idem_p4_1",
      }),
      /Host lease busy/,
    );
    await assert.rejects(
      f.hub.startPushHost(f.mockPaseo, {
        targetServerId: "srv_p4",
        clientInstanceId: "client_b",
      }),
      /Host lease busy/,
    );

    // Different client MUST NOT read client_a's job status by jobId, idempotencyKey, or re-attach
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
        clientInstanceId: "client_b",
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
    assert.equal(doneB.result, undefined);

    // Repeating start with same idempotencyKey after settlement still returns same jobId and runs pushHost only ONCE
    const dedupedAfterDone = await f.hub.startPushHost(f.mockPaseo, {
      targetServerId: "srv_p4",
      clientInstanceId: "client_a",
      idempotencyKey: "idem_p4_1",
    });
    assert.equal(dedupedAfterDone.jobId, first.jobId);
    assert.equal(dedupedAfterDone.status, "succeeded");
    assert.equal(f.counters().terminalCreates, 1);
  } finally {
    f.releasePush();
    f.hub.dispose();
  }
});

test("P5 waitMs long-poll honors cap, wakes promptly on completion, and hub.dispose() clears timers cleanly", async () => {
  const f = createServerFixture({ serverId: "srv_p5", pausePush: true });
  try {
    // 1. Short waitMs returns running within cap
    const job1 = await f.hub.startPushHost(f.mockPaseo, {
      targetServerId: "srv_p5",
      clientInstanceId: "client_a",
      idempotencyKey: "idem_p5_1",
    });
    await f.waitForPushInFlight();

    const t0 = Date.now();
    // PushJobManager timers are intentionally unref()'d so they never pin Node exit; keep test loop alive during waitMs check.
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
    assert.equal(stillRunning.found, true);
    assert.equal(stillRunning.status, "running");
    assert.ok(Date.now() - t0 < 1000);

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
    assert.ok(Date.now() - t1 < 1500, "long-poll must wake immediately on completion");
    await f.hub.flushPushJobs();

    // 3. hub.dispose() wakes active long-poll immediately and subsequent status returns found:false
    f.armPauseGate();
    const job2 = await f.hub.startPushHost(f.mockPaseo, {
      targetServerId: "srv_p5",
      clientInstanceId: "client_a",
      idempotencyKey: "idem_p5_2",
    });
    await f.waitForPushInFlight();

    const t2 = Date.now();
    const waitDispose = f.hub.getPushHostStatus(f.mockPaseo, {
      targetServerId: "srv_p5",
      clientInstanceId: "client_a",
      jobId: job2.jobId,
      waitMs: 8000,
    });
    setTimeout(() => f.hub.dispose(), 20);
    const disposedRes = await waitDispose;
    assert.equal(disposedRes.found, false);
    assert.ok(Date.now() - t2 < 1500, "dispose() must immediately wake active long-pollers");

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

test("P6 post-push inspect reuses pre-push cachedCatalog without re-running provider discovery and still enriches overrideSource", async () => {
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
    assert.ok(Array.isArray(settled.result?.inspection?.catalog?.codex));

    const c = f.counters();
    // Pre-push inspect calls snapshot once; post-push inspect reuses cachedCatalog (0 extra provider discovery calls)
    assert.equal(c.snapshotCount, 1);
    assert.equal(c.listAvailableCount, 0);
    assert.equal(c.listModelsCount, 0);
    // config.get runs twice: once pre-push, once post-push to verify updated roles/prompt
    assert.equal(c.configGetCount, 2);
    assert.equal(c.disposedClients, 1);
  } finally {
    f.hub.dispose();
  }
});
