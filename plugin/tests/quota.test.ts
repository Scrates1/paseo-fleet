import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import "./setup.ts";
import type { RemoteApi, Rpc } from "../shared/remote-api.ts";
import { buildQuotaLauncher, decodeFramedJson, encodeFramedJson } from "../shared/frame-codec.ts";

const { currentPools, hubQuotaRpc, quotaProjection } = await import("../shared/contracts-quota.ts");
const { readDeviceQuota } = await import("../shared/remote-ops-quota.ts");
const { isRouteCandidate } = await import("../shared/role-routes.ts");
const { pickAutoModel, pickSuggestedModel } = await import("../shared/remote-ops-models.ts");
const { workerTargetSettings } = await import("../shared/settings.ts");
const digest = "d".repeat(64);
const row = {
  source: "antigravity", pool: "gemini", state: "exhausted",
  fetchedAt: "2026-12-01T00:00:00.000000+00:00", expiresAt: "2026-12-02T00:00:00Z",
};
const projection = { version: 1, pools: [row] };
const deepseek = { ...row, source: "deepseek", pool: "deepseek", state: "available" };
const legacy = [
  row, { ...row, pool: "3p" },
  ...["codex", "openai", "gemini", "google"].map(source => ({ ...row, source, pool: source })),
];
const seven = { version: 1, pools: [...legacy, deepseek] };
const invalid = [
  { ...seven, pools: [...seven.pools, deepseek] },
  { ...seven, pools: [deepseek, deepseek] },
  { ...seven, account: "extra" },
  ...[{ source: "openai" }, { pool: "codex" }, { source: "antigravity" }, { state: "ready" },
    { expiresAt: "2026-02-31T00:00:00Z" }, { fetchedAt: "2026-12-01T00:00:00+01:00" },
    { balance: 12 }, { raw: {} }, { account: "extra" }, { path: "/var/tmp/example" },
  ].map(patch => ({ version: 1, pools: [row, { ...deepseek, ...patch }] })),
];

test("quota v1 accepts the six original pools plus only an independent DeepSeek balance", () => {
  assert.deepEqual(quotaProjection.parse({ version: 1, pools: legacy }).pools, legacy);
  const result = quotaProjection.parse(seven);
  assert.deepEqual(result, seven);
  assert.equal(currentPools(result.pools, Date.parse(row.expiresAt)).at(-1)?.state, "unknown");
  for (const state of ["unknown", "available", "exhausted"]) {
    const { pools } = quotaProjection.parse({ version: 1, pools: [{ ...deepseek, state }] });
    assert.equal(currentPools(pools, Date.parse(row.fetchedAt))[0].state, state);
  }
  for (const frame of invalid) assert.throws(() => quotaProjection.parse(frame));
});

const input = { targetServerId: "example", refresh: false };

test("quota is a strict projection by source and pool, expired and future evidence is unknown", () => {
  const { pools } = quotaProjection.parse(projection);
  assert.deepEqual(currentPools(pools, Date.parse(row.fetchedAt)), pools);
  assert.equal(currentPools(pools, Date.parse(row.expiresAt))[0].state, "unknown");
  assert.equal(currentPools(pools, 0)[0].state, "unknown");
  assert.equal(currentPools([{ ...pools[0], expiresAt: null }])[0].state, "unknown");
  for (const patch of [{ source: "codex" }, { source: "deepseek" }, { pool: "other" },
    { identity: "extra" }, { expiresAt: "2026-02-31T00:00:00Z" }, { fetchedAt: "2026-12-02" }]) {
    assert.throws(() => quotaProjection.parse({ version: 1, pools: [{ ...row, ...patch }] }));
  }
  assert.throws(() => quotaProjection.parse({ version: 1, pools: [row, row] }));
  assert.throws(() => hubQuotaRpc.input.parse({ ...input, command: "custom" }));
  quotaProjection.parse({ version: 1, pools: [row, { ...row, pool: "3p" }, { ...row, source: "gemini" }] });
});

test("only a mounted target with an existing safe anchor is eligible and the lease is released", async () => {
  let entries: { id: string; workspaceDirectory: string }[] = [];
  let serverId = "other";
  const calls: string[] = [];
  const rpc: Rpc = async c => {
    calls.push(c.name);
    return c.output.parse({ granted: true, leaseId: "lease", requestId: "test", released: true });
  };
  const forbidden = async (): Promise<never> => { throw Error("Unexpected remote operation"); };
  const api: RemoteApi = {
    providers: { listAvailable: forbidden, listModels: forbidden },
    config: { get: async () => ({ config: {
      appendSystemPrompt: "<!-- paseo-shared:start -->\n/var/tmp/paseo/shared-config/releases/" +
        digest + "/skills/paseo-engineering/SKILL.md\n<!-- paseo-shared:end -->",
    } }) },
    projects: { list: forbidden },
    workspaces: { list: async () => ({ entries }), create: forbidden, open: forbidden },
    terminals: { create: async () => ({
      refresh: forbidden,
      write: async (line: string) => calls.push(line),
      capture: async () => ({ lines: encodeFramedJson("test", { serverId, projection }) }),
      kill: async () => calls.push("kill"),
    }) },
  };
  const read = () => readDeviceQuota(api, rpc, input, () => {});
  await assert.rejects(read(), /existing anchor/);
  assert.deepEqual(calls, ["paseoshared.lease.claim", "paseoshared.lease.release"]);
  entries = [{ id: "existing", workspaceDirectory: "/var/tmp/project" }];
  await assert.rejects(read(), /device mismatch/);
  serverId = input.targetServerId;
  assert.equal((await read()).pools.length, 1);
  assert.deepEqual(calls.slice(-3), ["ACK\n", "kill", "paseoshared.lease.release"]);
});

test("fixed launcher verifies daemon, home, installed digest and isolated imports before cache or refresh",
  { skip: process.platform === "win32" }, () => {
    const home = mkdtempSync(join(tmpdir(), "quota-test-"));
    try {
      const root = join(home, "shared-config");
      const skill = join(root, "releases", digest, "skills", "paseo-engineering");
      const scripts = join(skill, "scripts");
      mkdirSync(scripts, { recursive: true });
      writeFileSync(join(skill, "SKILL.md"), "fixture");
      writeFileSync(join(root, "installed.json"), JSON.stringify({ version: 2, digest, skills: ["paseo-engineering"] }));
      writeFileSync(join(home, "json.py"), "raise RuntimeError('untrusted working directory')");
      writeFileSync(join(home, "paseo"), `#!/bin/sh
[ "$1 $2" = "daemon status" ] || exit 1
echo '${JSON.stringify({ connectedDaemon: "reachable", home, serverId: "example" })}'
`, { mode: 0o700 });
      const script = join(scripts, "quota_status.py");
      writeFileSync(script, `import sys,json
assert sys.flags.isolated and sys.flags.no_site and sys.dont_write_bytecode
assert sys.argv[1:] in (['--json'],['--refresh','--json'])
data=json.loads('${JSON.stringify(projection)}')
if '--refresh' in sys.argv: data['pools']=[]
print(json.dumps(data))
`);
      function run(patch = {}) {
        const launcher = buildQuotaLauncher(home, {
          requestId: "test", serverId: "example", digest, home, refresh: false, ...patch,
        });
        const text = execFileSync(launcher.command, launcher.args, {
          cwd: home, encoding: "utf8", input: "ACK\n", timeout: 5000,
          env: { HOME: home, PASEO_HOME: home, PYTHONPATH: home, PATH: home + ":/usr/local/bin:/usr/bin:/bin" },
        });
        return decodeFramedJson(text.split("\n"), "test");
      }
      assert.deepEqual(run(), { serverId: "example", projection });
      assert.deepEqual(run({ refresh: true }), { serverId: "example", projection: { version: 1, pools: [] } });
      for (const patch of [{ serverId: "other" }, { home: "/var/tmp" }, { digest: "e".repeat(64) }]) {
        assert.equal(run(patch), null);
      }
      for (const pools of [legacy, seven.pools]) {
        const data = { version: 1, pools };
        writeFileSync(script, `print('${JSON.stringify(data)}')`);
        assert.deepEqual(run(), { serverId: "example", projection: data });
      }
      for (const frame of invalid) {
        writeFileSync(script, `print('${JSON.stringify(frame)}')`);
        assert.equal(run({ refresh: true }), null);
      }
      rmSync(script);
      symlinkSync(join(home, "json.py"), script);
      assert.equal(run(), null);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

test("pending Worker target is an independent preference and never selected for automatic fallback", () => {
  assert.deepEqual(workerTargetSettings.schema.parse({}), { preferDeepSeekFlashHigh: true });
  assert.throws(() => workerTargetSettings.schema.parse({ profile: "custom" }));
  const profile = { provider: "openai", id: "worker", model: "gpt-5" };
  const candidates = [{ id: "deepseek-flash", thinkingOptions: [] }];
  assert.equal(isRouteCandidate({ provider: "deepseek", model: "deepseek-flash" }), false);
  const standalone = [{ id: "deepseek-flash", thinkingOptions: [{ id: "high", label: "High" }] }];
  assert.equal(pickAutoModel({ ...profile, provider: "deepseek" }, standalone), null);
  assert.equal(pickSuggestedModel(profile, { deepseek: standalone }, [], new Map()), null);
  assert.equal(pickAutoModel(profile, candidates), null);
  assert.equal(pickSuggestedModel(profile, { custom: candidates }, [], new Map()), null);
  assert.equal(pickAutoModel(profile, [...candidates, { id: "gpt-5", thinkingOptions: [] }])?.model, "gpt-5");
});
