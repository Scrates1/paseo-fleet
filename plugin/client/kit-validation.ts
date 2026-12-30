import {
  LONE_SURROGATE_RE,
  PROFILE_ID_RE,
  SKILL_SLUG_RE,
  sanitizeKitProfile,
  utf8ByteLength,
  type KitSkillItem,
} from '../shared/contracts.ts';
import { createStaticTranslator, type TranslateFn } from './i18n-resources.ts';
import type { KitProfile, KitDraft } from './kit-model.ts';
import { caughtMessage } from './kit-error.ts';
import { normalizeSkillMarkdown } from './kit-skill-markdown.ts';

const defaultZhTranslator = createStaticTranslator('zh-CN');

export function normalizeRoleForSave(raw: Record<string, unknown>): KitProfile {
  const out: Record<string, unknown> = {};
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
      continue;
    } else if (k === 'systemPrompt') {
      if (v === null) continue;
      if (typeof v === 'string') {
        const norm = v.replace(/\r\n?/g, '\n').trim();
        if (norm) out[k] = norm;
      } else {
        out[k] = v;
      }
    } else if (k === 'enabled') {
      if (v === null || v === true) continue;
      if (v === false) out[k] = false;
      else out[k] = v;
    } else {
      out[k] = typeof v === 'object' && v !== null ? JSON.parse(JSON.stringify(v)) : v;
    }
  }
  return out as KitProfile;
}

export function cloneKitDraft(source: {
  enablePaseoTools: boolean;
  profiles: readonly Record<string, unknown>[];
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

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

export function areRolesEqual(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  return stableStringify(normalizeRoleForSave(a)) === stableStringify(normalizeRoleForSave(b));
}

export function validateRoleDraft(
  role: Record<string, unknown>,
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
  } catch (err) {
    return String(caughtMessage(err) ?? tr('validation.role.invalidFormat'));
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
    } catch (err) {
      errors.push(
        tr('validation.kit.roleInvalid', {
          name: norm.name || norm.id,
          reason: String(caughtMessage(err) ?? tr('validation.role.invalidFormat')),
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
