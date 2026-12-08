import { createStaticTranslator, type TranslateFn } from './i18n-resources.ts';

const defaultZhTranslator = createStaticTranslator('zh-CN');

export interface ParsedFrontmatter {
  hasFrontmatter: boolean;
  name?: string;
  description?: string;
  extras: Array<{ key: string; value: string }>;
  body: string;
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
