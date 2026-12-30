import { Markdown, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import type React from "react";
import { Text, View } from "react-native";
import type { TranslateFn } from "./i18n.ts";
import { createNewSkillTemplate } from "./kit-model.ts";
import type { SkillEditorInputs } from "./skill-editor-layout.tsx";
import type { SkillEditorBodyProps } from "./skill-editor-view.tsx";
import { NO_FOCUS_RING_STYLE, SectionHeader } from "./ui-primitives.tsx";

export function SkillNameField(inputs: Pick<SkillEditorInputs, "draft" | "props">) {
  const { t, skillName, setSkillName, setFormError, templateDirty, setSkillMd } = inputs.draft;
  const { colors } = inputs.props;
  return (
    <View style={{ gap: 6 }}>
      <SectionHeader
        title={t("skillEdit.slugLabel")}
        right={
          <Text style={{ fontSize: 11, color: colors.foregroundMuted }}>
            {t("skillEdit.slugFormatHint")}
          </Text>
        }
        colors={colors}
      />
      <TextInput
        value={skillName}
        onChangeText={(text: string) => {
          setSkillName(text);
          setFormError(null);
          if (!templateDirty) {
            setSkillMd(createNewSkillTemplate(text.trim() || "new-skill", t));
          }
        }}
        placeholder={t("skillEdit.slugInputPlaceholder")}
        placeholderTextColor={colors.foregroundMuted}
        autoCapitalize="none"
        autoCorrect={false}
        style={{
          fontSize: 14,
          color: colors.foreground,
          backgroundColor: colors.surface1,
          borderWidth: 1,
          borderColor: colors.border,
          borderRadius: 10,
          paddingHorizontal: 12,
          paddingVertical: 9,
          ...NO_FOCUS_RING_STYLE,
        }}
      />
    </View>
  );
}

export function SkillPreview(inputs: Pick<SkillEditorInputs, "editing" | "props" | "draft">) {
  const { parsedPreview } = inputs.editing;
  const { colors } = inputs.props;
  const { skillName, t, skillMd } = inputs.draft;
  return (
    <View style={{ gap: 10 }}>
      {parsedPreview.hasFrontmatter && (
        <View
          style={{
            paddingBottom: 10,
            borderBottomWidth: 1,
            borderBottomColor: colors.border,
            gap: 4,
          }}
        >
          <Text style={{ fontSize: 15, fontWeight: "600", color: colors.foreground }}>
            {parsedPreview.name || skillName || t("skillEdit.previewFallbackTitle")}
          </Text>
          {parsedPreview.description ? (
            <Text style={{ fontSize: 12, lineHeight: 18, color: colors.foregroundMuted }}>
              {parsedPreview.description}
            </Text>
          ) : null}
        </View>
      )}
      <Markdown>{parsedPreview.body || skillMd || t("skillEdit.emptyMarkdownPlaceholder")}</Markdown>
    </View>
  );
}

interface SkillStatsBarProps extends Pick<SkillEditorInputs, "props" | "options" | "draft"> {
  metaStatsText: string;
}

export function SkillStatsBar(inputs: SkillStatsBarProps) {
  const { colors } = inputs.props;
  const { overLimit, companionFiles } = inputs.options;
  const { t } = inputs.draft;
  const { metaStatsText } = inputs;
  return (
    <View
      style={{
        borderTopWidth: 1,
        borderTopColor: colors.border,
        paddingTop: 8,
        flexDirection: "row",
        justifyContent: "space-between",
        alignItems: "center",
        flexWrap: "wrap",
        gap: 6,
      }}
    >
      <Text
        style={{
          fontSize: 11,
          color: overLimit ? colors.statusDanger : colors.foregroundMuted,
        }}
      >
        {metaStatsText}
      </Text>
      {companionFiles.length > 0 && (
        <Text style={{ fontSize: 11, color: colors.foregroundMuted }}>
          {t("skillEdit.companionReadOnlyBar", { count: companionFiles.length })}
        </Text>
      )}
    </View>
  );
}

interface SkillSourcePaneProps {
  colors: SkillEditorBodyProps["colors"];
  overLimit: boolean;
  t: TranslateFn;
  metaStatsText: string;
  skillMd: string;
  setSkillMd: React.Dispatch<React.SetStateAction<string>>;
  setTemplateDirty: React.Dispatch<React.SetStateAction<boolean>>;
  setFormError: React.Dispatch<React.SetStateAction<string | null>>;
}

export function SkillSourcePane({
  colors,
  overLimit,
  t,
  metaStatsText,
  skillMd,
  setSkillMd,
  setTemplateDirty,
  setFormError,
}: SkillSourcePaneProps) {
  return (
    <View
      style={{
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        borderRadius: 10,
        backgroundColor: colors.surface1,
        borderWidth: 1,
        borderColor: overLimit ? colors.statusDanger : colors.border,
        overflow: "hidden",
      }}
    >
      <View
        style={{
          paddingHorizontal: 14,
          paddingVertical: 8,
          borderBottomWidth: 1,
          borderBottomColor: colors.border,
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        <Text style={{ fontSize: 12, fontWeight: "600", color: colors.foregroundMuted }}>
          {t("skillEdit.markdownSourceHeader")}
        </Text>
        <Text
          style={{
            fontSize: 11,
            color: overLimit ? colors.statusDanger : colors.foregroundMuted,
          }}
        >
          {metaStatsText}
        </Text>
      </View>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ padding: 14 }}
        keyboardShouldPersistTaps="handled"
      >
        <TextInput
          value={skillMd}
          onChangeText={(text: string) => {
            setSkillMd(text);
            setTemplateDirty(true);
            setFormError(null);
          }}
          multiline
          textAlignVertical="top"
          autoCapitalize="none"
          autoCorrect={false}
          placeholder={t("skillEdit.markdownPlaceholder")}
          placeholderTextColor={colors.foregroundMuted}
          style={{
            fontSize: 13,
            lineHeight: 20,
            color: colors.foreground,
            minHeight: 380,
            ...NO_FOCUS_RING_STYLE,
          }}
        />
      </ScrollView>
    </View>
  );
}

export function SkillPreviewPane({
  colors,
  t,
  companionFiles,
  children,
}: {
  colors: SkillEditorBodyProps["colors"];
  t: TranslateFn;
  companionFiles: readonly string[];
  children: React.ReactNode;
}) {
  return (
    <View
      style={{
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        borderRadius: 10,
        backgroundColor: colors.surface1,
        borderWidth: 1,
        borderColor: colors.border,
        overflow: "hidden",
      }}
    >
      <View
        style={{
          paddingHorizontal: 14,
          paddingVertical: 8,
          borderBottomWidth: 1,
          borderBottomColor: colors.border,
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        <Text style={{ fontSize: 12, fontWeight: "600", color: colors.foregroundMuted }}>
          {t("skillEdit.livePreviewHeader")}
        </Text>
        {companionFiles.length > 0 && (
          <Text style={{ fontSize: 11, color: colors.foregroundMuted }}>
            {t("skillEdit.companionReadOnlyShort", { count: companionFiles.length })}
          </Text>
        )}
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 14 }}>
        {children}
      </ScrollView>
    </View>
  );
}
