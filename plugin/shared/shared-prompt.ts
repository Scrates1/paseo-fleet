import type { ExtendsLocale } from "./contracts-push-shared.ts";

export const MAX_APPEND_SYSTEM_PROMPT_CHARS = 32768;
export const REDACTED_RELEASE_ROOT = "~/.paseo/shared-config/releases/<release>";
export const SHARED_PROMPT_START = "<!-- paseo-shared:start -->";
export const SHARED_PROMPT_END = "<!-- paseo-shared:end -->";

const PROMPT_MARKER_RE = /<!--\s*paseo-shared:(?:start|end)\s*-->/;
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;
const SKILL_SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const VALID_SKILL_PLACEHOLDER_RE = /\{\{SKILL_PATH:([A-Za-z0-9][A-Za-z0-9._-]{0,63})\}\}/g;
const CJK_RE = /[\u4e00-\u9fff]/;

export interface PromptPreviewProfile {
  id: string;
  name?: string;
  systemPrompt?: string;
  enabled?: boolean;
}

export interface SharedPromptPreviewInput {
  customPrompt?: string | null;
  activeSkillNames: readonly string[];
  disabledSkillNames?: readonly string[];
  profiles: readonly PromptPreviewProfile[];
  enablePaseoTools: boolean;
  promptLocale?: ExtendsLocale | null;
  releaseRoot?: string;
}

export interface SharedPromptPreviewResult {
  effectiveLocale: ExtendsLocale;
  customSegment: string | null;
  skillsSegment: string | null;
  agentsSegment: string | null;
  managedBlock: string;
  referencedSkills: string[];
  inlinedSkills: string[];
  remainingSkills: string[];
  missingSkills: string[];
  disabledSkills: string[];
  activePersonalAgentCount: number;
}

export type PromptDraftIssue =
  | { code: "RESERVED_MARKER" }
  | { code: "TOO_LONG"; maxChars: number; actualChars: number }
  | { code: "NUL_OR_SURROGATE" }
  | { code: "MALFORMED_PLACEHOLDER"; placeholder: string }
  | { code: "DISABLED_SKILL"; skills: string[] }
  | { code: "UNKNOWN_SKILL"; skills: string[] }
  | { code: "DEFAULT_SKILL_WITHOUT_SKILLS" };

export function findMalformedSkillPlaceholders(text: string): string[] {
  const bad: string[] = [];
  const prefix = "{{SKILL_PATH:";
  let idx = 0;
  while (idx < text.length) {
    const start = text.indexOf(prefix, idx);
    if (start === -1) break;
    const afterPrefix = start + prefix.length;
    const close = text.indexOf("}}", afterPrefix);
    const nextLine = text.indexOf("\n", afterPrefix);
    if (close === -1 || (nextLine !== -1 && nextLine < close)) {
      const end = nextLine === -1 ? Math.min(text.length, start + 48) : Math.min(nextLine, start + 48);
      bad.push(text.slice(start, end));
      idx = afterPrefix;
      continue;
    }
    const inner = text.slice(afterPrefix, close);
    if (!SKILL_SLUG_RE.test(inner)) {
      bad.push(text.slice(start, close + 2));
    }
    idx = close + 2;
  }
  return bad;
}

export function extractReferencedSkillNames(prompt: string): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  const re = new RegExp(VALID_SKILL_PLACEHOLDER_RE.source, "g");
  let match: RegExpExecArray | null;
  while ((match = re.exec(prompt)) !== null) {
    const name = match[1];
    if (name && !seen.has(name)) {
      seen.add(name);
      names.push(name);
    }
  }
  return names;
}

export function normalizeAppendSystemPrompt(raw: unknown): string | undefined {
  if (raw === null || raw === undefined) return undefined;
  if (typeof raw !== "string") {
    throw new Error("append_system_prompt must be a string");
  }
  if (raw.includes("\0")) {
    throw new Error("append_system_prompt contains NUL byte");
  }
  if (LONE_SURROGATE_RE.test(raw)) {
    throw new Error("append_system_prompt contains invalid UTF-16 surrogate");
  }
  if (
    PROMPT_MARKER_RE.test(raw) ||
    raw.includes(SHARED_PROMPT_START) ||
    raw.includes(SHARED_PROMPT_END)
  ) {
    throw new Error("append_system_prompt must not contain paseo-shared markers");
  }
  if (raw.length > MAX_APPEND_SYSTEM_PROMPT_CHARS) {
    throw new Error(
      `append_system_prompt exceeds ${MAX_APPEND_SYSTEM_PROMPT_CHARS} characters`,
    );
  }
  const normalized = raw.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return undefined;
  const malformed = findMalformedSkillPlaceholders(normalized);
  if (malformed.length > 0) {
    throw new Error(
      `Invalid skill placeholder syntax in append_system_prompt: ${malformed[0]}`,
    );
  }
  return normalized;
}

export function validatePromptDraftClient(input: {
  draft: string;
  activeSkillNames: readonly string[];
  disabledSkillNames?: readonly string[];
}): PromptDraftIssue | null {
  const { draft, activeSkillNames, disabledSkillNames = [] } = input;
  if (draft.includes("\0") || LONE_SURROGATE_RE.test(draft)) {
    return { code: "NUL_OR_SURROGATE" };
  }
  if (
    PROMPT_MARKER_RE.test(draft) ||
    draft.includes(SHARED_PROMPT_START) ||
    draft.includes(SHARED_PROMPT_END)
  ) {
    return { code: "RESERVED_MARKER" };
  }
  if (draft.length > MAX_APPEND_SYSTEM_PROMPT_CHARS) {
    return {
      code: "TOO_LONG",
      maxChars: MAX_APPEND_SYSTEM_PROMPT_CHARS,
      actualChars: draft.length,
    };
  }
  const normalized = draft.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return null;

  const malformed = findMalformedSkillPlaceholders(normalized);
  if (malformed.length > 0) {
    return { code: "MALFORMED_PLACEHOLDER", placeholder: malformed[0] };
  }

  const activeSet = new Set(activeSkillNames);
  const disabledSet = new Set(disabledSkillNames);
  const referenced = extractReferencedSkillNames(normalized);
  const disabledHits: string[] = [];
  const unknownHits: string[] = [];
  for (const name of referenced) {
    if (activeSet.has(name)) continue;
    if (disabledSet.has(name)) disabledHits.push(name);
    else unknownHits.push(name);
  }
  if (disabledHits.length > 0) {
    return { code: "DISABLED_SKILL", skills: disabledHits };
  }
  if (unknownHits.length > 0) {
    return { code: "UNKNOWN_SKILL", skills: unknownHits };
  }
  if (normalized.includes("{{SKILL_PATH}}") && activeSkillNames.length === 0) {
    return { code: "DEFAULT_SKILL_WITHOUT_SKILLS" };
  }
  return null;
}

export function resolveBundlePromptLocale(input: {
  extendsLocale?: ExtendsLocale | null;
  requestedLocale?: ExtendsLocale | null;
  customPrompt?: string | null;
  profiles?: readonly { name?: string }[];
}): ExtendsLocale {
  if (input.extendsLocale === "en" || input.extendsLocale === "zh-CN") {
    return input.extendsLocale;
  }
  if (input.requestedLocale === "en" || input.requestedLocale === "zh-CN") {
    return input.requestedLocale;
  }
  const trimmedPrompt = typeof input.customPrompt === "string" ? input.customPrompt.trim() : "";
  if (trimmedPrompt && CJK_RE.test(trimmedPrompt)) return "zh-CN";
  const firstName = typeof input.profiles?.[0]?.name === "string" ? input.profiles[0].name : "";
  if (firstName && CJK_RE.test(firstName)) return "zh-CN";
  return "en";
}

function collectActivePersonalAgents(
  profiles: readonly PromptPreviewProfile[],
): Array<{ id: string; label: string }> {
  const entries: Array<{ id: string; label: string }> = [];
  const seenIds = new Set<string>();
  for (const item of profiles) {
    if (!item || typeof item !== "object" || item.enabled === false) continue;
    const rawId = item.id;
    const rawPrompt = item.systemPrompt;
    if (typeof rawId !== "string" || !rawId.trim() || seenIds.has(rawId)) continue;
    if (typeof rawPrompt !== "string" || !rawPrompt.trim()) continue;
    seenIds.add(rawId);
    const label =
      typeof item.name === "string" && item.name.trim() ? item.name.trim() : rawId.trim();
    entries.push({ id: rawId.trim(), label });
  }
  return entries;
}

export function countActivePersonalAgents(profiles: readonly PromptPreviewProfile[]): number {
  return collectActivePersonalAgents(profiles).length;
}

function formatPersonalAgentsSegment(
  profiles: readonly PromptPreviewProfile[],
  effectiveLocale: ExtendsLocale,
): { segment: string | null; count: number } {
  const entries = collectActivePersonalAgents(profiles);
  if (entries.length === 0) return { segment: null, count: 0 };
  if (effectiveLocale === "en") {
    const roster = entries.map((e) => `&${e.label} (id: ${e.id})`).join("; ");
    return {
      count: entries.length,
      segment:
        "Available personal agents (ONLY when the user explicitly summons one with &Name or &id, " +
        "call list_profiles to read its profile and call create_agent with provider='<provider>/<model>', " +
        "notifyOnFinish=true, and settings={modeId, thinkingOptionId, systemPrompt, features: options} " +
        `to delegate in background and report back; never trigger without an explicit & mention): ${roster}`,
    };
  }
  const roster = entries.map((e) => `&${e.label} (id: ${e.id})`).join("、");
  return {
    count: entries.length,
    segment:
      "可用个人 Agent（仅当用户消息显式以 &名称 或 &ID 点名召唤时，调用 list_profiles 读取对应配置，并以 " +
      "provider='<provider>/<model>'、notifyOnFinish=true、settings={modeId, thinkingOptionId, systemPrompt, features: options} " +
      `调用 create_agent 派生后台子 Agent 执行后回传；未以 & 点名时绝不自动触发）：${roster}`,
  };
}

function renderCustomPromptPreview(
  rawTemplate: string | null | undefined,
  releaseRoot: string,
  skillEntries: ReadonlyArray<{ name: string; path: string }>,
  disabledSet: ReadonlySet<string>,
): {
  rendered: string | null;
  referencedSkills: string[];
  missingSkills: string[];
  disabledSkills: string[];
} {
  const normalized = typeof rawTemplate === "string" ? rawTemplate.replace(/\r\n?/g, "\n").trim() : "";
  if (!normalized) {
    return { rendered: null, referencedSkills: [], missingSkills: [], disabledSkills: [] };
  }
  const byName = new Map(skillEntries.map((entry) => [entry.name, entry.path]));
  const referencedSkills = extractReferencedSkillNames(normalized);
  const missingSkills: string[] = [];
  const disabledSkills: string[] = [];

  let rendered = normalized.replace(
    new RegExp(VALID_SKILL_PLACEHOLDER_RE.source, "g"),
    (fullMatch, name: string) => {
      const targetPath = byName.get(name);
      if (targetPath !== undefined) return targetPath;
      if (disabledSet.has(name)) {
        if (!disabledSkills.includes(name)) disabledSkills.push(name);
      } else if (!missingSkills.includes(name)) {
        missingSkills.push(name);
      }
      return fullMatch;
    },
  );
  rendered = rendered.split("{{SKILLS_DIR}}").join(`${releaseRoot}/skills`);
  if (rendered.includes("{{SKILL_PATH}}") && skillEntries.length > 0) {
    rendered = rendered.split("{{SKILL_PATH}}").join(skillEntries[0].path);
  }
  const trimmed = rendered.trim();
  return {
    rendered: trimmed || null,
    referencedSkills,
    missingSkills,
    disabledSkills,
  };
}

export function buildSharedPromptPreview(
  input: SharedPromptPreviewInput,
): SharedPromptPreviewResult {
  const releaseRoot = (input.releaseRoot ?? REDACTED_RELEASE_ROOT).replace(/\/+$/, "");
  const sortedSkills = [...new Set(input.activeSkillNames)].sort();
  const skillEntries = sortedSkills.map((name) => ({
    name,
    path: `${releaseRoot}/skills/${name}/SKILL.md`,
  }));
  const disabledSet = new Set(input.disabledSkillNames ?? []);

  const { rendered, referencedSkills, missingSkills, disabledSkills } = renderCustomPromptPreview(
    input.customPrompt,
    releaseRoot,
    skillEntries,
    disabledSet,
  );

  const effectiveLocale: ExtendsLocale =
    input.promptLocale === "en" || input.promptLocale === "zh-CN"
      ? input.promptLocale
      : rendered
        ? CJK_RE.test(rendered)
          ? "zh-CN"
          : "en"
        : "zh-CN";

  let customSegment: string | null = null;
  let skillsSegment: string | null = null;
  const inlinedSkills: string[] = [];
  const remainingSkills: string[] = [];

  if (rendered) {
    customSegment = rendered;
    const remainingEntries = skillEntries.filter((entry) => {
      if (rendered.includes(entry.path)) {
        inlinedSkills.push(entry.name);
        return false;
      }
      remainingSkills.push(entry.name);
      return true;
    });
    if (remainingEntries.length > 0) {
      if (effectiveLocale === "en") {
        const listed = remainingEntries.map((e) => `${e.name}: ${e.path}`).join("; ");
        skillsSegment = `Additional available shared skills (read the corresponding SKILL.md as needed): ${listed}`;
      } else {
        const listed = remainingEntries.map((e) => `${e.name}: ${e.path}`).join("；");
        skillsSegment = `其他可用共享技能（按需读取对应 SKILL.md）：${listed}`;
      }
    }
  } else if (skillEntries.length > 0) {
    for (const entry of skillEntries) remainingSkills.push(entry.name);
    if (effectiveLocale === "en") {
      const listed = skillEntries.map((e) => `${e.name}: ${e.path}`).join("; ");
      skillsSegment = `Available shared skills (read the corresponding SKILL.md as needed): ${listed}`;
    } else {
      const listed = skillEntries.map((e) => `${e.name}: ${e.path}`).join("；");
      skillsSegment = `可用共享技能（按需读取对应 SKILL.md）：${listed}`;
    }
  }

  const agentsInfo = input.enablePaseoTools
    ? formatPersonalAgentsSegment(input.profiles, effectiveLocale)
    : { segment: null, count: 0 };

  const lines = [customSegment, skillsSegment, agentsInfo.segment].filter(
    (line): line is string => Boolean(line),
  );
  const managedBlock = `${SHARED_PROMPT_START}\n${lines.join("\n")}\n${SHARED_PROMPT_END}`;

  return {
    effectiveLocale,
    customSegment,
    skillsSegment,
    agentsSegment: agentsInfo.segment,
    managedBlock,
    referencedSkills,
    inlinedSkills,
    remainingSkills,
    missingSkills,
    disabledSkills,
    activePersonalAgentCount: agentsInfo.count,
  };
}
