import React, { type ComponentType, useEffect, useRef, useState } from "react";
import { Pressable, Text, View, type ScrollView as NativeScrollView } from "react-native";
import * as pluginClient from "@getpaseo/plugin/client";
import type {
  PluginClientContext,
  PluginHostProps,
  PluginOpenScreenInput,
} from "@getpaseo/plugin/client";
import type { PluginText, PluginTheme } from "@getpaseo/plugin";
import * as pluginUi from "@getpaseo/plugin/client/ui";
import { ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import {
  COMPOSER_FALLBACK_COLORS,
  NO_FOCUS_RING_STYLE,
  createComposerAgentTranslator,
  enComposerAgent,
  zhCNComposerAgent,
  type ComposerAgentTranslateFn,
} from "../shared/composer-agent-resources.ts";
import {
  composePersonalAgentMention,
  extractStandaloneTask,
  findActiveAmpersandTrigger,
  personalAgentInvokeRpc,
  personalAgentsListRpc,
  type PersonalAgentSummary,
} from "../shared/contracts-invoke.ts";

const composerAgentMessages = pluginClient.defineTranslations({
  resources: {
    en: { composerAgent: enComposerAgent },
    "zh-CN": { composerAgent: zhCNComposerAgent },
  },
});

function useComposerAgentTranslation(): { t: ComposerAgentTranslateFn } {
  const { t } = pluginClient.useTranslation(composerAgentMessages);
  return { t: t as unknown as ComposerAgentTranslateFn };
}

interface RuntimeComposerPillProps {
  icon: string;
  label: string;
  title?: string;
  disabled?: boolean;
  onPress(): void | Promise<void>;
}

interface RuntimeComposerPillPopoverProps extends PluginHostProps {
  workspaceId: string;
  agentId: string;
  close(): void;
  openScreen(input: PluginOpenScreenInput): void;
}

interface RuntimeComposerPillItemProps extends PluginHostProps {
  workspaceId: string;
  agentId: string;
  openScreen(input: PluginOpenScreenInput): void;
  openPopover(Content: ComponentType<RuntimeComposerPillPopoverProps>): void;
}

interface RuntimeComposerHandle {
  readonly prompt: string;
  setPrompt(text: string): void;
  focus?: (options?: { selection: { start: number; end: number } }) => Promise<void>;
}

type Layout = { open(input: { panelId: "paseo/agent"; params: { agentId: string } }): unknown };

// Resolve optional hooks once per host so every render calls the same hooks in the same order.
const useOptionalWorkspaceLayout = (
  pluginClient as unknown as { useWorkspaceLayout?: (workspaceId: string) => Layout }
).useWorkspaceLayout ?? (() => undefined);

interface ExtendedPluginClientContext extends PluginClientContext {
  composers?: (selector: { agentId: string }) => readonly RuntimeComposerHandle[];
  workspaceLayout?: (workspaceId: string) => Layout;
  addComposerPillItem?: (contribution: {
    id: string;
    title: PluginText;
    Component: ComponentType<RuntimeComposerPillItemProps>;
  }) => () => void;
}

const NativeComposerPill = (
  pluginUi as unknown as { ComposerPill?: ComponentType<RuntimeComposerPillProps> }
).ComposerPill;

const useComposers = (
  pluginClient as unknown as {
    useComposers?: (selector: { agentId: string }) => readonly RuntimeComposerHandle[];
  }
).useComposers ?? (() => []);

function useOptionalAgentComposer(agentId: string): RuntimeComposerHandle | null {
  return useComposers({ agentId })?.[0] ?? null;
}

function summarizeSystemPrompt(prompt: string): string {
  const singleLine = prompt.replace(/\s+/g, " ").trim();
  return singleLine.length > 72 ? `${singleLine.slice(0, 71)}…` : singleLine;
}

function filterProfilesByQuery(
  profiles: readonly PersonalAgentSummary[],
  query: string,
): PersonalAgentSummary[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...profiles];
  return profiles.filter(
    (p) => p.name.toLowerCase().includes(needle) || p.id.toLowerCase().includes(needle),
  );
}

function PersonalAgentEmptyCard({
  t,
  colors,
  onOpenStudio,
}: {
  t: ComposerAgentTranslateFn;
  colors: PluginTheme["colors"];
  onOpenStudio?: () => void;
}) {
  return (
    <View style={{ paddingHorizontal: 14, paddingVertical: 14, gap: 10 }}>
      <Text style={{ fontSize: 12, lineHeight: 18, color: colors.foregroundMuted }}>
        {t(onOpenStudio ? "composerAgent.emptyHint" : "composerAgent.managedHint")}
      </Text>
      {onOpenStudio ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("composerAgent.openStudioBtn")}
          onPress={onOpenStudio}
          style={{
            alignSelf: "flex-start",
            paddingHorizontal: 12,
            paddingVertical: 7,
            borderRadius: 7,
            backgroundColor: colors.accent,
            ...NO_FOCUS_RING_STYLE,
          }}
        >
          <Text style={{ fontSize: 12, fontWeight: "600", color: colors.accentForeground }}>
            {t("composerAgent.openStudioBtn")}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const ROW_HEIGHT = 52;
const LIST_PADDING = 6;
const LIST_HEIGHT = ROW_HEIGHT * 5 + LIST_PADDING * 2;

function PersonalAgentRow({
  profile, active, compact, opening, colors, t, onHover, onSelect, onOpen,
}: {
  profile: PersonalAgentSummary;
  active: boolean;
  compact: boolean;
  opening: string | null;
  colors: PluginTheme["colors"];
  t: ComposerAgentTranslateFn;
  onHover(): void;
  onSelect(): void;
  onOpen(): void;
}) {
  const busy = opening !== null;
  const pending = opening === profile.id;
  const summary = summarizeSystemPrompt(profile.systemPrompt);
  return (
    <View style={{
      flexDirection: "row", alignItems: "center", height: ROW_HEIGHT, borderRadius: 6,
      backgroundColor: active ? colors.surface2 : "transparent",
      opacity: busy && !pending ? 0.55 : 1,
    }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`&${profile.name}`}
        accessibilityState={{ selected: active, disabled: busy }}
        disabled={busy}
        onHoverIn={onHover}
        onPress={onSelect}
        style={({ pressed }) => ({
          flex: 1, minWidth: 0, height: "100%", justifyContent: "center", gap: 2,
          paddingLeft: 10, paddingRight: 8, opacity: pressed && !busy ? 0.82 : 1,
          ...NO_FOCUS_RING_STYLE,
        })}
      >
        <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, fontWeight: "600", color: colors.foreground }}>
          <Text style={{ color: active ? colors.accent : colors.foregroundMuted }}>&amp;</Text>{profile.name}
        </Text>
        <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 16, color: colors.foregroundMuted }}>
          <Text style={{ fontWeight: "500" }}>{profile.model}</Text>
          {summary ? <Text style={{ opacity: 0.75 }}>{` · ${summary}`}</Text> : null}
        </Text>
      </Pressable>
      {compact || active || pending ? (
        <Pressable
          accessibilityRole="button"
          disabled={busy}
          onHoverIn={onHover}
          onPress={onOpen}
          style={({ pressed }) => ({
            marginRight: 6, height: 26, paddingHorizontal: 8, borderRadius: 5,
            justifyContent: "center", alignItems: "center", borderWidth: 1,
            borderColor: pending ? colors.accent : colors.border, backgroundColor: colors.surface1,
            opacity: busy && !pending ? 0.45 : pressed && !busy ? 0.78 : 1,
            ...NO_FOCUS_RING_STYLE,
          })}
        >
          <Text style={{
            fontSize: 11, lineHeight: 14, fontWeight: "500", color: pending ? colors.accent : colors.foreground,
          }}>
            {t(pending ? "composerAgent.opening" : "composerAgent.newChat")}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function ShortcutKeycap({ shortcut, label, colors }: {
  shortcut: string;
  label: string;
  colors: PluginTheme["colors"];
}) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
      <View style={{
        minWidth: 18, height: 18, paddingHorizontal: 5, borderRadius: 4, borderWidth: 1,
        borderColor: colors.border, backgroundColor: colors.surface2, alignItems: "center", justifyContent: "center",
      }}>
        <Text style={{ fontSize: 10, lineHeight: 12, fontWeight: "600", color: colors.foregroundMuted }}>
          {shortcut}
        </Text>
      </View>
      <Text style={{ fontSize: 11, lineHeight: 16, color: colors.foregroundMuted }}>{label}</Text>
    </View>
  );
}

function PersonalAgentFooter({ t, colors, compact, prompt }: {
  t: ComposerAgentTranslateFn;
  colors: PluginTheme["colors"];
  compact: boolean;
  prompt: string;
}) {
  const platform = globalThis.navigator?.platform || globalThis.navigator?.userAgent || "";
  const shortcut = /mac/i.test(platform) ? "⌘↵" : "Ctrl+↵";
  const hasTask = extractStandaloneTask(prompt);
  return (
    <View style={{
      borderTopWidth: 1, borderTopColor: colors.border, paddingHorizontal: 12, paddingVertical: 8,
      flexDirection: "row", alignItems: "center", justifyContent: "space-between",
      flexWrap: "wrap", columnGap: 10, rowGap: 4,
    }}>
      {compact ? (
        <Text style={{ fontSize: 11, lineHeight: 16, color: colors.foregroundMuted }}>
          {t("composerAgent.footerTouch")}
        </Text>
      ) : (
        <>
          <View style={{
            flexDirection: "row", alignItems: "center", flexWrap: "wrap", columnGap: 10, rowGap: 4, flexShrink: 1,
          }}>
            <ShortcutKeycap shortcut="↵" label={t("composerAgent.footerInsert")} colors={colors} />
            <ShortcutKeycap
              shortcut={shortcut}
              label={t(hasTask ? "composerAgent.footerNewChatWithText" : "composerAgent.footerNewChat")}
              colors={colors}
            />
          </View>
          <ShortcutKeycap shortcut="Esc" label={t("composerAgent.footerClose")} colors={colors} />
        </>
      )}
    </View>
  );
}

interface PopoverProps extends RuntimeComposerPillPopoverProps {
  client: ExtendedPluginClientContext;
  canOpenStudio: boolean;
  automatic: boolean;
}

function getLiveComposer(client: ExtendedPluginClientContext, agentId: string) {
  try {
    return client.composers?.({ agentId })?.[0];
  } catch {
    return undefined;
  }
}

function usePickerLifecycle(
  { client, agentId, automatic }: PopoverProps,
  composer: RuntimeComposerHandle | null,
) {
  const mounted = useRef(true);
  const exitAction = useRef<"none" | "selected" | "new-chat" | "escaped">("none");
  const latestComposer = useRef(composer);
  const latestQuery = useRef("");
  const userTypedRef = useRef(false);
  latestComposer.current = composer;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // The host can capture Escape or dismiss the backdrop without calling onKeyPress.
      if (!automatic || exitAction.current !== "none") return;
      const live = getLiveComposer(client, agentId) ?? latestComposer.current;
      if (!live) return;
      let next = live.prompt;
      if (userTypedRef.current && findActiveAmpersandTrigger(next)) {
        next = "&" + latestQuery.current;
        live.setPrompt(next);
      }
      // Let the host restore its trigger first. Ignore React's effect replay.
      queueMicrotask(() => {
        if (mounted.current || exitAction.current !== "none") return;
        void live.focus?.({ selection: { start: next.length, end: next.length } })?.catch(() => undefined);
      });
    };
  }, [agentId, automatic, client]);

  return { mounted, exitAction, latestComposer, latestQuery, userTypedRef };
}

type SearchInputHandle = React.ComponentRef<typeof TextInput> & Partial<Pick<
  HTMLInputElement, "ownerDocument" | "contains" | "addEventListener" | "removeEventListener" | "setSelectionRange"
>>;

function guardSearchFocus(input: SearchInputHandle) {
  const owner = input.ownerDocument ?? globalThis.document;
  let stopped = false;
  let frame: number | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;

  // Paseo dismisses the keyboard on open, on the next frame and again at 150 ms.
  // Prevent those blur calls before they interrupt composition or fire onBlur.
  const original = Object.getOwnPropertyDescriptor(input, "blur");
  const guarded = owner && typeof input.blur === "function" && Reflect.defineProperty(input, "blur", {
    configurable: original?.configurable ?? true,
    value: () => {},
  });
  const expiry = setTimeout(stop, 300);

  function focusSearch() {
    if (stopped) return;
    const focused = owner ? Object.is(owner.activeElement, input) : input.isFocused?.();
    if (!focused) input.focus?.();
  }

  function recoverFocus() {
    // Wait for the focus transfer to finish before checking its destination.
    queueMicrotask(() => {
      if (stopped || !owner) return;
      const active = owner.activeElement;
      if (!active || active === owner.body || active === owner.documentElement) focusSearch();
    });
  }

  function onPointer({ target }: PointerEvent) {
    if (Object.is(target, input)) return;
    if (typeof input.contains === "function" && input.contains(target as Node | null)) return;
    stop();
  }

  function onKey({ key }: KeyboardEvent) {
    if (key === "Tab" || key === "Escape") stop();
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(expiry);
    if (retry !== undefined) clearTimeout(retry);
    if (frame !== undefined) globalThis.cancelAnimationFrame?.(frame);
    owner?.removeEventListener?.("pointerdown", onPointer, { capture: true });
    owner?.removeEventListener?.("keydown", onKey, { capture: true });
    input.removeEventListener?.("blur", recoverFocus);
    input.removeEventListener?.("focusout", recoverFocus);
    if (guarded) {
      if (original) Object.defineProperty(input, "blur", original);
      else Reflect.deleteProperty(input, "blur");
    }
  }

  owner?.addEventListener?.("pointerdown", onPointer, { capture: true });
  owner?.addEventListener?.("keydown", onKey, { capture: true });
  input.addEventListener?.("blur", recoverFocus);
  input.addEventListener?.("focusout", recoverFocus);
  // Cover backdrop focus and delayed positioning without polling for the entire window.
  if (typeof requestAnimationFrame === "function") {
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(focusSearch);
      focusSearch();
    });
  } else {
    retry = setTimeout(focusSearch, 0);
  }
  focusSearch();
  return stop;
}

function useSearchFocus(enabled: boolean, untouchedQuery: string) {
  const search = useRef<SearchInputHandle>(null);
  useEffect(() => {
    if (enabled && search.current) return guardSearchFocus(search.current);
  }, [enabled]);
  useEffect(() => {
    const end = untouchedQuery.length;
    if (enabled && end) search.current?.setSelectionRange?.(end, end);
  }, [enabled, untouchedQuery]);
  return search;
}

function useStandaloneChat(
  { client, workspaceId, agentId, close }: PopoverProps,
  composer: RuntimeComposerHandle | null,
  t: ComposerAgentTranslateFn,
  { mounted, exitAction, latestComposer }: ReturnType<typeof usePickerLifecycle>,
) {
  const invokeRpc = pluginClient.useRpc(personalAgentInvokeRpc);
  const layout = useOptionalWorkspaceLayout(workspaceId);
  const toast = useToast();
  const [opening, setOpening] = useState<string | null>(null);
  const [error, setError] = useState("");
  const pending = useRef(false);

  async function openNewChat(profile: PersonalAgentSummary) {
    if (!composer || pending.current) return;
    pending.current = true;
    setOpening(profile.id);
    setError("");
    const initialPrompt = composer.prompt;
    const task = extractStandaloneTask(initialPrompt);
    let res;
    try {
      res = await invokeRpc({ workspaceId, profileId: profile.id, ...(task ? { task } : {}) });
      if (!res.ok) throw new Error(res.message);
    } catch (err) {
      pending.current = false;
      if (!mounted.current) return;
      setOpening(null);
      setError(t("composerAgent.newChatFailed", { message: err instanceof Error ? err.message : String(err) }));
      return;
    }

    exitAction.current = "new-chat";
    if (initialPrompt) {
      const live = mounted.current ? latestComposer.current : getLiveComposer(client, agentId);
      if (live?.prompt === initialPrompt) live.setPrompt("");
    }
    if (mounted.current) close();
    const showStandaloneToast = () => toast.show(t("composerAgent.standaloneToast", { name: res.profileName }));
    try {
      const workspaceLayout = layout ?? client.workspaceLayout?.(workspaceId);
      if (!workspaceLayout) return showStandaloneToast();
      const result = workspaceLayout.open({ panelId: "paseo/agent", params: { agentId: res.childAgentId } });
      void Promise.resolve(result).catch(showStandaloneToast);
    } catch {
      showStandaloneToast();
    }
  }

  return { openNewChat, opening, pending, error };
}

type SearchKeyEvent = {
  nativeEvent: {
    key: string;
    keyCode?: number;
    ctrlKey?: boolean;
    metaKey?: boolean;
    altKey?: boolean;
    shiftKey?: boolean;
    isComposing?: boolean;
  };
  preventDefault?(): void;
};

function PersonalAgentSearchHeader({
  t, colors, search, autoFocus, focused, setFocused, opening, query, onChangeText, onKeyPress, onSubmitEditing,
}: {
  t: ComposerAgentTranslateFn;
  colors: PluginTheme["colors"];
  search: React.RefObject<SearchInputHandle | null>;
  autoFocus: boolean;
  focused: boolean;
  setFocused(value: boolean): void;
  opening: string | null;
  query: string;
  onChangeText(value: string): void;
  onKeyPress(event: SearchKeyEvent): void;
  onSubmitEditing(): void;
}) {
  return (
    <View style={{
      height: 42, flexDirection: "row", alignItems: "center", paddingHorizontal: 12, gap: 8,
      borderBottomWidth: 1, borderBottomColor: colors.border,
    }}>
      <Text style={{
        fontSize: 14, lineHeight: 18, fontWeight: "600", color: focused ? colors.accent : colors.foregroundMuted,
      }}>&amp;</Text>
      <TextInput
        ref={search}
        autoFocus={autoFocus}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        editable={!opening}
        value={query}
        onChangeText={onChangeText}
        accessibilityLabel={t("composerAgent.search")}
        placeholder={t("composerAgent.search")}
        placeholderTextColor={colors.foregroundMuted}
        onKeyPress={onKeyPress}
        onSubmitEditing={onSubmitEditing}
        style={{
          flex: 1, minWidth: 0, height: 36, paddingVertical: 0, paddingHorizontal: 0,
          fontSize: 13, lineHeight: 18, color: colors.foreground, backgroundColor: "transparent",
          borderWidth: 0, ...NO_FOCUS_RING_STYLE,
        }}
      />
      {query.length > 0 && !opening ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("composerAgent.clearSearch")}
          onPress={() => {
            onChangeText("");
            search.current?.focus?.();
          }}
          style={({ pressed }) => ({
            width: 22, height: 22, borderRadius: 5, alignItems: "center", justifyContent: "center",
            opacity: pressed ? 0.7 : 1, ...NO_FOCUS_RING_STYLE,
          })}
        >
          <Text style={{ fontSize: 14, lineHeight: 16, color: colors.foregroundMuted }}>×</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function PersonalAgentResults({
  t, colors, profiles, query, scroll, onScrollOffset, onOpenStudio, children,
}: {
  t: ComposerAgentTranslateFn;
  colors: PluginTheme["colors"];
  profiles: readonly PersonalAgentSummary[] | null;
  query: string;
  scroll: React.RefObject<NativeScrollView | null>;
  onScrollOffset(y: number): void;
  onOpenStudio?: () => void;
  children: React.ReactElement[];
}) {
  if (profiles && !profiles.length) {
    return <PersonalAgentEmptyCard t={t} colors={colors} onOpenStudio={onOpenStudio} />;
  }
  if (!children.length) {
    return (
      <View style={{ paddingHorizontal: 14, paddingVertical: 16 }}>
        <Text style={{ color: colors.foregroundMuted }}>
          {profiles ? t("composerAgent.noMatchHint", { query }) : t("composerAgent.loading")}
        </Text>
      </View>
    );
  }
  return (
    <ScrollView
      ref={scroll}
      style={{ maxHeight: LIST_HEIGHT }}
      contentContainerStyle={{ padding: LIST_PADDING }}
      keyboardShouldPersistTaps="handled"
      scrollEventThrottle={16}
      onScroll={(event) => onScrollOffset(event.nativeEvent.contentOffset.y)}
    >
      {children}
    </ScrollView>
  );
}

function PersonalAgentPopover(props: PopoverProps) {
  const { agentId, layout, theme, close, openScreen, canOpenStudio, automatic } = props;
  const colors = theme?.colors ?? COMPOSER_FALLBACK_COLORS;
  const compact = Boolean(layout?.compact);
  const { t } = useComposerAgentTranslation();
  const listAgents = pluginClient.useRpc(personalAgentsListRpc);
  const composer = useOptionalAgentComposer(agentId);
  const [focused, setFocused] = useState(false);
  const [profiles, setProfiles] = useState<PersonalAgentSummary[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [filter, setFilter] = useState<{ prompt: string; value: string; index: number } | null>(null);
  const suppressSubmit = useRef(false);
  const scroll = useRef<NativeScrollView>(null);
  const offset = useRef(0);
  const prompt = composer?.prompt ?? "";
  const trigger = findActiveAmpersandTrigger(prompt);
  const triggerQuery = trigger?.query ?? "";
  const prevTriggerQueryRef = useRef(triggerQuery);
  const picker = usePickerLifecycle(props, composer);
  const previous = prevTriggerQueryRef.current;
  let current = filter?.prompt === prompt ? filter : null;
  // Characters typed in the composer can arrive after the first search keystroke.
  if (!current && filter && picker.userTypedRef.current &&
      triggerQuery.length > previous.length && triggerQuery.startsWith(previous)) {
    current = { prompt, value: triggerQuery.slice(previous.length) + filter.value, index: 0 };
  }
  const query = current?.value ?? triggerQuery;
  picker.latestQuery.current = query;
  const visible = filterProfilesByQuery(profiles ?? [], query);
  const activeIndex = Math.min(current?.index ?? 0, Math.max(0, visible.length - 1));
  const selected = visible[activeIndex];
  const dismiss = !composer || (automatic && !trigger);
  const { openNewChat, opening, pending, error } = useStandaloneChat(props, composer, t, picker);
  const autoFocus = !compact && !dismiss;
  const search = useSearchFocus(autoFocus, picker.userTypedRef.current ? "" : triggerQuery);

  useEffect(() => {
    prevTriggerQueryRef.current = triggerQuery;
    if (current !== filter) setFilter(current);
  }, [triggerQuery, current, filter]);

  useEffect(() => {
    if (dismiss) {
      close();
      return;
    }
    let alive = true;
    void listAgents({}).then(
      (res) => { if (alive) setProfiles(res.profiles); },
      (err: unknown) => { if (alive) setLoadError(err instanceof Error ? err.message : String(err)); },
    );
    return () => { alive = false; };
  }, [agentId, listAgents, dismiss, close]);

  function select(profile: PersonalAgentSummary) {
    if (!composer || pending.current) return;
    picker.exitAction.current = "selected";
    const next = composePersonalAgentMention(composer.prompt, profile.name);
    composer.setPrompt(next);
    close();
    void composer.focus?.({ selection: { start: next.length, end: next.length } })?.catch(() => undefined);
  }

  function highlight(index: number) {
    setFilter({ prompt, value: query, index });
    const top = index * ROW_HEIGHT;
    const bottom = LIST_PADDING * 2 + (index + 1) * ROW_HEIGHT;
    if (top < offset.current) {
      scroll.current?.scrollTo({ y: top, animated: false });
    } else if (bottom > offset.current + LIST_HEIGHT) {
      scroll.current?.scrollTo({ y: bottom - LIST_HEIGHT, animated: false });
    }
  }

  function onKeyPress(event: SearchKeyEvent) {
    const { key, ctrlKey, metaKey, isComposing } = event.nativeEvent;
    suppressSubmit.current = key === "Enter";
    if (isComposing || event.nativeEvent.keyCode === 229 || !composer || pending.current) return;
    if (key === "ArrowDown" || key === "ArrowUp") {
      event.preventDefault?.();
      if (selected) highlight((activeIndex + (key === "ArrowDown" ? 1 : -1) + visible.length) % visible.length);
    } else if (key === "Enter") {
      event.preventDefault?.();
      if (!selected) return;
      if (ctrlKey || metaKey) void openNewChat(selected);
      else if (!event.nativeEvent.shiftKey && !event.nativeEvent.altKey) select(selected);
    } else if (key === "Escape" || (key === "Backspace" && automatic && !query)) {
      event.preventDefault?.();
      picker.exitAction.current = "escaped";
      if (automatic) composer.setPrompt(key === "Escape" ? "&" + query : "");
      close();
      void composer.focus?.()?.catch(() => undefined);
    }
  }

  function onChangeText(value: string) {
    suppressSubmit.current = false;
    const next = value.replace(/^[&＆]+/, "");
    picker.userTypedRef.current = true;
    picker.latestQuery.current = next;
    setFilter({ prompt, value: next, index: 0 });
    scroll.current?.scrollTo({ y: 0, animated: false });
  }

  return (
    <View accessibilityLabel={t("composerAgent.popoverTitle")} style={{ width: 360, maxWidth: "100%", padding: 0 }}>
      <PersonalAgentSearchHeader
        t={t}
        colors={colors}
        search={search}
        autoFocus={autoFocus}
        focused={focused}
        setFocused={setFocused}
        opening={opening}
        query={query}
        onChangeText={onChangeText}
        onKeyPress={onKeyPress}
        onSubmitEditing={() => {
          if (!suppressSubmit.current && selected) select(selected);
          suppressSubmit.current = false;
        }}
      />
      {error || loadError ? (
        <View style={{
          paddingHorizontal: 12, paddingVertical: 8, backgroundColor: colors.surface0,
          borderBottomWidth: 1, borderBottomColor: colors.border,
        }}>
          <Text style={{ fontSize: 12, lineHeight: 16, color: colors.statusDanger }}>{error || loadError}</Text>
        </View>
      ) : null}
      {!loadError ? (
        <PersonalAgentResults
          t={t}
          colors={colors}
          profiles={profiles}
          query={query}
          scroll={scroll}
          onScrollOffset={(y) => { offset.current = y; }}
          onOpenStudio={canOpenStudio ? () => {
            picker.exitAction.current = "selected";
            close();
            openScreen({ screenId: "manager", params: { tab: "roles", create: "personal" } });
          } : undefined}
        >
          {visible.map((profile, index) => (
            <PersonalAgentRow
              key={profile.id}
              profile={profile}
              active={index === activeIndex}
              compact={compact}
              opening={opening}
              colors={colors}
              t={t}
              onHover={() => highlight(index)}
              onSelect={() => select(profile)}
              onOpen={() => void openNewChat(profile)}
            />
          ))}
        </PersonalAgentResults>
      ) : null}
      {profiles?.length ? (
        <PersonalAgentFooter t={t} colors={colors} compact={compact} prompt={prompt} />
      ) : null}
    </View>
  );
}

function createPersonalAgentComposerPill(
  client: PluginClientContext,
  canOpenStudio: boolean,
) {
  const ManualPopover = (props: RuntimeComposerPillPopoverProps) => (
    <PersonalAgentPopover {...props} client={client} canOpenStudio={canOpenStudio} automatic={false} />
  );
  const AutoPopover = (props: RuntimeComposerPillPopoverProps) => (
    <PersonalAgentPopover {...props} client={client} canOpenStudio={canOpenStudio} automatic />
  );
  return function PersonalAgentComposerPill(props: RuntimeComposerPillItemProps) {
    const t = createComposerAgentTranslator(client.i18n?.locale);
    const colors = props.theme?.colors ?? COMPOSER_FALLBACK_COLORS;
    const composer = useOptionalAgentComposer(props.agentId);
    const trigger = Boolean(composer && findActiveAmpersandTrigger(composer.prompt));
    const opened = useRef<string | null>(null);
    const openPopoverFn = props.openPopover;

    useEffect(() => {
      if (!trigger) opened.current = null;
      else if (opened.current !== props.agentId) {
        opened.current = props.agentId;
        openPopoverFn(AutoPopover);
      }
    }, [trigger, openPopoverFn, props.agentId]);

    if (!composer) return null;
    const open = () => openPopoverFn(ManualPopover);
    if (NativeComposerPill) {
      return (
        <NativeComposerPill
          icon="Bot"
          label={t("composerAgent.pillLabel")}
          title={t("composerAgent.pillTitle")}
          onPress={open}
        />
      );
    }
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("composerAgent.pillTitle")}
        onPress={open}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
          paddingHorizontal: 8,
          paddingVertical: 4,
          borderRadius: 999,
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.surface1,
        }}
      >
        <Text style={{ fontSize: 11, fontWeight: "600", color: colors.foreground }}>
          {t("composerAgent.pillLabel")}
        </Text>
      </Pressable>
    );
  };
}

export function registerPersonalAgentComposer(
  client: PluginClientContext,
  options?: { canOpenStudio?: boolean },
): Array<() => void> {
  const canOpenStudio = options?.canOpenStudio ?? true;
  const extended = client as ExtendedPluginClientContext;
  if (typeof extended.addComposerPillItem !== "function") return [];
  return [
    extended.addComposerPillItem({
      id: "personal-agent",
      title: composerAgentMessages.message("composerAgent.pillTitle"),
      Component: createPersonalAgentComposerPill(client, canOpenStudio),
    }),
  ];
}
