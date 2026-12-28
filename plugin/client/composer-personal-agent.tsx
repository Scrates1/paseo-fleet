import React, { type ComponentType, useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import * as pluginClient from "@getpaseo/plugin/client";
import type {
  PluginAgentCommandContext,
  PluginWorkspaceCommandContext,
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
  composeAgentCommand,
  findActiveAmpersandTrigger,
  parseSlashAgentCommand,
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
  focus?: (options: { selection: { start: number; end: number } }) => Promise<void>;
}

interface ExtendedPluginClientContext extends PluginClientContext {
  workspaceLayout?: (workspaceId: string) => Layout;
  toast?: Notice;
  addComposerPillItem?: (contribution: {
    id: string;
    title: PluginText;
    Component: ComponentType<RuntimeComposerPillItemProps>;
  }) => () => void;
}

const NativeComposerPill = (
  pluginUi as unknown as { ComposerPill?: ComponentType<RuntimeComposerPillProps> }
).ComposerPill;

const useComposersHook = (
  pluginClient as unknown as {
    useComposers?: (selector: { agentId: string }) => readonly RuntimeComposerHandle[];
  }
).useComposers;

function useOptionalAgentComposer(agentId: string): RuntimeComposerHandle | null {
  if (typeof useComposersHook !== "function") return null;
  const list = useComposersHook({ agentId });
  return Array.isArray(list) && list.length > 0 ? (list[0] ?? null) : null;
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

function PersonalAgentOptionList({ profiles, onSelect, colors, t }: {
  profiles: readonly PersonalAgentSummary[];
  onSelect: (name: string, newChat: boolean) => void;
  colors: PluginTheme["colors"];
  t: ComposerAgentTranslateFn;
}) {
  return (
    <ScrollView style={{ maxHeight: 240 }} keyboardShouldPersistTaps="handled">
      {profiles.map((profile) => (
        <View key={profile.id} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`&${profile.name}`}
            onPress={() => onSelect(profile.name, false)}
            style={{ flex: 1, gap: 3, paddingVertical: 8 }}
          >
            <Text style={{ fontSize: 13, fontWeight: "600", color: colors.foreground }} numberOfLines={1}>
              &{profile.name}
              <Text style={{ fontSize: 11, color: colors.foregroundMuted }}>
                {` · ${profile.provider} / ${profile.model}`}
              </Text>
            </Text>
            <Text style={{ fontSize: 11, color: colors.foregroundMuted }} numberOfLines={1}>
              {summarizeSystemPrompt(profile.systemPrompt)}
            </Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={() => onSelect(profile.name, true)} hitSlop={6}>
            <Text style={{ fontSize: 12, color: colors.accent }}>{t("composerAgent.newChat")}</Text>
          </Pressable>
        </View>
      ))}
    </ScrollView>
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

function PersonalAgentPopover({
  agentId, theme, close, openScreen, canOpenStudio, automatic,
}: RuntimeComposerPillPopoverProps & { canOpenStudio: boolean; automatic: boolean }) {
  const colors = theme?.colors ?? COMPOSER_FALLBACK_COLORS;
  const { t } = useComposerAgentTranslation();
  const listAgents = pluginClient.useRpc(personalAgentsListRpc);
  const composer = useOptionalAgentComposer(agentId);
  const [profiles, setProfiles] = useState<PersonalAgentSummary[] | null>(null);
  const [filter, setFilter] = useState<{ prompt: string; value: string } | null>(null);
  const [error, setError] = useState("");
  const prompt = composer?.prompt ?? "";
  const trigger = findActiveAmpersandTrigger(prompt);
  const query = filter?.prompt === prompt ? filter.value : trigger?.query ?? "";
  const visible = filterProfilesByQuery(profiles ?? [], query);

  useEffect(() => {
    if (automatic && !trigger) {
      close();
      return;
    }
    let alive = true;
    void listAgents({}).then(
      (res) => { if (alive) setProfiles(res.profiles); },
      (err: unknown) => { if (alive) setError(err instanceof Error ? err.message : String(err)); },
    );
    return () => { alive = false; };
  }, [agentId, listAgents, automatic, Boolean(trigger), close]);

  function select(name: string, newChat: boolean) {
    if (!composer) return;
    const next = composeAgentCommand(composer.prompt, name, newChat);
    composer.setPrompt(next);
    close();
    void composer.focus?.({ selection: { start: next.length, end: next.length } })?.catch(() => {
      // The host may already have switched tabs. Keep the completed prompt.
    });
  }

  return (
    <View style={{ width: 352, maxWidth: "100%", padding: 14, gap: 10 }}>
      <Text style={{ fontSize: 14, fontWeight: "700", color: colors.foreground }}>
        {t("composerAgent.popoverTitle")}
      </Text>
      {error ? (
        <Text style={{ color: colors.statusDanger }}>{error}</Text>
      ) : !profiles ? (
        <Text style={{ color: colors.foregroundMuted }}>{t("composerAgent.loading")}</Text>
      ) : !profiles.length ? (
        <PersonalAgentEmptyCard
          t={t}
          colors={colors}
          onOpenStudio={canOpenStudio ? () => {
            close();
            openScreen({ screenId: "manager", params: { tab: "roles", create: "personal" } });
          } : undefined}
        />
      ) : (
        <>
          <TextInput
            value={query}
            onChangeText={(value) => setFilter({ prompt, value })}
            placeholder={t("composerAgent.search")}
            placeholderTextColor={colors.foregroundMuted}
            onSubmitEditing={() => { if (visible[0]) select(visible[0].name, false); }}
            style={{
              paddingHorizontal: 10, paddingVertical: 7, borderRadius: 7, borderWidth: 1,
              borderColor: colors.border, backgroundColor: colors.surface1, color: colors.foreground,
            }}
          />
          {visible.length ? (
            <PersonalAgentOptionList profiles={visible} onSelect={select} colors={colors} t={t} />
          ) : (
            <Text style={{ color: colors.foregroundMuted }}>{t("composerAgent.noMatchHint", { query })}</Text>
          )}
          <Text style={{ fontSize: 11, color: colors.foregroundMuted }}>{t("composerAgent.footer")}</Text>
        </>
      )}
    </View>
  );
}

type Notice = { show(message: string): void };
type Layout = { open(input: { panelId: "paseo/agent"; params: { agentId: string } }): unknown };
type SlashContext = (PluginAgentCommandContext | PluginWorkspaceCommandContext) & {
  args: string;
  workspaceLayout?: Layout;
  toast?: Notice;
  composers?: (selector: { agentId: string }) => readonly RuntimeComposerHandle[];
};

function createPersonalAgentComposerPill(
  client: PluginClientContext,
  canOpenStudio: boolean,
  notices: Map<string, Notice>,
) {
  const ManualPopover = (props: RuntimeComposerPillPopoverProps) => (
    <PersonalAgentPopover {...props} canOpenStudio={canOpenStudio} automatic={false} />
  );
  const AutoPopover = (props: RuntimeComposerPillPopoverProps) => (
    <PersonalAgentPopover {...props} canOpenStudio={canOpenStudio} automatic />
  );
  return function PersonalAgentComposerPill(props: RuntimeComposerPillItemProps) {
    const t = createComposerAgentTranslator(client.i18n?.locale);
    const colors = props.theme?.colors ?? COMPOSER_FALLBACK_COLORS;
    const composer = useOptionalAgentComposer(props.agentId);
    const trigger = Boolean(composer && findActiveAmpersandTrigger(composer.prompt));
    const opened = useRef<string | null>(null);
    const toast = useToast();
    const openPopoverFn = props.openPopover;

    useEffect(() => {
      notices.set(props.agentId, toast);
      if (!trigger) opened.current = null;
      else if (opened.current !== props.agentId) {
        opened.current = props.agentId;
        openPopoverFn(AutoPopover);
      }
      return () => { if (notices.get(props.agentId) === toast) notices.delete(props.agentId); };
    }, [trigger, openPopoverFn, props.agentId, toast]);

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

async function openChild(ctx: SlashContext, client: ExtendedPluginClientContext, agentId: string) {
  try {
    const layout = typeof ctx.workspaceLayout?.open === "function"
      ? ctx.workspaceLayout
      : client.workspaceLayout?.(ctx.workspace.id);
    if (typeof layout?.open !== "function") return false;
    const result = await layout.open({ panelId: "paseo/agent", params: { agentId } });
    return result !== false && result !== null;
  } catch {
    return false;
  }
}

async function runPersonalAgentSlashCommand(
  ctx: SlashContext,
  client: ExtendedPluginClientContext,
  canOpenStudio: boolean,
  notices: Map<string, Notice>,
): Promise<void> {
  const t = createComposerAgentTranslator(client.i18n?.locale);
  const parentAgentId = ctx.context === "agent" ? ctx.agent.id : undefined;
  const command = parentAgentId ? "agent" : "agent-new";
  const empty = t(canOpenStudio ? "composerAgent.emptyHint" : "composerAgent.managedHint");
  const parsed = parseSlashAgentCommand(ctx.args);
  if (!parsed.ok) {
    const listed = await ctx.rpc(personalAgentsListRpc, {});
    if (!listed.profiles.length) throw new Error(empty);
    const agents = listed.profiles.map((p) => `&${p.name} (${p.id})`).join(", ");
    throw new Error(t("composerAgent.slashUsageError", { agents, command }));
  }

  const res = await ctx.rpc(personalAgentInvokeRpc, {
    workspaceId: ctx.workspace.id,
    ...(parentAgentId ? { parentAgentId } : {}),
    profileId: parsed.target,
    task: parsed.task,
    mode: parentAgentId ? parsed.mode : "standalone",
    includeRecentContext: Boolean(parentAgentId && parsed.includeRecentContext),
  });
  if (!res.ok) {
    if (res.code === "NO_PERSONAL_AGENTS") throw new Error(empty);
    if (res.code === "PROFILE_NOT_FOUND") {
      const agents = (res.availableProfiles ?? []).map((p) => `&${p.name} (${p.id})`).join(", ");
      throw new Error(t("composerAgent.profileNotFoundError", { target: parsed.target, agents }));
    }
    throw new Error(res.message);
  }
  const standalone = res.mode === "standalone";
  if (standalone && await openChild(ctx, client, res.childAgentId)) return;
  const message = t(standalone ? "composerAgent.standaloneToast" : "composerAgent.delegatedToast", {
    name: res.profileName,
  });
  const notice = ctx.toast ?? client.toast ?? notices.get(parentAgentId ?? "") ?? notices.values().next().value;
  if (notice) notice.show(message);
  else if (typeof globalThis.alert === "function") globalThis.alert(message);
}

export function registerPersonalAgentComposer(
  client: PluginClientContext,
  options?: { canOpenStudio?: boolean },
): Array<() => void> {
  const canOpenStudio = options?.canOpenStudio ?? true;
  const notices = new Map<string, Notice>();
  const PillComponent = createPersonalAgentComposerPill(client, canOpenStudio, notices);
  const submit = async (ctx: SlashContext) => {
    const composer = ctx.context === "agent" ? ctx.composers?.({ agentId: ctx.agent.id })[0] : undefined;
    const original = composer?.prompt;
    try {
      await runPersonalAgentSlashCommand(ctx, client, canOpenStudio, notices);
    } catch (err) {
      if (composer && original && !composer.prompt) composer.setPrompt(original);
      throw err;
    }
  };
  const cleanups: Array<() => void> = [];
  if (typeof client.addSlashCommand === "function") {
    cleanups.push(
      client.addSlashCommand({
        name: "agent",
        context: "agent",
        description: composerAgentMessages.message("composerAgent.slashDescription"),
        argumentHint: composerAgentMessages.message("composerAgent.slashArgHint"),
        onSubmit: submit,
      }),
      client.addSlashCommand({
        name: "agent-new",
        context: "workspace",
        description: composerAgentMessages.message("composerAgent.newDescription"),
        argumentHint: composerAgentMessages.message("composerAgent.newArgHint"),
        onSubmit: submit,
      }),
    );
  }
  const extended = client as ExtendedPluginClientContext;
  if (typeof extended.addComposerPillItem === "function") {
    cleanups.push(
      extended.addComposerPillItem({
        id: "personal-agent",
        title: composerAgentMessages.message("composerAgent.pillTitle"),
        Component: PillComponent,
      }),
    );
  }
  return cleanups;
}
