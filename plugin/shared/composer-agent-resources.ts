import type { PluginTheme } from "@getpaseo/plugin";

export const COMPOSER_FALLBACK_COLORS: PluginTheme["colors"] = {
  surface0: "#141416",
  surface1: "#1c1c20",
  surface2: "#26262b",
  border: "#323238",
  foreground: "#f2f2f5",
  foregroundMuted: "#9e9ea8",
  accent: "#e07a3c",
  accentForeground: "#ffffff",
  statusSuccess: "#3ba55d",
  statusWarning: "#d99b26",
  statusDanger: "#e05252",
};

export const enComposerAgent = {
  pillLabel: "& Agent",
  pillTitle: "Type & or click to summon a Personal Agent",
  popoverTitle: "Summon Personal Agent (&)",
  popoverSubtitle: "Type & in chat or pick below to insert &Name or run in background.",
  loading: "Loading personal agents…",
  emptyHint: "No active personal agents on this device. Create or enable one with a system prompt in Paseo Fleet.",
  noMatchHint: "No personal agent matches \"&{{query}}\".",
  openStudioBtn: "Manage Personal Agents",
  insertMentionBtn: "Insert &Name",
  taskLabel: "Task",
  taskPlaceholder: "Describe what &{{name}} should do…",
  contextToggle: "Include recent chat context",
  contextToggleA11y: "Toggle including recent chat context",
  delegateBtn: "Summon & Reply Here",
  delegatingBtn: "Summoning…",
  standaloneBtn: "Open New Chat",
  delegatedToast: "Summoned &{{name}} in background — reply will return here automatically.",
  standaloneToast: "Opened new chat with &{{name}}.",
  slashDescription: "Summon a synced Personal Agent (&) in background and report back",
  slashArgHint: "<&agent> <task>",
  slashUsageError: "Usage: /agent <&name-or-id> <task>. Active personal agents: {{agents}}",
  slashNoAgentsError: "No active personal agents found. Create or enable one in Paseo Fleet first.",
  profileNotFoundError: "Personal agent \"{{target}}\" was not found. Available: {{agents}}",
} as const;

export const zhCNComposerAgent = {
  pillLabel: "& 个人 Agent",
  pillTitle: "输入 & 或点击召唤个人 Agent",
  popoverTitle: "召唤个人 Agent（&）",
  popoverSubtitle: "在输入框敲 & 可自动唤出列表，支持一键填入 &角色名 或直接后台派单回传。",
  loading: "正在加载个人 Agent…",
  emptyHint: "当前设备暂无启用中的个人 Agent，可在 Paseo Fleet 中新建或开启。",
  noMatchHint: "没有匹配「&{{query}}」的个人 Agent。",
  openStudioBtn: "管理个人 Agent",
  insertMentionBtn: "填入 &角色名",
  taskLabel: "任务内容",
  taskPlaceholder: "输入交给 &{{name}} 处理的任务…",
  contextToggle: "附带当前对话上下文",
  contextToggleA11y: "切换是否附带当前对话上下文",
  delegateBtn: "召唤协作并回传",
  delegatingBtn: "正在召唤…",
  standaloneBtn: "新开独立会话",
  delegatedToast: "已召唤 &{{name}} 后台处理，完成后自动回传当前对话。",
  standaloneToast: "已用 &{{name}} 新开独立会话。",
  slashDescription: "召唤已同步的个人 Agent（&）后台执行并回传结论",
  slashArgHint: "<&角色名或ID> <任务内容>",
  slashUsageError: "用法：/agent <&角色名或ID> <任务内容>。当前可用个人 Agent：{{agents}}",
  slashNoAgentsError: "当前没有启用中的个人 Agent，请先在 Paseo Fleet 中新建或开启。",
  profileNotFoundError: "未找到个人 Agent「{{target}}」，当前可用：{{agents}}",
} as const satisfies Record<keyof typeof enComposerAgent, string>;

export type ComposerAgentShortKey = keyof typeof enComposerAgent;
export type ComposerAgentFullKey = `composerAgent.${ComposerAgentShortKey}`;
export type ComposerAgentTranslateFn = (
  key: ComposerAgentFullKey,
  params?: Record<string, string | number>,
) => string;

export function createComposerAgentTranslator(locale?: string): ComposerAgentTranslateFn {
  const isZh = /^zh\b/i.test((locale ?? "").trim());
  const table: Record<ComposerAgentShortKey, string> = isZh ? zhCNComposerAgent : enComposerAgent;
  return (key, params) => {
    const shortKey = key.slice("composerAgent.".length) as ComposerAgentShortKey;
    const raw = table[shortKey] ?? enComposerAgent[shortKey] ?? key;
    if (!params) return raw;
    return raw.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, name: string) => {
      const val = params[name];
      return val === undefined ? "" : String(val);
    });
  };
}
