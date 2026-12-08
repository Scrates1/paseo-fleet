import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "./setup.ts";

const { EnrollmentLeaseCoordinator, ObservationStore } = await import("../server/coordinator.ts");

test("same target mutually excludes parallel claimants; targets independent", async () => {
  const c = new EnrollmentLeaseCoordinator();
  const q = {
    targetServerId: "s",
    clientInstanceId: "a",
    operation: "hub_push" as const,
    ttlSeconds: 10,
  };
  const r = await Promise.all([
    Promise.resolve().then(() => c.claim(q)),
    Promise.resolve().then(() => c.claim({ ...q, clientInstanceId: "b" })),
  ]);
  assert.equal(r.filter((x) => x.granted).length, 1);
  assert.equal(c.claim({ ...q, targetServerId: "other" }).granted, true);
  c.clear();
});

test("expiration, holder renewal, wrong-holder release and cleanup", () => {
  let now = 1000;
  const c = new EnrollmentLeaseCoordinator(() => now);
  const q = {
    targetServerId: "s",
    clientInstanceId: "a",
    operation: "hub_push" as const,
    ttlSeconds: 2,
  };
  const a = c.claim(q);
  assert.ok(a.leaseId);
  assert.equal(c.renew({ targetServerId: "s", leaseId: "wrong", ttlSeconds: 3 }).renewed, false);
  now = 2000;
  assert.equal(c.renew({ targetServerId: "s", leaseId: a.leaseId!, ttlSeconds: 3 }).renewed, true);
  now = 4000;
  assert.equal(c.claim(q).granted, false);
  assert.equal(c.release({ targetServerId: "s", leaseId: "wrong" }).released, false);
  now = 5000;
  const b = c.claim(q);
  assert.equal(b.granted, true);
  assert.notEqual(b.leaseId, a.leaseId);
  assert.equal(c.release({ targetServerId: "s", leaseId: b.leaseId! }).released, true);
  assert.equal(c.claim(q).granted, true);
  c.clear();
  assert.equal(c.claim(q).granted, true);
  assert.throws(() => c.claim({ ...q, ttlSeconds: 0 }));
});

test("observation store persists only sanitized records with 0600 atomic replacement and strips legacy fields on load", () => {
  const dir = mkdtempSync(join(tmpdir(), "manager-store-"));
  try {
    const path = join(dir, "observations.json");
    // Simulate upgrading an existing observations file containing legacy fields
    writeFileSync(
      path,
      JSON.stringify([
        {
          serverId: "s",
          status: "applied",
          sourceRevision: "a".repeat(40),
          phase: "completed",
          scheduleEnabled: true,
          runnerOutdated: true,
          unknown: "drop",
        },
      ]),
    );
    const upgraded = new ObservationStore(path);
    assert.deepEqual(upgraded.list(), [
      { serverId: "s", status: "applied", sourceRevision: "a".repeat(40) },
    ]);

    upgraded.record({ serverId: "s", status: "unchanged", unknown: "drop" });
    if (process.platform !== "win32") assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.throws(() => upgraded.record({ serverId: "s", secret: "bad" }));
    assert.equal(upgraded.list().length, 1);

    const memory = new ObservationStore(null);
    memory.record({ serverId: "m" });
    assert.equal(memory.list().length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("lightweight observations preserve confirmed fields, accept explicit false/null, and reject stale older RPC scans", () => {
  const store = new ObservationStore(null);
  const known = {
    status: "applied",
    sourceRevision: "a".repeat(40),
    targetRevision: "a".repeat(40),
    lastObservedAt: "2026-12-03T10:05:00Z",
    syncMode: "hub_push" as const,
  };
  store.record({ serverId: "s", observationKind: "remote", ...known });
  // Stale pre-push RPC scan arriving with older lastObservedAt must NOT overwrite or resurrect blockers!
  const staleRes = store.record({
    serverId: "s",
    observationKind: "rpc",
    online: true,
    lastObservedAt: "2026-12-03T10:04:55Z",
    rpcBlockers: ["MODEL_OVERRIDE_REQUIRED"],
    blockers: ["MODEL_OVERRIDE_REQUIRED"],
  });
  assert.deepEqual(staleRes.blockers, []);
  assert.equal(staleRes.lastObservedAt, "2026-12-03T10:05:00Z");

  // Newer RPC scan preserves confirmed remote fields and accepts explicit false/null
  store.record({
    serverId: "s",
    observationKind: "rpc",
    online: true,
    installedDigest: "new",
    lastObservedAt: "2026-12-03T10:05:10Z",
    blockers: [],
  });
  for (const [k, v] of Object.entries(known)) {
    if (k === "lastObservedAt") continue;
    assert.equal((store.list()[0] as any)[k], v);
  }
  store.record({ serverId: "s", online: false, lastError: null });
  assert.equal(store.list()[0].online, false);
  assert.equal(store.list()[0].lastError, null);
});

test("ObservationStore upgrades legacy git_pull + retired blocker records on disk without corrupting store", () => {
  const dir = mkdtempSync(join(tmpdir(), "paseo-upgrade-obs-"));
  const file = join(dir, "observations.json");
  try {
    writeFileSync(
      file,
      JSON.stringify([
        {
          serverId: "srv_legacy",
          label: "legacy-host",
          online: true,
          syncMode: "git_pull",
          pending: false,
          phase: "completed",
          scheduleEnabled: true,
          probeBlockers: ["REMOTE_OPERATION_FAILED", "GIT_MISSING"],
          blockers: ["REMOTE_OPERATION_FAILED"],
          sourceRevision: "a".repeat(40),
        },
      ]),
    );
    const store = new ObservationStore(file);
    assert.equal(store.list().length, 1);
    const rec: any = store.list()[0];
    assert.equal(rec.serverId, "srv_legacy");
    assert.equal(Object.hasOwn(rec, "syncMode"), false);
    assert.equal(Object.hasOwn(rec, "pending"), false);
    assert.deepEqual(rec.blockers, []);
    assert.deepEqual(rec.probeBlockers, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("domain-separated observations preserve remote blockers across lightweight RPC scans", () => {
  const store = new ObservationStore(null);
  store.record({
    serverId: "s",
    observationKind: "remote",
    status: "blocked",
    probeBlockers: ["PENDING_CONFLICT"],
    blockers: ["PENDING_CONFLICT"],
  });
  const afterRpc = store.record({
    serverId: "s",
    observationKind: "rpc",
    online: true,
    rpcBlockers: ["MODEL_OVERRIDE_REQUIRED"],
    blockers: ["MODEL_OVERRIDE_REQUIRED"],
  });
  assert.deepEqual(afterRpc.blockers, ["PENDING_CONFLICT", "MODEL_OVERRIDE_REQUIRED"]);
  const afterCleanRpc = store.record({
    serverId: "s",
    observationKind: "rpc",
    online: true,
    rpcBlockers: [],
    blockers: [],
  });
  assert.deepEqual(afterCleanRpc.blockers, ["PENDING_CONFLICT"]);
  const afterPush = store.record({
    serverId: "s",
    observationKind: "remote",
    syncMode: "hub_push",
    status: "applied",
    sourceRevision: "new3333",
    probeBlockers: [],
    blockers: [],
  });
  assert.deepEqual(afterPush.blockers, []);
  assert.equal(afterPush.targetRevision, "new3333");
  assert.equal(afterPush.lastError, null);
});

test("ObservationStore rejects symlink parent directory and symlink store file", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "qa-obs-symlink-"));
  try {
    const realDir = join(dir, "real");
    const linkDir = join(dir, "link-parent");
    mkdirSync(realDir, { recursive: true });
    symlinkSync(realDir, linkDir, process.platform === "win32" ? "junction" : "dir");

    assert.throws(
      () => new ObservationStore(join(linkDir, "observations.json")),
      /Refusing symlink/,
    );

    const mutableParent = join(dir, "mutable-parent");
    mkdirSync(mutableParent, { recursive: true });
    const obsPath = join(mutableParent, "observations.json");
    const store = new ObservationStore(obsPath);
    rmSync(mutableParent, { recursive: true, force: true });
    symlinkSync(realDir, mutableParent, process.platform === "win32" ? "junction" : "dir");
    assert.throws(() => store.record({ serverId: "srv_1", status: "applied" }), /Refusing symlink/);

    await t.test("symlink store file", (t) => {
      const targetFile = join(realDir, "target.json");
      const linkFile = join(realDir, "observations.json");
      writeFileSync(targetFile, "[]");
      try {
        symlinkSync(targetFile, linkFile, "file");
      } catch (error) {
        if (process.platform === "win32" && (error as NodeJS.ErrnoException).code === "EPERM") {
          return t.skip("Creating file symlinks requires Windows symlink privileges");
        }
        throw error;
      }
      assert.throws(() => new ObservationStore(linkFile), /Refusing symlink/);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
