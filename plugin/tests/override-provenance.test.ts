import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import "./setup.ts";
import { EnrollmentLeaseCoordinator, HostOverrideStore, ObservationStore } from "../server/coordinator.ts";
import { EMBEDDED_SYNC_PY } from "../server/embedded-sync-py.ts";
import { HubManager } from "../server/hub-manager.ts";
import type { HubSnapshot } from "../server/hub-sync.ts";
import type { PaseoApi } from "../server/hub-manager-types.ts";
import { buildRemotePushLauncher, encodeFramedJson } from "../shared/frame-codec.ts";
import { executeHubSnapshotPush, type RemoteApi } from "../shared/remote-ops.ts";
import { PolicySchema } from "../shared/settings.ts";

const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const TEST_REPO = "https://example.invalid/acme/provenance-kit.git";

interface HarnessCatalog {
  providers: Array<{ id: string; available: boolean; modes?: Array<{ id: string; label: string }> }>;
  models: Record<string, Array<{ id: string; label?: string; thinkingOptions?: string[] }>>;
}

interface RealTargetHarness {
  root: string;
  paseoHome: string;
  stateDir: string;
  fakeCli: string;
  catalog: HarnessCatalog;
  cleanup: () => void;
  readConfig: () => { daemon: { agentProfiles: Array<Record<string, unknown>> } };
  readHostJson: () => Record<string, unknown>;
  makeHostClient: (serverId: string) => RemoteApi & { dispose: () => Promise<void> };
}

function buildFakeCliScript(serverId: string, catalogPath: string): string {
  return `#!/usr/bin/env python3
import json, sys
from pathlib import Path
args = sys.argv[1:]
home = Path(args[args.index("--home") + 1])
cfg_path = home / "config.json"
cat = json.loads(Path(${JSON.stringify(catalogPath)}).read_text(encoding="utf-8"))
cmd = [a for i, a in enumerate(args) if a not in ("--json", "--home") and (i == 0 or args[i - 1] != "--home")]
if cmd[:2] == ["daemon", "status"]:
    print(json.dumps({"connectedDaemon": "reachable", "home": str(home), "serverId": ${JSON.stringify(serverId)}, "daemonVersion": "0.16.1"}))
elif cmd[:2] == ["provider", "ls"]:
    print(json.dumps([{"provider": p["id"], "status": "available" if p.get("available") else "unavailable", "enabled": "Enabled" if p.get("available") else "Disabled"} for p in cat["providers"]]))
elif cmd[:2] == ["provider", "models"]:
    prov = cmd[2]
    print(json.dumps([{"id": m["id"], "thinkingOptionIds": m.get("thinkingOptions", [])} for m in cat["models"].get(prov, [])]))
elif cmd[:1] == ["reload"]:
    print(json.dumps({"appliedPaths": [], "restartRequiredPaths": [], "overrideControlledPaths": []}))
elif cmd[:3] == ["daemon", "config", "get"]:
    cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    val = cfg.get("daemon", {}).get("agentProfiles", [])
    print(json.dumps({"value": val}))
elif cmd[:3] in (["daemon", "config", "set"], ["daemon", "config", "unset"]):
    cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    parts = cmd[3].split(".")
    cur = cfg
    for part in parts[:-1]:
        cur = cur.setdefault(part, {})
    if cmd[2] == "set":
        cur[parts[-1]] = json.loads(cmd[4])
    else:
        cur.pop(parts[-1], None)
    cfg_path.write_text(json.dumps(cfg, indent=2), encoding="utf-8")
    print(json.dumps({"appliedPaths": [cmd[3]], "restartRequiredPaths": [], "overrideControlledPaths": []}))
else:
    sys.stderr.write(f"unexpected cmd: {cmd}\\n")
    sys.exit(2)
`;
}

function makeRealTargetHarness(serverId: string, initialCatalog: HarnessCatalog): RealTargetHarness {
  const root = mkdtempSync(join(tmpdir(), "paseo-prov-e2e-"));
  const paseoHome = join(root, "paseo-home");
  const fakeHome = join(root, "fake-user-home");
  const stateDir = join(fakeHome, ".paseo-shared");
  const catalogPath = join(root, "catalog.json");
  mkdirSync(paseoHome, { recursive: true });
  mkdirSync(fakeHome, { recursive: true });
  writeFileSync(
    join(paseoHome, "config.json"),
    JSON.stringify({ version: 1, daemon: { agentProfiles: [] } }, null, 2),
  );
  const catalog: HarnessCatalog = structuredClone(initialCatalog);
  const writeCatalog = () => writeFileSync(catalogPath, JSON.stringify(catalog));
  writeCatalog();

  const fakeCli = join(root, "fake-paseo.py");
  writeFileSync(fakeCli, buildFakeCliScript(serverId, catalogPath));
  chmodSync(fakeCli, 0o755);

  const makeHostClient = (sid: string): RemoteApi & { dispose: () => Promise<void> } => ({
    config: {
      get: async () => ({ config: JSON.parse(readFileSync(join(paseoHome, "config.json"), "utf8")).daemon }),
    },
    providers: {
      listAvailable: async () => ({
        providers: catalog.providers.map((p) => ({
          provider: p.id,
          available: p.available,
          status: p.available ? "ready" : "unavailable",
          enabled: p.available,
          modes: p.modes ?? [],
        })),
      }),
      listModels: async (prov: string) => ({
        models: (catalog.models[prov] ?? []).map((m) => ({
          id: m.id,
          label: m.label,
          thinkingOptions: m.thinkingOptions ?? [],
        })),
      }),
    },
    workspaces: {
      list: async () => ({ entries: [{ id: "w1", workspaceDirectory: root, archivingAt: null }] }),
    },
    projects: { list: async () => ({ projects: [] }) },
    terminals: {
      create: async (opts) => {
        writeCatalog();
        const env = { ...process.env, HOME: fakeHome, PASEO_HOME: paseoHome, PASEO_CLI: fakeCli };
        const child = spawn(opts.command ?? "/bin/sh", opts.args ?? [], { cwd: opts.cwd, env });
        let out = "";
        let alive = true;
        child.stdout.on("data", (d: Buffer) => {
          out += d.toString("utf8");
        });
        child.stderr.on("data", (d: Buffer) => {
          out += d.toString("utf8");
        });
        child.on("close", () => {
          alive = false;
        });
        return {
          capture: async () => ({ lines: out.split(/\r?\n/) }),
          refresh: async () => alive,
          write: async (chunk: string) => {
            if (child.stdin.writable) child.stdin.write(chunk);
            return chunk.length;
          },
          kill: async () => {
            if (alive) child.kill("SIGTERM");
          },
        };
      },
    },
    dispose: async () => {
      void sid;
    },
  });

  const hostJsonPath = join(stateDir, "host.json");
  return {
    root,
    paseoHome,
    stateDir,
    fakeCli,
    catalog,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
    readConfig: () => JSON.parse(readFileSync(join(paseoHome, "config.json"), "utf8")),
    readHostJson: () => (existsSync(hostJsonPath) ? JSON.parse(readFileSync(hostJsonPath, "utf8")) : {}),
    makeHostClient,
  };
}

function makeSnapshot(
  sourceRevision: string,
  profiles: HubSnapshot["bundle"]["profiles"],
  syncPy: string = EMBEDDED_SYNC_PY,
): HubSnapshot {
  return {
    version: 1,
    repository: TEST_REPO,
    branch: "main",
    sourceRevision,
    privateRevision: sourceRevision,
    fetchedAt: new Date().toISOString(),
    syncPy,
    bundle: {
      version: 1,
      enable_paseo_tools: true,
      profiles,
      files: { "demo/SKILL.md": "# Demo\n" },
      source_revision: sourceRevision,
      prompt_locale: "en",
    },
    skills: ["demo"],
    payloadSha256: "0".repeat(64),
  };
}

function makeHubContext(
  target: RealTargetHarness,
  serverId: string,
  getSnapshot: () => HubSnapshot,
) {
  const leases = new EnrollmentLeaseCoordinator();
  const store = new ObservationStore(null);
  const overrideStore = new HostOverrideStore(null);
  const policy = PolicySchema.parse({ repository: TEST_REPO, branch: "main", hubAutoPush: true });
  const settings = {
    read: async () => ({ status: "ready" as const, revision: "r1", values: policy }),
    subscribe: () => () => {},
  };
  const hub = new HubManager({
    leases,
    store,
    overrideStore,
    settings: settings as unknown as ConstructorParameters<typeof HubManager>[0]["settings"],
    fetchSnapshot: async () => getSnapshot(),
    autoPushPollMs: 0,
  });
  const paseo = {
    hosts: {
      list: async () => ({
        self: null,
        hosts: [
          {
            registrationId: "reg_1",
            serverId,
            label: "node-1",
            status: "online" as const,
            enabled: true,
            targetDescription: "lan",
          },
        ],
      }),
      client: async (sid: string) => target.makeHostClient(sid),
      remove: async () => {},
    },
  } as unknown as PaseoApi;
  return { leases, store, overrideStore, hub, paseo };
}

test("G1 & G2 real E2E: default change A->B converges without ghost pin, while explicit pin equal to default survives and clears on explicit null", { skip: process.platform === "win32" }, async () => {
  const sid = "srv_g1_g2";
  const target = makeRealTargetHarness(sid, {
    providers: [
      { id: "codex", available: true },
      { id: "antigravity", available: true },
    ],
    models: {
      codex: [{ id: "gpt-6.1-sol", thinkingOptions: ["high"] }],
      antigravity: [{ id: "gemini-4-neon", thinkingOptions: ["high"] }],
    },
  });
  try {
    let currentSnap = makeSnapshot("1".repeat(40), [
      { id: "worker", name: "Worker", provider: "codex", model: "gpt-6.1-sol", thinkingOptionId: "high" },
      { id: "pinned", name: "Pinned", provider: "codex", model: "gpt-6.1-sol", thinkingOptionId: "high" },
    ]);
    const { hub, paseo, overrideStore, leases } = makeHubContext(target, sid, () => currentSnap);

    // 1. Push Rev 1: worker follows default, pinned gets explicit pin EQUAL to today's default!
    const push1 = await hub.pushHost(paseo, {
      targetServerId: sid,
      clientInstanceId: "c1",
      profileOverrides: { pinned: { provider: "codex", model: "gpt-6.1-sol", thinkingOptionId: "high" } },
    });
    assert.equal(push1.observation.status, "applied");
    assert.equal(overrideStore.get(sid)?.roles.worker, undefined);
    assert.equal(overrideStore.get(sid)?.roles.pinned?.source, "explicit");
    assert.equal(push1.inspection?.roleStatuses.find((r) => r.id === "worker")?.overrideSource, null);
    assert.equal(push1.inspection?.roleStatuses.find((r) => r.id === "pinned")?.overrideSource, "explicit");

    // 2. Kit default moves codex/gpt-6.1-sol -> antigravity/gemini-4-neon on BOTH roles.
    currentSnap = makeSnapshot("2".repeat(40), [
      { id: "worker", name: "Worker", provider: "antigravity", model: "gemini-4-neon", thinkingOptionId: "high" },
      { id: "pinned", name: "Pinned", provider: "antigravity", model: "gemini-4-neon", thinkingOptionId: "high" },
    ]);
    hub.bindRuntime(paseo);
    const autoRes = await hub.maybeRunScheduledAutoPush(true);
    assert.deepEqual(autoRes.pushed, [sid]);

    const profilesAfter = target.readConfig().daemon.agentProfiles;
    // G1: worker MUST converge to antigravity/gemini-4-neon with NO ghost pin in host.json!
    assert.equal(profilesAfter.find((p) => p.id === "worker")?.model, "gemini-4-neon");
    // G2: pinned MUST stay on codex/gpt-6.1-sol!
    assert.equal(profilesAfter.find((p) => p.id === "pinned")?.model, "gpt-6.1-sol");
    const hostAfter = target.readHostJson() as {
      profile_overrides?: Record<string, unknown>;
      profile_override_meta?: Record<string, { source: string }>;
    };
    assert.equal(hostAfter.profile_overrides?.worker, undefined);
    assert.equal(hostAfter.profile_override_meta?.pinned?.source, "explicit");

    // 3. Explicit null ("Follow Kit default") clears pinned and removes BOTH keys from host.json!
    const pushClear = await hub.pushHost(paseo, {
      targetServerId: sid,
      clientInstanceId: "c1",
      profileOverrides: { pinned: null },
    });
    assert.equal(pushClear.observation.status, "applied");
    assert.equal(target.readConfig().daemon.agentProfiles.find((p) => p.id === "pinned")?.model, "gemini-4-neon");
    const hostFinal = target.readHostJson();
    assert.equal(hostFinal.profile_overrides, undefined);
    assert.equal(hostFinal.profile_override_meta, undefined);

    hub.dispose();
    leases.clear();
  } finally {
    target.cleanup();
  }
});

test("G3, G6, Edge Case 3 & Edge Case 7 real E2E: unavailable new default records auto fallback, same-revision provider return auto-heals once, and broken explicit pin suspends cleanly", { skip: process.platform === "win32" }, async () => {
  const sid = "srv_edge_3_7";
  const target = makeRealTargetHarness(sid, {
    providers: [
      { id: "codex", available: true },
      { id: "antigravity", available: false },
    ],
    models: {
      codex: [{ id: "gpt-6.1-sol", thinkingOptions: ["high"] }],
      antigravity: [],
    },
  });
  try {
    let currentSnap = makeSnapshot("a".repeat(40), [
      { id: "worker", name: "Worker", provider: "codex", model: "gpt-6.1-sol", thinkingOptionId: "high" },
    ]);
    const { hub, paseo, overrideStore, leases } = makeHubContext(target, sid, () => currentSnap);
    await hub.pushHost(paseo, { targetServerId: sid, clientInstanceId: "c1" });

    // Edge Case 3: Default moves codex/gpt-6.1-sol -> antigravity/gemini-4-neon while antigravity is unavailable!
    // Must succeed by keeping codex/gpt-6.1-sol as source="auto" fallback.
    currentSnap = makeSnapshot("b".repeat(40), [
      { id: "worker", name: "Worker", provider: "antigravity", model: "gemini-4-neon", thinkingOptionId: "high" },
    ]);
    const pushFallback = await hub.pushHost(paseo, { targetServerId: sid, clientInstanceId: "c1" });
    assert.equal(pushFallback.observation.status, "applied");
    assert.equal(target.readConfig().daemon.agentProfiles[0]?.model, "gpt-6.1-sol");
    assert.equal(overrideStore.get(sid)?.roles.worker?.source, "auto");
    assert.equal(pushFallback.inspection?.roleStatuses[0]?.overrideSource, "auto");

    // Edge Case 7: Provider antigravity becomes available at the SAME sourceRevision!
    target.catalog.providers[1].available = true;
    target.catalog.models.antigravity = [{ id: "gemini-4-neon", thinkingOptions: ["high"] }];

    // inspectHost detects auto + defaultAvailable -> marks convergeableRevisions!
    const inspected = await hub.inspectHost(paseo, { targetServerId: sid });
    assert.equal(inspected.roleStatuses[0]?.overrideSource, "auto");
    assert.equal(inspected.roleStatuses[0]?.defaultAvailable, true);

    hub.bindRuntime(paseo);
    const healRes = await hub.maybeRunScheduledAutoPush(true);
    assert.deepEqual(healRes.pushed, [sid], "same-revision auto-adapted host MUST self-heal when provider returns");
    assert.equal(target.readConfig().daemon.agentProfiles[0]?.model, "gemini-4-neon");
    assert.equal(target.readHostJson().profile_overrides, undefined);
    assert.equal(target.readHostJson().profile_override_meta, undefined);

    // Next tick MUST skip (convergeableRevisions cleared after push)!
    const nextTick = await hub.maybeRunScheduledAutoPush(true);
    assert.deepEqual(nextTick.pushed, []);
    assert.deepEqual(nextTick.skipped, [sid]);

    // G6: Explicit pin that later disappears from catalog moves to suspendedOverride (not deleted!)
    await hub.pushHost(paseo, {
      targetServerId: sid,
      clientInstanceId: "c1",
      profileOverrides: { worker: { provider: "codex", model: "gpt-6.1-sol", thinkingOptionId: "high" } },
    });
    assert.equal(overrideStore.get(sid)?.roles.worker?.source, "explicit");
    target.catalog.models.codex = [];
    const pushSuspend = await hub.pushHost(paseo, { targetServerId: sid, clientInstanceId: "c1" });
    assert.equal(pushSuspend.observation.status, "applied");
    assert.equal(target.readConfig().daemon.agentProfiles[0]?.model, "gemini-4-neon");
    assert.equal(overrideStore.get(sid)?.roles.worker?.suspended?.model, "gpt-6.1-sol");
    assert.equal(pushSuspend.inspection?.roleStatuses[0]?.suspendedOverride?.model, "gpt-6.1-sol");

    // G6 follow-up: subsequent auto-push after Kit default changes preserves suspended pin in host.json & HostOverrideStore!
    target.catalog.models.antigravity.push({ id: "gemini-4-pro", thinkingOptions: ["high"] });
    currentSnap = makeSnapshot("c".repeat(40), [
      { id: "worker", name: "Worker", provider: "antigravity", model: "gemini-4-pro", thinkingOptionId: "high" },
    ]);
    const followUpRes = await hub.maybeRunScheduledAutoPush(true);
    assert.deepEqual(followUpRes.pushed, [sid]);
    assert.equal(target.readConfig().daemon.agentProfiles[0]?.model, "gemini-4-pro");
    assert.equal(target.readHostJson().profile_overrides, undefined);
    const hostAfterSusp = target.readHostJson() as {
      profile_override_meta?: Record<string, { suspended?: { model?: string } }>;
    };
    assert.equal(hostAfterSusp.profile_override_meta?.worker?.suspended?.model, "gpt-6.1-sol");
    assert.equal(overrideStore.get(sid)?.roles.worker?.suspended?.model, "gpt-6.1-sol");

    hub.dispose();
    leases.clear();
  } finally {
    target.cleanup();
  }
});

test("G8 real E2E: custom older sync.py without resolve_host_overrides falls back to merge_overrides cleanly", { skip: process.platform === "win32" }, async () => {
  const sid = "srv_old_sync";
  const target = makeRealTargetHarness(sid, {
    providers: [{ id: "codex", available: true }],
    models: {
      codex: [
        { id: "gpt-5.4", thinkingOptions: ["high"] },
        { id: "gpt-5.2", thinkingOptions: ["high"] },
      ],
    },
  });
  try {
    // Strip resolve_host_overrides from embedded sync.py to simulate an older custom private repo sync.py
    const olderSyncPy = EMBEDDED_SYNC_PY.replace("def resolve_host_overrides(", "def _legacy_disabled_resolve(");
    const snap = makeSnapshot(
      "c".repeat(40),
      [{ id: "r1", name: "Role 1", provider: "codex", model: "gpt-5.4", thinkingOptionId: "high" }],
      olderSyncPy,
    );
    const { hub, paseo, overrideStore, leases } = makeHubContext(target, sid, () => snap);
    const pushed = await hub.pushHost(paseo, {
      targetServerId: sid,
      clientInstanceId: "c1",
      profileOverrides: { r1: { provider: "codex", model: "gpt-5.2", thinkingOptionId: "high" } },
    });
    assert.equal(pushed.observation.status, "applied");
    assert.equal(target.readConfig().daemon.agentProfiles[0]?.model, "gpt-5.2");
    // Older sync.py does not emit override_meta -> HostOverrideStore stays un-mirrored, inspection tags adapted row as "legacy" (Pre-A B5)!
    assert.equal(overrideStore.get(sid), null);
    assert.equal(pushed.inspection?.roleStatuses[0]?.overrideSource, "legacy");

    hub.dispose();
    leases.clear();
  } finally {
    target.cleanup();
  }
});

test("G9: HostOverrideStore atomic persistence, corrupt backup, symlink/credential rejection, onTargetOverrides guards, and Edge Case 1 mirrored pin blocker resolution", { skip: process.platform === "win32" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "paseo-ovstore-"));
  try {
    const file = join(dir, "host-overrides.json");
    const store1 = new HostOverrideStore(file);
    store1.syncFromTarget("srv_1", {
      r1: { source: "explicit", override: { provider: "codex", model: "gpt-5.4" } },
    });
    assert.equal(statSync(file).mode & 0o777, 0o600);

    // Reload from disk
    const store2 = new HostOverrideStore(file);
    assert.equal(store2.get("srv_1")?.authoritative, true);
    assert.equal(store2.get("srv_1")?.roles.r1?.override?.model, "gpt-5.4");

    // Credential-like and unknown keys rejected
    assert.throws(
      () => store2.syncFromTarget("srv_1", { r1: { source: "explicit", apiToken: "secret" } }),
      /Sensitive/,
    );
    assert.throws(
      () => store2.syncFromTarget("srv_1", { r1: { source: "explicit", extraKey: "nope" } }),
      /Unsupported/,
    );

    // Corrupt JSON backed up and recovered cleanly
    writeFileSync(file, "{corrupt-json");
    const store3 = new HostOverrideStore(file);
    assert.deepEqual(store3.list(), []);
    assert.ok(readdirSync(dir).some((f) => f.startsWith("host-overrides.json.corrupt.")));

    // Symlink file & symlink parent rejected
    const targetFile = join(dir, "real.json");
    writeFileSync(targetFile, "[]");
    const symFile = join(dir, "sym.json");
    symlinkSync(targetFile, symFile);
    assert.throws(() => new HostOverrideStore(symFile), /symlink/i);

    const realSub = join(dir, "real-sub");
    mkdirSync(realSub);
    const symDir = join(dir, "sym-sub");
    symlinkSync(realSub, symDir);
    assert.throws(() => new HostOverrideStore(join(symDir, "overrides.json")), /symlink/i);

    // executeHubSnapshotPush: strips override_meta from ObservationStore AND skips onTargetOverrides on status="failed"
    const obsStore = new ObservationStore(null);
    const leases = new EnrollmentLeaseCoordinator();
    let capturedMeta: Record<string, unknown> | null = null;
    const makeRpc = () => async (contract: { name: string }, input: unknown) => {
      if (contract.name === "paseoshared.lease.claim") return leases.claim(input as Parameters<typeof leases.claim>[0]);
      if (contract.name === "paseoshared.lease.release") return leases.release(input as Parameters<typeof leases.release>[0]);
      if (contract.name === "paseoshared.observation.record") return obsStore.record(input);
      throw Error(`unexpected rpc ${contract.name}`);
    };
    const makeTerminalApi = (resp: Record<string, unknown>): RemoteApi => ({
      config: { get: async () => ({ config: {} }) },
      providers: { listAvailable: async () => ({ providers: [] }), listModels: async () => ({ models: [] }) },
      workspaces: { list: async () => ({ entries: [{ id: "w1", workspaceDirectory: dir, archivingAt: null }] }) },
      projects: { list: async () => ({ projects: [] }) },
      terminals: {
        create: async (opts) => {
          const reqId = (buildRemotePushLauncher(dir, { requestId: "dummy", expectedServerId: "srv_1" }), opts.name ?? "");
          void reqId;
          // Extract real requestId from base64 options inside launcher or intercept via lease:
          const activeReq = lastReq;
          let pushed = false;
          return {
            capture: async () =>
              pushed
                ? { lines: encodeFramedJson(activeReq, resp) }
                : { lines: [`@@PASEO_PUSH_READY:${activeReq}@@`] },
            refresh: async () => true,
            write: async (s: string) => {
              if (s.includes("@@PASEO_PUSH_END:")) pushed = true;
              return s.length;
            },
            kill: async () => {},
          };
        },
      },
    });
    let lastReq = "";
    const origClaim = leases.claim.bind(leases);
    leases.claim = (q) => {
      const r = origClaim(q);
      if (r.granted && r.requestId) lastReq = r.requestId;
      return r;
    };

    await executeHubSnapshotPush(
      makeTerminalApi({
        status: "failed",
        error: "Model unavailable: codex/x",
        server_id: "srv_fail_meta",
        override_meta: { r1: { source: "explicit", override: { provider: "codex", model: "x" } } },
        blockers: [],
      }),
      makeRpc() as Parameters<typeof executeHubSnapshotPush>[1],
      {
        targetServerId: "srv_fail_meta",
        clientInstanceId: "c1",
        compressedPayload: new Uint8Array([1, 2, 3]),
        sourceRevision: "d".repeat(40),
        sleep: async () => {},
        onTargetOverrides: (m) => {
          capturedMeta = m;
        },
      },
    );
    assert.equal(capturedMeta, null, "failed push MUST NOT call onTargetOverrides");
    assert.equal(Object.hasOwn(obsStore.list()[0], "override_meta"), false, "override_meta must NEVER enter ObservationStore");

    // Edge Case 1: Mirrored explicit pin resolves missing-from-config blocker in BOTH inspectHost and pushHost!
    const sidE1 = "srv_edge_1";
    const targetE1 = makeRealTargetHarness(sidE1, {
      providers: [
        { id: "codex", available: true },
        { id: "antigravity", available: false },
      ],
      models: {
        codex: [{ id: "gpt-5.4", thinkingOptions: ["high"] }],
        antigravity: [],
      },
    });
    try {
      const snapE1 = makeSnapshot("e".repeat(40), [
        { id: "r1", name: "Role 1", provider: "antigravity", model: "gemini-4-neon", thinkingOptionId: "high" },
      ]);
      // Seed host.json on target AND mirror in HostOverrideStore, while config.json has NO r1 profile yet!
      mkdirSync(targetE1.stateDir, { recursive: true });
      const pinRow = { provider: "codex", model: "gpt-5.4", thinkingOptionId: "high" };
      // Push once via raw overrideStore mirror + target host.json
      const { hub, paseo, overrideStore, leases: l2 } = makeHubContext(targetE1, sidE1, () => snapE1);
      overrideStore.syncFromTarget(sidE1, { r1: { source: "explicit", override: pinRow } });
      writeFileSync(
        join(targetE1.stateDir, "host.json"),
        JSON.stringify({
          expected_server_id: sidE1,
          profile_overrides: { r1: pinRow },
        }),
      );
      const inspectedE1 = await hub.inspectHost(paseo, { targetServerId: sidE1 });
      assert.deepEqual(
        inspectedE1.observation?.rpcBlockers,
        [],
        "mirrored valid explicit pin must resolve missing-from-config MODEL_OVERRIDE_REQUIRED in inspectHost",
      );
      const pushedE1 = await hub.pushHost(paseo, { targetServerId: sidE1, clientInstanceId: "c1" });
      assert.equal(pushedE1.observation.status, "applied");
      assert.equal(targetE1.readConfig().daemon.agentProfiles[0]?.model, "gpt-5.4");

      // removeHost cleans HostOverrideStore
      await hub.removeHost(paseo, { registrationId: "reg_1", serverId: sidE1 });
      assert.equal(overrideStore.get(sidE1), null);

      hub.dispose();
      l2.clear();
    } finally {
      targetE1.cleanup();
    }
    leases.clear();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("G9 hostGen guard: removeHost during in-flight push prevents stale onTargetOverrides from resurrecting HostOverrideStore", async () => {
  const sid = "srv_gen_race";
  const leases = new EnrollmentLeaseCoordinator();
  const store = new ObservationStore(null);
  const overrideStore = new HostOverrideStore(null);
  const policy = PolicySchema.parse({ repository: TEST_REPO, branch: "main", hubAutoPush: true });
  const snap = makeSnapshot("f".repeat(40), [
    { id: "r1", name: "Role 1", provider: "codex", model: "gpt-5.4", thinkingOptionId: "high" },
  ]);
  const hub = new HubManager({
    leases,
    store,
    overrideStore,
    settings: {
      read: async () => ({ status: "ready" as const, revision: "r1", values: policy }),
      subscribe: () => () => {},
    } as unknown as ConstructorParameters<typeof HubManager>[0]["settings"],
    fetchSnapshot: async () => snap,
    autoPushPollMs: 0,
  });

  let lastReq = "";
  const origClaim = leases.claim.bind(leases);
  leases.claim = (q) => {
    const res = origClaim(q);
    if (res.granted && res.requestId) lastReq = res.requestId;
    return res;
  };

  let releasePush!: () => void;
  const pushHold = new Promise<void>((r) => {
    releasePush = r;
  });
  let terminalEntered!: () => void;
  const atTerminal = new Promise<void>((r) => {
    terminalEntered = r;
  });

  const paseo = {
    hosts: {
      list: async () => ({ self: null, hosts: [] }),
      remove: async () => {},
      client: async () => ({
        config: { get: async () => ({ config: { agentProfiles: [] } }) },
        providers: {
          listAvailable: async () => ({ providers: [{ provider: "codex", available: true }] }),
          listModels: async () => ({ models: [{ id: "gpt-5.4", thinkingOptions: ["high"] }] }),
        },
        workspaces: { list: async () => ({ entries: [{ id: "w1", workspaceDirectory: "/tmp/work", archivingAt: null }] }) },
        projects: { list: async () => ({ projects: [] }) },
        terminals: {
          create: async () => {
            const req = lastReq;
            let sent = false;
            return {
              capture: async () => {
                if (!sent) return { lines: [`@@PASEO_PUSH_READY:${req}@@`] };
                terminalEntered();
                await pushHold;
                return {
                  lines: encodeFramedJson(req, {
                    status: "applied",
                    digest: "a".repeat(64),
                    source_revision: snap.sourceRevision,
                    target_revision: snap.sourceRevision,
                    server_id: sid,
                    sync_mode: "hub_push",
                    blockers: [],
                    override_meta: { r1: { source: "explicit", override: { provider: "codex", model: "gpt-5.4" } } },
                  }),
                };
              },
              refresh: async () => true,
              write: async (s: string) => {
                if (s.includes("@@PASEO_PUSH_END:")) sent = true;
                return s.length;
              },
              kill: async () => {},
            };
          },
        },
        dispose: async () => {},
      }),
    },
  } as unknown as PaseoApi;

  const pushPromise = hub.pushHost(paseo, {
    targetServerId: sid,
    clientInstanceId: "c1",
    profileOverrides: { r1: { provider: "codex", model: "gpt-5.4", thinkingOptionId: "high" } },
  });
  await atTerminal;
  await hub.removeHost(paseo, { registrationId: "reg_race", serverId: sid });
  releasePush();
  await pushPromise;

  assert.equal(overrideStore.get(sid), null, "hostGen guard must block stale onTargetOverrides after removeHost");
  hub.dispose();
  leases.clear();
});

test("Static guard: plugin/client/role-override-badges.tsx contains strictly ZERO React hook calls", () => {
  const badgesSrc = readFileSync(join(REPO_ROOT, "plugin/client/role-override-badges.tsx"), "utf8");
  const hookMatches = badgesSrc.match(/\buse[A-Z]\w*\s*\(/g);
  assert.equal(hookMatches, null, `role-override-badges.tsx must have 0 React hooks, found: ${hookMatches}`);
});

test("Review regression (Lens A): role IDs matching sensitive substrings (secret-scanner, env-doctor, tokenizer) succeed in HostOverrideStore & full push while nested credential keys/values remain rejected", { skip: process.platform === "win32" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "paseo-roleid-sens-"));
  const sid = "srv_sens_roleids";
  const target = makeRealTargetHarness(sid, {
    providers: [{ id: "codex", available: true }],
    models: {
      codex: [
        { id: "gpt-5.4", thinkingOptions: ["high"] },
        { id: "gpt-5.2", thinkingOptions: ["high"] },
      ],
    },
  });
  try {
    const file = join(dir, "host-overrides.json");
    const diskStore = new HostOverrideStore(file);
    diskStore.syncFromTarget(sid, {
      "secret-scanner": { source: "explicit", override: { provider: "codex", model: "gpt-5.2" } },
      "env-doctor": { source: "auto", override: { provider: "codex", model: "gpt-5.2" } },
      tokenizer: { source: "legacy", override: { provider: "codex", model: "gpt-5.2" } },
    });
    // Reload from disk must also succeed for these role IDs!
    const reloaded = new HostOverrideStore(file);
    assert.equal(reloaded.get(sid)?.roles["secret-scanner"]?.override?.model, "gpt-5.2");
    assert.equal(reloaded.get(sid)?.roles["env-doctor"]?.source, "auto");
    assert.equal(reloaded.get(sid)?.roles.tokenizer?.source, "legacy");

    // Nested credential-like keys & paseo:// pairing values inside an entry MUST still be rejected!
    assert.throws(
      () => reloaded.syncFromTarget(sid, { "secret-scanner": { source: "explicit", apiToken: "tok" } }),
      /Sensitive/,
    );
    assert.throws(
      () => reloaded.syncFromTarget(sid, { "env-doctor": { source: "explicit", password: "pw" } }),
      /Sensitive/,
    );
    assert.throws(
      () =>
        reloaded.syncFromTarget(sid, {
          tokenizer: { source: "explicit", override: { provider: "codex", model: "paseo://pair#secret" } },
        }),
      /Sensitive/,
    );

    // Full end-to-end Hub push with secret-scanner, env-doctor, tokenizer role IDs!
    const snap = makeSnapshot("9".repeat(40), [
      { id: "secret-scanner", name: "Secret Scanner", provider: "codex", model: "gpt-5.4", thinkingOptionId: "high" },
      { id: "env-doctor", name: "Env Doctor", provider: "codex", model: "gpt-5.4", thinkingOptionId: "high" },
      { id: "tokenizer", name: "Tokenizer", provider: "codex", model: "gpt-5.4", thinkingOptionId: "high" },
    ]);
    const { hub, paseo, overrideStore, leases } = makeHubContext(target, sid, () => snap);
    const pushed = await hub.pushHost(paseo, {
      targetServerId: sid,
      clientInstanceId: "c1",
      profileOverrides: {
        "secret-scanner": { provider: "codex", model: "gpt-5.2", thinkingOptionId: "high" },
        "env-doctor": { provider: "codex", model: "gpt-5.2", thinkingOptionId: "high" },
        tokenizer: { provider: "codex", model: "gpt-5.2", thinkingOptionId: "high" },
      },
    });
    assert.equal(pushed.observation.status, "applied");
    assert.equal(overrideStore.get(sid)?.roles["secret-scanner"]?.override?.model, "gpt-5.2");
    assert.equal(overrideStore.get(sid)?.roles["env-doctor"]?.override?.model, "gpt-5.2");
    assert.equal(overrideStore.get(sid)?.roles.tokenizer?.override?.model, "gpt-5.2");

    hub.dispose();
    leases.clear();
  } finally {
    target.cleanup();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an available DeepSeek installation is accepted for automatic overrides and manual pins",
  { skip: process.platform === "win32" }, async () => {
    const sid = "srv_pending";
    const target = makeRealTargetHarness(sid, {
      providers: [{ id: "openai", available: true }],
      models: { openai: [{ id: "deepseek-flash", thinkingOptions: ["high"] }] },
    });
    const worker = { id: "worker", name: "Worker", provider: "openai", model: "gpt-5", thinkingOptionId: "high" };
    const pin = { provider: "openai", model: "deepseek-flash", thinkingOptionId: "high" };
    const snap = makeSnapshot("a".repeat(40), [worker]);
    const { hub, paseo, overrideStore, leases } = makeHubContext(target, sid, () => snap);
    const request = { targetServerId: sid, clientInstanceId: "fixture" };
    try {
      const auto = await hub.pushHost(paseo, request);
      assert.equal(auto.appliedOverrides.worker?.model, "deepseek-flash");
      assert.equal(target.readConfig().daemon.agentProfiles[0].model, "deepseek-flash");
      assert.equal(overrideStore.get(sid)?.roles.worker?.source, "auto");

      await hub.pushHost(paseo, { ...request, profileOverrides: { worker: pin } });
      target.catalog.models.openai.push({ id: "gpt-5", thinkingOptions: ["high"] });
      const next = await hub.pushHost(paseo, request);
      assert.deepEqual(next.appliedOverrides, {});
      assert.equal(next.inspection?.blockers.length, 0);
      assert.equal(target.readConfig().daemon.agentProfiles[0].model, "deepseek-flash");
      assert.equal(overrideStore.get(sid)?.roles.worker?.source, "explicit");
    } finally {
      hub.dispose();
      leases.clear();
      target.cleanup();
    }
  });

test("DeepSeek-labeled catalog aliases remain valid automatic patch bases with empty auto_exclusions",
  { skip: process.platform === "win32" }, async () => {
    const sid = "srv_alias";
    const target = makeRealTargetHarness(sid, {
      providers: [{ id: "openai", available: true }],
      models: { openai: [{ id: "flash", thinkingOptions: ["low", "high"] }] },
    });
    const provider = "openai";
    const snap = makeSnapshot("b".repeat(40), ["worker", "manual", "fallback"].map(id => ({
      id, name: id, provider, model: id === "fallback" ? "gpt-6" : "gpt-5", thinkingOptionId: "high",
    })));
    const { hub, paseo, overrideStore, leases } = makeHubContext(target, sid, () => snap);
    const request = { targetServerId: sid, clientInstanceId: "fixture" };
    try {
      await hub.pushHost(paseo, {
        ...request, profileOverrides: { manual: { provider, model: "flash", thinkingOptionId: "high" } },
      });
      assert.equal(overrideStore.get(sid)?.roles.worker.source, "auto");
      assert.equal(overrideStore.get(sid)?.roles.worker.override?.model, "flash");
      assert.equal(overrideStore.get(sid)?.roles.manual.source, "explicit");

      target.catalog.models.openai[0].label = "DeepSeek Flash";
      target.catalog.models.openai.push({ id: "gpt-5", thinkingOptions: ["low", "high"] });
      const patch = { thinkingOptionId: "low" };
      await hub.pushHost(paseo, { ...request, profileOverrides: { worker: patch, manual: patch } });
      const installed = target.readConfig().daemon.agentProfiles;
      const profile = (id: string) => installed.find(p => p.id === id);
      assert.equal(profile("worker")?.model, "flash");
      assert.equal(profile("worker")?.thinkingOptionId, "low");
      assert.equal(profile("manual")?.model, "flash");
      assert.equal(profile("manual")?.thinkingOptionId, "low");
      assert.equal(profile("fallback")?.model, "flash");
      assert.equal(overrideStore.get(sid)?.roles.fallback.source, "auto");
      assert.equal(overrideStore.get(sid)?.roles.manual.source, "explicit");
      assert.equal(overrideStore.get(sid)?.roles.worker.override?.model, "flash");
    } finally {
      hub.dispose();
      leases.clear();
      target.cleanup();
    }
  });

test("override inspection and intent builders guard prototype keys without polluting Object.prototype", async () => {
  const { inspectHostViaRpc } = await import("../shared/remote-ops.ts");
  const { buildPushOverridePayloads, enrichInspectionWithOverrides } = await import("../server/override-intents.ts");
  const {
    validateRoleAvailability,
    validateHostOverrides,
    isMirroredPinResolvingBlocker,
  } = await import("../server/hub-host-overrides.ts");
  type OverrideMap = Record<string, import("../shared/kit-profile.ts").KitProfileOverride | null>;
  type OverrideRecord = import("../shared/contracts-overrides.ts").HostOverrideRecord;

  const assertSafeMap = (map: object, label: string) => {
    assert.equal(Object.getPrototypeOf(map), Object.prototype, `${label}: prototype mutated`);
    assert.equal(Object.hasOwn(map, "__proto__"), false, `${label}: own __proto__ key leaked`);
    assert.equal("model" in map, false, `${label}: model leaked through prototype chain`);
  };
  const makeProtoApi = (agentProfiles: unknown[]) =>
    ({
      config: { get: async () => ({ config: { agentProfiles, appendSystemPrompt: "" } }) },
      providers: {
        listAvailable: async () => ({
          providers: [{ provider: "codex", label: "Codex", available: true, enabled: true, status: "ready", modes: [] }],
        }),
        listModels: async (provider: string) => ({
          models:
            provider === "codex"
              ? [{ id: "gpt-5", label: "GPT-5", isDefault: true, thinkingOptions: [] }]
              : [],
        }),
      },
      projects: { list: async () => ({ projects: [] }) },
      workspaces: { list: async () => ({ entries: [] }), create: async () => ({}), open: async () => ({}) },
      terminals: { create: async () => { throw Error("unused"); } },
    }) as unknown as import("../shared/remote-api.ts").RemoteApi;

  // 1. Unavailable expected model on id "__proto__" reaches autoMatchedOverrides[p.id] write guard.
  const autoProfiles = [
    { id: "constructor", name: "Constructor Role", provider: "constructor", model: "m1", thinkingOptionId: null },
    { id: "__proto__", name: "Proto Role", provider: "codex", model: "gpt-4", thinkingOptionId: null },
  ];
  const autoInspection = await inspectHostViaRpc(makeProtoApi([]), autoProfiles);
  assert.equal(autoInspection.roleStatuses[0].defaultAvailable, false);
  assert.equal(autoInspection.roleStatuses[1].defaultAvailable, false);
  assert.equal(autoInspection.roleStatuses[1].autoMatch?.model, "gpt-5");
  assertSafeMap(autoInspection.autoMatchedOverrides, "autoInspection.autoMatchedOverrides");
  assertSafeMap(autoInspection.detectedOverrides, "autoInspection.detectedOverrides");

  // 2. Installed available non-default model on id "__proto__" reaches detectedOverrides[p.id] write guard.
  const detectedInspection = await inspectHostViaRpc(
    makeProtoApi([{ id: "__proto__", provider: "codex", model: "gpt-5", thinkingOptionId: null }]),
    autoProfiles,
  );
  assert.equal(detectedInspection.roleStatuses[1].state, "adapted");
  assertSafeMap(detectedInspection.detectedOverrides, "detectedInspection.detectedOverrides");
  assertSafeMap(detectedInspection.autoMatchedOverrides, "detectedInspection.autoMatchedOverrides");

  // 3. Synced "__proto__" role exercises legacyProfileOverrides[role.id] = null guard in buildPushOverridePayloads,
  //    and JSON-parsed own "__proto__" explicit/mirrored overrides exercise buildExplicitOverrides & validateHostOverrides.
  const syncedProfiles = [
    { id: "constructor", name: "Constructor Role", provider: "constructor", model: "m1", thinkingOptionId: null },
    { id: "__proto__", name: "Proto Role", provider: "codex", model: "gpt-5", thinkingOptionId: null },
  ];
  const syncedInspection = await inspectHostViaRpc(
    makeProtoApi([{ id: "__proto__", provider: "codex", model: "gpt-5", thinkingOptionId: null }]),
    syncedProfiles,
  );
  assert.equal(syncedInspection.roleStatuses[1].state, "synced");

  const mirroredProto = {
    authoritative: true,
    roles: JSON.parse('{"__proto__":{"source":"explicit","override":{"provider":"codex","model":"gpt-5"}}}'),
  } as unknown as OverrideRecord;
  assert.equal(isMirroredPinResolvingBlocker("constructor", autoInspection, mirroredProto), false);
  const enriched = enrichInspectionWithOverrides(autoInspection, mirroredProto);
  assert.equal(enriched.roleStatuses[0].overrideSource, null);

  const explicitProto = JSON.parse('{"__proto__":{"provider":"codex","model":"gpt-5"}}') as OverrideMap;
  const partialProto = JSON.parse('{"__proto__":{"thinkingOptionId":null}}') as OverrideMap;
  const protoOverridesJson = '{"__proto__":{"provider":"codex","model":"gpt-5","thinkingOptionId":null}}';
  const snapshot = makeSnapshot("c".repeat(40), syncedProfiles);
  const autoSnapshot = makeSnapshot("d".repeat(40), autoProfiles);
  const runs = [
    {
      snap: snapshot,
      insp: {
        ...syncedInspection,
        autoMatchedOverrides: JSON.parse(protoOverridesJson),
        detectedOverrides: JSON.parse(protoOverridesJson),
      },
      explicit: explicitProto,
    },
    {
      snap: autoSnapshot,
      insp: {
        ...autoInspection,
        autoMatchedOverrides: JSON.parse(protoOverridesJson),
        detectedOverrides: JSON.parse(protoOverridesJson),
      },
      explicit: partialProto,
    },
  ];
  for (const run of runs) {
    const built = buildPushOverridePayloads(run.snap, run.insp, run.explicit, true, mirroredProto);
    assert.deepEqual(built.overrideIntents.auto_exclusions, []);
    assertSafeMap(built.legacyProfileOverrides, "built.legacyProfileOverrides");
    assertSafeMap(built.appliedOverrides, "built.appliedOverrides");
    assertSafeMap(built.overrideIntents.explicit, "built.overrideIntents.explicit");
    assertSafeMap(built.overrideIntents.auto, "built.overrideIntents.auto");
    assertSafeMap(built.overrideIntents.base, "built.overrideIntents.base");
    assertSafeMap(built.overrideIntents.default_ok, "built.overrideIntents.default_ok");
    assertSafeMap(built.overrideIntents.current_ok, "built.overrideIntents.current_ok");
  }

  // 4. validateHostOverrides skips own "__proto__" key instead of validating/writing effectiveOverrides["__proto__"].
  const effectiveProto = JSON.parse(
    '{"__proto__":{"provider":"codex","model":"gpt-5","thinkingOptionId":"unsupported"}}',
  ) as OverrideMap;
  const origProtoEntry = Object.getOwnPropertyDescriptor(effectiveProto, "__proto__")?.value;
  validateHostOverrides(snapshot, autoInspection, effectiveProto, {});
  assert.equal(Object.getPrototypeOf(effectiveProto), Object.prototype);
  assert.equal(Object.getOwnPropertyDescriptor(effectiveProto, "__proto__")?.value, origProtoEntry);
  assert.equal(
    (Object.getOwnPropertyDescriptor(effectiveProto, "__proto__")?.value as { thinkingOptionId?: string })
      ?.thinkingOptionId,
    "unsupported",
  );
  assert.equal(Object.prototype.hasOwnProperty.call(Object.prototype, "model"), false);
  assert.throws(
    () => validateRoleAvailability(autoInspection, {}, true, null),
    /MODEL_OVERRIDE_REQUIRED|默认 Provider 不可用/,
  );
});
