import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import "./setup.ts";
import type { HubManagerDeps, PaseoApi } from "../server/hub-manager-types.ts";

const { EnrollmentLeaseCoordinator, ObservationStore } = await import("../server/coordinator.ts");
const { HubManager } = await import("../server/hub-manager.ts");
const { PolicySchema } = await import("../shared/settings.ts");

const targetServerId = "srv_test";
const sourceRevision = "b".repeat(40);
const input = { targetServerId, refreshProviders: ["codex"] };

class TestHub extends HubManager {
  protected override async getExpectedKit() {
    return { sourceRevision, profiles: [{ id: "worker", provider: "codex", model: "expected" }] };
  }

  get blocked() { return this.modelBlockedRevisions; }
  get convergeable() { return this.convergeableRevisions; }
}

function fixture(t: TestContext) {
  const leases = new EnrollmentLeaseCoordinator();
  const store = new ObservationStore(null);
  const settings = {
    read: async () => ({ status: "ready", revision: "r1", values: PolicySchema.parse({}) }),
  } as HubManagerDeps["settings"];
  const hub = new TestHub({ store, leases, settings, autoPushPollMs: 0 });
  t.after(() => {
    hub.dispose();
    leases.clear();
  });
  const calls: string[][] = [];
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const models: { id: string }[] = [];
  const providers = {
    refresh: async ({ providers }: { providers: string[] }) => {
      calls.push(providers);
      if (calls.length === 1) {
        started.resolve();
        await release.promise;
      }
      return { acknowledged: true };
    },
    snapshot: async () => ({
      entries: [
        { provider: "codex", status: "ready", models },
        { provider: "claude", status: "ready", models: [] },
      ],
    }),
  };
  const closed: string[] = [];
  const paseo = {
    hosts: {
      client: async () => ({
        config: { get: async () => ({ config: {} }) },
        providers,
        dispose: async () => { closed.push(new Date().toISOString()); },
      }),
      remove: async () => ({ removed: true }),
    },
  } as unknown as PaseoApi;
  return { hub, store, calls, models, paseo, started: started.promise, release, closed };
}

test("Hub coalesces only matching manual refreshes and timestamps them after the client closes", async (t) => {
  const { hub, store, calls, paseo, started, release, closed } = fixture(t);
  const first = hub.inspectHost(paseo, { targetServerId, refreshProviders: [" codex ", "claude", "", "codex"] });
  await started;
  const second = hub.inspectHost(paseo, { targetServerId, refreshProviders: ["claude", "codex"] });
  const distinct = await hub.inspectHost(paseo, input);
  assert.equal(distinct.refreshOutcome, "refreshed");
  const background = await hub.inspectHost(paseo, { targetServerId });
  assert.equal(Object.hasOwn(background, "refreshOutcome"), false);
  assert.deepEqual(calls, [["claude", "codex"], ["codex"]]);
  await new Promise((resolve) => setTimeout(resolve, 10));
  release.resolve();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a, b);
  assert.equal(a.refreshOutcome, "refreshed");
  assert.equal(closed.length, 3);
  assert.ok(a.inspectedAt >= closed[2]);
  assert.ok(a.inspectedAt > background.inspectedAt);
  assert.equal(store.list()[0].lastObservedAt, a.inspectedAt);
  await hub.inspectHost(paseo, { targetServerId, refreshProviders: ["claude", "codex"] });
  assert.equal(calls.length, 3, "settled refreshes must leave the in-flight map");
});

for (const outcome of ["timeout", "provider_error"] as const) {
  test(`Hub ${outcome} returns only the latest observation and leaves both revision maps unchanged`, async (t) => {
    const { hub, store, models, paseo, started, release } = fixture(t);
    const blocked = { targetRevision: "a".repeat(40), providerFingerprint: "previous" };
    hub.blocked.set(targetServerId, blocked);
    hub.convergeable.set(targetServerId, "previous");
    const record = t.mock.method(store, "record");
    store.record({ serverId: targetServerId, label: "before" });
    const pending = hub.inspectHost(paseo, input);
    await started;
    const latest = store.record({ serverId: targetServerId, label: "during", status: "applied" });
    release.reject(Error(outcome === "timeout" ? "providers.refresh timed out" : "provider failed"));
    const result = await pending;
    assert.equal(result.refreshOutcome, outcome);
    assert.deepEqual(result.observation, latest);
    assert.equal(record.mock.callCount(), 2);
    assert.deepEqual(store.list(), [latest]);
    assert.equal(hub.blocked.get(targetServerId), blocked);
    assert.equal(hub.convergeable.get(targetServerId), "previous");

    const normal = await hub.inspectHost(paseo, { targetServerId });
    assert.equal(normal.refreshOutcome, undefined);
    assert.equal(normal.observation?.targetRevision, sourceRevision);
    assert.equal(hub.blocked.get(targetServerId)?.targetRevision, sourceRevision);
    assert.equal(hub.convergeable.has(targetServerId), false);

    models.push({ id: "expected" });
    const recovered = await hub.inspectHost(paseo, { targetServerId });
    assert.deepEqual(recovered.observation?.rpcBlockers, []);
    assert.equal(hub.blocked.has(targetServerId), false);
    assert.equal(record.mock.callCount(), 4);
    assert.deepEqual(store.list(), [recovered.observation]);
  });
}

test("failed refresh without a previous observation never fabricates one", async (t) => {
  const { hub, store, paseo, started, release } = fixture(t);
  const pending = hub.inspectHost(paseo, input);
  await started;
  release.reject(Error("provider unavailable"));
  const result = await pending;
  assert.equal(result.refreshOutcome, "provider_error");
  assert.equal(Object.hasOwn(result, "observation"), false);
  assert.deepEqual(store.list(), []);
});

test("removing the host isolates new requests and observations from the old generation", async (t) => {
  const { hub, store, paseo, started, release, calls } = fixture(t);
  const pending = hub.inspectHost(paseo, input);
  await started;
  await hub.removeHost(paseo, { registrationId: "reg_test", serverId: targetServerId });
  const current = await hub.inspectHost(paseo, input);
  assert.equal(current.refreshOutcome, "refreshed");
  assert.equal(calls.length, 2);
  release.reject(Error("timed out"));
  const removed = await pending;
  assert.equal(removed.refreshOutcome, "timeout");
  assert.equal(Object.hasOwn(removed, "observation"), false);
  assert.deepEqual(store.list(), [current.observation]);
});

for (const success of [true, false]) {
  test(`disposed Hub ignores late refresh ${success ? "success" : "failure"}`, async (t) => {
    const { hub, store, paseo, started, release } = fixture(t);
    const prev = store.record({ serverId: targetServerId, label: "original" });
    const pending = hub.inspectHost(paseo, input);
    await started;
    hub.dispose();
    assert.equal(hub["inFlightCatalogRefreshes"].size, 0);
    const afterDispose = hub.inspectHost(paseo, input);
    assert.equal(hub["inFlightCatalogRefreshes"].size, 0);
    await afterDispose;
    if (success) release.resolve();
    else release.reject(Error("provider failed"));
    const result = await pending;
    assert.equal(Object.hasOwn(result, "observation"), false);
    assert.deepEqual(store.list(), [prev]);
    assert.equal(hub.blocked.size, 0);
    assert.equal(hub.convergeable.size, 0);
  });
}
