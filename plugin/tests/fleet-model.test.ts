import test from "node:test";
import assert from "node:assert/strict";
import "./setup.ts";
import type { HubDirectoryState, HubHost, InspectState, LiveHostInspection } from "../client/fleet-model.ts";
import type { ModelRefreshSummary } from "../client/fleet-controller-model.ts";
import type { UseFleetControllerOptions } from "../client/use-fleet-controller.ts";
import type { ObservationRecord } from "../shared/contracts.ts";
import type { ProviderCatalogEntry, Rpc } from "../shared/remote-ops.ts";

const { PolicySchema } = await import("../shared/settings.ts");
const TEST_REPO = "https://example.invalid/acme/paseo-config.git";
const {
  buildHubHosts,
  compareIsoTime,
  computeFleetStats,
  computeFleetTargetRevision,
  deriveHostViewModel,
  mergeInspectionPreservingCatalog,
  mergeObservationRecord,
  readHostInspection,
  sortHostModels,
} = await import("../client/fleet-model.ts");

function makeHost(overrides: Partial<HubHost> = {}): HubHost {
  return {
    serverId: "srv_1",
    hasRealServerId: true,
    label: "Host 1",
    status: "online",
    isSelf: false,
    registrationId: "reg_1",
    ...overrides,
  };
}

test("compareIsoTime accurately orders +00:00 vs Z and timezone offsets", () => {
  assert.equal(compareIsoTime("2026-12-01T10:00:00+00:00", "2026-12-01T10:00:00Z"), 0);
  assert.ok(compareIsoTime("2026-12-01T10:00:01+00:00", "2026-12-01T10:00:00Z") > 0);
  assert.ok(compareIsoTime("2026-12-01T10:00:00+08:00", "2026-12-01T09:00:00Z") < 0);
  assert.ok(compareIsoTime("2026-12-01T10:00:00Z", null) > 0);
});

test("failed background auto-push (lastError or status=failed) is NEVER green and always needsAttention", () => {
  const policy = PolicySchema.parse({ repository: TEST_REPO });
  const rev = "a".repeat(40);
  const vmWithError = deriveHostViewModel({
    host: makeHost(),
    observation: {
      serverId: "srv_1",
      installedDigest: "d1",
      sourceRevision: rev,
      targetRevision: rev,
      syncMode: "hub_push",
      status: "failed",
      lastError: "自动推送超时",
    },
    live: undefined,
    inspectState: undefined,
    policy,
    hubProfilesCount: 3,
    fleetTargetRevision: rev,
    fleetTargetObservedAt: "2026-12-01T10:00:00Z",
    pendingOverrides: undefined,
  });
  assert.equal(vmWithError.hasFailure, true);
  assert.equal(vmWithError.isConfirmedSynced, false);
  assert.equal(vmWithError.needsAttention, true);
});

test("dynamic 4-role inspection computes expectedRolesCount from live roles rather than hardcoded 3", () => {
  const policy = PolicySchema.parse({ repository: TEST_REPO });
  const rev = "b".repeat(40);
  const makeRole = (id: string) => ({
    id,
    name: id,
    expectedProvider: "codex",
    expectedModel: "m1",
    expectedThinking: "high",
    installed: true,
    actualProvider: "codex",
    actualModel: "m1",
    actualThinking: "high",
    state: "synced" as const,
    defaultAvailable: true,
    autoMatch: null,
  });
  const vm = deriveHostViewModel({
    host: makeHost(),
    observation: {
      serverId: "srv_1",
      installedDigest: "d4",
      sourceRevision: rev,
      targetRevision: rev,
      syncMode: "hub_push",
      status: "applied",
      lastError: null,
    },
    live: {
      inspectedAt: "2026-12-01T10:00:00Z",
      installedDigest: "d4",
      skillMounted: true,
      mcpEnabled: true,
      roleStatuses: [makeRole("r1"), makeRole("r2"), makeRole("r3"), makeRole("r4")],
      detectedOverrides: {},
      blockers: [],
      catalog: {},
    },
    inspectState: { state: "ready" },
    policy,
    hubProfilesCount: 4,
    fleetTargetRevision: rev,
    fleetTargetObservedAt: "2026-12-01T10:00:00Z",
    pendingOverrides: undefined,
  });
  assert.equal(vm.expectedRolesCount, 4);
  assert.equal(vm.rolesReadyCount, 4);
  assert.equal(vm.allRolesHealthy, true);
  assert.equal(vm.isConfirmedSynced, true);
  assert.equal(vm.needsAttention, false);
});

test("pure Hub fleet stats respect paused/excluded/offline hosts and buildHubHosts returns empty when unsupported", () => {
  assert.deepEqual(
    buildHubHosts({ supported: false, self: null, hosts: [], hubSource: null }),
    [],
  );
  const policy = PolicySchema.parse({
    repository: TEST_REPO,
    hubAutoPush: true,
    hubAutoPushPausedServerIds: ["srv_hub_paused"],
    excludedServerIds: ["srv_excluded"],
  });
  const rev = "c".repeat(40);
  const common = {
    live: undefined,
    inspectState: undefined,
    policy,
    hubProfilesCount: 3,
    fleetTargetRevision: rev,
    fleetTargetObservedAt: "2026-12-01T10:00:00Z",
    pendingOverrides: undefined,
  };
  const hubActive = deriveHostViewModel({
    ...common,
    host: makeHost({ serverId: "srv_hub_1", label: "Hub Active" }),
    observation: { serverId: "srv_hub_1", installedDigest: "d1", sourceRevision: rev, syncMode: "hub_push" },
  });
  const hubPausedBehind = deriveHostViewModel({
    ...common,
    host: makeHost({ serverId: "srv_hub_paused", label: "Hub Paused" }),
    observation: {
      serverId: "srv_hub_paused",
      installedDigest: "d1",
      sourceRevision: "0".repeat(40),
      syncMode: "hub_push",
    },
  });
  const hubExcluded = deriveHostViewModel({
    ...common,
    host: makeHost({ serverId: "srv_excluded", label: "Excluded" }),
    observation: { serverId: "srv_excluded", installedDigest: "d1", sourceRevision: rev, syncMode: "hub_push" },
  });

  // Paused Hub host does not alarm on versionBehind alone
  assert.equal(hubPausedBehind.versionBehind, true);
  assert.equal(hubPausedBehind.needsAttention, false);

  const stats = computeFleetStats([hubActive, hubPausedBehind, hubExcluded]);
  assert.deepEqual(
    stats.syncableTargets.map((m) => m.host.serverId),
    ["srv_hub_1"],
  );
  assert.equal(stats.autoPushActiveCount, 1);
  assert.equal(stats.pausedHubCount, 1);
  assert.equal(stats.managedTotalCount, 2);

  const fleetRev = computeFleetTargetRevision(
    { srv_1: { serverId: "srv_1", targetRevision: "1".repeat(40), lastObservedAt: "2026-12-01T09:00:00+00:00" } },
    {
      repository: "r",
      branch: "main",
      sourceRevision: "2".repeat(40),
      fetchedAt: "2026-12-01T09:00:05Z",
      error: null,
    },
  );
  assert.equal(fleetRev.revision, "2".repeat(40));
});

test("sortHostModels orders attention (hard issues before soft) -> connecting -> healthy -> offline -> excluded, with isSelf before peers within tier", () => {
  const rev = "a".repeat(40);
  const oldRev = "0".repeat(40);
  const policy = PolicySchema.parse({ repository: TEST_REPO, excludedServerIds: ["srv_excluded"] });
  const base = {
    live: undefined,
    inspectState: undefined,
    policy,
    hubProfilesCount: 3,
    fleetTargetRevision: rev,
    fleetTargetObservedAt: "2026-12-01T10:00:00Z",
    pendingOverrides: undefined,
  };

  const vm = (hostPatch: Partial<HubHost>, observation: any) =>
    deriveHostViewModel({
      ...base,
      host: makeHost(hostPatch),
      observation,
    });

  const excludedHost = vm(
    { serverId: "srv_excluded", label: "A-Excluded" },
    { serverId: "srv_excluded", installedDigest: "d1", sourceRevision: rev, targetRevision: rev, syncMode: "hub_push" },
  );
  const offlinePeer = vm(
    { serverId: "srv_offline_peer", label: "A-Offline-Peer", status: "offline" },
    { serverId: "srv_offline_peer", installedDigest: "d1", sourceRevision: rev, targetRevision: rev, syncMode: "hub_push" },
  );
  const offlineSelf = vm(
    { serverId: "srv_offline_self", label: "Z-Offline-Self", status: "offline", isSelf: true },
    { serverId: "srv_offline_self", installedDigest: "d1", sourceRevision: rev, targetRevision: rev, syncMode: "hub_push" },
  );
  const healthyPeer = vm(
    { serverId: "srv_healthy_peer", label: "A-Healthy-Peer", isSelf: false },
    { serverId: "srv_healthy_peer", installedDigest: "d1", sourceRevision: rev, targetRevision: rev, syncMode: "hub_push" },
  );
  const healthySelf = vm(
    { serverId: "srv_healthy_self", label: "Z-Healthy-Self", isSelf: true },
    { serverId: "srv_healthy_self", installedDigest: "d1", sourceRevision: rev, targetRevision: rev, syncMode: "hub_push" },
  );
  const connectingHost = vm(
    { serverId: "reg:reg_conn", hasRealServerId: false, label: "Connecting-Host", status: "connecting" },
    undefined,
  );
  const softAttentionPeer = vm(
    { serverId: "srv_behind_peer", label: "A-Behind-Peer" },
    { serverId: "srv_behind_peer", installedDigest: "d1", sourceRevision: oldRev, targetRevision: rev, syncMode: "hub_push" },
  );
  const softAttentionSelf = vm(
    { serverId: "srv_behind_self", label: "Z-Behind-Self", isSelf: true },
    { serverId: "srv_behind_self", installedDigest: "d1", sourceRevision: oldRev, targetRevision: rev, syncMode: "hub_push" },
  );
  const hardIssuePeer = vm(
    { serverId: "srv_fail_peer", label: "A-Fail-Peer" },
    {
      serverId: "srv_fail_peer",
      installedDigest: "d1",
      sourceRevision: rev,
      targetRevision: rev,
      status: "failed",
      lastError: "boom",
      syncMode: "hub_push",
    },
  );
  const hardIssueSelf = vm(
    { serverId: "srv_fail_self", label: "Z-Fail-Self", isSelf: true },
    {
      serverId: "srv_fail_self",
      installedDigest: "d1",
      sourceRevision: rev,
      targetRevision: rev,
      status: "failed",
      lastError: "boom",
      syncMode: "hub_push",
    },
  );

  const sorted = sortHostModels([
    excludedHost,
    offlinePeer,
    healthyPeer,
    connectingHost,
    softAttentionPeer,
    hardIssuePeer,
    offlineSelf,
    healthySelf,
    softAttentionSelf,
    hardIssueSelf,
  ]);

  assert.deepEqual(
    sorted.map((m) => m.host.serverId),
    [
      "srv_fail_self",
      "srv_fail_peer",
      "srv_behind_self",
      "srv_behind_peer",
      "reg:reg_conn",
      "srv_healthy_self",
      "srv_healthy_peer",
      "srv_offline_self",
      "srv_offline_peer",
      "srv_excluded",
    ],
  );
});

test("mergeObservationRecord enforces monotonic timestamp ordering while accepting fresh records without lastObservedAt", () => {
  const existing = {
    serverId: "srv_1",
    lastObservedAt: "2026-12-01T10:00:10Z",
    sourceRevision: "newrev",
    status: "applied",
  };
  const stale = {
    serverId: "srv_1",
    lastObservedAt: "2026-12-01T10:00:05+00:00",
    sourceRevision: "oldrev",
    status: "failed",
  };
  assert.equal(mergeObservationRecord(existing, stale), existing);

  const newer = {
    serverId: "srv_1",
    lastObservedAt: "2026-12-01T10:00:20+00:00",
    status: "unchanged",
  };
  assert.deepEqual(mergeObservationRecord(existing, newer), { ...existing, ...newer });

  const withoutTimestamp = { serverId: "srv_1", installedDigest: "digest_fresh" };
  assert.deepEqual(mergeObservationRecord(existing, withoutTimestamp), {
    ...existing,
    installedDigest: "digest_fresh",
  });
  assert.equal(mergeObservationRecord(undefined, existing), existing);
  assert.equal(mergeObservationRecord(existing, undefined), existing);
});

test("review regressions: hubInspectRpc never reverts targetRev (P0-1), error host never green (P0-4), offline non-error not needsAttention (P1-3), enablePaseoTools:false healthy (P1-4), paused host not alarmed by new role (P1-5)", () => {
  const revA = "a".repeat(40);
  const revB = "b".repeat(40);
  const policy = PolicySchema.parse({ repository: TEST_REPO, hubAutoPushPausedServerIds: ["srv_paused"] });

  // P0-1: hubInspectRpc bumped lastObservedAt to 10:06 after hubSource fetched REV_B at 10:05; lastSyncAt stayed 10:00
  const obsAfterInspect: ObservationRecord = {
    serverId: "srv_1",
    installedDigest: "d1",
    sourceRevision: revA,
    targetRevision: revA,
    lastSyncAt: "2026-12-03T10:00:00Z",
    lastObservedAt: "2026-12-03T10:06:00Z",
    syncMode: "hub_push",
  };
  const hubSourceB = {
    repository: "r",
    branch: "main",
    sourceRevision: revB,
    fetchedAt: "2026-12-03T10:05:00Z",
    error: null,
    enablePaseoTools: false,
  };
  const fleet = computeFleetTargetRevision({ srv_1: obsAfterInspect }, hubSourceB);
  assert.equal(fleet.revision, revB, "hubInspectRpc lastObservedAt must NOT revert fleetTargetRevision back to REV_A");

  const vmBehind = deriveHostViewModel({
    host: makeHost({ serverId: "srv_1" }),
    observation: obsAfterInspect,
    live: undefined,
    inspectState: undefined,
    policy,
    hubProfilesCount: 3,
    fleetTargetRevision: fleet.revision,
    fleetTargetObservedAt: fleet.observedAt,
    pendingOverrides: undefined,
  });
  assert.equal(vmBehind.targetRev, revB);
  assert.equal(vmBehind.versionBehind, true);
  assert.equal(vmBehind.isConfirmedSynced, false);
  assert.equal(vmBehind.needsAttention, true);

  // P0-4: Previously-synced host in status === 'error' is NEVER green and sorts into tier 0!
  const vmErr = deriveHostViewModel({
    host: makeHost({ serverId: "srv_err", status: "error", errorMessage: "Relay auth failed" }),
    observation: { serverId: "srv_err", installedDigest: "d1", sourceRevision: revB, targetRevision: revB },
    live: undefined,
    inspectState: undefined,
    policy,
    hubProfilesCount: 3,
    fleetTargetRevision: revB,
    fleetTargetObservedAt: "2026-12-03T10:05:00Z",
    pendingOverrides: undefined,
  });
  assert.equal(vmErr.isConfirmedSynced, false);
  assert.equal(vmErr.needsAttention, true);

  // P1-3: Offline non-error host behind commit is NOT needsAttention
  const vmOffBehind = deriveHostViewModel({
    host: makeHost({ serverId: "srv_off", status: "offline" }),
    observation: { serverId: "srv_off", installedDigest: "d1", sourceRevision: revA, targetRevision: revA },
    live: undefined,
    inspectState: undefined,
    policy,
    hubProfilesCount: 3,
    fleetTargetRevision: revB,
    fleetTargetObservedAt: "2026-12-03T10:05:00Z",
    pendingOverrides: undefined,
  });
  assert.equal(vmOffBehind.needsAttention, false);

  // sortHostModels puts error host ahead of healthy host
  const vmHealthy = deriveHostViewModel({
    host: makeHost({ serverId: "srv_ok", status: "online" }),
    observation: { serverId: "srv_ok", installedDigest: "d1", sourceRevision: revB, targetRevision: revB },
    live: {
      inspectedAt: "2026-12-03T10:06:00Z",
      installedDigest: "d1",
      skillMounted: true,
      mcpEnabled: false, // P1-4: enablePaseoTools=false -> still healthy!
      roleStatuses: [
        {
          id: "r1",
          name: "Role 1",
          expectedProvider: "codex",
          expectedModel: "m1",
          expectedThinking: null,
          installed: true,
          actualProvider: "codex",
          actualModel: "m1",
          actualThinking: null,
          state: "synced",
          defaultAvailable: true,
          autoMatch: null,
        },
      ],
      detectedOverrides: {},
      blockers: [],
      catalog: {},
    },
    inspectState: { state: "ready" },
    policy,
    hubProfilesCount: 1,
    expectedMcpEnabled: false,
    fleetTargetRevision: revB,
    fleetTargetObservedAt: "2026-12-03T10:05:00Z",
    pendingOverrides: undefined,
  });
  assert.equal(vmHealthy.allRolesHealthy, true);
  assert.equal(vmHealthy.isConfirmedSynced, true);
  assert.equal(sortHostModels([vmHealthy, vmErr])[0].host.serverId, "srv_err");

  // P1-5: Paused host behind a new role (live.allRolesHealthy === false) must NOT alarm as needsAttention
  const vmPaused = deriveHostViewModel({
    host: makeHost({ serverId: "srv_paused", status: "online" }),
    observation: { serverId: "srv_paused", installedDigest: "d1", sourceRevision: revA, targetRevision: revA },
    live: {
      inspectedAt: "2026-12-03T10:06:00Z",
      installedDigest: "d1",
      skillMounted: true,
      mcpEnabled: true,
      roleStatuses: [
        {
          id: "r_new",
          name: "New Role",
          expectedProvider: "codex",
          expectedModel: "m1",
          expectedThinking: null,
          installed: false,
          actualProvider: null,
          actualModel: null,
          actualThinking: null,
          state: "missing",
          defaultAvailable: true,
          autoMatch: null,
        },
      ],
      detectedOverrides: {},
      blockers: [],
      catalog: {},
    },
    inspectState: { state: "ready" },
    policy,
    hubProfilesCount: 1,
    fleetTargetRevision: revB,
    fleetTargetObservedAt: "2026-12-03T10:05:00Z",
    pendingOverrides: undefined,
  });
  assert.equal(vmPaused.isPausedBehind, true);
  assert.equal(vmPaused.needsAttention, false);

  // P1-2: Anchor confirmation error sets needsAnchorConfirmation=true
  const vmAnchor = deriveHostViewModel({
    host: makeHost({ serverId: "srv_empty" }),
    observation: {
      serverId: "srv_empty",
      status: "failed",
      lastError: "空设备首次推送需点「中枢推送接入」确认以 ~ 初始化工作区",
    },
    live: undefined,
    inspectState: undefined,
    policy,
    hubProfilesCount: 3,
    fleetTargetRevision: revB,
    fleetTargetObservedAt: "2026-12-03T10:05:00Z",
    pendingOverrides: undefined,
  });
  assert.equal(vmAnchor.needsAnchorConfirmation, true);
});

test("multi-provider hostHasAnyModels breaks zero-candidate deadlock when alternative provider has models", () => {
  const policy = PolicySchema.parse({ repository: TEST_REPO });
  const revA = "a".repeat(40);
  const vmAltReady = deriveHostViewModel({
    host: makeHost({ serverId: "srv_alt" }),
    observation: { serverId: "srv_alt", blockers: ["MODEL_OVERRIDE_REQUIRED"] },
    live: {
      inspectedAt: "2026-12-03T10:00:00Z",
      skillMounted: false,
      mcpEnabled: false,
      roleStatuses: [
        {
          id: "r1",
          name: "审查",
          expectedProvider: "codex",
          expectedModel: "gpt-5.4-mini",
          expectedThinking: "high",
          expectedModeId: "auto-review",
          installed: false,
          actualProvider: null,
          actualModel: null,
          actualThinking: null,
          actualModeId: null,
          state: "blocked",
          defaultAvailable: false,
          autoMatch: null,
        },
      ],
      detectedOverrides: {},
      blockers: [
        {
          code: "MODEL_OVERRIDE_REQUIRED",
          profileId: "r1",
          profileName: "审查",
          provider: "codex",
          candidates: [],
          autoMatch: null,
        },
      ],
      catalog: {
        antigravity: [{ id: "claude-opus-5-5-high", label: "Claude Opus 5.5 (High)", thinkingOptions: [] }],
      },
      providers: [
        {
          id: "antigravity",
          label: "Antigravity",
          available: true,
          status: "ready",
          enabled: true,
          defaultModeId: "full-access",
          modes: [{ id: "full-access", label: "Full access" }],
          modelCount: 1,
        },
        {
          id: "codex",
          label: "Codex",
          available: false,
          status: "unavailable",
          enabled: true,
          defaultModeId: "auto-review",
          modes: [],
          modelCount: 0,
        },
      ],
    },
    inspectState: { state: "ready" },
    policy,
    hubProfilesCount: 1,
    fleetTargetRevision: revA,
    fleetTargetObservedAt: "2026-12-03T10:00:00Z",
    pendingOverrides: undefined,
  });
  assert.equal(vmAltReady.hostHasAnyModels, true);
  assert.equal(vmAltReady.unresolvedModelBlockers.length, 1);

  const vmStaged = deriveHostViewModel({
    host: makeHost({ serverId: "srv_alt" }),
    observation: { serverId: "srv_alt", blockers: ["MODEL_OVERRIDE_REQUIRED"] },
    live: vmAltReady.live,
    inspectState: { state: "ready" },
    policy,
    hubProfilesCount: 1,
    fleetTargetRevision: revA,
    fleetTargetObservedAt: "2026-12-03T10:00:00Z",
    pendingOverrides: {
      r1: { provider: "antigravity", model: "claude-opus-5-5-high", thinkingOptionId: null, modeId: "full-access" },
    },
  });
  assert.equal(vmStaged.unresolvedModelBlockers.length, 0);
  assert.equal(vmStaged.hasPendingOverrideEdits, true);
});

test("unconfigured repository keeps online non-error hosts calm (not needsAttention or falsely synced)", () => {
  const policy = PolicySchema.parse({});
  const vm = deriveHostViewModel({
    host: makeHost({ serverId: "srv_new", status: "online" }),
    observation: undefined,
    live: undefined,
    inspectState: undefined,
    policy,
    hubProfilesCount: 0,
    fleetTargetRevision: null,
    fleetTargetObservedAt: "",
    pendingOverrides: undefined,
  });
  assert.equal(vm.needsAttention, false);
  assert.equal(vm.isConfirmedSynced, false);
  assert.equal(vm.isUnconfirmed, false);
});

const { aggregateFleetCatalog } = await import("../client/fleet-catalog.ts");
const {
  catalogExcludedServerIds,
  computeEligibleCatalogServerIds,
  readInspection,
  refreshFleetModelsOp,
  refreshHostModelsOp,
} = await import("../client/fleet-controller-model.ts");
const {
  clearSharedObserverState,
  getFreshSharedInspections,
  getSharedObservations,
  publishSharedInspection,
  publishSharedPolicy,
} = await import("../client/observer-state.ts");

const earlier = "2026-12-01T09:00:00Z";
const later = "2026-12-01T10:00:00Z";
const provider: ProviderCatalogEntry = {
  id: "codex", label: "Codex", available: true, enabled: true, status: "ready",
  fetchedAt: earlier, defaultModeId: "auto", modes: [{ id: "auto", label: "Auto" }], modelCount: 1,
};
const model = { id: "m1", thinkingOptions: [] };
const role = {
  id: "r1", name: "Role", expectedProvider: "codex", expectedModel: "m1",
  expectedThinking: null, installed: true, actualProvider: "codex", actualModel: "m1",
  actualThinking: null, state: "synced" as const,
};

function live(fields: Partial<LiveHostInspection> = {}): LiveHostInspection {
  return {
    inspectedAt: earlier, skillMounted: true, mcpEnabled: true,
    providers: [provider], catalog: { codex: [model] }, roleStatuses: [role],
    blockers: [], detectedOverrides: {}, autoMatchedOverrides: {}, ...fields,
  };
}

test("readHostInspection retains refresh outcome and nullable provider fetch times", () => {
  for (const fetchedAt of [earlier, null, undefined]) {
    const raw = live({ refreshOutcome: "snapshot_only", providers: [{ ...provider, fetchedAt }] });
    const decoded = readHostInspection(raw, later);
    assert.equal(decoded.refreshOutcome, "snapshot_only");
    assert.equal(decoded.providers?.[0].fetchedAt, fetchedAt);
  }
  assert.equal(readHostInspection(live(), later).refreshOutcome, undefined);
});

test("failed provider refresh retains only missing targets and matching role diagnostics", () => {
  const match = { provider: "codex", model: "m1", thinkingOptionId: null };
  const prev = live({
    catalog: { codex: [model], other: [model], missing: [model] },
    detectedOverrides: { r1: match }, autoMatchedOverrides: { r1: match },
  });
  const other = { ...provider, id: "other", fetchedAt: later };
  const next = live({
    inspectedAt: later, refreshOutcome: "provider_error", installedDigest: "v2",
    skillMounted: false, mcpEnabled: false,
    catalog: { codex: [], other: [{ ...model, id: "m2" }] },
    providers: [{ ...provider, status: "error", available: false, modes: [], modelCount: 0 }, other],
    roleStatuses: [{ ...role, state: "blocked", expectedModeId: null }],
    blockers: [{
      code: "MODEL_OVERRIDE_REQUIRED", profileId: "r1", profileName: "Role",
      provider: "codex", candidates: [], autoMatch: null,
    }],
  });
  const merged = mergeInspectionPreservingCatalog(prev, next, ["codex"]);
  assert.deepEqual(merged, {
    ...next, catalog: { ...next.catalog, codex: [model] }, providers: [provider, other],
    roleStatuses: prev.roleStatuses, blockers: prev.blockers,
    detectedOverrides: prev.detectedOverrides, autoMatchedOverrides: prev.autoMatchedOverrides,
  });
  assert.deepEqual(next.catalog.codex, []);
  assert.equal(next.providers?.[0].status, "error");
  const timeout = live({ refreshOutcome: "timeout", catalog: {}, providers: [other] });
  const restored = mergeInspectionPreservingCatalog(prev, timeout);
  assert.deepEqual(restored.providers, [other, provider]);
  assert.deepEqual(restored.catalog, prev.catalog);
  assert.equal(mergeInspectionPreservingCatalog(undefined, next), next);
  for (const refreshOutcome of [undefined, "refreshed", "snapshot_only"] as const) {
    const success = { ...next, refreshOutcome };
    assert.equal(mergeInspectionPreservingCatalog(prev, success), success);
  }
  const disabled = { ...next, providers: [{ ...provider, enabled: false }] };
  assert.equal(mergeInspectionPreservingCatalog(prev, disabled, ["codex"]), disabled);
  const populated = { ...next, catalog: { codex: [{ ...model, id: "m2" }] } };
  assert.equal(mergeInspectionPreservingCatalog(prev, populated, ["codex"]), populated);
});

test("preserving a timeout catalog cannot restore Kit v1 roles or overrides after a Kit change", () => {
  const match = { provider: "codex", model: "m1", thinkingOptionId: null };
  const prev = live({ detectedOverrides: { r1: match }, autoMatchedOverrides: { r1: match } });
  for (const change of [
    { id: "r2" }, { expectedModel: "m2" }, { expectedProvider: "other" },
    { expectedModeId: "auto" }, { expectedThinking: "high" },
  ]) {
    const next = live({ refreshOutcome: "timeout", catalog: {}, roleStatuses: [{ ...role, ...change }] });
    const merged = mergeInspectionPreservingCatalog(prev, next, ["codex"]);
    assert.equal(merged.catalog.codex, prev.catalog.codex);
    assert.equal(merged.roleStatuses, next.roleStatuses);
    assert.equal(merged.blockers, next.blockers);
    assert.equal(merged.detectedOverrides, next.detectedOverrides);
    assert.equal(merged.autoMatchedOverrides, next.autoMatchedOverrides);
  }
});

test("shared inspections reject only strictly older valid times within a revision", () => {
  clearSharedObserverState();
  const current = live({ inspectedAt: later });
  const old = live();
  publishSharedInspection("srv_1", current, "v1");
  publishSharedInspection("srv_1", old, "v1");
  assert.equal(getFreshSharedInspections().srv_1, current);
  const equal = live({ inspectedAt: "2026-12-01T11:00:00+01:00" });
  publishSharedInspection("srv_1", equal, "v1");
  assert.equal(getFreshSharedInspections().srv_1, equal);
  publishSharedInspection("srv_1", old, "v2");
  assert.equal(getFreshSharedInspections().srv_1, old);
  publishSharedInspection("srv_1", current, "v2");
  assert.equal(getFreshSharedInspections().srv_1, current);
  const invalid = live({ inspectedAt: "invalid" });
  publishSharedInspection("srv_1", invalid, "v2");
  assert.equal(getFreshSharedInspections().srv_1, invalid);
  clearSharedObserverState();
});

test("catalog deduplicates models per host, filters eligibility and compares provider timestamps by instant", () => {
  const agg = aggregateFleetCatalog({
    a: live({ catalog: { codex: [model, model], legacy: [model] } }),
    b: live({
      inspectedAt: later, providers: [{ ...provider, fetchedAt: "2026-12-01T12:00:00+04:00" }],
      catalog: { codex: [model, { ...model, id: "m2" }] },
    }),
    c: live({ providers: [{ ...provider, fetchedAt: "invalid" }], catalog: {}, inspectedAt: "bad" }),
    excluded: live({ providers: [{ ...provider, fetchedAt: later }], catalog: { extra: [model] } }),
    unknown: undefined,
  }, { eligibleServerIds: new Set(["a", "b", "c", "unknown"]) });
  assert.equal(agg.inspectedHostCount, 3);
  assert.deepEqual(agg.providers, ["codex", "legacy"]);
  assert.equal(agg.providerDetails?.codex.latestFetchedAt, earlier);
  assert.equal(agg.providerDetails?.codex.latestInspectedAt, later);
  assert.equal(agg.providerDetails?.legacy.latestFetchedAt, null);
  assert.equal(agg.providerDetails?.legacy.latestInspectedAt, earlier);
  assert.deepEqual(agg.modelsByProvider.codex, [
    { ...model, availableHostCount: 2, observedHostCount: 3, availableHostIds: ["a", "b"] },
    { ...model, id: "m2", availableHostCount: 1, observedHostCount: 3, availableHostIds: ["b"] },
  ]);
  const unavailable = aggregateFleetCatalog({
    a: live({ inspectedAt: "bad", providers: [{ ...provider, available: false }] }),
  });
  assert.equal(unavailable.providerDetails?.codex.latestInspectedAt, null);
  assert.equal(unavailable.providerDetails?.codex.availableHostCount, 0);
  assert.equal(unavailable.modelsByProvider.codex[0].availableHostCount, 1);
  assert.equal(unavailable.modelsByProvider.codex[0].observedHostCount, 1);
  assert.deepEqual(aggregateFleetCatalog({ a: live() }, { eligibleServerIds: new Set() }).providers, []);
});

function stateCell<T>(initial: T) {
  const cell = {
    current: initial,
    set(update: T | ((prev: T) => T)) {
      cell.current = typeof update === "function" ? (update as (prev: T) => T)(cell.current) : update;
    },
  };
  return cell;
}

function refreshHarness(
  reply: (serverId: string) => Promise<unknown>,
  hosts: HubHost[] = [makeHost()],
  excludedServerIds: string[] = [],
) {
  clearSharedObserverState();
  const calls: unknown[] = [];
  const rpc = (async (contract: { name: string }, input: { targetServerId: string }) => {
    calls.push([contract.name, input]);
    return reply(input.targetServerId);
  }) as Rpc;
  const directory: HubDirectoryState = {
    supported: true, self: null, hubSource: null,
    hosts: hosts.map((host) => ({ ...host, enabled: true })),
  };
  const previous = live();
  const inspection = stateCell<Record<string, LiveHostInspection>>({ srv_1: previous });
  const cache = stateCell<Record<string, ObservationRecord>>({});
  const status = stateCell<Record<string, InspectState>>({});
  const policy = {
    status: "ready", values: PolicySchema.parse({ excludedServerIds }),
  } as UseFleetControllerOptions["policy"];
  const unexpected = (): never => assert.fail("Unexpected side effect during inspection");
  const ctx = {
    rpc, activeRpcRef: { current: rpc },
    optionsRef: { current: { policy, toast: { show: unexpected, error: unexpected } } },
    busyTokensRef: { current: {} }, tr: unexpected,
    setHubDirectory: unexpected, setHubLoadError: unexpected, setHubLoaded: unexpected,
    setObsSettledState: unexpected, clearHostNote: unexpected, clearStaleNoteIfNewer: unexpected,
    hubHostsRef: { current: hosts }, hubDirectoryRef: { current: directory },
    inspectSeq: {} as Record<string, number>, lastRevSeen: {} as Record<string, string | null>,
    aux: { latestInspections: { ...inspection.current }, inFlightModelRefreshes: {} as Record<string, number> },
    setInspection: inspection.set, setCache: cache.set, setInspectStatus: status.set,
  };
  const refreshHostModels = refreshHostModelsOp.bind(null, ctx);
  const refreshFleetModels = refreshFleetModelsOp.bind(null, ctx);
  return { ctx, calls, cache, previous, inspection, status, refreshHostModels, refreshFleetModels };
}

const noRefresh: ModelRefreshSummary = {
  providerId: "", total: 0, refreshed: 0, snapshotOnly: 0, timedOut: 0, failed: 0, offlineCount: 0,
};

test("a passive inspection cannot supersede a manual model refresh on the same host", async () => {
  const h = refreshHarness(async () => live({ inspectedAt: later, refreshOutcome: "refreshed" }));
  const pending = h.refreshHostModels("srv_1", "codex");
  assert.equal(await readInspection(h.ctx, "srv_1", "Host 1", true), null);
  assert.equal(h.ctx.inspectSeq.srv_1, 1);
  assert.equal(h.calls.length, 1);
  assert.deepEqual(await pending, { ...noRefresh, providerId: "codex", total: 1, refreshed: 1 });
  assert.equal(h.inspection.current.srv_1.inspectedAt, later);
  assert.equal(getFreshSharedInspections().srv_1, h.inspection.current.srv_1);
  assert.deepEqual(h.ctx.aux.inFlightModelRefreshes, {});
});

test("overlapping refreshes block passive reads only on their host until the last request settles", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let calls = 0;
  const h = refreshHarness(async (id) => {
    if (id === "srv_1" && ++calls === 2) await gate;
    return live({ inspectedAt: later, refreshOutcome: "refreshed" });
  }, [makeHost(), makeHost({ serverId: "srv_2" })]);
  const first = h.refreshHostModels("srv_1", "codex");
  const second = h.refreshHostModels("srv_1", "codex");
  assert.equal(h.ctx.aux.inFlightModelRefreshes.srv_1, 2);
  assert.equal((await first).failed, 1);
  assert.equal(h.ctx.aux.inFlightModelRefreshes.srv_1, 1);
  assert.ok(await readInspection(h.ctx, "srv_2", "Host 2", true));
  assert.equal(await readInspection(h.ctx, "srv_1", "Host 1", true), null);
  assert.equal(h.ctx.inspectSeq.srv_1, 2);
  release();
  assert.equal((await second).refreshed, 1);
  assert.deepEqual(h.ctx.aux.inFlightModelRefreshes, {});
  assert.ok(await readInspection(h.ctx, "srv_1", "Host 1", true));
  assert.equal(h.ctx.inspectSeq.srv_1, 3);
});

test("blank refresh is a no-op and an older Hub snapshot updates both inspection and observation caches", async () => {
  const observation = { serverId: "srv_1", lastObservedAt: later };
  const h = refreshHarness(async () => ({ ...live({ inspectedAt: later }), observation }));
  assert.deepEqual(await h.refreshHostModels("srv_1", "  "), noRefresh);
  assert.deepEqual(await h.refreshFleetModels(" "), noRefresh);
  assert.deepEqual(h.calls, []);
  assert.deepEqual(await h.refreshHostModels("srv_1", " codex "), {
    ...noRefresh, providerId: "codex", total: 1, snapshotOnly: 1,
  });
  assert.deepEqual(h.calls, [["paseoshared.hub.inspect", {
    targetServerId: "srv_1", refreshProviders: ["codex"],
  }]]);
  assert.equal(h.inspection.current.srv_1.inspectedAt, later);
  assert.equal(h.inspection.current.srv_1, h.ctx.aux.latestInspections.srv_1);
  assert.equal(h.inspection.current.srv_1, getFreshSharedInspections().srv_1);
  assert.deepEqual(h.cache.current.srv_1, observation);
  assert.deepEqual(getSharedObservations().records.srv_1, observation);
});

test("provider failures publish a single preserved inspection, skip observations and keep host changes", async () => {
  for (const refreshOutcome of ["provider_error", "timeout"] as const) {
    const h = refreshHarness(async () => ({
      ...live({ inspectedAt: later, refreshOutcome, catalog: {}, providers: [], skillMounted: false }),
      observation: { serverId: "srv_1" },
    }));
    const summary = await h.refreshHostModels("srv_1", "codex", "Host 1");
    assert.equal(summary.failed, Number(refreshOutcome === "provider_error"));
    assert.equal(summary.timedOut, Number(refreshOutcome === "timeout"));
    const merged = h.inspection.current.srv_1;
    assert.equal(merged.catalog.codex, h.previous.catalog.codex);
    assert.equal(merged.providers?.[0], provider);
    assert.equal(merged.refreshOutcome, refreshOutcome);
    assert.equal(merged.skillMounted, false);
    assert.equal(merged.inspectedAt, later);
    assert.equal(merged, h.ctx.aux.latestInspections.srv_1);
    assert.equal(merged, getFreshSharedInspections().srv_1);
    assert.deepEqual(h.cache.current, {});
    assert.deepEqual(getSharedObservations().records, {});
  }
});

test("thrown RPC and stale requests leave previous inspections intact and publish nothing", async () => {
  for (const reason of ["throw", "seq", "rpc", "removed", "revision"]) {
    const h = refreshHarness(async () => {
      if (reason === "throw") throw new Error("unreachable");
      return { ...live({ inspectedAt: later, refreshOutcome: "refreshed" }), observation: { serverId: "srv_1" } };
    });
    const pending = h.refreshHostModels("srv_1", "codex");
    assert.equal(h.ctx.inspectSeq.srv_1, 1);
    if (reason === "seq") h.ctx.inspectSeq.srv_1++;
    if (reason === "rpc") h.ctx.activeRpcRef.current = async () => { throw new Error("different hub"); };
    if (reason === "removed") h.ctx.hubHostsRef.current = [];
    if (reason === "revision") h.ctx.hubDirectoryRef.current.hubSource = {
      repository: TEST_REPO, branch: "main", sourceRevision: "v2", fetchedAt: later, error: null,
    };
    assert.deepEqual(await pending, { ...noRefresh, providerId: "codex", total: 1, failed: 1 });
    assert.deepEqual(h.ctx.aux.inFlightModelRefreshes, {});
    assert.equal(h.inspection.current.srv_1, h.previous);
    assert.equal(h.ctx.aux.latestInspections.srv_1, h.previous);
    assert.deepEqual(getFreshSharedInspections(), {});
    assert.deepEqual(h.cache.current, {});
    assert.deepEqual(getSharedObservations().records, {});
  }
});

test("a late response with an older inspection time cannot regress the local or shared catalog", async () => {
  let count = 0;
  const h = refreshHarness(async () => live({
    inspectedAt: count++ === 0 ? later : earlier, refreshOutcome: "refreshed",
  }));
  await h.refreshHostModels("srv_1", "codex");
  const newest = h.inspection.current.srv_1;
  await h.refreshHostModels("srv_1", "codex");
  assert.equal(h.inspection.current.srv_1, newest);
  await readInspection(h.ctx, "srv_1", "Host 1", true);
  assert.equal(h.calls.length, 3);
  assert.equal(h.status.current.srv_1.state, "ready");
  assert.equal(h.inspection.current.srv_1, newest);
  assert.equal(h.ctx.aux.latestInspections.srv_1, newest);
  assert.equal(getFreshSharedInspections().srv_1, newest);
});

test("fleet refresh uses catalog eligibility, caps concurrency at four and counts mixed outcomes", async () => {
  const outcomes = ["refreshed", "snapshot_only", "timeout", "provider_error", "throw", undefined, "refreshed"];
  const targets = outcomes.map((_, i) => makeHost({ serverId: "srv_" + i, label: "Host " + i }));
  const hosts = [
    ...targets,
    makeHost({ serverId: "offline", status: "offline" }),
    makeHost({ serverId: "excluded" }),
    makeHost({ serverId: "excluded_offline", status: "offline" }),
  ];
  const excluded = ["excluded", "excluded_offline"];
  let active = 0;
  let peak = 0;
  const h = refreshHarness(async (serverId) => {
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    const outcome = outcomes[Number(serverId.slice(4))];
    if (outcome === "throw") throw new Error("RPC failed");
    return { ...live(), refreshOutcome: outcome, observation: { serverId } };
  }, hosts, excluded);
  const directory = h.ctx.hubDirectoryRef.current;
  assert.equal(computeEligibleCatalogServerIds({ ...directory, hosts: [] }, excluded), undefined);
  const ids = new Set(targets.map((host) => host.serverId));
  assert.deepEqual(computeEligibleCatalogServerIds(directory, excluded), ids);
  publishSharedPolicy(PolicySchema.parse({ excludedServerIds: excluded }));
  h.ctx.optionsRef.current.policy = { status: "loading" } as UseFleetControllerOptions["policy"];
  assert.deepEqual(catalogExcludedServerIds(h.ctx.optionsRef.current.policy), excluded);
  assert.deepEqual(await h.refreshFleetModels(" codex "), {
    providerId: "codex", total: 7, refreshed: 2, snapshotOnly: 2, timedOut: 1, failed: 2, offlineCount: 1,
  });
  assert.equal(peak, 4);
  assert.deepEqual(h.calls, targets.map(({ serverId, label }) => ["paseoshared.hub.inspect", {
    targetServerId: serverId, label, refreshProviders: ["codex"],
  }]));
  assert.deepEqual(Object.keys(h.cache.current).sort(), ["srv_0", "srv_1", "srv_5", "srv_6"]);
  assert.deepEqual(getSharedObservations().records, h.cache.current);
  clearSharedObserverState();
});
