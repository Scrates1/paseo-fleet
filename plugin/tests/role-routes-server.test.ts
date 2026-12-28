import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import "./setup.ts";

const { HubKitPublishInputSchema, HubKitGetOutputSchema } = await import("../shared/contracts.ts");
const { ROUTE_ROLES, validateRoleRoutes, isRouteCandidate } = await import("../shared/role-routes.ts");
const {
  buildCompressedPushPayload, composeLayeredSnapshot, fetchHubSnapshot, publishHubKit,
  clearHubSnapshotCache, readCachedMirrorSnapshot,
} =
  await import("../server/hub-sync.ts");
const { HubManager } = await import("../server/hub-manager.ts");
const { EnrollmentLeaseCoordinator, ObservationStore } = await import("../server/coordinator.ts");
const { PolicySchema } = await import("../shared/settings.ts");

const path = "paseo-engineering/role-routes.json";
const profiles = [
  { id: "one", name: "Developer", provider: "codex", model: "gpt-code", thinkingOptionId: "high" },
  { id: "two", name: "Reviewer", provider: "antigravity", model: "gemini-review" },
];
const defaults = { version: 1, roles: Object.fromEntries(ROUTE_ROLES.map(r => [r, ["one"]])) };
const original = JSON.stringify(defaults) + "\n";
const routes = { version: 1, roles: { ...defaults.roles, worker: ["two", "one"], reviewer: ["one", "two"] } };
const common = { version: 1, enable_paseo_tools: true };
const rev = "c".repeat(40);
const single = {
  version: 1, revision: rev, enablePaseoTools: true, profiles, syncPy: null, skills: ["paseo-engineering"],
  files: { "paseo-engineering/SKILL.md": "# Engineering\n", [path]: original },
};

test("contracts require a matching revision field, six lists and explicit supported identities", () => {
  const edits = { baseRevision: rev, enablePaseoTools: true };
  const accepts = extra => HubKitPublishInputSchema.safeParse({ ...edits, ...extra }).success;
  assert.ok(accepts({}));
  assert.ok(!accepts({ roleRoutes: routes }));
  assert.ok(!accepts({ roleRoutesBaseRevision: rev }));
  assert.ok(accepts({ roleRoutes: null, roleRoutesBaseRevision: rev }));
  assert.ok(accepts({ roleRoutes: routes, roleRoutesBaseRevision: rev + "+" + rev }));
  for (const invalid of [[], ["one", "one"], [" "], Array.from({ length: 51 }, (_, i) => String(i))]) {
    assert.ok(!accepts({ roleRoutes: { version: 1, roles: { ...routes.roles, worker: invalid } }, roleRoutesBaseRevision: rev }));
  }
  assert.throws(() => validateRoleRoutes({ version: 1, roles: { worker: ["one"] } }, profiles));
  assert.throws(() => validateRoleRoutes({ ...routes, other: 3 }, profiles));
  assert.throws(() => validateRoleRoutes({ ...routes, version: 2 }, profiles));
  assert.throws(() => validateRoleRoutes(routes, [profiles[0]]), /two.*worker/);
  assert.throws(() => validateRoleRoutes(routes, [...profiles, profiles[0]]));
  assert.deepEqual(validateRoleRoutes(routes, profiles), routes);
  for (const changed of [
    { provider: "acp" }, { provider: "constructor" }, { provider: "__proto__" }, { provider: "prototype" },
    { provider: "codex\n" }, { provider: "BadUpper" }, { id: null }, { id: "__proto__" }, { id: "constructor" },
    { id: "prototype" }, { id: "bad id" }, { model: "" }, { model: "-" }, { model: "-x" }, { model: "foo/:70b" },
    { model: "deepseek\u3000flash" }, { model: "/lead" }, { model: "trail/" }, { model: "a//b" },
    { model: "a\ufeffb" }, { model: "a\x7fb" }, { disabled: true }, { enabled: false },
    { archived: true }, { archivedAt: "2026-12-01T00:00:00Z" }, { status: "offline" }, { enabled: [true] },
  ]) {
    const invalid = { ...profiles[0], ...changed };
    assert.equal(isRouteCandidate(invalid as unknown as typeof profiles[0]), false);
    assert.throws(() => validateRoleRoutes(routes, [invalid as unknown as typeof profiles[0], profiles[1]]));
  }
  assert.equal(isRouteCandidate(null as unknown as typeof profiles[0]), false);
  assert.equal(isRouteCandidate([] as unknown as typeof profiles[0]), false);
  for (const badId of ["__proto__", "constructor", "prototype"]) {
    const protoRoutes = { version: 1, roles: { ...defaults.roles, worker: [badId] } };
    assert.throws(() => validateRoleRoutes(protoRoutes, profiles));
    const withBadProfile = [...profiles, { ...profiles[0], id: badId }];
    assert.throws(() => validateRoleRoutes(protoRoutes, withBadProfile));
  }
  const openProfiles = [
    { id: "ds", name: "DeepSeek", provider: "deepseek", model: "deepseek-flash", thinkingOptionId: "high" },
    { id: "cl", name: "Claude", provider: "claude", model: "claude-opus-4-8[1m]" },
    { id: "ag_cl", name: "Agy Claude", provider: "antigravity", model: "claude-opus-5-5" },
    { id: "or_cl", name: "OpenRouter", provider: "openrouter", model: "anthropic/claude-3.7-sonnet" },
    { id: "gm_auto", name: "Gemini Auto", provider: "gemini", model: "auto" },
    { id: "ag_orch", name: "Agy Orchestrator", provider: "antigravity", model: "gemini-pro-orchestrator-neon" },
  ];
  for (const p of openProfiles) {
    assert.equal(isRouteCandidate(p), true, `Expected ${p.provider}/${p.model} to be route-eligible`);
  }
  const openIds = openProfiles.map(p => p.id);
  const openRoutes = { version: 1, roles: Object.fromEntries(ROUTE_ROLES.map(r => [r, openIds])) };
  assert.deepEqual(validateRoleRoutes(openRoutes, openProfiles), openRoutes);
});

test("only the effective skill file changes, prior bundles and unsupported legacy kits stay intact", () => {
  const compose = options => composeLayeredSnapshot("fixture", "main", { ...single, ...options }, null);
  const implicit = compose({});
  assert.equal(implicit.bundle.files[path], original);
  assert.deepEqual(implicit.roleRoutes, defaults);
  assert.equal(implicit.roleRoutesOverridden, false);
  const custom = compose({ roleRoutes: routes });
  assert.equal(single.files[path], original);
  assert.notEqual(custom.payloadSha256, implicit.payloadSha256);
  assert.deepEqual(custom.bundle.profiles, implicit.bundle.profiles);
  assert.deepEqual(JSON.parse(custom.bundle.files[path]), routes);
  const device = { one: { provider: "gemini", model: "gemini-device", thinkingOptionId: "low" } };
  const wire = JSON.parse(gunzipSync(buildCompressedPushPayload(custom, device)).toString());
  assert.deepEqual(wire.override_intents.explicit, device);
  assert.equal("profile_overrides" in wire, false);
  assert.deepEqual(JSON.parse(wire.bundle.files[path]), routes);
  assert.ok(!("role_routes" in wire.bundle));
  const legacy = { files: { "paseo-engineering/SKILL.md": "legacy" } };
  assert.ok(!("roleRoutes" in compose(legacy)));
  assert.throws(() => compose({ ...legacy, roleRoutes: routes }));
  assert.throws(() => compose({ files: { ...single.files, [path]: "{bad" } }));
});

test("a read-only write probe prevents a direct route update before publication", async t => {
  const policy = { ...PolicySchema.parse({ branch: "main" }), repository: "https://example.invalid/demo/kit.git" };
  const hub = new HubManager({
    leases: new EnrollmentLeaseCoordinator(),
    store: new ObservationStore(null),
    settings: { read: async () => ({ status: "ready", revision: "r1", values: policy }), subscribe: () => () => {} },
    probeWriteAccess: async () => ({ writable: false, reason: "read only", gitIdentityFallback: false }),
    publishKitFn: async () => assert.fail("read-only access must not publish"),
    autoPushPollMs: 0,
  });
  t.after(() => hub.dispose());
  const api = { hosts: { list: async () => ({ self: { serverId: "hub", label: "hub" }, hosts: [] }) } };
  const input = HubKitPublishInputSchema.parse({
    baseRevision: rev, enablePaseoTools: true, roleRoutes: routes, roleRoutesBaseRevision: rev,
  });
  const out = await hub.publishKit(api, input);
  assert.equal(out.code, "READ_ONLY");
});

function git(folder: string, ...args: string[]) {
  return execFileSync("git", ["-C", folder, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function fixture(dir: string, name: string, doc: object, skills = false) {
  const seed = join(dir, name);
  const bare = seed + ".git";
  mkdirSync(seed);
  git(seed, "init", "--bare", "-b", "main", bare);
  git(seed, "init", "-b", "main");
  git(seed, "remote", "add", "origin", bare);
  if (skills) {
    mkdirSync(join(seed, "skills/paseo-engineering"), { recursive: true });
    for (const [key, value] of Object.entries(single.files)) writeFileSync(join(seed, "skills", key), value);
  }
  const update = (data: object) => {
    writeFileSync(join(seed, "profiles.json"), JSON.stringify(data));
    git(seed, "add", ".");
    git(seed, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "fixture");
    git(seed, "push", "origin", "HEAD:main");
  };
  update(doc);
  return { bare, update, read: () => JSON.parse(git(bare, "show", "HEAD:profiles.json")) };
}

function layeredHub(t, disabled: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), "fleet-routes-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const upstream = fixture(dir, "upstream", { ...common, profiles }, true);
  const ext = { repository: upstream.bare, branch: "main", locale: "en" };
  const own = fixture(dir, "own", {
    ...common, profiles: [], extends: ext, ...(disabled.length ? { disabled_upstream_profiles: disabled } : {}),
  });
  const opts = { repository: own.bare, branch: "main", mirrorRoot: join(dir, "mirrors"), allowLocalForTesting: true };
  const policy = { ...PolicySchema.parse({ branch: "main" }), repository: own.bare };
  const hub = new HubManager({
    leases: new EnrollmentLeaseCoordinator(),
    store: new ObservationStore(null),
    settings: { read: async () => ({ status: "ready", revision: "r1", values: policy }), subscribe: () => () => {} },
    fetchSnapshot: args => fetchHubSnapshot({ ...args, ...opts }),
    probeWriteAccess: async () => ({ writable: true, reason: null, gitIdentityFallback: false }),
    publishKitFn: args => publishHubKit({ ...args, ...opts }),
    autoPushPollMs: 0,
  });
  t.after(() => hub.dispose());
  const api = { hosts: { list: async () => ({ self: { serverId: "hub", label: "hub" }, hosts: [] }) } };
  const read = async () => HubKitGetOutputSchema.parse(await hub.getKit(api, { forceRefresh: true }));
  return { own, upstream, opts, ext, hub, api, dir, read };
}

test("inherited defaults remain editable after upgrading a kit with an explicitly hidden candidate", async t => {
  const { own, upstream, opts, hub, api, dir, read } = layeredHub(t, ["two"]);
  const before = await read();
  assert.deepEqual(before.roleRoutes, defaults);
  const file = join(dir, "upstream", "skills", path);
  const changed = JSON.stringify(routes) + "\n";
  writeFileSync(file, changed);
  upstream.update({ ...common, profiles });
  const kit = await read();
  assert.equal(kit.writable, true, kit.error ?? "");
  assert.equal(kit.baseRevision, before.baseRevision);
  assert.notEqual(kit.effectiveRevision, before.effectiveRevision);
  assert.deepEqual(kit.roleRoutes, routes);
  assert.equal(kit.roleRoutesOverridden, false);
  assert.deepEqual(kit.profiles.map(p => p.id), ["one"]);
  assert.deepEqual(kit.disabledUpstreamProfiles.map(p => p.id), ["two"]);
  assert.throws(() => validateRoleRoutes(kit.roleRoutes, kit.profiles), /two.*worker/);
  clearHubSnapshotCache();
  const cached = await readCachedMirrorSnapshot(own.bare, "main", opts.mirrorRoot, "git", opts);
  assert.equal(cached?.bundle.files[path], changed);
  assert.deepEqual(cached?.bundle.profiles.map(p => p.id), ["one"]);
  const publish = (base, payload) => hub.publishKit(api, HubKitPublishInputSchema.parse({
    baseRevision: base.baseRevision, enablePaseoTools: true, ...payload,
  }));
  const save = (base, roleRoutes) => publish(base, { roleRoutes, roleRoutesBaseRevision: base.effectiveRevision });
  assert.equal((await save(before, defaults)).code, "CONFLICT");
  assert.equal((await save(kit, routes)).code, "VALIDATION_ERROR");
  assert.equal((await publish(kit, { profileOrder: ["one"] })).code, "VALIDATION_ERROR");
  assert.equal(git(own.bare, "rev-parse", "HEAD"), kit.baseRevision);
  const fixed = await save(kit, defaults);
  assert.ok(fixed.ok, fixed.message);
  assert.equal(fixed.kit.roleRoutesOverridden, true);
  assert.deepEqual(own.read().disabled_upstream_profiles, ["two"]);
  assert.deepEqual(own.read().role_routes, defaults);
  assert.equal((await save(fixed.kit, null)).code, "VALIDATION_ERROR");
  const restored = await publish(fixed.kit, { disabledUpstreamProfiles: [] });
  assert.ok(restored.ok, restored.message);
  const reset = await save(restored.kit, null);
  assert.ok(reset.ok, reset.message);
  assert.deepEqual(reset.kit.roleRoutes, routes);
  assert.equal(reset.kit.roleRoutesOverridden, false);
  assert.equal((await publish(reset.kit, { disabledUpstreamProfiles: ["two"] })).code, "VALIDATION_ERROR");
});

test("existing hidden profiles do not excuse private overrides, missing upstream IDs or prohibited models", async t => {
  const { upstream, own, opts, dir } = layeredHub(t, ["two"]);
  const fetch = () => fetchHubSnapshot({ ...opts, forceRefresh: true });
  const raw = own.read();
  own.update({ ...raw, role_routes: routes });
  await assert.rejects(fetch(), /two.*worker/);
  own.update(raw);
  const file = join(dir, "upstream", "skills", path);
  writeFileSync(file, JSON.stringify(routes));
  upstream.update({ ...common, profiles: [profiles[0]] });
  await assert.rejects(fetch(), /two.*worker/);
  upstream.update({ ...common, profiles: [profiles[0], { ...profiles[1], provider: "acp" }] });
  await assert.rejects(fetch(), /two.*worker/);
  upstream.update({ ...common, profiles: [profiles[0], { ...profiles[1], model: "-x" }] });
  await assert.rejects(fetch(), /two.*worker/);
  writeFileSync(file, JSON.stringify({ ...routes, version: 2 }));
  upstream.update({ ...common, profiles });
  await assert.rejects(fetch(), /role-routes.json/);
});

test("two local Git layers preserve role edits, block stale upstream and reset without shadowing the skill", async t => {
  const { own, upstream, opts, ext, hub, api, read } = layeredHub(t);
  let kit = await read();
  assert.equal(kit.writable, true, kit.error ?? "");
  assert.deepEqual(kit.roleRoutes, defaults);
  const edit = extra => HubKitPublishInputSchema.parse({ baseRevision: kit.baseRevision, enablePaseoTools: true, ...extra });
  const publish = extra => hub.publishKit(api, edit(extra));
  const firstEdit = { roleRoutes: routes, roleRoutesBaseRevision: kit.effectiveRevision };
  assert.equal((await hub.publishKit({}, edit(firstEdit))).code, "READ_ONLY");
  const first = await publish(firstEdit);
  assert.ok(first.ok, first.message);
  kit = first.kit;
  assert.deepEqual(kit.roleRoutes, routes);
  assert.ok(kit.roleRoutesOverridden);
  assert.deepEqual(own.read().role_routes, routes);
  assert.deepEqual(own.read().profiles, []);
  assert.equal(git(own.bare, "ls-tree", "--name-only", "HEAD"), "profiles.json");
  const preserved = await publish({ profileOrder: ["two", "one"] });
  assert.ok(preserved.ok, preserved.message);
  kit = preserved.kit;
  assert.deepEqual(own.read().role_routes, routes);
  assert.deepEqual(own.read().extends, ext);
  const invalid = await publish({ disabledUpstreamProfiles: ["two"] });
  assert.equal(invalid.code, "VALIDATION_ERROR");
  assert.match(invalid.message, /two.*worker/);
  assert.equal(git(own.bare, "rev-parse", "HEAD"), kit.baseRevision);
  const stale = { roleRoutes: null, roleRoutesBaseRevision: kit.effectiveRevision };
  upstream.update({ ...common, profiles: [...profiles, { ...profiles[1], id: "new" }] });
  assert.equal((await publish(stale)).code, "CONFLICT");
  kit = await hub.getKit(api, { forceRefresh: true });
  const reset = await publish({ roleRoutes: null, roleRoutesBaseRevision: kit.effectiveRevision });
  assert.ok(reset.ok, reset.message);
  kit = reset.kit;
  assert.equal(kit.roleRoutesOverridden, false);
  assert.deepEqual(kit.roleRoutes, defaults);
  assert.ok(!("role_routes" in own.read()));
  const freshSnapshot = await fetchHubSnapshot({ ...opts, forceRefresh: true });
  assert.equal(freshSnapshot.bundle.files[path], original);
  renameSync(upstream.bare, upstream.bare + ".offline");
  assert.ok(!existsSync(upstream.bare));
  const noUpstream = await publish({ roleRoutes: routes, roleRoutesBaseRevision: kit.effectiveRevision });
  assert.equal(noUpstream.code, "UPSTREAM_UNREACHABLE");
  assert.equal(git(own.bare, "rev-parse", "HEAD"), kit.baseRevision);
});

test("a malformed private override cannot be silently erased by unrelated publication", async t => {
  const dir = mkdtempSync(join(tmpdir(), "fleet-bad-routes-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const own = fixture(dir, "own", { ...common, profiles, role_routes: { version: 2 } }, true);
  const revision = git(own.bare, "rev-parse", "HEAD");
  const out = await publishHubKit({
    repository: own.bare, branch: "main", mirrorRoot: join(dir, "mirrors"), allowLocalForTesting: true,
    enablePaseoTools: true, baseRevision: revision, upsertedSkills: [], deletedSkills: [],
  });
  assert.equal(out.code, "VALIDATION_ERROR");
  assert.equal(git(own.bare, "rev-parse", "HEAD"), revision);
});
