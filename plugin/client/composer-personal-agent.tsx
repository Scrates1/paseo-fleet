import React, { type ComponentType, useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import * as pluginClient from "@getpaseo/plugin/client";
import type {
  PluginAgentCommandContext,
  PluginClientContext,
  PluginHostProps,
  PluginOpenScreenInput,
} from "@getpaseo/plugin/client";
import type { PluginText, PluginTheme } from "@getpaseo/plugin";
import * as pluginUi from "@getpaseo/plugin/client/ui";
import { Icon, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import {
  parseSlashAgentCommand,
  personalAgentInvokeRpc,
  personalAgentsListRpc,
  type PersonalAgentInvokeMode,
  type PersonalAgentSummary,
} from "../shared/contracts-invoke.ts";
import { createStaticTranslator, messages, useFleetTranslation, type TranslateFn } from "./i18n.ts";
import { FALLBACK_COLORS } from "./ui-primitives.tsx";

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
}

interface ExtendedPluginClientContext extends PluginClientContext {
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

function matchDraftMention(
  draft: string,
  profiles: readonly PersonalAgentSummary[],
): { profileId: string; remainingTask: string } | null {
  const trimmed = draft.trim();
  if (!trimmed.startsWith("@")) return null;
  const parsed = parseSlashAgentCommand(trimmed);
  if (!parsed.ok) return null;
  const lower = parsed.target.toLowerCase();
  const hit =
    profiles.find((p) => p.id.toLowerCase() === lower) ??
    profiles.find((p) => p.name.toLowerCase() === lower) ??
    profiles.find(
      (p) => p.id.toLowerCase().startsWith(lower) || p.name.toLowerCase().startsWith(lower),
    );
  return hit ? { profileId: hit.id, remainingTask: parsed.task } : null;
}

function PersonalAgentOptionList({
  profiles,
  selectedId,
  onSelect,
  colors,
}: {
  profiles: readonly PersonalAgentSummary[];
  selectedId: string;
  onSelect: (id: string) => void;
  colors: PluginTheme["colors"];
}) {
  return (
    <ScrollView style={{ maxHeight: 190 }}>
      <View style={{ gap: 6 }}>
        {profiles.map((p) => {
          const active = p.id === selectedId;
          const runtimeMeta = [p.provider, p.model, p.thinkingOptionId].filter(Boolean).join(" · ");
          return (
            <Pressable
              key={p.id}
              accessibilityRole="button"
              accessibilityLabel={`@${p.name}`}
              onPress={() => onSelect(p.id)}
              style={{
                paddingHorizontal: 10,
                paddingVertical: 8,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: active ? colors.accent : colors.border,
                backgroundColor: active ? colors.surface2 : colors.surface1,
                gap: 2,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <Text style={{ fontSize: 13, fontWeight: "600", color: colors.foreground }} numberOfLines={1}>
                  @{p.name}
                </Text>
                <Text style={{ fontSize: 11, color: colors.foregroundMuted }} numberOfLines={1}>
                  {runtimeMeta}
                </Text>
              </View>
              <Text style={{ fontSize: 11, lineHeight: 15, color: colors.foregroundMuted }} numberOfLines={1}>
                {summarizeSystemPrompt(p.systemPrompt)}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </ScrollView>
  );
}

function PersonalAgentEmptyCard({
  t,
  colors,
  onOpenStudio,
}: {
  t: TranslateFn;
  colors: PluginTheme["colors"];
  onOpenStudio: () => void;
}) {
  return (
    <View style={{ gap: 10, paddingVertical: 4 }}>
      <Text style={{ fontSize: 12, lineHeight: 18, color: colors.foregroundMuted }}>
        {t("composerAgent.emptyHint")}
      </Text>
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
    </View>
  );
}

function PersonalAgentPopover({
  workspaceId,
  agentId,
  theme,
  close,
  openScreen,
}: RuntimeComposerPillPopoverProps) {
  const colors = theme?.colors ?? FALLBACK_COLORS;
  const { t } = useFleetTranslation();
  const toast = useToast();
  const listAgents = pluginClient.useRpc(personalAgentsListRpc);
  const invokeAgent = pluginClient.useRpc(personalAgentInvokeRpc);
  const composer = useOptionalAgentComposer(agentId);

  const [profiles, setProfiles] = useState<PersonalAgentSummary[] | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [task, setTask] = useState("");
  const [consumedDraft, setConsumedDraft] = useState(false);
  const [includeContext, setIncludeContext] = useState(true);
  const [busyMode, setBusyMode] = useState<PersonalAgentInvokeMode | null>(null);

  useEffect(() => {
    let alive = true;
    const draft = composer?.prompt?.trim() ?? "";
    void listAgents({})
      .then((res) => {
        if (!alive) return;
        const next = res.profiles ?? [];
        setProfiles(next);
        const mention = matchDraftMention(draft, next);
        if (mention) {
          setSelectedId(mention.profileId);
          setTask(mention.remainingTask);
          setConsumedDraft(true);
        } else {
          if (next[0]) setSelectedId(next[0].id);
          if (draft && !draft.startsWith("/")) {
            setTask(draft);
            setConsumedDraft(true);
          }
        }
      })
      .catch(() => {
        if (alive) setProfiles([]);
      });
    return () => {
      alive = false;
    };
  }, [agentId, composer, listAgents]);

  const selected = profiles?.find((p) => p.id === selectedId) ?? profiles?.[0] ?? null;
  const canSubmit = Boolean(selected && task.trim() && !busyMode);

  const submit = async (mode: PersonalAgentInvokeMode) => {
    if (!selected || !task.trim() || busyMode) return;
    setBusyMode(mode);
    try {
      const res = await invokeAgent({
        workspaceId,
        parentAgentId: agentId,
        profileId: selected.id,
        task: task.trim(),
        mode,
        includeRecentContext: mode === "delegate" ? includeContext : false,
      });
      if (!res.ok) {
        toast.error(res.message);
        setBusyMode(null);
        return;
      }
      if (consumedDraft && composer) {
        composer.setPrompt("");
      }
      toast.show(
        mode === "delegate"
          ? t("composerAgent.delegatedToast", { name: res.profileName })
          : t("composerAgent.standaloneToast", { name: res.profileName }),
        { variant: "success" },
      );
      close();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
      setBusyMode(null);
    }
  };

  return (
    <View style={{ width: 340, maxWidth: "100%", padding: 14, gap: 10 }}>
      <View style={{ gap: 2 }}>
        <Text style={{ fontSize: 14, fontWeight: "700", color: colors.foreground }}>
          {t("composerAgent.popoverTitle")}
        </Text>
        <Text style={{ fontSize: 11, lineHeight: 16, color: colors.foregroundMuted }}>
          {t("composerAgent.popoverSubtitle")}
        </Text>
      </View>

      {profiles === null ? (
        <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>{t("composerAgent.loading")}</Text>
      ) : profiles.length === 0 ? (
        <PersonalAgentEmptyCard
          t={t}
          colors={colors}
          onOpenStudio={() => {
            close();
            openScreen({ screenId: "manager", params: { tab: "roles" } });
          }}
        />
      ) : (
        <>
          <PersonalAgentOptionList
            profiles={profiles}
            selectedId={selected?.id ?? ""}
            onSelect={setSelectedId}
            colors={colors}
          />
          <TextInput
            value={task}
            onChangeText={(next) => {
              setTask(next);
              setConsumedDraft(false);
            }}
            multiline
            placeholder={t("composerAgent.taskPlaceholder", { name: selected?.name ?? "Agent" })}
            placeholderTextColor={colors.foregroundMuted}
            style={{
              minHeight: 68,
              maxHeight: 132,
              paddingHorizontal: 10,
              paddingVertical: 8,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: colors.surface1,
              color: colors.foreground,
              fontSize: 13,
              textAlignVertical: "top",
            }}
          />
          <Pressable
            accessibilityRole="checkbox"
            accessibilityState={{ checked: includeContext }}
            accessibilityLabel={t("composerAgent.contextToggleA11y")}
            onPress={() => setIncludeContext((prev) => !prev)}
            style={{ flexDirection: "row", alignItems: "center", gap: 7 }}
          >
            <Icon
              name={includeContext ? "CheckSquare" : "Square"}
              size={15}
              color={includeContext ? colors.accent : colors.foregroundMuted}
            />
            <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>
              {t("composerAgent.contextToggle")}
            </Text>
          </Pressable>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 8 }}>
            <Pressable
              accessibilityRole="button"
              disabled={!canSubmit}
              onPress={() => void submit("standalone")}
              style={{
                paddingHorizontal: 10,
                paddingVertical: 7,
                borderRadius: 7,
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: colors.surface1,
                opacity: canSubmit ? 1 : 0.45,
              }}
            >
              <Text style={{ fontSize: 12, fontWeight: "600", color: colors.foreground }}>
                {t("composerAgent.standaloneBtn")}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={!canSubmit}
              onPress={() => void submit("delegate")}
              style={{
                paddingHorizontal: 12,
                paddingVertical: 7,
                borderRadius: 7,
                backgroundColor: colors.accent,
                opacity: canSubmit ? 1 : 0.45,
              }}
            >
              <Text style={{ fontSize: 12, fontWeight: "600", color: colors.accentForeground }}>
                {busyMode ? t("composerAgent.delegatingBtn") : t("composerAgent.delegateBtn")}
              </Text>
            </Pressable>
          </View>
        </>
      )}
    </View>
  );
}

function PersonalAgentComposerPill(props: RuntimeComposerPillItemProps) {
  const { t } = useFleetTranslation();
  const colors = props.theme?.colors ?? FALLBACK_COLORS;
  const open = () => props.openPopover(PersonalAgentPopover);
  if (NativeComposerPill) {
    return (
      <NativeComposerPill
        icon="AtSign"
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
}

async function runPersonalAgentSlashCommand(
  ctx: PluginAgentCommandContext & { args: string },
  locale?: string,
): Promise<void> {
  const t = createStaticTranslator(locale);
  const parsed = parseSlashAgentCommand(ctx.args);
  if (!parsed.ok) {
    const listed = await ctx.rpc(personalAgentsListRpc, {});
    if (listed.profiles.length === 0) {
      throw new Error(t("composerAgent.slashNoAgentsError"));
    }
    const agents = listed.profiles.map((p) => `@${p.id} (${p.name})`).join(", ");
    throw new Error(t("composerAgent.slashUsageError", { agents }));
  }

  const res = await ctx.rpc(personalAgentInvokeRpc, {
    workspaceId: ctx.workspace.id,
    parentAgentId: ctx.agent.id,
    profileId: parsed.target,
    task: parsed.task,
    mode: parsed.mode,
    includeRecentContext: parsed.includeRecentContext,
  });

  if (!res.ok) {
    if (res.code === "NO_PERSONAL_AGENTS") {
      throw new Error(t("composerAgent.slashNoAgentsError"));
    }
    if (res.code === "PROFILE_NOT_FOUND") {
      const agents = (res.availableProfiles ?? []).map((p) => `@${p.id} (${p.name})`).join(", ");
      throw new Error(t("composerAgent.profileNotFoundError", { target: parsed.target, agents }));
    }
    throw new Error(res.message);
  }
}

export function registerPersonalAgentComposer(client: PluginClientContext): Array<() => void> {
  const cleanups: Array<() => void> = [];
  if (typeof client.addSlashCommand === "function") {
    cleanups.push(
      client.addSlashCommand({
        name: "agent",
        context: "agent",
        description: messages.message("composerAgent.slashDescription"),
        argumentHint: messages.message("composerAgent.slashArgHint"),
        onSubmit: (ctx) => runPersonalAgentSlashCommand(ctx, client.i18n?.locale),
      }),
    );
  }
  const extended = client as ExtendedPluginClientContext;
  if (typeof extended.addComposerPillItem === "function") {
    cleanups.push(
      extended.addComposerPillItem({
        id: "personal-agent",
        title: messages.message("composerAgent.pillTitle"),
        Component: PersonalAgentComposerPill,
      }),
    );
  }
  return cleanups;
}
