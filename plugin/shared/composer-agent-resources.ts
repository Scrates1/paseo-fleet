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
  pillLabel: "& Personal Agent",
  pillTitle: "Or type & at the start",
  popoverTitle: "Summon a Personal Agent",
  loading: "Loading Personal Agents…",
  emptyHint: "No Personal Agents yet. A Personal Agent is a role with its own system prompt. Create one to summon it with &name.",
  managedHint: "Personal Agents are managed on the main device. Open Paseo Fleet › Agent Roles there to create or enable one. It will appear here after sync.",
  noMatchHint: "No Personal Agent named “{{query}}”.",
  openStudioBtn: "Create a Personal Agent",
  search: "Filter by summon name or ID",
  newChat: "New chat",
  footer: "Press Enter to send. The answer comes back here. “New chat” opens a separate chat.",
  delegatedToast: "Summoned &{{name}}. The answer will come back here.",
  standaloneToast: "Opened a chat with &{{name}}. It’s at the top of your chat list.",
  slashDescription: "Ask a Personal Agent for help. The answer comes back here.",
  newDescription: "Start a chat with a Personal Agent and open it",
  slashArgHint: "&name task (--new for a new chat, --no-context to omit recent messages)",
  newArgHint: "&name task",
  slashUsageError: "Usage: /{{command}} &name task. Available: {{agents}}",
  profileNotFoundError: "Couldn’t find &{{target}}. Available: {{agents}}",
} as const;

export const zhCNComposerAgent = {
  pillLabel: "& 个人 Agent",
  pillTitle: "在开头输入 & 也能召唤",
  popoverTitle: "召唤个人 Agent",
  loading: "正在加载个人 Agent…",
  emptyHint: "还没有个人 Agent。个人 Agent 是带系统提示词的角色，建好后就能用 &名字 召唤。",
  managedHint: "个人 Agent 由主控设备统一管理。请在主控设备打开「共享配置 › Agent 角色」新建或启用，同步后这里就能召唤。",
  noMatchHint: "没有叫「{{query}}」的个人 Agent。",
  openStudioBtn: "去新建个人 Agent",
  search: "按召唤名或 ID 筛选",
  newChat: "新开",
  footer: "回车发送，结论回到本对话。点「新开」则单独开会话并跳过去。",
  delegatedToast: "已召唤 &{{name}}，结论会回到本对话。",
  standaloneToast: "已新开 &{{name}} 的会话，在会话列表最上面。",
  slashDescription: "召唤个人 Agent 帮忙，结论回到本对话",
  newDescription: "用指定个人 Agent 开始新对话并直接跳过去",
  slashArgHint: "&召唤名 任务（--new 新开会话，--no-context 不带最近上下文）",
  newArgHint: "&召唤名 任务",
  slashUsageError: "用法：/{{command}} &召唤名 任务。可召唤：{{agents}}",
  profileNotFoundError: "没找到 &{{target}}。可召唤：{{agents}}",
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
