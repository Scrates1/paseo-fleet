import type { PluginTheme } from "@getpaseo/plugin";

// Match the host's native fields by overriding its global :focus-visible outline inline.
export const NO_FOCUS_RING_STYLE = { outlineWidth: 0, outlineColor: "transparent" } as const;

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
  search: "Name or ID",
  clearSearch: "Clear search",
  newChat: "New chat",
  footerInsert: "Insert &name",
  footerNewChat: "New chat",
  footerNewChatWithText: "New chat with text",
  footerClose: "Close",
  opening: "Opening…",
  footerKeys: "↵ Insert &name    {{shortcut}} New chat    Esc Close",
  footerKeysWithText: "↵ Insert &name    {{shortcut}} New chat with this text    Esc Close",
  footerTouch: "Tap to insert &name, or tap New chat",
  newChatFailed: "Couldn’t open: {{message}}",
  standaloneToast: "Opened a chat with &{{name}}. It’s at the top of your chat list.",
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
  search: "召唤名或 ID",
  clearSearch: "清空搜索",
  newChat: "新会话",
  footerInsert: "填入 &召唤名",
  footerNewChat: "新会话",
  footerNewChatWithText: "带草稿新会话",
  footerClose: "收起",
  opening: "正在开…",
  footerKeys: "↵ 填入 &召唤名    {{shortcut}} 新会话    Esc 收起",
  footerKeysWithText: "↵ 填入 &召唤名    {{shortcut}} 带这段话开新会话    Esc 收起",
  footerTouch: "点一行填入 &召唤名，点「新会话」单独打开对话",
  newChatFailed: "没开成：{{message}}",
  standaloneToast: "已开好 &{{name}} 的新会话，在会话列表最上面。",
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
