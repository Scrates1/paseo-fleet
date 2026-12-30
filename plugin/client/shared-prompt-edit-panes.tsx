import type { PluginTheme } from "@getpaseo/plugin";
import { TextInput } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import {
  REDACTED_RELEASE_ROOT,
  SHARED_PROMPT_END,
  SHARED_PROMPT_START,
  type SharedPromptPreviewResult,
} from "../shared/contracts.ts";
import type { TranslateFn } from "./i18n-resources.ts";
import { formatBytes } from "./kit-model.ts";
import { ActionButton, NO_FOCUS_RING_STYLE, SectionHeader } from "./ui-primitives.tsx";

export {
  SharedPromptLeaveAndRemoteBanner,
  SharedPromptStatusBanners,
} from "./shared-prompt-banners.tsx";

const MAX_COLLAPSED_SKILL_CHIPS = 5;

function PromptVariableChip(props: {
  label: string;
  disabled: boolean;
  colors: PluginTheme["colors"];
  onPress: () => void;
}) {
  const { label, disabled, colors, onPress } = props;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={(state: { pressed: boolean; hovered?: boolean }) => ({
        paddingHorizontal: 8,
        paddingVertical: 4,
        borderRadius: 6,
        backgroundColor: state.hovered && !disabled ? colors.surface1 : colors.surface0,
        borderWidth: 1,
        borderColor: state.hovered && !disabled ? colors.accent : colors.border,
        opacity: disabled ? 0.45 : state.pressed ? 0.78 : 1,
        ...NO_FOCUS_RING_STYLE,
      })}
    >
      <Text
        style={{
          fontFamily: "monospace",
          fontSize: 11,
          lineHeight: 15,
          color: colors.foreground,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

export function SharedPromptEditorCard(props: {
  t: TranslateFn;
  colors: PluginTheme["colors"];
  compact: boolean;
  writable: boolean;
  busy: boolean;
  draftText: string;
  baselineText: string;
  activeSkillNames: readonly string[];
  showAllSkillVars: boolean;
  isFocused: boolean;
  lineCount: number;
  utf8Bytes: number;
  errorMessage: string | null;
  onChangeDraft: (next: string) => void;
  onFocusChange: (focused: boolean) => void;
  onSelectionChange: (sel: { start: number; end: number }) => void;
  onInsertVariable: (token: string) => void;
  onToggleShowAllSkillVars: () => void;
  onClearDraft: () => void;
}) {
  const {
    t,
    colors,
    compact,
    writable,
    busy,
    draftText,
    baselineText,
    activeSkillNames,
    showAllSkillVars,
    isFocused,
    lineCount,
    utf8Bytes,
    errorMessage,
    onChangeDraft,
    onFocusChange,
    onSelectionChange,
    onInsertVariable,
    onToggleShowAllSkillVars,
    onClearDraft,
  } = props;
  const visibleSkills = showAllSkillVars
    ? activeSkillNames
    : activeSkillNames.slice(0, MAX_COLLAPSED_SKILL_CHIPS);
  const hiddenCount = Math.max(0, activeSkillNames.length - MAX_COLLAPSED_SKILL_CHIPS);
  const statsText = `${t("skills.lineCount", { count: lineCount })}${t("common.dotSeparator")}${formatBytes(utf8Bytes)} / 32 KB`;
  const borderColor = errorMessage
    ? colors.statusDanger
    : isFocused && writable
      ? colors.accent
      : colors.border;

  return (
    <View style={{ gap: 6 }}>
      <SectionHeader
        title={t("sharedPrompt.editorSectionTitle")}
        right={
          <Text style={{ fontSize: 12, lineHeight: 16, color: colors.foregroundMuted }}>
            {statsText}
          </Text>
        }
        colors={colors}
      />

      <View
        style={{
          borderRadius: 10,
          backgroundColor: colors.surface1,
          borderWidth: 1,
          borderColor,
          overflow: "hidden",
        }}
      >
        {writable ? (
          <View
            style={{
              paddingHorizontal: 12,
              paddingVertical: 8,
              backgroundColor: colors.surface2,
              borderBottomWidth: 1,
              borderBottomColor: colors.border,
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 8,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 6,
                flex: 1,
              }}
            >
              <Text style={{ fontSize: 11, lineHeight: 16, color: colors.foregroundMuted }}>
                {t("sharedPrompt.insertVarLabel")}
              </Text>
              <PromptVariableChip
                label="+ {{SKILLS_DIR}}"
                disabled={busy}
                colors={colors}
                onPress={() => onInsertVariable("{{SKILLS_DIR}}")}
              />
              {visibleSkills.map((skillName) => (
                <PromptVariableChip
                  key={skillName}
                  label={`+ {{SKILL_PATH:${skillName}}}`}
                  disabled={busy}
                  colors={colors}
                  onPress={() => onInsertVariable(`{{SKILL_PATH:${skillName}}}`)}
                />
              ))}
              {hiddenCount > 0 ? (
                <ActionButton
                  label={
                    showAllSkillVars
                      ? t("sharedPrompt.collapseSkillVars")
                      : t("sharedPrompt.showAllSkillVars", { count: hiddenCount })
                  }
                  variant="ghost"
                  size="sm"
                  onPress={onToggleShowAllSkillVars}
                  colors={colors}
                />
              ) : null}
            </View>

            <ActionButton
              label={t("sharedPrompt.clearCustomBtn")}
              variant="ghost"
              size="sm"
              disabled={busy || draftText.length === 0}
              onPress={onClearDraft}
              colors={colors}
            />
          </View>
        ) : null}

        <View style={{ padding: 14 }}>
          {writable ? (
            <TextInput
              value={draftText}
              onChangeText={onChangeDraft}
              onFocus={() => onFocusChange(true)}
              onBlur={() => onFocusChange(false)}
              onSelectionChange={(e: {
                nativeEvent?: { selection?: { start: number; end: number } };
              }) => {
                const sel = e?.nativeEvent?.selection;
                if (sel && typeof sel.start === "number" && typeof sel.end === "number") {
                  onSelectionChange(sel);
                }
              }}
              editable={!busy}
              multiline
              textAlignVertical="top"
              autoCapitalize="none"
              autoCorrect={false}
              placeholder={t("sharedPrompt.editorPlaceholder", {
                skillsDirVar: "{{SKILLS_DIR}}",
                skillPathVar: "{{SKILL_PATH:<skill>}}",
              })}
              placeholderTextColor={colors.foregroundMuted}
              style={{
                fontSize: 13,
                lineHeight: 20,
                color: colors.foreground,
                minHeight: compact ? 140 : 188,
                ...NO_FOCUS_RING_STYLE,
              }}
            />
          ) : baselineText.trim() ? (
            <Text
              selectable
              style={{
                fontSize: 13,
                lineHeight: 20,
                color: colors.foreground,
                minHeight: compact ? 72 : 96,
              }}
            >
              {baselineText}
            </Text>
          ) : (
            <Text
              style={{
                fontSize: 13,
                lineHeight: 20,
                color: colors.foregroundMuted,
                minHeight: 44,
              }}
            >
              {t("sharedPrompt.readOnlyEmptyText")}
            </Text>
          )}
        </View>
      </View>

      {errorMessage ? (
        <Text
          style={{
            fontSize: 12,
            lineHeight: 18,
            color: colors.statusDanger,
            paddingHorizontal: 2,
          }}
        >
          {errorMessage}
        </Text>
      ) : null}
    </View>
  );
}

export function SharedPromptPreviewCard(props: {
  t: TranslateFn;
  colors: PluginTheme["colors"];
  preview: SharedPromptPreviewResult;
  previewMetaText: string;
  copiedPreview: boolean;
  onCopyFullPreview: () => void;
}) {
  const { t, colors, preview, previewMetaText, copiedPreview, onCopyFullPreview } = props;
  const monoMuted = {
    fontFamily: "monospace",
    fontSize: 12,
    lineHeight: 19,
    color: colors.foregroundMuted,
  } as const;
  const monoPrimary = {
    fontFamily: "monospace",
    fontSize: 12,
    lineHeight: 19,
    color: colors.foreground,
  } as const;

  return (
    <View style={{ gap: 6 }}>
      <SectionHeader
        title={t("sharedPrompt.previewSectionTitle")}
        right={
          <Text style={{ fontSize: 12, lineHeight: 16, color: colors.foregroundMuted }}>
            {previewMetaText}
          </Text>
        }
        colors={colors}
      />

      <View
        style={{
          borderRadius: 10,
          backgroundColor: colors.surface1,
          borderWidth: 1,
          borderColor: colors.border,
          overflow: "hidden",
        }}
      >
        <View
          style={{
            paddingHorizontal: 12,
            paddingVertical: 8,
            backgroundColor: colors.surface2,
            borderBottomWidth: 1,
            borderBottomColor: colors.border,
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 8,
          }}
        >
          <Text
            style={{
              fontFamily: "monospace",
              fontSize: 12,
              lineHeight: 16,
              fontWeight: "600",
              color: colors.foregroundMuted,
            }}
          >
            daemon.appendSystemPrompt
          </Text>
          <ActionButton
            label={
              copiedPreview
                ? t("sharedPrompt.copiedBtn")
                : t("sharedPrompt.copyFullPreviewBtn")
            }
            variant="secondary"
            size="sm"
            onPress={onCopyFullPreview}
            colors={colors}
          />
        </View>

        <View style={{ padding: 14, gap: 2 }}>
          <Text selectable style={monoMuted}>
            {SHARED_PROMPT_START}
          </Text>
          {preview.customSegment ? (
            <Text selectable style={monoPrimary}>
              {preview.customSegment}
            </Text>
          ) : null}
          {preview.skillsSegment ? (
            <Text selectable style={monoMuted}>
              {preview.skillsSegment}
            </Text>
          ) : null}
          {preview.agentsSegment ? (
            <Text selectable style={monoMuted}>
              {preview.agentsSegment}
            </Text>
          ) : null}
          <Text selectable style={monoMuted}>
            {SHARED_PROMPT_END}
          </Text>
        </View>
      </View>

      <Text
        style={{
          fontSize: 11,
          lineHeight: 16,
          color: colors.foregroundMuted,
          paddingHorizontal: 2,
        }}
      >
        {t("sharedPrompt.previewFootnote", { root: REDACTED_RELEASE_ROOT })}
      </Text>
    </View>
  );
}
