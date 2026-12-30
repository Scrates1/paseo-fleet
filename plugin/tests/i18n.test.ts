import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import "./setup.ts";
import {
  createStaticTranslator,
  en,
  localizeServerMessage,
  resolvePublishErrorMessage,
  resolveReadOnlyMessage,
  resolveUpstreamLocale,
  resolveUpstreamWarningMessage,
  zhCN,
} from "../client/i18n-resources.ts";

const {
  buildHostStatusText,
  describeBlocker,
  describeOperation,
  describeSyncStatus,
  formatLocalTime,
  shortSha,
  translateBlockers,
} = await import("../client/fleet-model.ts");
const {
  cloneKitDraft,
  computeKitDiff,
  computeRoleFleetSummary,
  createNewSkillTemplate,
  formatModeOption,
  formatThinkingLabel,
  formatThinkingShortLabel,
  inferModelFamily,
  parseSkillFrontmatter,
  validateKitDraft,
  validateRoleDraft,
  validateSkillDraft,
} = await import("../client/kit-model.ts");
const { normalizeKitPublishInput } = await import("../client/kit-publish-runner.ts");
const { HubKitPublishInputSchema } = await import("../shared/contracts.ts");

const runtimeApp =
  process.env.PASEO_RUNTIME_APP ?? join(homedir(), ".local/share/paseo-runtime/app");
const paseoTranslationsPath = join(
  runtimeApp,
  "node_modules/@getpaseo/plugin/dist/client/translations.js",
);

const REQUIRED_NAMESPACES = [
  "surface",
  "command",
  "nav",
  "common",
  "onboarding",
  "provenance",
  "roles",
  "roleEdit",
  "skills",
  "skillEdit",
  "devices",
  "deviceDetail",
  "settings",
  "upstream",
  "modelForm",
  "publish",
  "validation",
  "errors",
  "time",
  "pluginUpdate",
  "sharedPrompt",
] as const;

const PLURAL_SUFFIX_RE = /_(zero|one|two|few|many|other)$/;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function flattenAndValidateTree(
  resource: unknown,
  locale: string,
  prefix = "",
  out = new Map<string, string>(),
): Map<string, string> {
  assert.ok(
    resource && typeof resource === "object" && !Array.isArray(resource),
    `[${locale}] resource node at "${prefix || "<root>"}" must be a plain object`,
  );
  for (const [key, value] of Object.entries(resource as Record<string, unknown>)) {
    assert.ok(key.length > 0, `[${locale}] empty key under "${prefix}"`);
    assert.equal(key.includes("."), false, `[${locale}] key "${key}" under "${prefix}" must not contain "."`);
    assert.equal(FORBIDDEN_KEYS.has(key), false, `[${locale}] forbidden key "${key}"`);
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") {
      assert.ok(value.trim().length > 0, `[${locale}] empty string at "${path}"`);
      out.set(path, value);
    } else {
      flattenAndValidateTree(value, locale, path, out);
    }
  }
  return out;
}

function extractPlaceholders(template: string): string[] {
  return [
    ...new Set([...template.matchAll(/{{-?\s*([^},\s]+)(?:[^}]*)}}/g)].map((m) => m[1])),
  ].sort();
}

test("standalone strict i18n parity validator: canonical locales, all 20 namespaces, 100% en <-> zh-CN key & placeholder parity, and plural soundness", () => {
  const resources = { en, "zh-CN": zhCN } as const;

  for (const locale of Object.keys(resources)) {
    assert.equal(
      Intl.getCanonicalLocales(locale)[0],
      locale,
      `Locale key "${locale}" must be canonical BCP-47`,
    );
  }

  for (const ns of REQUIRED_NAMESPACES) {
    assert.ok(ns in en, `Missing top-level namespace "${ns}" in en`);
    assert.ok(ns in zhCN, `Missing top-level namespace "${ns}" in zh-CN`);
  }

  const enFlat = flattenAndValidateTree(en, "en");
  const zhFlat = flattenAndValidateTree(zhCN, "zh-CN");
  assert.ok(enFlat.size > 150, `Expected rich en catalog, got ${enFlat.size} entries`);

  // 1. Validate English plural soundness (every plural group has BOTH _one and _other with {{count}} & matching placeholders)
  const enPluralBases = new Set<string>();
  const enPlainKeys = new Set<string>();
  for (const [key, value] of enFlat.entries()) {
    const match = PLURAL_SUFFIX_RE.exec(key);
    if (match) {
      const suffix = match[1];
      assert.ok(
        suffix === "one" || suffix === "other",
        `[en] unexpected plural suffix "_${suffix}" on "${key}"`,
      );
      const base = key.slice(0, -match[0].length);
      enPluralBases.add(base);
      const ph = extractPlaceholders(value);
      assert.ok(ph.includes("count"), `[en] plural key "${key}" MUST include {{count}}`);
    } else {
      enPlainKeys.add(key);
    }
  }

  for (const base of enPluralBases) {
    assert.equal(enFlat.has(`${base}_one`), true, `[en] plural group "${base}" missing "${base}_one"`);
    assert.equal(enFlat.has(`${base}_other`), true, `[en] plural group "${base}" missing "${base}_other"`);
    assert.equal(enFlat.has(base), false, `[en] plural group "${base}" must not also define plain "${base}"`);
    assert.deepEqual(
      extractPlaceholders(enFlat.get(`${base}_one`)!),
      extractPlaceholders(enFlat.get(`${base}_other`)!),
      `[en] placeholders differ between ${base}_one and ${base}_other`,
    );
  }

  // 2. Validate en -> zh-CN completeness & placeholder equality
  for (const key of enPlainKeys) {
    assert.equal(zhFlat.has(key), true, `[zh-CN] missing key "${key}"`);
    assert.deepEqual(
      extractPlaceholders(zhFlat.get(key)!),
      extractPlaceholders(enFlat.get(key)!),
      `[zh-CN] placeholder mismatch for "${key}"`,
    );
  }

  for (const base of enPluralBases) {
    const zhKey = `${base}_other`;
    assert.equal(zhFlat.has(zhKey), true, `[zh-CN] missing plural key "${zhKey}"`);
    const zhPh = extractPlaceholders(zhFlat.get(zhKey)!);
    assert.ok(zhPh.includes("count"), `[zh-CN] plural key "${zhKey}" MUST include {{count}}`);
    assert.deepEqual(
      zhPh,
      extractPlaceholders(enFlat.get(`${base}_other`)!),
      `[zh-CN] placeholder mismatch for plural "${zhKey}"`,
    );
  }

  // 3. Validate zh-CN -> en (ZERO extra/orphan keys in zh-CN!)
  for (const key of zhFlat.keys()) {
    const match = PLURAL_SUFFIX_RE.exec(key);
    if (match) {
      const base = key.slice(0, -match[0].length);
      assert.equal(
        enPluralBases.has(base),
        true,
        `[zh-CN] orphan plural key "${key}" not present as plural group in en`,
      );
      assert.equal(
        match[1],
        "other",
        `[zh-CN] plural key "${key}" should use "_other" (CLDR zh-CN plural category)`,
      );
    } else {
      assert.equal(enPlainKeys.has(key), true, `[zh-CN] extra key "${key}" not present in en`);
    }
  }
});

test("Paseo 0.15.2 real defineTranslations & PluginTranslationRuntime validate and resolve every key in en and zh-CN", async (t) => {
  if (!existsSync(paseoTranslationsPath)) {
    t.skip("Paseo runtime translations.js not installed in this environment");
    return;
  }

  const { defineTranslations, PluginTranslationRuntime } = await import(
    pathToFileURL(resolve(paseoTranslationsPath)).href
  );

  const messages = defineTranslations({
    resources: {
      en,
      "zh-CN": zhCN,
    },
  });

  const runtimeEn = new PluginTranslationRuntime({
    getLocale: () => "en",
    subscribe: () => () => {},
  });
  const runtimeZh = new PluginTranslationRuntime({
    getLocale: () => "zh-CN",
    subscribe: () => () => {},
  });

  try {
    const enFlat = flattenAndValidateTree(en, "en");
    const checkedBases = new Set<string>();

    for (const [key, template] of enFlat.entries()) {
      const pluralMatch = PLURAL_SUFFIX_RE.exec(key);
      if (pluralMatch) {
        const base = key.slice(0, -pluralMatch[0].length);
        if (checkedBases.has(base)) continue;
        checkedBases.add(base);
        const phNames = extractPlaceholders(enFlat.get(`${base}_other`)!);
        for (const count of [0, 1, 2]) {
          const opts: Record<string, string | number> = { count };
          for (const name of phNames) {
            if (name !== "count") opts[name] = `VAL_${name}`;
          }
          const outEn = runtimeEn.t(messages, base, opts);
          const outZh = runtimeZh.t(messages, base, opts);
          assert.ok(outEn.trim().length > 0, `empty en resolution for "${base}" (count=${count})`);
          assert.ok(outZh.trim().length > 0, `empty zh-CN resolution for "${base}" (count=${count})`);
          assert.doesNotMatch(outEn, /{{[^}]+}}/, `unresolved placeholder in en for "${base}": ${outEn}`);
          assert.doesNotMatch(outZh, /{{[^}]+}}/, `unresolved placeholder in zh-CN for "${base}": ${outZh}`);
        }
      } else {
        const phNames = extractPlaceholders(template);
        const opts: Record<string, string | number> = {};
        for (const name of phNames) opts[name] = `VAL_${name}`;
        const outEn = phNames.length > 0 ? runtimeEn.t(messages, key, opts) : runtimeEn.t(messages, key);
        const outZh = phNames.length > 0 ? runtimeZh.t(messages, key, opts) : runtimeZh.t(messages, key);
        assert.ok(outEn.trim().length > 0, `empty en resolution for "${key}"`);
        assert.ok(outZh.trim().length > 0, `empty zh-CN resolution for "${key}"`);
        assert.doesNotMatch(outEn, /{{[^}]+}}/, `unresolved placeholder in en for "${key}": ${outEn}`);
        assert.doesNotMatch(outZh, /{{[^}]+}}/, `unresolved placeholder in zh-CN for "${key}": ${outZh}`);
      }
    }

    // Verify all 5 index.client.tsx registration labels resolve cleanly in both locales
    for (const regKey of [
      "surface.screenTitle",
      "surface.settingsTitle",
      "surface.sidebarTitle",
      "command.openManager",
      "command.openSettings",
    ]) {
      const msg = messages.message(regKey);
      assert.ok(runtimeEn.resolve(msg, "en").length > 0);
      assert.ok(runtimeZh.resolve(msg, "zh-CN").length > 0);
    }
  } finally {
    runtimeEn.dispose();
    runtimeZh.dispose();
  }
});

test("resolveUpstreamLocale, PM Canonical Glossary, structured error codes, and createStaticTranslator smoke tests", () => {
  assert.equal(resolveUpstreamLocale("zh-CN"), "zh-CN");
  assert.equal(resolveUpstreamLocale("zh"), "zh-CN");
  assert.equal(resolveUpstreamLocale("zh-Hans"), "zh-CN");
  assert.equal(resolveUpstreamLocale("zh-Hant-TW"), "zh-CN");
  assert.equal(resolveUpstreamLocale("ZH-cn"), "zh-CN");
  assert.equal(resolveUpstreamLocale("en"), "en");
  assert.equal(resolveUpstreamLocale("en-US"), "en");
  assert.equal(resolveUpstreamLocale("ja-JP"), "en");
  assert.equal(resolveUpstreamLocale(""), "en");
  assert.equal(resolveUpstreamLocale(undefined), "en");

  const tEn = createStaticTranslator("en");
  const tZh = createStaticTranslator("zh-CN");

  // PM Canonical Glossary checks
  assert.equal(tEn("surface.productName"), "Paseo Fleet");
  assert.equal(tEn("surface.companionName"), "Paseo Engineering");
  assert.equal(tEn("surface.workspaceName"), "Shared Config");
  assert.equal(tZh("surface.workspaceName"), "共享配置");
  assert.equal(tEn("surface.hubName"), "Hub");
  assert.equal(tZh("surface.hubName"), "主控中枢");

  assert.equal(tEn("nav.roles"), "Agent Roles");
  assert.equal(tZh("nav.roles"), "Agent 角色");
  assert.equal(tEn("nav.skills"), "Shared Skills");
  assert.equal(tZh("nav.skills"), "共享技能");
  assert.equal(tEn("nav.devices"), "Synced Devices");
  assert.equal(tZh("nav.devices"), "同步设备");
  assert.equal(tEn("nav.settings"), "Sync Settings");
  assert.equal(tZh("nav.settings"), "同步设置");

  assert.equal(tEn("provenance.inheritedDetail"), "Inherited · Follows Upstream");
  assert.equal(tZh("provenance.inherited"), "上游");
  assert.equal(tZh("provenance.override"), "已覆写");
  assert.equal(tEn("provenance.overrideDetail"), "Private Override · Detached");
  assert.equal(tZh("provenance.overrideDetail"), "私有覆写 · 已脱离上游");
  assert.equal(tEn("provenance.saveAsOverride"), "Save as Private Override");
  assert.equal(tZh("provenance.saveAsOverride"), "保存为私有覆写");
  assert.equal(tEn("provenance.convertToOverride"), "Convert to Private Override");
  assert.equal(tZh("provenance.convertToOverride"), "转为私有覆写");
  assert.equal(tEn("provenance.duplicateAsPrivate"), "Duplicate as Private");
  assert.equal(tZh("provenance.duplicateAsPrivate"), "复制为私有");
  assert.equal(tEn("provenance.hideUpstreamItem"), "Hide Upstream Item");
  assert.equal(tZh("provenance.hideUpstreamItem"), "隐藏此上游项");
  assert.equal(tEn("provenance.restore"), "Restore");
  assert.equal(tZh("provenance.restore"), "恢复显示");
  assert.equal(tEn("provenance.resetToUpstream"), "Reset to Upstream");
  assert.equal(tZh("provenance.resetToUpstream"), "恢复跟随上游");
  assert.equal(tEn("upstream.sectionTitle"), "Upstream Inheritance");
  assert.equal(tZh("upstream.sectionTitle"), "上游继承");
  assert.equal(tEn("onboarding.trialBadge"), "Read-Only Trial");
  assert.equal(tZh("onboarding.trialBadge"), "只读体验模式");
  assert.equal(tEn("deviceDetail.applySuggestedModels"), "Apply Suggested Models");
  assert.equal(tZh("deviceDetail.applySuggestedModels"), "应用推荐本机模型");

  // Plurals & interpolation in createStaticTranslator
  assert.equal(tEn("roles.count", { count: 1 }), "1 role");
  assert.equal(tEn("roles.count", { count: 3 }), "3 roles");
  assert.equal(tEn("roles.count", { count: 0 }), "0 roles");
  assert.equal(tZh("roles.count", { count: 1 }), "1 个角色");
  assert.equal(tZh("roles.count", { count: 3 }), "3 个角色");
  assert.equal(tEn("roles.reorderSavedAndSynced", { count: 1 }), "Role order saved and synced to 1 device");
  assert.equal(tEn("roles.reorderSavedAndSynced", { count: 2 }), "Role order saved and synced to 2 devices");
  assert.equal(tZh("roles.reorderSavedAndSynced", { count: 2 }), "已保存角色顺序并同步至 2 台设备");

  // Structured error codes
  for (const code of [
    "PROTECTED_BRANCH",
    "NO_WRITE_PERMISSION",
    "NETWORK_UNREACHABLE",
    "STALE_CACHE",
    "TRIAL_UPSTREAM_ONLY",
    "UNKNOWN",
  ]) {
    assert.ok(resolveReadOnlyMessage(code, null, tEn)?.length);
    assert.ok(resolveReadOnlyMessage(code, null, tZh)?.length);
  }
  for (const warnCode of [
    "UPSTREAM_FETCH_FAILED_USING_CACHE",
    "UPSTREAM_LOCALE_FALLBACK",
    "UPSTREAM_PROMPT_DROPPED_SKILL_DISABLED",
  ]) {
    assert.ok(resolveUpstreamWarningMessage(warnCode, null, tEn)?.length);
    assert.ok(resolveUpstreamWarningMessage(warnCode, null, tZh)?.length);
  }
});

test("Phase 4A client models support composite shortSha, localized helpers, and delta CoW publish payloads", () => {
  const tEn = createStaticTranslator("en");
  const tZh = createStaticTranslator("zh-CN");

  // Composite & standalone shortSha
  const priv = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
  const up = "99887766554433221100ffeeddccbbaa99887766";
  assert.equal(shortSha(priv), "a1b2c3d");
  assert.equal(shortSha(`${priv}+${up}`), "a1b2c3d+9988776");
  assert.equal(shortSha(null), null);

  // fleet-model localized helpers
  assert.equal(formatLocalTime(null, tEn), "No records yet");
  assert.equal(formatLocalTime(null, tZh), "尚无记录");
  assert.match(describeBlocker("MODEL_OVERRIDE_REQUIRED", tEn), /Default model is unavailable/);
  assert.match(translateBlockers(["MODEL_OVERRIDE_REQUIRED", "PASEO_CLI_MISSING"], tEn)!, /; /);
  assert.equal(describeSyncStatus("applied", tEn), "Updated");
  assert.equal(describeOperation("hub_push", tEn), "Syncing config…");
  assert.equal(
    buildHostStatusText(
      {
        host: { serverId: "s1", hasRealServerId: true, label: "Box", status: "online", isSelf: false, registrationId: "r1" },
        online: true,
        excluded: false,
        isPausedBehind: false,
        needsAttention: false,
        isConfirmedSynced: true,
        isUnconfirmed: false,
        versionBehind: false,
        hasFailure: false,
        allBlockers: [],
        driftedRoles: [],
      } as any,
      { t: tEn },
    ),
    "Synced",
  );

  // kit-model localized helpers
  assert.equal(inferModelFamily({ id: "custom-model-v1" }, tEn), "Other");
  assert.equal(inferModelFamily({ id: "custom-model-v1" }, tZh), "其他");
  assert.equal(inferModelFamily("claude-opus-4-6", tEn), "Claude");
  assert.equal(formatModeOption("auto-review", "Auto-review", undefined, tEn).sublabel, "Auto-review and execute");
  assert.equal(formatThinkingLabel("xhigh", undefined, tEn), "Extra High");
  assert.equal(formatThinkingShortLabel("medium", tEn), "Med");

  const enTpl = createNewSkillTemplate("audit-sql", tEn);
  assert.match(enTpl, /## When to Use/);
  assert.match(enTpl, /## Workflow/);
  assert.equal(parseSkillFrontmatter(enTpl).name, "audit-sql");

  assert.match(String(validateRoleDraft({ id: "", name: "A", provider: "codex", model: "m" }, [], undefined, tEn)), /role ID/i);
  assert.match(String(validateSkillDraft("", "", [], undefined, tEn)), /skill name/i);
  assert.ok(validateKitDraft({ enablePaseoTools: true, profiles: [], skills: [] }, tEn).some((e) => /At least 1 shared role/.test(e)));

  const base = cloneKitDraft({
    enablePaseoTools: true,
    profiles: [{ id: "r1", name: "Role 1", provider: "codex", model: "m1" }],
    skills: [{ name: "s1", skillMd: "# S1\n", companionFiles: [], sizeBytes: 5 }],
  });
  const next = cloneKitDraft(base);
  next.enablePaseoTools = false;
  const enDiff = computeKitDiff(base, next, tEn);
  assert.equal(enDiff.compactSummary, "MCP tools toggled");

  const fleetSumEn = computeRoleFleetSummary(
    { id: "r1", name: "Role 1", provider: "codex", model: "m1" },
    [
      {
        host: { serverId: "s1", label: "hub", hasRealServerId: true, status: "online" },
        online: true,
        excluded: false,
        live: { roleStatuses: [{ id: "r1", state: "synced" }] },
      } as any,
    ],
    tEn,
  );
  assert.equal(fleetSumEn.summaryText, "All 1 synced");

  // Delta-first CoW publish normalization validates strictly against HubKitPublishInputSchema
  const normalizedDelta = normalizeKitPublishInput({
    baseRevision: priv,
    enablePaseoTools: true,
    upsertedProfiles: [{ id: "custom_role", name: "Custom", provider: "codex", model: "gpt-5.4" }],
    deletedProfiles: ["old_role"],
    resetProfiles: ["upstream_role"],
    profileOrder: ["custom_role", "upstream_role"],
    resetSkills: ["upstream-skill"],
    disabledUpstreamProfiles: ["hidden_role"],
    disabledUpstreamSkills: ["hidden-skill"],
    extends: { repository: "https://github.com/Scrates1/paseo-engineering.git", locale: "zh-CN" },
    materializeOnDisconnect: false,
    commitMessage: "chore(kit): delta cow test",
  });
  const parsed = HubKitPublishInputSchema.safeParse(normalizedDelta);
  assert.equal(parsed.success, true, parsed.success ? undefined : parsed.error.message);
  assert.deepEqual(normalizedDelta.upsertedSkills, []);
  assert.deepEqual(normalizedDelta.deletedSkills, []);
  assert.equal(normalizedDelta.extends?.branch, "main");
});

test("QA Suspect #3 regression: structured publish/init codes, UNKNOWN readOnlyReason, and Chinese server errors localize cleanly to English with ZERO CJK leakage", () => {
  const tEn = createStaticTranslator("en");
  const tZh = createStaticTranslator("zh-CN");
  const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/;

  const publishCodes = [
    "READ_ONLY",
    "CONFLICT",
    "VALIDATION_ERROR",
    "AUTH_FAILED",
    "PROTECTED_BRANCH",
    "NETWORK_ERROR",
    "UPSTREAM_UNREACHABLE",
    "PUSH_FAILED",
  ] as const;
  for (const code of publishCodes) {
    const enMsg = resolvePublishErrorMessage(code, "远端仓库已有新提交，为避免覆盖他人修改", tEn, "publish");
    const zhMsg = resolvePublishErrorMessage(code, "远端仓库已有新提交，为避免覆盖他人修改", tZh, "publish");
    assert.ok(enMsg.length > 0, `empty en publish error for ${code}`);
    assert.ok(zhMsg.length > 0, `empty zh publish error for ${code}`);
    assert.doesNotMatch(enMsg, CJK_RE, `CJK leaked in English publish error for ${code}: ${enMsg}`);
  }

  // Init CONFLICT has its own specific English/Chinese copy
  const initConflictEn = resolvePublishErrorMessage("CONFLICT", "该配置仓库已初始化完成，请刷新后直接编辑", tEn, "init");
  assert.match(initConflictEn, /already initialized/i);
  assert.doesNotMatch(initConflictEn, CJK_RE);

  // English VALIDATION_ERROR detail is preserved while Chinese VALIDATION_ERROR falls back cleanly
  const enValidationSpecific = resolvePublishErrorMessage(
    "VALIDATION_ERROR",
    "append_system_prompt references missing or disabled skill: paseo-engineering",
    tEn,
  );
  assert.match(enValidationSpecific, /paseo-engineering/);
  const zhValidationInEn = resolvePublishErrorMessage("VALIDATION_ERROR", "至少需要保留 1 个有效共享角色", tEn);
  assert.doesNotMatch(zhValidationInEn, CJK_RE);

  // readOnlyCode UNKNOWN or undefined with Chinese fallbackReason MUST NOT leak CJK in English mode
  const roUnknownEn = resolveReadOnlyMessage("UNKNOWN", "当前中枢暂无法向该 Git 仓库推送，仅支持只读预览", tEn);
  assert.ok(roUnknownEn);
  assert.doesNotMatch(roUnknownEn!, CJK_RE);
  const roUnconfiguredEn = resolveReadOnlyMessage(
    undefined,
    "尚未配置 Git 配置仓库，请先在「同步设置」填写你的配置仓库地址",
    tEn,
  );
  assert.ok(roUnconfiguredEn);
  assert.doesNotMatch(roUnconfiguredEn!, CJK_RE);

  // Known Chinese server push/repo messages map cleanly to localized English
  const sampleServerErrors = [
    "空设备首次推送需点「中枢推送接入」确认以 ~ 初始化工作区",
    "默认模型 gpt-5.4 在该设备上暂不可用，无法为「协调」恢复默认",
    "默认 Provider 不可用（协调），本机存在其他可用 Provider（Claude），请在「设备管理」中手动选择替代模型",
    "目标设备缺少可用模型（协调），请先检查该设备的 Provider 登录状态",
    "目标设备暂未启用 Provider「codex」，无法为「协调」应用此配置",
    "主控中枢拉取共享 Git 仓库失败，请检查中枢机 Git 权限与网络",
    "拉取上游共享套件失败（https://example.invalid/up.git @ main）：timeout",
    "未分类的中文服务端错误",
  ];
  for (const raw of sampleServerErrors) {
    const outEn = localizeServerMessage(raw, "errors.fleet.genericPushFailed", tEn);
    assert.ok(outEn.length > 0);
    assert.doesNotMatch(outEn, CJK_RE, `CJK leaked for "${raw}" -> "${outEn}"`);
    const outZh = localizeServerMessage(raw, "errors.fleet.genericPushFailed", tZh);
    assert.equal(outZh, raw, "Chinese mode should preserve specific Chinese server message");
  }

  // Wave 2 P2 copy assertions: Role Models terminology & Delete & Sync count parity
  assert.match(tEn("errors.fleet.providerUnavailableChooseLocal"), /Open Role Models on this device/);
  assert.doesNotMatch(tEn("errors.fleet.providerUnavailableChooseLocal"), /Device Settings/);
  assert.equal(tEn("roleEdit.deleteAndSync", { count: 3 }), "Delete & Sync (3)");
  assert.equal(tZh("roleEdit.deleteAndSync", { count: 3 }), "删除并同步 (3)");

  // Shared system prompt server message localization in both English and Simplified Chinese
  const rawMissingSkillErr =
    "append_system_prompt references missing or disabled skill: paseo-engineering, oss-showcase";
  const localizedEn = localizeServerMessage(rawMissingSkillErr, "errors.fleet.genericPushFailed", tEn);
  const localizedZh = localizeServerMessage(rawMissingSkillErr, "errors.fleet.genericPushFailed", tZh);
  assert.match(localizedEn, /paseo-engineering, oss-showcase/);
  assert.doesNotMatch(localizedEn, CJK_RE);
  assert.match(localizedZh, /共享系统提示词引用了不存在或已停用的技能：paseo-engineering, oss-showcase/);
  const publishZh = resolvePublishErrorMessage("VALIDATION_ERROR", rawMissingSkillErr, tZh);
  assert.match(publishZh, /共享系统提示词引用了不存在或已停用的技能：paseo-engineering, oss-showcase/);
});
