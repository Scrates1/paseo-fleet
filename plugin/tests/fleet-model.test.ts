import test from "node:test";
import assert from "node:assert/strict";
import "./setup.ts";
import type { HubHost } from "../client/fleet-model.ts";

const { PolicySchema } = await import("../shared/settings.ts");
const TEST_REPO = "https://example.invalid/acme/paseo-config.git";
const {
  buildHubHosts,
  compareIsoTime,
  computeFleetStats,
  computeFleetTargetRevision,
  deriveHostViewModel,
  mergeObservationRecord,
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
    { srv_1: { targetRevision: "1".repeat(40), lastObservedAt: "2026-12-01T09:00:00+00:00" } },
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
  const obsAfterInspect = {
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
    fleetTargetObservedAt: null,
    pendingOverrides: undefined,
  });
  assert.equal(vm.needsAttention, false);
  assert.equal(vm.isConfirmedSynced, false);
  assert.equal(vm.isUnconfirmed, false);
});
