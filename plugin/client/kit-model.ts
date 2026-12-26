import { isPersonalAgentProfile } from '../shared/kit-profile.ts';
import { inferModelFamily as inferSharedModelFamily, type ProviderModeOption } from '../shared/remote-ops.ts';
import { createStaticTranslator, type TranslateFn } from './i18n-resources.ts';

const defaultZhTranslator = createStaticTranslator('zh-CN');

export { inferSharedModelFamily, isPersonalAgentProfile };

export interface KitProfile {
  id: string;
  name: string;
  provider: string;
  model: string;
  modeId?: string;
  thinkingOptionId?: string | null;
  systemPrompt?: string;
  enabled?: boolean;
  [key: string]: unknown;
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

export const COMMON_THINKING_OPTIONS = ['low', 'medium', 'high', 'xhigh'] as const;

const KNOWN_MODE_LABELS: Readonly<Record<string, string>> = {
  'auto-review': 'Auto-review',
  'full-access': 'Full Access',
  default: 'Default Permissions',
  plan: 'Plan',
  'read-only': 'Read-only',
  auto: 'Auto',
  full: 'Full',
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
  const label = rawLabel?.trim() || KNOWN_MODE_LABELS[key] || modeId.trim();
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

export function createStableFallbackRoleId(): string {
  try {
    const bytes = new Uint8Array(4);
    globalThis.crypto.getRandomValues(bytes);
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').slice(0, 6);
    return `role_${hex}`;
  } catch {
    // Some plugin hosts do not expose Web Crypto.
    const rand = Math.floor(Math.random() * 0xffffff)
      .toString(16)
      .padStart(6, '0');
    return `role_${rand}`;
  }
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

export {
  normalizeSkillMarkdown,
  countLines,
  formatBytes,
  parseSkillFrontmatter,
  createNewSkillTemplate,
} from './kit-skill-markdown.ts';

export type {
  ParsedFrontmatter,
} from './kit-skill-markdown.ts';

export {
  normalizeRoleForSave,
  cloneKitDraft,
  areRolesEqual,
  validateRoleDraft,
  validateSkillDraft,
  validateKitDraft,
} from './kit-validation.ts';

export {
  computeKitDiff,
  generateDefaultCommitMessage,
  formatCopyableDraft,
} from './kit-diff.ts';

export type {
  KitDiffSummary,
} from './kit-diff.ts';

export {
  aggregateFleetCatalog,
  isModelConfigAvailableOnHost,
  computeRoleFleetSummary,
} from './fleet-catalog.ts';

export type {
  FleetCatalogModel,
  FleetProviderMeta,
  FleetCatalogAggregate,
  RoleHostDot,
  RoleFleetSummary,
} from './fleet-catalog.ts';
