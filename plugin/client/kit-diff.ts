import { createStaticTranslator, type TranslateFn } from './i18n-resources.ts';
import { utf8ByteLength } from '../shared/contracts.ts';
import { normalizeSkillMarkdown, countLines, formatBytes } from './kit-skill-markdown.ts';
import { normalizeRoleForSave, stableStringify } from './kit-validation.ts';
import type { KitProfile, KitDraft } from './kit-model.ts';

const defaultZhTranslator = createStaticTranslator('zh-CN');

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
  if ((before.systemPrompt ?? '') !== (after.systemPrompt ?? '')) {
    notes.push(t('publish.diff.roleNotesUpdated'));
  }
  if ((before.enabled !== false) !== (after.enabled !== false)) {
    notes.push(after.enabled === false ? t('common.disabled') : t('common.enabled'));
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
