import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import './setup.ts';
const { CatalogRefreshOutcomeSchema, HubInspectOutputSchema } = await import('../shared/contracts-push-shared.ts');
const { sanitizeObservationRecord, ObservationRecordSchema, OperationSchema, ...rpcs } =
  await import('../shared/contracts.ts');
const {
  canonicalRepoId,
  DEFAULT_UPSTREAM_BRANCH,
  DEFAULT_UPSTREAM_REPOSITORY,
  GIT_BRANCH_INVALID_RE,
  isRepositoryConfigured,
  PolicySchema,
  validateExtendsRepositoryUrl,
} = await import('../shared/settings.ts');

test('pure Hub policy defaults, legacy key stripping, and strict repository, branch, interval, IDs', () => {
  const p = PolicySchema.parse({});
  assert.equal(p.repository, '');
  assert.equal(isRepositoryConfigured(p.repository), false);
  assert.equal(isRepositoryConfigured('https://example.invalid/acme/config.git'), true);
  assert.equal(isRepositoryConfigured('git@github.com:acme/config.git'), true);
  assert.equal(p.hubAutoPush, true);
  assert.equal(p.intervalMinutes, 15);
  assert.deepEqual(p.excludedServerIds, []);
  assert.deepEqual(p.hubAutoPushPausedServerIds, []);
  assert.equal(p.locale, undefined);
  assert.equal(PolicySchema.parse({ locale: 'en' }).locale, 'en');
  assert.equal(PolicySchema.parse({ locale: 'zh-CN' }).locale, 'zh-CN');
  // Legacy keys stored by older plugin versions strip cleanly without rejecting settings load.
  const upgraded: any = PolicySchema.parse({
    hubAutoPush: false,
    mode: 'auto',
    enableSchedule: false,
    pauseAutoEnroll: true,
    allowlistServerIds: ['srv_old'],
  });
  assert.equal(upgraded.hubAutoPush, false);
  assert.equal(Object.hasOwn(upgraded, 'mode'), false);
  assert.equal(Object.hasOwn(upgraded, 'enableSchedule'), false);
  for (const patch of [
    { repository: 'https://user:pass@github.com/a' },
    { branch: '../a' },
    { hubAutoPush: 'no' },
    { intervalMinutes: 0 },
    { intervalMinutes: 1441 },
    { excludedServerIds: ['bad id'] },
    { hubAutoPushPausedServerIds: ['bad id'] },
    { locale: 'fr' },
  ]) {
    assert.equal(PolicySchema.safeParse(patch).success, false);
  }
});

test('bounded summaries and recursive sensitive keys', () => {
  assert.deepEqual(
    sanitizeObservationRecord({
      serverId: 's',
      unknown: 'drop',
      syncMode: 'hub_push',
      blockers: ['MODEL_OVERRIDE_REQUIRED'],
    }),
    { serverId: 's', syncMode: 'hub_push', blockers: ['MODEL_OVERRIDE_REQUIRED'] },
  );
  assert.throws(() => sanitizeObservationRecord({ serverId: 's', syncMode: 'invalid' }), /syncMode/);
  for (const key of [
    'password',
    'token',
    'secret',
    'privateKey',
    'authorization',
    'cookie',
    'env',
    'apiToken',
  ]) {
    assert.throws(() => sanitizeObservationRecord({ serverId: 's', unknown: [{ [key]: 'bad' }] }), /Sensitive/);
  }
  assert.throws(() => sanitizeObservationRecord({ serverId: 's', unknown: 'x'.repeat(3000) }));
  assert.throws(() => sanitizeObservationRecord({ serverId: 's', status: {} }));
});

test('sanitizeObservationRecord enforces strict field types, ignores undefined, and strips unknown keys', () => {
  assert.throws(() => sanitizeObservationRecord({ serverId: 'srv_1', online: 'yes' }), /Invalid online/);
  assert.throws(() => sanitizeObservationRecord({ serverId: 'srv_1', syncMode: 'ssh' }), /Invalid syncMode/);
  assert.throws(() => sanitizeObservationRecord({ serverId: 'srv_1', syncMode: 'git_pull' }), /Invalid syncMode/);
  assert.throws(() => sanitizeObservationRecord({ serverId: 'srv_1', lastError: 42 }), /Invalid lastError/);
  assert.throws(() => sanitizeObservationRecord({ serverId: 'srv_1', blockers: ['invalid-code'] }), /Invalid blockers/);

  const sanitized: any = sanitizeObservationRecord({
    serverId: 'srv_1',
    online: undefined,
    lastError: undefined,
    syncMode: 'hub_push',
    unknownExtraField: true,
    blockers: ['MODEL_OVERRIDE_REQUIRED', 'MODEL_OVERRIDE_REQUIRED'],
    probeBlockers: ['PENDING_CONFLICT'],
    label: 'clean-host',
  });
  assert.deepEqual(sanitized, {
    serverId: 'srv_1',
    syncMode: 'hub_push',
    blockers: ['MODEL_OVERRIDE_REQUIRED'],
    probeBlockers: ['PENDING_CONFLICT'],
    label: 'clean-host',
  });
  assert.equal(Object.hasOwn(sanitized, 'online'), false);
  assert.equal(Object.hasOwn(sanitized, 'unknownExtraField'), false);
  assert.equal(Object.hasOwn(sanitized, 'lastError'), false);
});

test('all thirteen pure-Hub named RPCs have strongly typed input and output schemas', () => {
  const rpcList = Object.values(rpcs).filter(
    (v: any) => v && typeof v === 'object' && 'name' in v && 'input' in v && 'output' in v,
  );
  assert.equal(rpcList.length, 13);
  assert.ok(OperationSchema.safeParse('hub_push').success);
  assert.ok(ObservationRecordSchema.safeParse({ serverId: 'srv_1', status: 'applied' }).success);

  assert.throws(() =>
    rpcs.leaseClaimRpc.input.parse({
      targetServerId: 's',
      clientInstanceId: 'c',
      operation: 'rm',
      ttlSeconds: 60,
    }),
  );
  assert.equal(
    rpcs.leaseClaimRpc.input.safeParse({
      targetServerId: 's',
      clientInstanceId: 'c',
      operation: 'hub_push',
      ttlSeconds: 90,
    }).success,
    true,
  );
  assert.equal(
    rpcs.leaseRenewRpc.input.safeParse({ targetServerId: 's', leaseId: 'l', ttlSeconds: 0 }).success,
    false,
  );
  assert.equal(rpcs.hubHostsAddRpc.input.safeParse({ connection: '   ' }).success, false);
  assert.equal(
    rpcs.hubHostsAddRpc.input.safeParse({
      connection: 'https://app.paseo.sh/pair#abc',
      label: 'intranet-1',
    }).success,
    true,
  );
  assert.equal(
    rpcs.hubHostsRemoveRpc.input.safeParse({ registrationId: 'reg_1', serverId: 'srv_1' }).success,
    true,
  );
  assert.equal(
    rpcs.hubHostsRemoveRpc.input.safeParse({ registrationId: 'reg_1', serverId: 'bad id' }).success,
    false,
  );
  assert.equal(rpcs.hubPluginVersionRpc.input.safeParse({}).success, true);
  assert.equal(
    rpcs.hubPluginVersionRpc.input.safeParse({ forceRefresh: true, dismissVersion: '0.1.2' })
      .success,
    true,
  );
  assert.equal(
    rpcs.hubPluginVersionRpc.input.safeParse({ dismissVersion: '0.1.2-rc.1' }).success,
    false,
  );
  assert.equal(
    rpcs.hubPluginVersionRpc.output.safeParse({
      currentVersion: '0.1.1',
      latestStableVersion: '0.1.2',
      updateAvailable: true,
      dismissedVersion: null,
      shouldNotify: true,
      checkedAt: '2026-12-07T08:00:00.000Z',
      fromCache: false,
      pluginId: 'paseo-fleet',
      installKind: 'managed_git',
      updateCommand: 'paseo plugin update paseo-fleet --ref v0.1.2',
      releaseUrl: 'https://github.com/Scrates1/paseo-fleet/releases/tag/v0.1.2',
      error: null,
    }).success,
    true,
  );

  // Strongly typed output schemas reject malformed outputs
  assert.equal(rpcs.leaseClaimRpc.output.safeParse({ granted: 'yes' }).success, false);
  assert.equal(rpcs.leaseClaimRpc.output.safeParse({ granted: true, leaseId: 'l1' }).success, true);
  assert.equal(
    rpcs.hubHostsListRpc.output.safeParse({
      supported: true,
      self: { serverId: 'srv_hub', label: 'hub' },
      hosts: [],
      hubSource: {
        repository: 'https://github.com/a/b.git',
        branch: 'main',
        sourceRevision: null,
        fetchedAt: null,
        error: null,
        skills: ['paseo-auto-dev', 'code-review'],
      },
    }).success,
    true,
  );
  assert.equal(rpcs.hubHostsListRpc.output.safeParse({ wrong: true }).success, false);
});

test('hubKitPublishRpc input validation: passthrough normalization, prototype pollution, depth, NUL/surrogates, size/count limits, and skill disjointness', () => {
  const validRev = 'a'.repeat(40);
  const validProfile = {
    id: '  paseo_auto_dev_worker  ',
    name: '  自动开发·执行 🚀 ',
    provider: ' codex ',
    model: ' gpt-5.4-mini ',
    modeId: '  ',
    thinkingOptionId: null,
    notes: 'legacy notes stripped silently',
    systemPrompt: '  line 1\r\nline 2  ',
    featureValues: { fastMode: true, nested: { a: [1, 2, 3] } },
    fallbackModels: ['gpt-5.3-mini', 'gpt-5.2-mini'],
  };

  // Valid payload trims required fields, strips blank/null optional fields & legacy notes, normalizes systemPrompt, preserves passthrough fields, and allows valid emoji + dotted skill slug
  const parsed = rpcs.hubKitPublishRpc.input.parse({
    baseRevision: validRev,
    enablePaseoTools: true,
    profiles: [validProfile],
    upsertedSkills: [{ name: 'code-review', skillMd: '# Review 🚀\n' }, { name: 'v1..v2', skillMd: '# Dotted\n' }],
    deletedSkills: ['legacy-skill'],
    commitMessage: 'chore(kit): update worker',
  });
  assert.deepEqual(parsed.profiles[0], {
    id: 'paseo_auto_dev_worker',
    name: '自动开发·执行 🚀',
    provider: 'codex',
    model: 'gpt-5.4-mini',
    systemPrompt: 'line 1\nline 2',
    featureValues: { fastMode: true, nested: { a: [1, 2, 3] } },
    fallbackModels: ['gpt-5.3-mini', 'gpt-5.2-mini'],
  });
  assert.equal(Object.hasOwn(parsed.profiles[0], 'modeId'), false);
  assert.equal(Object.hasOwn(parsed.profiles[0], 'thinkingOptionId'), false);

  // Whitespace-only notes is stripped cleanly
  const blankNotes = rpcs.sanitizeKitProfile({
    id: 'r1',
    name: 'Role',
    provider: 'codex',
    model: 'm1',
    notes: '   \r\n\t  ',
    modeId: ' auto-review ',
    thinkingOptionId: ' high ',
  });
  assert.equal(Object.hasOwn(blankNotes, 'notes'), false);
  assert.equal(blankNotes.modeId, 'auto-review');
  assert.equal(blankNotes.thinkingOptionId, 'high');

  // Prototype pollution (top-level & nested __proto__, constructor, prototype) MUST be rejected
  const protoTop = JSON.parse('{"id":"r1","name":"Role","provider":"codex","model":"m1","__proto__":{"polluted":1}}');
  const protoNested = {
    id: 'r1',
    name: 'Role',
    provider: 'codex',
    model: 'm1',
    featureValues: JSON.parse('{"__proto__":{"polluted":1}}'),
  };
  for (const badProfile of [
    protoTop,
    protoNested,
    { id: 'r1', name: 'Role', provider: 'codex', model: 'm1', constructor: { evil: true } },
    { id: 'r1', name: 'Role', provider: 'codex', model: 'm1', prototype: { evil: true } },
    { id: 'r1', name: 'Role', provider: 'codex', model: 'm1', featureValues: new Date() },
    { id: 'r1', name: 'Role', provider: 'codex', model: 'm1', badNum: Number.POSITIVE_INFINITY },
    { id: 'r1', name: 'Role', provider: 'codex', model: 'm1', badInt: Number.MAX_SAFE_INTEGER + 1 },
  ]) {
    assert.equal(
      rpcs.hubKitPublishRpc.input.safeParse({
        baseRevision: validRev,
        enablePaseoTools: true,
        profiles: [badProfile],
      }).success,
      false,
    );
  }
  assert.equal(({} as any).polluted, undefined, 'Prototype pollution check must never mutate Object.prototype');

  // Nesting depth > 8 rejected; depth == 8 accepted
  const makeNested = (levels: number) => {
    let node: any = 'leaf';
    for (let i = 0; i < levels; i++) node = { n: node };
    return { id: 'r1', name: 'Role', provider: 'codex', model: 'm1', extra: node };
  };
  assert.equal(
    rpcs.hubKitPublishRpc.input.safeParse({
      baseRevision: validRev,
      enablePaseoTools: true,
      profiles: [makeNested(7)],
    }).success,
    true,
  );
  assert.equal(
    rpcs.hubKitPublishRpc.input.safeParse({
      baseRevision: validRev,
      enablePaseoTools: true,
      profiles: [makeNested(8)],
    }).success,
    false,
  );

  // NUL bytes & lone UTF-16 surrogates rejected in profile values, profile keys, and skillMd
  for (const badInput of [
    { baseRevision: validRev, enablePaseoTools: true, profiles: [{ id: 'r1', name: 'a\0b', provider: 'codex', model: 'm1' }] },
    { baseRevision: validRev, enablePaseoTools: true, profiles: [{ id: 'r1', name: 'Role', provider: 'codex', model: 'm1', 'k\0': 'v' }] },
    { baseRevision: validRev, enablePaseoTools: true, profiles: [{ id: 'r1', name: 'bad\uD800', provider: 'codex', model: 'm1' }] },
    { baseRevision: validRev, enablePaseoTools: true, profiles: [{ id: 'r1', name: 'bad\uDC00', provider: 'codex', model: 'm1' }] },
    { baseRevision: validRev, enablePaseoTools: true, profiles: [{ id: 'r1', name: 'Role', provider: 'codex', model: 'm1' }], upsertedSkills: [{ name: 's1', skillMd: 'hi\0there' }] },
    { baseRevision: validRev, enablePaseoTools: true, profiles: [{ id: 'r1', name: 'Role', provider: 'codex', model: 'm1' }], upsertedSkills: [{ name: 's1', skillMd: 'hi\uD800there' }] },
  ]) {
    assert.equal(rpcs.hubKitPublishRpc.input.safeParse(badInput).success, false);
  }

  // >32KB profile, >50 profiles, empty profiles, duplicate profile IDs
  assert.equal(
    rpcs.hubKitPublishRpc.input.safeParse({
      baseRevision: validRev,
      enablePaseoTools: true,
      profiles: [{ id: 'r1', name: 'Role', provider: 'codex', model: 'm1', big: 'x'.repeat(32 * 1024) }],
    }).success,
    false,
  );
  assert.equal(
    rpcs.hubKitPublishRpc.input.safeParse({
      baseRevision: validRev,
      enablePaseoTools: true,
      profiles: [],
    }).success,
    false,
  );
  assert.equal(
    rpcs.hubKitPublishRpc.input.safeParse({
      baseRevision: validRev,
      enablePaseoTools: true,
      profiles: Array.from({ length: 51 }, (_, i) => ({ id: `r${i}`, name: `Role ${i}`, provider: 'codex', model: 'm1' })),
    }).success,
    false,
  );
  assert.equal(
    rpcs.hubKitPublishRpc.input.safeParse({
      baseRevision: validRev,
      enablePaseoTools: true,
      profiles: [
        { id: 'dup', name: 'A', provider: 'codex', model: 'm1' },
        { id: 'dup', name: 'B', provider: 'codex', model: 'm2' },
      ],
    }).success,
    false,
  );

  // Invalid skill slugs, empty skillMd, >256KB skillMd, >2MB total skills, overlapping upserted/deleted skills
  const oneRole = [{ id: 'r1', name: 'Role', provider: 'codex', model: 'm1' }];
  for (const badSkillInput of [
    { baseRevision: validRev, enablePaseoTools: true, profiles: oneRole, upsertedSkills: [{ name: '../evil', skillMd: '# x\n' }] },
    { baseRevision: validRev, enablePaseoTools: true, profiles: oneRole, upsertedSkills: [{ name: '.hidden', skillMd: '# x\n' }] },
    { baseRevision: validRev, enablePaseoTools: true, profiles: oneRole, deletedSkills: ['../evil'] },
    { baseRevision: validRev, enablePaseoTools: true, profiles: oneRole, deletedSkills: ['.hidden'] },
    { baseRevision: validRev, enablePaseoTools: true, profiles: oneRole, upsertedSkills: [{ name: 'ok', skillMd: '   \n\t  ' }] },
    { baseRevision: validRev, enablePaseoTools: true, profiles: oneRole, upsertedSkills: [{ name: 'ok', skillMd: 'a'.repeat(256 * 1024 + 1) }] },
    {
      baseRevision: validRev,
      enablePaseoTools: true,
      profiles: oneRole,
      upsertedSkills: Array.from({ length: 9 }, (_, i) => ({ name: `big-${i}`, skillMd: 'a'.repeat(240 * 1024) })),
    },
    {
      baseRevision: validRev,
      enablePaseoTools: true,
      profiles: oneRole,
      upsertedSkills: [{ name: 'overlap', skillMd: '# x\n' }],
      deletedSkills: ['overlap'],
    },
    {
      baseRevision: validRev,
      enablePaseoTools: true,
      profiles: oneRole,
      upsertedSkills: [
        { name: 'dup-skill', skillMd: '# a\n' },
        { name: 'dup-skill', skillMd: '# b\n' },
      ],
    },
    {
      baseRevision: 'not-a-sha',
      enablePaseoTools: true,
      profiles: oneRole,
    },
    {
      baseRevision: validRev,
      enablePaseoTools: true,
      profiles: oneRole,
      unexpectedField: true,
    },
  ]) {
    assert.equal(rpcs.hubKitPublishRpc.input.safeParse(badSkillInput).success, false);
  }

  // sanitizeCommitMessage strips control chars/NUL, normalizes CRLF, trims, truncates to 500 chars
  assert.equal(rpcs.sanitizeCommitMessage('  fix:\r\nhello\x00\x07world  '), 'fix:\nhelloworld');
  assert.equal(rpcs.sanitizeCommitMessage('   \n\t  '), undefined);
  assert.equal(rpcs.sanitizeCommitMessage(undefined), undefined);
  assert.equal(rpcs.sanitizeCommitMessage('a'.repeat(600))?.length, 500);
});

test('hubKitGetRpc and hubKitPublishRpc output schemas validate both success and error discriminated branches', () => {
  const rev1 = '1'.repeat(40);
  const rev2 = '2'.repeat(40);
  const sampleKit = {
    repository: 'https://example.invalid/acme/paseo-config.git',
    branch: 'main',
    baseRevision: rev2,
    fetchedAt: '2026-12-02T10:00:00Z',
    enablePaseoTools: true,
    profiles: [{ id: 'r1', name: 'Role 1', provider: 'codex', model: 'gpt-5.4-mini' }],
    skills: [{ name: 'paseo-auto-dev', skillMd: '# Skill\n', companionFiles: ['agents/openai.yaml'], sizeBytes: 8 }],
    writable: true,
    readOnlyReason: null,
    gitIdentityFallback: true,
  };
  assert.equal(rpcs.hubKitGetRpc.output.safeParse(sampleKit).success, true);
  assert.equal(
    rpcs.hubKitGetRpc.output.safeParse({
      ...sampleKit,
      baseRevision: null,
      fetchedAt: null,
      writable: false,
      readOnlyReason: 'offline',
      stale: true,
      error: 'network down',
    }).success,
    true,
  );
  assert.equal(rpcs.hubKitGetRpc.output.safeParse({ ...sampleKit, writable: 'yes' }).success, false);

  // ok: true branch
  assert.equal(
    rpcs.hubKitPublishRpc.output.safeParse({
      ok: true,
      unchanged: false,
      previousRevision: rev1,
      newRevision: rev2,
      commitShortSha: rev2.slice(0, 7),
      hubSource: {
        repository: sampleKit.repository,
        branch: 'main',
        sourceRevision: rev2,
        fetchedAt: '2026-12-02T10:00:00Z',
        error: null,
        profiles: sampleKit.profiles,
        skills: ['paseo-auto-dev'],
      },
      kit: sampleKit,
    }).success,
    true,
  );

  // ok: false branch with all error codes & optional remoteRevision
  for (const code of ['READ_ONLY', 'CONFLICT', 'VALIDATION_ERROR', 'AUTH_FAILED', 'PROTECTED_BRANCH', 'NETWORK_ERROR', 'UPSTREAM_UNREACHABLE', 'PUSH_FAILED']) {
    assert.equal(
      rpcs.hubKitPublishRpc.output.safeParse({
        ok: false,
        code,
        message: 'failed',
        ...(code === 'CONFLICT' ? { remoteRevision: rev2 } : {}),
      }).success,
      true,
    );
  }
  // Mismatched discriminated union branches rejected
  assert.equal(rpcs.hubKitPublishRpc.output.safeParse({ ok: true, code: 'CONFLICT', message: 'bad' }).success, false);
  assert.equal(rpcs.hubKitPublishRpc.output.safeParse({ ok: false, code: 'UNKNOWN_CODE', message: 'bad' }).success, false);
  assert.equal(rpcs.hubKitPublishRpc.output.safeParse({ ok: false, newRevision: rev2 }).success, false);
});

test('hubInspectRpc accepts optional scoped refresh, bounds IDs and keeps stripping unknown keys', () => {
  const { input } = rpcs.hubInspectRpc;
  const host = { targetServerId: 'srv_test' };
  assert.deepEqual(input.parse({ ...host, future: true }), host);
  assert.deepEqual(input.parse({ ...host, refreshProviders: [' codex '] }).refreshProviders, ['codex']);
  for (const refreshProviders of [[], [' '], ['x'.repeat(129)], Array(17).fill('x')]) {
    assert.equal(input.safeParse({ ...host, refreshProviders }).success, false);
  }
  assert.equal(input.safeParse({ ...host, refreshProviders: Array(16).fill('x'.repeat(128)) }).success, true);
});

test('hubInspectRpc output schema accepts both legacy payloads and rich multi-provider payloads with providers & modeId', () => {
  const legacyPayload = {
    inspectedAt: '2026-12-03T10:00:00Z',
    skillMounted: true,
    mcpEnabled: true,
    roleStatuses: [
      {
        id: 'r1',
        name: 'Role 1',
        expectedProvider: 'codex',
        expectedModel: 'gpt-5.4-mini',
        expectedThinking: 'high',
        installed: true,
        actualProvider: 'codex',
        actualModel: 'gpt-5.4-mini',
        actualThinking: 'high',
        state: 'synced',
      },
    ],
    detectedOverrides: {},
    autoMatchedOverrides: {},
    blockers: [],
    catalog: { codex: [{ id: 'gpt-5.4-mini', thinkingOptions: [] }] },
  };
  assert.equal(rpcs.hubInspectRpc.output.safeParse(legacyPayload).success, true);

  const multiProviderPayload = {
    ...legacyPayload,
    roleStatuses: [
      {
        ...legacyPayload.roleStatuses[0],
        expectedModeId: 'auto-review',
        actualProvider: 'antigravity',
        actualModel: 'claude-opus-5-5-high',
        actualThinking: null,
        actualModeId: 'full-access',
        state: 'adapted',
      },
    ],
    detectedOverrides: {
      r1: {
        provider: 'antigravity',
        model: 'claude-opus-5-5-high',
        thinkingOptionId: null,
        modeId: 'full-access',
      },
    },
    providers: [
      {
        id: 'antigravity',
        label: 'Antigravity',
        available: true,
        status: 'ready',
        enabled: true,
        defaultModeId: 'full-access',
        modes: [{ id: 'full-access', label: 'Full access' }],
        modelCount: 20,
      },
      {
        id: 'claude',
        label: 'Claude',
        available: false,
        status: 'unavailable',
        enabled: true,
        defaultModeId: 'auto',
        modes: [],
        modelCount: 0,
        error: null,
      },
    ],
  };
  assert.equal(rpcs.hubInspectRpc.output.safeParse(multiProviderPayload).success, true);
  const providers = multiProviderPayload.providers.map((entry, index) => ({
    ...entry, fetchedAt: index === 0 ? '2026-12-01T10:00:00Z' : null,
  }));
  for (const refreshOutcome of ['refreshed', 'snapshot_only', 'timeout', 'provider_error']) {
    assert.equal(CatalogRefreshOutcomeSchema.parse(refreshOutcome), refreshOutcome);
    const result = HubInspectOutputSchema.parse({ ...multiProviderPayload, providers, refreshOutcome });
    assert.deepEqual(result.providers, providers);
    assert.equal(result.refreshOutcome, refreshOutcome);
  }
  assert.equal(HubInspectOutputSchema.safeParse({ ...legacyPayload, refreshOutcome: 'unknown' }).success, false);
  assert.equal(HubInspectOutputSchema.safeParse({
    ...legacyPayload, providers: [{ ...providers[0], fetchedAt: 123 }],
  }).success, false);
});

test('hubKitGetRpc accepts mode cache_first/refresh and validates writableStatus & fromCache output fields', () => {
  assert.equal(rpcs.hubKitGetRpc.input.safeParse({ mode: 'cache_first', forceRefresh: false, checkWritable: true }).success, true);
  assert.equal(rpcs.hubKitGetRpc.input.safeParse({ mode: 'refresh', forceRefresh: true, checkWritable: true }).success, true);
  assert.equal(rpcs.hubKitGetRpc.input.safeParse({ mode: 'invalid_mode' }).success, false);
  const sample = {
    repository: 'https://github.com/org/repo.git',
    branch: 'main',
    baseRevision: 'a'.repeat(40),
    fetchedAt: '2026-12-03T17:00:00Z',
    enablePaseoTools: true,
    profiles: [{ id: 'r1', name: 'R1', provider: 'codex', model: 'm1' }],
    skills: [],
    writable: false,
    writableStatus: 'checking',
    fromCache: true,
    readOnlyReason: null,
  };
  assert.equal(rpcs.hubKitGetRpc.output.safeParse(sample).success, true);
  assert.equal(rpcs.hubKitGetRpc.output.safeParse({ ...sample, writableStatus: 'bogus' }).success, false);
});

test('settings canonicalRepoId, GIT_BRANCH_INVALID_RE, and validateExtendsRepositoryUrl enforce strict security boundaries', () => {
  assert.equal(DEFAULT_UPSTREAM_REPOSITORY, 'https://github.com/Scrates1/paseo-engineering.git');
  assert.equal(DEFAULT_UPSTREAM_BRANCH, 'main');
  assert.equal(GIT_BRANCH_INVALID_RE.test('main'), false);
  assert.equal(GIT_BRANCH_INVALID_RE.test('../bad'), true);
  assert.equal(GIT_BRANCH_INVALID_RE.test('-flag'), true);

  assert.equal(
    canonicalRepoId('  HTTPS://GitHub.COM/Scrates1/paseo-engineering.git/  '),
    'https://github.com/Scrates1/paseo-engineering',
  );
  assert.equal(
    canonicalRepoId('https://github.com/Scrates1/paseo-engineering'),
    canonicalRepoId(DEFAULT_UPSTREAM_REPOSITORY),
  );
  assert.equal(
    canonicalRepoId('git@GitHub.COM:Acme/Repo.git/'),
    'git@github.com:Acme/Repo',
  );

  // Valid production extends URLs
  assert.equal(validateExtendsRepositoryUrl('https://github.com/Scrates1/paseo-engineering.git'), null);
  assert.equal(validateExtendsRepositoryUrl('https://gitlab.example.com:8443/org/kit.git'), null);
  assert.equal(validateExtendsRepositoryUrl('git@github.com:Scrates1/paseo-engineering.git'), null);

  // Reject unsafe/malformed values in production mode
  for (const bad of [
    null,
    undefined,
    42,
    '',
    '   ',
    'https://github.com/a/' + 'x'.repeat(2050),
    'https://github.com/org/repo.git ',
    'https://github.com/org/re po.git',
    'https://github.com/org/repo\0.git',
    'https://github.com/org/repo\n.git',
    '-uhttps://github.com/org/repo.git',
    'https://github.com/org/../evil.git',
    'git@github.com:../evil.git',
    'file:///tmp/repo.git',
    'http://github.com/org/repo.git',
    'ssh://git@github.com/org/repo.git',
    'git://github.com/org/repo.git',
    'ext::sh -c id',
    'https://user:pass@github.com/org/repo.git',
    'https://token@github.com/org/repo.git',
    '/tmp/local-upstream.git',
    'C:\\repos\\upstream.git',
  ]) {
    assert.notEqual(
      validateExtendsRepositoryUrl(bad),
      null,
      `Expected production validateExtendsRepositoryUrl to reject: ${String(bad)}`,
    );
  }

  // allowLocalForTesting permits clean absolute POSIX/Windows paths while still rejecting unsafe schemes/traversal/flags
  assert.equal(validateExtendsRepositoryUrl('/tmp/upstream-repo.git', { allowLocalForTesting: true }), null);
  assert.equal(validateExtendsRepositoryUrl('C:\\repos\\upstream.git', { allowLocalForTesting: true }), null);
  assert.equal(validateExtendsRepositoryUrl('C:/repos/upstream.git', { allowLocalForTesting: true }), null);
  for (const stillBad of [
    'file:///tmp/upstream.git',
    '/tmp/../etc/passwd',
    '-/tmp/flag-injection',
    'ext::sh -c evil',
    'relative/path/repo.git',
    '/tmp/has space/repo.git',
  ]) {
    assert.notEqual(
      validateExtendsRepositoryUrl(stillBad, { allowLocalForTesting: true }),
      null,
      `Expected allowLocalForTesting to still reject: ${stillBad}`,
    );
  }
});

test('delta CoW HubKitPublishInputSchema, HubKitInitInputSchema, and layered HubKitGetOutputSchema validate cleanly', () => {
  const rev = 'a'.repeat(40);
  const roleA = { id: 'role_a', name: 'Role A', provider: 'codex', model: 'gpt-5.4' };

  // Delta-first CoW publish without profiles parses cleanly
  const deltaParsed = rpcs.hubKitPublishRpc.input.parse({
    baseRevision: rev,
    enablePaseoTools: true,
    upsertedProfiles: [roleA],
    deletedProfiles: ['old_private'],
    resetProfiles: ['upstream_override'],
    profileOrder: ['role_a', 'upstream_override'],
    upsertedSkills: [{ name: 'my-skill', skillMd: '# My Skill\n' }],
    deletedSkills: ['old-skill'],
    resetSkills: ['upstream-skill'],
    disabledUpstreamProfiles: ['hidden_role'],
    disabledUpstreamSkills: ['hidden-skill'],
    extends: { repository: DEFAULT_UPSTREAM_REPOSITORY, locale: 'zh-CN' },
  });
  assert.equal(deltaParsed.profiles, undefined);
  assert.equal(deltaParsed.extends?.branch, 'main');
  assert.equal(deltaParsed.extends?.locale, 'zh-CN');

  // Disconnect payload with materializeOnDisconnect
  const disconnectParsed = rpcs.hubKitPublishRpc.input.parse({
    baseRevision: rev,
    enablePaseoTools: true,
    extends: null,
    materializeOnDisconnect: true,
  });
  assert.equal(disconnectParsed.extends, null);
  assert.equal(disconnectParsed.materializeOnDisconnect, true);

  // Mutual exclusivity, disjointness, duplicate IDs, and RPC-level local-path rejection
  for (const bad of [
    { baseRevision: rev, enablePaseoTools: true, profiles: [roleA], upsertedProfiles: [roleA] },
    { baseRevision: rev, enablePaseoTools: true, profiles: [roleA], deletedProfiles: ['x'] },
    { baseRevision: rev, enablePaseoTools: true, upsertedProfiles: [roleA], deletedProfiles: ['role_a'] },
    { baseRevision: rev, enablePaseoTools: true, upsertedProfiles: [roleA], resetProfiles: ['role_a'] },
    { baseRevision: rev, enablePaseoTools: true, deletedProfiles: ['x'], resetProfiles: ['x'] },
    { baseRevision: rev, enablePaseoTools: true, upsertedProfiles: [roleA, roleA] },
    { baseRevision: rev, enablePaseoTools: true, resetProfiles: ['x', 'x'] },
    { baseRevision: rev, enablePaseoTools: true, profileOrder: ['a', 'a'] },
    { baseRevision: rev, enablePaseoTools: true, disabledUpstreamProfiles: ['a', 'a'] },
    { baseRevision: rev, enablePaseoTools: true, disabledUpstreamSkills: ['s1', 's1'] },
    { baseRevision: rev, enablePaseoTools: true, upsertedSkills: [{ name: 's1', skillMd: '# x\n' }], resetSkills: ['s1'] },
    { baseRevision: rev, enablePaseoTools: true, deletedSkills: ['s1'], resetSkills: ['s1'] },
    { baseRevision: rev, enablePaseoTools: true, resetSkills: ['s1', 's1'] },
    { baseRevision: rev, enablePaseoTools: true, extends: { repository: '/tmp/local.git', branch: 'main', locale: 'en' } },
    { baseRevision: rev, enablePaseoTools: true, extends: { repository: DEFAULT_UPSTREAM_REPOSITORY, branch: '../bad', locale: 'en' } },
    { baseRevision: rev, enablePaseoTools: true, extends: { repository: DEFAULT_UPSTREAM_REPOSITORY, branch: 'main', locale: 'fr' } },
  ]) {
    assert.equal(rpcs.hubKitPublishRpc.input.safeParse(bad).success, false);
  }

  // HubKitInitInputSchema backward compatibility ({}, undefined) & validation
  assert.deepEqual(rpcs.hubKitInitRpc.input.parse({}), { mode: 'extends', locale: 'en' });
  assert.deepEqual(rpcs.hubKitInitRpc.input.parse(undefined), { mode: 'extends', locale: 'en' });
  assert.deepEqual(rpcs.hubKitInitRpc.input.parse({ mode: 'minimal' }), { mode: 'minimal', locale: 'en' });
  assert.deepEqual(
    rpcs.hubKitInitRpc.input.parse({
      mode: 'extends',
      locale: 'zh-CN',
      upstreamRepository: DEFAULT_UPSTREAM_REPOSITORY,
      upstreamBranch: 'main',
    }),
    {
      mode: 'extends',
      locale: 'zh-CN',
      upstreamRepository: DEFAULT_UPSTREAM_REPOSITORY,
      upstreamBranch: 'main',
    },
  );
  assert.equal(rpcs.hubKitInitRpc.input.safeParse({ upstreamRepository: '/tmp/local.git' }).success, false);
  assert.equal(rpcs.hubKitInitRpc.input.safeParse({ mode: 'invalid' }).success, false);
  assert.equal(rpcs.hubKitInitRpc.input.safeParse({ locale: 'ja' }).success, false);

  // Layered HubKitGetOutputSchema & RoleInspection suggestedMatch
  const layeredKit = {
    repository: 'https://github.com/org/private-kit.git',
    branch: 'main',
    baseRevision: rev,
    effectiveRevision: `${rev}+${'b'.repeat(40)}`,
    fetchedAt: '2026-12-05T10:00:00Z',
    enablePaseoTools: true,
    profiles: [roleA],
    profileOrigins: { role_a: 'override' },
    skills: [
      {
        name: 'paseo-engineering',
        skillMd: '# Skill\n',
        companionFiles: ['scripts/flow.py'],
        sizeBytes: 8,
        origin: 'upstream',
      },
    ],
    extends: { repository: DEFAULT_UPSTREAM_REPOSITORY, branch: 'main', locale: 'zh-CN' },
    upstream: {
      repository: DEFAULT_UPSTREAM_REPOSITORY,
      branch: 'main',
      locale: 'zh-CN',
      revision: 'b'.repeat(40),
      fetchedAt: '2026-12-05T10:00:00Z',
      stale: false,
      warning: null,
      warningCode: null,
    },
    disabledUpstreamProfiles: [
      { id: 'hidden_1', name: 'Hidden', provider: 'codex', model: 'gpt-5.4', missingFromUpstream: true },
    ],
    disabledUpstreamSkills: [
      { name: 'old-skill', companionFiles: [], missingFromUpstream: true },
    ],
    writable: false,
    readOnlyReason: 'trial',
    readOnlyCode: 'TRIAL_UPSTREAM_ONLY',
  };
  assert.equal(rpcs.hubKitGetRpc.output.safeParse(layeredKit).success, true);
  assert.equal(
    rpcs.hubInspectRpc.output.safeParse({
      inspectedAt: '2026-12-05T10:00:00Z',
      skillMounted: true,
      mcpEnabled: true,
      roleStatuses: [
        {
          id: 'r1',
          name: 'Role 1',
          expectedProvider: 'claude',
          expectedModel: 'claude-opus-4-6',
          expectedThinking: 'high',
          installed: false,
          actualProvider: null,
          actualModel: null,
          actualThinking: null,
          state: 'blocked',
          autoMatch: null,
          suggestedMatch: {
            provider: 'antigravity',
            model: 'claude-opus-5-5-high',
            modeId: 'full-access',
            thinkingOptionId: null,
          },
        },
      ],
      detectedOverrides: {},
      autoMatchedOverrides: {},
      blockers: [],
      catalog: {},
    }).success,
    true,
  );

  // Shared System Prompt contract schema fields & tri-state publish normalization
  assert.equal(
    rpcs.hubKitGetRpc.output.safeParse({
      ...layeredKit,
      appendSystemPrompt: 'Read {{SKILL_PATH:paseo-engineering}} first.',
      appendSystemPromptOrigin: 'override',
      upstreamAppendSystemPrompt: 'Upstream base prompt.',
      promptLocale: 'zh-CN',
    }).success,
    true,
  );
  assert.equal(
    rpcs.hubKitGetRpc.output.safeParse({
      ...layeredKit,
      appendSystemPromptOrigin: 'invalid_origin',
    }).success,
    false,
  );

  const validBase = {
    baseRevision: 'a'.repeat(40),
    enablePaseoTools: true,
  };
  const omittedPrompt = rpcs.hubKitPublishRpc.input.parse(validBase);
  assert.equal(omittedPrompt.appendSystemPrompt, undefined);

  const nullPrompt = rpcs.hubKitPublishRpc.input.parse({
    ...validBase,
    appendSystemPrompt: null,
  });
  assert.equal(nullPrompt.appendSystemPrompt, null);

  const blankPrompt = rpcs.hubKitPublishRpc.input.parse({
    ...validBase,
    appendSystemPrompt: '   \r\n  ',
  });
  assert.equal(blankPrompt.appendSystemPrompt, null);

  const normalizedPrompt = rpcs.hubKitPublishRpc.input.parse({
    ...validBase,
    appendSystemPrompt: '  Read {{SKILL_PATH:paseo-engineering}}\r\nUnder {{SKILLS_DIR}}  ',
  });
  assert.equal(
    normalizedPrompt.appendSystemPrompt,
    'Read {{SKILL_PATH:paseo-engineering}}\nUnder {{SKILLS_DIR}}',
  );

  for (const invalidPrompt of [
    'bad <!-- paseo-shared:start --> marker',
    'broken {{SKILL_PATH:bad name}} slug',
    'unclosed {{SKILL_PATH:foo',
    'nul\0byte',
    'x'.repeat(rpcs.MAX_APPEND_SYSTEM_PROMPT_CHARS + 1),
  ]) {
    assert.equal(
      rpcs.hubKitPublishRpc.input.safeParse({
        ...validBase,
        appendSystemPrompt: invalidPrompt,
      }).success,
      false,
      `expected publish input rejection for: ${invalidPrompt.slice(0, 40)}`,
    );
  }

  // Paseo 0.20+ host settings z.json() compatibility: PolicySchema must strip explicit undefined keys
  const parsedPolicy = PolicySchema.parse({
    repository: 'https://example.invalid/team/kit.git',
    branch: 'main',
    hubAutoPush: true,
    intervalMinutes: 15,
    hubAutoPushPausedServerIds: [],
    excludedServerIds: [],
    locale: undefined,
  });
  assert.equal('locale' in parsedPolicy, false);
  assert.equal(z.json().safeParse(parsedPolicy).success, true);
});
