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
    <View style={{ gap: 10, paddingVertical: 4 }}>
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

const ROW_HEIGHT = 48;
const LIST_HEIGHT = ROW_HEIGHT * 5;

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
  return (
    <View style={{
      flexDirection: "row", alignItems: "center", height: ROW_HEIGHT,
      borderLeftWidth: 2, borderLeftColor: active ? colors.accent : "transparent",
      backgroundColor: active ? colors.surface2 : "transparent",
    }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`&${profile.name}`}
        accessibilityState={{ selected: active, disabled: busy }}
        disabled={busy}
        onHoverIn={onHover}
        onPress={onSelect}
        style={{ flex: 1, height: "100%", justifyContent: "center", gap: 2, paddingHorizontal: 8 }}
      >
        <Text style={{ fontSize: 13, fontWeight: "600", color: colors.foreground }} numberOfLines={1}>
          &{profile.name}
        </Text>
        <Text style={{ fontSize: 11, color: colors.foregroundMuted }} numberOfLines={1}>
          {`${profile.model} · ${summarizeSystemPrompt(profile.systemPrompt)}`}
        </Text>
      </Pressable>
      {compact || active || pending ? (
        <Pressable
          accessibilityRole="button"
          disabled={busy}
          onHoverIn={onHover}
          onPress={onOpen}
          style={{ paddingHorizontal: 8, height: "100%", justifyContent: "center" }}
        >
          <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>
            {t(pending ? "composerAgent.opening" : "composerAgent.newChat")}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function footerHint(t: ComposerAgentTranslateFn, compact: boolean, prompt: string) {
  if (compact) return t("composerAgent.footerTouch");
  const platform = globalThis.navigator?.platform || globalThis.navigator?.userAgent || "";
  const shortcut = /mac/i.test(platform) ? "⌘↵" : "Ctrl+↵";
  return t(extractStandaloneTask(prompt) ? "composerAgent.footerKeysWithText" : "composerAgent.footerKeys", {
    shortcut,
  });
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
    const bottom = top + ROW_HEIGHT;
    if (top < offset.current || bottom > offset.current + LIST_HEIGHT) {
      scroll.current?.scrollTo({ y: top < offset.current ? top : bottom - LIST_HEIGHT, animated: false });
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

  return (
    <View accessibilityLabel={t("composerAgent.popoverTitle")} style={{ width: 352, maxWidth: "100%", padding: 12, gap: 8 }}>
      <View style={{
        height: 34, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 8,
        borderRadius: 7, borderWidth: 1, borderColor: focused ? colors.accent : colors.border,
        backgroundColor: colors.surface1,
      }}>
        <Text style={{ fontSize: 13, color: colors.foregroundMuted }}>&amp;</Text>
        <TextInput
          ref={search}
          autoFocus={autoFocus}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          editable={!opening}
          value={query}
          onChangeText={(value) => {
            suppressSubmit.current = false;
            const next = value.replace(/^[&＆]+/, "");
            picker.userTypedRef.current = true;
            picker.latestQuery.current = next;
            setFilter({ prompt, value: next, index: 0 });
            scroll.current?.scrollTo({ y: 0, animated: false });
          }}
          accessibilityLabel={t("composerAgent.search")}
          placeholder={t("composerAgent.search")}
          placeholderTextColor={colors.foregroundMuted}
          onKeyPress={onKeyPress}
          onSubmitEditing={() => {
            if (!suppressSubmit.current && selected) select(selected);
            suppressSubmit.current = false;
          }}
          style={{ flex: 1, height: 32, padding: 0, fontSize: 13, color: colors.foreground }}
        />
      </View>
      {error || loadError ? <Text style={{ fontSize: 12, color: colors.statusDanger }}>{error || loadError}</Text> : null}
      {loadError ? null : !profiles ? (
        <Text style={{ color: colors.foregroundMuted }}>{t("composerAgent.loading")}</Text>
      ) : !profiles.length ? (
        <PersonalAgentEmptyCard
          t={t}
          colors={colors}
          onOpenStudio={canOpenStudio ? () => {
            picker.exitAction.current = "selected";
            close();
            openScreen({ screenId: "manager", params: { tab: "roles", create: "personal" } });
          } : undefined}
        />
      ) : visible.length ? (
        <ScrollView
          ref={scroll}
          style={{ maxHeight: LIST_HEIGHT }}
          keyboardShouldPersistTaps="handled"
          scrollEventThrottle={16}
          onScroll={(event) => { offset.current = event.nativeEvent.contentOffset.y; }}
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
        </ScrollView>
      ) : (
        <Text style={{ color: colors.foregroundMuted }}>{t("composerAgent.noMatchHint", { query })}</Text>
      )}
      {profiles?.length ? (
        <Text style={{ fontSize: 11, color: colors.foregroundMuted }}>{footerHint(t, compact, prompt)}</Text>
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
