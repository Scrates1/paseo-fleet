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
    { provider: "acp" }, { provider: "proxy" }, { model: "gpt-auto" }, { model: "gpt-claude" },
    { provider: "google", model: "gemini-codex" }, { model: "gpt-gemini" }, { model: "gpt-orchestrator" },
    { provider: "antigravity", model: "claude-sonnet" }, { disabled: true }, { enabled: false },
    { archived: true }, { status: "offline" }, { enabled: [true] },
  ]) {
    const invalid = { ...profiles[0], ...changed };
    assert.equal(isRouteCandidate(invalid), false);
    assert.throws(() => validateRoleRoutes(routes, [invalid, profiles[1]]));
  }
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
  assert.deepEqual(wire.profile_overrides, device);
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
  upstream.update({ ...common, profiles: [profiles[0], { ...profiles[1], model: "claude-sonnet" }] });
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

const primary = { provider: "codex", model: "gpt-code", thinkingOptionId: "high" };
const backup = { provider: "gemini", model: "gemini-pro" };
const ordered = { ...defaults, modelCandidates: { one: [primary, backup] } };

test("model candidate contracts reject unsupported fields, duplicate tuples, dangerous keys and mismatched defaults", () => {
  const accepts = modelCandidates => HubKitPublishInputSchema.safeParse({
    baseRevision: rev, enablePaseoTools: true, roleRoutes: { ...defaults, modelCandidates }, roleRoutesBaseRevision: rev,
  }).success;
  assert.ok(accepts({}));
  assert.ok(accepts({ one: [primary, { ...primary, thinkingOptionId: "low" }] }));
  for (const invalid of [
    null, [], { one: [] }, { one: [null] }, { one: [primary, primary] }, { one: [primary, { ...primary }] },
    { one: [{ ...primary, ["__proto__"]: "unexpected" }] },
    { one: [{ ...primary, modeId: "admin" }] }, { one: [{ ...backup, prompt: "changed" }] },
    { one: [{ ...backup, thinkingOptionId: null }] }, { one: [{ ...backup, thinkingOptionId: "bad id" }] },
    { one: [{ ...backup, thinkingOptionId: "constructor" }] }, { one: [{ ...backup, model: "gemini-auto" }] },
    { one: [{ ...primary, provider: "acp" }] }, { one: [{ ...backup, model: "claude" }] },
    { "bad/id": [primary] }, { constructor: [primary] }, { prototype: [primary] }, { ["__proto__"]: [primary] },
    { one: Array.from({ length: 51 }, (_, i) => ({ ...backup, model: "gemini-" + i })) },
  ]) assert.equal(accepts(invalid), false, JSON.stringify(invalid));
  assert.deepEqual(validateRoleRoutes(ordered, profiles), ordered);
  for (const row of [backup, { ...primary, thinkingOptionId: "low" }, { ...primary, model: "gpt-other" }]) {
    assert.throws(() => validateRoleRoutes({ ...defaults, modelCandidates: { one: [row] } }, profiles));
  }
  assert.throws(() => validateRoleRoutes({ ...defaults, modelCandidates: { missing: [backup] } }, profiles));
  assert.equal(HubKitPublishInputSchema.safeParse({
    baseRevision: rev, enablePaseoTools: true, upsertedProfiles: [{ ...profiles[0], modelCandidates: [primary] }],
  }).success, false);
});

test("model list, default and reasoning commit together and old responsibility edits preserve private lists", async t => {
  const { own, upstream, opts, hub, api, dir, read } = layeredHub(t);
  const publish = (base, payload) => hub.publishKit(api, HubKitPublishInputSchema.parse({
    baseRevision: base.baseRevision, enablePaseoTools: true, ...payload,
    ...(payload.roleRoutes !== undefined ? { roleRoutesBaseRevision: base.effectiveRevision } : {}),
  }));
  const legacy = await read();
  assert.equal((await publish(legacy, { roleRoutes: ordered })).code, "VALIDATION_ERROR");
  const oldOverride = await publish(legacy, { roleRoutes: routes });
  assert.ok(oldOverride.ok, oldOverride.message);
  writeFileSync(join(dir, "upstream", "skills", path), JSON.stringify({ ...defaults, modelCandidates: {} }));
  upstream.update({ ...common, profiles });
  const supported = await read();
  assert.deepEqual(supported.roleRoutes, { ...routes, modelCandidates: {} });
  assert.equal((await publish(oldOverride.kit, { roleRoutes: ordered })).code, "CONFLICT");
  const next = { ...routes, modelCandidates: { one: [backup, primary] } };
  const nextProfile = { ...profiles[0], ...backup, thinkingOptionId: undefined, modeId: "review", notes: "Preserve" };
  assert.equal((await publish(supported, { roleRoutes: next })).code, "VALIDATION_ERROR");
  const saved = await publish(supported, { roleRoutes: next, upsertedProfiles: [nextProfile] });
  assert.ok(saved.ok, saved.message);
  assert.deepEqual(own.read().role_routes, next);
  assert.equal(own.read().profiles[0].modeId, "review");
  assert.equal(own.read().profiles[0].notes, "Preserve");
  assert.equal(own.read().profiles[0].modelCandidates, undefined);
  assert.equal((await publish(supported, { roleRoutes: ordered })).code, "CONFLICT");
  assert.equal((await publish(saved.kit, { upsertedProfiles: [profiles[0]] })).code, "VALIDATION_ERROR");
  const oldEditor = await publish(saved.kit, { roleRoutes: defaults });
  assert.ok(oldEditor.ok, oldEditor.message);
  assert.deepEqual(oldEditor.kit.roleRoutes.modelCandidates, next.modelCandidates);
  const oldEdit = await publish(oldEditor.kit, { roleRoutes: routes });
  const reset = await publish(oldEdit.kit, { roleRoutes: null });
  assert.ok(reset.ok, reset.message);
  assert.deepEqual(reset.kit.roleRoutes, { ...defaults, modelCandidates: next.modelCandidates });
  assert.equal(reset.kit.roleRoutesOverridden, false);
  const snapshot = await fetchHubSnapshot({ ...opts, forceRefresh: true });
  assert.deepEqual(JSON.parse(snapshot.bundle.files[path]), reset.kit.roleRoutes);
  const revert = await publish(reset.kit, { resetProfiles: ["one"], roleRoutes: { ...defaults, modelCandidates: {} } });
  assert.ok(revert.ok, revert.message);
  assert.deepEqual(revert.kit.profiles, profiles);
  const extra = { id: "extra", name: "Additional", ...backup };
  const extraRoutes = { ...defaults, modelCandidates: { extra: [backup, primary] } };
  const added = await publish(revert.kit, { roleRoutes: extraRoutes, upsertedProfiles: [extra] });
  assert.ok(added.ok, added.message);
  assert.equal((await publish(added.kit, { deletedProfiles: ["extra"] })).code, "VALIDATION_ERROR");
  const removed = await publish(added.kit, { deletedProfiles: ["extra"], roleRoutes: revert.kit.roleRoutes });
  assert.ok(removed.ok, removed.message);
  assert.deepEqual(removed.kit.profiles, profiles);
  assert.deepEqual(removed.kit.roleRoutes.modelCandidates, {});
});

test("ordered profiles use only catalog-compatible choices without rewriting mode or pinning an automatic match", async () => {
  const { inspectHostViaRpc } = await import("../shared/remote-ops.ts");
  const { buildPushOverridePayloads } = await import("../server/override-intents.ts");
  const { validateRoleAvailability } = await import("../server/hub-host-overrides.ts");
  const role = { ...profiles[0], modeId: "review", fallbackModels: ["gpt-not-listed"] };
  const snapshot = { roleRoutes: ordered, bundle: { profiles: [role] } };
  const cachedCatalog = {
    catalog: {
      codex: [{ id: "gpt-not-listed", thinkingOptions: [] }],
      gemini: [{ id: "gemini-pro", thinkingOptions: [] }],
    },
    providers: [
      { id: "codex", available: true, modes: [{ id: "review" }] },
      { id: "gemini", available: true, modes: [{ id: "review" }] },
    ],
  };
  const inspect = (current, roleRoutes = ordered) => inspectHostViaRpc({
    config: { get: async () => ({ config: { agentProfiles: current } }) },
  }, [role], [], { cachedCatalog, roleRoutes });
  const ok = await inspect([role]);
  assert.equal(ok.roleStatuses[0].state, "synced");
  assert.deepEqual(ok.autoMatchedOverrides, {});
  assert.deepEqual(buildPushOverridePayloads(snapshot, ok, {}, true).overrideIntents.auto, {});
  const pin = { provider: "codex", model: "gpt-not-listed", thinkingOptionId: null, modeId: "review" };
  assert.deepEqual(buildPushOverridePayloads(snapshot, ok, { one: pin }, true).overrideIntents.explicit, { one: pin });
  cachedCatalog.providers[1].modes = [{ id: "full-access" }];
  const blocked = await inspect([]);
  assert.equal(blocked.roleStatuses[0].state, "blocked");
  assert.equal(blocked.blockers[0].autoMatch, null);
  assert.throws(() => validateRoleAvailability(blocked, {}, true), /不可用|缺少/);
  assert.deepEqual(buildPushOverridePayloads(snapshot, {
    ...blocked, autoMatchedOverrides: { one: pin }, detectedOverrides: { one: pin },
  }, {}, true).overrideIntents.auto, {});
  assert.equal((await inspect([], defaults)).blockers[0].autoMatch?.model, "gpt-not-listed");
});

test("a device override replaces slot one without dropping distinct reasoning options or changing mode", async () => {
  const { inspectHostViaRpc } = await import("../shared/remote-ops.ts");
  const { validateRoleAvailability } = await import("../server/hub-host-overrides.ts");
  const { modelCandidateSequence } = await import("../shared/role-routes.ts");
  const role = { ...profiles[0], modeId: "review" };
  const current = { ...role, model: "gpt-old" };
  const low = { ...primary, thinkingOptionId: "low" };
  const models = [{ id: primary.model, thinkingOptions: [{ id: "high" }] }];
  const inspect = (overrideRecord = undefined, list = [primary, low]) => inspectHostViaRpc({
    config: { get: async () => ({ config: { agentProfiles: [current] } }) },
  }, [role], [], {
    cachedCatalog: { catalog: { codex: models }, providers: [{ id: "codex", available: true, modes: [{ id: "review" }] }] },
    roleRoutes: { ...defaults, modelCandidates: { one: list } }, overrideRecord,
  });
  const blocked = await inspect();
  assert.equal(blocked.roleStatuses[0].state, "blocked");
  assert.throws(() => validateRoleAvailability(blocked, {}, true), /不可用|缺少/);
  assert.doesNotThrow(() => validateRoleAvailability(blocked, { one: null }, false));
  assert.equal((await inspect(undefined, [primary, backup])).roleStatuses[0].state, "blocked");
  const explicit = { authoritative: true, roles: { one: { source: "explicit", override: { model: current.model } } } };
  assert.equal((await inspect(explicit)).roleStatuses[0].state, "blocked");
  assert.equal((await inspect({ authoritative: true, roles: {} })).roleStatuses[0].state, "drifted");
  models.push({ id: current.model, thinkingOptions: [{ id: "high" }] });
  assert.equal((await inspect(explicit)).roleStatuses[0].state, "adapted");
  models.pop();
  models[0].thinkingOptions.push({ id: "low" });
  assert.equal((await inspect(explicit)).roleStatuses[0].state, "adapted");
  assert.deepEqual(modelCandidateSequence(role, [primary, low]), [role, { ...low, modeId: role.modeId }]);
  const same = { ...role, ...low };
  assert.deepEqual(modelCandidateSequence(same, [primary, low]), [same]);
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
