import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import {
  buildSharedPromptPreview,
  countActivePersonalAgents,
  extractReferencedSkillNames,
  resolveBundlePromptLocale,
  type HubKitGetOutput,
} from "../shared/contracts.ts";
import type { TranslateFn } from "./i18n-resources.ts";
import type { KitProfile } from "./kit-model.ts";
import {
  ActionButton,
  HairlineList,
  NO_FOCUS_RING_STYLE,
  QuietTag,
  type QuietTagTone,
} from "./ui-primitives.tsx";

export interface SharedPromptTagSpec {
  text: string;
  tone: QuietTagTone;
}

export interface SharedPromptCardModel {
  isDroppedWarning: boolean;
  tags: SharedPromptTagSpec[];
  summaryText: string;
  metaText: string;
  copyLabel: string;
  openLabel: string;
  droppedSkills: string[];
}

export function summarizeSharedPrompt(raw: string): string {
  const lines = raw
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  return lines.join(" · ");
}

export function formatSharedPromptMetaSummary(
  skillCount: number,
  personalAgentCount: number,
  enablePaseoTools: boolean,
  t: TranslateFn,
): string {
  const skillsPart = t("sharedPrompt.metaSkillsOnly", { count: skillCount });
  if (!enablePaseoTools || personalAgentCount <= 0) {
    return t("sharedPrompt.metaPrefix", { summary: skillsPart });
  }
  const agentsPart = t("sharedPrompt.metaAgentsPart", { count: personalAgentCount });
  return t("sharedPrompt.metaPrefix", {
    summary: `${skillsPart}${t("common.dotSeparator")}${agentsPart}`,
  });
}

export function findDroppedUpstreamPromptSkills(kit: HubKitGetOutput | null): string[] {
  if (!kit?.upstreamAppendSystemPrompt) return [];
  const activeSet = new Set((kit.skills ?? []).map((s) => s.name));
  return extractReferencedSkillNames(kit.upstreamAppendSystemPrompt).filter(
    (name) => !activeSet.has(name),
  );
}

export function resolveSharedPromptCopyPayload(
  kit: HubKitGetOutput | null,
  activeProfiles: readonly KitProfile[],
): { text: string; isPreview: boolean } {
  if (kit?.appendSystemPrompt && kit.appendSystemPrompt.trim()) {
    return { text: kit.appendSystemPrompt, isPreview: false };
  }
  const activeSkillNames = (kit?.skills ?? []).map((s) => s.name);
  const promptLocale = resolveBundlePromptLocale({
    extendsLocale: kit?.extends?.locale,
    requestedLocale: kit?.promptLocale,
    customPrompt: undefined,
    profiles: activeProfiles,
  });
  const preview = buildSharedPromptPreview({
    customPrompt: undefined,
    activeSkillNames,
    profiles: activeProfiles,
    enablePaseoTools: kit?.enablePaseoTools ?? true,
    promptLocale,
  });
  return { text: preview.managedBlock, isPreview: true };
}

export function deriveSharedPromptCardModel(
  kit: HubKitGetOutput | null,
  activeProfiles: readonly KitProfile[],
  writable: boolean,
  copied: boolean,
  t: TranslateFn,
): SharedPromptCardModel {
  const hasUpstream = Boolean(kit?.extends || kit?.upstream);
  const promptText = kit?.appendSystemPrompt?.trim() || "";
  const isDroppedWarning =
    !promptText && kit?.upstream?.warningCode === "UPSTREAM_PROMPT_DROPPED_SKILL_DISABLED";
  const droppedSkills = isDroppedWarning ? findDroppedUpstreamPromptSkills(kit) : [];
  const tags: SharedPromptTagSpec[] = [];

  if (isDroppedWarning) {
    tags.push({ text: t("sharedPrompt.badgeSkillDisabled"), tone: "warning" });
  } else if (promptText) {
    const origin = kit?.appendSystemPromptOrigin;
    if (origin === "upstream") {
      tags.push({ text: t("sharedPrompt.badgeInherited"), tone: "neutral" });
    } else if (origin === "override") {
      tags.push({ text: t("sharedPrompt.badgeOverride"), tone: "accent" });
    } else if (origin === "private" && hasUpstream) {
      tags.push({ text: t("sharedPrompt.badgePrivate"), tone: "outlined" });
    }
  } else {
    tags.push({ text: t("sharedPrompt.badgeAutoOnly"), tone: "neutral" });
  }

  if (!writable) {
    tags.push({ text: t("common.readOnly"), tone: "neutral" });
  }

  const summaryText = isDroppedWarning
    ? droppedSkills.length > 0
      ? t("sharedPrompt.summaryDroppedWithSkills", { skills: droppedSkills.join(", ") })
      : t("sharedPrompt.summaryDroppedFallback")
    : promptText
      ? summarizeSharedPrompt(promptText)
      : t("sharedPrompt.summaryAutoOnly");

  const skillCount = (kit?.skills ?? []).length;
  const enablePaseoTools = kit?.enablePaseoTools ?? true;
  const personalAgentCount = countActivePersonalAgents(activeProfiles);
  const metaText = formatSharedPromptMetaSummary(
    skillCount,
    personalAgentCount,
    enablePaseoTools,
    t,
  );

  const copyLabel = copied
    ? t("sharedPrompt.copiedBtn")
    : promptText
      ? t("common.copy")
      : t("sharedPrompt.copyPreviewBtn");
  const openLabel = !writable
    ? t("common.view")
    : isDroppedWarning
      ? t("sharedPrompt.handleAction")
      : t("common.edit");

  return {
    isDroppedWarning,
    tags,
    summaryText,
    metaText,
    copyLabel,
    openLabel,
    droppedSkills,
  };
}

export interface SharedPromptSectionProps {
  kit: HubKitGetOutput | null;
  activeProfiles: readonly KitProfile[];
  writable: boolean;
  busy: boolean;
  copied: boolean;
  compact: boolean;
  colors: PluginTheme["colors"];
  t: TranslateFn;
  onOpenSharedPrompt: () => void;
  onCopySharedPrompt: () => void;
}

/** Stateless Shared System Prompt summary card mounted above PersonalAgentsSection (0 hooks). */
export function SharedPromptSection(props: SharedPromptSectionProps) {
  const {
    kit,
    activeProfiles,
    writable,
    busy,
    copied,
    compact,
    colors,
    t,
    onOpenSharedPrompt,
    onCopySharedPrompt,
  } = props;
  const model = deriveSharedPromptCardModel(kit, activeProfiles, writable, copied, t);

  return (
    <View style={{ gap: 10 }}>
      <View style={{ gap: 2 }}>
        <Text style={{ fontSize: 16, lineHeight: 22, fontWeight: "600", color: colors.foreground }}>
          {t("sharedPrompt.sectionTitle")}
        </Text>
        <Text style={{ fontSize: 12, lineHeight: 17, color: colors.foregroundMuted }}>
          {t("sharedPrompt.sectionSubtitle")}
        </Text>
      </View>

      <HairlineList colors={colors}>
        <View
          style={{
            backgroundColor: colors.surface1,
            paddingHorizontal: compact ? 12 : 16,
            paddingVertical: 12,
            minHeight: 56,
            flexDirection: compact ? "column" : "row",
            alignItems: compact ? "stretch" : "center",
            justifyContent: "space-between",
            gap: compact ? 10 : 12,
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("sharedPrompt.openCardA11y")}
            disabled={busy || !kit}
            onPress={onOpenSharedPrompt}
            style={(state: { pressed: boolean; hovered?: boolean }) => ({
              flex: compact ? undefined : 1,
              minWidth: 0,
              borderRadius: 6,
              paddingHorizontal: 4,
              paddingVertical: 2,
              marginHorizontal: -4,
              backgroundColor: state.hovered && !busy && kit ? colors.surface2 : "transparent",
              opacity: busy || !kit ? 0.55 : state.pressed ? 0.82 : 1,
              flexDirection: compact ? "column" : "row",
              alignItems: compact ? "stretch" : "center",
              justifyContent: "space-between",
              gap: compact ? 8 : 12,
              ...NO_FOCUS_RING_STYLE,
            })}
          >
            <View style={{ flex: compact ? undefined : 1, minWidth: 0, gap: 3 }}>
              <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                {model.isDroppedWarning ? (
                  <View
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: 999,
                      backgroundColor: colors.statusWarning,
                    }}
                  />
                ) : null}
                <Text
                  numberOfLines={1}
                  style={{
                    fontSize: 14,
                    lineHeight: 20,
                    fontWeight: "600",
                    color: colors.foreground,
                    flexShrink: 1,
                  }}
                >
                  {t("sharedPrompt.cardTitle")}
                </Text>
                {model.tags.map((tag, idx) => (
                  <QuietTag key={`${tag.text}-${idx}`} text={tag.text} tone={tag.tone} colors={colors} />
                ))}
              </View>
              <Text
                numberOfLines={2}
                style={{
                  fontSize: 12,
                  lineHeight: 17,
                  color: model.isDroppedWarning ? colors.statusWarning : colors.foregroundMuted,
                }}
              >
                {model.summaryText}
              </Text>
            </View>

            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: compact ? "space-between" : "flex-end",
                gap: 6,
                flexShrink: 0,
              }}
            >
              <Text style={{ fontSize: 12, lineHeight: 16, color: colors.foregroundMuted }}>
                {model.metaText}
              </Text>
              <Icon name="ChevronRight" size={14} color={colors.foregroundMuted} />
            </View>
          </Pressable>

          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "flex-end",
              gap: 6,
              flexShrink: 0,
            }}
          >
            <ActionButton
              label={model.copyLabel}
              variant="ghost"
              size="sm"
              disabled={!kit}
              onPress={onCopySharedPrompt}
              colors={colors}
            />
            <ActionButton
              label={model.openLabel}
              variant={writable ? "secondary" : "ghost"}
              size="sm"
              disabled={busy || !kit}
              onPress={onOpenSharedPrompt}
              colors={colors}
            />
          </View>
        </View>
      </HairlineList>
    </View>
  );
}
