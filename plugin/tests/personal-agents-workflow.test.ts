import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import "./setup.ts";

const {
  isPersonalAgentProfile,
  parseSkillWorkflow,
  pickWorkflowText,
  sanitizeKitProfile,
} = await import("../shared/contracts.ts").then(async (c) => {
  const kp = await import("../shared/kit-profile.ts");
  return { ...c, ...kp };
});
const {
  fetchHubSnapshot,
  publishHubKit,
  clearHubSnapshotCache,
} = await import("../server/hub-sync.ts");
const { HubManager } = await import("../server/hub-manager.ts");
const { EnrollmentLeaseCoordinator, ObservationStore } = await import("../server/coordinator.ts");
const { PolicySchema } = await import("../shared/settings.ts");
const {
  composePersonalAgentMention,
  extractStandaloneTask,
  extractPersonalAgentSummary,
  findActiveAmpersandTrigger,
  PersonalAgentInvokeInputSchema,
  PersonalAgentInvokeOutputSchema,
} = await import("../shared/contracts-invoke.ts");
const {
  PersonalAgentInvoker,
  resolveTargetPersonalAgent,
} = await import("../server/personal-agent-invoke.ts");
const {
  buildWorkflowConnectorSvg,
  computeWorkflowDagLayout,
} = await import("../client/skill-workflow-layout.ts");

const SAMPLE_ENGINEERING_WORKFLOW = JSON.stringify(
  {
    version: 1,
    skill: "paseo-engineering",
    roles: [
      { id: "coordinator", tag: "[Coordinator]", writable: false, name: { en: "Coordinator", "zh-CN": "总诊·协调官" }, summary: { en: "Aligns gates", "zh-CN": "主导诊断与合入" } },
      { id: "triage", tag: "[Triage]", writable: false, name: { en: "Essence Triage", "zh-CN": "本质分流官" }, summary: { en: "Finds root cause", "zh-CN": "定位根因" } },
      { id: "explorer", tag: "[Explorer]", writable: false, name: { en: "Orthogonal Explorer", "zh-CN": "正交探路员" }, summary: { en: "Compares options", "zh-CN": "方案权衡" } },
      { id: "redteam", tag: "[Red-Team]", writable: false, name: { en: "Red-Team Skeptic", "zh-CN": "独立红队官" }, summary: { en: "Falsifies plans", "zh-CN": "红队证伪" } },
      { id: "worker", tag: "[Worker]", writable: true, name: { en: "Isolated Worker", "zh-CN": "隔离执行员" }, summary: { en: "Writes code in worktree", "zh-CN": "隔离实现" } },
      { id: "reviewer", tag: "[Reviewer]", writable: false, name: { en: "Independent Reviewer", "zh-CN": "独立审查官" }, summary: { en: "Audits diffs", "zh-CN": "独立终审" } },
    ],
    modes: [
      {
        id: "gear-1",
        name: { en: "Gear 1 · Fast Fix", "zh-CN": "Gear 1 · 快速修复" },
        stages: [
          { id: "triage", name: { en: "Root Triage", "zh-CN": "本质分流" }, role: "triage", count: "1" },
          { id: "implement", name: { en: "Isolated Fix", "zh-CN": "隔离实现" }, role: "worker", count: "1" },
          { id: "postreview", name: { en: "Post-Review", "zh-CN": "独立终审" }, role: "reviewer", count: "1" },
          { id: "integrate", name: { en: "Merge & Verify", "zh-CN": "合入验证" }, role: "coordinator", count: "1" },
        ],
      },
      {
        id: "gear-2",
        name: { en: "Gear 2 · Deep Solve", "zh-CN": "Gear 2 · 深度攻坚" },
        stages: [
          { id: "triage", name: { en: "Root Triage", "zh-CN": "本质分流" }, role: "triage", count: "1" },
          { id: "redteam", name: { en: "Red-Team", "zh-CN": "红队反证" }, role: "redteam", count: "1" },
          { id: "align", name: { en: "User Align", "zh-CN": "方案对齐" }, role: "coordinator", count: "1", humanStop: true },
          { id: "implement", name: { en: "Isolated Build", "zh-CN": "隔离实现" }, role: "worker", count: "1..2", parallel: true },
          { id: "postreview", name: { en: "Dual Post-Review", "zh-CN": "双路终审" }, role: "reviewer", count: "2", parallel: true },
        ],
      },
      {
        id: "gear-3",
        name: { en: "Gear 3 · Explore & Spike", "zh-CN": "Gear 3 · 探索试炼" },
        stages: [
          { id: "explore", name: { en: "Prior-Art Survey", "zh-CN": "正交调研" }, role: "explorer", count: "1..2", parallel: true },
          { id: "spike", name: { en: "PoC Spike", "zh-CN": "隔离试炼" }, role: "worker", count: "1" },
          { id: "decision", name: { en: "Go / Pivot / Kill", "zh-CN": "路线裁决" }, role: "coordinator", count: "1", humanStop: true },
        ],
      },
    ],
  },
  null,
  2,
);

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
}

function initGitBareWithCommit(
  workRoot: string,
  name: string,
  files: Record<string, string>,
): { barePath: string; head: string } {
  const barePath = join(workRoot, `${name}.git`);
  const seedPath = join(workRoot, `${name}-seed`);
  mkdirSync(barePath, { recursive: true });
  mkdirSync(seedPath, { recursive: true });
  git(barePath, "init", "--bare", "--initial-branch=main");
  git(seedPath, "init", "--initial-branch=main");
  git(seedPath, "config", "user.name", "Test Bot");
  git(seedPath, "config", "user.email", "bot@example.com");
  for (const [rel, content] of Object.entries(files)) {
    const full = join(seedPath, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, "utf8");
  }
  git(seedPath, "add", "-A");
  git(seedPath, "commit", "-m", "initial commit");
  git(seedPath, "remote", "add", "origin", barePath);
  git(seedPath, "push", "origin", "HEAD:refs/heads/main");
  const head = git(seedPath, "rev-parse", "HEAD");
  return { barePath, head };
}

test("Personal agent systemPrompt normalization, legacy notes stripping, and generic workflow.json schema", () => {
  const cleaned = sanitizeKitProfile({
    id: "my_architect",
    name: "  My Architect  ",
    provider: "antigravity",
    model: "gemini-4-carbon",
    notes: "Legacy notes should disappear",
    systemPrompt: "  Review from root invariants.\r\nAvoid redundant code.  ",
    enabled: true,
  });
  assert.equal("notes" in cleaned, false);
  assert.equal("enabled" in cleaned, false);
  assert.equal(cleaned.systemPrompt, "Review from root invariants.\nAvoid redundant code.");
  assert.equal(isPersonalAgentProfile(cleaned), true);

  const disabledProfile = sanitizeKitProfile({
    id: "paused_agent",
    name: "Paused Agent",
    provider: "codex",
    model: "gpt-6.3-astra",
    systemPrompt: "Focused security auditor.",
    enabled: false,
  });
  assert.equal(disabledProfile.enabled, false);
  assert.equal(isPersonalAgentProfile(disabledProfile), true);

  const plainPreset = sanitizeKitProfile({
    id: "gemini_carbon",
    name: "Gemini 4 Carbon",
    provider: "antigravity",
    model: "gemini-4-carbon",
    systemPrompt: "   \r\n  ",
  });
  assert.equal("systemPrompt" in plainPreset, false);
  assert.equal(isPersonalAgentProfile(plainPreset), false);

  const wf = parseSkillWorkflow(SAMPLE_ENGINEERING_WORKFLOW);
  assert.ok(wf, "Expected paseo-engineering/workflow.json to parse cleanly");
  assert.equal(wf.roles.length, 6);
  assert.equal(wf.modes.length, 3);
  assert.equal(pickWorkflowText(wf.roles[4].name, "en"), "Isolated Worker");
  assert.equal(pickWorkflowText(wf.roles[4].name, "zh-CN"), "隔离执行员");
  assert.equal(wf.roles[4].writable, true);
  assert.equal(wf.roles[0].writable, false);

  // Generic custom skill workflow (not hardcoded to paseo-engineering!)
  const customWf = parseSkillWorkflow(
    JSON.stringify({
      version: 1,
      skill: "article-pipeline",
      roles: [
        { id: "drafter", writable: true, name: "Drafter", summary: "Writes draft" },
        { id: "editor", writable: false, name: "Editor", summary: "Polishes prose" },
      ],
      modes: [
        {
          id: "default",
          name: "Publish Flow",
          stages: [
            { id: "draft", name: "Draft", role: "drafter", count: "1" },
            { id: "review", name: "Polish", role: "editor", count: "1", humanStop: true },
          ],
        },
      ],
    }),
  );
  assert.ok(customWf);
  assert.equal(customWf.skill, "article-pipeline");
  assert.equal(parseSkillWorkflow(JSON.stringify({ version: 1, roles: [], modes: [] })), null);
});

test("Disabled paseo-engineering stays unmounted while exposing its workflow diagram, personal agents, unmanaged import, and non-destructive skill/agent toggles", async () => {
  const work = mkdtempSync(join(tmpdir(), "fleet-personal-wf-"));
  try {
    clearHubSnapshotCache();
    const rawWf = SAMPLE_ENGINEERING_WORKFLOW;
    const upstream = initGitBareWithCommit(work, "upstream", {
      "profiles.zh-CN.json": JSON.stringify(
        {
          version: 1,
          enable_paseo_tools: true,
          append_system_prompt:
            "Global engineering entry: {{SKILL_PATH:paseo-engineering}}",
          profiles: [
            {
              id: "paseo_eng_coordinator",
              name: "总诊·协调官",
              provider: "antigravity",
              model: "gemini-4-carbon",
            },
          ],
        },
        null,
        2,
      ),
      "skills/paseo-engineering/SKILL.md":
        "---\nname: paseo-engineering\ndescription: Multi-agent workflow\n---\n# Engineering\n",
      "skills/paseo-engineering/workflow.json": rawWf,
      "skills/oss-showcase/SKILL.md":
        "---\nname: oss-showcase\ndescription: OSS showcase skill\n---\n# Showcase\n",
    });

    const privateRepo = initGitBareWithCommit(work, "private-shared", {
      "profiles.json": JSON.stringify(
        {
          version: 1,
          enable_paseo_tools: true,
          extends: {
            repository: upstream.barePath,
            branch: "main",
            locale: "zh-CN",
          },
          disabled_upstream_skills: ["paseo-engineering"],
          disabled_upstream_profiles: ["paseo_eng_coordinator"],
          profiles: [
            {
              id: "gemini_carbon",
              name: "Gemini 4 Carbon",
              provider: "antigravity",
              model: "gemini-4-carbon",
              modeId: "full-access",
              thinkingOptionId: "high",
            },
            {
              id: "my_reviewer",
              name: "我的架构师",
              provider: "antigravity",
              model: "gemini-4-carbon",
              systemPrompt: "始终从根因审视设计，拒绝冗余兼容代码。",
            },
          ],
        },
        null,
        2,
      ),
      "skills/article-publisher/SKILL.md":
        "---\nname: article-publisher\ndescription: Publish articles\n---\n# Publisher\n",
      "skills/article-publisher/scripts/helper.py": "#!/usr/bin/env python3\nprint('ok')\n",
    });

    const mirrorRoot = join(work, "mirror");
    const snap1 = await fetchHubSnapshot({
      repository: privateRepo.barePath,
      branch: "main",
      mirrorRoot,
      allowLocalForTesting: true,
    });

    // 1. paseo-engineering stays 100% disabled in bundle.files and append_system_prompt!
    assert.equal(snap1.skills.includes("paseo-engineering"), false);
    assert.equal(
      Object.keys(snap1.bundle.files).some((k) => k.startsWith("paseo-engineering/")),
      false,
    );
    assert.equal(snap1.bundle.append_system_prompt, undefined);
    // Yet its workflow diagram metadata IS available for preview!
    assert.ok(snap1.skillWorkflows?.["paseo-engineering"]);
    assert.equal(snap1.skillWorkflows["paseo-engineering"].roles.length, 6);
    assert.equal(snap1.skillWorkflows["paseo-engineering"].modes.length, 3);

    // 2. Toggle private skill `article-publisher` OFF -> preserved in Git on disk, unmounted from bundle.files!
    const pubDisableSkill = await publishHubKit({
      repository: privateRepo.barePath,
      branch: "main",
      baseRevision: privateRepo.head,
      enablePaseoTools: true,
      disabledSkills: ["article-publisher"],
      upsertedSkills: [],
      deletedSkills: [],
      mirrorRoot,
      allowLocalForTesting: true,
    });
    assert.equal(pubDisableSkill.ok, true);
    if (!pubDisableSkill.ok) throw Error(pubDisableSkill.message);
    assert.deepEqual(pubDisableSkill.snapshot.skills, ["oss-showcase"]);
    assert.equal(
      Object.keys(pubDisableSkill.snapshot.bundle.files).some((k) =>
        k.startsWith("article-publisher/"),
      ),
      false,
    );
    assert.equal(pubDisableSkill.snapshot.disabledSkills?.length, 1);
    assert.equal(pubDisableSkill.snapshot.disabledSkills?.[0].name, "article-publisher");
    assert.deepEqual(pubDisableSkill.snapshot.disabledSkills?.[0].companionFiles, [
      "scripts/helper.py",
    ]);
    // Verify files in Git repository were NOT deleted!
    const keptHelper = execFileSync(
      "git",
      [
        "--git-dir",
        privateRepo.barePath,
        "show",
        `${pubDisableSkill.newRevision}:skills/article-publisher/scripts/helper.py`,
      ],
      { encoding: "utf8" },
    );
    assert.match(keptHelper, /print\('ok'\)/);

    // 3. Toggle Personal Agent `my_reviewer` OFF -> preserved in profiles.json with enabled:false, excluded from bundle.profiles!
    const pubDisableAgent = await publishHubKit({
      repository: privateRepo.barePath,
      branch: "main",
      baseRevision: pubDisableSkill.newRevision,
      enablePaseoTools: true,
      upsertedProfiles: [
        {
          id: "my_reviewer",
          name: "我的架构师",
          provider: "antigravity",
          model: "gemini-4-carbon",
          systemPrompt: "始终从根因审视设计，拒绝冗余兼容代码。",
          enabled: false,
        },
      ],
      upsertedSkills: [],
      deletedSkills: [],
      mirrorRoot,
      allowLocalForTesting: true,
    });
    assert.equal(pubDisableAgent.ok, true);
    if (!pubDisableAgent.ok) throw Error(pubDisableAgent.message);
    assert.deepEqual(
      pubDisableAgent.snapshot.bundle.profiles.map((p) => p.id),
      ["gemini_carbon"],
    );
    assert.equal(pubDisableAgent.snapshot.disabledProfiles?.length, 1);
    assert.equal(pubDisableAgent.snapshot.disabledProfiles?.[0].id, "my_reviewer");
    assert.equal(
      pubDisableAgent.snapshot.disabledProfiles?.[0].systemPrompt,
      "始终从根因审视设计，拒绝冗余兼容代码。",
    );

    // 4. HubManager.getKit discovers local unmanaged Paseo profiles without resurrecting disabled/hidden profiles!
    const store = new ObservationStore(join(work, "obs.json"));
    const leases = new EnrollmentLeaseCoordinator();
    const policyValues = PolicySchema.parse({
      repository: "https://example.com/Scrates1/paseo-shared.git",
      branch: "main",
      locale: "zh-CN",
    });
    const hub = new HubManager({
      store,
      leases,
      allowLocalExtendsForTesting: true,
      fetchSnapshot: (opts) =>
        fetchHubSnapshot({
          ...opts,
          repository: privateRepo.barePath,
          mirrorRoot,
          allowLocalForTesting: true,
        }),
      settings: {
        read: async () => ({ status: "ready" as const, values: policyValues }),
      },
    });
    const mockPaseo = {
      hosts: {
        list: async () => ({ self: { serverId: "srv_hub", label: "hub" }, hosts: [] }),
        client: () => ({
          config: {
            get: async () => ({
              config: {
                agentProfiles: [
                  // Active managed: must NOT appear in unmanagedProfiles
                  { id: "gemini_carbon", name: "Gemini 4 Carbon", provider: "antigravity", model: "gemini-4-carbon" },
                  // Disabled personal agent: must NOT be resurrected as unmanaged!
                  { id: "my_reviewer", name: "我的架构师", provider: "antigravity", model: "gemini-4-carbon" },
                  // Disabled upstream role: must NOT be resurrected as unmanaged!
                  { id: "paseo_eng_coordinator", name: "总诊·协调官", provider: "antigravity", model: "gemini-4-carbon" },
                  // Genuine local unmanaged Paseo profile: MUST appear for 1-click import!
                  {
                    id: "local_rust_expert",
                    name: "Local Rust Expert",
                    provider: "codex",
                    model: "gpt-6.3-astra",
                    systemPrompt: "Write zero-copy Rust.",
                  },
                ],
              },
            }),
          },
        }),
      },
    };
    const kitOut = await hub.getKit(mockPaseo as never, { forceRefresh: true, checkWritable: false });
    // Even with checkWritable:false, re-test with checkWritable:true using stub probe
    const hubWritable = new HubManager({
      store,
      leases,
      allowLocalExtendsForTesting: true,
      fetchSnapshot: (opts) =>
        fetchHubSnapshot({
          ...opts,
          repository: privateRepo.barePath,
          mirrorRoot,
          allowLocalForTesting: true,
        }),
      probeWriteAccess: async () => ({
        writable: true,
        reason: null,
        readOnlyCode: null,
        gitIdentityFallback: false,
      }),
      settings: {
        read: async () => ({ status: "ready" as const, values: policyValues }),
      },
    });
    assert.equal(kitOut.skills.includes("paseo-engineering" as never), false);
    const liveKit = await hubWritable.getKit(mockPaseo as never, {
      forceRefresh: true,
      checkWritable: true,
    });
    assert.deepEqual(
      (liveKit.unmanagedProfiles ?? []).map((p) => p.id),
      ["local_rust_expert"],
    );
    assert.equal(liveKit.unmanagedProfiles?.[0].systemPrompt, "Write zero-copy Rust.");
    assert.ok(liveKit.skillWorkflows?.["paseo-engineering"]);

    // 5. Re-enable both `article-publisher` and `my_reviewer` cleanly!
    const pubReEnable = await publishHubKit({
      repository: privateRepo.barePath,
      branch: "main",
      baseRevision: pubDisableAgent.newRevision,
      enablePaseoTools: true,
      disabledSkills: [],
      upsertedProfiles: [
        {
          id: "my_reviewer",
          name: "我的架构师",
          provider: "antigravity",
          model: "gemini-4-carbon",
          systemPrompt: "始终从根因审视设计，拒绝冗余兼容代码。",
          enabled: true,
        },
      ],
      upsertedSkills: [],
      deletedSkills: [],
      mirrorRoot,
      allowLocalForTesting: true,
    });
    assert.equal(pubReEnable.ok, true);
    if (!pubReEnable.ok) throw Error(pubReEnable.message);
    assert.deepEqual(pubReEnable.snapshot.skills, ["article-publisher", "oss-showcase"]);
    assert.deepEqual(
      pubReEnable.snapshot.bundle.profiles.map((p) => p.id),
      ["gemini_carbon", "my_reviewer"],
    );
    assert.equal(
      pubReEnable.snapshot.bundle.profiles[1].systemPrompt,
      "始终从根因审视设计，拒绝冗余兼容代码。",
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("Only a single leading half-width or full-width ampersand opens the picker", () => {
  assert.deepEqual(findActiveAmpersandTrigger("&"), { start: 0, end: 1, query: "" });
  assert.deepEqual(findActiveAmpersandTrigger("＆"), { start: 0, end: 1, query: "" });
  assert.deepEqual(findActiveAmpersandTrigger("&文"), { start: 0, end: 2, query: "文" });
  assert.deepEqual(findActiveAmpersandTrigger("  ＆Rust"), { start: 2, end: 7, query: "Rust" });
  for (const input of ["", "帮我看看这段 &Rust", "npm test &&", "npm test && git status", "&&",
    "＆&", "＆＆", "cmd1 &", "A &", "https://example.com?a=1&b=2", "a & b", "&a ", "&a&", "&a＆"]) {
    assert.equal(findActiveAmpersandTrigger(input), null, input);
  }
});

test("Mention completion replaces only the leading summon and standalone chats receive only the task", () => {
  for (const text of ["", "  ", "&", "&第一", "＆第一", " &旧角色  ", "＆「旧 角色」 "]) {
    assert.equal(composePersonalAgentMention(text, "Code Review"), "&「Code Review」 ", text);
    assert.equal(extractStandaloneTask(text), undefined, text);
  }
  for (const [text, task] of [
    ["帮我审一下方案", "帮我审一下方案"],
    ["&旧角色 帮我审一下方案", "帮我审一下方案"],
    ["&「旧 角色」 帮我审一下方案", "帮我审一下方案"],
    ['  ＆"Code Review"\n  检查\n第二段  ', "检查\n第二段"],
    ["&'Code Review' &另一个 任务", "&另一个 任务"],
    ["帮我看看 &文", "帮我看看 &文"],
    ["cmd1 &", "cmd1 &"],
    ["&& echo", "&& echo"],
  ]) {
    assert.equal(composePersonalAgentMention(text, "新"), "&新 " + task, text);
    assert.equal(extractStandaloneTask(text), task, text);
  }
});

test("Standalone contract normalizes optional tasks and rejects legacy fields and invalid text", () => {
  const input = { workspaceId: "demo", profileId: "review" };
  assert.deepEqual(PersonalAgentInvokeInputSchema.parse(input), input);
  for (const task of ["", "  \r\n　\t"]) {
    assert.equal(PersonalAgentInvokeInputSchema.parse({ ...input, task }).task, undefined);
  }
  assert.equal(PersonalAgentInvokeInputSchema.parse({ ...input, task: "  a\r\nb " }).task, "a\nb");
  assert.equal(PersonalAgentInvokeInputSchema.parse({ ...input, task: "x".repeat(16384) }).task?.length, 16384);
  for (const extra of [
    { task: "x".repeat(16385) }, { task: "\0" }, { task: null }, { task: 1 },
    { mode: "standalone" }, { parentAgentId: "parent" }, { includeRecentContext: false },
  ]) {
    assert.equal(PersonalAgentInvokeInputSchema.safeParse({ ...input, ...extra }).success, false);
  }
  const output = { ok: true, childAgentId: "child", profileId: "review", profileName: "Review" };
  assert.deepEqual(PersonalAgentInvokeOutputSchema.parse(output), output);
  assert.equal(PersonalAgentInvokeOutputSchema.safeParse({ ...output, mode: "standalone" }).success, false);
});

test("Personal agents require an active system prompt and resolve by ID, name or unique prefix", () => {
  assert.equal(
    extractPersonalAgentSummary({ id: "bare_preset", provider: "codex", model: "gpt-5.4" }),
    null,
  );
  assert.equal(
    extractPersonalAgentSummary({
      id: "disabled_agent",
      provider: "codex",
      model: "gpt-5.4",
      systemPrompt: "Audit code.",
      enabled: false,
    }),
    null,
  );
  const validSummary = extractPersonalAgentSummary({
    id: "rust_auditor",
    name: "Rust 安全审计员",
    provider: "codex",
    model: "gpt-5.4",
    thinkingOptionId: "high",
    systemPrompt: "  专职并发与内存边界审查。  ",
  });
  assert.ok(validSummary);
  assert.equal(validSummary.systemPrompt, "专职并发与内存边界审查。");

  const pool = [
    { id: "rust_auditor", name: "Rust 安全审计员" },
    { id: "rust_perf", name: "Rust 性能官" },
    { id: "prose_editor", name: "文章润色官" },
  ];
  assert.equal(resolveTargetPersonalAgent(pool, "&rust_auditor")?.id, "rust_auditor");
  assert.equal(resolveTargetPersonalAgent(pool, "文章润色官")?.id, "prose_editor");
  assert.equal(resolveTargetPersonalAgent(pool, "prose")?.id, "prose_editor");
  assert.equal(resolveTargetPersonalAgent(pool, "rust"), null);
});

test("PersonalAgentInvoker creates a configured blank chat or sends exactly the supplied first message", async () => {
  const createdCalls: Array<Record<string, unknown>> = [];
  const mockPaseo = {
    config: {
      get: async () => ({
        config: {
          agentProfiles: [
            { id: "gemini_carbon", name: "Gemini Carbon", provider: "antigravity", model: "gemini-4-carbon" },
            {
              id: "rust_auditor",
              name: "Rust 安全审计员",
              provider: "codex",
              model: "gpt-5.4",
              modeId: "read-only",
              thinkingOptionId: "high",
              systemPrompt: "只读审查并发锁与 unsafe 边界。",
              options: { fast_mode: true },
            },
          ],
        },
      }),
    },
    workspaces: {
      ref: (workspaceId: string) => ({
        agents: {
          create: async (opts: Record<string, unknown>) => {
            createdCalls.push({ workspaceId, ...opts });
            return { id: "agt_child_rust_01" };
          },
        },
      }),
    },
  };

  const invoker = new PersonalAgentInvoker();
  const listed = await invoker.list(mockPaseo as never);
  assert.deepEqual(
    listed.profiles.map((p) => p.id),
    ["rust_auditor"],
    "Only profiles with non-empty systemPrompt should appear as summonable personal agents",
  );

  assert.equal("options" in listed.profiles[0], false);
  const input = { workspaceId: "wks_demo", profileId: "rust_auditor" };
  const notFound = await invoker.invoke(mockPaseo as never, { ...input, profileId: "nonexistent" });
  assert.equal(!notFound.ok && notFound.code, "PROFILE_NOT_FOUND");
  assert.equal(createdCalls.length, 0);

  const config = {
    provider: "codex/gpt-5.4",
    modeId: "read-only",
    thinkingOptionId: "high",
    systemPrompt: "只读审查并发锁与 unsafe 边界。",
    options: { fast_mode: true },
  };
  const expected = {
    ok: true, childAgentId: "agt_child_rust_01", profileId: input.profileId, profileName: "Rust 安全审计员",
  };
  assert.deepEqual(await invoker.invoke(mockPaseo as never, input), expected);
  const task = "检查锁顺序\n第二段";
  assert.deepEqual(await invoker.invoke(mockPaseo as never, { ...input, profileId: expected.profileName, task }), expected);
  assert.deepEqual(createdCalls, [
    { workspaceId: input.workspaceId, title: "[&Rust 安全审计员]", config },
    { workspaceId: input.workspaceId, title: "[&Rust 安全审计员] 检查锁顺序", config, prompt: task },
  ]);
});

test("Codex-only host skips unsupported base model preset without MODEL_OVERRIDE_REQUIRED once personal agents are adapted", async () => {
  const { inspectHostViaRpc } = await import("../shared/remote-ops.ts");
  const { validateRoleAvailability } = await import("../server/hub-host-overrides.ts");
  const { deriveHostViewModel } = await import("../client/fleet-model.ts");
  const { computeRoleFleetSummary } = await import("../client/fleet-catalog.ts");

  const kitProfiles = [
    {
      id: "gemini_carbon",
      name: "Gemini 4 Carbon",
      provider: "antigravity",
      model: "gemini-4-carbon",
      modeId: "full-access",
      thinkingOptionId: "high",
    },
    {
      id: "codex_astra",
      name: "Codex GPT-6.3 Astra",
      provider: "codex",
      model: "gpt-6.3-astra",
      modeId: "full-access",
      thinkingOptionId: "high",
    },
    {
      id: "fp_critic",
      name: "第一性原理审校官",
      provider: "antigravity",
      model: "gemini-4-carbon",
      modeId: "full-access",
      thinkingOptionId: "high",
      systemPrompt: "从根本性原理核实机理。",
    },
    {
      id: "product_verifier",
      name: "产品实证验收官",
      provider: "antigravity",
      model: "gemini-4-carbon",
      modeId: "full-access",
      thinkingOptionId: "high",
      systemPrompt: "从最终产品入口实测。",
    },
  ];

  const digest = "a".repeat(64);
  const makeCodexOnlyApi = (agentProfiles: unknown[], mounted: boolean) =>
    ({
      config: {
        get: async () => ({
          config: {
            agentProfiles,
            mcp: { enabled: true, injectIntoAgents: true },
            appendSystemPrompt: mounted
              ? `<!-- paseo-shared:start -->\n可用共享技能（按需读取对应 SKILL.md）：oss-showcase: /var/tmp/paseo-test/.paseo/shared-config/releases/${digest}/skills/oss-showcase/SKILL.md\n<!-- paseo-shared:end -->`
              : "",
          },
        }),
      },
      providers: {
        snapshot: async () => ({
          entries: [
            {
              provider: "codex",
              label: "Codex",
              status: "ready",
              enabled: true,
              defaultModeId: "auto-review",
              modes: [{ id: "full-access", label: "Full Access" }],
              models: [{ id: "gpt-6.3-astra", label: "GPT-6.3-Astra", thinkingOptions: [{ id: "high", label: "High" }] }],
            },
            {
              provider: "antigravity",
              label: "Antigravity",
              status: "unavailable",
              enabled: false,
              defaultModeId: "full-access",
              modes: [],
              models: [],
            },
          ],
        }),
      },
      projects: { list: async () => ({ projects: [] }) },
      workspaces: { list: async () => ({ entries: [] }), create: async () => ({}), open: async () => ({}) },
      terminals: { create: async () => { throw Error("unused"); } },
    }) as never;

  // 1. Before sync on Codex-only host: ONLY the 2 Personal Agents require overrides; Gemini 4 Carbon preset is skipped.
  const beforeSync = await inspectHostViaRpc(makeCodexOnlyApi([], false), kitProfiles, ["oss-showcase"]);
  assert.deepEqual(
    beforeSync.blockers.map((b) => b.profileId),
    ["fp_critic", "product_verifier"],
  );
  const geminiBefore = beforeSync.roleStatuses.find((r) => r.id === "gemini_carbon");
  assert.equal(geminiBefore?.state, "skipped");
  assert.equal(geminiBefore?.optionalPreset, true);

  // Without Personal Agent overrides, push validation still blocks on fp_critic & product_verifier (NOT gemini_carbon).
  assert.throws(
    () => validateRoleAvailability(beforeSync, {}, true, null),
    /第一性原理审校官、产品实证验收官/,
  );

  // With overrides ONLY for fp_critic & product_verifier (zero override on gemini_carbon), push validation passes!
  assert.doesNotThrow(() =>
    validateRoleAvailability(
      beforeSync,
      {
        fp_critic: { provider: "codex", model: "gpt-6.3-astra", modeId: "full-access", thinkingOptionId: "high" },
        product_verifier: { provider: "codex", model: "gpt-6.3-astra", modeId: "full-access", thinkingOptionId: "high" },
      },
      true,
      null,
    ),
  );

  // 2. After sync on Codex-only host (3 profiles installed, gemini_carbon skipped): host is 100% healthy & synced!
  const afterSync = await inspectHostViaRpc(
    makeCodexOnlyApi(
      [
        { id: "codex_astra", provider: "codex", model: "gpt-6.3-astra", modeId: "full-access", thinkingOptionId: "high" },
        { id: "fp_critic", provider: "codex", model: "gpt-6.3-astra", modeId: "full-access", thinkingOptionId: "high" },
        { id: "product_verifier", provider: "codex", model: "gpt-6.3-astra", modeId: "full-access", thinkingOptionId: "high" },
      ],
      true,
    ),
    kitProfiles,
    ["oss-showcase"],
  );
  assert.deepEqual(afterSync.blockers, []);
  const rev = "c".repeat(40);
  const policy = PolicySchema.parse({
    repository: "https://example.com/Scrates1/paseo-shared.git",
    branch: "main",
  });
  const vm142 = deriveHostViewModel({
    host: {
      serverId: "srv_142",
      hasRealServerId: true,
      label: "142",
      status: "online",
      isSelf: false,
      registrationId: "reg_142",
    },
    observation: {
      serverId: "srv_142",
      online: true,
      status: "applied",
      installedDigest: digest,
      sourceRevision: rev,
      targetRevision: rev,
      lastObservedAt: "2026-12-28T03:30:00.000Z",
      blockers: [],
      rpcBlockers: [],
    },
    live: { inspectedAt: "2026-12-28T03:30:01.000Z", ...afterSync },
    inspectState: { state: "ready" },
    policy,
    hubProfilesCount: kitProfiles.length,
    expectedMcpEnabled: true,
    fleetTargetRevision: rev,
    fleetTargetObservedAt: "2026-12-28T03:30:00.000Z",
    pendingOverrides: undefined,
  });
  assert.equal(vm142.expectedRolesCount, 3);
  assert.equal(vm142.rolesReadyCount, 3);
  assert.equal(vm142.allRolesHealthy, true);
  assert.equal(vm142.isConfirmedSynced, true);
  assert.equal(vm142.needsAttention, false);

  const summary = computeRoleFleetSummary(kitProfiles[0], [vm142]);
  assert.equal(summary.tone, "neutral");
  assert.deepEqual(summary.attentionHosts, []);
});

test("Vertical DAG workflow edges, Bézier layout engine, and disabled-skill roleRoutes + preserveDisabled workflow CoW", async () => {
  // 1. Acyclic normal-edge enforcement + feedback back-edge allowance
  const cyclicNormal = parseSkillWorkflow(
    JSON.stringify({
      version: 1,
      roles: [{ id: "worker", writable: true, name: "Worker", summary: "Builds" }],
      modes: [
        {
          id: "m1",
          name: "Loop",
          stages: [
            { id: "a", name: "A", role: "worker" },
            { id: "b", name: "B", role: "worker" },
          ],
          edges: [
            { from: "a", to: "b", kind: "normal" },
            { from: "b", to: "a", kind: "normal" },
          ],
        },
      ],
    }),
  );
  assert.equal(cyclicNormal, null, "Normal edges forming a cycle must be rejected");

  const validDagWf = parseSkillWorkflow(
    JSON.stringify({
      version: 1,
      skill: "paseo-engineering",
      defaultMode: "gear-2",
      roles: [
        { id: "coordinator", tag: "[Coordinator]", writable: false, name: "Coordinator", summary: "Gates" },
        { id: "triage", tag: "[Triage]", writable: false, name: "Triage", summary: "Root cause" },
        { id: "redteam", tag: "[Red-Team]", writable: false, name: "Red-Team", summary: "Falsify" },
        { id: "worker", tag: "[Worker]", writable: true, name: "Worker", summary: "Implement" },
        { id: "reviewer", tag: "[Reviewer]", writable: false, name: "Reviewer", summary: "Audit" },
      ],
      modes: [
        {
          id: "gear-2",
          name: "Gear 2",
          stages: [
            { id: "triage", name: "Root Triage", role: "triage", count: "1" },
            { id: "prereview-a", name: "Pre-Review A", role: "redteam", count: "1", parallel: true },
            { id: "prereview-b", name: "Pre-Review B", role: "redteam", count: "1", parallel: true },
            { id: "gate", name: "Align Gate", role: "coordinator", count: "1", humanStop: true },
            { id: "implement", name: "Build", role: "worker", count: "1" },
            { id: "post-a", name: "Post-Review A", role: "reviewer", count: "1", parallel: true },
            { id: "post-b", name: "Post-Review B", role: "reviewer", count: "1", parallel: true },
            { id: "merge", name: "Merge Gate", role: "coordinator", count: "1" },
          ],
          edges: [
            { from: "triage", to: "prereview-a" },
            { from: "triage", to: "prereview-b" },
            { from: "prereview-a", to: "gate" },
            { from: "prereview-b", to: "gate" },
            { from: "gate", to: "implement" },
            { from: "implement", to: "post-a" },
            { from: "implement", to: "post-b" },
            { from: "post-a", to: "merge" },
            { from: "post-b", to: "merge" },
            { from: "merge", to: "implement", kind: "feedback" },
          ],
        },
      ],
    }),
  );
  assert.ok(validDagWf, "DAG with 1->2 fan-out, 2->1 convergence, and feedback loop must parse cleanly");

  // 2. Deterministic rank layout & square-viewBox cubic Bézier SVG verification
  const layout = computeWorkflowDagLayout(validDagWf.modes[0], false);
  assert.equal(layout.svgSize, Math.max(layout.width, layout.height));
  assert.ok(layout.height > layout.width, "Vertical DAG should be taller than wide");
  assert.ok(layout.loopGutter > 0, "Feedback edges must reserve a right loop gutter");
  const nTriage = layout.nodesById.get("triage")!;
  const nPreA = layout.nodesById.get("prereview-a")!;
  const nPreB = layout.nodesById.get("prereview-b")!;
  const nGate = layout.nodesById.get("gate")!;
  assert.equal(nTriage.rank, 0);
  assert.equal(nPreA.rank, 1);
  assert.equal(nPreB.rank, 1);
  assert.equal(nPreA.y, nPreB.y, "Parallel fan-out nodes must share the same vertical rank Y");
  assert.ok(nPreA.x < nPreB.x, "Pre-Review A should sit to the left of Pre-Review B");
  assert.equal(nGate.rank, 2);
  assert.equal(nTriage.cx, nGate.cx, "Single-column root and convergence gate must center on the same axis");

  const svg = buildWorkflowConnectorSvg({
    layout,
    selectedStageId: "triage",
    colors: {
      border: "#323238",
      foregroundMuted: "#9e9ea8",
      accent: "#e07a3c",
      statusWarning: "#d99b26",
    },
  });
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 \d+ \d+" fill="none">/);
  assert.match(svg, /\bC\s+\d+/, "Expected cubic Bézier C commands");
  assert.match(svg, /stroke-dasharray="5 4"/, "Expected dashed feedback arc");
  assert.ok(Buffer.byteLength(svg, "utf8") < 32768);

  // 3. Disabled paseo-engineering NEVER fabricates roleRoutes (preserving optional presets), supports preserveDisabled CoW workflow edits, and activates roleRoutes cleanly when enabled
  const work = mkdtempSync(join(tmpdir(), "fleet-dag-studio-"));
  try {
    clearHubSnapshotCache();
    const defaultRoutesJson = JSON.stringify(
      {
        version: 1,
        roles: {
          coordinator: ["paseo_eng_coordinator"],
          triage: ["paseo_eng_coordinator"],
          explorer: ["paseo_eng_coordinator"],
          redteam: ["paseo_eng_coordinator"],
          worker: ["paseo_eng_coordinator"],
          reviewer: ["paseo_eng_coordinator"],
        },
      },
      null,
      2,
    );
    const upstream = initGitBareWithCommit(work, "upstream-dag", {
      "profiles.zh-CN.json": JSON.stringify(
        {
          version: 1,
          enable_paseo_tools: true,
          profiles: [
            {
              id: "paseo_eng_coordinator",
              name: "总诊·协调官",
              provider: "antigravity",
              model: "gemini-4-carbon",
            },
          ],
        },
        null,
        2,
      ),
      "skills/paseo-engineering/SKILL.md":
        "---\nname: paseo-engineering\ndescription: Engineering DAG\n---\n# Engineering\n",
      "skills/paseo-engineering/role-routes.json": defaultRoutesJson,
      "skills/paseo-engineering/workflow.json": JSON.stringify(validDagWf, null, 2),
      "skills/oss-showcase/SKILL.md":
        "---\nname: oss-showcase\ndescription: Showcase\n---\n# Showcase\n",
    });

    const privateRepo = initGitBareWithCommit(work, "private-dag", {
      "profiles.json": JSON.stringify(
        {
          version: 1,
          enable_paseo_tools: true,
          extends: {
            repository: upstream.barePath,
            branch: "main",
            locale: "zh-CN",
          },
          disabled_upstream_skills: ["paseo-engineering"],
          disabled_upstream_profiles: ["paseo_eng_coordinator"],
          profiles: [
            {
              id: "gemini_carbon",
              name: "Gemini 4 Carbon",
              provider: "antigravity",
              model: "gemini-4-carbon",
            },
            {
              id: "my_redteam",
              name: "我的红队专家",
              provider: "codex",
              model: "gpt-5.4",
              systemPrompt: "专职找架构漏洞。",
            },
          ],
        },
        null,
        2,
      ),
    });

    const mirrorRoot = join(work, "mirror");
    const snap0 = await fetchHubSnapshot({
      repository: privateRepo.barePath,
      branch: "main",
      mirrorRoot,
      allowLocalForTesting: true,
    });
    assert.equal(snap0.skills.includes("paseo-engineering"), false);
    assert.equal(
      Object.keys(snap0.bundle.files).some((k) => k.startsWith("paseo-engineering/")),
      false,
    );
    assert.equal(
      snap0.roleRoutes,
      undefined,
      "Disabled skill must NOT fabricate roleRoutes or hijack base model presets",
    );

    // Edit node text in workflow.json via CoW with preserveDisabled: true -> stays disabled and unmounted!
    const customizedWf = {
      ...validDagWf,
      modes: validDagWf.modes.map((m) => ({
        ...m,
        stages: m.stages.map((s) =>
          s.id === "triage" ? { ...s, name: "深度根因定位" } : s,
        ),
      })),
    };
    const pubNode = await publishHubKit({
      repository: privateRepo.barePath,
      branch: "main",
      baseRevision: privateRepo.head,
      enablePaseoTools: true,
      upsertedSkills: [
        {
          name: "paseo-engineering",
          workflow: customizedWf,
          preserveDisabled: true,
        },
      ],
      deletedSkills: [],
      mirrorRoot,
      allowLocalForTesting: true,
    });
    assert.equal(pubNode.ok, true);
    if (!pubNode.ok) throw Error(pubNode.message);
    assert.equal(pubNode.snapshot.skills.includes("paseo-engineering"), false);
    assert.equal(pubNode.snapshot.roleRoutes, undefined);
    assert.equal(
      pubNode.snapshot.skillWorkflows?.["paseo-engineering"]?.modes[0].stages[0].name,
      "深度根因定位",
    );

    // Re-enable paseo-engineering + upstream profile -> roleRoutes activates cleanly and binds &我的红队专家
    const pubEnable = await publishHubKit({
      repository: privateRepo.barePath,
      branch: "main",
      baseRevision: pubNode.newRevision,
      enablePaseoTools: true,
      disabledSkills: [],
      disabledUpstreamSkills: [],
      disabledUpstreamProfiles: [],
      upsertedSkills: [],
      deletedSkills: [],
      mirrorRoot,
      allowLocalForTesting: true,
    });
    assert.equal(pubEnable.ok, true);
    if (!pubEnable.ok) throw Error(pubEnable.message);
    assert.ok(pubEnable.snapshot.roleRoutes);

    const nextRoutes = {
      version: 1 as const,
      roles: {
        ...pubEnable.snapshot.roleRoutes.roles,
        redteam: ["my_redteam", "gemini_carbon"],
      },
    };
    const pubRoutes = await publishHubKit({
      repository: privateRepo.barePath,
      branch: "main",
      baseRevision: pubEnable.newRevision,
      enablePaseoTools: true,
      roleRoutes: nextRoutes,
      roleRoutesBaseRevision: pubEnable.snapshot.sourceRevision,
      upsertedSkills: [],
      deletedSkills: [],
      mirrorRoot,
      allowLocalForTesting: true,
    });
    assert.equal(pubRoutes.ok, true);
    if (!pubRoutes.ok) throw Error(pubRoutes.message);
    assert.deepEqual(pubRoutes.snapshot.roleRoutes?.roles.redteam, ["my_redteam", "gemini_carbon"]);

    // Turning paseo-engineering OFF again clears stale role_routes cleanly without validation errors
    const pubDisableAgain = await publishHubKit({
      repository: privateRepo.barePath,
      branch: "main",
      baseRevision: pubRoutes.newRevision,
      enablePaseoTools: true,
      disabledSkills: ["paseo-engineering"],
      disabledUpstreamSkills: ["paseo-engineering"],
      upsertedSkills: [],
      deletedSkills: [],
      mirrorRoot,
      allowLocalForTesting: true,
    });
    assert.equal(pubDisableAgain.ok, true);
    if (!pubDisableAgain.ok) throw Error(pubDisableAgain.message);
    assert.equal(pubDisableAgain.snapshot.roleRoutes, undefined);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

// CI also runs the suite before the Paseo compiler is installed.
async function compileCompanionEntry(path: string) {
  const { build } = await import("esbuild");
  const result = await build({
    entryPoints: [path], bundle: true, packages: "external", format: "cjs", write: false,
  });
  return `(function(require) { const module = { exports: {} };
${result.outputFiles[0].text}
return module.exports; })`;
}

test("Zero-dependency companion compiles without management screens and both entries return cleanup functions", async (t) => {
  const { PERSONAL_AGENT_PLUGIN_FILES } = await import("../server/embedded-personal-agent-plugin.ts");
  const work = mkdtempSync(join(tmpdir(), "fleet-companion-plugin-"));
  try {
    for (const [rel, content] of Object.entries(PERSONAL_AGENT_PLUGIN_FILES)) {
      if (/^(client|server|shared)\//.test(rel)) {
        assert.equal(content, readFileSync(new URL("../" + rel, import.meta.url), "utf8"), rel);
      }
      const full = join(work, rel);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content, "utf8");
    }
    assert.equal(existsSync(join(work, "node_modules")), false);
    assert.equal(existsSync(join(work, "package.json")), false);

    const manifest = JSON.parse(PERSONAL_AGENT_PLUGIN_FILES["paseo-plugin.json"] ?? "{}");
    assert.equal(manifest.id, "paseo-personal-agents");

    const runtimeApp =
      process.env.PASEO_RUNTIME_APP ?? join(homedir(), ".local/share/paseo-runtime/app");
    const compilerPath = join(
      runtimeApp,
      "node_modules/@getpaseo/server/dist/server/server/plugins/compiler-build.js",
    );
    let clientBundle: string;
    let serverBundle: string;
    if (existsSync(compilerPath)) {
      const compiler = (await import(pathToFileURL(compilerPath).href)) as {
        compileDirectoryPlugin: (
          dir: string,
          version: string,
        ) => Promise<{ clientBundle: string | null; serverBundle: string | null }>;
      };
      const compiled = await compiler.compileDirectoryPlugin(work, "0.20.2");
      assert.ok(compiled.clientBundle && compiled.clientBundle.length > 100);
      assert.ok(compiled.serverBundle && compiled.serverBundle.length > 100);
      assert.match(compiled.clientBundle, /addComposerPillItem/);
      assert.doesNotMatch(compiled.clientBundle, /addSlashCommand/);
      assert.doesNotMatch(compiled.serverBundle, /waitForFinish|parent_conversation_context/);
      assert.equal(compiled.clientBundle.includes("addScreen"), false);
      assert.equal(compiled.clientBundle.includes("addSidebarFooterItem"), false);
      assert.equal(compiled.clientBundle.includes("addSettingsScreen"), false);
      clientBundle = compiled.clientBundle;
      serverBundle = compiled.serverBundle;
    } else {
      clientBundle = await compileCompanionEntry(join(work, "index.client.tsx"));
      serverBundle = await compileCompanionEntry(join(work, "index.server.ts"));
    }

    const modules: Record<string, unknown> = {
      "@getpaseo/plugin": await import("@getpaseo/plugin"),
      zod: await import("zod"),
      "@getpaseo/plugin/client": { defineTranslations: () => ({ message: (key: string) => key }) },
      "@getpaseo/plugin/client/ui": {},
      react: {},
      "react/jsx-runtime": {},
      "react-native": {},
    };
    const load = (bundle: string) => runInNewContext(bundle)((id: string) => {
      assert.ok(Object.hasOwn(modules, id), id);
      return modules[id];
    }).default;

    await t.test("index.server.ts registers the two RPCs and returns cleanup", () => {
      const methods: string[] = [];
      const contribute = load(serverBundle);
      const cleanup = contribute({ handle: ({ name }: { name: string }) => methods.push(name) });
      assert.equal(typeof cleanup, "function");
      assert.deepEqual(methods.sort(), ["paseoshared.personal.invoke", "paseoshared.personal.list"]);
      cleanup();
    });

    await t.test("index.client.tsx returns cleanup that removes the composer pill once", () => {
      let removed = 0;
      const contribute = load(clientBundle);
      const cleanup = contribute({ addComposerPillItem: () => () => { removed++; } });
      assert.equal(typeof cleanup, "function");
      cleanup();
      cleanup();
      assert.equal(removed, 1);
    });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
