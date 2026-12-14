import { View } from "react-native";
import { formatBytes } from "./kit-model.ts";
import { SkillEditAlerts, SkillReadOnlyBanner } from "./skill-editor-banners.tsx";
import type {
  createSkillFileActions,
  createSkillSaveAction,
  getSkillEditorOptions,
  useSkillDraft,
  useSkillEditing,
} from "./skill-editor-controller.ts";
import {
  SkillDeleteBanner,
  SkillHeaderActions,
  SkillHideBanner,
  SkillLeaveBanner,
  SkillSaveActions,
} from "./skill-editor-navigation.tsx";
import { SkillNameField, SkillPreview, SkillStatsBar } from "./skill-editor-panes.tsx";
import type { SkillEditorBodyProps } from "./skill-editor-view.tsx";
import { ActionButton, InlineBanner } from "./ui-primitives.tsx";

export interface SkillEditorInputs {
  draft: ReturnType<typeof useSkillDraft>;
  props: SkillEditorBodyProps;
  editing: ReturnType<typeof useSkillEditing>;
  options: ReturnType<typeof getSkillEditorOptions>;
  save: ReturnType<typeof createSkillSaveAction>;
  files: ReturnType<typeof createSkillFileActions>;
}

export function renderSkillSections(sources: SkillEditorInputs) {
  const {
    isCreate,
    existingSkill,
    isUpstreamSkill,
    t,
    setSkillMd,
    setFormError,
    publish,
    confirmDiscardBack,
    confirmAction,
  } = sources.draft;
  const { writable, colors, remoteUpdateNotice, onClose, originalName, kit } = sources.props;
  const { isDirty, skillStats, isTrialMode, resolvedReadOnlyMsg } = sources.editing;
  const { bytes } = sources.options;

  const provenanceBanner =
    !isCreate && existingSkill && writable && isUpstreamSkill && isDirty ? (
      <InlineBanner
        tone="accent"
        title={t("provenance.willSaveAsOverrideTitle")}
        message={t("provenance.willSaveSkillOverrideBody")}
        colors={colors}
        actions={
          <ActionButton
            label={t("provenance.discardSharedChanges")}
            variant="secondary"
            size="sm"
            onPress={() => {
              setSkillMd(existingSkill.skillMd);
              setFormError(null);
            }}
            colors={colors}
          />
        }
      />
    ) : null;

  const headerRight = !publish.isActive ? <SkillHeaderActions {...sources} /> : undefined;

  const topBanner =
    confirmDiscardBack || (remoteUpdateNotice && !publish.isActive) ? (
      <SkillLeaveBanner {...sources} />
    ) : undefined;

  const skillNameSection = isCreate ? <SkillNameField {...sources} /> : null;

  const previewBody = <SkillPreview {...sources} />;

  const metaStatsText = `${t("skills.lineCount", { count: skillStats.lines })}${t("common.dotSeparator")}${formatBytes(bytes)} / 256 KB`;

  const metaBar = <SkillStatsBar {...sources} metaStatsText={metaStatsText} />;

  const alertsBlock = <SkillEditAlerts {...sources} originalName={originalName} />;

  const footerConfirmBanner =
    confirmAction === "hide" && originalName ? (
      <SkillHideBanner {...sources} />
    ) : confirmAction === "delete" && originalName ? (
      <SkillDeleteBanner {...sources} originalName={originalName} />
    ) : null;

  const footer =
    !publish.isActive && writable ? (
      <>
        {footerConfirmBanner}
        <SkillSaveActions {...sources} originalName={originalName} />
      </>
    ) : !publish.isActive ? (
      <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
        <ActionButton label={t("common.back")} variant="secondary" onPress={onClose} colors={colors} />
      </View>
    ) : undefined;

  const readOnlyOrTrialBanner =
    !writable && kit ? (
      isTrialMode ? (
        <SkillReadOnlyBanner {...sources} kit={kit} />
      ) : resolvedReadOnlyMsg ? (
        <InlineBanner tone="warning" message={resolvedReadOnlyMsg} colors={colors} />
      ) : null
    ) : null;
  return {
    headerRight,
    topBanner,
    footer,
    readOnlyOrTrialBanner,
    provenanceBanner,
    skillNameSection,
    metaStatsText,
    previewBody,
    alertsBlock,
    metaBar,
  };
}
