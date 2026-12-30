import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import "./setup.ts";
import {
  MAX_APPEND_SYSTEM_PROMPT_CHARS,
  REDACTED_RELEASE_ROOT,
  SHARED_PROMPT_END,
  SHARED_PROMPT_START,
  buildSharedPromptPreview,
  findMalformedSkillPlaceholders,
  normalizeAppendSystemPrompt,
  resolveBundlePromptLocale,
  validatePromptDraftClient,
  type PromptPreviewProfile,
  type SharedPromptPreviewInput,
} from "../shared/shared-prompt.ts";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function runPythonSyncPreview(input: {
  customPrompt: string | null;
  activeSkillNames: string[];
  profiles: PromptPreviewProfile[];
  enablePaseoTools: boolean;
  promptLocale: "en" | "zh-CN" | null;
  releaseRoot: string;
}): string {
  const pyScript = `
import json, sys
from pathlib import PurePosixPath
sys.path.insert(0, ${JSON.stringify(repoRoot)})
import sync

payload = json.loads(sys.argv[1])
release = PurePosixPath(payload["releaseRoot"])
skills = sorted(set(payload["activeSkillNames"]))
skill_entries = [(name, release / "skills" / name / "SKILL.md") for name in skills]
tpl = sync.normalize_custom_prompt(payload["customPrompt"])
rendered = sync.render_custom_prompt(tpl, release, skill_entries) if tpl is not None else None
personal = payload["profiles"] if payload["enablePaseoTools"] else None
out = sync.merge_prompt(
    "",
    None,
    skill_entries,
    custom_prompt=rendered,
    prompt_locale=payload["promptLocale"],
    personal_agents=personal,
)
sys.stdout.write(out)
`;
  return execFileSync("python3", ["-B", "-c", pyScript, JSON.stringify(input)], {
    encoding: "utf8",
  });
}

test("normalizeAppendSystemPrompt enforces security, marker, length, and placeholder syntax invariants", () => {
  assert.equal(normalizeAppendSystemPrompt(undefined), undefined);
  assert.equal(normalizeAppendSystemPrompt(null), undefined);
  assert.equal(normalizeAppendSystemPrompt(""), undefined);
  assert.equal(normalizeAppendSystemPrompt("   \r\n\t  "), undefined);

  assert.equal(
    normalizeAppendSystemPrompt("  First line\r\nSecond {{SKILL_PATH:paseo-engineering}} {{SKILLS_DIR}}  "),
    "First line\nSecond {{SKILL_PATH:paseo-engineering}} {{SKILLS_DIR}}",
  );
  assert.equal(
    normalizeAppendSystemPrompt("Fallback default {{SKILL_PATH}}"),
    "Fallback default {{SKILL_PATH}}",
  );

  // Non-string rejected
  assert.throws(() => normalizeAppendSystemPrompt(123), /must be a string/);
  assert.throws(() => normalizeAppendSystemPrompt({}), /must be a string/);

  // NUL & lone UTF-16 surrogates rejected
  assert.throws(() => normalizeAppendSystemPrompt("hello\0world"), /NUL byte/);
  assert.throws(() => normalizeAppendSystemPrompt("bad \uD800 surrogate"), /UTF-16 surrogate/);
  assert.throws(() => normalizeAppendSystemPrompt("bad \uDC00 surrogate"), /UTF-16 surrogate/);

  // Reserved paseo-shared markers rejected (exact and spaced variants)
  assert.throws(() => normalizeAppendSystemPrompt(`prefix ${SHARED_PROMPT_START}`), /paseo-shared markers/);
  assert.throws(() => normalizeAppendSystemPrompt(`suffix ${SHARED_PROMPT_END}`), /paseo-shared markers/);
  assert.throws(
    () => normalizeAppendSystemPrompt("inject <!--  paseo-shared:start  --> block"),
    /paseo-shared markers/,
  );

  // 32KB character limit enforced
  assert.equal(
    normalizeAppendSystemPrompt("a".repeat(MAX_APPEND_SYSTEM_PROMPT_CHARS))?.length,
    MAX_APPEND_SYSTEM_PROMPT_CHARS,
  );
  assert.throws(
    () => normalizeAppendSystemPrompt("a".repeat(MAX_APPEND_SYSTEM_PROMPT_CHARS + 1)),
    /exceeds 32768 characters/,
  );

  // Malformed {{SKILL_PATH:...}} placeholders rejected
  for (const bad of [
    "Read {{SKILL_PATH:}} now",
    "Read {{SKILL_PATH:bad space}} now",
    "Read {{SKILL_PATH:-leading-dash}} now",
    "Read {{SKILL_PATH:unclosed",
    "Read {{SKILL_PATH:unclosed\nnext line}} now",
    "Read {{SKILL_PATH:../escape}} now",
  ]) {
    assert.ok(findMalformedSkillPlaceholders(bad).length > 0, `expected malformed hit for: ${bad}`);
    assert.throws(() => normalizeAppendSystemPrompt(bad), /Invalid skill placeholder syntax/);
  }
});

test("validatePromptDraftClient distinguishes all 6 client-side inline validation categories", () => {
  const activeSkillNames = ["paseo-engineering", "code-review"];
  const disabledSkillNames = ["oss-showcase"];

  assert.equal(
    validatePromptDraftClient({
      draft: "Read {{SKILL_PATH:paseo-engineering}} under {{SKILLS_DIR}}.",
      activeSkillNames,
      disabledSkillNames,
    }),
    null,
  );
  assert.equal(
    validatePromptDraftClient({
      draft: "   \n  ",
      activeSkillNames: [],
      disabledSkillNames,
    }),
    null,
  );

  // 1. Reserved marker
  assert.deepEqual(
    validatePromptDraftClient({
      draft: "Hello <!-- paseo-shared:end -->",
      activeSkillNames,
    }),
    { code: "RESERVED_MARKER" },
  );

  // 2. Exceeds 32KB
  assert.deepEqual(
    validatePromptDraftClient({
      draft: "x".repeat(MAX_APPEND_SYSTEM_PROMPT_CHARS + 5),
      activeSkillNames,
    }),
    {
      code: "TOO_LONG",
      maxChars: MAX_APPEND_SYSTEM_PROMPT_CHARS,
      actualChars: MAX_APPEND_SYSTEM_PROMPT_CHARS + 5,
    },
  );

  // 3. Malformed variable syntax
  assert.deepEqual(
    validatePromptDraftClient({
      draft: "Broken {{SKILL_PATH:bad slug}}",
      activeSkillNames,
    }),
    { code: "MALFORMED_PLACEHOLDER", placeholder: "{{SKILL_PATH:bad slug}}" },
  );

  // 4. Disabled skill reference
  assert.deepEqual(
    validatePromptDraftClient({
      draft: "Use {{SKILL_PATH:oss-showcase}} here",
      activeSkillNames,
      disabledSkillNames,
    }),
    { code: "DISABLED_SKILL", skills: ["oss-showcase"] },
  );

  // 5. Unknown skill reference
  assert.deepEqual(
    validatePromptDraftClient({
      draft: "Use {{SKILL_PATH:nonexistent-skill}} here",
      activeSkillNames,
      disabledSkillNames,
    }),
    { code: "UNKNOWN_SKILL", skills: ["nonexistent-skill"] },
  );

  // 6. Parameterless {{SKILL_PATH}} without any active skills
  assert.deepEqual(
    validatePromptDraftClient({
      draft: "Default {{SKILL_PATH}}",
      activeSkillNames: [],
      disabledSkillNames,
    }),
    { code: "DEFAULT_SKILL_WITHOUT_SKILLS" },
  );
});

test("buildSharedPromptPreview matches Python sync.py byte-for-byte across locales, inline deduplication, and MCP toggle", () => {
  const sampleProfiles: PromptPreviewProfile[] = [
    {
      id: "architect",
      name: "资深架构师",
      systemPrompt: "You design clean layered systems.",
    },
    {
      id: "preset_only",
      name: "Fast Model Preset",
    },
    {
      id: "disabled_agent",
      name: "Paused Reviewer",
      systemPrompt: "Should be skipped when disabled.",
      enabled: false,
    },
    {
      id: "qa_verifier",
      name: "  QA Verifier  ",
      systemPrompt: "Verify every acceptance gate.",
    },
    {
      id: "architect",
      name: "Duplicate ID Ignored",
      systemPrompt: "Duplicate id must be skipped.",
    },
    {
      id: "fallback_id_only",
      name: "   ",
      systemPrompt: "Uses id when name is blank.",
    },
  ];

  const cases: Array<{
    label: string;
    input: SharedPromptPreviewInput & { promptLocale: "en" | "zh-CN" | null };
  }> = [
    {
      label: "Chinese custom prompt with one inlined skill, remaining skills, SKILLS_DIR, and MCP on",
      input: {
        customPrompt:
          "处理复杂工程任务前先读取 {{SKILL_PATH:paseo-engineering}}（技能根目录：{{SKILLS_DIR}}）。",
        activeSkillNames: ["repo-hardening", "paseo-engineering", "code-review"],
        profiles: sampleProfiles,
        enablePaseoTools: true,
        promptLocale: "zh-CN",
      },
    },
    {
      label: "English custom prompt with all skills inlined and MCP on",
      input: {
        customPrompt:
          "Primary: {{SKILL_PATH:alpha-skill}} and secondary: {{SKILL_PATH:beta-skill}}.",
        activeSkillNames: ["beta-skill", "alpha-skill"],
        profiles: sampleProfiles,
        enablePaseoTools: true,
        promptLocale: "en",
      },
    },
    {
      label: "Parameterless {{SKILL_PATH}} expands to sorted first skill and deduplicates it from Additional list",
      input: {
        customPrompt: "Start with {{SKILL_PATH}} before coding.",
        activeSkillNames: ["zeta-skill", "alpha-skill"],
        profiles: sampleProfiles,
        enablePaseoTools: false,
        promptLocale: "en",
      },
    },
    {
      label: "Empty custom prompt in English with MCP on",
      input: {
        customPrompt: "   ",
        activeSkillNames: ["paseo-engineering", "release-engineering"],
        profiles: sampleProfiles,
        enablePaseoTools: true,
        promptLocale: "en",
      },
    },
    {
      label: "Empty custom prompt in Chinese with MCP off (omits personal agents segment)",
      input: {
        customPrompt: null,
        activeSkillNames: ["paseo-engineering"],
        profiles: sampleProfiles,
        enablePaseoTools: false,
        promptLocale: null,
      },
    },
    {
      label: "Auto-detected locale from CJK custom prompt when promptLocale is null",
      input: {
        customPrompt: "始终用简明中文汇报实证结论。",
        activeSkillNames: ["paseo-engineering"],
        profiles: sampleProfiles,
        enablePaseoTools: true,
        promptLocale: null,
      },
    },
    {
      label: "Auto-detected English locale from ASCII custom prompt when promptLocale is null",
      input: {
        customPrompt: "Always verify all gates before committing.",
        activeSkillNames: ["paseo-engineering"],
        profiles: [],
        enablePaseoTools: true,
        promptLocale: null,
      },
    },
  ];

  for (const tc of cases) {
    const tsPreview = buildSharedPromptPreview(tc.input);
    const pyBlock = runPythonSyncPreview({
      customPrompt: tc.input.customPrompt ?? null,
      activeSkillNames: [...tc.input.activeSkillNames],
      profiles: [...tc.input.profiles],
      enablePaseoTools: tc.input.enablePaseoTools,
      promptLocale: tc.input.promptLocale,
      releaseRoot: REDACTED_RELEASE_ROOT,
    });
    assert.equal(tsPreview.managedBlock, pyBlock, `Parity mismatch in case: ${tc.label}`);
  }

  // Non-throwing live editor preview when draft references missing or disabled skills
  const draftWithMissing = buildSharedPromptPreview({
    customPrompt: "Read {{SKILL_PATH:disabled-one}} and {{SKILL_PATH:unknown-two}} and {{SKILL_PATH}}",
    activeSkillNames: [],
    disabledSkillNames: ["disabled-one"],
    profiles: [],
    enablePaseoTools: true,
    promptLocale: "en",
  });
  assert.deepEqual(draftWithMissing.disabledSkills, ["disabled-one"]);
  assert.deepEqual(draftWithMissing.missingSkills, ["unknown-two"]);
  assert.match(draftWithMissing.customSegment ?? "", /\{\{SKILL_PATH:disabled-one\}\}/);
  assert.match(draftWithMissing.customSegment ?? "", /\{\{SKILL_PATH\}\}/);

  assert.equal(
    resolveBundlePromptLocale({
      extendsLocale: undefined,
      customPrompt: "Read English rules",
      profiles: [{ name: "中文角色名" }],
    }),
    "zh-CN",
  );
  assert.equal(
    resolveBundlePromptLocale({
      extendsLocale: "en",
      customPrompt: "包含中文但受上游 extends.locale 约束",
      profiles: [{ name: "中文角色名" }],
    }),
    "en",
  );
});
