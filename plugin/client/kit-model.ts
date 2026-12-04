import {
  LONE_SURROGATE_RE,
  PROFILE_ID_RE,
  SKILL_SLUG_RE,
  sanitizeKitProfile,
  utf8ByteLength,
  type KitSkillItem,
} from '../shared/contracts.ts';
import {
  formatProviderLabel,
  inferModelFamily as inferSharedModelFamily,
  type ProviderModeOption,
} from '../shared/remote-ops.ts';
import type { HostViewModel, LiveHostInspection } from './fleet-model.ts';
import { createStaticTranslator, type TranslateFn } from './i18n-resources.ts';

const defaultZhTranslator = createStaticTranslator('zh-CN');

export { inferSharedModelFamily };

export type KitTab = 'roles' | 'skills' | 'tools';

export interface KitProfile {
  id: string;
  name: string;
  provider: string;
  model: string;
  modeId?: string;
  thinkingOptionId?: string | null;
  notes?: string;
  [key: string]: any;
}

export interface KitSkillDraft {
  name: string;
  skillMd: string;
  companionFiles: string[];
  sizeBytes: number;
}

export interface KitDraft {
  enablePaseoTools: boolean;
  profiles: KitProfile[];
  skills: KitSkillDraft[];
}

export interface ParsedFrontmatter {
  hasFrontmatter: boolean;
  name?: string;
  description?: string;
  extras: Array<{ key: string; value: string }>;
  body: string;
}

export interface KitDiffSummary {
  dirty: boolean;
  rolesAdded: string[];
  rolesUpdated: string[];
  rolesDeleted: string[];
  rolesReordered: boolean;
  skillsAdded: string[];
  skillsUpdated: string[];
  skillsDeleted: string[];
  toolsChanged: boolean;
  lines: string[];
  compactSummary: string;
  upsertedSkills: Array<{ name: string; skillMd: string }>;
  deletedSkills: string[];
}

export interface FleetCatalogModel {
  id: string;
  label?: string;
  description?: string;
  isDefault?: boolean;
  defaultThinkingOptionId?: string | null;
  thinkingOptions: Array<{ id: string; label: string }>;
}

export interface FleetProviderMeta {
  id: string;
  label: string;
  availableHostCount: number;
  totalHostCount: number;
  defaultModeId: string | null;
  modes: ProviderModeOption[];
  modelCount: number;
}

export interface FleetCatalogAggregate {
  providers: string[];
  providerDetails?: Record<string, FleetProviderMeta>;
  inspectedHostCount?: number;
  modelsByProvider: Record<string, FleetCatalogModel[]>;
}

export const KNOWN_PASEO_PROVIDER_IDS = [
  'codex',
  'antigravity',
  'claude',
  'copilot',
  'opencode',
  'pi',
  'omp',
  'muse',
] as const;

export const KNOWN_PROVIDER_FALLBACK_MODES: Readonly<
  Record<string, { defaultModeId: string | null; modes: readonly ProviderModeOption[] }>
> = {
  codex: {
    defaultModeId: 'auto-review',
    modes: [
      { id: 'default', label: 'Default Permissions' },
      { id: 'auto-review', label: 'Auto-review' },
      { id: 'full-access', label: 'Full Access' },
    ],
  },
  antigravity: {
    defaultModeId: 'full-access',
    modes: [{ id: 'full-access', label: 'Full access' }],
  },
  claude: {
    defaultModeId: 'auto',
    modes: [
      { id: 'default', label: 'Default' },
      { id: 'auto', label: 'Auto' },
      { id: 'plan', label: 'Plan' },
    ],
  },
  opencode: {
    defaultModeId: 'default',
    modes: [{ id: 'default', label: 'Default' }],
  },
  pi: {
    defaultModeId: 'default',
    modes: [{ id: 'default', label: 'Default' }],
  },
  omp: {
    defaultModeId: 'full',
    modes: [{ id: 'full', label: 'Full' }],
  },
  muse: {
    defaultModeId: 'default',
    modes: [{ id: 'default', label: 'Default' }],
  },
};

export const COMMON_MODE_OPTIONS = ['auto-review', 'full-access', 'read-only'] as const;
export const COMMON_THINKING_OPTIONS = ['low', 'medium', 'high', 'xhigh'] as const;

export const MODE_PRESENTATION: Readonly<
  Record<string, { label: string; description: string }>
> = {
  'auto-review': { label: 'Auto-review', description: '自动审查并执行' },
  'full-access': { label: 'Full Access', description: '完全自主执行' },
  default: { label: 'Default Permissions', description: '操作前逐项确认' },
  plan: { label: 'Plan', description: '仅规划不修改' },
  'read-only': { label: 'Read-only', description: '仅读取不修改' },
  auto: { label: 'Auto', description: '自动判断并执行' },
  full: { label: 'Full', description: '完全自主执行' },
};

export const THINKING_LABELS: Readonly<Record<string, { full: string; short: string }>> = {
  minimal: { full: '极低 (Minimal)', short: '极低' },
  low: { full: '低 (Low)', short: '低' },
  medium: { full: '中 (Medium)', short: '中' },
  high: { full: '高 (High)', short: '高' },
  xhigh: { full: '极高 (Extra)', short: '极高' },
  max: { full: '最高 (Max)', short: '最高' },
};

function describeMode(key: string, t: TranslateFn): string | undefined {
  switch (key) {
    case 'auto-review':
      return t('modelForm.modeDesc.autoReview');
    case 'full-access':
      return t('modelForm.modeDesc.fullAccess');
    case 'default':
      return t('modelForm.modeDesc.default');
    case 'plan':
      return t('modelForm.modeDesc.plan');
    case 'read-only':
      return t('modelForm.modeDesc.readOnly');
    case 'auto':
      return t('modelForm.modeDesc.auto');
    case 'full':
      return t('modelForm.modeDesc.full');
    default:
      return undefined;
  }
}

export function formatModeOption(
  modeId: string,
  rawLabel?: string,
  rawDescription?: string,
  t?: TranslateFn,
): { label: string; sublabel?: string; shortLabel: string } {
  const tr = t ?? defaultZhTranslator;
  const key = modeId.trim().toLowerCase();
  const known = MODE_PRESENTATION[key];
  const label = rawLabel?.trim() || known?.label || modeId.trim();
  const sublabel = describeMode(key, tr) || rawDescription?.trim() || undefined;
  return {
    label,
    ...(sublabel && sublabel !== label ? { sublabel } : {}),
    shortLabel: label,
  };
}

export function formatThinkingLabel(id: string, rawLabel?: string, t?: TranslateFn): string {
  const tr = t ?? defaultZhTranslator;
  const key = id.trim().toLowerCase();
  switch (key) {
    case 'minimal':
      return tr('modelForm.thinkingFull.minimal');
    case 'low':
      return tr('modelForm.thinkingFull.low');
    case 'medium':
      return tr('modelForm.thinkingFull.medium');
    case 'high':
      return tr('modelForm.thinkingFull.high');
    case 'xhigh':
      return tr('modelForm.thinkingFull.xhigh');
    case 'max':
      return tr('modelForm.thinkingFull.max');
    default:
      return rawLabel?.trim() || id.trim();
  }
}

export function formatThinkingShortLabel(id: string, t?: TranslateFn): string {
  const tr = t ?? defaultZhTranslator;
  const key = id.trim().toLowerCase();
  switch (key) {
    case 'minimal':
      return tr('modelForm.thinkingShort.minimal');
    case 'low':
      return tr('modelForm.thinkingShort.low');
    case 'medium':
      return tr('modelForm.thinkingShort.medium');
    case 'high':
      return tr('modelForm.thinkingShort.high');
    case 'xhigh':
      return tr('modelForm.thinkingShort.xhigh');
    case 'max':
      return tr('modelForm.thinkingShort.max');
    default:
      return id.trim();
  }
}

export function normalizeSkillMarkdown(raw: string): string {
  const lf = String(raw ?? '').replace(/\r\n?/g, '\n');
  if (!lf) return '';
  return lf.endsWith('\n') ? lf : `${lf}\n`;
}

export function countLines(text: string): number {
  if (!text) return 0;
  const trimmed = text.endsWith('\n') ? text.slice(0, -1) : text;
  if (!trimmed) return 1;
  return trimmed.split('\n').length;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function unquoteYamlScalar(raw: string): string {
  const t = raw.trim();
  if (
    (t.startsWith('"') && t.endsWith('"') && t.length >= 2) ||
    (t.startsWith("'") && t.endsWith("'") && t.length >= 2)
  ) {
    return t.slice(1, -1);
  }
  return t;
}

export function parseSkillFrontmatter(markdown: string): ParsedFrontmatter {
  const normalized = String(markdown ?? '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length < 3 || lines[0].trim() !== '---') {
    return { hasFrontmatter: false, extras: [], body: normalized };
  }
  let endIdx = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') {
      endIdx = i;
      break;
    }
  }
  if (endIdx < 0) {
    return { hasFrontmatter: false, extras: [], body: normalized };
  }

  let name: string | undefined;
  let description: string | undefined;
  const extras: Array<{ key: string; value: string }> = [];
  let currentKey: string | null = null;
  let currentVal = '';

  const commitField = () => {
    if (!currentKey) return;
    const cleaned = unquoteYamlScalar(currentVal);
    if (currentKey === 'name') name = cleaned;
    else if (currentKey === 'description') description = cleaned;
    else extras.push({ key: currentKey, value: cleaned });
    currentKey = null;
    currentVal = '';
  };

  for (let i = 1; i < endIdx; i++) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const match = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(line);
    if (match && !/^\s/.test(line)) {
      commitField();
      currentKey = match[1];
      const rest = match[2].trim();
      currentVal = rest === '|' || rest === '>' || rest === '|-' || rest === '>-' ? '' : rest;
    } else if (currentKey) {
      currentVal = currentVal ? `${currentVal} ${line.trim()}` : line.trim();
    }
  }
  commitField();

  const body = lines.slice(endIdx + 1).join('\n').replace(/^\n+/, '');
  return { hasFrontmatter: true, name, description, extras, body };
}

export function createNewSkillTemplate(slug: string, t?: TranslateFn): string;
export function createNewSkillTemplate(slug: string, description?: string, t?: TranslateFn): string;
export function createNewSkillTemplate(
  slug: string,
  descriptionOrT?: string | TranslateFn,
  maybeT?: TranslateFn,
): string {
  const description = typeof descriptionOrT === 'string' ? descriptionOrT : undefined;
  const tr = (typeof descriptionOrT === 'function' ? descriptionOrT : maybeT) ?? defaultZhTranslator;
  const safeSlug = slug.trim() || 'new-skill';
  const safeDesc = (description ?? '').trim() || tr('skillEdit.templateDefaultDescription');
  return [
    '---',
    `name: ${safeSlug}`,
    `description: ${safeDesc}`,
    '---',
    '',
    `# ${safeSlug}`,
    '',
    `## ${tr('skillEdit.templateWhenTitle')}`,
    '',
    `- ${tr('skillEdit.templateWhenBullet')}`,
    '',
    `## ${tr('skillEdit.templateStepsTitle')}`,
    '',
    `- ${tr('skillEdit.templateStepsBullet')}`,
    '',
  ].join('\n');
}

export function normalizeRoleForSave(raw: Record<string, any>): KitProfile {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(raw ?? {})) {
    if (v === undefined) continue;
    if (k === 'id' || k === 'name' || k === 'provider' || k === 'model') {
      out[k] = typeof v === 'string' ? v.trim() : v;
    } else if (k === 'modeId' || k === 'thinkingOptionId') {
      if (v === null) continue;
      if (typeof v === 'string') {
        const t = v.trim();
        if (t) out[k] = t;
      } else {
        out[k] = v;
      }
    } else if (k === 'notes') {
      if (v === null) continue;
      if (typeof v === 'string') {
        const norm = v.replace(/\r\n?/g, '\n');
        if (norm.trim()) out[k] = norm;
      } else {
        out[k] = v;
      }
    } else {
      out[k] = typeof v === 'object' && v !== null ? JSON.parse(JSON.stringify(v)) : v;
    }
  }
  return out as KitProfile;
}

export function cloneKitDraft(source: {
  enablePaseoTools: boolean;
  profiles: readonly any[];
  skills: readonly KitSkillItem[];
}): KitDraft {
  return {
    enablePaseoTools: Boolean(source.enablePaseoTools),
    profiles: source.profiles.map((p) => normalizeRoleForSave(p)),
    skills: source.skills.map((s) => ({
      name: s.name,
      skillMd: s.skillMd,
      companionFiles: [...(s.companionFiles ?? [])],
      sizeBytes: typeof s.sizeBytes === 'number' ? s.sizeBytes : utf8ByteLength(s.skillMd),
    })),
  };
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

export function areRolesEqual(a: Record<string, any>, b: Record<string, any>): boolean {
  return stableStringify(normalizeRoleForSave(a)) === stableStringify(normalizeRoleForSave(b));
}

export function validateRoleDraft(
  role: Record<string, any>,
  existingIds: readonly string[],
  originalId?: string,
  t?: TranslateFn,
): string | null {
  const tr = t ?? defaultZhTranslator;
  const norm = normalizeRoleForSave(role);
  if (!norm.id) return tr('validation.role.idRequired');
  if (!PROFILE_ID_RE.test(norm.id)) {
    return tr('validation.role.idInvalid');
  }
  if (norm.id !== originalId && existingIds.includes(norm.id)) {
    return tr('validation.role.idDuplicate', { id: norm.id });
  }
  if (!norm.name) return tr('validation.role.nameRequired');
  if (!norm.provider) return tr('validation.role.providerRequired');
  if (!norm.model) return tr('validation.role.modelRequired');
  try {
    sanitizeKitProfile(norm);
  } catch (err: any) {
    return String(err?.message ?? tr('validation.role.invalidFormat'));
  }
  return null;
}

export function validateSkillDraft(
  name: string,
  skillMd: string,
  existingNames: readonly string[],
  originalName?: string,
  t?: TranslateFn,
): string | null {
  const tr = t ?? defaultZhTranslator;
  const trimmed = name.trim();
  if (!trimmed) return tr('validation.skill.nameRequired');
  if (!SKILL_SLUG_RE.test(trimmed)) {
    return tr('validation.skill.nameInvalid');
  }
  if (trimmed !== originalName && existingNames.includes(trimmed)) {
    return tr('validation.skill.nameDuplicate', { name: trimmed });
  }
  if (!skillMd.trim()) return tr('validation.skill.contentRequired');
  if (skillMd.includes('\0') || LONE_SURROGATE_RE.test(skillMd)) {
    return tr('validation.skill.invalidChars');
  }
  if (utf8ByteLength(normalizeSkillMarkdown(skillMd)) > 256 * 1024) {
    return tr('validation.skill.tooLarge');
  }
  return null;
}

export function validateKitDraft(draft: KitDraft, t?: TranslateFn): string[] {
  const tr = t ?? defaultZhTranslator;
  const errors: string[] = [];
  if (draft.profiles.length === 0) {
    errors.push(tr('validation.kit.minRoles'));
  } else if (draft.profiles.length > 50) {
    errors.push(tr('validation.kit.maxRoles'));
  }
  const seenRoles = new Set<string>();
  for (const p of draft.profiles) {
    const norm = normalizeRoleForSave(p);
    if (!norm.id || seenRoles.has(norm.id)) {
      errors.push(
        tr('validation.kit.roleIdInvalidOrDup', {
          id: norm.id || tr('validation.kit.emptyPlaceholder'),
        }),
      );
      continue;
    }
    seenRoles.add(norm.id);
    try {
      sanitizeKitProfile(norm);
    } catch (err: any) {
      errors.push(
        tr('validation.kit.roleInvalid', {
          name: norm.name || norm.id,
          reason: String(err?.message ?? tr('validation.role.invalidFormat')),
        }),
      );
    }
  }
  if (draft.skills.length === 0) {
    errors.push(tr('validation.kit.minSkills'));
  }
  const seenSkills = new Set<string>();
  let totalSkillBytes = 0;
  for (const s of draft.skills) {
    if (!SKILL_SLUG_RE.test(s.name)) {
      errors.push(tr('validation.kit.skillNameInvalid', { name: s.name }));
      continue;
    }
    if (seenSkills.has(s.name)) {
      errors.push(tr('validation.kit.skillDuplicate', { name: s.name }));
      continue;
    }
    seenSkills.add(s.name);
    if (!s.skillMd.trim()) {
      errors.push(tr('validation.kit.skillEmpty', { name: s.name }));
      continue;
    }
    if (s.skillMd.includes('\0') || LONE_SURROGATE_RE.test(s.skillMd)) {
      errors.push(tr('validation.kit.skillInvalidChars', { name: s.name }));
      continue;
    }
    const bytes = utf8ByteLength(normalizeSkillMarkdown(s.skillMd));
    if (bytes > 256 * 1024) {
      errors.push(tr('validation.kit.skillTooLarge', { name: s.name }));
    }
    totalSkillBytes += bytes;
  }
  if (totalSkillBytes > 2 * 1024 * 1024) {
    errors.push(tr('validation.kit.totalSkillsTooLarge'));
  }
  return errors;
}

function describeRoleChanges(before: KitProfile, after: KitProfile, t: TranslateFn): string[] {
  const notes: string[] = [];
  const def = t('common.default');
  if (before.name !== after.name) {
    notes.push(t('publish.diff.roleName', { before: before.name, after: after.name }));
  }
  if (before.provider !== after.provider || before.model !== after.model) {
    notes.push(
      t('publish.diff.roleModel', {
        before: `${before.provider}/${before.model}`,
        after: `${after.provider}/${after.model}`,
      }),
    );
  }
  if ((before.thinkingOptionId ?? '') !== (after.thinkingOptionId ?? '')) {
    notes.push(
      t('publish.diff.roleThinking', {
        before: before.thinkingOptionId || def,
        after: after.thinkingOptionId || def,
      }),
    );
  }
  if ((before.modeId ?? '') !== (after.modeId ?? '')) {
    notes.push(
      t('publish.diff.roleMode', {
        before: before.modeId || def,
        after: after.modeId || def,
      }),
    );
  }
  if ((before.notes ?? '') !== (after.notes ?? '')) {
    notes.push(t('publish.diff.roleNotesUpdated'));
  }
  if (notes.length === 0) {
    notes.push(t('publish.diff.roleExtraUpdated'));
  }
  return notes;
}

export function computeKitDiff(
  baseline: KitDraft,
  draft: KitDraft,
  t?: TranslateFn,
): KitDiffSummary {
  const tr = t ?? defaultZhTranslator;
  const baseRoles = new Map(baseline.profiles.map((p) => [p.id, normalizeRoleForSave(p)]));
  const nextRoles = new Map(draft.profiles.map((p) => [p.id, normalizeRoleForSave(p)]));

  const rolesAdded: string[] = [];
  const rolesUpdated: string[] = [];
  const rolesDeleted: string[] = [];
  const lines: string[] = [];

  for (const [id, nextRole] of nextRoles.entries()) {
    const prevRole = baseRoles.get(id);
    if (!prevRole) {
      rolesAdded.push(id);
      lines.push(
        tr('publish.diff.roleAdded', {
          name: nextRole.name,
          provider: nextRole.provider,
          model: nextRole.model,
        }),
      );
    } else if (stableStringify(prevRole) !== stableStringify(nextRole)) {
      rolesUpdated.push(id);
      const details = describeRoleChanges(prevRole, nextRole, tr);
      lines.push(
        tr('publish.diff.roleUpdated', {
          name: nextRole.name,
          details: details.join(tr('common.commaSeparator')),
        }),
      );
    }
  }
  for (const [id, prevRole] of baseRoles.entries()) {
    if (!nextRoles.has(id)) {
      rolesDeleted.push(id);
      lines.push(tr('publish.diff.roleDeleted', { name: prevRole.name, id }));
    }
  }

  const baseOrder = baseline.profiles.map((p) => p.id);
  const nextOrder = draft.profiles.map((p) => p.id);
  const rolesReordered =
    rolesAdded.length === 0 &&
    rolesDeleted.length === 0 &&
    baseOrder.length === nextOrder.length &&
    baseOrder.some((id, idx) => nextOrder[idx] !== id);
  if (rolesReordered) {
    lines.push(tr('publish.diff.rolesReordered'));
  }

  const baseSkills = new Map(baseline.skills.map((s) => [s.name, s]));
  const nextSkills = new Map(draft.skills.map((s) => [s.name, s]));
  const skillsAdded: string[] = [];
  const skillsUpdated: string[] = [];
  const skillsDeleted: string[] = [];
  const upsertedSkills: Array<{ name: string; skillMd: string }> = [];
  const deletedSkills: string[] = [];

  for (const [name, nextSkill] of nextSkills.entries()) {
    const prevSkill = baseSkills.get(name);
    const nextNorm = normalizeSkillMarkdown(nextSkill.skillMd);
    if (!prevSkill) {
      skillsAdded.push(name);
      upsertedSkills.push({ name, skillMd: nextNorm });
      lines.push(
        tr('publish.diff.skillAdded', {
          name,
          lines: tr('skills.lineCount', { count: countLines(nextNorm) }),
          size: formatBytes(utf8ByteLength(nextNorm)),
        }),
      );
    } else {
      const prevNorm = normalizeSkillMarkdown(prevSkill.skillMd);
      if (prevNorm !== nextNorm) {
        skillsUpdated.push(name);
        upsertedSkills.push({ name, skillMd: nextNorm });
        const deltaLines = countLines(nextNorm) - countLines(prevNorm);
        const deltaText =
          deltaLines === 0
            ? tr('publish.diff.linesUnchanged')
            : deltaLines > 0
              ? tr('publish.diff.linesAdded', { count: deltaLines })
              : tr('publish.diff.linesRemoved', { count: Math.abs(deltaLines) });
        lines.push(tr('publish.diff.skillUpdated', { name, delta: deltaText }));
      }
    }
  }
  for (const name of baseSkills.keys()) {
    if (!nextSkills.has(name)) {
      skillsDeleted.push(name);
      deletedSkills.push(name);
      lines.push(tr('publish.diff.skillDeleted', { name }));
    }
  }

  const toolsChanged = Boolean(baseline.enablePaseoTools) !== Boolean(draft.enablePaseoTools);
  if (toolsChanged) {
    lines.push(
      tr('publish.diff.toolsChanged', {
        before: baseline.enablePaseoTools ? tr('common.enabled') : tr('common.disabled'),
        after: draft.enablePaseoTools ? tr('common.enabled') : tr('common.disabled'),
      }),
    );
  }

  const parts: string[] = [];
  const roleModCount = rolesUpdated.length + (rolesReordered ? 1 : 0);
  if (rolesAdded.length > 0) parts.push(tr('publish.diff.summaryRoleAdded', { count: rolesAdded.length }));
  if (roleModCount > 0) parts.push(tr('publish.diff.summaryRoleUpdated', { count: roleModCount }));
  if (rolesDeleted.length > 0) parts.push(tr('publish.diff.summaryRoleDeleted', { count: rolesDeleted.length }));
  if (skillsAdded.length > 0) parts.push(tr('publish.diff.summarySkillAdded', { count: skillsAdded.length }));
  if (skillsUpdated.length > 0) parts.push(tr('publish.diff.summarySkillUpdated', { count: skillsUpdated.length }));
  if (skillsDeleted.length > 0) parts.push(tr('publish.diff.summarySkillDeleted', { count: skillsDeleted.length }));
  if (toolsChanged) parts.push(tr('publish.diff.summaryToolsChanged'));

  return {
    dirty: lines.length > 0,
    rolesAdded,
    rolesUpdated,
    rolesDeleted,
    rolesReordered,
    skillsAdded,
    skillsUpdated,
    skillsDeleted,
    toolsChanged,
    lines,
    compactSummary: parts.join(tr('common.dotSeparator')) || tr('publish.diff.noChanges'),
    upsertedSkills,
    deletedSkills,
  };
}

export function generateDefaultCommitMessage(diff: KitDiffSummary): string {
  const chunks: string[] = [];
  if (diff.rolesAdded.length > 0) chunks.push(`add role ${diff.rolesAdded.join(', ')}`);
  if (diff.rolesUpdated.length > 0) chunks.push(`update role ${diff.rolesUpdated.join(', ')}`);
  if (diff.rolesDeleted.length > 0) chunks.push(`remove role ${diff.rolesDeleted.join(', ')}`);
  if (diff.rolesReordered) chunks.push('reorder roles');
  if (diff.skillsAdded.length > 0) chunks.push(`add skill ${diff.skillsAdded.join(', ')}`);
  if (diff.skillsUpdated.length > 0) chunks.push(`update skill ${diff.skillsUpdated.join(', ')}`);
  if (diff.skillsDeleted.length > 0) chunks.push(`remove skill ${diff.skillsDeleted.join(', ')}`);
  if (diff.toolsChanged) chunks.push('toggle paseo mcp tools');
  const body = chunks.length > 0 ? chunks.join('; ') : 'update shared kit';
  return `chore(kit): ${body}`.slice(0, 120);
}

export function formatCopyableDraft(
  draft: KitDraft,
  diff: KitDiffSummary,
  t?: TranslateFn,
): string {
  const tr = t ?? defaultZhTranslator;
  const sections: string[] = [
    tr('publish.diff.backupTitle'),
    '',
    tr('publish.diff.backupSummaryTitle'),
    ...(diff.lines.length > 0 ? diff.lines.map((l) => `- ${l}`) : [`- ${tr('common.none')}`]),
    '',
    '## profiles.json',
    '```json',
    JSON.stringify(
      {
        version: 1,
        enable_paseo_tools: draft.enablePaseoTools,
        profiles: draft.profiles.map((p) => normalizeRoleForSave(p)),
      },
      null,
      2,
    ),
    '```',
  ];
  for (const item of diff.upsertedSkills) {
    sections.push('', `## skills/${item.name}/SKILL.md`, '```markdown', item.skillMd.trimEnd(), '```');
  }
  return sections.join('\n') + '\n';
}

export function aggregateFleetCatalog(
  inspections: Record<string, LiveHostInspection | undefined>,
): FleetCatalogAggregate {
  type ModelAcc = {
    label?: string;
    description?: string;
    isDefault?: boolean;
    defaultThinkingOptionId?: string | null;
    thinkMap: Map<string, { id: string; label: string }>;
  };
  type ProviderAcc = {
    id: string;
    label: string;
    availableHostCount: number;
    totalHostCount: number;
    defaultModeId: string | null;
    defaultModeFromAvailable: boolean;
    modeMap: Map<string, ProviderModeOption>;
    hasCatalogEntry: boolean;
  };

  const providerModelMap = new Map<string, Map<string, ModelAcc>>();
  const providerMetaMap = new Map<string, ProviderAcc>();
  let inspectedHostCount = 0;

  const ensureProviderMeta = (providerId: string, explicitLabel?: string): ProviderAcc => {
    let acc = providerMetaMap.get(providerId);
    if (!acc) {
      acc = {
        id: providerId,
        label: formatProviderLabel(providerId, explicitLabel),
        availableHostCount: 0,
        totalHostCount: 0,
        defaultModeId: null,
        defaultModeFromAvailable: false,
        modeMap: new Map(),
        hasCatalogEntry: false,
      };
      providerMetaMap.set(providerId, acc);
    } else if (explicitLabel && explicitLabel.trim() && explicitLabel.trim() !== providerId && acc.label === providerId) {
      acc.label = explicitLabel.trim();
    }
    return acc;
  };

  for (const live of Object.values(inspections)) {
    if (!live) continue;
    inspectedHostCount++;
    const hostSeenProviders = new Set<string>();

    for (const p of live.providers ?? []) {
      if (!p?.id) continue;
      hostSeenProviders.add(p.id);
      const acc = ensureProviderMeta(p.id, p.label);
      acc.totalHostCount++;
      if (p.available) {
        acc.availableHostCount++;
      }
      if (p.defaultModeId) {
        if (!acc.defaultModeId || (p.available && !acc.defaultModeFromAvailable)) {
          acc.defaultModeId = p.defaultModeId;
          acc.defaultModeFromAvailable = Boolean(p.available);
        }
      }
      for (const mode of p.modes ?? []) {
        if (mode?.id && !acc.modeMap.has(mode.id)) {
          acc.modeMap.set(mode.id, {
            id: mode.id,
            label: mode.label || mode.id,
            ...(mode.description ? { description: mode.description } : {}),
          });
        }
      }
    }

    if (live.catalog) {
      for (const [provider, models] of Object.entries(live.catalog)) {
        if (!provider || !Array.isArray(models)) continue;
        const meta = ensureProviderMeta(provider);
        meta.hasCatalogEntry = true;
        if (!hostSeenProviders.has(provider)) {
          meta.totalHostCount++;
          meta.availableHostCount++;
        }
        let modelMap = providerModelMap.get(provider);
        if (!modelMap) {
          modelMap = new Map();
          providerModelMap.set(provider, modelMap);
        }
        for (const m of models) {
          if (!m?.id) continue;
          let acc = modelMap.get(m.id);
          if (!acc) {
            acc = { thinkMap: new Map() };
            modelMap.set(m.id, acc);
          }
          if (!acc.label && typeof m.label === 'string' && m.label.trim()) {
            acc.label = m.label.trim();
          }
          if (!acc.description && typeof m.description === 'string' && m.description.trim()) {
            acc.description = m.description.trim();
          }
          if (m.isDefault === true) {
            acc.isDefault = true;
          }
          if (!acc.defaultThinkingOptionId && typeof m.defaultThinkingOptionId === 'string' && m.defaultThinkingOptionId.trim()) {
            acc.defaultThinkingOptionId = m.defaultThinkingOptionId.trim();
          }
          for (const opt of m.thinkingOptions ?? []) {
            if (opt?.id && !acc.thinkMap.has(opt.id)) {
              acc.thinkMap.set(opt.id, { id: opt.id, label: opt.label || opt.id });
            }
          }
        }
      }
    }
  }

  const providers = [...providerMetaMap.values()]
    .filter((p) => p.availableHostCount > 0 || p.hasCatalogEntry)
    .map((p) => p.id)
    .sort();

  const modelsByProvider: Record<string, FleetCatalogModel[]> = {};
  for (const provider of providers) {
    const modelMap = providerModelMap.get(provider);
    modelsByProvider[provider] = modelMap
      ? [...modelMap.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([id, acc]) => ({
            id,
            ...(acc.label ? { label: acc.label } : {}),
            ...(acc.description ? { description: acc.description } : {}),
            ...(acc.isDefault ? { isDefault: true } : {}),
            ...(acc.defaultThinkingOptionId ? { defaultThinkingOptionId: acc.defaultThinkingOptionId } : {}),
            thinkingOptions: [...acc.thinkMap.values()],
          }))
      : [];
  }

  const providerDetails: Record<string, FleetProviderMeta> = {};
  for (const [pid, acc] of providerMetaMap.entries()) {
    providerDetails[pid] = {
      id: pid,
      label: acc.label,
      availableHostCount: acc.availableHostCount,
      totalHostCount: acc.totalHostCount,
      defaultModeId: acc.defaultModeId,
      modes: [...acc.modeMap.values()],
      modelCount: modelsByProvider[pid]?.length ?? 0,
    };
  }

  return { providers, providerDetails, inspectedHostCount, modelsByProvider };
}

export function createStableFallbackRoleId(): string {
  try {
    const cryptoObj = (globalThis as any)?.crypto;
    if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
      const bytes = new Uint8Array(4);
      cryptoObj.getRandomValues(bytes);
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').slice(0, 6);
      return `role_${hex}`;
    }
  } catch {
    // Fallback to Math.random when Web Crypto is unavailable.
  }
  const rand = Math.floor(Math.random() * 0xffffff)
    .toString(16)
    .padStart(6, '0');
  return `role_${rand}`;
}

export function generateRoleId(
  name: string,
  existingIds: readonly string[],
  stableFallback?: string,
): string {
  const used = new Set(existingIds.map((id) => id.trim()).filter(Boolean));
  const asciiSlug = String(name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40)
    .replace(/_+$/g, '');
  let base = asciiSlug && /^[a-z0-9]/.test(asciiSlug) ? asciiSlug : (stableFallback || createStableFallbackRoleId());
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(base)) {
    base = createStableFallbackRoleId();
  }
  if (!used.has(base)) return base;
  for (let i = 2; i < 1000; i++) {
    const suffix = `_${i}`;
    const candidate = `${base.slice(0, 64 - suffix.length)}${suffix}`;
    if (!used.has(candidate)) return candidate;
  }
  return `role_${Date.now().toString(36)}`;
}

const MODEL_FAMILY_LABELS: Readonly<Record<string, string>> = {
  claude: 'Claude',
  gemini: 'Gemini',
  gpt: 'GPT',
  deepseek: 'DeepSeek',
  qwen: 'Qwen',
  llama: 'Llama',
};

export function inferModelFamily(
  model: { id: string; label?: string } | string,
  t?: TranslateFn,
): string {
  const hay = typeof model === 'string' ? model : `${model.id} ${model.label ?? ''}`;
  const raw = inferSharedModelFamily(hay);
  if (raw !== 'other') {
    return MODEL_FAMILY_LABELS[raw] ?? raw;
  }
  if (/llama/i.test(hay)) return 'Llama';
  return (t ?? defaultZhTranslator)('modelForm.familyOther');
}

export function isModelConfigAvailableOnHost(
  config: {
    provider: string;
    model: string;
    thinkingOptionId?: string | null;
    modeId?: string | null;
  },
  live: LiveHostInspection | undefined,
): boolean {
  if (!live || !config.provider || !config.model) return false;
  const prov = (live.providers ?? []).find((p) => p.id === config.provider);
  if (prov && !prov.available) return false;
  const models = live.catalog?.[config.provider] ?? [];
  const matched = models.find((m: any) => m?.id === config.model);
  if (!matched) return false;
  const thinkId = typeof config.thinkingOptionId === 'string' ? config.thinkingOptionId.trim() : '';
  if (thinkId) {
    const opts = matched.thinkingOptions ?? [];
    if (!opts.some((t: any) => (t?.id ?? t) === thinkId)) {
      return false;
    }
  }
  const modeId = typeof config.modeId === 'string' ? config.modeId.trim() : '';
  if (modeId && prov?.modes && prov.modes.length > 0) {
    if (!prov.modes.some((m) => m.id === modeId)) {
      return false;
    }
  }
  return true;
}

export interface RoleHostDot {
  serverId: string;
  label: string;
  state: 'default' | 'adapted' | 'attention' | 'pending' | 'offline';
  detail: string;
}

export interface RoleFleetSummary {
  tone: 'success' | 'warning' | 'danger' | 'accent' | 'neutral';
  summaryText: string;
  attentionHosts: string[];
  adaptedCount: number;
  defaultCount: number;
  pendingCount: number;
  offlineCount: number;
  dots: RoleHostDot[];
}

export function computeRoleFleetSummary(
  role: KitProfile,
  hostModels: readonly HostViewModel[],
  t?: TranslateFn,
): RoleFleetSummary {
  const tr = t ?? defaultZhTranslator;
  const managed = hostModels.filter((m) => !m.excluded);
  if (managed.length === 0) {
    return {
      tone: 'neutral',
      summaryText: tr('roles.fleetSummary.noDevices'),
      attentionHosts: [],
      adaptedCount: 0,
      defaultCount: 0,
      pendingCount: 0,
      offlineCount: 0,
      dots: [],
    };
  }

  const dots: RoleHostDot[] = [];
  const attentionHosts: string[] = [];
  let adaptedCount = 0;
  let defaultCount = 0;
  let pendingCount = 0;
  let offlineCount = 0;
  let inspectedOnline = 0;

  for (const m of managed) {
    if (!m.online || !m.host.hasRealServerId) {
      offlineCount++;
      dots.push({
        serverId: m.host.serverId,
        label: m.host.label,
        state: 'offline',
        detail: tr('roles.fleetSummary.offline'),
      });
      continue;
    }
    const rs = m.live?.roleStatuses?.find((r) => r.id === role.id);
    if (!rs) {
      dots.push({
        serverId: m.host.serverId,
        label: m.host.label,
        state: 'offline',
        detail: tr('roles.fleetSummary.pendingCheck'),
      });
      continue;
    }
    inspectedOnline++;
    if (rs.state === 'blocked' || rs.state === 'drifted') {
      attentionHosts.push(m.host.label);
      dots.push({
        serverId: m.host.serverId,
        label: m.host.label,
        state: 'attention',
        detail:
          rs.state === 'drifted'
            ? tr('roles.fleetSummary.modelInvalid')
            : tr('roles.fleetSummary.needsModel'),
      });
    } else if (rs.state === 'missing') {
      pendingCount++;
      dots.push({
        serverId: m.host.serverId,
        label: m.host.label,
        state: 'pending',
        detail: tr('roles.fleetSummary.pendingSync'),
      });
    } else if (rs.state === 'adapted') {
      adaptedCount++;
      dots.push({
        serverId: m.host.serverId,
        label: m.host.label,
        state: 'adapted',
        detail: rs.actualModel || tr('roles.fleetSummary.customConfig'),
      });
    } else {
      defaultCount++;
      dots.push({
        serverId: m.host.serverId,
        label: m.host.label,
        state: 'default',
        detail: tr('roles.fleetSummary.followDefault'),
      });
    }
  }

  if (attentionHosts.length > 0) {
    return {
      tone: 'danger',
      summaryText:
        defaultCount + adaptedCount > 0
          ? tr('roles.fleetSummary.attentionWithOk', {
              ok: defaultCount + adaptedCount,
              count: attentionHosts.length,
            })
          : tr('roles.fleetSummary.attentionOnly', { count: attentionHosts.length }),
      attentionHosts,
      adaptedCount,
      defaultCount,
      pendingCount,
      offlineCount,
      dots,
    };
  }

  if (inspectedOnline === 0) {
    return {
      tone: 'neutral',
      summaryText:
        offlineCount === managed.length
          ? tr('roles.fleetSummary.allOffline', { count: offlineCount })
          : tr('roles.fleetSummary.checkingStatus'),
      attentionHosts,
      adaptedCount,
      defaultCount,
      pendingCount,
      offlineCount,
      dots,
    };
  }

  if (pendingCount > 0) {
    const syncedNow = defaultCount + adaptedCount;
    return {
      tone: 'accent',
      summaryText:
        syncedNow > 0
          ? tr('roles.fleetSummary.pendingWithSynced', {
              synced: syncedNow,
              count: pendingCount,
            })
          : tr('roles.fleetSummary.pendingOnly', { count: pendingCount }),
      attentionHosts,
      adaptedCount,
      defaultCount,
      pendingCount,
      offlineCount,
      dots,
    };
  }

  if (adaptedCount > 0) {
    const parts: string[] = [];
    if (defaultCount > 0) {
      parts.push(tr('roles.fleetSummary.defaultPart', { count: defaultCount }));
    }
    parts.push(tr('roles.fleetSummary.adaptedPart', { count: adaptedCount }));
    return {
      tone: 'warning',
      summaryText: parts.join(tr('common.dotSeparator')),
      attentionHosts,
      adaptedCount,
      defaultCount,
      pendingCount,
      offlineCount,
      dots,
    };
  }

  return {
    tone: 'success',
    summaryText:
      offlineCount > 0
        ? tr('roles.fleetSummary.onlineConsistent', { count: defaultCount })
        : tr('roles.fleetSummary.allConsistent', { count: defaultCount }),
    attentionHosts,
    adaptedCount,
    defaultCount,
    pendingCount,
    offlineCount,
    dots,
  };
}
