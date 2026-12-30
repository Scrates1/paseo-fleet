import test from 'node:test';
import assert from 'node:assert/strict';
import './setup.ts';
import type { KitDraft } from '../client/kit-model.ts';
const {
  aggregateFleetCatalog,
  areRolesEqual,
  cloneKitDraft,
  computeKitDiff,
  computeRoleFleetSummary,
  countLines,
  createNewSkillTemplate,
  formatBytes,
  formatCopyableDraft,
  formatModeOption,
  formatThinkingLabel,
  formatThinkingShortLabel,
  generateDefaultCommitMessage,
  generateRoleId,
  inferModelFamily,
  isModelConfigAvailableOnHost,
  normalizeRoleForSave,
  normalizeSkillMarkdown,
  parseSkillFrontmatter,
  validateKitDraft,
  validateRoleDraft,
  validateSkillDraft,
} = await import('../client/kit-model.ts');

test('parseSkillFrontmatter parses standard YAML, quotes, multi-line scalars, extra keys, CRLF, missing and unclosed frontmatter', () => {
  const std = parseSkillFrontmatter(
    '---\nname: "code-review"\ndescription: \'Review pull requests carefully\'\nauthor: Alice\n# comment\nversion: 2\n---\n\n# Heading\nBody line\n',
  );
  assert.equal(std.hasFrontmatter, true);
  assert.equal(std.name, 'code-review');
  assert.equal(std.description, 'Review pull requests carefully');
  assert.deepEqual(std.extras, [
    { key: 'author', value: 'Alice' },
    { key: 'version', value: '2' },
  ]);
  assert.equal(std.body, '# Heading\nBody line\n');

  // Multi-line folded description + CRLF
  const multiline = parseSkillFrontmatter(
    '---\r\nname: multi\r\ndescription: >\r\n  First sentence.\r\n  Second sentence.\r\n---\r\n\r\nBody\r\n',
  );
  assert.equal(multiline.hasFrontmatter, true);
  assert.equal(multiline.name, 'multi');
  assert.equal(multiline.description, 'First sentence. Second sentence.');
  assert.equal(multiline.body, 'Body\n');

  // No frontmatter
  const plain = parseSkillFrontmatter('# Just Markdown\nHello\n');
  assert.equal(plain.hasFrontmatter, false);
  assert.equal(plain.body, '# Just Markdown\nHello\n');

  // Unclosed ---
  const unclosed = parseSkillFrontmatter('---\nname: broken\n# Still body\n');
  assert.equal(unclosed.hasFrontmatter, false);
  assert.equal(unclosed.body, '---\nname: broken\n# Still body\n');
});

test('createNewSkillTemplate, countLines, formatBytes, normalizeSkillMarkdown, and normalizeRoleForSave work consistently', () => {
  const tpl = createNewSkillTemplate('sql-audit', 'Inspect SQL migrations safely');
  const parsed = parseSkillFrontmatter(tpl);
  assert.equal(parsed.hasFrontmatter, true);
  assert.equal(parsed.name, 'sql-audit');
  assert.equal(parsed.description, 'Inspect SQL migrations safely');
  assert.match(parsed.body, /# sql-audit/);

  const fallbackTpl = createNewSkillTemplate('   ');
  assert.equal(parseSkillFrontmatter(fallbackTpl).name, 'new-skill');

  assert.equal(countLines(''), 0);
  assert.equal(countLines('\n'), 1);
  assert.equal(countLines('a\nb'), 2);
  assert.equal(countLines('a\nb\n'), 2);
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2.0 KB');
  assert.equal(formatBytes(2 * 1024 * 1024), '2.00 MB');
  assert.equal(normalizeSkillMarkdown('a\r\nb'), 'a\nb\n');

  const raw = {
    id: '  role_a  ',
    name: '  Role A ',
    provider: ' codex ',
    model: ' gpt-5.4-mini ',
    modeId: '   ',
    thinkingOptionId: null,
    notes: 'legacy notes dropped',
    systemPrompt: '  line1\r\nline2  ',
    featureValues: { nested: { flag: true } },
    fallbackModels: ['gpt-5.3-mini'],
  };
  const norm = normalizeRoleForSave(raw);
  assert.deepEqual(norm, {
    id: 'role_a',
    name: 'Role A',
    provider: 'codex',
    model: 'gpt-5.4-mini',
    systemPrompt: 'line1\nline2',
    featureValues: { nested: { flag: true } },
    fallbackModels: ['gpt-5.3-mini'],
  });
  // Deep-clone check: mutating source must not mutate normalized copy
  raw.featureValues.nested.flag = false;
  assert.equal(norm.featureValues.nested.flag, true);
  assert.equal(areRolesEqual(norm, { ...norm, modeId: '', thinkingOptionId: null }), true);
});

test('validateRoleDraft, validateSkillDraft, and validateKitDraft enforce all boundaries including normalized 256KB & lone surrogates', () => {
  assert.equal(
    validateRoleDraft({ id: 'role_1', name: 'R1', provider: 'codex', model: 'm1' }, ['existing']),
    null,
  );
  assert.match(String(validateRoleDraft({ id: '', name: 'R', provider: 'codex', model: 'm1' }, [])), /角色标识/);
  assert.match(String(validateRoleDraft({ id: 'bad id', name: 'R', provider: 'codex', model: 'm1' }, [])), /角色标识/);
  assert.match(String(validateRoleDraft({ id: 'dup', name: 'R', provider: 'codex', model: 'm1' }, ['dup'])), /已存在/);
  // Editing same role with same ID is allowed
  assert.equal(
    validateRoleDraft({ id: 'dup', name: 'R', provider: 'codex', model: 'm1' }, ['dup'], 'dup'),
    null,
  );
  assert.match(String(validateRoleDraft({ id: 'r1', name: ' ', provider: 'codex', model: 'm1' }, [])), /显示名称/);
  assert.match(String(validateRoleDraft({ id: 'r1', name: 'R', provider: '', model: 'm1' }, [])), /AI 服务商/);
  assert.match(String(validateRoleDraft({ id: 'r1', name: 'R', provider: 'codex', model: '' }, [])), /默认模型/);

  // Skill draft validation
  assert.equal(validateSkillDraft('code-review', '# ok\n', ['paseo-auto-dev']), null);
  assert.match(String(validateSkillDraft('../evil', '# ok\n', [])), /技能名称/);
  assert.match(String(validateSkillDraft('.hidden', '# ok\n', [])), /技能名称/);
  assert.match(String(validateSkillDraft('dup', '# ok\n', ['dup'])), /已存在/);
  assert.equal(validateSkillDraft('dup', '# ok\n', ['dup'], 'dup'), null);
  assert.match(String(validateSkillDraft('ok', '   \n ', [])), /不能为空/);
  assert.match(String(validateSkillDraft('ok', 'bad\0nul', [])), /非法字符/);
  assert.match(String(validateSkillDraft('ok', 'bad\uD800surrogate', [])), /非法字符/);
  // Exact 256KB WITHOUT trailing newline becomes 256KB + 1 byte after normalizeSkillMarkdown -> caught!
  assert.match(String(validateSkillDraft('ok', 'a'.repeat(256 * 1024), [])), /256 KB/);
  assert.equal(validateSkillDraft('ok', 'a'.repeat(256 * 1024 - 1), []), null);

  // Kit draft validation
  const emptyKit: KitDraft = { enablePaseoTools: true, profiles: [], skills: [] };
  const emptyErrs = validateKitDraft(emptyKit);
  assert.ok(emptyErrs.some((e) => e.includes('至少需要保留 1 个共享角色')));
  assert.ok(emptyErrs.some((e) => e.includes('至少需要保留 1 个共享技能')));

  const oversizedKit: KitDraft = {
    enablePaseoTools: true,
    profiles: [{ id: 'r1', name: 'R1', provider: 'codex', model: 'm1' }],
    skills: Array.from({ length: 9 }, (_, i) => ({
      name: `skill-${i}`,
      skillMd: 'a'.repeat(240 * 1024) + '\n',
      companionFiles: [],
      sizeBytes: 240 * 1024 + 1,
    })),
  };
  assert.ok(validateKitDraft(oversizedKit).some((e) => e.includes('2 MB')));

  const surrogateKit: KitDraft = {
    enablePaseoTools: true,
    profiles: [{ id: 'r1', name: 'R1', provider: 'codex', model: 'm1' }],
    skills: [{ name: 's1', skillMd: 'hi\uDC00', companionFiles: [], sizeBytes: 5 }],
  };
  assert.ok(validateKitDraft(surrogateKit).some((e) => e.includes('非法字符')));
});

test('computeKitDiff, generateDefaultCommitMessage, and formatCopyableDraft cover add/update/delete/reorder/tools/unchanged and delta skills', () => {
  const base: KitDraft = cloneKitDraft({
    enablePaseoTools: true,
    profiles: [
      {
        id: 'coord',
        name: '协调',
        provider: 'codex',
        model: 'gpt-5.4',
        modeId: 'auto-review',
        thinkingOptionId: 'high',
        systemPrompt: 'Coord prompt',
        featureValues: { a: 1 },
      },
      {
        id: 'worker',
        name: '执行',
        provider: 'codex',
        model: 'gpt-5.4-mini',
        thinkingOptionId: 'high',
      },
    ],
    skills: [
      { name: 'paseo-auto-dev', skillMd: '# Main\nLine 2\n', companionFiles: ['agents/openai.yaml'], sizeBytes: 14 },
      { name: 'old-skill', skillMd: '# Old\n', companionFiles: [], sizeBytes: 6 },
    ],
  });

  // 1. Unchanged (even with CRLF vs LF or missing trailing newline)
  const sameCrlf = cloneKitDraft(base);
  sameCrlf.skills[0].skillMd = '# Main\r\nLine 2';
  const noopDiff = computeKitDiff(base, sameCrlf);
  assert.equal(noopDiff.dirty, false);
  assert.equal(noopDiff.upsertedSkills.length, 0);
  assert.equal(noopDiff.deletedSkills.length, 0);
  assert.equal(noopDiff.compactSummary, '暂无未保存改动');
  assert.equal(generateDefaultCommitMessage(noopDiff), 'chore(kit): update shared kit');

  // 2. Reorder only
  const reordered = cloneKitDraft(base);
  reordered.profiles.reverse();
  const reorderDiff = computeKitDiff(base, reordered);
  assert.equal(reorderDiff.dirty, true);
  assert.equal(reorderDiff.rolesReordered, true);
  assert.match(generateDefaultCommitMessage(reorderDiff), /reorder roles/);

  // 3. Extension-only update on role
  const extEdit = cloneKitDraft(base);
  extEdit.profiles[0].featureValues = { a: 2 };
  const extDiff = computeKitDiff(base, extEdit);
  assert.equal(extDiff.dirty, true);
  assert.ok(extDiff.lines.some((l) => l.includes('扩展字段已更新')));

  // 4. Full composite edit: update coord, delete worker, add tester, update paseo-auto-dev, delete old-skill, add code-review, toggle tools
  const edited = cloneKitDraft(base);
  edited.enablePaseoTools = false;
  edited.profiles[0] = {
    ...edited.profiles[0],
    name: '新协调',
    model: 'gpt-5.5',
    thinkingOptionId: 'xhigh',
    modeId: 'full-access',
    systemPrompt: 'Updated prompt',
  };
  edited.profiles = [
    edited.profiles[0],
    { id: 'tester', name: '测试', provider: 'codex', model: 'gpt-5.4-mini' },
  ];
  edited.skills = [
    { name: 'code-review', skillMd: '# Review\nLine 2', companionFiles: [], sizeBytes: 15 },
    { name: 'paseo-auto-dev', skillMd: '# Main\nLine 2\nLine 3\n', companionFiles: ['agents/openai.yaml'], sizeBytes: 21 },
  ];

  const diff = computeKitDiff(base, edited);
  assert.equal(diff.dirty, true);
  assert.deepEqual(diff.rolesAdded, ['tester']);
  assert.deepEqual(diff.rolesUpdated, ['coord']);
  assert.deepEqual(diff.rolesDeleted, ['worker']);
  assert.deepEqual(diff.skillsAdded, ['code-review']);
  assert.deepEqual(diff.skillsUpdated, ['paseo-auto-dev']);
  assert.deepEqual(diff.skillsDeleted, ['old-skill']);
  assert.equal(diff.toolsChanged, true);
  assert.deepEqual(
    diff.upsertedSkills.map((s) => s.name),
    ['code-review', 'paseo-auto-dev'],
  );
  assert.equal(diff.upsertedSkills[0].skillMd, '# Review\nLine 2\n');
  assert.deepEqual(diff.deletedSkills, ['old-skill']);
  assert.ok(diff.lines.some((l) => l.includes('MCP 工具自动注入：开启 → 关闭')));
  assert.ok(diff.lines.some((l) => l.includes('+1 行')));

  const msg = generateDefaultCommitMessage(diff);
  assert.ok(msg.startsWith('chore(kit): '));
  assert.ok(msg.length <= 120);
  assert.match(msg, /add role tester/);
  assert.match(msg, /update role coord/);

  const backup = formatCopyableDraft(edited, diff);
  assert.match(backup, /# Paseo 共享套件未提交草稿备份/);
  assert.match(backup, /"enable_paseo_tools": false/);
  assert.match(backup, /## skills\/code-review\/SKILL\.md/);
  assert.match(backup, /## skills\/paseo-auto-dev\/SKILL\.md/);
  assert.doesNotMatch(backup, /## skills\/old-skill\/SKILL\.md/);
});

test('aggregateFleetCatalog merges providers, deduplicates models & thinking options across hosts, and sorts deterministically', () => {
  const agg = aggregateFleetCatalog({
    hostA: undefined,
    hostB: {
      inspectedAt: '2026-12-02T10:00:00Z',
      skillMounted: true,
      mcpEnabled: true,
      roleStatuses: [],
      detectedOverrides: {},
      blockers: [],
      catalog: {
        codex: [
          { id: 'gpt-5.4-mini', thinkingOptions: [{ id: 'high', label: 'High' }] },
          { id: 'gpt-5.4', thinkingOptions: [{ id: 'medium', label: 'Medium' }] },
        ],
        anthropic: [{ id: 'claude-sonnet', thinkingOptions: [] }],
      },
    },
    hostC: {
      inspectedAt: '2026-12-02T10:00:00Z',
      skillMounted: true,
      mcpEnabled: true,
      roleStatuses: [],
      detectedOverrides: {},
      blockers: [],
      catalog: {
        codex: [
          {
            id: 'gpt-5.4-mini',
            thinkingOptions: [
              { id: 'high', label: 'High Dup' },
              { id: 'xhigh', label: 'Extra High' },
            ],
          },
        ],
      },
    },
  });

  assert.deepEqual(agg.providers, ['anthropic', 'codex']);
  assert.deepEqual(
    agg.modelsByProvider.codex.map((m) => m.id),
    ['gpt-5.4', 'gpt-5.4-mini'],
  );
  assert.deepEqual(agg.modelsByProvider.codex[1].thinkingOptions, [
    { id: 'high', label: 'High' },
    { id: 'xhigh', label: 'Extra High' },
  ]);
  assert.deepEqual(agg.modelsByProvider.anthropic, [{
    id: 'claude-sonnet',
    thinkingOptions: [],
    availableHostCount: 1,
    observedHostCount: 1,
    availableHostIds: ['hostB'],
  }]);
});

test('aggregateFleetCatalog aggregates providerDetails (host counts, labels, modes, defaultModeId) and readable model metadata', () => {
  const agg = aggregateFleetCatalog({
    host1: {
      inspectedAt: '2026-12-03T10:00:00Z',
      skillMounted: true,
      mcpEnabled: true,
      roleStatuses: [],
      detectedOverrides: {},
      blockers: [],
      catalog: {
        codex: [{ id: 'gpt-5.4-mini', label: 'GPT-5.4 Mini', isDefault: true, thinkingOptions: [{ id: 'high', label: 'High' }] }],
        antigravity: [
          { id: 'claude-opus-5-5-high', label: 'Claude Opus 5.5 (High)', thinkingOptions: [] },
          { id: 'gemini-2.5-flash-high', label: 'Gemini 2.5 Flash (High)', thinkingOptions: [] },
        ],
      },
      providers: [
        {
          id: 'codex',
          label: 'Codex',
          available: true,
          status: 'ready',
          enabled: true,
          defaultModeId: 'auto-review',
          modes: [
            { id: 'auto-review', label: 'Auto-review' },
            { id: 'full-access', label: 'Full Access' },
          ],
          modelCount: 1,
        },
        {
          id: 'antigravity',
          label: 'Antigravity',
          available: true,
          status: 'ready',
          enabled: true,
          defaultModeId: 'full-access',
          modes: [{ id: 'full-access', label: 'Full access' }],
          modelCount: 2,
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
        },
      ],
    },
    host2: {
      inspectedAt: '2026-12-03T10:00:00Z',
      skillMounted: true,
      mcpEnabled: true,
      roleStatuses: [],
      detectedOverrides: {},
      blockers: [],
      catalog: {
        codex: [{ id: 'gpt-5.4-mini', label: 'GPT-5.4 Mini', thinkingOptions: [{ id: 'xhigh', label: 'Extra High' }] }],
      },
      providers: [
        {
          id: 'codex',
          label: 'Codex',
          available: true,
          status: 'ready',
          enabled: true,
          defaultModeId: 'auto-review',
          modes: [{ id: 'default', label: 'Default Permissions' }],
          modelCount: 1,
        },
        {
          id: 'antigravity',
          label: 'Antigravity',
          available: false,
          status: 'unavailable',
          enabled: true,
          defaultModeId: 'full-access',
          modes: [],
          modelCount: 0,
        },
      ],
    },
  });

  assert.deepEqual(agg.providers, ['antigravity', 'codex']);
  assert.equal(agg.inspectedHostCount, 2);
  assert.equal(agg.providerDetails?.codex.availableHostCount, 2);
  assert.equal(agg.providerDetails?.antigravity.availableHostCount, 1);
  assert.equal(agg.providerDetails?.claude.availableHostCount, 0);
  assert.equal(agg.providerDetails?.antigravity.defaultModeId, 'full-access');
  assert.deepEqual(agg.providerDetails?.codex.modes.map((m) => m.id), ['auto-review', 'full-access', 'default']);
  assert.equal(agg.modelsByProvider.antigravity[0].label, 'Claude Opus 5.5 (High)');
  assert.equal(agg.modelsByProvider.codex[0].isDefault, true);
});

test('generateRoleId slugs ASCII names, falls back stably for pure Chinese names, and deduplicates', () => {
  assert.equal(generateRoleId('Code Reviewer', []), 'code_reviewer');
  assert.equal(generateRoleId('Code Reviewer', ['code_reviewer']), 'code_reviewer_2');
  assert.equal(generateRoleId('Code Reviewer', ['code_reviewer', 'code_reviewer_2']), 'code_reviewer_3');
  assert.equal(generateRoleId('资深架构师', [], 'role_abc123'), 'role_abc123');
  assert.equal(generateRoleId('资深架构师', ['role_abc123'], 'role_abc123'), 'role_abc123_2');
  assert.match(generateRoleId('测试角色', []), /^[a-z0-9][a-z0-9_-]{0,63}$/);
});

test('inferModelFamily classifies major model families cleanly', () => {
  assert.equal(inferModelFamily({ id: 'claude-opus-4-6', label: 'Claude Opus 4.6' }), 'Claude');
  assert.equal(inferModelFamily({ id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' }), 'Gemini');
  assert.equal(inferModelFamily({ id: 'gpt-5.4-mini', label: 'GPT-5.4 Mini' }), 'GPT');
  assert.equal(inferModelFamily({ id: 'o4-mini', label: 'o4-mini' }), 'GPT');
  assert.equal(inferModelFamily({ id: 'deepseek-r1' }), 'DeepSeek');
  assert.equal(inferModelFamily({ id: 'qwen-3-coder' }), 'Qwen');
  assert.equal(inferModelFamily({ id: 'llama-4-maverick' }), 'Llama');
  assert.equal(inferModelFamily({ id: 'custom-v1' }), '其他');
});

test('isModelConfigAvailableOnHost validates provider availability, model presence, thinkingOptions, and modeId matching server', () => {
  const live: any = {
    providers: [
      { id: 'codex', available: true, modes: [{ id: 'auto-review' }, { id: 'full-access' }] },
      { id: 'claude', available: false, modes: [{ id: 'auto' }] },
    ],
    catalog: {
      codex: [
        { id: 'gpt-5.4-mini', thinkingOptions: [{ id: 'low' }, { id: 'high' }] },
        { id: 'gpt-5.4-nano', thinkingOptions: [] },
      ],
      claude: [{ id: 'claude-opus-4-6', thinkingOptions: [] }],
    },
  };
  assert.equal(isModelConfigAvailableOnHost({ provider: 'codex', model: 'gpt-5.4-mini', thinkingOptionId: 'high', modeId: 'auto-review' }, live), true);
  assert.equal(isModelConfigAvailableOnHost({ provider: 'codex', model: 'gpt-5.4-mini', thinkingOptionId: 'xhigh' }, live), false);
  assert.equal(isModelConfigAvailableOnHost({ provider: 'codex', model: 'gpt-5.4-nano', thinkingOptionId: 'high' }, live), false);
  assert.equal(isModelConfigAvailableOnHost({ provider: 'codex', model: 'gpt-5.4-nano', thinkingOptionId: '' }, live), true);
  assert.equal(isModelConfigAvailableOnHost({ provider: 'codex', model: 'gpt-5.4-mini', modeId: 'unknown-mode' }, live), false);
  assert.equal(isModelConfigAvailableOnHost({ provider: 'codex', model: 'missing-model' }, live), false);
  assert.equal(isModelConfigAvailableOnHost({ provider: 'claude', model: 'claude-opus-4-6' }, live), false);
  assert.equal(isModelConfigAvailableOnHost({ provider: 'codex', model: 'gpt-5.4-mini' }, undefined), false);
});

test('computeRoleFleetSummary distinguishes all-synced, adapted per-host dots, attention blockers, and offline hosts', () => {
  const role = { id: 'r1', name: '架构师', provider: 'codex', model: 'gpt-5.4-mini' };
  const mkHost = (id: string, label: string, online: boolean, rs?: any): any => ({
    host: { serverId: id, label, hasRealServerId: true, status: online ? 'online' : 'offline' },
    online,
    excluded: false,
    live: rs ? { roleStatuses: [rs] } : undefined,
  });

  const allSynced = computeRoleFleetSummary(role, [
    mkHost('s1', 'hub', true, { id: 'r1', state: 'synced' }),
    mkHost('s2', 'win', true, { id: 'r1', state: 'synced' }),
  ]);
  assert.equal(allSynced.tone, 'success');
  assert.equal(allSynced.summaryText, '2 台已同步');

  const mixed = computeRoleFleetSummary(role, [
    mkHost('s1', 'hub', true, { id: 'r1', state: 'synced' }),
    mkHost('s2', 'win', true, { id: 'r1', state: 'adapted', actualModel: 'gemini-2.5-flash' }),
  ]);
  assert.equal(mixed.tone, 'warning');
  assert.equal(mixed.adaptedCount, 1);
  assert.equal(mixed.summaryText, '1 台默认 · 1 台独立模型');

  const blocked = computeRoleFleetSummary(role, [
    mkHost('s1', 'hub', true, { id: 'r1', state: 'synced' }),
    mkHost('s2', 'win', true, { id: 'r1', state: 'blocked' }),
  ]);
  assert.equal(blocked.tone, 'danger');
  assert.deepEqual(blocked.attentionHosts, ['win']);
  assert.match(blocked.summaryText, /1 台需选模型/);

  const missing = computeRoleFleetSummary(role, [
    mkHost('s1', 'hub', true, { id: 'r1', state: 'synced' }),
    mkHost('s2', 'win', true, { id: 'r1', state: 'missing' }),
  ]);
  assert.equal(missing.tone, 'accent');
  assert.equal(missing.pendingCount, 1);
  assert.match(missing.summaryText, /1 台待同步/);
});

test('formatModeOption, formatThinkingLabel, and formatThinkingShortLabel produce friendly bilingual labels', () => {
  const autoRev = formatModeOption('auto-review', 'Auto-review');
  assert.equal(autoRev.label, 'Auto-review');
  assert.equal(autoRev.sublabel, '自动审查并执行');
  assert.equal(autoRev.shortLabel, 'Auto-review');

  const fullAccess = formatModeOption('full-access');
  assert.equal(fullAccess.label, 'Full Access');
  assert.equal(fullAccess.sublabel, '完全自主执行');

  const customMode = formatModeOption('custom-mode', 'Custom Mode', '自定义描述');
  assert.equal(customMode.label, 'Custom Mode');
  assert.equal(customMode.sublabel, '自定义描述');

  assert.equal(formatThinkingLabel('high', 'High'), '高 (High)');
  assert.equal(formatThinkingLabel('medium'), '中 (Medium)');
  assert.equal(formatThinkingLabel('xhigh', 'xhigh'), '极高 (Extra)');
  assert.equal(formatThinkingLabel('turbo', 'Turbo'), 'Turbo');

  assert.equal(formatThinkingShortLabel('high'), '高');
  assert.equal(formatThinkingShortLabel('low'), '低');
  assert.equal(formatThinkingShortLabel('custom'), 'custom');
});
