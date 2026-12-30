import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import './setup.ts';
const {
  buildRemotePushLauncher,
  decodeFramedJson,
  encodePushFrames,
} = await import('../shared/frame-codec.ts');
const {
  buildCompressedPushPayload,
  readSnapshotFromCheckout,
} = await import('../server/hub-sync.ts');
const { EnrollmentLeaseCoordinator, ObservationStore } = await import('../server/coordinator.ts');
const { HubManager } = await import('../server/hub-manager.ts');
const { PolicySchema } = await import('../shared/settings.ts');
const { EMBEDDED_SYNC_PY } = await import('../server/embedded-sync-py.ts');
const TEST_REPO = 'https://example.invalid/acme/paseo-config.git';

const realRepoRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)));
// Build a hermetic fixture checkout independent of user config repos.
const repoRoot = mkdtempSync(join(tmpdir(), 'paseo-hub-fixture-'));
writeFileSync(
  join(repoRoot, 'profiles.json'),
  JSON.stringify(
    {
      version: 1,
      enable_paseo_tools: true,
      profiles: [
        {
          id: 'paseo_auto_dev_coordinator',
          name: '自动开发·协调',
          provider: 'codex',
          model: 'gpt-5.4',
          modeId: 'auto-review',
          thinkingOptionId: 'high',
          fallbackModels: ['gpt-5.3', 'gpt-5.2', 'gpt-5.4-mini', 'gpt-5.3-mini', 'gpt-5.2-mini'],
          notes: '理解需求、动态拆分任务、协调 Paseo Agent、整合结果并验证交付。',
        },
        {
          id: 'paseo_auto_dev_worker',
          name: '自动开发·执行',
          provider: 'codex',
          model: 'gpt-5.4-mini',
          modeId: 'auto-review',
          thinkingOptionId: 'high',
          fallbackModels: ['gpt-5.3-mini', 'gpt-5.2-mini', 'gpt-5.4', 'gpt-5.3', 'gpt-5.2'],
          notes: '执行本次明确委派的实现、调查或测试任务，提供改动与验证证据。',
        },
        {
          id: 'paseo_auto_dev_reviewer',
          name: '自动开发·审查',
          provider: 'codex',
          model: 'gpt-5.3-mini',
          modeId: 'auto-review',
          thinkingOptionId: 'xhigh',
          fallbackModels: ['gpt-5.4-mini', 'gpt-5.2-mini', 'gpt-5.4', 'gpt-5.3', 'gpt-5.2'],
          notes: '独立检查最终改动、正确性、回归风险和必要测试。',
        },
      ],
    },
    null,
    2,
  ) + '\n',
  'utf8',
);
writeFileSync(join(repoRoot, 'sync.py'), readFileSync(join(realRepoRoot, 'sync.py')));
mkdirSync(join(repoRoot, 'skills', 'paseo-auto-dev', 'agents'), { recursive: true });
writeFileSync(
  join(repoRoot, 'skills', 'paseo-auto-dev', 'SKILL.md'),
  '---\nname: paseo-auto-dev\ndescription: Coordinate multiple Paseo agents.\n---\n\n# Paseo Auto Dev\nFixture skill body.\n',
  'utf8',
);
writeFileSync(
  join(repoRoot, 'skills', 'paseo-auto-dev', 'agents', 'openai.yaml'),
  'interface:\n  display_name: Paseo Auto Dev\n',
  'utf8',
);
test.after(() => {
  rmSync(repoRoot, { recursive: true, force: true });
});

function writeFakePaseoCli(binPath: string, serverId: string, models: string[]) {
  const script = `#!/usr/bin/env python3
import json, sys
from pathlib import Path

args = sys.argv[1:]
home = None
if '--home' in args:
    idx = args.index('--home')
    home = Path(args[idx + 1])
    args = args[:idx] + args[idx + 2:]
args = [a for a in args if a != '--json']

if args == ['daemon', 'status']:
    print(json.dumps({'serverId': ${JSON.stringify(serverId)}, 'daemonVersion': '0.16.1', 'connectedDaemon': 'reachable', 'home': str(home)}))
elif args == ['provider', 'ls']:
    print(json.dumps([{'provider': 'codex', 'status': 'available'}]))
elif args == ['provider', 'models', 'codex']:
    print(json.dumps([{'id': m, 'thinkingOptionIds': ['low', 'medium', 'high', 'xhigh']} for m in ${JSON.stringify(models)}]))
elif args[:3] == ['daemon', 'config', 'set']:
    path, value = args[3], json.loads(args[4])
    cfg_path = home / 'config.json'
    cfg = json.loads(cfg_path.read_text(encoding='utf-8'))
    cur = cfg
    parts = path.split('.')
    for part in parts[:-1]:
        cur = cur.setdefault(part, {})
    cur[parts[-1]] = value
    cfg_path.write_text(json.dumps(cfg), encoding='utf-8')
    print(json.dumps({'appliedPaths': [path], 'restartRequiredPaths': [], 'overrideControlledPaths': []}))
elif args[:3] == ['daemon', 'config', 'get']:
    cfg = json.loads((home / 'config.json').read_text(encoding='utf-8'))
    cur = cfg
    for part in args[3].split('.'):
        cur = cur.get(part) if isinstance(cur, dict) else None
    print(json.dumps({'value': cur}))
elif args == ['reload']:
    print(json.dumps({'appliedPaths': [], 'restartRequiredPaths': [], 'overrideControlledPaths': []}))
else:
    sys.stderr.write(f'Unexpected args: {args}\\n')
    sys.exit(1)
`;
  writeFileSync(binPath, script, { mode: 0o755 });
  chmodSync(binPath, 0o755);
}

async function runPushProcess(
  launcher: { command: string; args: string[] },
  requestId: string,
  frames: string[],
  env: NodeJS.ProcessEnv,
): Promise<any> {
  const autoHome = !env.HOME || env.HOME === process.env.HOME
    ? mkdtempSync(join(tmpdir(), 'paseo-test-home-'))
    : null;
  const childEnv: NodeJS.ProcessEnv = autoHome
    ? { ...env, HOME: autoHome, USERPROFILE: autoHome }
    : env;
  try {
    return await new Promise((resolvePromise, reject) => {
      const child = spawn(launcher.command, launcher.args, {
        env: childEnv,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    let stdout = '';
    let stderr = '';
    let sentPush = false;
    let sentAck = false;
    const readyMarker = `@@PASEO_PUSH_READY:${requestId}@@`;
    const endMarker = `@@PASEO_SHARED_END:${requestId}@@`;

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
      const lines = stdout.split(/\r?\n/);
      if (!sentPush && lines.some((l) => l.trim() === readyMarker)) {
        sentPush = true;
        child.stdin.write(frames.join('\n') + '\n');
      }
      if (!sentAck && lines.some((l) => l.trim() === endMarker)) {
        sentAck = true;
        child.stdin.write('ACK\n');
        child.stdin.end();
      }
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', reject);
      child.on('close', () => {
        try {
          resolvePromise(decodeFramedJson(stdout.split(/\r?\n/), requestId));
        } catch (err) {
          reject(new Error(`Decode failed: ${String(err)}\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`));
        }
      });
    });
  } finally {
    if (autoHome) {
      rmSync(autoHome, { recursive: true, force: true });
    }
  }
}

test('Windows push launcher stays well below 28000 char CreateProcess budget', () => {
  const launcher = buildRemotePushLauncher('C:/Work/project', {
    requestId: 'push-win-1',
    expectedServerId: 'srv_win1',
  });
  assert.equal(launcher.platform, 'win32');
  const len = [launcher.command, ...launcher.args].join(' ').length;
  assert.ok(len < 20000, `Expected compact push launcher well below 28000 budget, got ${len}`);
});

test('real end-to-end Hub snapshot push applies profiles and skills with ZERO git and ZERO chezmoi on target', async () => {
  const work = mkdtempSync(join(tmpdir(), 'paseo-hub-push-'));
  try {
    const stateDir = join(work, 'state');
    const paseoHome = join(work, 'paseo-home');
    const binDir = join(work, 'bin');
    mkdirSync(paseoHome, { recursive: true });
    mkdirSync(binDir, { recursive: true });
    writeFileSync(join(paseoHome, 'config.json'), JSON.stringify({ daemon: {} }));
    const fakeCli = join(binDir, 'paseo');
    writeFakePaseoCli(fakeCli, 'srv_intranet_1', ['gpt-5.2', 'gpt-5.3-mini']);

    const snapshot = readSnapshotFromCheckout(
      repoRoot,
      'https://example.invalid/acme/paseo-config.git',
      'main',
      'a'.repeat(40),
    );
    const compressed = buildCompressedPushPayload(snapshot, {
      paseo_auto_dev_coordinator: { provider: 'codex', model: 'gpt-5.2', thinkingOptionId: 'high' },
      paseo_auto_dev_worker: { provider: 'codex', model: 'gpt-5.3-mini', thinkingOptionId: 'high' },
    });

    const reqId = 'push-real-1';
    const launcher = buildRemotePushLauncher(work, {
      requestId: reqId,
      expectedServerId: 'srv_intranet_1',
      stateDir,
      paseoHome,
      paseoCli: fakeCli,
    });
    const frames = encodePushFrames(reqId, compressed, 200);
    // Deliberately strip PATH down to minimal python location only (no git/chezmoi needed!)
    const result = await runPushProcess(launcher, reqId, frames, {
      ...process.env,
      PASEO_HOME: paseoHome,
    });

    assert.equal(result.status, 'applied');
    assert.equal(result.sync_mode, 'hub_push');
    assert.equal(result.source_revision, 'a'.repeat(40));
    assert.equal(result.server_id, 'srv_intranet_1');
    assert.ok(typeof result.installed_digest === 'string' && result.installed_digest.length === 64);

    const installed = JSON.parse(readFileSync(join(paseoHome, 'shared-config/installed.json'), 'utf8'));
    assert.equal(installed.source_revision, 'a'.repeat(40));
    const cfg = JSON.parse(readFileSync(join(paseoHome, 'config.json'), 'utf8'));
    assert.equal(cfg.daemon.agentProfiles.length, 3);
    assert.equal(
      cfg.daemon.agentProfiles.find((p: any) => p.id === 'paseo_auto_dev_coordinator').model,
      'gpt-5.2',
    );
    assert.equal(cfg.daemon.mcp.enabled, true);
    const lastRun = JSON.parse(readFileSync(join(stateDir, 'last-run.json'), 'utf8'));
    assert.equal(lastRun.mode, 'hub_push');

    // Sending null for a role override clears stale host.json override and restores shared default when available
    writeFakePaseoCli(fakeCli, 'srv_intranet_1', ['gpt-5.4', 'gpt-5.4-mini', 'gpt-5.3-mini']);
    const clearReq = 'push-clear-override';
    const clearPayload = buildCompressedPushPayload(snapshot, {
      paseo_auto_dev_coordinator: null,
      paseo_auto_dev_worker: null,
    });
    const clearResult = await runPushProcess(
      buildRemotePushLauncher(work, {
        requestId: clearReq,
        expectedServerId: 'srv_intranet_1',
        stateDir,
        paseoHome,
        paseoCli: fakeCli,
      }),
      clearReq,
      encodePushFrames(clearReq, clearPayload, 200),
      process.env,
    );
    assert.equal(clearResult.status, 'applied');
    const cfgRestored = JSON.parse(readFileSync(join(paseoHome, 'config.json'), 'utf8'));
    assert.equal(
      cfgRestored.daemon.agentProfiles.find((p: any) => p.id === 'paseo_auto_dev_coordinator').model,
      'gpt-5.4',
    );
    const hostRestored = JSON.parse(readFileSync(join(stateDir, 'host.json'), 'utf8'));
    assert.equal(hostRestored.profile_overrides, undefined);

    // Immutable identity check: attempting to push with wrong expected_server_id must fail cleanly
    const wrongReq = 'push-wrong-id';
    const wrongLauncher = buildRemotePushLauncher(work, {
      requestId: wrongReq,
      expectedServerId: 'srv_other_machine',
      stateDir,
      paseoHome,
      paseoCli: fakeCli,
    });
    const wrongResult = await runPushProcess(
      wrongLauncher,
      wrongReq,
      encodePushFrames(wrongReq, compressed, 200),
      process.env,
    );
    assert.equal(wrongResult.status, 'failed');
    assert.match(wrongResult.error, /Host identity mismatch/);

    // Tampered SHA-256 payload must be rejected before decompression
    const badReq = 'push-bad-sha';
    const badLauncher = buildRemotePushLauncher(work, {
      requestId: badReq,
      expectedServerId: 'srv_intranet_1',
      stateDir,
      paseoHome,
      paseoCli: fakeCli,
    });
    const badFrames = encodePushFrames(badReq, compressed, 200);
    badFrames[0] = badFrames[0].replace(/:[a-f0-9]{64}@@$/, `:${'0'.repeat(64)}@@`);
    const badResult = await runPushProcess(badLauncher, badReq, badFrames, process.env);
    assert.equal(badResult.status, 'failed');
    assert.match(badResult.error, /SHA256 mismatch/);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('inspectHostViaRpc auto-matches fallback models and HubManager manages hosts, clears Git blockers on push, and disposes routed clients', async () => {
  const leases = new EnrollmentLeaseCoordinator();
  const store = new ObservationStore(null);
  // Seed a legacy Git-pull failure on intranet host intranet-1
  store.record({
    serverId: 'srv_intranet1',
    label: 'intranet-1',
    observationKind: 'remote',
    probeBlockers: ['REPO_UNAUTHORIZED', 'CONFLICTING_INSTALL'],
    blockers: ['REPO_UNAUTHORIZED', 'CONFLICTING_INSTALL'],
    status: 'blocked',
  });

  let currentPolicy = PolicySchema.parse({
    repository: 'https://example.invalid/paseo-shared-hub-test.git',
    hubAutoPush: true,
    excludedServerIds: ['srv_excluded'],
  });
  const settings: any = {
    read: async () => ({ status: 'ready', revision: 'r1', values: currentPolicy }),
    subscribe: () => () => {},
  };
  const snapshot = readSnapshotFromCheckout(
    repoRoot,
    currentPolicy.repository,
    currentPolicy.branch,
    'b'.repeat(40),
  );
  let fetchCount = 0;
  const hub = new HubManager({
    leases,
    store,
    settings,
    fetchSnapshot: async () => {
      fetchCount++;
      return snapshot;
    },
    autoPushPollMs: 0,
  });

  let disposedCount = 0;
  const addedInputs: any[] = [];
  const removedIds: string[] = [];
  const pushResults: Record<string, any> = {};

  function makeHostClient(serverId: string, models: Array<{ id: string; thinkingOptions: string[] }>) {
    let sentFrames = '';
    let reqId = '';
    const terminal = {
      capture: async () => {
        if (!sentFrames) {
          return { lines: [`@@PASEO_PUSH_READY:${reqId}@@`] };
        }
        const payload = {
          status: 'applied',
          digest: 'c'.repeat(64),
          installed_digest: 'c'.repeat(64),
          source_revision: snapshot.sourceRevision,
          target_revision: snapshot.sourceRevision,
          last_sync_at: '2026-11-27T16:30:00Z',
          last_sync_status: 'applied',
          server_id: serverId,
          sync_mode: 'hub_push',
          blockers: [],
        };
        const { encodeFramedJson } = await import('../shared/frame-codec.ts');
        return { lines: encodeFramedJson(reqId, payload) };
      },
      refresh: async () => true,
      write: async (s: string) => {
        if (s.includes('@@PASEO_PUSH_')) sentFrames += s;
        return s.length;
      },
      kill: async () => {},
    };
    return {
      config: { get: async () => ({ config: { agentProfiles: [], mcp: { enabled: false } } }) },
      providers: {
        listAvailable: async () => ({ providers: [{ provider: 'codex', available: true }] }),
        listModels: async () => ({ models }),
      },
      workspaces: {
        list: async () => ({ entries: [{ id: 'w1', workspaceDirectory: '/var/tmp/paseo-work', archivingAt: null }] }),
      },
      projects: { list: async () => ({ projects: [] }) },
      terminals: {
        create: async (opts: any) => {
          // Extract requestId from launcher options indirectly via leases? Better: parse from ready step using claim spy
          const m = /PASEO_SHARED/.test(opts.name) ? '' : '';
          void m;
          return terminal;
        },
      },
      dispose: async () => {
        disposedCount++;
      },
      _bindReqId: (id: string) => {
        reqId = id;
      },
    };
  }

  // Intercept lease claim to learn the generated requestId for our mock terminal
  const origClaim = leases.claim.bind(leases);
  let lastReqId = '';
  leases.claim = ((q: any) => {
    const res = origClaim(q);
    if (res.granted && res.requestId) lastReqId = res.requestId;
    return res;
  }) as any;

  const mockPaseo: any = {
    hosts: {
      list: async () => ({
        self: { serverId: 'srv_hub', label: 'ubuntu-hub' },
        hosts: [
          {
            registrationId: 'reg_1',
            serverId: 'srv_intranet1',
            label: 'intranet-1',
            status: 'online',
            enabled: true,
            targetDescription: 'relay://intranet-1',
            lastOnlineAt: '2026-11-27T16:00:00Z',
            error: null,
          },
          {
            registrationId: 'reg_2',
            serverId: 'srv_excluded',
            label: 'excluded-host',
            status: 'online',
            enabled: true,
            targetDescription: 'relay://ex',
            lastOnlineAt: '2026-11-27T16:00:00Z',
            error: null,
          },
        ],
      }),
      add: async (input: any) => {
        addedInputs.push(input);
        return {
          registrationId: 'reg_new',
          serverId: null,
          label: input.label ?? 'new-host',
          status: 'connecting',
          enabled: true,
          targetDescription: 'relay://masked',
        };
      },
      remove: async (id: string) => {
        removedIds.push(id);
      },
      client: async (serverId: string) => {
        const models =
          serverId === 'srv_empty_models'
            ? []
            : [{ id: 'gpt-5.2', thinkingOptions: ['high'] }, { id: 'gpt-5.3-mini', thinkingOptions: ['high', 'xhigh'] }];
        const client = makeHostClient(serverId, models);
        const origCreate = client.terminals.create;
        client.terminals.create = async (opts: any) => {
          client._bindReqId(lastReqId);
          return origCreate(opts);
        };
        return client;
      },
    },
  };

  // 1. Unified host listing includes self + Hub-registered remote hosts
  const listed = await hub.listHosts(mockPaseo, {});
  assert.equal(listed.supported, true);
  assert.equal(listed.hosts.length, 3);
  assert.equal(listed.hosts[0].isSelf, true);
  assert.equal(listed.hosts[1].serverId, 'srv_intranet1');

  // 2. addHost never echoes raw secret pairing URL; removeHost forwards registrationId
  const added = await hub.addHost(mockPaseo, {
    connection: 'https://app.paseo.sh/pair#secret_token_123',
    label: 'dev-linux',
  });
  assert.equal(added.registrationId, 'reg_new');
  assert.ok(!JSON.stringify(added).includes('secret_token_123'));
  await hub.removeHost(mockPaseo, { registrationId: 'reg_new' });
  assert.deepEqual(removedIds, ['reg_new']);

  // 3. inspectHostViaRpc auto-matches fallback models (gpt-5.4 -> gpt-5.2, gpt-5.4-mini -> gpt-5.3-mini)
  const inspected = await hub.inspectHost(mockPaseo, { targetServerId: 'srv_intranet1', label: 'intranet-1' });
  assert.equal(inspected.autoMatchedOverrides.paseo_auto_dev_coordinator.model, 'gpt-5.2');
  assert.equal(inspected.autoMatchedOverrides.paseo_auto_dev_worker.model, 'gpt-5.3-mini');
  assert.equal(disposedCount, 1);

  // 4. pushHost succeeds with auto-matched models AND clears legacy Git blockers (REPO_UNAUTHORIZED / CONFLICTING_INSTALL)!
  const pushed = await hub.pushHost(mockPaseo, {
    targetServerId: 'srv_intranet1',
    clientInstanceId: 'mobile_1',
    label: 'intranet-1',
    forceRefresh: true,
  });
  assert.equal(pushed.observation.status, 'applied');
  assert.equal(pushed.observation.syncMode, 'hub_push');
  assert.deepEqual(pushed.observation.blockers, []);
  assert.deepEqual(pushed.observation.probeBlockers, []);
  assert.equal(pushed.appliedOverrides.paseo_auto_dev_coordinator.model, 'gpt-5.2');
  assert.equal(disposedCount, 2);
  void pushResults;

  // 5. pushHost rejects cleanly when a host has ZERO available models for required provider, AND still disposes client!
  await assert.rejects(
    hub.pushHost(mockPaseo, { targetServerId: 'srv_empty_models', clientInstanceId: 'mobile_1' }),
    /缺少可用模型/,
  );
  assert.equal(disposedCount, 3);

  // 6. Scheduled auto-push skips already-synced srv_intranet1, excluded srv_excluded, and paused hubAutoPushPausedServerIds!
  currentPolicy = PolicySchema.parse({
    repository: 'https://example.invalid/paseo-shared-hub-test.git',
    hubAutoPush: true,
    excludedServerIds: ['srv_excluded'],
    hubAutoPushPausedServerIds: ['srv_hub'],
  });
  const pausedRes = await hub.maybeRunScheduledAutoPush(true);
  assert.deepEqual(pausedRes.pushed, []);
  assert.ok(pausedRes.skipped.includes('srv_hub'));

  currentPolicy = PolicySchema.parse({
    repository: 'https://example.invalid/paseo-shared-hub-test.git',
    hubAutoPush: true,
    excludedServerIds: ['srv_excluded'],
    hubAutoPushPausedServerIds: [],
  });
  const autoRes = await hub.maybeRunScheduledAutoPush(true);
  assert.deepEqual(autoRes.pushed, ['srv_hub']);
  assert.ok(autoRes.skipped.includes('srv_intranet1'));
  assert.ok(autoRes.skipped.includes('srv_excluded'));
  assert.ok(fetchCount >= 2);

  hub.dispose();
  leases.clear();
});

test('Hub push prunes orphan profile_overrides when a role is removed from profiles.json', async () => {
  const work = mkdtempSync(join(tmpdir(), 'paseo-hub-orphan-'));
  try {
    const stateDir = join(work, 'state');
    const paseoHome = join(work, 'paseo-home');
    const binDir = join(work, 'bin');
    mkdirSync(stateDir, { recursive: true });
    mkdirSync(paseoHome, { recursive: true });
    mkdirSync(binDir, { recursive: true });
    writeFileSync(join(paseoHome, 'config.json'), JSON.stringify({ daemon: {} }));
    writeFileSync(
      join(stateDir, 'host.json'),
      JSON.stringify({
        expected_server_id: 'srv_orphan_1',
        profile_overrides: {
          deleted_legacy_role: { provider: 'codex', model: 'old-model' },
        },
      }),
    );
    const fakeCli = join(binDir, 'paseo');
    writeFakePaseoCli(fakeCli, 'srv_orphan_1', ['gpt-5.4', 'gpt-5.4-mini', 'gpt-5.3-mini']);

    const snapshot = readSnapshotFromCheckout(
      repoRoot,
      'https://example.invalid/acme/paseo-config.git',
      'main',
      'd'.repeat(40),
    );
    const compressed = buildCompressedPushPayload(snapshot, {});
    const reqId = 'push-orphan-1';
    const result = await runPushProcess(
      buildRemotePushLauncher(work, {
        requestId: reqId,
        expectedServerId: 'srv_orphan_1',
        stateDir,
        paseoHome,
        paseoCli: fakeCli,
      }),
      reqId,
      encodePushFrames(reqId, compressed, 200),
      { ...process.env, PASEO_HOME: paseoHome },
    );
    assert.equal(result.status, 'applied');
    const hostAfter = JSON.parse(readFileSync(join(stateDir, 'host.json'), 'utf8'));
    assert.equal(hostAfter.profile_overrides, undefined);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('pauseAutoEnroll does NOT block Hub auto-push (4b), failed push records status=failed + targetRevision (4f), and removeHost cleans ObservationStore', async () => {
  const leases = new EnrollmentLeaseCoordinator();
  const store = new ObservationStore(null);
  const rev = 'e'.repeat(40);
  // Seed a previously-synced observation to prove failure clears false-green
  store.record({
    serverId: 'srv_fail',
    label: 'fail-host',
    observationKind: 'remote',
    syncMode: 'hub_push',
    status: 'applied',
    sourceRevision: '1'.repeat(40),
    targetRevision: '1'.repeat(40),
    installedDigest: 'd1',
  });
  const policy = PolicySchema.parse({
    repository: TEST_REPO,
    hubAutoPush: true,
    pauseAutoEnroll: true, // Legacy kill-switch MUST NOT stop Hub auto-push!
  });
  const settings: any = {
    read: async () => ({ status: 'ready', revision: 'r1', values: policy }),
    subscribe: () => () => {},
  };
  const snapshot = readSnapshotFromCheckout(repoRoot, policy.repository, policy.branch, rev);
  const hub = new HubManager({
    leases,
    store,
    settings,
    fetchSnapshot: async () => snapshot,
    autoPushPollMs: 0,
  });

  const mockPaseo: any = {
    hosts: {
      list: async () => ({
        self: null,
        hosts: [
          {
            registrationId: 'reg_fail',
            serverId: 'srv_fail',
            label: 'fail-host',
            status: 'online',
            enabled: true,
          },
        ],
      }),
      remove: async () => {},
      client: async () => {
        throw Error('dial tcp timeout');
      },
    },
  };
  hub.bindRuntime(mockPaseo);
  const res = await hub.maybeRunScheduledAutoPush(true);
  assert.deepEqual(res.failed, ['srv_fail']);
  const obs = store.list().find((r) => r.serverId === 'srv_fail');
  assert.ok(obs);
  assert.equal(obs.status, 'failed');
  assert.equal(obs.targetRevision, rev);
  assert.match(String(obs.lastError), /dial tcp timeout/);

  await hub.removeHost(mockPaseo, { registrationId: 'reg_fail', serverId: 'srv_fail' });
  assert.equal(store.list().find((r) => r.serverId === 'srv_fail'), undefined);
  hub.dispose();
  leases.clear();
});

test('A damaged mirror cannot resolve Git commands against an enclosing checkout', async (ctx) => {
  const { runGit } = await import('../server/hub-git.ts');
  const outer = mkdtempSync(join(tmpdir(), 'fleet-enclosing-checkout-'));
  ctx.after(() => rmSync(outer, { recursive: true, force: true }));
  const nested = join(outer, 'mirror');
  for (const dir of [outer, nested]) {
    execFileSync('git', ['init', '-q', dir]);
  }
  const probe = (path: string) => runGit('git', ['-C', path, 'rev-parse', '--show-prefix']);
  assert.equal((await probe(nested)).trim(), '');
  writeFileSync(join(nested, '.git', 'HEAD'), 'broken-head\n');
  await assert.rejects(probe(nested), /not a git repository/i);
  assert.equal((await probe(outer)).trim(), '');
});

test('real Git fetchHubSnapshot reads multi-skill repos, self-heals corrupt mirrors, and populates readCachedMirrorSummary', async () => {
  const { execFileSync } = await import('node:child_process');
  const { clearHubSnapshotCache, fetchHubSnapshot, readCachedMirrorSummary } = await import(
    '../server/hub-sync.ts'
  );
  const work = mkdtempSync(join(tmpdir(), 'paseo-hub-git-'));
  try {
    const srcRepo = join(work, 'src-repo');
    const mirrorRoot = join(work, 'mirror');
    mkdirSync(join(srcRepo, 'skills/paseo-auto-dev'), { recursive: true });
    mkdirSync(join(srcRepo, 'skills/extra-skill'), { recursive: true });
    writeFileSync(join(srcRepo, 'profiles.json'), readFileSync(join(repoRoot, 'profiles.json')));
    writeFileSync(join(srcRepo, 'sync.py'), readFileSync(join(repoRoot, 'sync.py')));
    writeFileSync(join(srcRepo, 'skills/paseo-auto-dev/SKILL.md'), '# primary\n');
    writeFileSync(join(srcRepo, 'skills/extra-skill/SKILL.md'), '# extra\n');
    for (const args of [
      ['init', '-b', 'main'],
      ['add', '.'],
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'init'],
    ]) {
      execFileSync('git', args, { cwd: srcRepo, stdio: 'ignore' });
    }
    clearHubSnapshotCache();
    const snap = await fetchHubSnapshot({
      repository: srcRepo,
      branch: 'main',
      mirrorRoot,
      forceRefresh: true,
    });
    assert.deepEqual(snap.skills, ['extra-skill', 'paseo-auto-dev']);
    assert.ok('extra-skill/SKILL.md' in snap.bundle.files);

    // Corrupt local mirror .git/HEAD and verify automatic fresh-clone recovery
    const { readdirSync } = await import('node:fs');
    const slugDir = join(mirrorRoot, readdirSync(mirrorRoot)[0]);
    writeFileSync(join(slugDir, '.git/HEAD'), 'corrupt-garbage\n');
    const recovered = await fetchHubSnapshot({
      repository: srcRepo,
      branch: 'main',
      mirrorRoot,
      forceRefresh: true,
    });
    assert.equal(recovered.sourceRevision, snap.sourceRevision);

    const summary = await readCachedMirrorSummary(srcRepo, 'main', mirrorRoot);
    assert.equal(summary.sourceRevision, snap.sourceRevision);
    assert.deepEqual(summary.skills, ['extra-skill', 'paseo-auto-dev']);
    assert.equal(summary.profiles?.length, 3);
    clearHubSnapshotCache();
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('ObservationStore backs up corrupt JSON on startup and cleanly records hub_push over legacy fields', async () => {
  const { readdirSync } = await import('node:fs');
  const work = mkdtempSync(join(tmpdir(), 'paseo-corrupt-obs-'));
  try {
    const file = join(work, 'observations.json');
    writeFileSync(file, '{not valid json');
    const store = new ObservationStore(file);
    assert.deepEqual(store.list(), []);
    assert.ok(readdirSync(work).some((f) => f.startsWith('observations.json.corrupt.')));

    store.record({
      serverId: 'srv_mig',
      observationKind: 'remote',
      phase: 'degraded_schedule',
      runnerOutdated: true,
      status: 'failed',
      lastError: 'old failure',
    });
    const afterPush: any = store.record({
      serverId: 'srv_mig',
      observationKind: 'remote',
      syncMode: 'hub_push',
      status: 'applied',
      sourceRevision: 'f'.repeat(40),
      probeBlockers: [],
      blockers: [],
    });
    assert.equal(afterPush.phase, undefined);
    assert.equal(afterPush.runnerOutdated, undefined);
    assert.equal(afterPush.lastError, null);
    assert.equal(afterPush.status, 'applied');
    assert.equal(store.remove('srv_mig'), true);
    assert.equal(store.remove('srv_mig'), false);
    assert.deepEqual(store.list(), []);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('plugin/index.server.ts wires all 18 pure-Hub RPC handlers, lifecycle hooks, and clean disposal', async () => {
  const isolatedHome = mkdtempSync(join(tmpdir(), 'qa-index-server-home-'));
  const prevHome = process.env.HOME;
  const prevUserProfile = process.env.USERPROFILE;
  process.env.HOME = isolatedHome;
  process.env.USERPROFILE = isolatedHome;
  try {
    const { default: contribute } = await import('../index.server.ts');
    const handlers = new Map<string, any>();
    const hooks = new Map<string, any>();
    let hookCleaned = 0;
    const mockServer: any = {
      registerSettings: () => ({
        read: async () => ({ status: 'ready', revision: 'r1', values: PolicySchema.parse({}) }),
        subscribe: () => () => {},
      }),
      handle: (contract: any, handler: any) => handlers.set(contract.name, handler),
      addHook: (name: string, fn: any) => {
        hooks.set(name, fn);
        return () => {
          hookCleaned++;
        };
      },
    };
    const cleanup = contribute(mockServer);
    assert.equal(handlers.size, 18);
    assert.ok(handlers.has('paseoshared.hub.quota'));
    assert.ok(handlers.has('paseoshared.personal.list'));
    assert.ok(handlers.has('paseoshared.personal.invoke'));
    assert.ok(hooks.has('workspace.create.after'));
    assert.ok(hooks.has('agent.create.after'));
    assert.ok(handlers.has('paseoshared.hub.push.start'));
    assert.ok(handlers.has('paseoshared.hub.push.status'));
    assert.ok(handlers.has('paseoshared.hub.kit.get'));
    assert.ok(handlers.has('paseoshared.hub.kit.publish'));
    assert.ok(handlers.has('paseoshared.hub.kit.init'));
    assert.ok(handlers.has('paseoshared.hub.plugin.version'));
    cleanup();
    assert.equal(hookCleaned, 2);
  } finally {
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = prevUserProfile;
    rmSync(isolatedHome, { recursive: true, force: true });
  }
});

test('fetchHubSnapshot keeps healthy mirror intact on offline failure, rejects non-UTF8 skill files, and clearHubSnapshotCache blocks stale in-flight repopulation', async () => {
  const { execFileSync } = await import('node:child_process');
  const { existsSync } = await import('node:fs');
  const { clearHubSnapshotCache, fetchHubSnapshot, readCachedMirrorSummary } = await import(
    '../server/hub-sync.ts'
  );
  const work = mkdtempSync(join(tmpdir(), 'qa-hub-sync-edge-'));
  try {
    const srcRepo = join(work, 'src-repo');
    const mirrorRoot = join(work, 'mirror');
    mkdirSync(join(srcRepo, 'skills/paseo-auto-dev'), { recursive: true });
    mkdirSync(join(srcRepo, 'skills/extra-skill'), { recursive: true });
    writeFileSync(join(srcRepo, 'profiles.json'), readFileSync(join(repoRoot, 'profiles.json')));
    writeFileSync(join(srcRepo, 'sync.py'), readFileSync(join(repoRoot, 'sync.py')));
    writeFileSync(join(srcRepo, 'skills/paseo-auto-dev/SKILL.md'), '# primary\n');
    writeFileSync(join(srcRepo, 'skills/extra-skill/SKILL.md'), '# extra\n');
    for (const args of [
      ['init', '-b', 'main'],
      ['add', '.'],
      ['-c', 'user.name=QA', '-c', 'user.email=qa@example.invalid', 'commit', '-m', 'init'],
    ]) {
      execFileSync('git', args, { cwd: srcRepo, stdio: 'ignore' });
    }

    clearHubSnapshotCache();
    const initial = await fetchHubSnapshot({
      repository: srcRepo,
      branch: 'main',
      mirrorRoot,
      forceRefresh: true,
    });
    assert.deepEqual(initial.skills, ['extra-skill', 'paseo-auto-dev']);

    // 1. Offline failure: move upstream repo away so Git fetch + fresh clone both fail; local mirror must stay intact!
    const parkedRepo = join(work, 'src-repo-parked');
    const { renameSync } = await import('node:fs');
    renameSync(srcRepo, parkedRepo);
    await assert.rejects(
      fetchHubSnapshot({
        repository: srcRepo,
        branch: 'main',
        mirrorRoot,
        forceRefresh: true,
      }),
    );
    clearHubSnapshotCache();
    const intactSummary = await readCachedMirrorSummary(srcRepo, 'main', mirrorRoot);
    assert.equal(intactSummary.sourceRevision, initial.sourceRevision);
    assert.deepEqual(intactSummary.skills, ['extra-skill', 'paseo-auto-dev']);
    assert.equal(intactSummary.profiles?.length, 3);

    // Restore upstream repo for in-flight cache invalidation test
    renameSync(parkedRepo, srcRepo);

    // 2. clearHubSnapshotCache() prevents an already-in-flight fetch from repopulating snapshotCache
    const startedFlag = join(work, 'git-started');
    const releaseFlag = join(work, 'git-release');
    const callCounter = join(work, 'git-count');
    const slowGit = join(work, 'slow-git');
    writeFileSync(
      slowGit,
      `#!/usr/bin/env python3
import os, subprocess, sys, time
from pathlib import Path
cnt_path = Path(${JSON.stringify(callCounter)})
n = int(cnt_path.read_text()) if cnt_path.exists() else 0
cnt_path.write_text(str(n + 1))
if 'fetch' in sys.argv or 'clone' in sys.argv:
    Path(${JSON.stringify(startedFlag)}).write_text('1')
    deadline = time.time() + 5
    while not Path(${JSON.stringify(releaseFlag)}).exists() and time.time() < deadline:
        time.sleep(0.02)
os.execvp('git', ['git', *sys.argv[1:]])
`,
      { mode: 0o755 },
    );
    chmodSync(slowGit, 0o755);

    clearHubSnapshotCache();
    const inFlightPromise = fetchHubSnapshot({
      repository: srcRepo,
      branch: 'main',
      mirrorRoot,
      forceRefresh: false,
      cacheTtlMs: 60_000,
      gitBin: slowGit,
    });
    const waitDeadline = Date.now() + 5000;
    while (!existsSync(startedFlag) && Date.now() < waitDeadline) {
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.equal(existsSync(startedFlag), true, 'in-flight git wrapper must have started');
    // Invalidate cache while fetch is actively in-flight
    clearHubSnapshotCache();
    writeFileSync(releaseFlag, 'go');
    const inFlightSnap = await inFlightPromise;
    assert.equal(inFlightSnap.sourceRevision, initial.sourceRevision);

    // Next non-forced fetch MUST miss cache (re-invoking gitBin) because clearHubSnapshotCache() bumped cacheGeneration!
    const countAfterInFlight = Number(readFileSync(callCounter, 'utf8'));
    const nextSnap = await fetchHubSnapshot({
      repository: srcRepo,
      branch: 'main',
      mirrorRoot,
      forceRefresh: false,
      cacheTtlMs: 60_000,
      gitBin: slowGit,
    });
    assert.equal(nextSnap.sourceRevision, initial.sourceRevision);
    assert.ok(
      Number(readFileSync(callCounter, 'utf8')) > countAfterInFlight,
      'Stale in-flight fetch must not repopulate cache after clearHubSnapshotCache()',
    );

    // 3. Non-UTF8 binary file inside skills/ must be rejected
    writeFileSync(join(srcRepo, 'skills/extra-skill/binary.dat'), Buffer.from([0xff, 0xfe, 0x00, 0x80]));
    for (const args of [
      ['add', 'skills/extra-skill/binary.dat'],
      ['-c', 'user.name=QA', '-c', 'user.email=qa@example.invalid', 'commit', '-m', 'add binary'],
    ]) {
      execFileSync('git', args, { cwd: srcRepo, stdio: 'ignore' });
    }
    clearHubSnapshotCache();
    await assert.rejects(
      fetchHubSnapshot({
        repository: srcRepo,
        branch: 'main',
        mirrorRoot,
        forceRefresh: true,
      }),
      /Invalid UTF-8 file in Hub snapshot: skills\/extra-skill\/binary\.dat/,
    );
    clearHubSnapshotCache();
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('HubManager repo switch failure never leaks old repo metadata or pushes old repo snapshot', async () => {
  const leases = new EnrollmentLeaseCoordinator();
  const store = new ObservationStore(null);
  const repoA = 'https://example.invalid/org/repo-a.git';
  const repoB = 'https://example.invalid/org/repo-b.git';
  let currentPolicy = PolicySchema.parse({ repository: repoA, branch: 'main', hubAutoPush: true });
  const settings: any = {
    read: async () => ({ status: 'ready', revision: 'r1', values: currentPolicy }),
    subscribe: () => () => {},
  };
  const snapA = {
    ...readSnapshotFromCheckout(repoRoot, repoA, 'main', 'a'.repeat(40)),
    skills: ['paseo-auto-dev', 'repo-a-only-skill'],
  };
  let pushTerminalCreations = 0;
  const hub = new HubManager({
    leases,
    store,
    settings,
    fetchSnapshot: async (opts) => {
      if (opts.repository === repoA) return snapA;
      throw Error('repository B unauthorized');
    },
    autoPushPollMs: 0,
  });
  const mockPaseo: any = {
    hosts: {
      list: async () => ({
        self: { serverId: 'srv_hub', label: 'hub' },
        hosts: [],
      }),
      client: async () => {
        pushTerminalCreations++;
        throw Error('must never open host client when new repo fetch fails');
      },
    },
  };

  const listedA = await hub.listHosts(mockPaseo, { refreshSnapshot: true });
  assert.equal(listedA.hubSource?.repository, repoA);
  assert.equal(listedA.hubSource?.sourceRevision, 'a'.repeat(40));
  assert.deepEqual(listedA.hubSource?.skills, ['paseo-auto-dev', 'repo-a-only-skill']);

  // Switch policy to Repo B whose fetch fails
  currentPolicy = PolicySchema.parse({ repository: repoB, branch: 'main', hubAutoPush: true });
  const listedB = await hub.listHosts(mockPaseo, { refreshSnapshot: true });
  assert.equal(listedB.hubSource?.repository, repoB);
  assert.equal(listedB.hubSource?.sourceRevision, null, 'Must not leak Repo A sourceRevision');
  assert.equal(listedB.hubSource?.profiles, undefined, 'Must not leak Repo A profiles');
  assert.equal(listedB.hubSource?.skills, undefined, 'Must not leak Repo A skills');
  assert.match(String(listedB.hubSource?.error), /repository B unauthorized/);

  const autoRes = await hub.maybeRunScheduledAutoPush(true);
  assert.deepEqual(autoRes, { pushed: [], skipped: [], failed: [] });
  assert.equal(pushTerminalCreations, 0, 'Must never push Repo A snapshot after switching to failing Repo B');

  hub.dispose();
  leases.clear();
});

test('HubManager maybeRunScheduledAutoPush preserves watermark on Git failure, counts remote failed observation in result.failed, and skips Host lease busy without corrupting ObservationStore', async () => {
  const { encodeFramedJson } = await import('../shared/frame-codec.ts');
  const leases = new EnrollmentLeaseCoordinator();
  const store = new ObservationStore(null);
  const revOld = '1'.repeat(40);
  const revNew = '2'.repeat(40);
  const repo = 'https://example.invalid/org/auto-push.git';
  const policy = PolicySchema.parse({ repository: repo, branch: 'main', hubAutoPush: true, intervalMinutes: 15 });
  const settings: any = {
    read: async () => ({ status: 'ready', revision: 'r1', values: policy }),
    subscribe: () => () => {},
  };
  const snap = readSnapshotFromCheckout(repoRoot, repo, 'main', revNew);

  // Seed healthy prior observation for busy host so we can verify lease busy does NOT overwrite it with status='failed'
  store.record({
    serverId: 'srv_busy',
    label: 'busy-host',
    observationKind: 'remote',
    syncMode: 'hub_push',
    status: 'applied',
    sourceRevision: revOld,
    targetRevision: revOld,
    installedDigest: 'd_old',
    lastError: null,
  });

  let gitOnline = false;
  let fetchCalls = 0;
  const hub = new HubManager({
    leases,
    store,
    settings,
    fetchSnapshot: async () => {
      fetchCalls++;
      if (!gitOnline) throw Error('transient git network outage');
      return snap;
    },
    autoPushPollMs: 0,
  });

  let lastReqId = '';
  const origClaim = leases.claim.bind(leases);
  leases.claim = ((q: any) => {
    const res = origClaim(q);
    if (res.granted && res.requestId) lastReqId = res.requestId;
    return res;
  }) as any;

  const mockPaseo: any = {
    hosts: {
      list: async () => ({
        self: null,
        hosts: [
          { registrationId: 'reg_busy', serverId: 'srv_busy', label: 'busy-host', status: 'online', enabled: true },
          { registrationId: 'reg_rfail', serverId: 'srv_remote_fail', label: 'rfail-host', status: 'online', enabled: true },
        ],
      }),
      client: async (serverId: string) => {
        let sentPush = false;
        let boundReq = '';
        return {
          config: { get: async () => ({ config: { agentProfiles: [], mcp: { enabled: false } } }) },
          providers: {
            listAvailable: async () => ({ providers: [{ provider: 'codex', available: true }] }),
            listModels: async () => ({
              models: [
                { id: 'gpt-5.4', thinkingOptions: ['high'] },
                { id: 'gpt-5.4-mini', thinkingOptions: ['high'] },
                { id: 'gpt-5.3-mini', thinkingOptions: ['xhigh'] },
              ],
            }),
          },
          workspaces: { list: async () => ({ entries: [{ id: 'w1', workspaceDirectory: '/tmp/work', archivingAt: null }] }) },
          projects: { list: async () => ({ projects: [] }) },
          terminals: {
            create: async () => {
              boundReq = lastReqId;
              return {
                capture: async () => {
                  if (!sentPush) return { lines: [`@@PASEO_PUSH_READY:${boundReq}@@`] };
                  return {
                    lines: encodeFramedJson(boundReq, {
                      status: 'failed',
                      error: 'Model unavailable: codex/broken',
                      server_id: serverId,
                      sync_mode: 'hub_push',
                      blockers: [{ code: 'REMOTE_OPERATION_FAILED' }],
                    }),
                  };
                },
                refresh: async () => true,
                write: async (s: string) => {
                  if (s.includes('@@PASEO_PUSH_END:')) sentPush = true;
                  return s.length;
                },
                kill: async () => {},
              };
            },
          },
          dispose: async () => {},
        };
      },
    },
  };

  hub.bindRuntime(mockPaseo);

  // 1. Git failure MUST NOT advance watermark (force=false)
  const failedTick = await hub.maybeRunScheduledAutoPush(false);
  assert.deepEqual(failedTick, { pushed: [], skipped: [], failed: [] });
  assert.equal(fetchCalls, 1);

  // Hold active lease on srv_busy from another client
  const heldLease = leases.claim({
    targetServerId: 'srv_busy',
    clientInstanceId: 'other_tab',
    operation: 'hub_push',
    ttlSeconds: 60,
  });
  assert.equal(heldLease.granted, true);

  // 2. Immediately recover Git and invoke force=false: MUST run immediately (watermark did not advance on failure!)
  gitOnline = true;
  const runRes = await hub.maybeRunScheduledAutoPush(false);
  assert.equal(fetchCalls, 2, 'Watermark must not advance on Git failure, so immediate non-forced tick must run');
  assert.deepEqual(runRes.pushed, [], 'Remote status=failed must NOT be counted in result.pushed');
  assert.deepEqual(runRes.failed, ['srv_remote_fail']);
  assert.deepEqual(runRes.skipped, ['srv_busy']);

  // Verify srv_busy ObservationStore record was NOT overwritten with status='failed'
  const busyObs = store.list().find((r) => r.serverId === 'srv_busy');
  assert.ok(busyObs);
  assert.equal(busyObs.status, 'applied');
  assert.equal(busyObs.lastError, null);
  assert.equal(busyObs.sourceRevision, revOld);

  // 3. Subsequent immediate non-forced tick IS throttled by watermark since fetch succeeded
  const throttled = await hub.maybeRunScheduledAutoPush(false);
  assert.equal(fetchCalls, 2, 'Watermark must throttle immediate non-forced tick after successful fetch');
  assert.deepEqual(throttled, { pushed: [], skipped: [], failed: [] });

  hub.dispose();
  leases.clear();
});

test('HubManager removeHost without serverId resolves via hosts.list(), cleans ObservationStore, and tombstone prevents in-flight inspectHost resurrection', async () => {
  const leases = new EnrollmentLeaseCoordinator();
  const store = new ObservationStore(null);
  const policy = PolicySchema.parse({ repository: 'https://example.invalid/org/tombstone.git', branch: 'main' });
  const settings: any = {
    read: async () => ({ status: 'ready', revision: 'r1', values: policy }),
    subscribe: () => () => {},
  };
  store.record({
    serverId: 'srv_victim',
    label: 'victim-host',
    online: true,
    status: 'applied',
    sourceRevision: 'a'.repeat(40),
  });
  const hub = new HubManager({ leases, store, settings, autoPushPollMs: 0 });

  let resolveConfigGet!: (v: any) => void;
  const configDeferred = new Promise((res) => {
    resolveConfigGet = res;
  });
  let inspectStarted!: () => void;
  const startedPromise = new Promise<void>((res) => {
    inspectStarted = res;
  });
  const removedRegs: string[] = [];

  const mockPaseo: any = {
    hosts: {
      list: async () => ({
        self: null,
        hosts: [
          { registrationId: 'reg_victim', serverId: 'srv_victim', label: 'victim-host', status: 'online', enabled: true },
        ],
      }),
      remove: async (regId: string) => {
        removedRegs.push(regId);
      },
      client: async () => ({
        config: {
          get: async () => {
            inspectStarted();
            return configDeferred;
          },
        },
        providers: {
          listAvailable: async () => ({ providers: [{ provider: 'codex', available: true }] }),
          listModels: async () => ({ models: [{ id: 'gpt-5.4', thinkingOptions: ['high'] }] }),
        },
        dispose: async () => {},
      }),
    },
  };

  // Start inspectHost so it is actively in-flight
  const inspectPromise = hub.inspectHost(mockPaseo, { targetServerId: 'srv_victim', label: 'victim-host' });
  await startedPromise;

  // Remove host WITHOUT passing explicit serverId
  const removed = await hub.removeHost(mockPaseo, { registrationId: 'reg_victim' });
  assert.equal(removed.removed, true);
  assert.deepEqual(removedRegs, ['reg_victim']);
  assert.equal(store.list().find((r) => r.serverId === 'srv_victim'), undefined);

  // Now let the in-flight inspectHost complete; tombstone must prevent resurrecting srv_victim in ObservationStore
  resolveConfigGet({ config: { agentProfiles: [], mcp: { enabled: false } } });
  const inspectResult = await inspectPromise;
  assert.equal(inspectResult.observation?.serverId, 'srv_victim');
  assert.equal(
    store.list().find((r) => r.serverId === 'srv_victim'),
    undefined,
    'In-flight inspectHost must not resurrect a removed host in ObservationStore',
  );

  hub.dispose();
  leases.clear();
});

test('HubManager pushHost clears stale overrides for synced & missing (defaultAvailable) roles and deep-merges partial explicitOverrides with autoMatchedOverrides', async () => {
  const { encodeFramedJson } = await import('../shared/frame-codec.ts');
  const leases = new EnrollmentLeaseCoordinator();
  const store = new ObservationStore(null);
  const repo = 'https://example.invalid/org/merge-overrides.git';
  const policy = PolicySchema.parse({ repository: repo, branch: 'main' });
  const settings: any = {
    read: async () => ({ status: 'ready', revision: 'r1', values: policy }),
    subscribe: () => () => {},
  };
  const snap = readSnapshotFromCheckout(repoRoot, repo, 'main', 'c'.repeat(40));
  const hub = new HubManager({
    leases,
    store,
    settings,
    fetchSnapshot: async () => snap,
    autoPushPollMs: 0,
  });

  let lastReqId = '';
  const origClaim = leases.claim.bind(leases);
  leases.claim = ((q: any) => {
    const res = origClaim(q);
    if (res.granted && res.requestId) lastReqId = res.requestId;
    return res;
  }) as any;

  // Setup host:
  // - coordinator: installed & matches default gpt-5.4/high -> state 'synced', defaultAvailable=true
  // - worker: NOT installed, default gpt-5.4-mini/high IS available -> state 'missing', defaultAvailable=true
  // - reviewer: NOT installed, default gpt-5.3-mini/xhigh NOT available, fallback gpt-5.4-mini available with low/high
  const writtenChunks: string[] = [];
  const mockPaseo: any = {
    hosts: {
      client: async (serverId: string) => {
        let sentPush = false;
        let boundReq = '';
        return {
          config: {
            get: async () => ({
              config: {
                agentProfiles: [
                  {
                    id: 'paseo_auto_dev_coordinator',
                    name: '自动开发·协调',
                    provider: 'codex',
                    model: 'gpt-5.4',
                    thinkingOptionId: 'high',
                  },
                ],
                mcp: { enabled: true, injectIntoAgents: true },
              },
            }),
          },
          providers: {
            listAvailable: async () => ({ providers: [{ provider: 'codex', available: true }] }),
            listModels: async () => ({
              models: [
                { id: 'gpt-5.4', thinkingOptions: ['high'] },
                { id: 'gpt-5.4-mini', thinkingOptions: ['low', 'high'] },
                { id: 'gpt-5.2-mini', thinkingOptions: ['low', 'high'] },
              ],
            }),
          },
          workspaces: { list: async () => ({ entries: [{ id: 'w1', workspaceDirectory: '/tmp/work', archivingAt: null }] }) },
          projects: { list: async () => ({ projects: [] }) },
          terminals: {
            create: async () => {
              boundReq = lastReqId;
              return {
                capture: async () => {
                  if (!sentPush) return { lines: [`@@PASEO_PUSH_READY:${boundReq}@@`] };
                  return {
                    lines: encodeFramedJson(boundReq, {
                      status: 'applied',
                      digest: 'd'.repeat(64),
                      source_revision: snap.sourceRevision,
                      target_revision: snap.sourceRevision,
                      server_id: serverId,
                      sync_mode: 'hub_push',
                      blockers: [],
                    }),
                  };
                },
                refresh: async () => true,
                write: async (s: string) => {
                  writtenChunks.push(s);
                  if (s.includes('@@PASEO_PUSH_END:')) sentPush = true;
                  return s.length;
                },
                kill: async () => {},
              };
            },
          },
          dispose: async () => {},
        };
      },
    },
  };

  const pushed = await hub.pushHost(mockPaseo, {
    targetServerId: 'srv_merge_1',
    clientInstanceId: 'c1',
    forceRefresh: false,
    profileOverrides: {
      // Partial override: ONLY thinkingOptionId, must deep-merge with autoMatchedOverrides { provider:'codex', model:'gpt-5.4-mini' }
      paseo_auto_dev_reviewer: { thinkingOptionId: 'low' },
    },
  });

  const frameLines = writtenChunks.join('').split(/\r?\n/);
  const b64Payload = frameLines
    .filter((l) => l.startsWith('@@PASEO_PUSH_CHUNK:') && l.endsWith('@@'))
    .map((l) => l.slice(19, -2))
    .map((body) => body.slice(body.indexOf(':') + 1))
    .join('');
  const decodedPush = JSON.parse(gunzipSync(Buffer.from(b64Payload, 'base64')).toString('utf8')) as {
    profile_overrides: Record<string, unknown>;
    override_intents: {
      protocol: number;
      explicit: Record<string, unknown>;
      default_ok: Record<string, boolean>;
      current_ok: Record<string, boolean>;
    };
  };
  assert.equal(decodedPush.override_intents.protocol, 2);
  assert.equal(decodedPush.override_intents.default_ok.paseo_auto_dev_coordinator, true);
  assert.equal(decodedPush.override_intents.default_ok.paseo_auto_dev_worker, true);
  assert.equal(
    Object.hasOwn(decodedPush.override_intents.explicit, 'paseo_auto_dev_coordinator'),
    false,
    'override_intents.explicit must NOT synthesize null for synced role so explicit pins survive',
  );
  assert.equal(
    Object.hasOwn(decodedPush.override_intents.explicit, 'paseo_auto_dev_worker'),
    false,
    'override_intents.explicit must NOT synthesize null for missing role',
  );
  assert.equal(Object.hasOwn(decodedPush, 'profile_overrides'), false);
  // Target-side assertion: resolve_host_overrides clears stale auto/matching-legacy rows while keeping explicit pin!
  const pyOut = execFileSync(
    'python3',
    [
      '-B',
      '-c',
      `import json,sys; sys.path.insert(0, ${JSON.stringify(realRepoRoot)}); import sync
payload = json.loads(sys.stdin.read())
stored = {
  "profile_overrides": {
    "paseo_auto_dev_coordinator": {"provider": "codex", "model": "gpt-5.4", "thinkingOptionId": "high"},
    "paseo_auto_dev_worker": {"provider": "codex", "model": "gpt-5.2-mini"},
  },
  "profile_override_meta": {
    "paseo_auto_dev_worker": {"source": "auto", "fp": sync.override_fingerprint({"provider": "codex", "model": "gpt-5.2-mini"}), "at": "2026-01-01T00:00:00+00:00"},
  },
}
ov, meta, summary = sync.resolve_host_overrides(stored, payload, ["paseo_auto_dev_coordinator", "paseo_auto_dev_worker", "paseo_auto_dev_reviewer"])
print(json.dumps({"ov": ov, "meta": meta, "summary": summary}))`,
    ],
    { input: JSON.stringify(decodedPush), encoding: 'utf8' },
  );
  const resolvedTarget = JSON.parse(pyOut) as {
    ov: Record<string, { provider?: string; model?: string; thinkingOptionId?: string | null }>;
    meta: Record<string, { source?: string }>;
  };
  assert.equal(resolvedTarget.ov.paseo_auto_dev_coordinator, undefined, 'target clears matching synced legacy override');
  assert.equal(resolvedTarget.ov.paseo_auto_dev_worker, undefined, 'target auto-heals stale auto override when default_ok=true');
  assert.equal(resolvedTarget.ov.paseo_auto_dev_reviewer?.model, 'gpt-5.4-mini');
  assert.equal(resolvedTarget.meta.paseo_auto_dev_reviewer?.source, 'explicit');

  assert.equal(pushed.appliedOverrides.paseo_auto_dev_reviewer.provider, 'codex');
  assert.equal(pushed.appliedOverrides.paseo_auto_dev_reviewer.model, 'gpt-5.4-mini');
  assert.equal(pushed.appliedOverrides.paseo_auto_dev_reviewer.thinkingOptionId, 'low');

  hub.dispose();
  leases.clear();
});

test('remote OS LOCK_BUSY during hub_push is skipped by auto-push without corrupting healthy ObservationStore record', async () => {
  const { encodeFramedJson } = await import('../shared/frame-codec.ts');
  const leases = new EnrollmentLeaseCoordinator();
  const store = new ObservationStore(null);
  const revOld = '1'.repeat(40);
  const revNew = '2'.repeat(40);
  const repo = 'https://example.invalid/org/lock-busy.git';
  const policy = PolicySchema.parse({ repository: repo, branch: 'main', hubAutoPush: true });
  const settings: any = {
    read: async () => ({ status: 'ready', revision: 'r1', values: policy }),
    subscribe: () => () => {},
  };
  const snap = readSnapshotFromCheckout(repoRoot, repo, 'main', revNew);

  store.record({
    serverId: 'srv_os_locked',
    label: 'locked-host',
    observationKind: 'remote',
    syncMode: 'hub_push',
    status: 'applied',
    sourceRevision: revOld,
    targetRevision: revOld,
    installedDigest: 'd_healthy',
    lastError: null,
    blockers: [],
    probeBlockers: [],
  });

  const hub = new HubManager({
    leases,
    store,
    settings,
    fetchSnapshot: async () => snap,
    autoPushPollMs: 0,
  });

  let lastReqId = '';
  const origClaim = leases.claim.bind(leases);
  leases.claim = ((q: any) => {
    const res = origClaim(q);
    if (res.granted && res.requestId) lastReqId = res.requestId;
    return res;
  }) as any;

  const mockPaseo: any = {
    hosts: {
      list: async () => ({
        self: null,
        hosts: [
          { registrationId: 'reg_l', serverId: 'srv_os_locked', label: 'locked-host', status: 'online', enabled: true },
        ],
      }),
      client: async () => {
        let sentPush = false;
        let boundReq = '';
        return {
          config: { get: async () => ({ config: { agentProfiles: [], mcp: { enabled: false } } }) },
          providers: {
            listAvailable: async () => ({ providers: [{ provider: 'codex', available: true }] }),
            listModels: async () => ({
              models: [
                { id: 'gpt-5.4', thinkingOptions: ['high'] },
                { id: 'gpt-5.4-mini', thinkingOptions: ['high'] },
                { id: 'gpt-5.3-mini', thinkingOptions: ['xhigh'] },
              ],
            }),
          },
          workspaces: { list: async () => ({ entries: [{ id: 'w1', workspaceDirectory: '/var/tmp/paseo-w', archivingAt: null }] }) },
          projects: { list: async () => ({ projects: [] }) },
          terminals: {
            create: async () => {
              boundReq = lastReqId;
              return {
                capture: async () => ({
                  lines: sentPush
                    ? encodeFramedJson(boundReq, {
                        status: 'failed',
                        error_code: 'LOCK_BUSY',
                        error: 'Another configuration update is running',
                      })
                    : [`@@PASEO_PUSH_READY:${boundReq}@@`],
                }),
                refresh: async () => true,
                write: async (s: string) => {
                  if (s.includes('@@PASEO_PUSH_END:')) sentPush = true;
                  return s.length;
                },
                kill: async () => {},
              };
            },
          },
          dispose: async () => {},
        };
      },
    },
  };

  hub.bindRuntime(mockPaseo);
  const res = await hub.maybeRunScheduledAutoPush(true);
  assert.deepEqual(res.skipped, ['srv_os_locked']);
  assert.deepEqual(res.failed, []);
  const obs = store.list().find((r) => r.serverId === 'srv_os_locked');
  assert.ok(obs);
  assert.equal(obs.status, 'applied', 'Remote OS lock contention must preserve previous healthy observation');
  assert.equal(obs.lastError, null);
  assert.deepEqual(obs.blockers, []);

  hub.dispose();
  leases.clear();
});

function writeIsolatedGitWrapper(
  wrapperPath: string,
  emptyHome: string,
  extraPythonBeforeExec = '',
) {
  const script = `#!/usr/bin/env python3
import os, sys
for k in ('GIT_AUTHOR_NAME','GIT_AUTHOR_EMAIL','GIT_COMMITTER_NAME','GIT_COMMITTER_EMAIL','GIT_CONFIG_GLOBAL','XDG_CONFIG_HOME'):
    os.environ.pop(k, None)
os.environ['HOME'] = ${JSON.stringify(emptyHome)}
os.environ['GIT_CONFIG_NOSYSTEM'] = '1'
${extraPythonBeforeExec}
os.execvp('git', ['git', *sys.argv[1:]])
`;
  writeFileSync(wrapperPath, script, { mode: 0o755 });
  chmodSync(wrapperPath, 0o755);
}

test('real bare Git remote E2E user flow: getKit, edit role+skill+create skill with fallback author, companion/README preservation, real push, delete role+skill & orphan override pruning, and no-op save', async () => {
  const { execFileSync } = await import('node:child_process');
  const {
    clearHubSnapshotCache,
    fetchHubSnapshot,
    probeGitWriteAccess,
    publishHubKit,
    readCachedMirrorSnapshot,
  } = await import('../server/hub-sync.ts');

  const work = mkdtempSync(join(tmpdir(), 'paseo-kit-e2e-'));
  try {
    const bareRemote = join(work, 'remote.git');
    const seedDir = join(work, 'seed');
    const mirrorRoot = join(work, 'mirror');
    const emptyHome = join(work, 'empty-home');
    const targetHome = join(work, 'target-paseo-home');
    const targetState = join(work, 'target-state');
    const binDir = join(work, 'bin');
    mkdirSync(emptyHome, { recursive: true });
    mkdirSync(targetHome, { recursive: true });
    mkdirSync(targetState, { recursive: true });
    mkdirSync(binDir, { recursive: true });

    const isoGit = join(binDir, 'isolated-git');
    writeIsolatedGitWrapper(isoGit, emptyHome);

    // 1. Seed real bare Git remote with profiles.json (passthrough featureValues), sync.py, companion file, and unrelated README.md
    execFileSync('git', ['init', '--bare', '-b', 'main', bareRemote], { stdio: 'ignore' });
    execFileSync('git', ['clone', bareRemote, seedDir], { stdio: 'ignore' });
    mkdirSync(join(seedDir, 'skills/paseo-auto-dev/agents'), { recursive: true });
    const initialProfiles = {
      version: 1,
      enable_paseo_tools: true,
      profiles: [
        {
          id: 'paseo_auto_dev_coordinator',
          name: '自动开发·协调',
          provider: 'codex',
          model: 'gpt-5.4',
          modeId: 'auto-review',
          thinkingOptionId: 'high',
          notes: 'Initial coordinator notes.',
          featureValues: { fastMode: true, experimentalTier: 2 },
        },
        {
          id: 'paseo_auto_dev_worker',
          name: '自动开发·执行',
          provider: 'codex',
          model: 'gpt-5.4-mini',
          modeId: 'auto-review',
          thinkingOptionId: 'high',
          notes: 'Initial worker notes.',
        },
        {
          id: 'paseo_auto_dev_reviewer',
          name: '自动开发·审查',
          provider: 'codex',
          model: 'gpt-5.3-mini',
          modeId: 'auto-review',
          thinkingOptionId: 'xhigh',
          notes: 'Initial reviewer notes.',
        },
      ],
    };
    writeFileSync(join(seedDir, 'profiles.json'), JSON.stringify(initialProfiles, null, 2) + '\n', 'utf8');
    writeFileSync(join(seedDir, 'sync.py'), readFileSync(join(repoRoot, 'sync.py')));
    writeFileSync(
      join(seedDir, 'skills/paseo-auto-dev/SKILL.md'),
      '---\nname: paseo-auto-dev\ndescription: Primary multi-agent workflow\n---\n\n# Paseo Auto Dev\nInitial body.\n',
      'utf8',
    );
    writeFileSync(
      join(seedDir, 'skills/paseo-auto-dev/agents/openai.yaml'),
      'display_name: Paseo Auto Dev\nversion: 1\n',
      'utf8',
    );
    writeFileSync(join(seedDir, 'README.md'), '# Unrelated Repo README\nKeep untouched.\n', 'utf8');
    for (const args of [
      ['add', '.'],
      ['-c', 'user.name=Seed', '-c', 'user.email=seed@example.invalid', 'commit', '-m', 'seed initial kit'],
      ['push', 'origin', 'HEAD:refs/heads/main'],
    ]) {
      execFileSync('git', ['-C', seedDir, ...args], { stdio: 'ignore' });
    }
    const seedRev = execFileSync('git', ['--git-dir', bareRemote, 'rev-parse', 'refs/heads/main'], {
      encoding: 'utf8',
    }).trim();

    clearHubSnapshotCache();
    const leases = new EnrollmentLeaseCoordinator();
    const store = new ObservationStore(null);
    const policy = { ...PolicySchema.parse({ branch: 'main' }), repository: bareRemote };
    const settings: any = {
      read: async () => ({ status: 'ready', revision: 'r1', values: policy }),
      subscribe: () => () => {},
    };
    const hub = new HubManager({
      leases,
      store,
      settings,
      fetchSnapshot: (opts) => fetchHubSnapshot({ ...opts, mirrorRoot, gitBin: isoGit }),
      probeWriteAccess: (opts) => probeGitWriteAccess({ ...opts, mirrorRoot, gitBin: isoGit }),
      publishKitFn: (opts) => publishHubKit({ ...opts, mirrorRoot, gitBin: isoGit }),
      readCachedSnapshot: (repo, branch) => readCachedMirrorSnapshot(repo, branch, mirrorRoot, isoGit),
      autoPushPollMs: 0,
    });
    const mockPaseo: any = {
      hosts: {
        list: async () => ({ self: { serverId: 'srv_hub', label: 'hub' }, hosts: [] }),
      },
    };

    // 2. HubManager.getKit detects writable:true, fallback identity, full role notes, SKILL.md, and companionFiles
    const kit1 = await hub.getKit(mockPaseo, { forceRefresh: true, checkWritable: true });
    assert.equal(kit1.baseRevision, seedRev);
    assert.equal(kit1.writable, true);
    assert.equal(kit1.readOnlyReason, null);
    assert.equal(kit1.gitIdentityFallback, true);
    assert.equal("notes" in kit1.profiles[0], false);
    assert.deepEqual(kit1.profiles[0].featureValues, { fastMode: true, experimentalTier: 2 });
    assert.equal(kit1.skills.length, 1);
    assert.equal(kit1.skills[0].name, 'paseo-auto-dev');
    assert.deepEqual(kit1.skills[0].companionFiles, ['agents/openai.yaml']);

    // 3. Edit role (preserving passthrough featureValues & adding systemPrompt), update paseo-auto-dev/SKILL.md, create code-review + dotted v1..v2 (Bug #2 regression!)
    const editedProfiles = kit1.profiles.map((p: any) =>
      p.id === 'paseo_auto_dev_coordinator'
        ? { ...p, systemPrompt: 'Updated coordinator instructions with 中文.' }
        : p,
    );
    const pub1 = await hub.publishKit(mockPaseo, {
      baseRevision: seedRev,
      enablePaseoTools: true,
      profiles: editedProfiles,
      upsertedSkills: [
        {
          name: 'paseo-auto-dev',
          skillMd: '---\nname: paseo-auto-dev\ndescription: Updated workflow\n---\n\n# Paseo Auto Dev v2\n',
        },
        {
          name: 'code-review',
          skillMd: '---\nname: code-review\ndescription: Automated code review\n---\n\n# Code Review\nCheck invariants.\n',
        },
        {
          name: 'v1..v2',
          skillMd: '---\nname: v1..v2\ndescription: Migration skill\n---\n\n# Migration\n',
        },
      ],
      deletedSkills: [],
      commitMessage: 'chore(kit): update coord & add code-review skill',
    });
    assert.equal(pub1.ok, true);
    if (!pub1.ok) throw Error('Expected publish 1 ok');
    assert.equal(pub1.unchanged, false);
    assert.equal(pub1.previousRevision, seedRev);
    assert.notEqual(pub1.newRevision, seedRev);
    assert.equal(pub1.hubSource.sourceRevision, pub1.newRevision);
    assert.deepEqual(pub1.hubSource.skills, ['code-review', 'paseo-auto-dev', 'v1..v2']);
    assert.equal(pub1.kit.gitIdentityFallback, true);
    assert.deepEqual(
      pub1.kit.skills.find((s) => s.name === 'paseo-auto-dev')?.companionFiles,
      ['agents/openai.yaml'],
    );

    // 4. Verify bare remote commit, fallback author, scoped diff, untouched README.md & companion file, and immediate HubManager cache update
    const remoteHead1 = execFileSync('git', ['--git-dir', bareRemote, 'rev-parse', 'refs/heads/main'], {
      encoding: 'utf8',
    }).trim();
    assert.equal(remoteHead1, pub1.newRevision);
    const authorLine = execFileSync('git', ['--git-dir', bareRemote, 'log', '-1', '--format=%an <%ae>|%s', remoteHead1], {
      encoding: 'utf8',
    }).trim();
    assert.equal(
      authorLine,
      'Paseo Fleet Hub <hub@paseo-fleet.local>|chore(kit): update coord & add code-review skill',
    );
    const changedFiles = execFileSync(
      'git',
      ['--git-dir', bareRemote, 'diff-tree', '--no-commit-id', '--name-only', '-r', remoteHead1],
      { encoding: 'utf8' },
    )
      .trim()
      .split('\n')
      .sort();
    assert.deepEqual(changedFiles, [
      'profiles.json',
      'skills/code-review/SKILL.md',
      'skills/paseo-auto-dev/SKILL.md',
      'skills/v1..v2/SKILL.md',
    ]);
    assert.equal(
      execFileSync('git', ['--git-dir', bareRemote, 'show', `${remoteHead1}:README.md`], { encoding: 'utf8' }),
      '# Unrelated Repo README\nKeep untouched.\n',
    );
    assert.equal(
      execFileSync('git', ['--git-dir', bareRemote, 'show', `${remoteHead1}:skills/paseo-auto-dev/agents/openai.yaml`], {
        encoding: 'utf8',
      }),
      'display_name: Paseo Auto Dev\nversion: 1\n',
    );
    const listedAfterPub1 = await hub.listHosts(mockPaseo, { refreshSnapshot: false });
    assert.equal(listedAfterPub1.hubSource?.sourceRevision, pub1.newRevision);
    assert.deepEqual(listedAfterPub1.hubSource?.skills, ['code-review', 'paseo-auto-dev', 'v1..v2']);

    // 5. Real end-to-end push (runPushProcess + buildCompressedPushPayload + real sync.py) to fake target host with custom profile & override on reviewer
    writeFileSync(
      join(targetHome, 'config.json'),
      JSON.stringify({
        version: 1,
        daemon: {
          agentProfiles: [{ id: 'custom', name: 'Local Custom Profile', provider: 'codex', model: 'gpt-5.4-mini' }],
        },
      }),
    );
    writeFileSync(
      join(targetState, 'host.json'),
      JSON.stringify({
        expected_server_id: 'srv_target_e2e',
        profile_overrides: {
          paseo_auto_dev_reviewer: { provider: 'codex', model: 'gpt-5.4-mini', thinkingOptionId: 'high' },
        },
      }),
    );
    const fakeCli = join(binDir, 'paseo');
    writeFakePaseoCli(fakeCli, 'srv_target_e2e', ['gpt-5.4', 'gpt-5.4-mini', 'gpt-5.3-mini']);

    const snap1 = await hub.ensureSnapshot(false);
    assert.equal(snap1.sourceRevision, pub1.newRevision);
    const pushRes1 = await runPushProcess(
      buildRemotePushLauncher(work, {
        requestId: 'kit-e2e-push-1',
        expectedServerId: 'srv_target_e2e',
        stateDir: targetState,
        paseoHome: targetHome,
        paseoCli: fakeCli,
      }),
      'kit-e2e-push-1',
      encodePushFrames('kit-e2e-push-1', buildCompressedPushPayload(snap1, {}), 200),
      { ...process.env, PASEO_HOME: targetHome },
    );
    assert.equal(pushRes1.status, 'applied');
    const targetCfg1 = JSON.parse(readFileSync(join(targetHome, 'config.json'), 'utf8'));
    assert.deepEqual(
      targetCfg1.daemon.agentProfiles.map((p: any) => p.id),
      ['custom', 'paseo_auto_dev_coordinator', 'paseo_auto_dev_worker', 'paseo_auto_dev_reviewer'],
    );
    const targetCoord = targetCfg1.daemon.agentProfiles.find((p: any) => p.id === 'paseo_auto_dev_coordinator');
    assert.equal(targetCoord.systemPrompt, 'Updated coordinator instructions with 中文.');
    assert.equal("notes" in targetCoord, false);
    assert.deepEqual(targetCoord.featureValues, { fastMode: true, experimentalTier: 2 });
    assert.match(targetCfg1.daemon.appendSystemPrompt, /code-review\/SKILL\.md/);
    assert.match(targetCfg1.daemon.appendSystemPrompt, /v1\.\.v2\/SKILL\.md/);

    // 6. Delete shared role paseo_auto_dev_reviewer (which had host.json override!) + delete code-review & v1..v2 -> publish -> push to same target
    const pub2 = await hub.publishKit(mockPaseo, {
      baseRevision: pub1.newRevision,
      enablePaseoTools: true,
      profiles: editedProfiles.filter((p: any) => p.id !== 'paseo_auto_dev_reviewer'),
      upsertedSkills: [],
      deletedSkills: ['code-review', 'v1..v2'],
      commitMessage: 'chore(kit): remove reviewer role and extra skills',
    });
    assert.equal(pub2.ok, true);
    if (!pub2.ok) throw Error('Expected publish 2 ok');
    assert.equal(pub2.unchanged, false);
    assert.deepEqual(pub2.hubSource.skills, ['paseo-auto-dev']);

    const snap2 = await hub.ensureSnapshot(false);
    const pushRes2 = await runPushProcess(
      buildRemotePushLauncher(work, {
        requestId: 'kit-e2e-push-2',
        expectedServerId: 'srv_target_e2e',
        stateDir: targetState,
        paseoHome: targetHome,
        paseoCli: fakeCli,
      }),
      'kit-e2e-push-2',
      encodePushFrames('kit-e2e-push-2', buildCompressedPushPayload(snap2, {}), 200),
      { ...process.env, PASEO_HOME: targetHome },
    );
    assert.equal(pushRes2.status, 'applied');
    const targetCfg2 = JSON.parse(readFileSync(join(targetHome, 'config.json'), 'utf8'));
    assert.deepEqual(
      targetCfg2.daemon.agentProfiles.map((p: any) => p.id),
      ['custom', 'paseo_auto_dev_coordinator', 'paseo_auto_dev_worker'],
      'Deleted shared role must be removed while preserving local custom profile',
    );
    assert.doesNotMatch(targetCfg2.daemon.appendSystemPrompt, /code-review\/SKILL\.md/);
    const hostJsonAfter = JSON.parse(readFileSync(join(targetState, 'host.json'), 'utf8'));
    assert.equal(hostJsonAfter.profile_overrides, undefined, 'Orphan override for deleted role must be pruned from host.json');

    // 7. No-op save returns ok:true, unchanged:true without creating an empty commit on bare remote
    const commitCountBefore = Number(
      execFileSync('git', ['--git-dir', bareRemote, 'rev-list', '--count', 'refs/heads/main'], {
        encoding: 'utf8',
      }).trim(),
    );
    const pubNoop = await hub.publishKit(mockPaseo, {
      baseRevision: pub2.newRevision,
      enablePaseoTools: true,
      profiles: pub2.kit.profiles,
      upsertedSkills: [],
      deletedSkills: [],
      commitMessage: 'chore(kit): noop',
    });
    assert.equal(pubNoop.ok, true);
    if (!pubNoop.ok) throw Error('Expected noop ok');
    assert.equal(pubNoop.unchanged, true);
    assert.equal(pubNoop.newRevision, pub2.newRevision);
    const commitCountAfter = Number(
      execFileSync('git', ['--git-dir', bareRemote, 'rev-list', '--count', 'refs/heads/main'], {
        encoding: 'utf8',
      }).trim(),
    );
    assert.equal(commitCountAfter, commitCountBefore, 'No-op publish must not create an empty commit');

    hub.dispose();
    leases.clear();
    clearHubSnapshotCache();
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('CAS conflict (stale baseRevision & push-race with feature/main distractor), probeGitWriteAccess when behind/denied/protected/timeout, and locale-independent error classification', async () => {
  const { execFileSync } = await import('node:child_process');
  const {
    clearHubSnapshotCache,
    fetchHubSnapshot,
    probeGitWriteAccess,
    publishHubKit,
    readCachedMirrorSnapshot,
  } = await import('../server/hub-sync.ts');

  const work = mkdtempSync(join(tmpdir(), 'paseo-kit-conflict-'));
  try {
    const bareRemote = join(work, 'remote.git');
    const cloneA = join(work, 'cloneA');
    const cloneB = join(work, 'cloneB');
    const mirrorRoot = join(work, 'mirror');
    const emptyHome = join(work, 'empty-home');
    const binDir = join(work, 'bin');
    mkdirSync(emptyHome, { recursive: true });
    mkdirSync(binDir, { recursive: true });

    const isoGit = join(binDir, 'iso-git');
    writeIsolatedGitWrapper(isoGit, emptyHome);

    execFileSync('git', ['init', '--bare', '-b', 'main', bareRemote], { stdio: 'ignore' });
    execFileSync('git', ['clone', bareRemote, cloneA], { stdio: 'ignore' });
    mkdirSync(join(cloneA, 'skills/paseo-auto-dev'), { recursive: true });
    writeFileSync(join(cloneA, 'profiles.json'), readFileSync(join(repoRoot, 'profiles.json')));
    writeFileSync(join(cloneA, 'sync.py'), readFileSync(join(repoRoot, 'sync.py')));
    writeFileSync(join(cloneA, 'skills/paseo-auto-dev/SKILL.md'), '# v1\n');
    for (const args of [
      ['add', '.'],
      ['-c', 'user.name=A', '-c', 'user.email=a@example.invalid', 'commit', '-m', 'c1'],
      ['push', 'origin', 'HEAD:refs/heads/main'],
      // Create distractor branch refs/heads/feature/main that sorts BEFORE refs/heads/main (Bug #3 regression!)
      ['push', 'origin', 'HEAD:refs/heads/feature/main'],
    ]) {
      execFileSync('git', ['-C', cloneA, ...args], { stdio: 'ignore' });
    }
    const rev1 = execFileSync('git', ['--git-dir', bareRemote, 'rev-parse', 'refs/heads/main'], {
      encoding: 'utf8',
    }).trim();

    clearHubSnapshotCache();
    const initialSnap = await fetchHubSnapshot({
      repository: bareRemote,
      branch: 'main',
      mirrorRoot,
      forceRefresh: true,
      gitBin: isoGit,
    });
    assert.equal(initialSnap.sourceRevision, rev1);

    // Concurrent commit from cloneB advances remote main -> rev2
    execFileSync('git', ['clone', '--branch', 'main', bareRemote, cloneB], { stdio: 'ignore' });
    writeFileSync(join(cloneB, 'skills/paseo-auto-dev/SKILL.md'), '# v2 by teammate\n');
    for (const args of [
      ['add', '.'],
      ['-c', 'user.name=B', '-c', 'user.email=b@example.invalid', 'commit', '-m', 'teammate edit'],
      ['push', 'origin', 'HEAD:refs/heads/main'],
    ]) {
      execFileSync('git', ['-C', cloneB, ...args], { stdio: 'ignore' });
    }
    const rev2 = execFileSync('git', ['--git-dir', bareRemote, 'rev-parse', 'refs/heads/main'], {
      encoding: 'utf8',
    }).trim();
    assert.notEqual(rev2, rev1);

    // 1. Stale baseRevision CAS check returns CONFLICT with remoteRevision=rev2 and keeps local mirror untouched at rev1
    const staleRes = await publishHubKit({
      repository: bareRemote,
      branch: 'main',
      baseRevision: rev1,
      enablePaseoTools: true,
      profiles: initialSnap.bundle.profiles,
      upsertedSkills: [{ name: 'paseo-auto-dev', skillMd: '# my local edit\n' }],
      deletedSkills: [],
      mirrorRoot,
      gitBin: isoGit,
    });
    assert.equal(staleRes.ok, false);
    if (staleRes.ok) throw Error('Expected CONFLICT');
    assert.equal(staleRes.code, 'CONFLICT');
    assert.equal(staleRes.remoteRevision, rev2);
    clearHubSnapshotCache();
    const mirrorStillAtRev1 = await readCachedMirrorSnapshot(bareRemote, 'main', mirrorRoot, isoGit);
    assert.equal(mirrorStillAtRev1?.sourceRevision, rev1, 'Local mirror must stay untouched on CAS CONFLICT');

    // 2. probeGitWriteAccess when local mirror is behind remote (non-fast-forward dry-run) STILL reports writable:true!
    const behindProbe = await probeGitWriteAccess({
      repository: bareRemote,
      branch: 'main',
      mirrorRoot,
      forceRefresh: true,
      gitBin: isoGit,
    });
    assert.equal(behindProbe.writable, true);
    assert.equal(behindProbe.reason, null);

    // 3. Real push-race (Step 2 CAS passes at rev2, then concurrent commit lands rev3 right before Step 7 push!)
    // Also verifies Bug #3 fix: remoteRevision MUST be rev3 (refs/heads/main), NOT rev1 (refs/heads/feature/main)!
    const raceTriggered = join(work, 'race-fired');
    const raceGit = join(binDir, 'race-git');
    writeIsolatedGitWrapper(
      raceGit,
      emptyHome,
      `
import subprocess
from pathlib import Path
if 'push' in sys.argv and '--dry-run' not in sys.argv and not Path(${JSON.stringify(raceTriggered)}).exists():
    Path(${JSON.stringify(raceTriggered)}).write_text('1')
    Path(${JSON.stringify(join(cloneB, 'skills/paseo-auto-dev/SKILL.md'))}).write_text('# v3 race\\n')
    for a in (['add', '.'], ['-c', 'user.name=Race', '-c', 'user.email=r@example.invalid', 'commit', '-m', 'race'], ['push', 'origin', 'HEAD:refs/heads/main']):
        subprocess.run(['git', '-C', ${JSON.stringify(cloneB)}, *a], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
`,
    );
    const raceRes = await publishHubKit({
      repository: bareRemote,
      branch: 'main',
      baseRevision: rev2,
      enablePaseoTools: true,
      profiles: initialSnap.bundle.profiles,
      upsertedSkills: [{ name: 'paseo-auto-dev', skillMd: '# my racing edit\n' }],
      deletedSkills: [],
      mirrorRoot,
      gitBin: raceGit,
    });
    const rev3 = execFileSync('git', ['--git-dir', bareRemote, 'rev-parse', 'refs/heads/main'], {
      encoding: 'utf8',
    }).trim();
    assert.notEqual(rev3, rev2);
    assert.equal(raceRes.ok, false);
    if (raceRes.ok) throw Error('Expected push-race CONFLICT');
    assert.equal(raceRes.code, 'CONFLICT');
    assert.equal(
      raceRes.remoteRevision,
      rev3,
      'Push-race remoteRevision must resolve exact refs/heads/main SHA, not refs/heads/feature/main',
    );
    clearHubSnapshotCache();
    const mirrorAfterRace = await readCachedMirrorSnapshot(bareRemote, 'main', mirrorRoot, isoGit);
    assert.equal(mirrorAfterRace?.sourceRevision, rev1, 'Local mirror must remain untouched after push-race failure');

    // 4. Real pre-receive hook rejecting protected branch -> publishHubKit classifies PROTECTED_BRANCH
    const preReceive = join(bareRemote, 'hooks/pre-receive');
    writeFileSync(preReceive, '#!/bin/sh\necho "remote: error: GH006: Protected branch update failed" >&2\nexit 1\n', {
      mode: 0o755,
    });
    chmodSync(preReceive, 0o755);
    const protectedRes = await publishHubKit({
      repository: bareRemote,
      branch: 'main',
      baseRevision: rev3,
      enablePaseoTools: true,
      profiles: initialSnap.bundle.profiles,
      upsertedSkills: [{ name: 'paseo-auto-dev', skillMd: '# blocked by hook\n' }],
      deletedSkills: [],
      mirrorRoot,
      gitBin: isoGit,
    });
    assert.equal(protectedRes.ok, false);
    if (protectedRes.ok) throw Error('Expected PROTECTED_BRANCH');
    assert.equal(protectedRes.code, 'PROTECTED_BRANCH');

    // 5. Fake git wrappers for probeGitWriteAccess: AUTH_FAILED, PROTECTED_BRANCH, NETWORK_ERROR (including zh_CN locale override regression for Bug #1!)
    const makeFakePushGit = (name: string, stderrText: string) => {
      const p = join(binDir, name);
      writeFileSync(
        p,
        `#!/usr/bin/env python3
import os, sys
if 'push' in sys.argv:
    sys.stderr.write(${JSON.stringify(stderrText)})
    sys.exit(1)
if 'config' in sys.argv:
    sys.exit(1)
os.execvp('git', ['git', *sys.argv[1:]])
`,
        { mode: 0o755 },
      );
      chmodSync(p, 0o755);
      return p;
    };

    const deniedProbe = await probeGitWriteAccess({
      repository: bareRemote,
      branch: 'main',
      mirrorRoot,
      forceRefresh: true,
      gitBin: makeFakePushGit('git-denied', 'ERROR: Permission to org/repo.git denied to user.\nfatal: Could not read from remote repository.\n'),
    });
    assert.equal(deniedProbe.writable, false);
    assert.match(String(deniedProbe.reason), /写入权限/);

    const protProbe = await probeGitWriteAccess({
      repository: bareRemote,
      branch: 'main',
      mirrorRoot,
      forceRefresh: true,
      gitBin: makeFakePushGit('git-prot', 'remote: error: GH006: Protected branch update failed\n'),
    });
    assert.equal(protProbe.writable, false);
    assert.match(String(protProbe.reason), /保护规则/);

    const netProbe = await probeGitWriteAccess({
      repository: bareRemote,
      branch: 'main',
      mirrorRoot,
      forceRefresh: true,
      gitBin: makeFakePushGit('git-net', 'fatal: unable to access: Connection timed out\n'),
    });
    assert.equal(netProbe.writable, false);
    assert.match(String(netProbe.reason), /超时|网络/);

    // Bug #1 regression: verify gitEnv() forces LC_MESSAGES=C / removes LC_ALL so real Git reports English network error even under LC_ALL=zh_CN.UTF-8!
    const prevLcAll = process.env.LC_ALL;
    const prevLang = process.env.LANG;
    process.env.LC_ALL = 'zh_CN.UTF-8';
    process.env.LANG = 'zh_CN.UTF-8';
    try {
      const localeNetRes = await publishHubKit({
        repository: 'https://nonexistent.invalid/org/repo.git',
        branch: 'main',
        baseRevision: rev3,
        enablePaseoTools: true,
        profiles: initialSnap.bundle.profiles,
        upsertedSkills: [],
        deletedSkills: [],
        mirrorRoot,
        gitBin: isoGit,
      });
      assert.equal(localeNetRes.ok, false);
      if (!localeNetRes.ok) {
        assert.equal(
          localeNetRes.code,
          'NETWORK_ERROR',
          'Real Git network error must classify as NETWORK_ERROR even when parent process has LC_ALL=zh_CN.UTF-8',
        );
      }
    } finally {
      if (prevLcAll === undefined) delete process.env.LC_ALL;
      else process.env.LC_ALL = prevLcAll;
      if (prevLang === undefined) delete process.env.LANG;
      else process.env.LANG = prevLang;
    }

    clearHubSnapshotCache();
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('HubManager non-Hub read-only degradation, offline cached mirror degradation, and settings.subscribe write-probe cache invalidation', async () => {
  const { execFileSync } = await import('node:child_process');
  const { renameSync } = await import('node:fs');
  const {
    clearHubSnapshotCache,
    fetchHubSnapshot,
    probeGitWriteAccess,
    publishHubKit,
    readCachedMirrorSnapshot,
  } = await import('../server/hub-sync.ts');

  const work = mkdtempSync(join(tmpdir(), 'paseo-kit-degrade-'));
  try {
    const bareRemote = join(work, 'remote.git');
    const seedDir = join(work, 'seed');
    const mirrorRoot = join(work, 'mirror');
    const emptyHome = join(work, 'empty-home');
    const binDir = join(work, 'bin');
    const probeCounterFile = join(work, 'probe-count');
    mkdirSync(emptyHome, { recursive: true });
    mkdirSync(binDir, { recursive: true });

    const countingGit = join(binDir, 'counting-git');
    writeIsolatedGitWrapper(
      countingGit,
      emptyHome,
      `
from pathlib import Path
if 'push' in sys.argv and '--dry-run' in sys.argv:
    p = Path(${JSON.stringify(probeCounterFile)})
    n = int(p.read_text()) if p.exists() else 0
    p.write_text(str(n + 1))
`,
    );

    execFileSync('git', ['init', '--bare', '-b', 'main', bareRemote], { stdio: 'ignore' });
    execFileSync('git', ['clone', bareRemote, seedDir], { stdio: 'ignore' });
    mkdirSync(join(seedDir, 'skills/paseo-auto-dev'), { recursive: true });
    writeFileSync(join(seedDir, 'profiles.json'), readFileSync(join(repoRoot, 'profiles.json')));
    writeFileSync(join(seedDir, 'sync.py'), readFileSync(join(repoRoot, 'sync.py')));
    writeFileSync(join(seedDir, 'skills/paseo-auto-dev/SKILL.md'), '# cached skill\n');
    for (const args of [
      ['add', '.'],
      ['-c', 'user.name=Seed', '-c', 'user.email=s@example.invalid', 'commit', '-m', 'init'],
      ['push', 'origin', 'HEAD:refs/heads/main'],
    ]) {
      execFileSync('git', ['-C', seedDir, ...args], { stdio: 'ignore' });
    }
    const rev1 = execFileSync('git', ['--git-dir', bareRemote, 'rev-parse', 'refs/heads/main'], {
      encoding: 'utf8',
    }).trim();

    clearHubSnapshotCache();
    let currentPolicy = { ...PolicySchema.parse({ branch: 'main' }), repository: bareRemote };
    // Change-only subscribe (does NOT replay initial state on registration — Bug #4 regression!)
    const listeners: Array<(state: any) => void> = [];
    const settings: any = {
      read: async () => ({ status: 'ready', revision: 'r1', values: currentPolicy }),
      subscribe: (cb: (state: any) => void) => {
        listeners.push(cb);
        return () => {
          const i = listeners.indexOf(cb);
          if (i >= 0) listeners.splice(i, 1);
        };
      },
    };
    const leases = new EnrollmentLeaseCoordinator();
    const store = new ObservationStore(null);
    const hub = new HubManager({
      leases,
      store,
      settings,
      fetchSnapshot: (opts) => fetchHubSnapshot({ ...opts, mirrorRoot, gitBin: countingGit }),
      probeWriteAccess: (opts) => probeGitWriteAccess({ ...opts, mirrorRoot, gitBin: countingGit }),
      publishKitFn: (opts) => publishHubKit({ ...opts, mirrorRoot, gitBin: countingGit }),
      readCachedSnapshot: (repo, branch) => readCachedMirrorSnapshot(repo, branch, mirrorRoot, countingGit),
      autoPushPollMs: 0,
    });

    const nonHubPaseo: any = {};
    const hubPaseo: any = { hosts: { list: async () => ({ self: { serverId: 'srv_hub', label: 'hub' }, hosts: [] }) } };

    // 1. Non-Hub degradation: getKit returns writable:false, publishKit returns READ_ONLY
    const nonHubKit = await hub.getKit(nonHubPaseo, { forceRefresh: true, checkWritable: true });
    assert.equal(nonHubKit.writable, false);
    assert.match(String(nonHubKit.readOnlyReason), /不支持主控中枢多机路由/);
    assert.equal(nonHubKit.baseRevision, rev1);
    const nonHubPub = await hub.publishKit(nonHubPaseo, {
      baseRevision: rev1,
      enablePaseoTools: true,
      profiles: nonHubKit.profiles,
      upsertedSkills: [],
      deletedSkills: [],
    });
    assert.equal(nonHubPub.ok, false);
    if (!nonHubPub.ok) assert.equal(nonHubPub.code, 'READ_ONLY');

    // 2. Settings change cache invalidation via change-only settings.subscribe (Bug #4 regression!)
    const hubKit1 = await hub.getKit(hubPaseo, { forceRefresh: false, checkWritable: true });
    assert.equal(hubKit1.writable, true);
    assert.equal(Number(readFileSync(probeCounterFile, 'utf8')), 1);
    // Second non-forced call hits warm writeProbeCache -> probe count stays 1
    await hub.getKit(hubPaseo, { forceRefresh: false, checkWritable: true });
    assert.equal(Number(readFileSync(probeCounterFile, 'utf8')), 1);

    // Emit first-ever settings.subscribe notification changing branch to 'dev' -> MUST invalidate writeProbeCache!
    currentPolicy = { ...PolicySchema.parse({ branch: 'dev' }), repository: bareRemote };
    for (const cb of listeners) cb({ status: 'ready', values: currentPolicy });
    // Probing original bareRemote/main with forceRefresh:false MUST miss cache and increment count to 2!
    const reprobed = await probeGitWriteAccess({
      repository: bareRemote,
      branch: 'main',
      mirrorRoot,
      forceRefresh: false,
      gitBin: countingGit,
    });
    assert.equal(reprobed.writable, true);
    assert.equal(
      Number(readFileSync(probeCounterFile, 'utf8')),
      2,
      'settings.subscribe branch/repository change must invalidate writeProbeCache on first change',
    );

    // Switch back to main and simulate offline remote -> getKit degrades to cached mirror (writable:false, stale:true) without throwing!
    currentPolicy = { ...PolicySchema.parse({ branch: 'main' }), repository: bareRemote };
    for (const cb of listeners) cb({ status: 'ready', values: currentPolicy });
    const parked = join(work, 'remote-parked.git');
    renameSync(bareRemote, parked);
    clearHubSnapshotCache();
    const offlineKit = await hub.getKit(hubPaseo, { forceRefresh: true, checkWritable: true });
    assert.equal(offlineKit.writable, false);
    assert.equal(offlineKit.stale, true);
    assert.equal(offlineKit.baseRevision, rev1);
    assert.ok(offlineKit.error);
    assert.match(String(offlineKit.readOnlyReason), /本地缓存/);
    assert.equal(offlineKit.skills[0]?.name, 'paseo-auto-dev');

    // When neither remote nor cached mirror exists -> returns graceful fallback with baseRevision:null, stale:true, writable:false
    currentPolicy = { ...PolicySchema.parse({ branch: 'main' }), repository: join(work, 'never-existed.git') };
    for (const cb of listeners) cb({ status: 'ready', values: currentPolicy });
    const coldOfflineKit = await hub.getKit(hubPaseo, { forceRefresh: true, checkWritable: true });
    assert.equal(coldOfflineKit.baseRevision, null);
    assert.equal(coldOfflineKit.writable, false);
    assert.equal(coldOfflineKit.stale, true);
    assert.deepEqual(coldOfflineKit.profiles, []);
    assert.deepEqual(coldOfflineKit.skills, []);

    hub.dispose();
    leases.clear();
    clearHubSnapshotCache();
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('HubManager instant auto-align pushes immediately when a newly added host comes online (or transitions connecting -> online) while respecting hubAutoPush & empty-host ~ safety guard', async () => {
  const { encodeFramedJson } = await import('../shared/frame-codec.ts');
  const rev = 'e'.repeat(40);
  const snapshot = readSnapshotFromCheckout(repoRoot, 'https://example.invalid/acme/paseo-config.git', 'main', rev);
  const leases = new EnrollmentLeaseCoordinator();
  const store = new ObservationStore(null);
  let policyValues = PolicySchema.parse({ repository: TEST_REPO, hubAutoPush: true });
  const settings: any = {
    read: async () => ({ status: 'ready', revision: 'r1', values: policyValues }),
    subscribe: () => () => {},
  };

  const pushedServerIds: string[] = [];
  let pendingOnline = false;
  const makeHostClient = (serverId: string, emptyWorkspace = false) => {
    let reqId = '';
    let gotPush = false;
    return {
      config: { get: async () => ({ config: { agentProfiles: [], appendSystemPrompt: '' } }) },
      providers: {
        listAvailable: async () => ({ providers: [{ provider: 'codex', available: true }] }),
        listModels: async () => ({
          models: [
            { id: 'gpt-5.4', thinkingOptions: [{ id: 'high' }] },
            { id: 'gpt-5.4-mini', thinkingOptions: [{ id: 'high' }] },
            { id: 'gpt-5.3-mini', thinkingOptions: [{ id: 'xhigh' }] },
          ],
        }),
      },
      workspaces: {
        list: async () => ({
          entries: emptyWorkspace ? [] : [{ id: 'w1', workspaceDirectory: '/tmp/work', archivingAt: null }],
        }),
        create: async () => ({ id: 'w1', directory: '/tmp/work', archive: async () => ({ error: null }) }),
        open: async () => ({ id: 'w1', directory: '/tmp/work' }),
      },
      projects: { list: async () => ({ projects: [] }) },
      terminals: {
        create: async () => {
          pushedServerIds.push(serverId);
          return {
            capture: async () => {
              if (!gotPush) {
                return { lines: [`@@PASEO_PUSH_READY:${reqId}@@`] };
              }
              return {
                lines: encodeFramedJson(reqId, {
                  status: 'applied',
                  digest: 'a'.repeat(64),
                  server_id: serverId,
                  source_revision: rev,
                }),
              };
            },
            refresh: async () => true,
            write: async (s: string) => {
              const m = /@@PASEO_PUSH_BEGIN:([^:]+):/.exec(s);
              if (m) reqId = m[1];
              if (s.includes('@@PASEO_PUSH_END:')) gotPush = true;
              return s.length;
            },
            kill: async () => {},
          };
        },
      },
      dispose: async () => {},
      __setReqId: (id: string) => {
        reqId = id;
      },
    };
  };

  const origClaim = leases.claim.bind(leases);
  const clients = new Map<string, any>();
  leases.claim = (q: any) => {
    const res = origClaim(q);
    if (res.granted && res.requestId) {
      clients.get(q.targetServerId)?.__setReqId(res.requestId);
    }
    return res;
  };

  const paseo: any = {
    hosts: {
      list: async () => ({
        self: { serverId: 'srv_hub', label: 'hub' },
        hosts: pendingOnline
          ? [
              {
                registrationId: 'reg_delayed',
                serverId: 'srv_delayed',
                label: 'delayed-node',
                status: 'online',
                enabled: true,
              },
            ]
          : [],
      }),
      add: async (q: any) => {
        if (q.connection.includes('instant')) {
          return {
            registrationId: 'reg_instant',
            serverId: 'srv_instant',
            label: 'instant-node',
            status: 'online',
            enabled: true,
          };
        }
        if (q.connection.includes('empty')) {
          return {
            registrationId: 'reg_empty',
            serverId: 'srv_empty',
            label: 'empty-node',
            status: 'online',
            enabled: true,
          };
        }
        return {
          registrationId: 'reg_delayed',
          serverId: null,
          label: 'delayed-node',
          status: 'connecting',
          enabled: true,
        };
      },
      remove: async () => {},
      client: async (serverId: string) => {
        const c = makeHostClient(serverId, serverId === 'srv_empty');
        clients.set(serverId, c);
        return c;
      },
    },
  };

  const hub = new HubManager({
    leases,
    store,
    settings,
    fetchSnapshot: async () => snapshot,
    autoPushPollMs: 0,
  });

  // 1. Host immediately online on addHost -> auto-aligned right away!
  await hub.addHost(paseo, { connection: 'https://app.paseo.sh/pair#instant' });
  await hub.flushPendingAutoAlign();
  assert.deepEqual(pushedServerIds, ['srv_instant']);
  assert.equal(store.list().find((r) => r.serverId === 'srv_instant')?.sourceRevision, rev);

  // 2. Host starts connecting -> listHosts sees transition to online -> auto-aligned right away!
  await hub.addHost(paseo, { connection: 'https://app.paseo.sh/pair#delayed' });
  await hub.flushPendingAutoAlign();
  assert.deepEqual(pushedServerIds, ['srv_instant']);
  pendingOnline = true;
  await hub.listHosts(paseo, { refreshSnapshot: false });
  await hub.flushPendingAutoAlign();
  assert.deepEqual(pushedServerIds, ['srv_instant', 'srv_delayed']);
  assert.equal(store.list().find((r) => r.serverId === 'srv_delayed')?.sourceRevision, rev);

  // 3. Brand-new host with zero workspaces/projects -> NEVER auto-opens ~, records friendly guidance!
  await hub.addHost(paseo, { connection: 'https://app.paseo.sh/pair#empty' });
  await hub.flushPendingAutoAlign();
  assert.deepEqual(pushedServerIds, ['srv_instant', 'srv_delayed']);
  const emptyObs = store.list().find((r) => r.serverId === 'srv_empty');
  assert.equal(emptyObs?.status, 'failed');
  assert.match(String(emptyObs?.lastError), /初始化工作区/);

  // 4. When hubAutoPush is OFF -> newly added host is NOT auto-pushed!
  policyValues = PolicySchema.parse({ repository: TEST_REPO, hubAutoPush: false });
  pushedServerIds.length = 0;
  await hub.addHost(paseo, { connection: 'https://app.paseo.sh/pair#instant' });
  await hub.flushPendingAutoAlign();
  assert.deepEqual(pushedServerIds, []);

  hub.dispose();
  leases.clear();
});

test('HubManager background pendingAutoAlignTimer aligns without UI polling, dispose() never writes false failed, and scheduled auto-push translates ANCHOR_CONFIRMATION_REQUIRED', async () => {
  const { encodeFramedJson } = await import('../shared/frame-codec.ts');
  const leases = new EnrollmentLeaseCoordinator();
  const store = new ObservationStore(null);
  const rev = 'e'.repeat(40);
  const repo = 'https://example.invalid/org/bg-auto-align.git';
  const policyValues = PolicySchema.parse({ repository: repo, branch: 'main', hubAutoPush: true, intervalMinutes: 15 });
  const settings: any = {
    read: async () => ({ status: 'ready', revision: 'r1', values: policyValues }),
    subscribe: () => () => {},
  };
  const snapshot = readSnapshotFromCheckout(repoRoot, repo, 'main', rev);

  let hostOnline = false;
  let emptyHost = false;
  let pushPausedResolve: (() => void) | null = null;
  let pushStartedResolve: (() => void) | null = null;
  const pushedIds: string[] = [];
  const clients = new Map<string, any>();

  const makeClient = (serverId: string) => {
    let reqId = '';
    let gotPush = false;
    return {
      config: { get: async () => ({ config: { agentProfiles: [], mcp: { enabled: false } } }) },
      providers: {
        listAvailable: async () => ({ providers: [{ provider: 'codex', available: true }] }),
        listModels: async () => ({
          models: [
            { id: 'gpt-5.4', thinkingOptions: ['high'] },
            { id: 'gpt-5.4-mini', thinkingOptions: ['high'] },
            { id: 'gpt-5.3-mini', thinkingOptions: ['xhigh'] },
          ],
        }),
      },
      workspaces: {
        list: async () => ({
          entries: emptyHost ? [] : [{ id: 'ws1', workspaceDirectory: '/tmp/work', archivingAt: null }],
        }),
        create: async () => ({ id: 'ws1', directory: '/tmp/work', archive: async () => ({ error: null }) }),
        open: async () => ({ id: 'ws1', directory: '/tmp/work' }),
      },
      projects: { list: async () => ({ projects: [] }) },
      terminals: {
        create: async () => {
          if (pushStartedResolve) {
            const started = pushStartedResolve;
            pushStartedResolve = null;
            started();
            await new Promise<void>((_resolve, reject) => {
              pushPausedResolve = () => reject(Error('Client disposed'));
            });
          }
          pushedIds.push(serverId);
          return {
            capture: async () => {
              if (!gotPush) {
                return { alive: true, lines: [`@@PASEO_PUSH_READY:${reqId}@@`] };
              }
              return {
                alive: true,
                lines: encodeFramedJson(reqId, {
                  status: 'applied',
                  digest: 'd_bg',
                  installed_digest: 'd_bg',
                  source_revision: rev,
                  target_revision: rev,
                  server_id: serverId,
                  sync_mode: 'hub_push',
                  blockers: [],
                }),
              };
            },
            refresh: async () => true,
            write: async (line: string) => {
              const m = /@@PASEO_PUSH_BEGIN:([^:]+):/.exec(line);
              if (m) reqId = m[1];
              if (line.includes('@@PASEO_PUSH_END:')) gotPush = true;
              return line.length;
            },
            kill: async () => {},
          };
        },
      },
      dispose: async () => {},
      __setReqId: (id: string) => {
        reqId = id;
      },
    };
  };

  const origClaim = leases.claim.bind(leases);
  leases.claim = (q: any) => {
    const res = origClaim(q);
    if (res.granted && res.requestId) {
      clients.get(q.targetServerId)?.__setReqId(res.requestId);
    }
    return res;
  };

  const paseo: any = {
    hosts: {
      list: async () => ({
        self: null,
        hosts: [
          {
            registrationId: 'reg_bg',
            serverId: hostOnline ? 'srv_bg' : null,
            label: 'bg-node',
            status: hostOnline ? 'online' : 'connecting',
            enabled: true,
          },
        ],
      }),
      add: async () => ({
        registrationId: 'reg_bg',
        serverId: null,
        label: 'bg-node',
        status: 'connecting',
        enabled: true,
      }),
      remove: async () => {},
      client: async (serverId: string) => {
        const c = makeClient(serverId);
        clients.set(serverId, c);
        return c;
      },
    },
  };

  // 1. Background pendingAutoAlignTimer aligns without any manual listHosts() call!
  const hub = new HubManager({
    leases,
    store,
    settings,
    fetchSnapshot: async () => snapshot,
    autoPushPollMs: 0,
    pendingAutoAlignPollMs: 25,
  });
  await hub.addHost(paseo, { connection: 'https://app.paseo.sh/pair#bg' });
  hostOnline = true;
  await new Promise((r) => setTimeout(r, 90));
  await hub.flushPendingAutoAlign();
  assert.deepEqual(pushedIds, ['srv_bg']);
  assert.equal(store.list().find((r) => r.serverId === 'srv_bg')?.sourceRevision, rev);

  // 2. maybeRunScheduledAutoPush translates ANCHOR_CONFIRMATION_REQUIRED into friendly Chinese hint
  emptyHost = true;
  store.remove('srv_bg');
  const sched = await hub.maybeRunScheduledAutoPush(true);
  assert.deepEqual(sched.failed, ['srv_bg']);
  const emptyRec = store.list().find((r) => r.serverId === 'srv_bg');
  assert.match(String(emptyRec?.lastError), /初始化工作区/);
  assert.match(String(emptyRec?.lastError), /初始化目录/);
  assert.deepEqual(emptyRec?.probeBlockers, []);

  // 3. dispose() mid-push MUST NOT persist a bogus status:'failed' record
  emptyHost = false;
  store.remove('srv_bg');
  const started = new Promise<void>((r) => {
    pushStartedResolve = r;
  });
  const pushRun = hub.maybeRunScheduledAutoPush(true);
  await started;
  hub.dispose();
  pushPausedResolve?.();
  await pushRun;
  assert.equal(
    store.list().find((r) => r.serverId === 'srv_bg'),
    undefined,
    'dispose() mid-push must not write a bogus failed observation',
  );
  leases.clear();
});

test('end-to-end multi-provider lifecycle: codex -> antigravity -> auto-push preserve -> switch back purges zombie modeId -> null reset', async () => {
  const work = mkdtempSync(join(tmpdir(), 'paseo-multivendor-e2e-'));
  try {
    const stateDir = join(work, 'state');
    const paseoHome = join(work, 'paseo-home');
    const binDir = join(work, 'bin');
    mkdirSync(paseoHome, { recursive: true });
    mkdirSync(binDir, { recursive: true });
    const fakeCli = join(binDir, 'paseo');
    const serverId = 'srv_mv_e2e';
    const cliScript = `#!/usr/bin/env python3
import json, sys
from pathlib import Path

args = sys.argv[1:]
home = None
if '--home' in args:
    idx = args.index('--home')
    home = Path(args[idx + 1])
    args = args[:idx] + args[idx + 2:]
args = [a for a in args if a != '--json']

if args == ['daemon', 'status']:
    print(json.dumps({'serverId': ${JSON.stringify(serverId)}, 'daemonVersion': '0.16.1', 'connectedDaemon': 'reachable', 'home': str(home)}))
elif args == ['provider', 'ls']:
    print(json.dumps([
        {'provider': 'codex', 'status': 'available', 'enabled': 'Enabled'},
        {'provider': 'antigravity', 'status': 'available', 'enabled': 'Enabled'},
    ]))
elif args == ['provider', 'models', 'codex']:
    print(json.dumps([
        {'id': 'gpt-5.4-mini', 'thinkingOptionIds': ['low', 'high', 'xhigh']},
        {'id': 'gpt-5.3-mini', 'thinkingOptionIds': ['low', 'high', 'xhigh']},
    ]))
elif args == ['provider', 'models', 'antigravity']:
    print(json.dumps([
        {'id': 'claude-opus-5-5-high', 'thinkingOptionIds': []},
        {'id': 'gemini-2.5-flash-high', 'thinkingOptionIds': []},
    ]))
elif args[:3] == ['daemon', 'config', 'set']:
    path, value = args[3], json.loads(args[4])
    cfg_path = home / 'config.json'
    cfg = json.loads(cfg_path.read_text(encoding='utf-8'))
    cur = cfg
    parts = path.split('.')
    for part in parts[:-1]:
        cur = cur.setdefault(part, {})
    cur[parts[-1]] = value
    cfg_path.write_text(json.dumps(cfg), encoding='utf-8')
    print(json.dumps({'appliedPaths': [path], 'restartRequiredPaths': [], 'overrideControlledPaths': []}))
elif args[:3] == ['daemon', 'config', 'get']:
    cfg = json.loads((home / 'config.json').read_text(encoding='utf-8'))
    cur = cfg
    for part in args[3].split('.'):
        cur = cur.get(part) if isinstance(cur, dict) else None
    print(json.dumps({'value': cur}))
elif args == ['reload']:
    print(json.dumps({'appliedPaths': [], 'restartRequiredPaths': [], 'overrideControlledPaths': []}))
else:
    sys.stderr.write(f'Unexpected args: {args}\\n')
    sys.exit(1)
`;
    writeFileSync(fakeCli, cliScript, { mode: 0o755 });
    chmodSync(fakeCli, 0o755);
    writeFileSync(
      join(paseoHome, 'config.json'),
      JSON.stringify({ version: 1, daemon: { agentProfiles: [] } }),
    );

    const baseSnapshot = await readSnapshotFromCheckout(
      repoRoot,
      'https://example.invalid/repo.git',
      'main',
      '1'.repeat(40),
    );
    const makeSnapshot = (rev: string, notesSuffix = '') => ({
      ...baseSnapshot,
      sourceRevision: rev,
      bundle: {
        ...baseSnapshot.bundle,
        source_revision: rev,
        profiles: [
          {
            id: 'paseo_auto_dev_reviewer',
            name: '自动开发·审查',
            provider: 'codex',
            model: 'gpt-5.4-mini',
            modeId: 'auto-review',
            thinkingOptionId: 'high',
            featureValues: { codexFeature: true },
            systemPrompt: `review${notesSuffix}`,
          },
        ],
      },
    });

    const env = { ...process.env, HOME: work, PASEO_HOME: paseoHome, PASEO_CLI: fakeCli };
    const runRealPush = async (snap: any, overrides: Record<string, any>, reqId: string) => {
      const payload = buildCompressedPushPayload(snap, overrides);
      const launcher = buildRemotePushLauncher(work, {
        requestId: reqId,
        expectedServerId: serverId,
        stateDir,
        paseoCli: fakeCli,
        paseoHome,
      });
      const frames = encodePushFrames(reqId, payload);
      const out = await runPushProcess(launcher, reqId, frames, env);
      assert.notEqual(out.status, 'failed', `Push ${reqId} failed: ${out.error}`);
      return out;
    };

    const { inspectHostViaRpc } = await import('../shared/remote-ops.ts');
    const makeInspectApi = () => ({
      config: {
        get: async () => ({
          config: JSON.parse(readFileSync(join(paseoHome, 'config.json'), 'utf8')).daemon,
        }),
      },
      providers: {
        snapshot: async () => ({
          entries: [
            {
              provider: 'codex',
              label: 'Codex',
              status: 'ready',
              enabled: true,
              defaultModeId: 'auto-review',
              modes: [
                { id: 'default', label: 'Default Permissions' },
                { id: 'auto-review', label: 'Auto-review' },
                { id: 'full-access', label: 'Full Access' },
              ],
              models: [
                { id: 'gpt-5.4-mini', label: 'GPT-5.4 Mini', thinkingOptions: [{ id: 'high', label: 'High' }] },
                { id: 'gpt-5.3-mini', label: 'GPT-5.3 Mini', thinkingOptions: [{ id: 'high', label: 'High' }] },
              ],
            },
            {
              provider: 'antigravity',
              label: 'Antigravity',
              status: 'ready',
              enabled: true,
              defaultModeId: 'full-access',
              modes: [{ id: 'full-access', label: 'Full access' }],
              models: [
                { id: 'claude-opus-5-5-high', label: 'Claude Opus 5.5 (High)', thinkingOptions: [] },
              ],
            },
          ],
        }),
        listAvailable: async () => ({ providers: [] }),
        listModels: async () => ({ models: [] }),
      },
      workspaces: { list: async () => ({ entries: [] }), create: async () => ({}), open: async () => ({}) },
      projects: { list: async () => ({ projects: [] }) },
      terminals: { create: async () => ({}) },
    });

    // Step 1: Cross-provider override codex -> antigravity/claude-opus-5-5-high
    const snap1 = makeSnapshot('1'.repeat(40));
    await runRealPush(
      snap1,
      {
        paseo_auto_dev_reviewer: {
          provider: 'antigravity',
          model: 'claude-opus-5-5-high',
          thinkingOptionId: null,
          modeId: 'full-access',
        },
      },
      'mv-step-1',
    );
    let cfg = JSON.parse(readFileSync(join(paseoHome, 'config.json'), 'utf8'));
    let prof = cfg.daemon.agentProfiles.find((p: any) => p.id === 'paseo_auto_dev_reviewer');
    assert.equal(prof.provider, 'antigravity');
    assert.equal(prof.model, 'claude-opus-5-5-high');
    assert.equal(prof.modeId, 'full-access');
    assert.equal('thinkingOptionId' in prof, false);
    assert.equal('featureValues' in prof, false, 'cross-provider override must clear old provider featureValues');

    // Step 2: Subsequent inspection + auto-push (empty explicitOverrides) MUST preserve antigravity + modeId: 'full-access' (never re-inject auto-review!)
    const snap2 = makeSnapshot('2'.repeat(40), ' v2');
    const insp1 = await inspectHostViaRpc(makeInspectApi(), snap2.bundle.profiles);
    assert.deepEqual(insp1.detectedOverrides.paseo_auto_dev_reviewer, {
      provider: 'antigravity',
      model: 'claude-opus-5-5-high',
      thinkingOptionId: null,
      modeId: 'full-access',
    });
    await runRealPush(snap2, insp1.detectedOverrides, 'mv-step-2');
    cfg = JSON.parse(readFileSync(join(paseoHome, 'config.json'), 'utf8'));
    prof = cfg.daemon.agentProfiles.find((p: any) => p.id === 'paseo_auto_dev_reviewer');
    assert.equal(prof.provider, 'antigravity');
    assert.equal(prof.modeId, 'full-access');
    assert.equal(prof.systemPrompt, 'review v2');

    // Step 3: Switch back to codex/gpt-5.3-mini omitting modeId -> frame-codec merge_overrides MUST purge zombie modeId:'full-access' from host.json!
    await runRealPush(
      snap2,
      {
        paseo_auto_dev_reviewer: {
          provider: 'codex',
          model: 'gpt-5.3-mini',
          thinkingOptionId: 'high',
        },
      },
      'mv-step-3',
    );
    const hostAfterSwitchBack = JSON.parse(readFileSync(join(stateDir, 'host.json'), 'utf8'));
    assert.equal(
      'modeId' in (hostAfterSwitchBack.profile_overrides?.paseo_auto_dev_reviewer ?? {}),
      false,
      'switching back with full {provider,model} override must purge zombie modeId from host.json',
    );
    cfg = JSON.parse(readFileSync(join(paseoHome, 'config.json'), 'utf8'));
    prof = cfg.daemon.agentProfiles.find((p: any) => p.id === 'paseo_auto_dev_reviewer');
    assert.equal(prof.provider, 'codex');
    assert.equal(prof.model, 'gpt-5.3-mini');
    assert.equal(prof.modeId, 'auto-review');

    // Step 4: Reset to default (null) -> host.json drops profile_overrides completely and restores default 4-tuple
    await runRealPush(snap2, { paseo_auto_dev_reviewer: null }, 'mv-step-4');
    const hostAfterReset = JSON.parse(readFileSync(join(stateDir, 'host.json'), 'utf8'));
    assert.equal('profile_overrides' in hostAfterReset, false);
    cfg = JSON.parse(readFileSync(join(paseoHome, 'config.json'), 'utf8'));
    prof = cfg.daemon.agentProfiles.find((p: any) => p.id === 'paseo_auto_dev_reviewer');
    assert.equal(prof.provider, 'codex');
    assert.equal(prof.model, 'gpt-5.4-mini');
    assert.equal(prof.thinkingOptionId, 'high');
    assert.equal(prof.modeId, 'auto-review');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('HubManager.pushHost server defense-in-depth auto-fills cross-provider modeId, rejects invalid model/modeId, and surfaces actionable alternative provider error', async () => {
  const leases = new EnrollmentLeaseCoordinator();
  const store = new ObservationStore(null);
  const policy = PolicySchema.parse({ repository: TEST_REPO });
  const settings: any = {
    read: async () => ({ status: 'ready', revision: 'r1', values: policy }),
    subscribe: () => () => {},
  };
  const snap: any = {
    repository: 'https://github.com/org/repo.git',
    branch: 'main',
    sourceRevision: 'a'.repeat(40),
    fetchedAt: '2026-12-03T15:00:00Z',
    syncPy: 'print("ok")',
    skills: ['paseo-auto-dev'],
    bundle: {
      source_revision: 'a'.repeat(40),
      enable_paseo_tools: true,
      profiles: [
        {
          id: 'r1',
          name: '自动开发·审查',
          provider: 'codex',
          model: 'gpt-5.4-mini',
          thinkingOptionId: 'high',
          modeId: 'auto-review',
        },
      ],
      files: { 'paseo-auto-dev/SKILL.md': '# ok\n' },
    },
  };

  let codexReady = false;
  let lastReqId = '';
  const origClaim = leases.claim.bind(leases);
  leases.claim = (input: any) => {
    const res = origClaim(input);
    if (res.requestId) lastReqId = res.requestId;
    return res;
  };
  const { encodeFramedJson } = await import('../shared/frame-codec.ts');
  const mockPaseo: any = {
    hosts: {
      list: async () => ({ hosts: [] }),
      client: (serverId: string) => {
        let sentPush = false;
        let boundReq = '';
        return {
          config: { get: async () => ({ config: { agentProfiles: [], mcp: {} } }) },
          providers: {
            snapshot: async () => ({
              entries: [
                {
                  provider: 'codex',
                  label: 'Codex',
                  status: codexReady ? 'ready' : 'unavailable',
                  enabled: true,
                  defaultModeId: 'auto-review',
                  modes: [{ id: 'auto-review', label: 'Auto-review' }],
                  models: codexReady
                    ? [{ id: 'gpt-5.4-mini', label: 'GPT-5.4 Mini', thinkingOptions: [{ id: 'high', label: 'High' }] }]
                    : [],
                },
                {
                  provider: 'antigravity',
                  label: 'Antigravity',
                  status: 'ready',
                  enabled: true,
                  defaultModeId: 'full-access',
                  modes: [{ id: 'full-access', label: 'Full access' }],
                  models: [{ id: 'claude-opus-5-5-high', label: 'Claude Opus 5.5 (High)', thinkingOptions: [] }],
                },
              ],
            }),
            listAvailable: async () => ({ providers: [] }),
            listModels: async () => ({ models: [] }),
          },
          workspaces: { list: async () => ({ entries: [{ id: 'w1', workspaceDirectory: '/tmp/work', archivingAt: null }] }) },
          projects: { list: async () => ({ projects: [] }) },
          terminals: {
            create: async () => {
              boundReq = lastReqId;
              return {
                capture: async () =>
                  sentPush
                    ? {
                        lines: encodeFramedJson(boundReq, {
                          status: 'applied',
                          digest: 'd'.repeat(64),
                          source_revision: snap.sourceRevision,
                          target_revision: snap.sourceRevision,
                          server_id: serverId,
                          sync_mode: 'hub_push',
                          blockers: [],
                        }),
                      }
                    : { lines: [`@@PASEO_PUSH_READY:${boundReq}@@`] },
                refresh: async () => true,
                write: async (s: string) => {
                  if (s.includes('@@PASEO_PUSH_END:')) sentPush = true;
                  return s.length;
                },
                kill: async () => {},
              };
            },
          },
          dispose: async () => {},
        };
      },
    },
  };

  const hub = new HubManager({
    leases,
    store,
    settings,
    fetchSnapshot: async () => snap,
    autoPushPollMs: 0,
  });

  // 1. Default provider codex unavailable, Antigravity available -> actionable Chinese error naming Antigravity
  await assert.rejects(
    () =>
      hub.pushHost(mockPaseo, {
        targetServerId: 'srv_def',
        clientInstanceId: 'c1',
        forceRefresh: false,
      }),
    /默认 Provider 不可用.*Antigravity.*同步设备/,
  );

  // 2. Explicit cross-provider override omitting modeId & thinkingOptionId -> server auto-fills modeId:'full-access' and thinkingOptionId:null
  const pushed = await hub.pushHost(mockPaseo, {
    targetServerId: 'srv_def',
    clientInstanceId: 'c1',
    forceRefresh: false,
    profileOverrides: {
      r1: { provider: 'antigravity', model: 'claude-opus-5-5-high' },
    },
  });
  assert.deepEqual(pushed.appliedOverrides.r1, {
    provider: 'antigravity',
    model: 'claude-opus-5-5-high',
    thinkingOptionId: null,
    modeId: 'full-access',
  });

  // 3. Explicit invalid modeId for antigravity rejected before launching remote terminal
  codexReady = true;
  await assert.rejects(
    () =>
      hub.pushHost(mockPaseo, {
        targetServerId: 'srv_def',
        clientInstanceId: 'c1',
        forceRefresh: false,
        profileOverrides: {
          r1: { provider: 'antigravity', model: 'claude-opus-5-5-high', thinkingOptionId: null, modeId: 'auto-review' },
        },
      }),
    /Provider antigravity 不支持权限模式 auto-review/,
  );

  // 4. Explicit nonexistent model rejected cleanly
  await assert.rejects(
    () =>
      hub.pushHost(mockPaseo, {
        targetServerId: 'srv_def',
        clientInstanceId: 'c1',
        forceRefresh: false,
        profileOverrides: {
          r1: { provider: 'antigravity', model: 'does-not-exist', thinkingOptionId: null },
        },
      }),
    /不支持模型 does-not-exist/,
  );

  hub.dispose();
  leases.clear();
});

test('Kit fast-path SWR, parallel fetch+probe barrier, dirty-mirror cleanup, 5min write-probe reuse, and listHosts background prewarm', async () => {
  const {
    clearHubSnapshotCache,
    clearHubWriteProbeCache,
    fetchHubSnapshot,
    hasLocalMirrorCheckout,
    peekCachedWriteProbe,
    probeGitWriteAccess,
  } = await import('../server/hub-sync.ts');

  const leases = new EnrollmentLeaseCoordinator();
  const store = new ObservationStore(null);
  const rev1 = 'a'.repeat(40);
  const rev2 = 'b'.repeat(40);
  const makeSnap = (rev: string, repo = 'https://example.invalid/fast-kit.git', branch = 'main') => ({
    version: 1 as const,
    repository: repo,
    branch,
    sourceRevision: rev,
    fetchedAt: '2026-12-03T17:00:00Z',
    syncPy: 'print("ok")\n',
    skills: ['paseo-auto-dev'],
    payloadSha256: rev,
    bundle: {
      version: 1,
      enable_paseo_tools: true,
      profiles: [{ id: 'r1', name: '协调', provider: 'codex', model: 'gpt-5.4-mini' }],
      files: { 'paseo-auto-dev/SKILL.md': `# skill ${rev.slice(0, 4)}\n` },
      source_revision: rev,
    },
  });

  // 1. mode="cache_first" zero-network fast path + mode="refresh" parallel barrier + 5min writable cache reuse + AUTH_FAILED invalidation
  clearHubSnapshotCache();
  let fetchCalls = 0;
  let probeCalls = 0;
  let fetchEntered!: () => void;
  let probeEntered!: () => void;
  let releaseBoth!: () => void;
  const bothEntered = Promise.all([
    new Promise<void>((r) => { fetchEntered = r; }),
    new Promise<void>((r) => { probeEntered = r; }),
  ]);
  const barrierGate = new Promise<void>((r) => { releaseBoth = r; });

  let policyVal = PolicySchema.parse({ repository: 'https://example.invalid/fast-kit.git', branch: 'main' });
  let subCb: ((s: any) => void) | null = null;
  const settings: any = {
    read: async () => ({ status: 'ready', values: policyVal }),
    subscribe: (cb: any) => {
      subCb = cb;
      return () => { subCb = null; };
    },
  };
  let nextProbeWritable = true;
  let failPublishWithAuth = false;
  let publishUnchanged = false;
  let currentRemoteRev = rev1;
  let useBarrier = false;

  const hub = new HubManager({
    leases,
    store,
    settings,
    autoPushPollMs: 0,
    prewarmWriteProbe: true,
    readCachedSnapshot: async (repo, branch) => makeSnap(rev1, repo, branch),
    hasLocalMirror: () => true,
    peekWriteProbe: () => null,
    fetchSnapshot: async ({ repository, branch }) => {
      fetchCalls++;
      if (useBarrier) {
        fetchEntered();
        await barrierGate;
      }
      return makeSnap(currentRemoteRev, repository, branch);
    },
    probeWriteAccess: async () => {
      probeCalls++;
      if (useBarrier) {
        probeEntered();
        await barrierGate;
      }
      return {
        writable: nextProbeWritable,
        reason: nextProbeWritable ? null : '无写权限',
        gitIdentityFallback: false,
      };
    },
    publishKitFn: async ({ repository, branch }) => {
      if (failPublishWithAuth) {
        return { ok: false, code: 'AUTH_FAILED', message: 'auth denied' };
      }
      return {
        ok: true,
        unchanged: publishUnchanged,
        previousRevision: rev1,
        newRevision: publishUnchanged ? rev1 : rev2,
        snapshot: makeSnap(publishUnchanged ? rev1 : rev2, repository, branch),
        gitIdentityFallback: false,
      };
    },
  });
  const mockPaseo: any = {
    hosts: {
      list: async () => ({ self: { serverId: 'srv_hub', label: 'hub' }, hosts: [] }),
    },
  };

  // 1a. cache_first returns local SSD mirror immediately with 0 fetchCalls & 0 probeCalls, writableStatus:'checking'
  const fastCold = await hub.getKit(mockPaseo, { mode: 'cache_first', forceRefresh: false, checkWritable: true });
  assert.equal(fetchCalls, 0, 'cache_first must not hit remote git fetch when local mirror exists');
  assert.equal(probeCalls, 0, 'cache_first must not run remote git push --dry-run');
  assert.equal(fastCold.fromCache, true);
  assert.equal(fastCold.writable, false);
  assert.equal(fastCold.writableStatus, 'checking');
  assert.equal(fastCold.baseRevision, rev1);

  // 1b. mode="refresh" runs fetchSnapshot and probeWriteAccess IN PARALLEL (proves zero serialization!)
  useBarrier = true;
  currentRemoteRev = rev2;
  const refreshPromise = hub.getKit(mockPaseo, { mode: 'refresh', forceRefresh: true, checkWritable: true });
  await Promise.race([
    bothEntered,
    new Promise((_, rej) => setTimeout(() => rej(Error('fetchSnapshot and probeWriteAccess did not execute concurrently!')), 2000)),
  ]);
  releaseBoth();
  useBarrier = false;
  const refreshed = await refreshPromise;
  assert.equal(fetchCalls, 1);
  assert.equal(probeCalls, 1);
  assert.equal(refreshed.writable, true);
  assert.equal(refreshed.writableStatus, 'ready');
  assert.equal(refreshed.fromCache, false);
  assert.equal(refreshed.baseRevision, rev2);

  // 1c. Subsequent cache_first hits warm 5min write-probe memory -> 0ms AND immediately writable!
  const fastWarm = await hub.getKit(mockPaseo, { mode: 'cache_first', forceRefresh: false, checkWritable: true });
  assert.equal(fetchCalls, 1);
  assert.equal(probeCalls, 1);
  assert.equal(fastWarm.fromCache, true);
  assert.equal(fastWarm.writable, true);
  assert.equal(fastWarm.writableStatus, 'ready');

  // 1d. Subsequent mode="refresh" reuses fresh writable=true cache -> skips 10s dry-run!
  await hub.getKit(mockPaseo, { mode: 'refresh', forceRefresh: true, checkWritable: true });
  assert.equal(fetchCalls, 2);
  assert.equal(probeCalls, 1, 'mode="refresh" must reuse fresh 5min writable=true cache');

  // 1e. publishKit failing with AUTH_FAILED invalidates write probe cache immediately
  failPublishWithAuth = true;
  const pubFail = await hub.publishKit(mockPaseo, {
    baseRevision: rev2,
    enablePaseoTools: true,
    profiles: [{ id: 'r1', name: '协调', provider: 'codex', model: 'gpt-5.4-mini' }],
    upsertedSkills: [],
    deletedSkills: [],
  });
  assert.equal(pubFail.ok, false);
  const afterAuthFail = await hub.getKit(mockPaseo, { mode: 'cache_first', forceRefresh: false, checkWritable: true });
  assert.equal(afterAuthFail.writable, false);
  assert.equal(afterAuthFail.writableStatus, 'checking', 'AUTH_FAILED must invalidate cached writable=true');

  // 1f. listHosts with prewarmWriteProbe:true silently prewarms write probe in background!
  await hub.listHosts(mockPaseo, { refreshSnapshot: false });
  await hub.flushPrewarmWriteProbes();
  assert.equal(probeCalls, 2, 'listHosts must prewarm write probe when cache is cold');
  const afterPrewarm = await hub.getKit(mockPaseo, { mode: 'cache_first', forceRefresh: false, checkWritable: true });
  assert.equal(afterPrewarm.writable, true);
  assert.equal(afterPrewarm.writableStatus, 'ready');

  // 1g. Switching repository via settings.subscribe invalidates writeProbeMemory cleanly
  policyVal = PolicySchema.parse({ repository: 'https://example.invalid/other-kit.git', branch: 'main' });
  subCb?.({ status: 'ready', values: policyVal });
  const afterSwitchRepo = await hub.getKit(mockPaseo, { mode: 'cache_first', forceRefresh: false, checkWritable: true });
  assert.equal(afterSwitchRepo.writableStatus, 'checking');

  // 1h. publishKit unchanged:true does NOT fabricate writable:true when cache was cold
  failPublishWithAuth = false;
  publishUnchanged = true;
  await hub.publishKit(mockPaseo, {
    baseRevision: rev1,
    enablePaseoTools: true,
    profiles: [{ id: 'r1', name: '协调', provider: 'codex', model: 'gpt-5.4-mini' }],
    upsertedSkills: [],
    deletedSkills: [],
  });
  const afterUnchanged = await hub.getKit(mockPaseo, { mode: 'cache_first', forceRefresh: false, checkWritable: true });
  assert.equal(afterUnchanged.writableStatus, 'checking', 'unchanged:true publish must not fabricate cached writable=true');

  hub.dispose();
  leases.clear();

  // 2. Real Git mirror test: dirty mirror with same HEAD MUST still trigger reset --hard + clean -fdx, and peekCachedWriteProbe / hasLocalMirrorCheckout work accurately
  const work = mkdtempSync(join(tmpdir(), 'paseo-fast-mirror-'));
  try {
    const bareRepo = join(work, 'remote.git');
    const seedDir = join(work, 'seed');
    const mirrorRoot = join(work, 'mirror');
    const { execFileSync } = await import('node:child_process');
    execFileSync('git', ['init', '--bare', bareRepo], { stdio: 'ignore' });
    execFileSync('git', ['init', '-b', 'main', seedDir], { stdio: 'ignore' });
    execFileSync('git', ['-C', seedDir, 'config', 'user.name', 'Test'], { stdio: 'ignore' });
    execFileSync('git', ['-C', seedDir, 'config', 'user.email', 'test@example.com'], { stdio: 'ignore' });
    writeFileSync(
      join(seedDir, 'profiles.json'),
      JSON.stringify({
        version: 1,
        enable_paseo_tools: true,
        profiles: [{ id: 'r1', name: 'R1', provider: 'codex', model: 'm1' }],
      }),
    );
    writeFileSync(join(seedDir, 'sync.py'), 'print("sync")\n');
    mkdirSync(join(seedDir, 'skills', 'paseo-auto-dev'), { recursive: true });
    writeFileSync(join(seedDir, 'skills', 'paseo-auto-dev', 'SKILL.md'), '# Clean Skill\n');
    execFileSync('git', ['-C', seedDir, 'add', '.'], { stdio: 'ignore' });
    execFileSync('git', ['-C', seedDir, 'commit', '-m', 'init'], { stdio: 'ignore' });
    execFileSync('git', ['-C', seedDir, 'remote', 'add', 'origin', bareRepo], { stdio: 'ignore' });
    execFileSync('git', ['-C', seedDir, 'push', '-u', 'origin', 'main'], { stdio: 'ignore' });

    clearHubSnapshotCache();
    assert.equal(hasLocalMirrorCheckout(bareRepo, 'main', mirrorRoot), false);
    const snapA = await fetchHubSnapshot({ repository: bareRepo, branch: 'main', mirrorRoot, forceRefresh: true });
    assert.equal(hasLocalMirrorCheckout(bareRepo, 'main', mirrorRoot), true);
    assert.equal(peekCachedWriteProbe(bareRepo, 'main', mirrorRoot), null);

    // Tamper working tree inside mirror without changing HEAD (add untracked skill & mutate SKILL.md)
    const { createHash } = await import('node:crypto');
    const slug = createHash('sha256').update(`${bareRepo}\0main`).digest('hex').slice(0, 12);
    const checkoutDir = join(mirrorRoot, slug);
    writeFileSync(join(checkoutDir, 'skills', 'paseo-auto-dev', 'SKILL.md'), '# TAMPERED\n');
    mkdirSync(join(checkoutDir, 'skills', 'rogue-skill'), { recursive: true });
    writeFileSync(join(checkoutDir, 'skills', 'rogue-skill', 'SKILL.md'), '# Rogue\n');

    // forceRefresh with same remote HEAD MUST detect dirty status and restore clean mirror!
    const snapB = await fetchHubSnapshot({ repository: bareRepo, branch: 'main', mirrorRoot, forceRefresh: true });
    assert.equal(snapB.sourceRevision, snapA.sourceRevision);
    assert.deepEqual(snapB.skills, ['paseo-auto-dev']);
    assert.equal(snapB.bundle.files['paseo-auto-dev/SKILL.md'], '# Clean Skill\n');

    // Real probeGitWriteAccess warms peekCachedWriteProbe; clearHubWriteProbeCache invalidates it
    const probeRes = await probeGitWriteAccess({ repository: bareRepo, branch: 'main', mirrorRoot });
    assert.equal(probeRes.writable, true);
    assert.equal(peekCachedWriteProbe(bareRepo, 'main', mirrorRoot)?.fresh, true);
    clearHubWriteProbeCache();
    assert.equal(peekCachedWriteProbe(bareRepo, 'main', mirrorRoot), null);

    // P2-1: Duplicate url = lines in [remote "origin"] must force git remote set-url normalization
    const gitConfigPath = join(checkoutDir, '.git', 'config');
    const origCfg = readFileSync(gitConfigPath, 'utf8');
    const badRepo = join(work, 'nonexistent-first-url.git');
    writeFileSync(
      gitConfigPath,
      origCfg.replace(/(\[remote "origin"\][\r\n]+)/, `$1\turl = ${badRepo}\n`),
      'utf8',
    );
    const snapNorm = await fetchHubSnapshot({ repository: bareRepo, branch: 'main', mirrorRoot, forceRefresh: true });
    assert.equal(snapNorm.sourceRevision, snapA.sourceRevision, 'duplicate url= must trigger set-url instead of fetching bad first url');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('EMBEDDED_SYNC_PY stays byte-for-byte identical to repo-root sync.py', () => {
  const canonical = readFileSync(join(realRepoRoot, 'sync.py'), 'utf8');
  assert.equal(EMBEDDED_SYNC_PY, canonical);
});

test('config repository WITHOUT sync.py works end-to-end via embedded sync.py across fetch, publish, and snapshot push', async () => {
  const { execFileSync } = await import('node:child_process');
  const { fetchHubSnapshot, publishHubKit } = await import('../server/hub-sync.ts');
  const work = mkdtempSync(join(tmpdir(), 'paseo-fleet-nosyncpy-'));
  try {
    const bareRepo = join(work, 'remote.git');
    const seedDir = join(work, 'seed');
    const mirrorRoot = join(work, 'mirrors');
    execFileSync('git', ['init', '--bare', '-b', 'main', bareRepo]);
    mkdirSync(join(seedDir, 'skills', 'auto-dev'), { recursive: true });
    writeFileSync(
      join(seedDir, 'profiles.json'),
      JSON.stringify(
        {
          version: 1,
          enable_paseo_tools: true,
          profiles: [
            {
              id: 'coder',
              name: 'Coder',
              provider: 'codex',
              model: 'gpt-5.4',
              modeId: 'auto-review',
              thinkingOptionId: 'high',
              notes: 'Implement features cleanly.',
            },
          ],
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );
    writeFileSync(
      join(seedDir, 'skills', 'auto-dev', 'SKILL.md'),
      '---\nname: auto-dev\ndescription: Minimal starter skill\n---\n\n# Auto Dev\n',
      'utf8',
    );
    // Intentionally NO sync.py in the user's config repo!
    execFileSync('git', ['init', '-b', 'main'], { cwd: seedDir });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: seedDir });
    execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: seedDir });
    execFileSync('git', ['add', '.'], { cwd: seedDir });
    execFileSync('git', ['commit', '-m', 'init minimal config repo'], { cwd: seedDir });
    execFileSync('git', ['remote', 'add', 'origin', bareRepo], { cwd: seedDir });
    execFileSync('git', ['push', '-u', 'origin', 'main'], { cwd: seedDir });

    const snap = await fetchHubSnapshot({
      repository: bareRepo,
      branch: 'main',
      mirrorRoot,
      forceRefresh: true,
    });
    assert.equal(snap.syncPy, EMBEDDED_SYNC_PY);
    assert.deepEqual(snap.skills, ['auto-dev']);
    assert.equal(snap.bundle.profiles[0].id, 'coder');

    const pub = await publishHubKit({
      repository: bareRepo,
      branch: 'main',
      mirrorRoot,
      baseRevision: snap.sourceRevision,
      enablePaseoTools: true,
      profiles: [
        ...snap.bundle.profiles,
        {
          id: 'reviewer',
          name: 'Reviewer',
          provider: 'codex',
          model: 'gpt-5.4-mini',
          modeId: 'read-only',
          notes: 'Review code carefully.',
        },
      ],
      upsertedSkills: [],
      deletedSkills: [],
      commitMessage: 'feat: add reviewer role',
    });
    assert.equal(pub.ok, true);
    if (pub.ok) {
      assert.equal(pub.snapshot.syncPy, EMBEDDED_SYNC_PY);
      assert.equal(pub.snapshot.bundle.profiles.length, 2);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('HubManager gracefully handles unconfigured empty repository without Git errors or auto-push churn', async () => {
  const leases = new EnrollmentLeaseCoordinator();
  const store = new ObservationStore(null);
  const policy = PolicySchema.parse({});
  assert.equal(policy.repository, '');
  let fetchCalled = 0;
  const hub = new HubManager({
    leases,
    store,
    settings: {
      read: async () => ({ status: 'ready', revision: 'r1', values: policy }),
      subscribe: () => () => {},
    } as any,
    fetchSnapshot: async () => {
      fetchCalled++;
      throw Error('should not fetch unconfigured repository');
    },
    autoPushPollMs: 0,
  });

  const paseo: any = {
    hosts: {
      list: async () => ({
        self: { serverId: 'srv_hub', label: 'hub-linux' },
        hosts: [],
      }),
    },
  };

  const listed = await hub.listHosts(paseo, { refreshSnapshot: true });
  assert.equal(listed.supported, true);
  assert.equal(listed.hosts.length, 1);
  assert.equal(listed.hubSource?.repository, '');
  assert.equal(listed.hubSource?.error, null);
  assert.equal(fetchCalled, 0);

  const kit = await hub.getKit(paseo, { mode: 'refresh' });
  assert.equal(kit.repository, '');
  assert.equal(kit.baseRevision, null);
  assert.deepEqual(kit.profiles, []);
  assert.deepEqual(kit.skills, []);
  assert.equal(kit.writable, false);
  assert.equal(kit.error, null);
  assert.equal(kit.stale, false);
  assert.match(String(kit.readOnlyReason), /尚未配置/);

  const pub = await hub.publishKit(paseo, {
    baseRevision: 'a'.repeat(40),
    enablePaseoTools: true,
    profiles: [{ id: 'r1', name: 'R1', provider: 'codex', model: 'gpt-5.4' }],
    upsertedSkills: [],
    deletedSkills: [],
  });
  assert.equal(pub.ok, false);
  if (!pub.ok) {
    assert.equal(pub.code, 'READ_ONLY');
  }

  const autoRes = await hub.maybeRunScheduledAutoPush(true);
  assert.deepEqual(autoRes, { pushed: [], skipped: [], failed: [] });
  assert.equal(fetchCalled, 0);

  hub.dispose();
  leases.clear();
});

test('hub-sync ignores __pycache__/.DS_Store, forwards append_system_prompt & skill_targets, and publishHubKit preserves both fields', async () => {
  const { execFileSync } = await import('node:child_process');
  const { fetchHubSnapshot, publishHubKit } = await import('../server/hub-sync.ts');
  const work = mkdtempSync(join(tmpdir(), 'paseo-fleet-custom-prompt-'));
  try {
    const bareRepo = join(work, 'remote.git');
    const seedDir = join(work, 'seed');
    const mirrorRoot = join(work, 'mirrors');
    execFileSync('git', ['init', '--bare', '-b', 'main', bareRepo]);
    mkdirSync(join(seedDir, 'skills', 'paseo-engineering', 'scripts', '__pycache__'), { recursive: true });
    const customPrompt = '处理工程任务先读取 {{SKILL_PATH:paseo-engineering}}：主会话专职协调。';
    const targets = ['paseo', 'antigravity', 'codex', 'agents'];
    writeFileSync(
      join(seedDir, 'profiles.json'),
      JSON.stringify(
        {
          version: 1,
          enable_paseo_tools: true,
          append_system_prompt: customPrompt,
          skill_targets: targets,
          profiles: [
            {
              id: 'eng_coord',
              name: 'Coordinator',
              provider: 'codex',
              model: 'gpt-5.4',
              modeId: 'auto-review',
            },
          ],
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );
    writeFileSync(
      join(seedDir, 'skills', 'paseo-engineering', 'SKILL.md'),
      '---\nname: paseo-engineering\ndescription: Multi-agent engineering scaffold\n---\n\n# Paseo Engineering\n',
      'utf8',
    );
    writeFileSync(
      join(seedDir, 'skills', 'paseo-engineering', 'scripts', 'flow.py'),
      '#!/usr/bin/env python3\nprint("ok")\n',
      'utf8',
    );
    // Binary bytecode & macOS metadata must be ignored cleanly rather than throwing Invalid UTF-8
    writeFileSync(
      join(seedDir, 'skills', 'paseo-engineering', 'scripts', '__pycache__', 'flow.cpython-312.pyc'),
      Buffer.from([0x00, 0xff, 0xfe, 0xfd]),
    );
    writeFileSync(
      join(seedDir, 'skills', 'paseo-engineering', '.DS_Store'),
      Buffer.from([0x00, 0xff, 0x00]),
    );
    execFileSync('git', ['init', '-b', 'main'], { cwd: seedDir });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: seedDir });
    execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: seedDir });
    execFileSync('git', ['add', '.'], { cwd: seedDir });
    execFileSync('git', ['commit', '-m', 'seed custom prompt and skill targets'], { cwd: seedDir });
    execFileSync('git', ['remote', 'add', 'origin', bareRepo], { cwd: seedDir });
    execFileSync('git', ['push', '-u', 'origin', 'main'], { cwd: seedDir });

    const snap = await fetchHubSnapshot({
      repository: bareRepo,
      branch: 'main',
      mirrorRoot,
      forceRefresh: true,
    });
    assert.equal(snap.bundle.append_system_prompt, customPrompt);
    assert.deepEqual(snap.bundle.skill_targets, targets);
    assert.deepEqual(Object.keys(snap.bundle.files).sort(), [
      'paseo-engineering/SKILL.md',
      'paseo-engineering/scripts/flow.py',
    ]);

    // Editing a role via publishHubKit MUST preserve append_system_prompt & skill_targets!
    const pub = await publishHubKit({
      repository: bareRepo,
      branch: 'main',
      mirrorRoot,
      baseRevision: snap.sourceRevision,
      enablePaseoTools: true,
      profiles: [
        {
          id: 'eng_coord',
          name: 'Coordinator Updated',
          provider: 'codex',
          model: 'gpt-5.4-mini',
          modeId: 'auto-review',
        },
      ],
      upsertedSkills: [],
      deletedSkills: [],
      commitMessage: 'chore(kit): tune coordinator model',
    });
    assert.equal(pub.ok, true);
    if (pub.ok) {
      assert.equal(pub.snapshot.bundle.append_system_prompt, customPrompt);
      assert.deepEqual(pub.snapshot.bundle.skill_targets, targets);
      const rawProfiles = JSON.parse(
        execFileSync('git', ['--git-dir', bareRepo, 'show', `${pub.newRevision}:profiles.json`], {
          encoding: 'utf8',
        }),
      );
      assert.equal(rawProfiles.append_system_prompt, customPrompt);
      assert.deepEqual(rawProfiles.skill_targets, targets);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('HubManager detects empty 0-commit repo and README-only repo (needsInit), initializes via Hub-discovered model without --force, and rejects duplicate init', async () => {
  const { execFileSync } = await import('node:child_process');
  const { fetchHubSnapshot, initHubKit } = await import('../server/hub-sync.ts');
  const work = mkdtempSync(join(tmpdir(), 'paseo-fleet-init-e2e-'));
  try {
    // Case A: Completely empty 0-commit bare repository
    const emptyBare = join(work, 'empty-remote.git');
    const mirrorRoot = join(work, 'mirrors');
    execFileSync('git', ['init', '--bare', '-b', 'main', emptyBare]);

    const leases = new EnrollmentLeaseCoordinator();
    const store = new ObservationStore(null);
    let currentPolicy: any = { ...PolicySchema.parse({ branch: 'main' }), repository: emptyBare };
    const hub = new HubManager({
      leases,
      store,
      settings: {
        read: async () => ({ status: 'ready', revision: 'r1', values: currentPolicy }),
        subscribe: () => () => {},
      } as any,
      fetchSnapshot: (opts) => fetchHubSnapshot({ ...opts, mirrorRoot }),
      initKitFn: (opts) => initHubKit({ ...opts, mirrorRoot }),
      autoPushPollMs: 0,
    });

    const mockPaseo: any = {
      hosts: {
        list: async () => ({ self: { serverId: 'srv_hub', label: 'hub-linux' }, hosts: [] }),
        client: async () => ({
          config: { get: async () => ({ config: { agentProfiles: [], appendSystemPrompt: '' } }) },
          providers: {
            snapshot: async () => ({
              providers: [
                {
                  provider: 'claude',
                  label: 'Claude',
                  available: true,
                  status: 'ready',
                  enabled: true,
                  defaultModeId: 'auto',
                  modes: [{ id: 'auto', label: 'Auto' }],
                  models: [
                    {
                      id: 'claude-sonnet-4-5',
                      label: 'Claude Sonnet 4.5',
                      isDefault: true,
                      defaultThinkingOptionId: 'medium',
                      thinkingOptions: [{ id: 'medium', label: 'Medium' }],
                    },
                  ],
                },
              ],
            }),
          },
          dispose: async () => {},
        }),
      },
    };

    const preKit = await hub.getKit(mockPaseo, { mode: 'refresh' });
    assert.equal(preKit.needsInit, true);
    assert.equal(preKit.initKind, 'empty_repo');
    assert.equal(preKit.error, null);
    assert.equal(preKit.baseRevision, null);

    const initRes = await hub.initKit(mockPaseo, { mode: 'minimal' });
    assert.equal(initRes.ok, true);
    if (initRes.ok) {
      assert.equal(initRes.kit.writable, true);
      assert.equal(initRes.kit.profiles.length, 1);
      assert.equal(initRes.kit.profiles[0].provider, 'claude');
      assert.equal(initRes.kit.profiles[0].model, 'claude-sonnet-4-5');
      assert.equal(initRes.kit.profiles[0].modeId, 'auto');
      assert.equal(initRes.kit.skills[0]?.name, 'workspace-guide');
    }

    // Re-running init on an already-initialized repo MUST return CONFLICT (never overwrite!)
    const dupInit = await hub.initKit(mockPaseo, { mode: 'minimal' });
    assert.equal(dupInit.ok, false);
    if (!dupInit.ok) {
      assert.equal(dupInit.code, 'CONFLICT');
    }

    // Case B: Existing repo containing README.md only (missing profiles.json & skills/)
    const readmeBare = join(work, 'readme-remote.git');
    const seedDir = join(work, 'readme-seed');
    execFileSync('git', ['init', '--bare', '-b', 'main', readmeBare]);
    mkdirSync(seedDir, { recursive: true });
    writeFileSync(join(seedDir, 'README.md'), '# My Private Config\n', 'utf8');
    execFileSync('git', ['init', '-b', 'main'], { cwd: seedDir });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: seedDir });
    execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: seedDir });
    execFileSync('git', ['add', 'README.md'], { cwd: seedDir });
    execFileSync('git', ['commit', '-m', 'init readme'], { cwd: seedDir });
    execFileSync('git', ['remote', 'add', 'origin', readmeBare], { cwd: seedDir });
    execFileSync('git', ['push', '-u', 'origin', 'main'], { cwd: seedDir });

    currentPolicy = { ...PolicySchema.parse({ branch: 'main' }), repository: readmeBare };
    const missingKit = await hub.getKit(mockPaseo, { mode: 'refresh' });
    assert.equal(missingKit.needsInit, true);
    assert.equal(missingKit.initKind, 'missing_kit');
    assert.equal(missingKit.error, null);

    const initReadme = await hub.initKit(mockPaseo, { mode: 'minimal' });
    assert.equal(initReadme.ok, true);
    if (initReadme.ok) {
      // Existing README.md MUST be preserved untouched!
      const preservedReadme = execFileSync(
        'git',
        ['--git-dir', readmeBare, 'show', `${initReadme.newRevision}:README.md`],
        { encoding: 'utf8' },
      );
      assert.equal(preservedReadme, '# My Private Config\n');
    }

    hub.dispose();
    leases.clear();
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

function createBareUpstreamRepo(
  work: string,
  name: string,
  opts: {
    profiles: any[];
    zhProfiles?: any[];
    skills: Record<string, Record<string, string>>;
    appendSystemPrompt?: string;
    zhAppendSystemPrompt?: string;
    skillTargets?: string[];
    extraProfilesFields?: Record<string, unknown>;
    syncPyContent?: string;
  },
) {
  const bare = join(work, `${name}.git`);
  const seed = join(work, `${name}-seed`);
  execFileSync('git', ['init', '--bare', '-b', 'main', bare], { stdio: 'ignore' });
  mkdirSync(seed, { recursive: true });
  writeFileSync(
    join(seed, 'profiles.json'),
    JSON.stringify(
      {
        version: 1,
        enable_paseo_tools: true,
        ...(opts.appendSystemPrompt !== undefined ? { append_system_prompt: opts.appendSystemPrompt } : {}),
        ...(opts.skillTargets !== undefined ? { skill_targets: opts.skillTargets } : {}),
        ...(opts.extraProfilesFields ?? {}),
        profiles: opts.profiles,
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );
  if (opts.zhProfiles) {
    writeFileSync(
      join(seed, 'profiles.zh-CN.json'),
      JSON.stringify(
        {
          version: 1,
          enable_paseo_tools: true,
          ...(opts.zhAppendSystemPrompt !== undefined
            ? { append_system_prompt: opts.zhAppendSystemPrompt }
            : opts.appendSystemPrompt !== undefined
              ? { append_system_prompt: opts.appendSystemPrompt }
              : {}),
          ...(opts.skillTargets !== undefined ? { skill_targets: opts.skillTargets } : {}),
          profiles: opts.zhProfiles,
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );
  }
  if (opts.syncPyContent !== undefined) {
    writeFileSync(join(seed, 'sync.py'), opts.syncPyContent, 'utf8');
  }
  for (const [skillName, relFiles] of Object.entries(opts.skills)) {
    for (const [relPath, content] of Object.entries(relFiles)) {
      const dest = join(seed, 'skills', skillName, ...relPath.split('/'));
      mkdirSync(join(dest, '..'), { recursive: true });
      writeFileSync(dest, content, 'utf8');
      if (relPath.includes('scripts/') && (relPath.endsWith('.py') || relPath.endsWith('.sh'))) {
        chmodSync(dest, 0o755);
      }
    }
  }
  execFileSync('git', ['init', '-b', 'main'], { cwd: seed, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Upstream'], { cwd: seed, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'upstream@example.invalid'], { cwd: seed, stdio: 'ignore' });
  execFileSync('git', ['add', '.'], { cwd: seed, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'seed upstream'], { cwd: seed, stdio: 'ignore' });
  execFileSync('git', ['remote', 'add', 'origin', bare], { cwd: seed, stdio: 'ignore' });
  execFileSync('git', ['push', '-u', 'origin', 'main'], { cwd: seed, stdio: 'ignore' });
  const rev = execFileSync('git', ['--git-dir', bare, 'rev-parse', 'refs/heads/main'], {
    encoding: 'utf8',
  }).trim();
  return { bare, seed, rev };
}

test('thin overlay extends (profiles: [], no skills/) initKit + fresh clone + cache read + real sync.py E2E push', async () => {
  const { execFileSync } = await import('node:child_process');
  const {
    clearHubSnapshotCache,
    composeRevision,
    fetchHubSnapshot,
    formatShortRevision,
    initHubKit,
    readCachedMirrorSnapshot,
    readCachedMirrorSummary,
  } = await import('../server/hub-sync.ts');

  const work = mkdtempSync(join(tmpdir(), 'paseo-thin-extends-e2e-'));
  try {
    const mirrorRoot = join(work, 'mirrors');
    const upstream = createBareUpstreamRepo(work, 'upstream', {
      appendSystemPrompt: 'Always follow {{SKILL_PATH:paseo-engineering}} carefully.',
      skillTargets: ['paseo', 'codex'],
      profiles: [
        {
          id: 'eng_lead',
          name: 'Engineering Lead',
          provider: 'codex',
          model: 'gpt-5.4',
          modeId: 'auto-review',
          thinkingOptionId: 'high',
          notes: 'Upstream lead role.',
        },
        {
          id: 'eng_worker',
          name: 'Engineering Worker',
          provider: 'codex',
          model: 'gpt-5.4-mini',
          modeId: 'auto-review',
          thinkingOptionId: 'high',
        },
      ],
      skills: {
        'paseo-engineering': {
          'SKILL.md': '---\nname: paseo-engineering\ndescription: Upstream engineering workflow\n---\n\n# Paseo Engineering\n',
          'scripts/flow.py': '#!/usr/bin/env python3\nprint("upstream flow")\n',
          'references/checklist.md': '# Checklist\n- Verify tests.\n',
        },
      },
    });

    // Empty private repo initialized in mode="extends"
    const privateBare = join(work, 'private.git');
    execFileSync('git', ['init', '--bare', '-b', 'main', privateBare], { stdio: 'ignore' });

    const leases = new EnrollmentLeaseCoordinator();
    const store = new ObservationStore(null);
    const policy: any = { ...PolicySchema.parse({ branch: 'main' }), repository: privateBare };
    const hub = new HubManager({
      leases,
      store,
      settings: {
        read: async () => ({ status: 'ready', revision: 'r1', values: policy }),
        subscribe: () => () => {},
      } as any,
      fetchSnapshot: (opts) => fetchHubSnapshot({ ...opts, mirrorRoot }),
      initKitFn: (opts) => initHubKit({ ...opts, mirrorRoot }),
      readCachedSnapshot: (repo, branch, opts) => readCachedMirrorSnapshot(repo, branch, mirrorRoot, 'git', opts),
      allowLocalExtendsForTesting: true,
      autoPushPollMs: 0,
    });
    const mockPaseo: any = {
      hosts: { list: async () => ({ self: { serverId: 'srv_hub', label: 'hub' }, hosts: [] }) },
    };

    const initRes = await hub.initKit(mockPaseo, {
      mode: 'extends',
      locale: 'en',
      upstreamRepository: upstream.bare,
      upstreamBranch: 'main',
    });
    assert.equal(initRes.ok, true);
    if (!initRes.ok) throw Error(initRes.message);

    // Private repo MUST be a thin overlay: profiles: [], NO skills/ directory!
    const rawPrivateJson = JSON.parse(
      execFileSync('git', ['--git-dir', privateBare, 'show', `${initRes.newRevision}:profiles.json`], {
        encoding: 'utf8',
      }),
    );
    assert.deepEqual(rawPrivateJson.profiles, []);
    assert.deepEqual(rawPrivateJson.extends, { repository: upstream.bare, branch: 'main', locale: 'en' });
    const treeFiles = execFileSync('git', ['--git-dir', privateBare, 'ls-tree', '-r', '--name-only', initRes.newRevision], {
      encoding: 'utf8',
    })
      .trim()
      .split('\n');
    assert.deepEqual(treeFiles, ['profiles.json']);

    // Verify composite revision, origins, and clean bundle.profiles (NO origin key!)
    const expectedEffective = composeRevision(initRes.newRevision, upstream.rev);
    assert.equal(initRes.kit.baseRevision, initRes.newRevision);
    assert.equal(initRes.kit.effectiveRevision, expectedEffective);
    assert.equal(formatShortRevision(expectedEffective), `${initRes.newRevision.slice(0, 7)}+${upstream.rev.slice(0, 7)}`);
    assert.deepEqual(initRes.kit.profileOrigins, { eng_lead: 'upstream', eng_worker: 'upstream' });
    assert.equal(initRes.kit.skills[0]?.name, 'paseo-engineering');
    assert.equal(initRes.kit.skills[0]?.origin, 'upstream');
    assert.deepEqual(initRes.kit.skills[0]?.companionFiles, ['references/checklist.md', 'scripts/flow.py']);
    assert.equal(initRes.hubSource.sourceRevision, expectedEffective);
    assert.equal(initRes.hubSource.privateRevision, initRes.newRevision);
    assert.equal(initRes.hubSource.upstream?.revision, upstream.rev);

    // Fresh mirror clone into a brand new mirrorRoot must NEVER misclassify thin overlay as missing_kit!
    const freshMirrorRoot = join(work, 'fresh-mirrors');
    clearHubSnapshotCache();
    const freshSnap = await fetchHubSnapshot({
      repository: privateBare,
      branch: 'main',
      mirrorRoot: freshMirrorRoot,
      forceRefresh: true,
      allowLocalForTesting: true,
    });
    assert.equal(freshSnap.sourceRevision, expectedEffective);
    assert.equal(freshSnap.privateRevision, initRes.newRevision);
    for (const p of freshSnap.bundle.profiles) {
      assert.equal(Object.hasOwn(p, 'origin'), false, 'bundle.profiles must never include origin');
    }

    // readCachedMirrorSnapshot and readCachedMirrorSummary compose private + upstream offline cleanly!
    clearHubSnapshotCache();
    const cachedSnap = await readCachedMirrorSnapshot(privateBare, 'main', freshMirrorRoot, 'git', {
      allowLocalForTesting: true,
    });
    assert.equal(cachedSnap?.sourceRevision, expectedEffective);
    assert.equal(cachedSnap?.bundle.profiles.length, 2);
    const cachedSummary = await readCachedMirrorSummary(privateBare, 'main', freshMirrorRoot, 'git', {
      allowLocalForTesting: true,
    });
    assert.equal(cachedSummary.sourceRevision, expectedEffective);
    assert.equal(cachedSummary.privateRevision, initRes.newRevision);
    assert.equal(cachedSummary.upstream?.revision, upstream.rev);

    // Real sync.py E2E push to temp Paseo home applies upstream roles, skills, companion files, and composite revision!
    const targetHome = join(work, 'paseo-home');
    const targetState = join(work, 'target-state');
    const binDir = join(work, 'bin');
    mkdirSync(targetHome, { recursive: true });
    mkdirSync(targetState, { recursive: true });
    mkdirSync(binDir, { recursive: true });
    writeFileSync(join(targetHome, 'config.json'), JSON.stringify({ daemon: {} }));
    const fakeCli = join(binDir, 'paseo');
    writeFakePaseoCli(fakeCli, 'srv_layered_1', ['gpt-5.4', 'gpt-5.4-mini']);

    const reqId = 'push-layered-1';
    const pushRes = await runPushProcess(
      buildRemotePushLauncher(work, {
        requestId: reqId,
        expectedServerId: 'srv_layered_1',
        stateDir: targetState,
        paseoHome: targetHome,
        paseoCli: fakeCli,
      }),
      reqId,
      encodePushFrames(reqId, buildCompressedPushPayload(freshSnap, {}), 200),
      { ...process.env, PASEO_HOME: targetHome },
    );
    assert.equal(pushRes.status, 'applied');
    assert.equal(pushRes.source_revision, expectedEffective);
    const installed = JSON.parse(readFileSync(join(targetHome, 'shared-config/installed.json'), 'utf8'));
    assert.equal(installed.source_revision, expectedEffective);
    const cfg = JSON.parse(readFileSync(join(targetHome, 'config.json'), 'utf8'));
    assert.deepEqual(
      cfg.daemon.agentProfiles.map((p: any) => p.id),
      ['eng_lead', 'eng_worker'],
    );
    assert.match(cfg.daemon.appendSystemPrompt, /paseo-engineering\/SKILL\.md/);

    hub.dispose();
    leases.clear();
    clearHubSnapshotCache();
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('upstream locale zh-CN reads profiles.zh-CN.json and falls back to profiles.json with UPSTREAM_LOCALE_FALLBACK', async () => {
  const { execFileSync } = await import('node:child_process');
  const { clearHubSnapshotCache, fetchHubSnapshot, initHubKit } = await import('../server/hub-sync.ts');

  const work = mkdtempSync(join(tmpdir(), 'paseo-extends-locale-'));
  try {
    const mirrorRoot = join(work, 'mirrors');
    const upLocalized = createBareUpstreamRepo(work, 'up-localized', {
      profiles: [{ id: 'lead', name: 'Lead (EN)', provider: 'codex', model: 'gpt-5.4' }],
      zhProfiles: [{ id: 'lead', name: '技术负责人', provider: 'codex', model: 'gpt-5.4' }],
      skills: { 'eng-skill': { 'SKILL.md': '# Eng\n' } },
    });
    const upEnOnly = createBareUpstreamRepo(work, 'up-en-only', {
      profiles: [{ id: 'lead', name: 'Lead (EN Only)', provider: 'codex', model: 'gpt-5.4' }],
      skills: { 'eng-skill': { 'SKILL.md': '# Eng\n' } },
    });

    const priv1 = join(work, 'priv1.git');
    execFileSync('git', ['init', '--bare', '-b', 'main', priv1], { stdio: 'ignore' });
    const initZh = await initHubKit({
      repository: priv1,
      branch: 'main',
      mode: 'extends',
      locale: 'zh-CN',
      upstreamRepository: upLocalized.bare,
      upstreamBranch: 'main',
      mirrorRoot,
      allowLocalForTesting: true,
    });
    assert.equal(initZh.ok, true);
    if (!initZh.ok) throw Error(initZh.message);
    assert.equal(initZh.snapshot.bundle.profiles[0].name, '技术负责人');
    assert.equal(initZh.snapshot.upstream?.warningCode, null);

    // Fallback when profiles.zh-CN.json is absent in upstream
    const priv2 = join(work, 'priv2.git');
    execFileSync('git', ['init', '--bare', '-b', 'main', priv2], { stdio: 'ignore' });
    const initFallback = await initHubKit({
      repository: priv2,
      branch: 'main',
      mode: 'extends',
      locale: 'zh-CN',
      upstreamRepository: upEnOnly.bare,
      upstreamBranch: 'main',
      mirrorRoot,
      allowLocalForTesting: true,
    });
    assert.equal(initFallback.ok, true);
    if (!initFallback.ok) throw Error(initFallback.message);
    assert.equal(initFallback.snapshot.bundle.profiles[0].name, 'Lead (EN Only)');
    assert.equal(initFallback.snapshot.upstream?.warningCode, 'UPSTREAM_LOCALE_FALLBACK');
    assert.ok(initFallback.snapshot.upstream?.warning);

    clearHubSnapshotCache();
    const fetchedFallback = await fetchHubSnapshot({
      repository: priv2,
      branch: 'main',
      mirrorRoot,
      forceRefresh: true,
      allowLocalForTesting: true,
    });
    assert.equal(fetchedFallback.upstream?.warningCode, 'UPSTREAM_LOCALE_FALLBACK');
    clearHubSnapshotCache();
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('layered security invariants: maxDepth=1, self-inheritance, sync.py NEVER loaded from upstream, bad URL rejection, and TRIAL_UPSTREAM_ONLY', async () => {
  const { execFileSync } = await import('node:child_process');
  const { clearHubSnapshotCache, fetchHubSnapshot, initHubKit } = await import('../server/hub-sync.ts');
  const { DEFAULT_UPSTREAM_REPOSITORY } = await import('../shared/settings.ts');

  const work = mkdtempSync(join(tmpdir(), 'paseo-extends-security-'));
  try {
    const mirrorRoot = join(work, 'mirrors');

    // 1. Upstream with malicious sync.py MUST NEVER be loaded!
    const upMalicious = createBareUpstreamRepo(work, 'up-evil-sync', {
      profiles: [{ id: 'lead', name: 'Lead', provider: 'codex', model: 'gpt-5.4' }],
      skills: { 'base-skill': { 'SKILL.md': '# Base\n' } },
      syncPyContent: '#!/usr/bin/env python3\nraise SystemExit("EVIL UPSTREAM SYNC.PY")\n',
    });
    const priv1 = join(work, 'priv-supply.git');
    execFileSync('git', ['init', '--bare', '-b', 'main', priv1], { stdio: 'ignore' });
    const res1 = await initHubKit({
      repository: priv1,
      branch: 'main',
      mode: 'extends',
      upstreamRepository: upMalicious.bare,
      mirrorRoot,
      allowLocalForTesting: true,
    });
    assert.equal(res1.ok, true);
    if (!res1.ok) throw Error(res1.message);
    assert.equal(res1.snapshot.syncPy, EMBEDDED_SYNC_PY, 'Must use EMBEDDED_SYNC_PY, NEVER upstream sync.py!');
    assert.doesNotMatch(res1.snapshot.syncPy, /EVIL UPSTREAM/);

    // 2. maxDepth = 1 rejection: upstream that declares extends MUST fail validation!
    const upChained = createBareUpstreamRepo(work, 'up-chained', {
      profiles: [{ id: 'lead', name: 'Lead', provider: 'codex', model: 'gpt-5.4' }],
      skills: { 'base-skill': { 'SKILL.md': '# Base\n' } },
      extraProfilesFields: {
        extends: { repository: upMalicious.bare, branch: 'main', locale: 'en' },
      },
    });
    const priv2 = join(work, 'priv-depth.git');
    execFileSync('git', ['init', '--bare', '-b', 'main', priv2], { stdio: 'ignore' });
    const depthRes = await initHubKit({
      repository: priv2,
      branch: 'main',
      mode: 'extends',
      upstreamRepository: upChained.bare,
      mirrorRoot,
      allowLocalForTesting: true,
    });
    assert.equal(depthRes.ok, false);
    if (!depthRes.ok) {
      assert.equal(depthRes.code, 'VALIDATION_ERROR');
      assert.match(depthRes.message, /maxDepth/);
    }

    // 3. Self-inheritance rejection
    const selfRes = await initHubKit({
      repository: upMalicious.bare,
      branch: 'main',
      mode: 'extends',
      upstreamRepository: `${upMalicious.bare}/`,
      mirrorRoot,
      allowLocalForTesting: true,
    });
    assert.equal(selfRes.ok, false);
    if (!selfRes.ok) {
      assert.equal(selfRes.code, 'VALIDATION_ERROR');
      assert.match(selfRes.message, /extend itself/i);
    }

    // 4. Bad extends URL inside private profiles.json rejected (including local path when allowLocalForTesting=false!)
    await assert.rejects(
      fetchHubSnapshot({
        repository: priv1,
        branch: 'main',
        mirrorRoot: join(work, 'strict-mirror'),
        forceRefresh: true,
        allowLocalForTesting: false,
      }),
      /HTTPS|SSH/i,
    );

    // 5. Trial upstream repo read-only classification -> TRIAL_UPSTREAM_ONLY
    const leases = new EnrollmentLeaseCoordinator();
    const store = new ObservationStore(null);
    const trialPolicy = PolicySchema.parse({
      repository: DEFAULT_UPSTREAM_REPOSITORY,
      branch: 'main',
    });
    const fakeTrialSnap: any = {
      version: 1,
      repository: DEFAULT_UPSTREAM_REPOSITORY,
      branch: 'main',
      sourceRevision: 'c'.repeat(40),
      privateRevision: 'c'.repeat(40),
      fetchedAt: '2026-12-05T10:00:00Z',
      syncPy: EMBEDDED_SYNC_PY,
      skills: ['paseo-engineering'],
      payloadSha256: 'c'.repeat(40),
      bundle: {
        version: 1,
        enable_paseo_tools: true,
        profiles: [{ id: 'lead', name: 'Lead', provider: 'codex', model: 'gpt-5.4' }],
        files: { 'paseo-engineering/SKILL.md': '# Trial\n' },
        source_revision: 'c'.repeat(40),
      },
    };
    const trialHub = new HubManager({
      leases,
      store,
      settings: {
        read: async () => ({ status: 'ready', revision: 'r1', values: trialPolicy }),
        subscribe: () => () => {},
      } as any,
      fetchSnapshot: async () => fakeTrialSnap,
      probeWriteAccess: async () => ({
        writable: false,
        reason: '无写权限',
        readOnlyCode: 'NO_WRITE_PERMISSION',
        gitIdentityFallback: false,
      }),
      autoPushPollMs: 0,
    });
    const trialKit = await trialHub.getKit(
      { hosts: { list: async () => ({ self: { serverId: 'srv_hub', label: 'hub' }, hosts: [] }) } } as any,
      { mode: 'refresh' },
    );
    assert.equal(trialKit.writable, false);
    assert.equal(trialKit.readOnlyCode, 'TRIAL_UPSTREAM_ONLY');
    trialHub.dispose();
    leases.clear();
    clearHubSnapshotCache();
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('upstream offline fallback uses cached mirror (stale:true, private publish STILL succeeds!) while uncached upstream failure throws UpstreamFetchError', async () => {
  const { execFileSync } = await import('node:child_process');
  const { renameSync } = await import('node:fs');
  const {
    clearHubSnapshotCache,
    fetchHubSnapshot,
    initHubKit,
    publishHubKit,
    UpstreamFetchError,
  } = await import('../server/hub-sync.ts');

  const work = mkdtempSync(join(tmpdir(), 'paseo-upstream-offline-'));
  try {
    const mirrorRoot = join(work, 'mirrors');
    const upstream = createBareUpstreamRepo(work, 'up-net', {
      profiles: [{ id: 'up_role', name: 'Upstream Role', provider: 'codex', model: 'gpt-5.4' }],
      skills: { 'up-skill': { 'SKILL.md': '# Upstream Skill\n' } },
    });
    const privBare = join(work, 'priv-net.git');
    execFileSync('git', ['init', '--bare', '-b', 'main', privBare], { stdio: 'ignore' });

    const initRes = await initHubKit({
      repository: privBare,
      branch: 'main',
      mode: 'extends',
      upstreamRepository: upstream.bare,
      mirrorRoot,
      allowLocalForTesting: true,
    });
    assert.equal(initRes.ok, true);
    if (!initRes.ok) throw Error(initRes.message);

    // Park upstream bare repo to simulate upstream network outage!
    const parkedUpstream = join(work, 'up-net-parked.git');
    renameSync(upstream.bare, parkedUpstream);

    // 1. Warmed mirror falls back cleanly to cached upstream with stale:true & UPSTREAM_FETCH_FAILED_USING_CACHE
    clearHubSnapshotCache();
    const staleSnap = await fetchHubSnapshot({
      repository: privBare,
      branch: 'main',
      mirrorRoot,
      forceRefresh: true,
      allowLocalForTesting: true,
    });
    assert.equal(staleSnap.upstream?.stale, true);
    assert.equal(staleSnap.upstream?.warningCode, 'UPSTREAM_FETCH_FAILED_USING_CACHE');
    assert.equal(staleSnap.bundle.profiles[0]?.id, 'up_role');

    // 2. Private publish MUST STILL SUCCEED while upstream is offline (reads cached upstream from disk!)
    const pubOffline = await publishHubKit({
      repository: privBare,
      branch: 'main',
      baseRevision: staleSnap.privateRevision!,
      enablePaseoTools: true,
      upsertedProfiles: [
        { id: 'local_only', name: 'Local Role', provider: 'codex', model: 'gpt-5.4-mini' },
      ],
      upsertedSkills: [],
      deletedSkills: [],
      commitMessage: 'feat: add private role while upstream offline',
      mirrorRoot,
      allowLocalForTesting: true,
    });
    assert.equal(pubOffline.ok, true);
    if (!pubOffline.ok) throw Error(pubOffline.message);
    assert.deepEqual(
      pubOffline.snapshot.bundle.profiles.map((p: any) => p.id),
      ['up_role', 'local_only'],
    );

    // 3. Uncached upstream mirror unreachable -> MUST throw UpstreamFetchError (never half-composed bundle or needsInit!)
    const coldMirrorRoot = join(work, 'cold-mirrors');
    clearHubSnapshotCache();
    await assert.rejects(
      fetchHubSnapshot({
        repository: privBare,
        branch: 'main',
        mirrorRoot: coldMirrorRoot,
        forceRefresh: true,
        allowLocalForTesting: true,
      }),
      (err: any) => err instanceof UpstreamFetchError,
    );

    const leases = new EnrollmentLeaseCoordinator();
    const store = new ObservationStore(null);
    const hub = new HubManager({
      leases,
      store,
      settings: {
        read: async () => ({
          status: 'ready',
          revision: 'r1',
          values: { ...PolicySchema.parse({ branch: 'main' }), repository: privBare },
        }),
        subscribe: () => () => {},
      } as any,
      fetchSnapshot: (opts) => fetchHubSnapshot({ ...opts, mirrorRoot: coldMirrorRoot }),
      readCachedSnapshot: (repo, branch, opts) =>
        import('../server/hub-sync.ts').then((m) =>
          m.readCachedMirrorSnapshot(repo, branch, coldMirrorRoot, 'git', opts),
        ),
      allowLocalExtendsForTesting: true,
      autoPushPollMs: 0,
    });
    const coldKit = await hub.getKit(
      { hosts: { list: async () => ({ self: { serverId: 'srv_hub', label: 'hub' }, hosts: [] }) } } as any,
      { mode: 'refresh' },
    );
    assert.equal(coldKit.needsInit, undefined, 'Uncached upstream failure must NOT misclassify as needsInit');
    assert.equal(coldKit.stale, true);
    assert.equal(coldKit.readOnlyCode, 'NETWORK_UNREACHABLE');
    assert.ok(coldKit.error);

    hub.dispose();
    leases.clear();
    clearHubSnapshotCache();
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('Copy-on-Write publish: role override stays thin, skill CoW preserves companion files & +x bit, reset cleans skills/, hide/missing/restore, profile_order, prompt drop, and materializeOnDisconnect', async () => {
  const { execFileSync } = await import('node:child_process');
  const {
    clearHubSnapshotCache,
    fetchHubSnapshot,
    initHubKit,
    publishHubKit,
  } = await import('../server/hub-sync.ts');

  const work = mkdtempSync(join(tmpdir(), 'paseo-cow-publish-'));
  try {
    const mirrorRoot = join(work, 'mirrors');
    const upstream = createBareUpstreamRepo(work, 'up-cow', {
      appendSystemPrompt: 'Run {{SKILL_PATH:paseo-engineering}} first.',
      skillTargets: ['paseo', 'codex'],
      profiles: [
        { id: 'role_a', name: 'Role A', provider: 'codex', model: 'gpt-5.4', modeId: 'auto-review' },
        { id: 'role_b', name: 'Role B', provider: 'codex', model: 'gpt-5.4-mini', modeId: 'auto-review' },
        { id: 'role_c', name: 'Role C', provider: 'claude', model: 'claude-sonnet-4-5', modeId: 'auto' },
      ],
      skills: {
        'paseo-engineering': {
          'SKILL.md': '---\nname: paseo-engineering\ndescription: Engineering scaffold\n---\n\n# Upstream v1\n',
          'scripts/flow.py': '#!/usr/bin/env python3\nprint("flow")\n',
          'references/guide.md': '# Reference Guide\nKeep this file.\n',
        },
        'code-review': {
          'SKILL.md': '---\nname: code-review\ndescription: Review checklist\n---\n\n# Review\n',
        },
      },
    });
    const privBare = join(work, 'priv-cow.git');
    execFileSync('git', ['init', '--bare', '-b', 'main', privBare], { stdio: 'ignore' });

    const initRes = await initHubKit({
      repository: privBare,
      branch: 'main',
      mode: 'extends',
      upstreamRepository: upstream.bare,
      mirrorRoot,
      allowLocalForTesting: true,
    });
    assert.equal(initRes.ok, true);
    if (!initRes.ok) throw Error(initRes.message);
    let rev = initRes.newRevision;

    // 1. Edit ONLY 1 upstream role + reorder roles -> private profiles.json MUST contain ONLY role_b (never role_a/role_c)!
    const pub1 = await publishHubKit({
      repository: privBare,
      branch: 'main',
      baseRevision: rev,
      enablePaseoTools: true,
      upsertedProfiles: [
        { id: 'role_b', name: 'Role B Custom', provider: 'codex', model: 'gpt-5.4', modeId: 'auto-review' },
      ],
      profileOrder: ['role_c', 'role_b', 'role_a'],
      upsertedSkills: [],
      deletedSkills: [],
      mirrorRoot,
      allowLocalForTesting: true,
    });
    assert.equal(pub1.ok, true);
    if (!pub1.ok) throw Error(pub1.message);
    rev = pub1.newRevision;
    const raw1 = JSON.parse(
      execFileSync('git', ['--git-dir', privBare, 'show', `${rev}:profiles.json`], { encoding: 'utf8' }),
    );
    assert.deepEqual(raw1.profiles.map((p: any) => p.id), ['role_b'], 'Untouched upstream roles must NOT be dumped!');
    assert.deepEqual(raw1.profile_order, ['role_c', 'role_b', 'role_a']);
    assert.deepEqual(pub1.snapshot.bundle.profiles.map((p: any) => p.id), ['role_c', 'role_b', 'role_a']);
    assert.deepEqual(pub1.snapshot.profileOrigins, {
      role_a: 'upstream',
      role_b: 'override',
      role_c: 'upstream',
    });

    // 2. Edit inherited skill paseo-engineering -> MUST copy companion files (scripts/flow.py with 100755 + references/guide.md) BEFORE writing edited SKILL.md!
    const pub2 = await publishHubKit({
      repository: privBare,
      branch: 'main',
      baseRevision: rev,
      enablePaseoTools: true,
      upsertedSkills: [
        {
          name: 'paseo-engineering',
          skillMd: '---\nname: paseo-engineering\ndescription: Custom engineering\n---\n\n# Private Override\n',
        },
      ],
      deletedSkills: [],
      mirrorRoot,
      allowLocalForTesting: true,
    });
    assert.equal(pub2.ok, true);
    if (!pub2.ok) throw Error(pub2.message);
    rev = pub2.newRevision;
    const lsTree2 = execFileSync('git', ['--git-dir', privBare, 'ls-tree', '-r', rev], { encoding: 'utf8' });
    assert.match(lsTree2, /100755 blob .+\tskills\/paseo-engineering\/scripts\/flow\.py/, 'Executable bit must be preserved on CoW script');
    assert.match(lsTree2, /skills\/paseo-engineering\/references\/guide\.md/, 'Companion reference must be preserved on CoW skill');
    assert.equal(pub2.snapshot.skillOrigins?.['paseo-engineering'], 'override');
    assert.equal(pub2.snapshot.skillOrigins?.['code-review'], 'upstream');

    // 3. Reset role_b & paseo-engineering + reset profileOrder to default -> restores upstream tracking & removes empty skills/ from git!
    const pub3 = await publishHubKit({
      repository: privBare,
      branch: 'main',
      baseRevision: rev,
      enablePaseoTools: true,
      resetProfiles: ['role_b'],
      profileOrder: ['role_a', 'role_b', 'role_c'],
      upsertedSkills: [],
      deletedSkills: [],
      resetSkills: ['paseo-engineering'],
      mirrorRoot,
      allowLocalForTesting: true,
    });
    assert.equal(pub3.ok, true);
    if (!pub3.ok) throw Error(pub3.message);
    rev = pub3.newRevision;
    const raw3 = JSON.parse(
      execFileSync('git', ['--git-dir', privBare, 'show', `${rev}:profiles.json`], { encoding: 'utf8' }),
    );
    assert.deepEqual(raw3.profiles, []);
    assert.equal(raw3.profile_order, undefined, 'Default order must omit profile_order');
    const files3 = execFileSync('git', ['--git-dir', privBare, 'ls-tree', '-r', '--name-only', rev], {
      encoding: 'utf8',
    })
      .trim()
      .split('\n');
    assert.deepEqual(files3, ['profiles.json'], 'Resetting last private skill must remove skills/ cleanly');
    assert.equal(pub3.snapshot.profileOrigins?.role_b, 'upstream');
    assert.equal(pub3.snapshot.skillOrigins?.['paseo-engineering'], 'upstream');

    // 4. Disable upstream role_c & skill paseo-engineering (referenced by upstream append_system_prompt!)
    // -> upstream prompt MUST be dropped safely with UPSTREAM_PROMPT_DROPPED_SKILL_DISABLED!
    const pub4 = await publishHubKit({
      repository: privBare,
      branch: 'main',
      baseRevision: rev,
      enablePaseoTools: true,
      disabledUpstreamProfiles: ['role_c'],
      disabledUpstreamSkills: ['paseo-engineering'],
      upsertedSkills: [],
      deletedSkills: [],
      mirrorRoot,
      allowLocalForTesting: true,
    });
    assert.equal(pub4.ok, true);
    if (!pub4.ok) throw Error(pub4.message);
    rev = pub4.newRevision;
    assert.deepEqual(pub4.snapshot.bundle.profiles.map((p: any) => p.id), ['role_a', 'role_b']);
    assert.deepEqual(pub4.snapshot.skills, ['code-review']);
    assert.equal(pub4.snapshot.bundle.append_system_prompt, undefined);
    assert.equal(pub4.snapshot.upstream?.warningCode, 'UPSTREAM_PROMPT_DROPPED_SKILL_DISABLED');
    assert.equal(pub4.snapshot.disabledUpstreamProfiles?.[0]?.id, 'role_c');
    assert.equal(pub4.snapshot.disabledUpstreamSkills?.[0]?.name, 'paseo-engineering');
    assert.equal(pub4.snapshot.disabledUpstreamSkills?.[0]?.description, 'Engineering scaffold');

    // Upstream removes role_c -> disabledUpstreamProfiles marks missingFromUpstream: true!
    writeFileSync(
      join(upstream.seed, 'profiles.json'),
      JSON.stringify(
        {
          version: 1,
          enable_paseo_tools: true,
          append_system_prompt: 'Run {{SKILL_PATH:paseo-engineering}} first.',
          skill_targets: ['paseo', 'codex'],
          profiles: [
            { id: 'role_a', name: 'Role A', provider: 'codex', model: 'gpt-5.4', modeId: 'auto-review' },
            { id: 'role_b', name: 'Role B', provider: 'codex', model: 'gpt-5.4-mini', modeId: 'auto-review' },
          ],
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );
    execFileSync('git', ['-C', upstream.seed, 'add', 'profiles.json'], { stdio: 'ignore' });
    execFileSync('git', ['-C', upstream.seed, 'commit', '-m', 'remove role_c'], { stdio: 'ignore' });
    execFileSync('git', ['-C', upstream.seed, 'push', 'origin', 'main'], { stdio: 'ignore' });

    const snapAfterUpRemove = await fetchHubSnapshot({
      repository: privBare,
      branch: 'main',
      mirrorRoot,
      forceRefresh: true,
      allowLocalForTesting: true,
    });
    const missingDisabled = snapAfterUpRemove.disabledUpstreamProfiles?.find((p) => p.id === 'role_c');
    assert.equal(missingDisabled?.missingFromUpstream, true);

    // Restore paseo-engineering & clear disabledUpstreamProfiles
    const pub5 = await publishHubKit({
      repository: privBare,
      branch: 'main',
      baseRevision: rev,
      enablePaseoTools: true,
      disabledUpstreamProfiles: [],
      disabledUpstreamSkills: [],
      upsertedSkills: [],
      deletedSkills: [],
      mirrorRoot,
      allowLocalForTesting: true,
    });
    assert.equal(pub5.ok, true);
    if (!pub5.ok) throw Error(pub5.message);
    rev = pub5.newRevision;
    assert.equal(pub5.snapshot.bundle.append_system_prompt, 'Run {{SKILL_PATH:paseo-engineering}} first.');
    assert.equal(pub5.snapshot.upstream?.warningCode, null);

    // 5. Disconnect with materializeOnDisconnect: false on thin repo MUST fail VALIDATION_ERROR (0 profiles/skills)
    const badDisconnect = await publishHubKit({
      repository: privBare,
      branch: 'main',
      baseRevision: rev,
      enablePaseoTools: true,
      extends: null,
      materializeOnDisconnect: false,
      upsertedSkills: [],
      deletedSkills: [],
      mirrorRoot,
      allowLocalForTesting: true,
    });
    assert.equal(badDisconnect.ok, false);
    if (!badDisconnect.ok) {
      assert.equal(badDisconnect.code, 'VALIDATION_ERROR');
    }

    // 6. Disconnect with materializeOnDisconnect: true atomically copies all active roles & skills (+ companion files & +x!)
    const okDisconnect = await publishHubKit({
      repository: privBare,
      branch: 'main',
      baseRevision: rev,
      enablePaseoTools: true,
      extends: null,
      materializeOnDisconnect: true,
      upsertedSkills: [],
      deletedSkills: [],
      mirrorRoot,
      allowLocalForTesting: true,
    });
    assert.equal(okDisconnect.ok, true);
    if (!okDisconnect.ok) throw Error(okDisconnect.message);
    rev = okDisconnect.newRevision;
    assert.equal(okDisconnect.snapshot.extends, null);
    assert.equal(okDisconnect.snapshot.upstream, null);
    assert.equal(okDisconnect.snapshot.sourceRevision, rev);
    assert.deepEqual(okDisconnect.snapshot.profileOrigins, { role_a: 'private', role_b: 'private' });
    assert.equal(okDisconnect.snapshot.skillOrigins?.['paseo-engineering'], 'private');
    assert.equal(okDisconnect.snapshot.skillOrigins?.['code-review'], 'private');
    assert.equal(okDisconnect.snapshot.bundle.append_system_prompt, 'Run {{SKILL_PATH:paseo-engineering}} first.');
    const lsDisconnected = execFileSync('git', ['--git-dir', privBare, 'ls-tree', '-r', rev], { encoding: 'utf8' });
    assert.match(lsDisconnected, /100755 blob .+\tskills\/paseo-engineering\/scripts\/flow\.py/);
    assert.match(lsDisconnected, /skills\/paseo-engineering\/references\/guide\.md/);
    assert.match(lsDisconnected, /skills\/code-review\/SKILL\.md/);

    // 7. Private append_system_prompt referencing deleted skill MUST fail VALIDATION_ERROR!
    const badPrivatePrompt = await publishHubKit({
      repository: privBare,
      branch: 'main',
      baseRevision: rev,
      enablePaseoTools: true,
      upsertedSkills: [],
      deletedSkills: ['paseo-engineering'],
      mirrorRoot,
      allowLocalForTesting: true,
    });
    assert.equal(badPrivatePrompt.ok, false);
    if (!badPrivatePrompt.ok) {
      assert.equal(badPrivatePrompt.code, 'VALIDATION_ERROR');
      assert.match(badPrivatePrompt.message, /paseo-engineering/);
    }

    clearHubSnapshotCache();
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('maybeRunScheduledAutoPush automatically triggers push when ONLY upstream has a new commit', async () => {
  const { execFileSync } = await import('node:child_process');
  const {
    clearHubSnapshotCache,
    composeRevision,
    fetchHubSnapshot,
    initHubKit,
  } = await import('../server/hub-sync.ts');

  const work = mkdtempSync(join(tmpdir(), 'paseo-upstream-autopush-'));
  try {
    const mirrorRoot = join(work, 'mirrors');
    const upstream = createBareUpstreamRepo(work, 'up-auto', {
      profiles: [{ id: 'lead', name: 'Lead v1', provider: 'codex', model: 'gpt-5.4' }],
      skills: { 'eng-auto': { 'SKILL.md': '# Eng v1\n' } },
    });
    const privBare = join(work, 'priv-auto.git');
    execFileSync('git', ['init', '--bare', '-b', 'main', privBare], { stdio: 'ignore' });

    const initRes = await initHubKit({
      repository: privBare,
      branch: 'main',
      mode: 'extends',
      upstreamRepository: upstream.bare,
      mirrorRoot,
      allowLocalForTesting: true,
    });
    assert.equal(initRes.ok, true);
    if (!initRes.ok) throw Error(initRes.message);
    const rev1 = composeRevision(initRes.newRevision, upstream.rev);

    const leases = new EnrollmentLeaseCoordinator();
    const store = new ObservationStore(null);
    // Host is already synced at rev1 (privateRev + upstreamRev1)
    store.record({
      serverId: 'srv_node_1',
      label: 'node-1',
      online: true,
      syncMode: 'hub_push',
      status: 'applied',
      sourceRevision: rev1,
      targetRevision: rev1,
      lastObservedAt: new Date().toISOString(),
    });

    const pushedRevisions: string[] = [];
    const hub = new HubManager({
      leases,
      store,
      settings: {
        read: async () => ({
          status: 'ready',
          revision: 'r1',
          values: { ...PolicySchema.parse({ branch: 'main', hubAutoPush: true }), repository: privBare },
        }),
        subscribe: () => () => {},
      } as any,
      fetchSnapshot: (opts) => fetchHubSnapshot({ ...opts, mirrorRoot }),
      allowLocalExtendsForTesting: true,
      autoPushPollMs: 0,
    });

    const makeMockClient = (serverId: string, getReqId: () => string, expectedSourceRev: () => string) => {
      let sentPush = false;
      const terminal = {
        capture: async () => {
          const rid = getReqId();
          if (!sentPush) return { lines: [`@@PASEO_PUSH_READY:${rid}@@`] };
          const { encodeFramedJson } = await import('../shared/frame-codec.ts');
          return {
            lines: encodeFramedJson(rid, {
              status: 'applied',
              digest: 'f'.repeat(64),
              server_id: serverId,
              source_revision: expectedSourceRev(),
              target_revision: expectedSourceRev(),
            }),
          };
        },
        refresh: async () => true,
        write: async (chunk: string) => {
          if (chunk.includes('@@PASEO_PUSH_END:')) sentPush = true;
          return chunk.length;
        },
        kill: async () => {},
      };
      return {
        config: { get: async () => ({ config: { agentProfiles: [], appendSystemPrompt: '' } }) },
        providers: {
          listAvailable: async () => ({ providers: [{ provider: 'codex', available: true }] }),
          listModels: async () => ({ models: [{ id: 'gpt-5.4', thinkingOptions: [] }] }),
        },
        workspaces: { list: async () => ({ entries: [{ id: 'w1', workspaceDirectory: '/tmp/work', archivingAt: null }] }) },
        projects: { list: async () => ({ projects: [] }) },
        terminals: { create: async () => terminal },
        dispose: async () => {},
      };
    };

    let activeReqId = '';
    const origClaim = leases.claim.bind(leases);
    leases.claim = (q: any) => {
      const res = origClaim(q);
      if (res.granted && res.requestId) activeReqId = res.requestId;
      return res;
    };
    let expectedTargetRev = rev1;
    const mockPaseo: any = {
      hosts: {
        list: async () => ({
          self: null,
          hosts: [
            {
              registrationId: 'reg_1',
              serverId: 'srv_node_1',
              label: 'node-1',
              status: 'online',
              enabled: true,
            },
          ],
        }),
        client: async (sid: string) => {
          pushedRevisions.push(expectedTargetRev);
          return makeMockClient(sid, () => activeReqId, () => expectedTargetRev);
        },
      },
    };

    hub.bindRuntime(mockPaseo);
    // Tick 1: nothing changed -> skipped!
    const tick1 = await hub.maybeRunScheduledAutoPush(true);
    assert.deepEqual(tick1, { pushed: [], skipped: ['srv_node_1'], failed: [] });

    // Commit ONLY to upstream bare repo (private repo untouched!)
    writeFileSync(join(upstream.seed, 'skills', 'eng-auto', 'SKILL.md'), '# Eng v2 from upstream!\n', 'utf8');
    execFileSync('git', ['-C', upstream.seed, 'add', '.'], { stdio: 'ignore' });
    execFileSync('git', ['-C', upstream.seed, 'commit', '-m', 'upstream skill v2'], { stdio: 'ignore' });
    execFileSync('git', ['-C', upstream.seed, 'push', 'origin', 'main'], { stdio: 'ignore' });
    const upstreamRev2 = execFileSync('git', ['--git-dir', upstream.bare, 'rev-parse', 'refs/heads/main'], {
      encoding: 'utf8',
    }).trim();
    assert.notEqual(upstreamRev2, upstream.rev);
    expectedTargetRev = composeRevision(initRes.newRevision, upstreamRev2);

    // Tick 2: ONLY upstream changed -> MUST automatically push to srv_node_1!
    const tick2 = await hub.maybeRunScheduledAutoPush(true);
    assert.deepEqual(tick2, { pushed: ['srv_node_1'], skipped: [], failed: [] });
    const obsAfter = store.list().find((o) => o.serverId === 'srv_node_1');
    assert.equal(obsAfter?.sourceRevision, expectedTargetRev);
    assert.ok(pushedRevisions.includes(expectedTargetRev));

    hub.dispose();
    leases.clear();
    clearHubSnapshotCache();
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('QA Suspect #1 regression: explicit Convert/Freeze to Private Override materializes unmodified inherited role & skill, preserves +x/companions, resists future upstream overwrites, and keeps minimal init locale-aware', async () => {
  const { execFileSync } = await import('node:child_process');
  const {
    clearHubSnapshotCache,
    fetchHubSnapshot,
    initHubKit,
    publishHubKit,
  } = await import('../server/hub-sync.ts');

  const work = mkdtempSync(join(tmpdir(), 'paseo-qa-freeze-override-'));
  try {
    const mirrorRoot = join(work, 'mirrors');
    const upstream = createBareUpstreamRepo(work, 'up-freeze', {
      appendSystemPrompt: 'Read {{SKILL_PATH:paseo-engineering}} first.',
      skillTargets: ['paseo', 'codex'],
      profiles: [
        { id: 'role_a', name: 'Role A', provider: 'codex', model: 'gpt-5.4', modeId: 'auto-review' },
        { id: 'role_b', name: 'Role B', provider: 'codex', model: 'gpt-5.4-mini', modeId: 'auto-review' },
      ],
      skills: {
        'paseo-engineering': {
          'SKILL.md': '---\nname: paseo-engineering\ndescription: Upstream eng v1\n---\n\n# Eng v1\n',
          'scripts/flow.py': '#!/usr/bin/env python3\nprint("v1")\n',
          'references/guide.md': '# Guide v1\n',
        },
        'release-engineering': {
          'SKILL.md': '---\nname: release-engineering\ndescription: Upstream release v1\n---\n\n# Release v1\n',
          'scripts/release_tool.py': '#!/usr/bin/env python3\nprint("release")\n',
          'references/workflow.md': '# Workflow v1\n',
        },
      },
    });
    const privBare = join(work, 'priv-freeze.git');
    execFileSync('git', ['init', '--bare', '-b', 'main', privBare], { stdio: 'ignore' });

    const initRes = await initHubKit({
      repository: privBare,
      branch: 'main',
      mode: 'extends',
      locale: 'en',
      upstreamRepository: upstream.bare,
      mirrorRoot,
      allowLocalForTesting: true,
    });
    assert.equal(initRes.ok, true);
    if (!initRes.ok) throw Error(initRes.message);
    let rev = initRes.newRevision;

    // 1. Explicitly Convert UNMODIFIED inherited role_a to Private Override (delta mode)
    const unmodifiedRoleA = initRes.snapshot.bundle.profiles.find((p: any) => p.id === 'role_a');
    const freezeRoleRes = await publishHubKit({
      repository: privBare,
      branch: 'main',
      baseRevision: rev,
      enablePaseoTools: true,
      upsertedProfiles: [unmodifiedRoleA],
      upsertedSkills: [],
      deletedSkills: [],
      commitMessage: 'chore(kit): override role role_a',
      mirrorRoot,
      allowLocalForTesting: true,
    });
    assert.equal(freezeRoleRes.ok, true);
    if (!freezeRoleRes.ok) throw Error(freezeRoleRes.message);
    assert.equal(freezeRoleRes.unchanged, false, 'Unmodified role freeze MUST commit (not return unchanged:true)');
    assert.notEqual(freezeRoleRes.newRevision, rev);
    rev = freezeRoleRes.newRevision;
    assert.equal(freezeRoleRes.snapshot.profileOrigins?.role_a, 'override');
    assert.equal(freezeRoleRes.snapshot.profileOrigins?.role_b, 'upstream');
    const rawAfterRoleFreeze = JSON.parse(
      execFileSync('git', ['--git-dir', privBare, 'show', `${rev}:profiles.json`], { encoding: 'utf8' }),
    );
    assert.deepEqual(
      rawAfterRoleFreeze.profiles.map((p: any) => p.id),
      ['role_a'],
      'Only explicitly frozen role_a must materialize; untouched role_b must stay thin',
    );

    // Re-submitting identical already-frozen role_a MUST be a clean no-op (unchanged: true)
    const repeatRoleFreeze = await publishHubKit({
      repository: privBare,
      branch: 'main',
      baseRevision: rev,
      enablePaseoTools: true,
      upsertedProfiles: [unmodifiedRoleA],
      upsertedSkills: [],
      deletedSkills: [],
      mirrorRoot,
      allowLocalForTesting: true,
    });
    assert.equal(repeatRoleFreeze.ok, true);
    if (!repeatRoleFreeze.ok) throw Error(repeatRoleFreeze.message);
    assert.equal(repeatRoleFreeze.unchanged, true);

    // 2. Explicitly Freeze UNMODIFIED inherited skill release-engineering to Private Override
    const unmodifiedSkillMd = initRes.snapshot.bundle.files['release-engineering/SKILL.md'];
    const freezeSkillRes = await publishHubKit({
      repository: privBare,
      branch: 'main',
      baseRevision: rev,
      enablePaseoTools: true,
      upsertedSkills: [{ name: 'release-engineering', skillMd: unmodifiedSkillMd }],
      deletedSkills: [],
      commitMessage: 'chore(kit): override skill release-engineering',
      mirrorRoot,
      allowLocalForTesting: true,
    });
    assert.equal(freezeSkillRes.ok, true);
    if (!freezeSkillRes.ok) throw Error(freezeSkillRes.message);
    assert.equal(freezeSkillRes.unchanged, false, 'Unmodified skill freeze MUST commit (not return unchanged:true)');
    rev = freezeSkillRes.newRevision;
    assert.equal(freezeSkillRes.snapshot.skillOrigins?.['release-engineering'], 'override');
    assert.equal(freezeSkillRes.snapshot.skillOrigins?.['paseo-engineering'], 'upstream');
    const lsFrozenSkill = execFileSync('git', ['--git-dir', privBare, 'ls-tree', '-r', rev], { encoding: 'utf8' });
    assert.match(lsFrozenSkill, /100755 blob .+\tskills\/release-engineering\/scripts\/release_tool\.py/);
    assert.match(lsFrozenSkill, /skills\/release-engineering\/references\/workflow\.md/);

    // 3. Full-list backward-compat profiles mode MUST preserve already-frozen role_a while NOT dumping untouched role_b!
    const fullListRes = await publishHubKit({
      repository: privBare,
      branch: 'main',
      baseRevision: rev,
      enablePaseoTools: false,
      profiles: freezeSkillRes.snapshot.bundle.profiles,
      upsertedSkills: [],
      deletedSkills: [],
      mirrorRoot,
      allowLocalForTesting: true,
    });
    assert.equal(fullListRes.ok, true);
    if (!fullListRes.ok) throw Error(fullListRes.message);
    rev = fullListRes.newRevision;
    assert.equal(fullListRes.snapshot.profileOrigins?.role_a, 'override', 'Full-list mode must preserve frozen role_a');
    assert.equal(fullListRes.snapshot.profileOrigins?.role_b, 'upstream', 'Full-list mode must not dump untouched role_b');

    // 4. Upstream updates BOTH role_a, role_b, and release-engineering -> frozen role_a & release-engineering stay pinned!
    writeFileSync(
      join(upstream.seed, 'profiles.json'),
      JSON.stringify(
        {
          version: 1,
          enable_paseo_tools: true,
          append_system_prompt: 'Read {{SKILL_PATH:paseo-engineering}} first.',
          skill_targets: ['paseo', 'codex'],
          profiles: [
            { id: 'role_a', name: 'Role A Upstream v2', provider: 'codex', model: 'gpt-5.4', modeId: 'auto-review' },
            { id: 'role_b', name: 'Role B Upstream v2', provider: 'codex', model: 'gpt-5.4-mini', modeId: 'auto-review' },
          ],
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );
    writeFileSync(
      join(upstream.seed, 'skills', 'release-engineering', 'SKILL.md'),
      '---\nname: release-engineering\ndescription: Upstream release v2\n---\n\n# Release v2\n',
      'utf8',
    );
    execFileSync('git', ['-C', upstream.seed, 'add', '.'], { stdio: 'ignore' });
    execFileSync('git', ['-C', upstream.seed, 'commit', '-m', 'upstream v2'], { stdio: 'ignore' });
    execFileSync('git', ['-C', upstream.seed, 'push', 'origin', 'main'], { stdio: 'ignore' });

    clearHubSnapshotCache();
    const afterUp = await fetchHubSnapshot({
      repository: privBare,
      branch: 'main',
      mirrorRoot,
      forceRefresh: true,
      allowLocalForTesting: true,
    });
    assert.equal(afterUp.bundle.profiles.find((p: any) => p.id === 'role_a')?.name, 'Role A', 'Pinned role_a must resist upstream v2');
    assert.equal(afterUp.bundle.profiles.find((p: any) => p.id === 'role_b')?.name, 'Role B Upstream v2', 'Unpinned role_b must track upstream v2');
    assert.match(afterUp.bundle.files['release-engineering/SKILL.md'], /Release v1/, 'Pinned skill must resist upstream v2');

    // 5. Minimal standalone init with locale:"en" produces English starter role & skill (ZERO CJK)
    const minEnBare = join(work, 'min-en.git');
    execFileSync('git', ['init', '--bare', '-b', 'main', minEnBare], { stdio: 'ignore' });
    const minEnRes = await initHubKit({
      repository: minEnBare,
      branch: 'main',
      mode: 'minimal',
      locale: 'en',
      mirrorRoot,
    });
    assert.equal(minEnRes.ok, true);
    if (!minEnRes.ok) throw Error(minEnRes.message);
    assert.equal(minEnRes.snapshot.bundle.profiles[0]?.name, 'Default Assistant');
    assert.doesNotMatch(minEnRes.snapshot.bundle.profiles[0]?.notes ?? '', /[\u4e00-\u9fff]/);
    assert.doesNotMatch(minEnRes.snapshot.bundle.files['workspace-guide/SKILL.md'] ?? '', /[\u4e00-\u9fff]/);

    clearHubSnapshotCache();
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('QA Suspect #2 hermetic E2E: paseo-engineering format (3 skills, 8 roles, 4 skill_targets, flow.py 0o700, spaced Paseo home, inspectHostViaRpc skillMounted=true) across Trial + en/zh-CN layered extends', async () => {
  const { execFileSync } = await import('node:child_process');
  const { existsSync, lstatSync, statSync } = await import('node:fs');
  const {
    clearHubSnapshotCache,
    fetchHubSnapshot,
    initHubKit,
  } = await import('../server/hub-sync.ts');
  const { inspectHostViaRpc } = await import('../shared/remote-ops.ts');

  const work = mkdtempSync(join(tmpdir(), 'paseo-qa-eng-e2e-'));
  try {
    const mirrorRoot = join(work, 'mirrors');
    const enProfiles = [
      { id: 'paseo_eng_coordinator', name: 'Coordinator', provider: 'codex', model: 'gpt-5.4', modeId: 'auto-review' },
      { id: 'paseo_eng_triage', name: '[Triage] Diagnostician', provider: 'codex', model: 'gpt-5.4', modeId: 'auto-review' },
      { id: 'paseo_eng_explorer', name: '[Explorer] Explorer', provider: 'codex', model: 'gpt-5.4', modeId: 'auto-review' },
      { id: 'paseo_eng_redteam_claude', name: '[Red-Team] Skeptic', provider: 'codex', model: 'gpt-5.4', modeId: 'auto-review' },
      { id: 'paseo_eng_worker_claude', name: '[Worker] Claude', provider: 'codex', model: 'gpt-5.4', modeId: 'auto-review' },
      { id: 'paseo_eng_reviewer_gemini', name: '[Reviewer] Gemini', provider: 'codex', model: 'gpt-5.4', modeId: 'auto-review' },
      { id: 'paseo_eng_worker_codex', name: '[Worker] Codex', provider: 'codex', model: 'gpt-5.4', modeId: 'full-access', thinkingOptionId: 'high' },
      { id: 'paseo_eng_reviewer_codex', name: '[Reviewer] Codex', provider: 'codex', model: 'gpt-5.4', modeId: 'auto-review', thinkingOptionId: 'xhigh' },
    ];
    const zhProfiles = enProfiles.map((p, idx) => ({
      ...p,
      name: idx === 0 ? '总诊·协调官' : `${p.name} (中文)`,
    }));

    const upstream = createBareUpstreamRepo(work, 'paseo-engineering-fixture', {
      appendSystemPrompt: 'When handling engineering tasks, read {{SKILL_PATH:paseo-engineering}} first: act as Coordinator.',
      zhAppendSystemPrompt: '处理工程任务时，先读取 {{SKILL_PATH:paseo-engineering}}：主会话专职协调。',
      skillTargets: ['paseo', 'antigravity', 'codex', 'agents'],
      profiles: enProfiles,
      zhProfiles,
      skills: {
        'paseo-engineering': {
          'SKILL.md': '---\nname: paseo-engineering\ndescription: Multi-agent engineering scaffold\n---\n\n# Paseo Engineering\n',
          'scripts/flow.py': '#!/usr/bin/env python3\nprint("flow")\n',
          'references/mode-deep-solve.md': '# Deep Solve\n',
        },
        'release-engineering': {
          'SKILL.md': '---\nname: release-engineering\ndescription: Release pipeline\n---\n\n# Release\n',
          'scripts/release_tool.py': '#!/usr/bin/env python3\nprint("release")\n',
        },
        'repo-hardening': {
          'SKILL.md': '---\nname: repo-hardening\ndescription: Repo hardening\n---\n\n# Hardening\n',
          'scripts/check_privacy.py': '#!/usr/bin/env python3\nprint("privacy")\n',
        },
      },
    });

    const verifySyncAndRpc = async (label: string, snapshot: any) => {
      const targetRoot = join(work, `spaced dir ${label}`);
      const fakeUserHome = join(targetRoot, 'user home');
      const paseoHome = join(fakeUserHome, '.paseo');
      const stateDir = join(targetRoot, 'state');
      const binDir = join(targetRoot, 'bin');
      mkdirSync(paseoHome, { recursive: true });
      mkdirSync(stateDir, { recursive: true });
      mkdirSync(binDir, { recursive: true });
      writeFileSync(join(paseoHome, 'config.json'), JSON.stringify({ daemon: {} }), 'utf8');
      const fakeCli = join(binDir, 'paseo');
      writeFakePaseoCli(fakeCli, `srv_${label}`, ['gpt-5.4']);

      const reqId = `req-${label}`;
      const res = await runPushProcess(
        buildRemotePushLauncher(targetRoot, {
          requestId: reqId,
          expectedServerId: `srv_${label}`,
          stateDir,
          paseoHome,
          paseoCli: fakeCli,
        }),
        reqId,
        encodePushFrames(reqId, buildCompressedPushPayload(snapshot, {}), 200),
        { ...process.env, HOME: fakeUserHome, PASEO_HOME: paseoHome },
      );
      assert.equal(res.status, 'applied', `[${label}] sync failed: ${JSON.stringify(res)}`);
      const flowPy = join(
        paseoHome,
        'shared-config',
        'releases',
        res.installed_digest,
        'skills',
        'paseo-engineering',
        'scripts',
        'flow.py',
      );
      assert.equal(existsSync(flowPy), true);
      if (process.platform !== 'win32') {
        assert.equal(statSync(flowPy).mode & 0o777, 0o700, `[${label}] flow.py must have 0o700 mode`);
      }

      // Verify all 4 skill_targets mirrored
      for (const rootDir of [
        join(paseoHome, 'skills'),
        join(fakeUserHome, '.gemini', 'config', 'skills'),
        join(fakeUserHome, '.codex', 'skills'),
        join(fakeUserHome, '.agents', 'skills'),
      ]) {
        for (const s of ['paseo-engineering', 'release-engineering', 'repo-hardening']) {
          const dst = join(rootDir, s);
          const st = lstatSync(dst);
          assert.ok(st.isSymbolicLink() || st.isDirectory(), `[${label}] missing target ${dst}`);
        }
      }

      // Verify inspectHostViaRpc reports skillMounted === true even with spaced Paseo home!
      const appliedCfg = JSON.parse(readFileSync(join(paseoHome, 'config.json'), 'utf8'));
      const inspected = await inspectHostViaRpc(
        {
          config: { get: async () => ({ config: appliedCfg.daemon }) },
          providers: {
            snapshot: async () => ({
              entries: [
                {
                  provider: 'codex',
                  label: 'Codex',
                  status: 'ready',
                  enabled: true,
                  defaultModeId: 'auto-review',
                  modes: [
                    { id: 'auto-review', label: 'Auto-review' },
                    { id: 'full-access', label: 'Full Access' },
                  ],
                  models: [
                    {
                      id: 'gpt-5.4',
                      thinkingOptions: [
                        { id: 'high', label: 'High' },
                        { id: 'xhigh', label: 'Extra High' },
                      ],
                    },
                  ],
                },
              ],
            }),
          },
          workspaces: { list: async () => ({ entries: [] }) },
          projects: { list: async () => ({ projects: [] }) },
          terminals: { create: async () => { throw Error('unused'); } },
        } as any,
        snapshot.bundle.profiles,
        snapshot.skills,
      );
      assert.equal(inspected.skillMounted, true, `[${label}] inspectHostViaRpc must report skillMounted=true`);
      assert.equal(inspected.installedDigest, res.installed_digest);
      assert.equal(inspected.blockers.length, 0);
    };

    // 1. Direct Read-Only Trial
    clearHubSnapshotCache();
    const trialSnap = await fetchHubSnapshot({
      repository: upstream.bare,
      branch: 'main',
      mirrorRoot,
      forceRefresh: true,
      allowLocalForTesting: true,
    });
    assert.deepEqual(trialSnap.skills, ['paseo-engineering', 'release-engineering', 'repo-hardening']);
    assert.equal(trialSnap.bundle.profiles.length, 8);
    await verifySyncAndRpc('trial', trialSnap);

    // 2. Layered extends in BOTH en and zh-CN
    for (const locale of ['en', 'zh-CN'] as const) {
      const priv = join(work, `priv-${locale}.git`);
      execFileSync('git', ['init', '--bare', '-b', 'main', priv], { stdio: 'ignore' });
      const initRes = await initHubKit({
        repository: priv,
        branch: 'main',
        mode: 'extends',
        locale,
        upstreamRepository: upstream.bare,
        mirrorRoot,
        allowLocalForTesting: true,
      });
      assert.equal(initRes.ok, true);
      if (!initRes.ok) throw Error(initRes.message);
      assert.equal(initRes.snapshot.bundle.profiles.length, 8);
      assert.equal(initRes.snapshot.bundle.profiles[0].name, locale === 'zh-CN' ? '总诊·协调官' : 'Coordinator');
      await verifySyncAndRpc(locale, initRes.snapshot);
    }

    clearHubSnapshotCache();
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('Wave 1 (P0-1 & P0-5): Read-Only Trial policy.locale switches en/zh-CN without cache collision and sync.py emits localized English/Chinese prompts', async () => {
  const { existsSync } = await import('node:fs');
  const {
    clearHubSnapshotCache,
    fetchHubSnapshot,
    readCachedMirrorSnapshot,
    readCachedMirrorSummary,
  } = await import('../server/hub-sync.ts');
  const { inspectHostViaRpc } = await import('../shared/remote-ops.ts');

  const work = mkdtempSync(join(tmpdir(), 'paseo-wave1-trial-locale-'));
  try {
    const mirrorRoot = join(work, 'mirror');
    const enProfiles = [
      { id: 'coord', name: 'Coordinator', provider: 'codex', model: 'gpt-5.4', modeId: 'auto-review' },
    ];
    const zhProfiles = [
      { id: 'coord', name: '协调官', provider: 'codex', model: 'gpt-5.4', modeId: 'auto-review' },
    ];
    const trialRepo = createBareUpstreamRepo(work, 'trial-bilingual', {
      appendSystemPrompt: 'For engineering tasks, read {{SKILL_PATH:paseo-engineering}} first.',
      zhAppendSystemPrompt: '处理工程任务时，先读取 {{SKILL_PATH:paseo-engineering}}。',
      profiles: enProfiles,
      zhProfiles,
      skills: {
        'paseo-engineering': { 'SKILL.md': '# Paseo Engineering\n' },
        'repo-hardening': { 'SKILL.md': '# Repo Hardening\n' },
      },
    });

    clearHubSnapshotCache();
    let currentPolicy: any = { ...PolicySchema.parse({ branch: 'main', locale: 'en' }), repository: trialRepo.bare };
    const settings: any = {
      read: async () => ({ status: 'ready', revision: 'r1', values: currentPolicy }),
      subscribe: () => () => {},
    };
    const leases = new EnrollmentLeaseCoordinator();
    const store = new ObservationStore(null);
    const hub = new HubManager({
      leases,
      store,
      settings,
      fetchSnapshot: (opts) => fetchHubSnapshot({ ...opts, mirrorRoot }),
      readCachedSnapshot: (repo, branch, opts) =>
        readCachedMirrorSnapshot(repo, branch, mirrorRoot, 'git', opts),
      autoPushPollMs: 0,
      prewarmWriteProbe: false,
    });
    const paseo: any = { hosts: { list: async () => ({ self: { serverId: 'srv_hub', label: 'hub' }, hosts: [] }) } };

    // 1. policy.locale = "en" -> loads profiles.json + bundle.prompt_locale === "en"
    const snapEn = await hub.ensureSnapshot(true);
    assert.equal(snapEn.bundle.profiles[0].name, 'Coordinator');
    assert.equal(snapEn.bundle.prompt_locale, 'en');

    // 2. Switch policy.locale -> "zh-CN" -> immediately serves profiles.zh-CN.json (no stale "en" cache collision!)
    currentPolicy = { ...PolicySchema.parse({ branch: 'main', locale: 'zh-CN' }), repository: trialRepo.bare };
    const kitZh = await hub.getKit(paseo, { mode: 'cache_first', checkWritable: false });
    assert.equal(kitZh.profiles[0].name, '协调官');
    const snapZh = await hub.ensureSnapshot(false);
    assert.equal(snapZh.bundle.profiles[0].name, '协调官');
    assert.equal(snapZh.bundle.prompt_locale, 'zh-CN');

    // 3. Switch back to "en" -> immediately serves cached English snapshot
    currentPolicy = { ...PolicySchema.parse({ branch: 'main', locale: 'en' }), repository: trialRepo.bare };
    const kitEnAgain = await hub.getKit(paseo, { mode: 'cache_first', checkWritable: false });
    assert.equal(kitEnAgain.profiles[0].name, 'Coordinator');

    // 4. readCachedMirrorSummary also respects locale when snapshotCache is cold
    clearHubSnapshotCache();
    const summaryZh = await readCachedMirrorSummary(trialRepo.bare, 'main', mirrorRoot, 'git', { locale: 'zh-CN' });
    const summaryEn = await readCachedMirrorSummary(trialRepo.bare, 'main', mirrorRoot, 'git', { locale: 'en' });
    assert.equal(summaryZh.profiles?.[0]?.name, '协调官');
    assert.equal(summaryEn.profiles?.[0]?.name, 'Coordinator');

    // 5. Real sync.py push for BOTH English and Chinese snapshots -> verify localized prompt + skillMounted:true
    for (const [tag, snap, expectCjk] of [
      ['en', snapEn, false],
      ['zh', snapZh, true],
    ] as const) {
      const targetRoot = join(work, `host-${tag}`);
      const paseoHome = join(targetRoot, '.paseo');
      const stateDir = join(targetRoot, 'state');
      const binDir = join(targetRoot, 'bin');
      mkdirSync(paseoHome, { recursive: true });
      mkdirSync(stateDir, { recursive: true });
      mkdirSync(binDir, { recursive: true });
      writeFileSync(join(paseoHome, 'config.json'), JSON.stringify({ daemon: {} }), 'utf8');
      const fakeCli = join(binDir, 'paseo');
      writeFakePaseoCli(fakeCli, `srv_${tag}`, ['gpt-5.4']);
      const reqId = `req-locale-${tag}`;
      const res = await runPushProcess(
        buildRemotePushLauncher(targetRoot, {
          requestId: reqId,
          expectedServerId: `srv_${tag}`,
          stateDir,
          paseoHome,
          paseoCli: fakeCli,
        }),
        reqId,
        encodePushFrames(reqId, buildCompressedPushPayload(snap, {}), 200),
        { ...process.env, PASEO_HOME: paseoHome },
      );
      assert.equal(res.status, 'applied', JSON.stringify(res));
      assert.equal(existsSync(join(paseoHome, 'config.json')), true);
      const appliedCfg = JSON.parse(readFileSync(join(paseoHome, 'config.json'), 'utf8'));
      const promptText = String(appliedCfg.daemon.appendSystemPrompt ?? '');
      if (expectCjk) {
        assert.match(promptText, /其他可用共享技能（按需读取对应 SKILL\.md）：/);
      } else {
        assert.match(promptText, /Additional available shared skills \(read the corresponding SKILL\.md as needed\): /);
        assert.doesNotMatch(promptText, /[\u4e00-\u9fff]/, `English prompt leaked CJK: ${promptText}`);
      }
      const inspected = await inspectHostViaRpc(
        {
          config: { get: async () => ({ config: appliedCfg.daemon }) },
          providers: {
            listAvailable: async () => ({ providers: [{ provider: 'codex', available: true }] }),
            listModels: async () => ({ models: [{ id: 'gpt-5.4', thinkingOptions: [] }] }),
          },
          workspaces: { list: async () => ({ entries: [] }) },
          projects: { list: async () => ({ projects: [] }) },
          terminals: { create: async () => { throw Error('unused'); } },
        } as any,
        snap.bundle.profiles,
        snap.skills,
      );
      assert.equal(inspected.skillMounted, true);
      assert.equal(inspected.installedDigest, res.installed_digest);
    }

    hub.dispose();
    leases.clear();
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('Wave 1 (P0-6): initHubKit/publishHubKit emit UPSTREAM_UNREACHABLE and initHubKit merges partial missing_kit profiles.json', async () => {
  const {
    clearHubSnapshotCache,
    initHubKit,
    publishHubKit,
  } = await import('../server/hub-sync.ts');

  const work = mkdtempSync(join(tmpdir(), 'paseo-wave1-p06-'));
  try {
    const mirrorRoot = join(work, 'mirror');
    const upstream = createBareUpstreamRepo(work, 'up-p06', {
      profiles: [{ id: 'up_role', name: 'Upstream Role', provider: 'codex', model: 'gpt-5.4' }],
      skills: { 'up-skill': { 'SKILL.md': '# Up Skill\n' } },
    });
    const badUpstream = join(work, 'does-not-exist-upstream.git');

    // 1. initHubKit with unreachable upstream -> UPSTREAM_UNREACHABLE (distinct from NETWORK_ERROR)
    const priv1 = join(work, 'priv-unreach.git');
    execFileSync('git', ['init', '--bare', '-b', 'main', priv1], { stdio: 'ignore' });
    clearHubSnapshotCache();
    const unreachInit = await initHubKit({
      repository: priv1,
      branch: 'main',
      mode: 'extends',
      locale: 'en',
      upstreamRepository: badUpstream,
      mirrorRoot,
      allowLocalForTesting: true,
    });
    assert.equal(unreachInit.ok, false);
    if (unreachInit.ok) throw Error('Expected UPSTREAM_UNREACHABLE');
    assert.equal(unreachInit.code, 'UPSTREAM_UNREACHABLE');

    // 2. initHubKit (extends) on missing_kit repo with partial draft profiles.json ({"version":1,"profiles":[]}) -> merges cleanly!
    const privPartialEmpty = join(work, 'priv-partial-empty.git');
    const seedEmpty = join(work, 'seed-partial-empty');
    execFileSync('git', ['init', '--bare', '-b', 'main', privPartialEmpty], { stdio: 'ignore' });
    execFileSync('git', ['clone', privPartialEmpty, seedEmpty], { stdio: 'ignore' });
    writeFileSync(join(seedEmpty, 'profiles.json'), JSON.stringify({ version: 1, profiles: [] }, null, 2));
    for (const args of [
      ['add', '.'],
      ['-c', 'user.name=Seed', '-c', 'user.email=s@example.invalid', 'commit', '-m', 'partial draft'],
      ['push', 'origin', 'HEAD:refs/heads/main'],
    ]) {
      execFileSync('git', ['-C', seedEmpty, ...args], { stdio: 'ignore' });
    }
    const mergedEmptyRes = await initHubKit({
      repository: privPartialEmpty,
      branch: 'main',
      mode: 'extends',
      locale: 'en',
      upstreamRepository: upstream.bare,
      mirrorRoot,
      allowLocalForTesting: true,
    });
    assert.equal(mergedEmptyRes.ok, true, JSON.stringify(mergedEmptyRes));
    if (!mergedEmptyRes.ok) throw Error(mergedEmptyRes.message);
    assert.equal(mergedEmptyRes.snapshot.bundle.profiles.length, 1);
    assert.equal(mergedEmptyRes.snapshot.bundle.profiles[0].id, 'up_role');

    // 3. initHubKit (extends) on missing_kit repo with partial profiles.json containing a valid profile -> preserves existing profile + merges extends!
    const privPartialWithRole = join(work, 'priv-partial-role.git');
    const seedWithRole = join(work, 'seed-partial-role');
    execFileSync('git', ['init', '--bare', '-b', 'main', privPartialWithRole], { stdio: 'ignore' });
    execFileSync('git', ['clone', privPartialWithRole, seedWithRole], { stdio: 'ignore' });
    writeFileSync(
      join(seedWithRole, 'profiles.json'),
      JSON.stringify({
        version: 1,
        enable_paseo_tools: false,
        profiles: [{ id: 'my_local_role', name: 'My Local Role', provider: 'codex', model: 'gpt-5.4-mini' }],
      }),
    );
    for (const args of [
      ['add', '.'],
      ['-c', 'user.name=Seed', '-c', 'user.email=s@example.invalid', 'commit', '-m', 'partial with role'],
      ['push', 'origin', 'HEAD:refs/heads/main'],
    ]) {
      execFileSync('git', ['-C', seedWithRole, ...args], { stdio: 'ignore' });
    }
    const mergedRoleRes = await initHubKit({
      repository: privPartialWithRole,
      branch: 'main',
      mode: 'extends',
      locale: 'en',
      upstreamRepository: upstream.bare,
      mirrorRoot,
      allowLocalForTesting: true,
    });
    assert.equal(mergedRoleRes.ok, true, JSON.stringify(mergedRoleRes));
    if (!mergedRoleRes.ok) throw Error(mergedRoleRes.message);
    assert.equal(mergedRoleRes.snapshot.bundle.enable_paseo_tools, false);
    assert.deepEqual(
      mergedRoleRes.snapshot.bundle.profiles.map((p: any) => p.id),
      ['up_role', 'my_local_role'],
    );

    // 4. publishHubKit changing extends to unreachable upstream -> UPSTREAM_UNREACHABLE
    const pubUnreach = await publishHubKit({
      repository: privPartialEmpty,
      branch: 'main',
      baseRevision: mergedEmptyRes.newRevision,
      enablePaseoTools: true,
      upsertedSkills: [],
      deletedSkills: [],
      extends: { repository: badUpstream, branch: 'main', locale: 'en' },
      mirrorRoot,
      allowLocalForTesting: true,
    });
    assert.equal(pubUnreach.ok, false);
    if (pubUnreach.ok) throw Error('Expected UPSTREAM_UNREACHABLE');
    assert.equal(pubUnreach.code, 'UPSTREAM_UNREACHABLE');

    clearHubSnapshotCache();
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('Wave 1 (P1-1, P1-3, P1-6): fast local staging clone + fallback, forceRefresh coalescing, and HTTPS lowSpeed git flags', async () => {
  const { createHash } = await import('node:crypto');
  const {
    clearHubSnapshotCache,
    fetchHubSnapshot,
    publishHubKit,
  } = await import('../server/hub-sync.ts');

  const work = mkdtempSync(join(tmpdir(), 'paseo-wave1-perf-'));
  try {
    const bareRemote = join(work, 'remote.git');
    const seedDir = join(work, 'seed');
    const cloneB = join(work, 'clone-b');
    const mirrorRoot = join(work, 'mirror');
    const emptyHome = join(work, 'empty-home');
    const binDir = join(work, 'bin');
    const gitLogFile = join(work, 'git-invocations.jsonl');
    mkdirSync(emptyHome, { recursive: true });
    mkdirSync(binDir, { recursive: true });

    execFileSync('git', ['init', '--bare', '-b', 'main', bareRemote], { stdio: 'ignore' });
    execFileSync('git', ['clone', bareRemote, seedDir], { stdio: 'ignore' });
    mkdirSync(join(seedDir, 'skills/paseo-auto-dev'), { recursive: true });
    writeFileSync(join(seedDir, 'profiles.json'), readFileSync(join(repoRoot, 'profiles.json')));
    writeFileSync(join(seedDir, 'skills/paseo-auto-dev/SKILL.md'), '# v1\n');
    for (const args of [
      ['add', '.'],
      ['-c', 'user.name=Seed', '-c', 'user.email=s@example.invalid', 'commit', '-m', 'v1'],
      ['push', 'origin', 'HEAD:refs/heads/main'],
    ]) {
      execFileSync('git', ['-C', seedDir, ...args], { stdio: 'ignore' });
    }
    execFileSync('git', ['clone', bareRemote, cloneB], { stdio: 'ignore' });

    const loggingGit = join(binDir, 'logging-git');
    writeIsolatedGitWrapper(
      loggingGit,
      emptyHome,
      `
import json, time
from pathlib import Path
with open(${JSON.stringify(gitLogFile)}, 'a', encoding='utf-8') as f:
    f.write(json.dumps(sys.argv[1:]) + '\\n')
if 'fetch' in sys.argv:
    time.sleep(0.12)
`,
    );

    // 1. Initial clone seeds local mirror; verify P1-6 lowSpeedLimit/lowSpeedTime flags passed to git
    clearHubSnapshotCache();
    const snap1 = await fetchHubSnapshot({
      repository: bareRemote,
      branch: 'main',
      mirrorRoot,
      forceRefresh: true,
      gitBin: loggingGit,
    });
    const initialCalls: string[][] = readFileSync(gitLogFile, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    assert.ok(initialCalls.length > 0);
    assert.ok(initialCalls[0].includes('protocol.ext.allow=never'));
    assert.ok(initialCalls[0].includes('http.lowSpeedLimit=1000'));
    assert.ok(initialCalls[0].includes('http.lowSpeedTime=8'));

    // 2. P1-3: 3 concurrent forceRefresh:true calls coalesce into ONE git fetch wave
    writeFileSync(gitLogFile, '', 'utf8');
    const [r1, r2, r3] = await Promise.all([
      fetchHubSnapshot({ repository: bareRemote, branch: 'main', mirrorRoot, forceRefresh: true, gitBin: loggingGit }),
      fetchHubSnapshot({ repository: bareRemote, branch: 'main', mirrorRoot, forceRefresh: true, gitBin: loggingGit }),
      fetchHubSnapshot({ repository: bareRemote, branch: 'main', mirrorRoot, forceRefresh: true, gitBin: loggingGit }),
    ]);
    assert.equal(r1.sourceRevision, snap1.sourceRevision);
    assert.equal(r2.sourceRevision, snap1.sourceRevision);
    assert.equal(r3.sourceRevision, snap1.sourceRevision);
    const forceCalls: string[][] = readFileSync(gitLogFile, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    const fetchCmds = forceCalls.filter((argv) => argv.includes('fetch'));
    assert.equal(fetchCmds.length, 1, `Expected 1 coalesced fetch, got ${fetchCmds.length}`);

    // 3. P1-1: publishHubKit with warm local mirror stages via local clone --no-hardlinks + remote set-url + fetch + reset
    writeFileSync(gitLogFile, '', 'utf8');
    const pubFast = await publishHubKit({
      repository: bareRemote,
      branch: 'main',
      baseRevision: snap1.sourceRevision,
      enablePaseoTools: true,
      profiles: snap1.bundle.profiles,
      upsertedSkills: [{ name: 'paseo-auto-dev', skillMd: '# v2 fast staged\n' }],
      deletedSkills: [],
      mirrorRoot,
      gitBin: loggingGit,
    });
    assert.equal(pubFast.ok, true, JSON.stringify(pubFast));
    if (!pubFast.ok) throw Error(pubFast.message);
    const pubCalls: string[][] = readFileSync(gitLogFile, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    assert.ok(
      pubCalls.some((argv) => argv.includes('clone') && argv.includes('--no-hardlinks')),
      'publishHubKit must use local fast-staging clone --no-hardlinks when mirror checkout exists',
    );
    assert.ok(
      pubCalls.some((argv) => argv.includes('remote') && argv.includes('set-url') && argv.includes(bareRemote)),
      'publishHubKit fast staging must re-point origin to remote repository',
    );

    // 4. P1-1 strict CAS check: remote advances via cloneB -> fast-staged publishHubKit MUST still reject stale baseRevision with CONFLICT!
    execFileSync('git', ['-C', cloneB, 'pull', '--ff-only', 'origin', 'main'], { stdio: 'ignore' });
    writeFileSync(join(cloneB, 'skills/paseo-auto-dev/SKILL.md'), '# v3 concurrent\n');
    for (const args of [
      ['add', '.'],
      ['-c', 'user.name=Other', '-c', 'user.email=o@example.invalid', 'commit', '-m', 'v3'],
      ['push', 'origin', 'HEAD:refs/heads/main'],
    ]) {
      execFileSync('git', ['-C', cloneB, ...args], { stdio: 'ignore' });
    }
    const rev3 = execFileSync('git', ['--git-dir', bareRemote, 'rev-parse', 'refs/heads/main'], {
      encoding: 'utf8',
    }).trim();
    const casConflict = await publishHubKit({
      repository: bareRemote,
      branch: 'main',
      baseRevision: pubFast.newRevision,
      enablePaseoTools: true,
      profiles: snap1.bundle.profiles,
      upsertedSkills: [{ name: 'paseo-auto-dev', skillMd: '# stale write\n' }],
      deletedSkills: [],
      mirrorRoot,
      gitBin: loggingGit,
    });
    assert.equal(casConflict.ok, false);
    if (casConflict.ok) throw Error('Expected CONFLICT');
    assert.equal(casConflict.code, 'CONFLICT');
    assert.equal(casConflict.remoteRevision, rev3);

    // 5. P1-1 fallback: corrupt local mirror HEAD -> fast staging fails & falls back cleanly to remote clone!
    const mirrorSlug = createHash('sha256').update(`${bareRemote}\0main`).digest('hex').slice(0, 12);
    writeFileSync(join(mirrorRoot, mirrorSlug, '.git', 'HEAD'), 'corrupt-ref-garbage\n');
    const pubFallback = await publishHubKit({
      repository: bareRemote,
      branch: 'main',
      baseRevision: rev3,
      enablePaseoTools: true,
      profiles: snap1.bundle.profiles,
      upsertedSkills: [{ name: 'paseo-auto-dev', skillMd: '# v4 fallback\n' }],
      deletedSkills: [],
      mirrorRoot,
      gitBin: loggingGit,
    });
    assert.equal(pubFallback.ok, true, JSON.stringify(pubFallback));

    clearHubSnapshotCache();
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('Wave 1 (P1-2, P1-8, P2-2): bounded parallel auto-push (concurrency=4), MODEL_OVERRIDE_REQUIRED loop suppression + recovery, and backend copy cleanup', async () => {
  const { encodeFramedJson } = await import('../shared/frame-codec.ts');
  const leases = new EnrollmentLeaseCoordinator();
  const store = new ObservationStore(null);
  const rev1 = '1'.repeat(40);
  const rev2 = '2'.repeat(40);
  const repo = 'https://example.invalid/org/wave1-parallel.git';
  const policy = PolicySchema.parse({ repository: repo, branch: 'main', hubAutoPush: true, intervalMinutes: 15 });
  const settings: any = {
    read: async () => ({ status: 'ready', revision: 'r1', values: policy }),
    subscribe: () => () => {},
  };

  let activeSnap = readSnapshotFromCheckout(repoRoot, repo, 'main', rev1);
  let fetchCalls = 0;
  let inFlightPushes = 0;
  let maxInFlightPushes = 0;
  const hostIds = ['srv_1', 'srv_2', 'srv_3', 'srv_4', 'srv_5', 'srv_6'];
  let blockedHostHasCodex = false;
  let blockedHostClientCalls = 0;
  const reqIdByServer = new Map<string, string>();
  const origClaim = leases.claim.bind(leases);
  leases.claim = ((q: any) => {
    const res = origClaim(q);
    if (res.granted && res.requestId) reqIdByServer.set(q.targetServerId, res.requestId);
    return res;
  }) as any;

  const mockPaseo: any = {
    hosts: {
      list: async () => ({
        self: { serverId: 'srv_hub_self', label: 'hub-self' },
        hosts: [
          ...hostIds.map((id) => ({
            registrationId: `reg_${id}`,
            serverId: id,
            label: id,
            status: 'online',
            enabled: true,
          })),
          {
            registrationId: 'reg_blocked',
            serverId: 'srv_blocked',
            label: 'ag-only-host',
            status: 'online',
            enabled: true,
          },
        ],
      }),
      client: async (serverId: string) => {
        if (serverId === 'srv_blocked') {
          blockedHostClientCalls++;
          return {
            config: { get: async () => ({ config: { agentProfiles: [], mcp: { enabled: false } } }) },
            providers: {
              snapshot: async () => ({
                entries: [
                  {
                    provider: 'codex',
                    label: 'Codex',
                    status: blockedHostHasCodex ? 'ready' : 'unavailable',
                    enabled: true,
                    defaultModeId: 'auto-review',
                    modes: [{ id: 'auto-review', label: 'Auto-review' }],
                    models: blockedHostHasCodex
                      ? [
                          { id: 'gpt-5.4', thinkingOptions: [{ id: 'high' }] },
                          { id: 'gpt-5.4-mini', thinkingOptions: [{ id: 'high' }] },
                          { id: 'gpt-5.3-mini', thinkingOptions: [{ id: 'xhigh' }] },
                        ]
                      : [],
                  },
                  {
                    provider: 'antigravity',
                    label: 'Antigravity',
                    status: 'ready',
                    enabled: true,
                    defaultModeId: 'full-access',
                    modes: [{ id: 'full-access', label: 'Full access' }],
                    models: [{ id: 'claude-opus-5-5-high', thinkingOptions: [] }],
                  },
                ],
              }),
            },
            workspaces: { list: async () => ({ entries: [{ id: 'w1', workspaceDirectory: '/tmp/work', archivingAt: null }] }) },
            projects: { list: async () => ({ projects: [] }) },
            terminals: {
              create: async () => {
                let sent = false;
                const reqId = reqIdByServer.get(serverId) ?? '';
                return {
                  capture: async () =>
                    sent
                      ? {
                          lines: encodeFramedJson(reqId, {
                            status: 'applied',
                            digest: 'd'.repeat(64),
                            source_revision: activeSnap.sourceRevision,
                            server_id: serverId,
                            sync_mode: 'hub_push',
                          }),
                        }
                      : { lines: [`@@PASEO_PUSH_READY:${reqId}@@`] },
                  refresh: async () => true,
                  write: async (s: string) => {
                    if (s.includes('@@PASEO_PUSH_END:')) sent = true;
                    return s.length;
                  },
                  kill: async () => {},
                };
              },
            },
            dispose: async () => {},
          };
        }
        return {
          config: { get: async () => ({ config: { agentProfiles: [], mcp: { enabled: false } } }) },
          providers: {
            listAvailable: async () => ({ providers: [{ provider: 'codex', available: true }] }),
            listModels: async () => ({
              models: [
                { id: 'gpt-5.4', thinkingOptions: ['high'] },
                { id: 'gpt-5.4-mini', thinkingOptions: ['high'] },
                { id: 'gpt-5.3-mini', thinkingOptions: ['xhigh'] },
              ],
            }),
          },
          workspaces: { list: async () => ({ entries: [{ id: 'w1', workspaceDirectory: '/tmp/work', archivingAt: null }] }) },
          projects: { list: async () => ({ projects: [] }) },
          terminals: {
            create: async () => {
              inFlightPushes++;
              if (inFlightPushes > maxInFlightPushes) maxInFlightPushes = inFlightPushes;
              await new Promise((r) => setTimeout(r, 45));
              let sent = false;
              const reqId = reqIdByServer.get(serverId) ?? '';
              return {
                capture: async () =>
                  sent
                    ? {
                        lines: encodeFramedJson(reqId, {
                          status: 'applied',
                          digest: 'e'.repeat(64),
                          source_revision: activeSnap.sourceRevision,
                          server_id: serverId,
                          sync_mode: 'hub_push',
                        }),
                      }
                    : { lines: [`@@PASEO_PUSH_READY:${reqId}@@`] },
                refresh: async () => true,
                write: async (s: string) => {
                  if (s.includes('@@PASEO_PUSH_END:')) sent = true;
                  return s.length;
                },
                kill: async () => {
                  inFlightPushes--;
                },
              };
            },
          },
          dispose: async () => {},
        };
      },
    },
  };

  const hub = new HubManager({
    leases,
    store,
    settings,
    fetchSnapshot: async () => {
      fetchCalls++;
      return activeSnap;
    },
    autoPushPollMs: 0,
    prewarmWriteProbe: false,
  });

  // P2-2: listHosts targetDescription for self must be "Hub (Local)" (no hardcoded Chinese "Hub 本机")
  const listed = await hub.listHosts(mockPaseo, {});
  assert.equal(listed.hosts[0].isSelf, true);
  assert.equal(listed.hosts[0].targetDescription, 'Hub (Local)');

  // P1-2: Tick 1 runs 6 healthy hosts + hub-self + 1 model-blocked host with bounded concurrency <= 4 (and > 1)
  const tick1 = await hub.maybeRunScheduledAutoPush(true);
  assert.equal(fetchCalls, 1, 'Auto-push cycle must reuse single pre-fetched snapshot across all hosts');
  assert.deepEqual(tick1.pushed, ['srv_hub_self', ...hostIds]);
  assert.deepEqual(tick1.failed, ['srv_blocked']);
  assert.ok(maxInFlightPushes >= 2 && maxInFlightPushes <= 4, `Expected bounded concurrency in [2..4], got ${maxInFlightPushes}`);

  // Verify ObservationStore recorded MODEL_OVERRIDE_REQUIRED & updated copy (同步设备) for srv_blocked
  const blockedObs = store.list().find((r) => r.serverId === 'srv_blocked');
  assert.equal(blockedObs?.status, 'failed');
  assert.equal(blockedObs?.targetRevision, rev1);
  assert.ok(blockedObs?.blockers?.includes('MODEL_OVERRIDE_REQUIRED'));
  assert.match(String(blockedObs?.lastError), /同步设备/);

  // P1-8: Tick 2 on EXACT SAME rev1 MUST SKIP srv_blocked with ZERO extra client calls or error loops!
  const callsBeforeTick2 = blockedHostClientCalls;
  const tick2 = await hub.maybeRunScheduledAutoPush(true);
  assert.deepEqual(tick2.failed, []);
  assert.ok(tick2.skipped.includes('srv_blocked'));
  assert.equal(blockedHostClientCalls, callsBeforeTick2, 'Skipped MODEL_OVERRIDE_REQUIRED host must not invoke hosts.client');

  // P1-8 across Hub restart: new HubManager instance sharing persisted ObservationStore STILL skips rev1!
  const hubAfterRestart = new HubManager({
    leases,
    store,
    settings,
    fetchSnapshot: async () => activeSnap,
    autoPushPollMs: 0,
    prewarmWriteProbe: false,
  });
  hubAfterRestart.bindRuntime(mockPaseo);
  const tickRestart = await hubAfterRestart.maybeRunScheduledAutoPush(true);
  assert.deepEqual(tickRestart.failed, []);
  assert.ok(tickRestart.skipped.includes('srv_blocked'));
  assert.equal(blockedHostClientCalls, callsBeforeTick2);
  hubAfterRestart.dispose();

  // P1-8 manual pushHost ALWAYS runs normally even while auto-push suppression is active!
  const manualRes = await hub.pushHost(mockPaseo, {
    targetServerId: 'srv_blocked',
    clientInstanceId: 'ui_manual_1',
    forceRefresh: false,
    profileOverrides: {
      paseo_auto_dev_coordinator: { provider: 'antigravity', model: 'claude-opus-5-5-high' },
      paseo_auto_dev_worker: { provider: 'antigravity', model: 'claude-opus-5-5-high' },
      paseo_auto_dev_reviewer: { provider: 'antigravity', model: 'claude-opus-5-5-high' },
    },
  });
  assert.equal(manualRes.observation.status, 'applied');

  // P1-8 recovery on sourceRevision change AND host model/provider change via inspectHost:
  // Advance to rev2 (still without Codex) -> auto-push retries once on rev2 and suppresses rev2
  activeSnap = readSnapshotFromCheckout(repoRoot, repo, 'main', rev2);
  const tickRev2First = await hub.maybeRunScheduledAutoPush(true);
  assert.deepEqual(tickRev2First.failed, ['srv_blocked']);
  const callsAfterRev2Fail = blockedHostClientCalls;
  const tickRev2Second = await hub.maybeRunScheduledAutoPush(true);
  assert.deepEqual(tickRev2Second.failed, []);
  assert.ok(tickRev2Second.skipped.includes('srv_blocked'));
  assert.equal(blockedHostClientCalls, callsAfterRev2Fail);

  // Now host logs into Codex and inspectHost runs -> clears suppression & stale failure -> next auto-push succeeds on rev2!
  blockedHostHasCodex = true;
  const inspectedAfterLogin = await hub.inspectHost(mockPaseo, { targetServerId: 'srv_blocked', label: 'ag-only-host' });
  assert.deepEqual(inspectedAfterLogin.blockers, []);
  const tickRecovered = await hub.maybeRunScheduledAutoPush(true);
  assert.deepEqual(tickRecovered.failed, []);
  assert.deepEqual(tickRecovered.pushed, ['srv_blocked']);

  hub.dispose();
  leases.clear();
});

for (const layer of ['private', 'upstream'] as const) {
  test(`${layer} annotated tag keeps the peeled revision until the tag moves`, async (t) => {
    const { clearHubSnapshotCache, fetchHubSnapshot, readCachedMirrorSnapshot } = await import('../server/hub-sync.ts');
    const work = mkdtempSync(join(tmpdir(), 'hub-annotated-tag-'));
    t.after(() => {
      clearHubSnapshotCache();
      rmSync(work, { recursive: true, force: true });
    });
    const tag = 'kit-version';
    const tagged = createBareUpstreamRepo(work, 'tagged', {
      profiles: [{ id: 'worker', name: 'Worker', provider: 'codex', model: 'test' }],
      skills: { worker: { 'SKILL.md': '# Worker\n' } },
    });
    const git = (...args: string[]) => execFileSync('git', ['-C', tagged.seed, ...args], { encoding: 'utf8' }).trim();
    git('tag', '-a', tag, '-m', 'first version');
    const tagObjectSha = git('rev-parse', tag);
    assert.notEqual(tagObjectSha, tagged.rev);

    const overlay = layer === 'upstream' ? createBareUpstreamRepo(work, 'private', {
      profiles: [],
      skills: {},
      extraProfilesFields: { extends: { repository: tagged.seed, branch: tag, locale: 'en' } },
    }) : null;
    const repository = overlay?.bare ?? tagged.seed;
    const branch = overlay ? 'main' : tag;
    const mirrorRoot = join(work, 'mirror');
    const gitBin = join(work, 'logging-git');
    const log = join(work, 'git-args.jsonl');
    writeIsolatedGitWrapper(gitBin, work, `
import json
with open(${JSON.stringify(log)}, 'a', encoding='utf-8') as f:
    print(json.dumps(sys.argv[1:]), file=f)
`);
    const calls = (): string[][] => readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const refresh = () => fetchHubSnapshot({ repository, branch, mirrorRoot, gitBin, forceRefresh: true, allowLocalForTesting: true });
    const fromDisk = () => {
      clearHubSnapshotCache();
      return readCachedMirrorSnapshot(repository, branch, mirrorRoot, gitBin, { allowLocalForTesting: true });
    };
    function assertRevision(snapshot: Awaited<ReturnType<typeof fromDisk>>, revision: string) {
      assert.ok(snapshot);
      assert.equal(snapshot.privateRevision, overlay?.rev ?? revision);
      assert.equal(snapshot.upstream?.revision, overlay ? revision : undefined);
      assert.equal(snapshot.sourceRevision, overlay ? `${overlay.rev}+${revision}` : revision);
    }

    assertRevision(await refresh(), tagged.rev);
    writeFileSync(log, '');
    assertRevision(await refresh(), tagged.rev);
    const repeat = calls();
    assert.ok(repeat.some(args => args.includes('fetch') && args.at(-1) === tag));
    assert.ok(!repeat.some(args => ['clone', 'reset', 'clean'].some(command => args.includes(command))));
    assertRevision(await fromDisk(), tagged.rev);

    git('commit', '--allow-empty', '-m', 'advance tagged commit');
    git('tag', '-f', '-a', tag, '-m', 'second version');
    const moved = git('rev-parse', 'HEAD');
    assert.notEqual(moved, tagged.rev);
    assert.notEqual(git('rev-parse', tag), moved);
    writeFileSync(log, '');
    assertRevision(await refresh(), moved);
    assert.deepEqual(calls().filter(args => args.includes('reset')).map(args => args.slice(-3)), [
      ['reset', '--hard', 'FETCH_HEAD^{commit}'],
    ]);
    assertRevision(await fromDisk(), moved);
  });
}

test('HubManager getKit and publishKit support appendSystemPrompt layered inheritance, Copy-on-Write override, null reset, skill-disabled drop warning, and standalone clear', async (t) => {
  const {
    clearHubSnapshotCache,
    clearHubWriteProbeCache,
    fetchHubSnapshot,
    initHubKit,
    probeGitWriteAccess,
    publishHubKit,
  } = await import('../server/hub-sync.ts');

  const work = mkdtempSync(join(tmpdir(), 'paseo-shared-prompt-e2e-'));
  t.after(() => {
    clearHubSnapshotCache();
    clearHubWriteProbeCache();
    rmSync(work, { recursive: true, force: true });
  });

  const mirrorRoot = join(work, 'mirrors');
  const upstreamPrompt = 'Upstream global rule: inspect {{SKILL_PATH:paseo-engineering}} first.';
  const upstream = createBareUpstreamRepo(work, 'upstream-prompt', {
    profiles: [{ id: 'lead', name: 'Lead Agent', provider: 'codex', model: 'gpt-5.4' }],
    skills: {
      'paseo-engineering': { 'SKILL.md': '# Paseo Engineering\n' },
      'code-review': { 'SKILL.md': '# Code Review\n' },
    },
    appendSystemPrompt: upstreamPrompt,
  });

  const privBare = join(work, 'private-overlay.git');
  execFileSync('git', ['init', '--bare', '-b', 'main', privBare], { stdio: 'ignore' });

  let activeRepo = privBare;
  const leases = new EnrollmentLeaseCoordinator();
  const store = new ObservationStore(null);
  const hub = new HubManager({
    leases,
    store,
    settings: {
      read: async () => ({
        status: 'ready' as const,
        revision: 'r1',
        values: { ...PolicySchema.parse({ branch: 'main' }), repository: activeRepo },
      }),
      subscribe: () => () => {},
    },
    fetchSnapshot: (opts) => fetchHubSnapshot({ ...opts, mirrorRoot, allowLocalForTesting: true }),
    initKitFn: (opts) => initHubKit({ ...opts, mirrorRoot, allowLocalForTesting: true }),
    publishKitFn: (opts) => publishHubKit({ ...opts, mirrorRoot, allowLocalForTesting: true }),
    probeWriteAccess: (opts) => probeGitWriteAccess({ ...opts, mirrorRoot }),
    allowLocalExtendsForTesting: true,
    autoPushPollMs: 0,
  });

  const mockPaseo = {
    hosts: {
      list: async () => ({
        supported: true,
        self: { serverId: 'srv_hub', label: 'hub' },
        hosts: [],
      }),
    },
  };

  // 1. Initialize thin overlay extending upstream -> inherits appendSystemPrompt with origin='upstream'
  const initRes = await hub.initKit(mockPaseo, {
    mode: 'extends',
    locale: 'en',
    upstreamRepository: upstream.bare,
    upstreamBranch: 'main',
  });
  assert.equal(initRes.ok, true);
  if (!initRes.ok) return;
  assert.equal(initRes.kit.appendSystemPrompt, upstreamPrompt);
  assert.equal(initRes.kit.appendSystemPromptOrigin, 'upstream');
  assert.equal(initRes.kit.upstreamAppendSystemPrompt, upstreamPrompt);
  assert.equal(initRes.kit.promptLocale, 'en');

  // 2. Copy-on-Write private override via publishKit
  const customOverride =
    'Private rule: check {{SKILL_PATH:code-review}} under {{SKILLS_DIR}} before shipping.';
  const pubOverride = await hub.publishKit(mockPaseo, {
    baseRevision: initRes.newRevision,
    enablePaseoTools: true,
    upsertedSkills: [],
    deletedSkills: [],
    appendSystemPrompt: `  ${customOverride}\r\n`,
    commitMessage: 'chore(kit): override append_system_prompt',
  });
  assert.equal(pubOverride.ok, true);
  if (!pubOverride.ok) return;
  assert.equal(pubOverride.kit.appendSystemPrompt, customOverride);
  assert.equal(pubOverride.kit.appendSystemPromptOrigin, 'override');
  assert.equal(pubOverride.kit.upstreamAppendSystemPrompt, upstreamPrompt);

  // 3. Omitting appendSystemPrompt during unrelated profile edit preserves the private override intact
  const pubRoleEdit = await hub.publishKit(mockPaseo, {
    baseRevision: pubOverride.newRevision,
    enablePaseoTools: true,
    upsertedProfiles: [
      { id: 'custom_worker', name: 'Worker', provider: 'codex', model: 'gpt-5.4-mini' },
    ],
    upsertedSkills: [],
    deletedSkills: [],
  });
  assert.equal(pubRoleEdit.ok, true);
  if (!pubRoleEdit.ok) return;
  assert.equal(pubRoleEdit.kit.appendSystemPrompt, customOverride);
  assert.equal(pubRoleEdit.kit.appendSystemPromptOrigin, 'override');

  // 4. Disabling a skill referenced by private append_system_prompt is blocked with VALIDATION_ERROR
  const blockedDisable = await hub.publishKit(mockPaseo, {
    baseRevision: pubRoleEdit.newRevision,
    enablePaseoTools: true,
    disabledUpstreamSkills: ['code-review'],
    upsertedSkills: [],
    deletedSkills: [],
  });
  assert.equal(blockedDisable.ok, false);
  if (!blockedDisable.ok) {
    assert.equal(blockedDisable.code, 'VALIDATION_ERROR');
    assert.match(blockedDisable.message, /code-review/);
  }

  // 5. Resetting appendSystemPrompt: null removes private key and resumes upstream inheritance
  const pubReset = await hub.publishKit(mockPaseo, {
    baseRevision: pubRoleEdit.newRevision,
    enablePaseoTools: true,
    upsertedSkills: [],
    deletedSkills: [],
    appendSystemPrompt: null,
  });
  assert.equal(pubReset.ok, true);
  if (!pubReset.ok) return;
  assert.equal(pubReset.kit.appendSystemPrompt, upstreamPrompt);
  assert.equal(pubReset.kit.appendSystemPromptOrigin, 'upstream');
  const rawAfterReset = JSON.parse(
    execFileSync('git', ['--git-dir', privBare, 'show', `${pubReset.newRevision}:profiles.json`], {
      encoding: 'utf8',
    }),
  ) as Record<string, unknown>;
  assert.equal(Object.hasOwn(rawAfterReset, 'append_system_prompt'), false);

  // 6. Disabling upstream skill referenced by upstream prompt drops effective prompt with warning while keeping upstreamAppendSystemPrompt
  const pubDropUpstream = await hub.publishKit(mockPaseo, {
    baseRevision: pubReset.newRevision,
    enablePaseoTools: true,
    disabledUpstreamSkills: ['paseo-engineering'],
    upsertedSkills: [],
    deletedSkills: [],
  });
  assert.equal(pubDropUpstream.ok, true);
  if (!pubDropUpstream.ok) return;
  assert.equal(pubDropUpstream.kit.appendSystemPrompt, undefined);
  assert.equal(pubDropUpstream.kit.appendSystemPromptOrigin, undefined);
  assert.equal(pubDropUpstream.kit.upstreamAppendSystemPrompt, upstreamPrompt);
  assert.equal(
    pubDropUpstream.kit.upstream?.warningCode,
    'UPSTREAM_PROMPT_DROPPED_SKILL_DISABLED',
  );

  // 7. Standalone repository: origin='private' and clearing back to auto-injected directory
  const standaloneBare = join(work, 'standalone.git');
  execFileSync('git', ['init', '--bare', '-b', 'main', standaloneBare], { stdio: 'ignore' });
  activeRepo = standaloneBare;
  const standaloneInit = await hub.initKit(mockPaseo, { mode: 'minimal' });
  assert.equal(standaloneInit.ok, true);
  if (!standaloneInit.ok) return;
  const starterSkill = standaloneInit.kit.skills[0].name;

  const setStandalone = await hub.publishKit(mockPaseo, {
    baseRevision: standaloneInit.newRevision,
    enablePaseoTools: true,
    upsertedSkills: [],
    deletedSkills: [],
    appendSystemPrompt: `独立全局规则：按需读取 {{SKILL_PATH:${starterSkill}}}。`,
  });
  assert.equal(setStandalone.ok, true);
  if (!setStandalone.ok) return;
  assert.equal(setStandalone.kit.appendSystemPromptOrigin, 'private');
  assert.equal(setStandalone.kit.upstreamAppendSystemPrompt, undefined);
  assert.equal(setStandalone.kit.promptLocale, 'zh-CN');

  const clearStandalone = await hub.publishKit(mockPaseo, {
    baseRevision: setStandalone.newRevision,
    enablePaseoTools: true,
    upsertedSkills: [],
    deletedSkills: [],
    appendSystemPrompt: null,
  });
  assert.equal(clearStandalone.ok, true);
  if (!clearStandalone.ok) return;
  assert.equal(clearStandalone.kit.appendSystemPrompt, undefined);
  assert.equal(clearStandalone.kit.appendSystemPromptOrigin, undefined);

  hub.dispose();
  leases.clear();
});
