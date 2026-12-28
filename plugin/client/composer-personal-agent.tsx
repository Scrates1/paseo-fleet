import React, { type ComponentType, useEffect, useRef, useState } from "react";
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
  COMPOSER_FALLBACK_COLORS,
  createComposerAgentTranslator,
  enComposerAgent,
  zhCNComposerAgent,
  type ComposerAgentTranslateFn,
} from "../shared/composer-agent-resources.ts";
import {
  applyAmpersandMentionReplacement,
  findActiveAmpersandTrigger,
  parseSlashAgentCommand,
  personalAgentInvokeRpc,
  personalAgentsListRpc,
  type AmpersandTriggerMatch,
  type PersonalAgentInvokeMode,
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
  focus?: () => Promise<void>;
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

function extractDraftSeed(
  draft: string,
  profiles: readonly PersonalAgentSummary[],
  trigger: AmpersandTriggerMatch | null,
): { profileId: string | null; seedTask: string; fromDraft: boolean } {
  if (trigger) {
    const before = draft.slice(0, trigger.start).trim();
    const filtered = filterProfilesByQuery(profiles, trigger.query);
    return {
      profileId: filtered[0]?.id ?? profiles[0]?.id ?? null,
      seedTask: before,
      fromDraft: Boolean(before || draft.trim()),
    };
  }
  const trimmed = draft.trim();
  if (trimmed.startsWith("&") || trimmed.startsWith("@")) {
    const parsed = parseSlashAgentCommand(trimmed);
    if (parsed.ok) {
      const lower = parsed.target.toLowerCase();
      const hit =
        profiles.find((p) => p.id.toLowerCase() === lower || p.name.toLowerCase() === lower) ??
        profiles.find(
          (p) => p.id.toLowerCase().startsWith(lower) || p.name.toLowerCase().startsWith(lower),
        );
      if (hit) return { profileId: hit.id, seedTask: parsed.task, fromDraft: true };
    }
  }
  if (trimmed && !trimmed.startsWith("/")) {
    return { profileId: profiles[0]?.id ?? null, seedTask: trimmed, fromDraft: true };
  }
  return { profileId: profiles[0]?.id ?? null, seedTask: "", fromDraft: false };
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
              accessibilityLabel={`&${p.name}`}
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
                  &{p.name}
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
  t: ComposerAgentTranslateFn;
  colors: PluginTheme["colors"];
  onOpenStudio?: () => void;
}) {
  return (
    <View style={{ gap: 10, paddingVertical: 4 }}>
      <Text style={{ fontSize: 12, lineHeight: 18, color: colors.foregroundMuted }}>
        {t("composerAgent.emptyHint")}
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

function PersonalAgentActionRow({
  t,
  colors,
  canInsert,
  canSubmit,
  busyMode,
  onInsertMention,
  onSubmitMode,
}: {
  t: ComposerAgentTranslateFn;
  colors: PluginTheme["colors"];
  canInsert: boolean;
  canSubmit: boolean;
  busyMode: PersonalAgentInvokeMode | null;
  onInsertMention: () => void;
  onSubmitMode: (mode: PersonalAgentInvokeMode) => void;
}) {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
      {canInsert ? (
        <Pressable
          accessibilityRole="button"
          onPress={onInsertMention}
          style={{
            paddingHorizontal: 9,
            paddingVertical: 7,
            borderRadius: 7,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.surface0,
          }}
        >
          <Text style={{ fontSize: 12, fontWeight: "600", color: colors.foreground }}>
            {t("composerAgent.insertMentionBtn")}
          </Text>
        </Pressable>
      ) : (
        <View />
      )}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Pressable
          accessibilityRole="button"
          disabled={!canSubmit}
          onPress={() => onSubmitMode("standalone")}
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
          onPress={() => onSubmitMode("delegate")}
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
    </View>
  );
}

function PersonalAgentPopover({
  workspaceId,
  agentId,
  theme,
  close,
  openScreen,
  canOpenStudio = true,
}: RuntimeComposerPillPopoverProps & { canOpenStudio?: boolean }) {
  const colors = theme?.colors ?? COMPOSER_FALLBACK_COLORS;
  const { t } = useComposerAgentTranslation();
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

  const livePrompt = composer?.prompt ?? "";
  const activeTrigger = findActiveAmpersandTrigger(livePrompt);

  useEffect(() => {
    let alive = true;
    void listAgents({})
      .then((res) => {
        if (!alive) return;
        const next = res.profiles ?? [];
        setProfiles(next);
        const seed = extractDraftSeed(livePrompt, next, findActiveAmpersandTrigger(livePrompt));
        if (seed.profileId) setSelectedId(seed.profileId);
        if (seed.seedTask) setTask(seed.seedTask);
        setConsumedDraft(seed.fromDraft);
      })
      .catch(() => {
        if (alive) setProfiles([]);
      });
    return () => {
      alive = false;
    };
  }, [agentId, listAgents]);

  const visibleProfiles =
    profiles && activeTrigger ? filterProfilesByQuery(profiles, activeTrigger.query) : (profiles ?? []);
  const selected =
    visibleProfiles.find((p) => p.id === selectedId) ??
    visibleProfiles[0] ??
    profiles?.find((p) => p.id === selectedId) ??
    null;
  const canSubmit = Boolean(selected && task.trim() && !busyMode);

  const insertIntoComposer = () => {
    if (!selected || !composer) return;
    const nextPrompt = applyAmpersandMentionReplacement(composer.prompt, selected.name, activeTrigger);
    composer.setPrompt(nextPrompt);
    close();
    if (typeof composer.focus === "function") {
      void composer.focus().catch(() => {
        // Ignore focus failure when tab is transitioning.
      });
    }
  };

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
      if ((consumedDraft || activeTrigger) && composer) {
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
    <View style={{ width: 352, maxWidth: "100%", padding: 14, gap: 10 }}>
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
          onOpenStudio={
            canOpenStudio
              ? () => {
                  close();
                  openScreen({ screenId: "manager", params: { tab: "roles" } });
                }
              : undefined
          }
        />
      ) : (
        <>
          {visibleProfiles.length === 0 && activeTrigger ? (
            <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>
              {t("composerAgent.noMatchHint", { query: activeTrigger.query })}
            </Text>
          ) : (
            <PersonalAgentOptionList
              profiles={visibleProfiles}
              selectedId={selected?.id ?? ""}
              onSelect={setSelectedId}
              colors={colors}
            />
          )}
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
              minHeight: 64,
              maxHeight: 128,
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
          <PersonalAgentActionRow
            t={t}
            colors={colors}
            canInsert={Boolean(selected && composer)}
            canSubmit={canSubmit}
            busyMode={busyMode}
            onInsertMention={insertIntoComposer}
            onSubmitMode={(mode) => void submit(mode)}
          />
        </>
      )}
    </View>
  );
}

function createPersonalAgentComposerPill(canOpenStudio: boolean) {
  const BoundPopover = (popoverProps: RuntimeComposerPillPopoverProps) => (
    <PersonalAgentPopover {...popoverProps} canOpenStudio={canOpenStudio} />
  );
  return function PersonalAgentComposerPill(props: RuntimeComposerPillItemProps) {
    const { t } = useComposerAgentTranslation();
    const colors = props.theme?.colors ?? COMPOSER_FALLBACK_COLORS;
    const composer = useOptionalAgentComposer(props.agentId);
    const trigger = composer ? findActiveAmpersandTrigger(composer.prompt) : null;
    const lastAutoOpenedStartRef = useRef<number | null>(null);
    const openPopoverFn = props.openPopover;

    useEffect(() => {
      if (!trigger) {
        lastAutoOpenedStartRef.current = null;
        return;
      }
      if (lastAutoOpenedStartRef.current !== trigger.start) {
        lastAutoOpenedStartRef.current = trigger.start;
        openPopoverFn(BoundPopover);
      }
    }, [trigger, openPopoverFn]);

    const open = () => openPopoverFn(BoundPopover);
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

async function runPersonalAgentSlashCommand(
  ctx: PluginAgentCommandContext & { args: string },
  locale?: string,
): Promise<void> {
  const t = createComposerAgentTranslator(locale);
  const parsed = parseSlashAgentCommand(ctx.args);
  if (!parsed.ok) {
    const listed = await ctx.rpc(personalAgentsListRpc, {});
    if (listed.profiles.length === 0) {
      throw new Error(t("composerAgent.slashNoAgentsError"));
    }
    const agents = listed.profiles.map((p) => `&${p.name} (${p.id})`).join(", ");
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
      const agents = (res.availableProfiles ?? []).map((p) => `&${p.name} (${p.id})`).join(", ");
      throw new Error(t("composerAgent.profileNotFoundError", { target: parsed.target, agents }));
    }
    throw new Error(res.message);
  }
}

export function registerPersonalAgentComposer(
  client: PluginClientContext,
  options?: { canOpenStudio?: boolean },
): Array<() => void> {
  const canOpenStudio = options?.canOpenStudio ?? true;
  const PillComponent = createPersonalAgentComposerPill(canOpenStudio);
  const cleanups: Array<() => void> = [];
  if (typeof client.addSlashCommand === "function") {
    cleanups.push(
      client.addSlashCommand({
        name: "agent",
        context: "agent",
        description: composerAgentMessages.message("composerAgent.slashDescription"),
        argumentHint: composerAgentMessages.message("composerAgent.slashArgHint"),
        onSubmit: (ctx) => runPersonalAgentSlashCommand(ctx, client.i18n?.locale),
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
