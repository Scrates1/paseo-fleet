import test from "node:test";
import assert from "node:assert/strict";
import "./setup.ts";
import { encodeFramedJson } from "../shared/frame-codec.ts";

const { EnrollmentLeaseCoordinator, ObservationStore } = await import("../server/coordinator.ts");
const { inferModelFamily, inspectHostViaRpc, executeHubSnapshotPush, shouldRefreshTerminal } = await import("../shared/remote-ops.ts");

function pushFixture({
  active = true,
  project = true,
  fail = "",
  workspaceDirectory = "/var/tmp/paseo-test",
  payload = {
    status: "applied",
    digest: "d".repeat(64),
    server_id: "s",
    source_revision: "a".repeat(40),
  },
}: any = {}) {
  const calls = {
    kill: 0,
    archive: 0,
    open: [] as string[],
    create: [] as any[],
    written: [] as string[],
    records: [] as any[],
    release: 0,
  };
  const coordinator = new EnrollmentLeaseCoordinator();
  let requestId = "";
  let gotPush = false;
  const rpc = async (c: any, q: any) => {
    switch (c.name) {
      case "paseoshared.lease.claim": {
        const l = coordinator.claim(q);
        if (l.granted) requestId = l.requestId!;
        return l;
      }
      case "paseoshared.lease.renew":
        return coordinator.renew(q);
      case "paseoshared.lease.release":
        calls.release++;
        return coordinator.release(q);
      case "paseoshared.observation.record":
        calls.records.push(q);
        return q;
    }
  };
  const handle = {
    id: "tmp",
    directory: workspaceDirectory,
    archive: async () => {
      calls.archive++;
      return { error: fail === "archive" ? "failure" : null };
    },
  };
  const terminal = {
    capture: async () => {
      if (fail === "capture") throw Error("capture");
      if (fail === "exit") return { lines: [] };
      if (!gotPush) return { lines: [`@@PASEO_PUSH_READY:${requestId}@@`] };
      return { lines: encodeFramedJson(requestId, payload) };
    },
    refresh: async () => (fail === "exit" ? false : true),
    write: async (s: string) => {
      calls.written.push(s);
      if (s.includes("@@PASEO_PUSH_END:")) gotPush = true;
      if (fail === "ack" && s.startsWith("ACK")) throw Error("ack");
      return s.length;
    },
    kill: async () => {
      calls.kill++;
    },
  };
  const api: any = {
    config: {
      get: async () => ({
        config: {
          appendSystemPrompt:
            "<!-- paseo-shared:start -->\n/var/tmp/paseo-test/.paseo/shared-config/releases/" +
            "a".repeat(64) +
            "/skills/paseo-auto-dev/SKILL.md\n<!-- paseo-shared:end -->",
          agentProfiles: [],
          token: "never retain",
        },
      }),
    },
    providers: {
      listAvailable: async () => ({ providers: [{ provider: "codex", available: true }] }),
      listModels: async () => ({ models: [{ id: "available", thinkingOptions: [{ id: "high" }] }] }),
    },
    workspaces: {
      list: async () => ({
        entries: active ? [{ id: "active", workspaceDirectory, archivingAt: null }] : [],
      }),
      create: async (q: any) => {
        calls.create.push(q);
        return handle;
      },
      open: async (p: string) => {
        calls.open.push(p);
        return handle;
      },
    },
    projects: {
      list: async () => ({
        projects: project ? [{ projectId: "p", projectRootPath: workspaceDirectory }] : [],
      }),
    },
    terminals: {
      create: async (q: any) => {
        calls.create.push(q);
        if (fail === "create") throw Error("create");
        return terminal;
      },
    },
  };
  return { api, rpc, calls, coordinator };
}

const pushInput = {
  targetServerId: "s",
  clientInstanceId: "c",
  compressedPayload: new Uint8Array([1, 2, 3, 4, 5]),
  sourceRevision: "a".repeat(40),
  readyAttempts: 2,
  pollAttempts: 2,
  sleep: async () => {},
};

test("native RPC inspection returns model override candidates and accepts available current override", async () => {
  const { api, coordinator } = pushFixture();
  try {
    const profiles = [{ id: "role", provider: "codex", model: "missing", thinkingOptionId: "high" }] as any;
    let r = await inspectHostViaRpc(api, profiles);
    assert.equal(r.blockers[0].code, "MODEL_OVERRIDE_REQUIRED");
    assert.equal(r.blockers[0].candidates[0].id, "available");
    assert.equal(r.paseoHome, "/var/tmp/paseo-test/.paseo");
    assert.ok(!JSON.stringify(r).includes("never retain"));
    api.config.get = async () => ({
      config: { agentProfiles: [{ id: "role", provider: "codex", model: "available", thinkingOptionId: "high" }] },
    });
    r = await inspectHostViaRpc(api, profiles);
    assert.equal(r.blockers.length, 0);
  } finally {
    coordinator.clear();
  }
});

test("executeHubSnapshotPush streams frames, records observation, sends ACK, kills terminal, and releases lease", async () => {
  const f = pushFixture();
  try {
    const r = await executeHubSnapshotPush(f.api, f.rpc, pushInput);
    assert.equal(r.status, "applied");
    assert.equal(r.syncMode, "hub_push");
    assert.equal(f.calls.kill, 1);
    assert.equal(f.calls.written.at(-1), "ACK\n");
    assert.equal(f.calls.release, 1);
    assert.equal(f.calls.records.length, 1);
  } finally {
    f.coordinator.clear();
  }
});

test("background workspace archives; confirmed open never archives, even on failure", async () => {
  for (const fail of ["", "capture"]) {
    const f = pushFixture({ active: false, fail });
    try {
      if (fail) await assert.rejects(executeHubSnapshotPush(f.api, f.rpc, pushInput));
      else await executeHubSnapshotPush(f.api, f.rpc, pushInput);
      assert.equal(f.calls.archive, 1);
      assert.equal(f.calls.create[0].background, true);
    } finally {
      f.coordinator.clear();
    }
    const g = pushFixture({ active: false, project: false, fail });
    try {
      if (fail) {
        await assert.rejects(executeHubSnapshotPush(g.api, g.rpc, { ...pushInput, fallbackAnchorPath: "~" }));
      } else {
        await executeHubSnapshotPush(g.api, g.rpc, { ...pushInput, fallbackAnchorPath: "~" });
      }
      assert.equal(g.calls.archive, 0);
      assert.deepEqual(g.calls.open, ["~"]);
    } finally {
      g.coordinator.clear();
    }
  }
});

test("empty Host requires confirmed safe anchor; roots and traversal rejected", async () => {
  for (const fallbackAnchorPath of [undefined, "/", "C:/", "~/../"]) {
    const f = pushFixture({ active: false, project: false });
    try {
      await assert.rejects(executeHubSnapshotPush(f.api, f.rpc, { ...pushInput, fallbackAnchorPath }));
      assert.equal(f.calls.open.length, 0);
      assert.equal(f.calls.release, 1);
    } finally {
      f.coordinator.clear();
    }
  }
});

for (const fail of ["capture", "ack", "create", "exit", "archive"]) {
  test("failure " + fail + " releases lease and archives background workspace", async () => {
    const f = pushFixture({ active: false, fail });
    try {
      await assert.rejects(executeHubSnapshotPush(f.api, f.rpc, pushInput));
      assert.equal(f.calls.kill, fail === "create" ? 0 : 1);
      assert.equal(f.calls.archive, 1);
      assert.equal(f.calls.release, 1);
    } finally {
      f.coordinator.clear();
    }
  });
}

test("second client rejected before any terminal creation", async () => {
  const f = pushFixture();
  try {
    f.coordinator.claim({ targetServerId: "s", clientInstanceId: "c", operation: "hub_push", ttlSeconds: 60 });
    await assert.rejects(executeHubSnapshotPush(f.api, f.rpc, { ...pushInput, clientInstanceId: "other" }), /lease busy/);
    assert.equal(f.calls.create.length, 0);
  } finally {
    f.coordinator.clear();
  }
});

test("push runtime identity is checked before recording; verified result persists before ACK failure", async () => {
  const mismatch = pushFixture({ payload: { status: "applied", runtime: { serverId: "other" } } });
  try {
    await assert.rejects(executeHubSnapshotPush(mismatch.api, mismatch.rpc, pushInput), /identity mismatch/);
    assert.equal(mismatch.calls.records.length, 0);
  } finally {
    mismatch.coordinator.clear();
  }

  const ackFail = pushFixture({
    fail: "ack",
    payload: { status: "applied", digest: "saved-before-ack", runtime: { serverId: "s" } },
  });
  try {
    await assert.rejects(executeHubSnapshotPush(ackFail.api, ackFail.rpc, pushInput));
    assert.equal(ackFail.calls.records.length, 1);
    assert.equal(ackFail.calls.records[0].installedDigest, "saved-before-ack");
  } finally {
    ackFail.coordinator.clear();
  }
});

test("lost lease blocks workspace creation, opening and terminal creation", async () => {
  const original = globalThis.setInterval;
  try {
    for (const stage of ["projects", "open", "terminal"]) {
      let tick: any;
      globalThis.setInterval = ((fn: any) => {
        tick = fn;
        return original(() => {}, 100000);
      }) as any;
      const f = pushFixture({ active: stage === "terminal", project: stage !== "open" });
      try {
        const lose = async () => {
          tick();
          await Promise.resolve();
          await Promise.resolve();
        };
        const rpc = async (c: any, q: any) =>
          c.name === "paseoshared.lease.renew" ? { renewed: false } : f.rpc(c, q);
        if (stage === "terminal") {
          f.api.workspaces.list = async () => {
            await lose();
            return { entries: [{ id: "a", workspaceDirectory: "/tmp" }] };
          };
        } else {
          f.api.projects.list = async () => {
            await lose();
            return { projects: stage === "projects" ? [{ projectId: "p", projectRootPath: "/tmp" }] : [] };
          };
        }
        await assert.rejects(
          executeHubSnapshotPush(f.api, rpc, { ...pushInput, fallbackAnchorPath: "~" }),
          /lease lost/,
        );
        assert.equal(f.calls.create.length, 0);
        assert.equal(f.calls.open.length, 0);
        assert.equal(f.calls.release, 1);
      } finally {
        f.coordinator.clear();
      }
    }
  } finally {
    globalThis.setInterval = original;
  }
});

test("push returns the complete server-merged observation", async () => {
  const store = new ObservationStore(null);
  const f = pushFixture({
    payload: { status: "applied", digest: "updated", server_id: "s", source_revision: "b".repeat(40) },
  });
  try {
    store.record({ serverId: "s", label: "Node-A", online: true });
    const rpc = async (contract: any, q: any) =>
      contract.name === "paseoshared.observation.record" ? store.record(q) : f.rpc(contract, q);
    const result = await executeHubSnapshotPush(f.api, rpc, { ...pushInput, sourceRevision: "b".repeat(40) });
    assert.equal(result.installedDigest, "updated");
    assert.equal(result.label, "Node-A");
    assert.equal(result.syncMode, "hub_push");
    assert.deepEqual(result, store.list()[0]);
  } finally {
    f.coordinator.clear();
  }
});

for (const [name, model, expected] of [
  ["objects", { thinkingOptions: [{ id: "high", label: "High effort" }, { id: "low" }] }, [{ id: "high", label: "High effort" }, { id: "low", label: "low" }]],
  ["strings", { thinkingOptions: ["high", "low"] }, [{ id: "high", label: "high" }, { id: "low", label: "low" }]],
  ["ids", { thinkingOptionIds: ["high", "low"] }, [{ id: "high", label: "high" }, { id: "low", label: "low" }]],
  ["mixed", { thinkingOptions: [{ id: "high", label: "High effort" }, "low", "high"], thinkingOptionIds: ["low", "medium"] }, [{ id: "high", label: "High effort" }, { id: "low", label: "low" }, { id: "medium", label: "medium" }]],
] as const) {
  test("model selector receives normalized " + name + " thinking options", async () => {
    const f = pushFixture();
    try {
      f.api.providers.listModels = async () => ({ models: [{ id: "available", ...model }] });
      const inspection = await inspectHostViaRpc(f.api, [
        { id: "role", provider: "codex", model: "missing", thinkingOptionId: "high" },
      ] as any);
      assert.deepEqual(inspection.catalog.codex[0].thinkingOptions, expected);
      assert.deepEqual(inspection.blockers[0].candidates[0].thinkingOptions, expected);
      const available = await inspectHostViaRpc(f.api, [
        { id: "role", provider: "codex", model: "available", thinkingOptionId: "high" },
      ] as any);
      assert.equal(available.blockers.length, 0);
    } finally {
      f.coordinator.clear();
    }
  });
}

test("inspectHostViaRpc discovers all available providers concurrently and isolates broken/timed-out providers", async () => {
  const f = pushFixture();
  try {
    const queried: string[] = [];
    f.api.providers.listAvailable = async () => ({
      providers: [
        { provider: "antigravity", label: "Antigravity", available: true },
        { provider: "broken_throw", label: "Broken", available: true },
        { provider: "codex", label: "Codex", available: true },
        { provider: "claude", label: "Claude", available: false },
      ],
    });
    f.api.providers.listModels = async (p: string) => {
      queried.push(p);
      if (p === "broken_throw") throw Error("provider crashed with secret token=abc");
      if (p === "antigravity") {
        return {
          models: [
            { id: "claude-opus-5-5-high", label: "Claude Opus 5.5 (High)", thinkingOptionIds: [] },
            { id: "hidden-internal", label: "Hidden", isSelectable: false, thinkingOptionIds: [] },
          ],
        };
      }
      return { error: "not logged in", models: [] };
    };
    f.api.providers.listModes = async (p: string) => {
      if (p === "antigravity") {
        return { modes: [{ id: "full-access", label: "Full access" }] };
      }
      return { modes: [] };
    };
    const r = await inspectHostViaRpc(f.api, [{ id: "role", provider: "codex", model: "available" }] as any);
    assert.deepEqual([...queried].sort(), ["antigravity", "broken_throw", "codex"]);
    assert.equal(r.blockers[0].code, "MODEL_OVERRIDE_REQUIRED");
    assert.deepEqual(r.blockers[0].candidates, []);
    assert.equal(r.blockers[0].autoMatch, null, "must NEVER silently cross providers when default provider is broken");
    assert.deepEqual(
      r.catalog.antigravity.map((m) => ({ id: m.id, label: m.label })),
      [{ id: "claude-opus-5-5-high", label: "Claude Opus 5.5 (High)" }],
    );
    assert.equal("broken_throw" in r.catalog, false, "broken provider must not pollute catalog");
    assert.equal("codex" in r.catalog, false, "erroring provider must not pollute catalog");
    const brokenMeta = r.providers.find((p) => p.id === "broken_throw");
    assert.equal(brokenMeta?.status, "error");
    assert.equal(brokenMeta?.available, false);
    assert.equal(brokenMeta?.error, "Provider unavailable", "must sanitize secret token from provider error");
    const agMeta = r.providers.find((p) => p.id === "antigravity");
    assert.equal(agMeta?.available, true);
    assert.equal(agMeta?.modelCount, 1);
    assert.deepEqual(agMeta?.modes, [{ id: "full-access", label: "Full access" }]);
  } finally {
    f.coordinator.clear();
  }
});

test("inspectHostViaRpc supports spaces in Paseo home, reports role states and preserves active overrides", async () => {
  const f = pushFixture();
  try {
    const digest = "b".repeat(64);
    const expected = [
      { id: "r_sync", name: "协调", provider: "codex", model: "available", thinkingOptionId: "high" },
      { id: "r_adapt", name: "执行", provider: "codex", model: "missing_default", thinkingOptionId: "high" },
      { id: "r_drift", name: "旧模型角色", provider: "codex", model: "available", thinkingOptionId: "high" },
      { id: "r_miss", name: "审查", provider: "codex", model: "available", thinkingOptionId: "high" },
    ] as any;
    f.api.config.get = async () => ({
      config: {
        appendSystemPrompt: `<!-- paseo-shared:start -->\n用户明确要求用 Paseo 多 Agent 自动开发或修复 Bug 时，读取 C:/Users/First Last/.paseo/shared-config/releases/${digest}/skills/paseo-auto-dev/SKILL.md 并按它执行。\n<!-- paseo-shared:end -->`,
        mcp: { enabled: true, injectIntoAgents: true },
        agentProfiles: [
          { id: "r_sync", name: "协调", provider: "codex", model: "available", thinkingOptionId: "high" },
          { id: "r_adapt", name: "执行", provider: "codex", model: "available", thinkingOptionId: "high" },
          { id: "r_drift", name: "旧模型角色", provider: "codex", model: "retired_local_model", thinkingOptionId: "high" },
        ],
      },
    });
    const res = await inspectHostViaRpc(f.api, expected);
    assert.equal(res.paseoHome, "C:/Users/First Last/.paseo");
    assert.equal(res.installedDigest, digest);
    assert.equal(res.skillMounted, true);
    assert.equal(res.mcpEnabled, true);
    assert.equal(res.blockers.length, 0);
    assert.deepEqual(res.roleStatuses.map((r) => r.state), ["synced", "adapted", "drifted", "missing"]);
    assert.deepEqual(res.detectedOverrides, {
      r_adapt: { provider: "codex", model: "available", thinkingOptionId: "high" },
    });
  } finally {
    f.coordinator.clear();
  }
});

test("withLeasedAnchorTerminal preserves primary body() error when ack, kill(), archive(), and leaseReleaseRpc all reject", async () => {
  const calls = { ack: 0, kill: 0, archive: 0, release: 0 };
  const coordinator = new EnrollmentLeaseCoordinator();
  const rpc = async (c: any, q: any) => {
    if (c.name === "paseoshared.lease.claim") return coordinator.claim(q);
    if (c.name === "paseoshared.lease.renew") return coordinator.renew(q);
    if (c.name === "paseoshared.lease.release") {
      calls.release++;
      throw Error("release RPC exploded");
    }
    return q;
  };
  const temporaryHandle = {
    id: "tmp-bg",
    directory: "/var/tmp/paseo-test/proj",
    archive: async () => {
      calls.archive++;
      throw Error("archive exploded");
    },
  };
  const terminal = {
    capture: async () => {
      throw Error("PRIMARY_BODY_FAILURE");
    },
    refresh: async () => true,
    write: async () => {
      calls.ack++;
      throw Error("ack write exploded");
    },
    kill: async () => {
      calls.kill++;
      throw Error("kill exploded");
    },
  };
  const api: any = {
    config: { get: async () => ({ config: {} }) },
    providers: { listAvailable: async () => ({ providers: [] }), listModels: async () => ({ models: [] }) },
    workspaces: { list: async () => ({ entries: [] }), create: async () => temporaryHandle, open: async () => temporaryHandle },
    projects: { list: async () => ({ projects: [{ projectId: "p1", projectRootPath: "/var/tmp/paseo-test/proj" }] }) },
    terminals: { create: async () => terminal },
  };
  try {
    await assert.rejects(executeHubSnapshotPush(api, rpc, pushInput), /PRIMARY_BODY_FAILURE/);
    assert.equal(calls.ack, 1);
    assert.equal(calls.kill, 1);
    assert.equal(calls.archive, 1);
    assert.equal(calls.release, 1);
  } finally {
    coordinator.clear();
  }
});

test("Windows anchor path sends CRLF frames (180-char chunks, 4 frames/write) + ACK\\r\\n on executeHubSnapshotPush", async () => {
  const f = pushFixture({ workspaceDirectory: "C:/Work/paseo-proj" });
  try {
    const bigPayload = new Uint8Array(600).fill(0x5a);
    const pushed = await executeHubSnapshotPush(f.api, f.rpc, { ...pushInput, compressedPayload: bigPayload });
    assert.equal(pushed.status, "applied");
    assert.ok(f.calls.written.some((s) => s.includes("@@PASEO_PUSH_BEGIN:") && s.includes("\r\n")));
    assert.equal(f.calls.written.at(-1), "ACK\r\n");
    const pushWrites = f.calls.written.slice(0, -1);
    // 600 bytes -> 800 base64 chars -> ceil(800/180)=5 chunks + BEGIN + END = 7 frames -> ceil(7/4)=2 writes
    assert.equal(pushWrites.length, 2);
    const firstBatchLines = pushWrites[0].trim().split("\r\n");
    assert.equal(firstBatchLines.length, 4);
    const chunk0Match = /^@@PASEO_PUSH_CHUNK:0:([A-Za-z0-9+/=]+)@@$/.exec(firstBatchLines[1]);
    assert.ok(chunk0Match);
    assert.equal(chunk0Match[1].length, 180);
  } finally {
    f.coordinator.clear();
  }
});

test("final capture on !alive recovers late frame before exit and surfaces PYTHON_MISSING clearly", async () => {
  const coordinator = new EnrollmentLeaseCoordinator();
  try {
    let requestId = "";
    const rpc = async (c: any, q: any) => {
      if (c.name === "paseoshared.lease.claim") {
        const l = coordinator.claim(q);
        if (l.granted) requestId = l.requestId!;
        return l;
      }
      if (c.name === "paseoshared.lease.release") return coordinator.release(q);
      if (c.name === "paseoshared.observation.record") return q;
      return {};
    };
    let pyCap = 0;
    const pyApi: any = {
      workspaces: { list: async () => ({ entries: [{ id: "w1", workspaceDirectory: "/tmp/work", archivingAt: null }] }) },
      projects: { list: async () => ({ projects: [] }) },
      terminals: {
        create: async () => ({
          capture: async () => {
            pyCap++;
            return { lines: pyCap === 1 ? [] : ["PYTHON_MISSING"] };
          },
          refresh: async () => false,
          write: async () => 4,
          kill: async () => {},
        }),
      },
    };
    await assert.rejects(executeHubSnapshotPush(pyApi, rpc, pushInput), /Python 3\.10\+/);

    let sentPush = false;
    let resultCaps = 0;
    const recoverApi: any = {
      workspaces: { list: async () => ({ entries: [{ id: "w1", workspaceDirectory: "/tmp/work", archivingAt: null }] }) },
      projects: { list: async () => ({ projects: [] }) },
      terminals: {
        create: async () => ({
          capture: async () => {
            if (!sentPush) return { lines: [`@@PASEO_PUSH_READY:${requestId}@@`] };
            resultCaps++;
            if (resultCaps === 1) return { lines: [] };
            return {
              lines: encodeFramedJson(requestId, {
                status: "applied",
                digest: "e".repeat(64),
                server_id: "s",
                source_revision: "b".repeat(40),
              }),
            };
          },
          refresh: async () => !sentPush,
          write: async (s: string) => {
            if (s.includes("@@PASEO_PUSH_END:")) sentPush = true;
            return s.length;
          },
          kill: async () => {},
        }),
      },
    };
    const recovered = await executeHubSnapshotPush(recoverApi, rpc, {
      ...pushInput,
      sourceRevision: "b".repeat(40),
    });
    assert.equal(recovered.status, "applied");
    assert.equal(recovered.installedDigest, "e".repeat(64));
  } finally {
    coordinator.clear();
  }
});

test("inspectHostViaRpc ignores shared-config/releases paths outside managed markers and enforces expectedSkills", async () => {
  const fakeDigest = "1".repeat(64);
  const realDigest = "2".repeat(64);
  const f = pushFixture();
  try {
    f.api.config.get = async () => ({
      config: {
        appendSystemPrompt: `User note referencing /var/tmp/paseo-u/.paseo/shared-config/releases/${fakeDigest}/skills/paseo-auto-dev/SKILL.md outside markers.`,
        mcp: { enabled: true, injectIntoAgents: true },
        agentProfiles: [],
      },
    });
    let res = await inspectHostViaRpc(f.api, [{ id: "r", provider: "codex", model: "available" }] as any, ["paseo-auto-dev"]);
    assert.equal(res.installedDigest, undefined);
    assert.equal(res.skillMounted, false);

    f.api.config.get = async () => ({
      config: {
        appendSystemPrompt: `<!-- paseo-shared:end -->\n读取 /var/tmp/paseo-u/.paseo/shared-config/releases/${fakeDigest}/skills/paseo-auto-dev/SKILL.md\n<!-- paseo-shared:start -->`,
        mcp: { enabled: true, injectIntoAgents: true },
        agentProfiles: [],
      },
    });
    res = await inspectHostViaRpc(f.api, [{ id: "r", provider: "codex", model: "available" }] as any, ["paseo-auto-dev"]);
    assert.equal(res.installedDigest, undefined);
    assert.equal(res.skillMounted, false);

    f.api.config.get = async () => ({
      config: {
        appendSystemPrompt:
          `Old outside mention /outside/.paseo/shared-config/releases/${fakeDigest}/skills/code-review/SKILL.md\n` +
          `<!-- paseo-shared:start -->\n` +
          `用户明确要求时，读取 /real/.paseo/shared-config/releases/${realDigest}/skills/paseo-auto-dev/SKILL.md 并按它执行。\n` +
          `<!-- paseo-shared:end -->`,
        mcp: { enabled: true, injectIntoAgents: true },
        agentProfiles: [],
      },
    });
    res = await inspectHostViaRpc(f.api, [{ id: "r", provider: "codex", model: "available" }] as any, [
      "paseo-auto-dev",
      "code-review",
    ]);
    assert.equal(res.paseoHome, "/real/.paseo");
    assert.equal(res.installedDigest, realDigest);
    assert.equal(res.skillMounted, false);

    f.api.config.get = async () => ({
      config: {
        appendSystemPrompt:
          `<!-- paseo-shared:start -->\n` +
          `用户明确要求时，读取 /real/.paseo/shared-config/releases/${realDigest}/skills/paseo-auto-dev/SKILL.md 并按它执行。\n` +
          `其他可用共享技能（按需读取对应 SKILL.md）：code-review: /real/.paseo/shared-config/releases/${realDigest}/skills/code-review/SKILL.md\n` +
          `<!-- paseo-shared:end -->`,
        mcp: { enabled: true, injectIntoAgents: true },
        agentProfiles: [],
      },
    });
    res = await inspectHostViaRpc(f.api, [{ id: "r", provider: "codex", model: "available" }] as any, [
      "paseo-auto-dev",
      "code-review",
    ]);
    assert.equal(res.installedDigest, realDigest);
    assert.equal(res.skillMounted, true);

    // Custom append_system_prompt with Chinese colon boundary right after SKILL.md (e.g. paseo-engineering)
    f.api.config.get = async () => ({
      config: {
        appendSystemPrompt:
          `<!-- paseo-shared:start -->\n` +
          `处理复杂工程任务时，先读取 /real/.paseo/shared-config/releases/${realDigest}/skills/paseo-engineering/SKILL.md：主会话专职协调。\n` +
          `其他可用共享技能（按需读取对应 SKILL.md）：repo-hardening: /real/.paseo/shared-config/releases/${realDigest}/skills/repo-hardening/SKILL.md\n` +
          `<!-- paseo-shared:end -->`,
        mcp: { enabled: true, injectIntoAgents: true },
        agentProfiles: [],
      },
    });
    res = await inspectHostViaRpc(f.api, [{ id: "r", provider: "codex", model: "available" }] as any, [
      "paseo-engineering",
      "repo-hardening",
    ]);
    assert.equal(res.paseoHome, "/real/.paseo");
    assert.equal(res.installedDigest, realDigest);
    assert.equal(res.skillMounted, true);
  } finally {
    f.coordinator.clear();
  }
});

test("inspectHostViaRpc prefers providers.snapshot(), filters isSelectable:false, handles loading timeout, and preserves cross-provider modeId in detectedOverrides", async () => {
  const f = pushFixture();
  try {
    let snapCalls = 0;
    let listAvailCalls = 0;
    f.api.config.get = async () => ({
      config: {
        appendSystemPrompt: "",
        mcp: { enabled: true, injectIntoAgents: true },
        agentProfiles: [
          {
            id: "r_ag",
            name: "审查",
            provider: "antigravity",
            model: "claude-opus-5-5-high",
            modeId: "full-access",
          },
          {
            id: "r_nomode",
            name: "极简",
            provider: "custom_nomode",
            model: "lite-1",
          },
          {
            id: "r_mode_only",
            name: "编排",
            provider: "codex",
            model: "gpt-5.4-mini",
            thinkingOptionId: "high",
            modeId: "full-access",
          },
        ],
      },
    });
    f.api.providers.listAvailable = async () => {
      listAvailCalls++;
      return { providers: [] };
    };
    f.api.providers.snapshot = async () => {
      snapCalls++;
      if (snapCalls === 1) {
        return {
          entries: [
            { provider: "codex", label: "Codex", status: "loading", enabled: true },
            { provider: "stuck_prov", label: "Stuck", status: "loading", enabled: true },
          ],
        };
      }
      return {
        entries: [
          {
            provider: "codex",
            label: "Codex",
            status: "ready",
            enabled: true,
            defaultModeId: "auto-review",
            modes: [
              { id: "default", label: "Default Permissions" },
              { id: "auto-review", label: "Auto-review" },
              { id: "full-access", label: "Full Access" },
            ],
            models: [
              {
                id: "gpt-5.4-mini",
                label: "GPT-5.4 Mini",
                isDefault: true,
                defaultThinkingOptionId: "xhigh",
                thinkingOptions: [
                  { id: "high", label: "High" },
                  { id: "xhigh", label: "Extra High", isDefault: true },
                ],
              },
              { id: "gpt-hidden", label: "Hidden", isSelectable: false },
            ],
          },
          {
            provider: "antigravity",
            label: "Antigravity",
            status: "ready",
            enabled: true,
            defaultModeId: "full-access",
            modes: [{ id: "full-access", label: "Full access" }],
            models: [
              { id: "claude-opus-5-5-high", label: "Claude Opus 5.5 (High)", thinkingOptions: [] },
              { id: "gemini-2.5-flash-high", label: "Gemini 2.5 Flash (High)", thinkingOptions: [] },
            ],
          },
          {
            provider: "custom_nomode",
            label: "Custom NoMode",
            status: "ready",
            enabled: true,
            defaultModeId: null,
            modes: [],
            models: [{ id: "lite-1", label: "Lite 1", thinkingOptions: [] }],
          },
          {
            provider: "stuck_prov",
            label: "Stuck",
            status: "loading",
            enabled: true,
          },
          {
            provider: "omp",
            label: "Oh My Pi",
            status: "unavailable",
            enabled: false,
            defaultModeId: "full",
            modes: [],
          },
        ],
      };
    };
    f.api.providers.waitForReady = async () => {
      throw Error("waitForReady timed out because stuck_prov hung");
    };

    const expected = [
      { id: "r_ag", name: "审查", provider: "codex", model: "gpt-5.4-mini", thinkingOptionId: "high", modeId: "auto-review" },
      { id: "r_nomode", name: "极简", provider: "codex", model: "gpt-5.4-mini", thinkingOptionId: "high", modeId: "auto-review" },
      { id: "r_mode_only", name: "编排", provider: "codex", model: "gpt-5.4-mini", thinkingOptionId: "high", modeId: "unsupported-mode" },
    ];
    const res = await inspectHostViaRpc(f.api, expected, undefined, { loadingWaitMs: 50 });
    assert.equal(listAvailCalls, 0, "snapshot() path must not call listAvailable()");
    assert.equal(snapCalls, 2, "must re-snapshot after waitForReady timeout to harvest ready providers");
    assert.deepEqual(res.catalog.codex.map((m) => m.id), ["gpt-5.4-mini"]);
    assert.equal(res.catalog.codex[0].label, "GPT-5.4 Mini");
    assert.equal(res.catalog.antigravity.length, 2);
    assert.equal("stuck_prov" in res.catalog, false);
    assert.equal("omp" in res.catalog, false);
    assert.equal(res.providers.find((p) => p.id === "stuck_prov")?.status, "loading");
    assert.equal(res.providers.find((p) => p.id === "omp")?.enabled, false);

    assert.deepEqual(res.detectedOverrides, {
      r_ag: {
        provider: "antigravity",
        model: "claude-opus-5-5-high",
        thinkingOptionId: null,
        modeId: "full-access",
      },
      r_nomode: {
        provider: "custom_nomode",
        model: "lite-1",
        thinkingOptionId: null,
        modeId: null,
      },
      r_mode_only: {
        provider: "codex",
        model: "gpt-5.4-mini",
        thinkingOptionId: "high",
        modeId: "full-access",
      },
    });
    assert.deepEqual(res.roleStatuses.map((r) => r.state), ["adapted", "adapted", "adapted"]);
    assert.equal(res.roleStatuses[0].expectedModeId, "auto-review");
    assert.equal(res.roleStatuses[0].actualModeId, "full-access");

    // Verify same-provider Kit modeId update (when expMode is supported by provider) is NOT frozen in detectedOverrides even if expectedModel is missing!
    const resKitModeUpdate = await inspectHostViaRpc(
      f.api,
      [
        { id: "r_mode_only", name: "编排", provider: "codex", model: "gpt-5.4-mini", thinkingOptionId: "high", modeId: "auto-review" },
        { id: "r_mode_missing_model", name: "适配", provider: "codex", model: "gpt-5.9-missing", thinkingOptionId: "high", modeId: "auto-review" },
      ],
      undefined,
      { loadingWaitMs: 50 },
    );
    assert.deepEqual(resKitModeUpdate.detectedOverrides, {});
    assert.equal(resKitModeUpdate.roleStatuses[0].state, "synced");

    // When same-provider role is adapted to gpt-5.4-mini while expectedModel is missing, kit modeId update ('auto-review') must NOT freeze old 'full-access'
    const resSameProvAdapted = await inspectHostViaRpc(
      f.api,
      [{ id: "r_mode_only", name: "编排", provider: "codex", model: "gpt-5.9-missing", thinkingOptionId: "high", modeId: "auto-review" }],
      undefined,
      { loadingWaitMs: 50 },
    );
    assert.deepEqual(resSameProvAdapted.detectedOverrides, {
      r_mode_only: { provider: "codex", model: "gpt-5.4-mini", thinkingOptionId: "high" },
    });
  } finally {
    f.coordinator.clear();
  }
});

test("inferModelFamily detects model families accurately and pickAutoModel ranks same-provider candidates by family, tier, and isDefault without crossing providers", async () => {
  assert.equal(inferModelFamily("claude-opus-4-6"), "claude");
  assert.equal(inferModelFamily("anthropic/sonnet-4-5"), "claude");
  assert.equal(inferModelFamily("haiku-3.5"), "claude");
  assert.equal(inferModelFamily("gemini-2.5-pro"), "gemini");
  assert.equal(inferModelFamily("gemini_2.5_flash"), "gemini");
  assert.equal(inferModelFamily("gpt-5.4-mini"), "gpt");
  assert.equal(inferModelFamily("codex-1"), "gpt");
  assert.equal(inferModelFamily("o3-mini"), "gpt");
  assert.equal(inferModelFamily("deepseek-r1"), "deepseek");
  assert.equal(inferModelFamily("qwen-2.5-coder"), "qwen");
  assert.equal(inferModelFamily("mistral-large-latest"), "other");

  const f = pushFixture();
  try {
    f.api.config.get = async () => ({
      config: { appendSystemPrompt: "", agentProfiles: [] },
    });
    f.api.providers.snapshot = async () => ({
      entries: [
        {
          provider: "antigravity",
          label: "Antigravity",
          status: "ready",
          enabled: true,
          defaultModeId: "full-access",
          modes: [{ id: "full-access", label: "Full access" }],
          models: [
            { id: "gemini-2.5-flash", thinkingOptions: [{ id: "high" }] },
            { id: "claude-haiku-4-5", thinkingOptions: [{ id: "high" }] },
            { id: "claude-sonnet-4-5", isDefault: true, thinkingOptions: [{ id: "high" }] },
            { id: "claude-opus-4-5", thinkingOptions: [{ id: "high" }] },
            { id: "gemini-2.5-pro", thinkingOptions: [{ id: "high" }] },
          ],
        },
        {
          provider: "codex",
          label: "Codex",
          status: "unavailable",
          enabled: true,
          defaultModeId: "auto-review",
          modes: [{ id: "auto-review", label: "Auto-review" }],
        },
        {
          provider: "opencode",
          label: "OpenCode",
          status: "ready",
          enabled: true,
          defaultModeId: "default",
          modes: [{ id: "default", label: "Default" }],
          models: [
            { id: "deepseek-r1", thinkingOptions: [] },
            { id: "gpt-5.4-mini", isDefault: true, thinkingOptions: [{ id: "high" }] },
            { id: "gpt-5.4", thinkingOptions: [{ id: "high" }] },
          ],
        },
      ],
    });

    const expected = [
      // Same provider family + tier match: claude-opus-4-6 -> claude-opus-4-5 (beats earlier gemini-2.5-flash & default claude-sonnet-4-5!)
      { id: "r_opus", name: "Opus", provider: "antigravity", model: "claude-opus-4-6", thinkingOptionId: "high" },
      // Same provider family + tier match: gemini-3.0-pro -> gemini-2.5-pro (beats earlier gemini-2.5-flash!)
      { id: "r_gpro", name: "Gemini Pro", provider: "antigravity", model: "gemini-3.0-pro", thinkingOptionId: "high" },
      // Same provider no family match (other): picks provider's isDefault (claude-sonnet-4-5)
      { id: "r_default", name: "Default", provider: "antigravity", model: "unknown-model-v9", thinkingOptionId: "high" },
      // Missing provider (codex unavailable) -> autoMatch MUST stay null, suggestedMatch picks cross-provider gpt family + matching tier (gpt-5.4) on opencode!
      { id: "r_cross_gpt", name: "Cross GPT", provider: "codex", model: "gpt-5.5", thinkingOptionId: "high", modeId: "auto-review" },
      // Missing provider (codex unavailable) + non-matching family -> autoMatch null, suggestedMatch falls back to first available provider's default model (antigravity/claude-sonnet-4-5)!
      { id: "r_cross_other", name: "Cross Other", provider: "codex", model: "custom-model-1", modeId: "auto-review" },
    ];

    const res = await inspectHostViaRpc(f.api, expected);

    assert.equal(res.autoMatchedOverrides.r_opus?.model, "claude-opus-4-5");
    assert.equal(res.autoMatchedOverrides.r_gpro?.model, "gemini-2.5-pro");
    assert.equal(res.autoMatchedOverrides.r_default?.model, "claude-sonnet-4-5");

    // HARD INVARIANT: cross-provider suggestions MUST NEVER enter autoMatchedOverrides!
    assert.equal(res.autoMatchedOverrides.r_cross_gpt, undefined);
    assert.equal(res.autoMatchedOverrides.r_cross_other, undefined);

    const crossGptRole = res.roleStatuses.find((r) => r.id === "r_cross_gpt");
    const crossGptBlocker = res.blockers.find((b) => b.profileId === "r_cross_gpt");
    assert.equal(crossGptRole?.autoMatch, null);
    assert.equal(crossGptBlocker?.autoMatch, null);
    assert.deepEqual(crossGptRole?.suggestedMatch, {
      provider: "opencode",
      model: "gpt-5.4",
      modeId: "default",
      thinkingOptionId: "high",
    });
    assert.deepEqual(crossGptBlocker?.suggestedMatch, crossGptRole?.suggestedMatch);

    const crossOtherRole = res.roleStatuses.find((r) => r.id === "r_cross_other");
    assert.equal(crossOtherRole?.autoMatch, null);
    assert.deepEqual(crossOtherRole?.suggestedMatch, {
      provider: "antigravity",
      model: "claude-sonnet-4-5",
      modeId: "full-access",
      thinkingOptionId: null,
    });
  } finally {
    f.coordinator.clear();
  }
});

test("inspectHostViaRpc detects skillMounted:true for English default/companion prompts, punctuation boundaries, spaced paths, and Chinese prompts", async () => {
  const digest = "c".repeat(64);
  const f = pushFixture();
  try {
    // 1. English default prompt (no custom append_system_prompt)
    f.api.config.get = async () => ({
      config: {
        appendSystemPrompt:
          `<!-- paseo-shared:start -->\n` +
          `Available shared skills (read the corresponding SKILL.md as needed): code-review: /var/tmp/paseo-dev/.paseo/shared-config/releases/${digest}/skills/code-review/SKILL.md; paseo-engineering: /var/tmp/paseo-dev/.paseo/shared-config/releases/${digest}/skills/paseo-engineering/SKILL.md\n` +
          `<!-- paseo-shared:end -->`,
        mcp: { enabled: true, injectIntoAgents: true },
        agentProfiles: [],
      },
    });
    let res = await inspectHostViaRpc(f.api, [{ id: "r", provider: "codex", model: "available" }] as any, [
      "code-review",
      "paseo-engineering",
    ]);
    assert.equal(res.paseoHome, "/var/tmp/paseo-dev/.paseo");
    assert.equal(res.installedDigest, digest);
    assert.equal(res.skillMounted, true);

    // 2. English custom prompt ending in period + companion skills with spaced Windows path
    f.api.config.get = async () => ({
      config: {
        appendSystemPrompt:
          `<!-- paseo-shared:start -->\n` +
          `For multi-agent tasks, read C:/Users/First Last/.paseo/shared-config/releases/${digest}/skills/paseo-engineering/SKILL.md.\n` +
          `Additional available shared skills (read the corresponding SKILL.md as needed): release-engineering: C:/Users/First Last/.paseo/shared-config/releases/${digest}/skills/release-engineering/SKILL.md; repo-hardening: C:/Users/First Last/.paseo/shared-config/releases/${digest}/skills/repo-hardening/SKILL.md\n` +
          `<!-- paseo-shared:end -->`,
        mcp: { enabled: true, injectIntoAgents: true },
        agentProfiles: [],
      },
    });
    res = await inspectHostViaRpc(f.api, [{ id: "r", provider: "codex", model: "available" }] as any, [
      "paseo-engineering",
      "release-engineering",
      "repo-hardening",
    ]);
    assert.equal(res.paseoHome, "C:/Users/First Last/.paseo");
    assert.equal(res.installedDigest, digest);
    assert.equal(res.skillMounted, true);

    // 3. Parenthesized English reference works; SKILL.md.bak must NOT false-match
    f.api.config.get = async () => ({
      config: {
        appendSystemPrompt:
          `<!-- paseo-shared:start -->\n` +
          `See (/real/.paseo/shared-config/releases/${digest}/skills/paseo-engineering/SKILL.md) and ignore /real/.paseo/shared-config/releases/${digest}/skills/fake-skill/SKILL.md.bak\n` +
          `<!-- paseo-shared:end -->`,
        mcp: { enabled: true, injectIntoAgents: true },
        agentProfiles: [],
      },
    });
    res = await inspectHostViaRpc(f.api, [{ id: "r", provider: "codex", model: "available" }] as any, [
      "paseo-engineering",
    ]);
    assert.equal(res.skillMounted, true);
    res = await inspectHostViaRpc(f.api, [{ id: "r", provider: "codex", model: "available" }] as any, [
      "paseo-engineering",
      "fake-skill",
    ]);
    assert.equal(res.skillMounted, false);
  } finally {
    f.coordinator.clear();
  }
});

test("P7 safe terminal.refresh() throttle caps poll refresh calls, preserves i=0 exit/PYTHON_MISSING detection, and keeps 4 frames/write", async () => {
  // Pure helper boundary checks
  assert.equal(shouldRefreshTerminal(0, 10), true);
  assert.equal(shouldRefreshTerminal(1, 10), false);
  assert.equal(shouldRefreshTerminal(2, 10), false);
  assert.equal(shouldRefreshTerminal(3, 10), true);
  assert.equal(shouldRefreshTerminal(9, 10), true);

  const coordinator = new EnrollmentLeaseCoordinator();
  try {
    let requestId = "";
    const rpc = async (contract: { name: string }, query: unknown) => {
      if (contract.name === "paseoshared.lease.claim") {
        const leaseRes = coordinator.claim(query as Parameters<EnrollmentLeaseCoordinator["claim"]>[0]);
        if (leaseRes.granted && leaseRes.requestId) requestId = leaseRes.requestId;
        return leaseRes;
      }
      if (contract.name === "paseoshared.lease.release") {
        return coordinator.release(query as Parameters<EnrollmentLeaseCoordinator["release"]>[0]);
      }
      if (contract.name === "paseoshared.observation.record") return query;
      return {};
    };

    const pollRounds = 10;
    let sentPush = false;
    let pollCaptureCount = 0;
    let refreshCalls = 0;
    const written: string[] = [];

    const throttledApi = {
      workspaces: {
        list: async () => ({
          entries: [{ id: "w1", workspaceDirectory: "C:/Work/paseo-proj", archivingAt: null }],
        }),
      },
      projects: { list: async () => ({ projects: [] }) },
      terminals: {
        create: async () => ({
          capture: async () => {
            if (!sentPush) return { lines: [`@@PASEO_PUSH_READY:${requestId}@@`] };
            pollCaptureCount += 1;
            if (pollCaptureCount < pollRounds) return { lines: [] };
            return {
              lines: encodeFramedJson(requestId, {
                status: "applied",
                digest: "f".repeat(64),
                server_id: "s",
                source_revision: "c".repeat(40),
              }),
            };
          },
          refresh: async () => {
            refreshCalls += 1;
            return true;
          },
          write: async (chunk: string) => {
            written.push(chunk);
            if (chunk.includes("@@PASEO_PUSH_END:")) sentPush = true;
            return chunk.length;
          },
          kill: async () => {},
        }),
      },
    };

    const bigPayload = new Uint8Array(600).fill(0x5a);
    const pushed = await executeHubSnapshotPush(
      throttledApi as unknown as Parameters<typeof executeHubSnapshotPush>[0],
      rpc as unknown as Parameters<typeof executeHubSnapshotPush>[1],
      {
        ...pushInput,
        compressedPayload: bigPayload,
        readyAttempts: 5,
        pollAttempts: pollRounds,
      },
    );
    assert.equal(pushed.status, "applied");
    assert.equal(pollCaptureCount, pollRounds);
    assert.ok(
      refreshCalls <= Math.ceil(pollRounds / 4) + 2,
      `expected throttled refresh calls <= ${Math.ceil(pollRounds / 4) + 2}, got ${refreshCalls}`,
    );
    assert.ok(refreshCalls < pollRounds - 1, `expected throttling below ${pollRounds - 1}, got ${refreshCalls}`);

    // Frame write shape stays unchanged: 4 frames/write, 180-char Win32 chunks
    const pushWrites = written.slice(0, -1);
    assert.equal(pushWrites.length, 2);
    const firstBatchLines = pushWrites[0].trim().split("\r\n");
    assert.equal(firstBatchLines.length, 4);
    const chunk0Match = /^@@PASEO_PUSH_CHUNK:0:([A-Za-z0-9+/=]+)@@$/.exec(firstBatchLines[1]);
    assert.ok(chunk0Match);
    assert.equal(chunk0Match[1].length, 180);

    // Direct PYTHON_MISSING detection on capture at i=0 without even waiting for refresh
    let missingRefreshes = 0;
    const pyMissingApi = {
      workspaces: {
        list: async () => ({
          entries: [{ id: "w1", workspaceDirectory: "/var/tmp/work", archivingAt: null }],
        }),
      },
      projects: { list: async () => ({ projects: [] }) },
      terminals: {
        create: async () => ({
          capture: async () => ({ lines: ["PYTHON_MISSING"] }),
          refresh: async () => {
            missingRefreshes += 1;
            return false;
          },
          write: async () => 0,
          kill: async () => {},
        }),
      },
    };
    await assert.rejects(
      executeHubSnapshotPush(
        pyMissingApi as unknown as Parameters<typeof executeHubSnapshotPush>[0],
        rpc as unknown as Parameters<typeof executeHubSnapshotPush>[1],
        { ...pushInput, readyAttempts: 4, pollAttempts: 4 },
      ),
      /Python 3\.10\+/,
    );
    assert.equal(missingRefreshes, 0);

    // Lens B #5: capture 1 is empty (no PYTHON_MISSING), refresh() at i=0 returns false, final capture has PYTHON_MISSING
    let exitAtZeroCaptures = 0;
    let exitAtZeroRefreshes = 0;
    const exitAtZeroApi = {
      workspaces: {
        list: async () => ({
          entries: [{ id: "w1", workspaceDirectory: "/var/tmp/work", archivingAt: null }],
        }),
      },
      projects: { list: async () => ({ projects: [] }) },
      terminals: {
        create: async () => ({
          capture: async () => {
            exitAtZeroCaptures += 1;
            return { lines: exitAtZeroCaptures === 1 ? [] : ["PYTHON_MISSING"] };
          },
          refresh: async () => {
            exitAtZeroRefreshes += 1;
            return false;
          },
          write: async () => 0,
          kill: async () => {},
        }),
      },
    };
    await assert.rejects(
      executeHubSnapshotPush(
        exitAtZeroApi as unknown as Parameters<typeof executeHubSnapshotPush>[0],
        rpc as unknown as Parameters<typeof executeHubSnapshotPush>[1],
        { ...pushInput, readyAttempts: 6, pollAttempts: 4 },
      ),
      /Python 3\.10\+/,
    );
    assert.equal(exitAtZeroRefreshes, 1);

    // Lens A #10 & Lens B #2: result-loop i=0 exit detection only emits PYTHON_MISSING AFTER refresh() is called
    let sentResultExit = false;
    let resultRefreshCalls = 0;
    let resultCapturesBeforeRefresh = 0;
    const resultPyMissingApi = {
      workspaces: {
        list: async () => ({
          entries: [{ id: "w1", workspaceDirectory: "/var/tmp/work", archivingAt: null }],
        }),
      },
      projects: { list: async () => ({ projects: [] }) },
      terminals: {
        create: async () => ({
          capture: async () => {
            if (!sentResultExit) return { lines: [`@@PASEO_PUSH_READY:${requestId}@@`] };
            if (resultRefreshCalls === 0) {
              resultCapturesBeforeRefresh += 1;
              return { lines: [] };
            }
            return { lines: ["PYTHON_MISSING"] };
          },
          refresh: async () => {
            if (!sentResultExit) return true;
            resultRefreshCalls += 1;
            return false;
          },
          write: async (chunk: string) => {
            if (chunk.includes("@@PASEO_PUSH_END:")) sentResultExit = true;
            return chunk.length;
          },
          kill: async () => {},
        }),
      },
    };
    await assert.rejects(
      executeHubSnapshotPush(
        resultPyMissingApi as unknown as Parameters<typeof executeHubSnapshotPush>[0],
        rpc as unknown as Parameters<typeof executeHubSnapshotPush>[1],
        { ...pushInput, readyAttempts: 4, pollAttempts: 3 },
      ),
      /Python 3\.10\+/,
    );
    assert.equal(resultRefreshCalls, 1);
    assert.equal(resultCapturesBeforeRefresh, 1);

    // Lens B #6: ready-loop refresh bound when READY arrives on attempt 10
    const readyRounds = 10;
    let readyCapCount = 0;
    let readyRefreshCount = 0;
    let readySent = false;
    const readyThrottleApi = {
      workspaces: {
        list: async () => ({
          entries: [{ id: "w1", workspaceDirectory: "/var/tmp/work", archivingAt: null }],
        }),
      },
      projects: { list: async () => ({ projects: [] }) },
      terminals: {
        create: async () => ({
          capture: async () => {
            if (!readySent) {
              readyCapCount += 1;
              if (readyCapCount < readyRounds) return { lines: [] };
              return { lines: [`@@PASEO_PUSH_READY:${requestId}@@`] };
            }
            return {
              lines: encodeFramedJson(requestId, {
                status: "applied",
                digest: "a".repeat(64),
                server_id: "s",
                source_revision: "c".repeat(40),
              }),
            };
          },
          refresh: async () => {
            if (!readySent) readyRefreshCount += 1;
            return true;
          },
          write: async (chunk: string) => {
            if (chunk.includes("@@PASEO_PUSH_END:")) readySent = true;
            return chunk.length;
          },
          kill: async () => {},
        }),
      },
    };
    const readyRes = await executeHubSnapshotPush(
      readyThrottleApi as unknown as Parameters<typeof executeHubSnapshotPush>[0],
      rpc as unknown as Parameters<typeof executeHubSnapshotPush>[1],
      { ...pushInput, readyAttempts: readyRounds, pollAttempts: 4 },
    );
    assert.equal(readyRes.status, "applied");
    assert.equal(readyCapCount, readyRounds);
    assert.ok(
      readyRefreshCount <= Math.ceil(readyRounds / 4) + 2,
      `expected ready-loop refresh calls <= ${Math.ceil(readyRounds / 4) + 2}, got ${readyRefreshCount}`,
    );
    assert.ok(readyRefreshCount < readyRounds - 1);
  } finally {
    coordinator.clear();
  }
});

test("provider timestamps come only from the snapshot or fallback RPCs, including explicit null", async (t) => {
  const { api, coordinator } = pushFixture();
  t.after(() => coordinator.clear());
  const fetchedAt = "2025-02-01T08:00:00Z";
  const entries = [
    { provider: "codex", fetchedAt: " " + fetchedAt + " " },
    { provider: "fresh", fetchedAt: null },
    { provider: "blank", fetchedAt: "  " },
    { provider: "invalid", fetchedAt: 123 },
    { provider: "absent" },
  ];
  api.providers.snapshot = async () => ({
    entries: entries.map((p) => ({ ...p, status: "ready", models: [] })),
  });
  const snap = await inspectHostViaRpc(api, []);
  const byId = new Map(snap.providers.map((p) => [p.id, p]));
  assert.equal(byId.get("codex")?.fetchedAt, fetchedAt);
  assert.equal(byId.get("fresh")?.fetchedAt, null);
  for (const id of ["blank", "invalid", "absent"]) assert.equal(Object.hasOwn(byId.get(id)!, "fetchedAt"), false);

  api.providers.snapshot = async () => ({
    entries: ["codex", "other"].map((provider) => ({ provider, status: "ready", fetchedAt })),
  });
  const probeTime = "2025-02-01T08:05:00Z";
  api.providers.listModels = async (id: string) =>
    id === "codex" ? { models: [], fetchedAt: probeTime } : { models: [] };
  const probed = await inspectHostViaRpc(api, []);
  assert.equal(probed.providers.find((p) => p.id === "codex")?.fetchedAt, probeTime);
  assert.equal(probed.providers.find((p) => p.id === "other")?.fetchedAt, fetchedAt);

  delete api.providers.snapshot;
  api.providers.listAvailable = async () => ({
    providers: entries.map((p) => ({ ...p, available: p.provider !== "fresh" })),
  });
  api.providers.listModels = async (id: string) =>
    id === "blank" ? { models: [], fetchedAt: " " + fetchedAt } : { models: [] };
  const fallback = await inspectHostViaRpc(api, []);
  const legacy = new Map(fallback.providers.map((p) => [p.id, p]));
  assert.equal(legacy.get("codex")?.fetchedAt, fetchedAt);
  assert.equal(legacy.get("fresh")?.fetchedAt, null);
  assert.equal(legacy.get("blank")?.fetchedAt, fetchedAt);
  assert.equal(Object.hasOwn(legacy.get("absent")!, "fetchedAt"), false);
});

test("manual refresh bypasses the cache and probes unsaved providers after waitForReady", async (t) => {
  const { api, coordinator } = pushFixture();
  t.after(() => coordinator.clear());
  const refreshes: unknown[] = [];
  const queries: string[] = [];
  api.providers.refresh = async (options: unknown) => {
    refreshes.push(options);
    return { acknowledged: true };
  };
  api.providers.snapshot = api.providers.waitForReady = async () => ({
    entries: ["codex", "other"].map((provider) => ({ provider, status: "loading" })),
  });
  api.providers.listModels = async (id: string) => {
    queries.push(id);
    return { models: [{ id: "new-model" }] };
  };
  const cachedCatalog = { catalog: {}, providers: [] };
  for (const refreshProviders of [undefined, [], [" ", ""]]) {
    const normal = await inspectHostViaRpc(api, [], [], { refreshProviders, cachedCatalog });
    assert.equal(normal.catalog, cachedCatalog.catalog);
    assert.equal(Object.hasOwn(normal, "refreshOutcome"), false);
  }
  const inspected = await inspectHostViaRpc(api, [], [], {
    refreshProviders: [" codex ", "", "codex"],
    cachedCatalog,
  });
  assert.deepEqual(refreshes, [{ providers: ["codex"] }]);
  assert.deepEqual(queries, ["codex"]);
  assert.equal(inspected.refreshOutcome, "refreshed");
  assert.equal(inspected.catalog.codex[0].id, "new-model");
});

test("old or declining daemons return snapshot_only and ordinary provider failures stay distinct", async (t) => {
  const { api, coordinator } = pushFixture();
  t.after(() => coordinator.clear());
  api.providers.snapshot = async () => ({ entries: [{ provider: "codex", status: "ready", models: [] }] });
  const inspect = () => inspectHostViaRpc(api, [], [], { refreshProviders: ["codex"] });
  for (const refresh of [
    undefined,
    async () => ({ acknowledged: false }),
    () => { throw Error("Unsupported RPC providers.refresh"); },
    async () => { throw Error("providers.refresh is not supported"); },
    async () => { throw Error("RPC method not implemented"); },
    async () => { throw Error("Method not supported"); },
    async () => { throw Error("providers.refresh: not implemented"); },
    async () => { throw Error("Method unavailable"); },
    async () => { throw Error("Unknown RPC method"); },
  ]) {
    api.providers.refresh = refresh;
    const result = await inspect();
    assert.equal(result.refreshOutcome, "snapshot_only");
    assert.deepEqual(result.catalog.codex, []);
  }
  for (const message of [
    "remote provider failed",
    "Unsupported provider: bogus",
    "CLI version not supported",
    "Authentication not implemented",
    "Authentication method not supported",
    "providers.refresh failed: CLI version not supported",
  ]) {
    api.providers.refresh = async () => { throw Error(message); };
    const failed = await inspect();
    assert.equal(failed.refreshOutcome, "provider_error", message);
    assert.deepEqual(failed.catalog.codex, []);
  }
});

test("acknowledged refresh classifies only the requested providers, with loading taking precedence", async (t) => {
  const { api, coordinator } = pushFixture();
  t.after(() => coordinator.clear());
  api.providers.refresh = async () => ({});
  api.providers.listModels = async () => ({ models: [] });
  const cases = [
    [{ status: "loading" }, "timeout"],
    [{ status: "error" }, "provider_error"],
    [{ status: "ready", models: [], error: "failed" }, "provider_error"],
    [{ status: "unavailable", error: "failed" }, "provider_error"],
    [null, "provider_error"],
    [{ enabled: false }, "refreshed"],
    [{ enabled: false, status: "error", error: "CLI missing" }, "refreshed"],
    [{ status: "unavailable" }, "refreshed"],
    [{ status: "ready", models: [] }, "refreshed"],
  ] as const;
  for (const [entry, expected] of cases) {
    api.providers.snapshot = async () => ({
      entries: [{ provider: "other", status: "error" }, ...(entry ? [{ provider: "codex", ...entry }] : [])],
    });
    const result = await inspectHostViaRpc(api, [], [], { refreshProviders: ["codex"] });
    assert.equal(result.refreshOutcome, expected, JSON.stringify(entry));
  }
  api.providers.snapshot = async () => ({ entries: [{ provider: "codex", status: "loading" }] });
  const mixed = await inspectHostViaRpc(api, [], [], { refreshProviders: ["absent", "codex"] });
  assert.equal(mixed.refreshOutcome, "timeout");
});

test("disabled fallback providers keep their diagnostic reason without failing a refresh", async (t) => {
  const { api, coordinator } = pushFixture();
  t.after(() => coordinator.clear());
  api.providers.refresh = async () => ({ acknowledged: true });
  api.providers.listAvailable = async () => ({
    providers: [{ provider: "codex", enabled: false, available: false, reason: "disabled" }],
  });
  const result = await inspectHostViaRpc(api, [], [], { refreshProviders: ["codex"] });
  assert.equal(result.refreshOutcome, "refreshed");
  assert.equal(result.providers[0].enabled, false);
  assert.equal(result.providers[0].error, "disabled");
  assert.equal(result.catalog.codex, undefined);
});

test("refresh timeout and error take a short snapshot without falling through to a second discovery", async (t) => {
  const { api, coordinator } = pushFixture();
  t.after(() => coordinator.clear());
  let fallbacks = 0;
  let waits = 0;
  const hang = () => new Promise<never>(() => {});
  api.providers.listAvailable = async () => { fallbacks++; return { providers: [] }; };
  api.providers.waitForReady = async () => { waits++; return {}; };
  const options = { refreshProviders: ["codex"], refreshTimeoutMs: 10, snapshotTimeoutMs: 10 };
  const start = Date.now();
  api.providers.refresh = api.providers.snapshot = hang;
  const timed = await inspectHostViaRpc(api, [], [], options);
  assert.equal(timed.refreshOutcome, "timeout");
  api.providers.refresh = () => { throw Error("refresh failed"); };
  const failed = await inspectHostViaRpc(api, [], [], options);
  assert.equal(failed.refreshOutcome, "provider_error");
  api.providers.snapshot = async () => ({ entries: [{ provider: "codex", status: "loading" }] });
  const partial = await inspectHostViaRpc(api, [], [], options);
  assert.equal(partial.refreshOutcome, "provider_error");
  assert.equal(fallbacks, 0);
  assert.equal(waits, 0);
  assert.ok(Date.now() - start < 2_000);
});

test("the refresh deadline is shared by snapshot, readiness and successive provider batches", async (t) => {
  const { api, coordinator } = pushFixture();
  t.after(() => coordinator.clear());
  let elapsed = 0;
  t.mock.method(Date, "now", () => elapsed);
  const queries: string[] = [];
  const waits: number[] = [];
  api.providers.refresh = async () => { elapsed += 11_000; };
  const entries = ["codex", "other"].map((provider) => ({ provider, status: "loading" }));
  api.providers.snapshot = async () => { elapsed += 9_000; return { entries }; };
  api.providers.waitForReady = async ({ timeoutMs }: { timeoutMs: number }) => {
    waits.push(timeoutMs);
    elapsed += 1_000;
    return { entries };
  };
  api.providers.listModels = async (id: string) => {
    queries.push(id);
    elapsed += 1_000;
    return { models: [{ id: "model" }] };
  };
  api.providers.listAvailable = async () => { queries.push("fallback"); return { providers: [] }; };
  const result = await inspectHostViaRpc(api, [], [], { refreshProviders: ["codex", "other"], concurrency: 1 });
  assert.deepEqual(waits, [2_000]);
  assert.deepEqual(queries, ["codex"]);
  assert.equal(result.refreshOutcome, "timeout");
});
