import type { PluginTheme } from "@getpaseo/plugin";
import { TextInput } from "@getpaseo/plugin/client/ui";
import { ActivityIndicator, Text, View } from "react-native";
import type { HubKitGetOutput, KitSkillItem } from "../shared/contracts.ts";
import type { Rpc } from "../shared/remote-ops.ts";
import { DetailPageLayout } from "./detail-page-layout.tsx";
import type { HostViewModel, HubSourceInfo } from "./fleet-model.ts";
import type { UpstreamLocale } from "./i18n.ts";
import type { HostPushExecutor } from "./kit-publish-runner.ts";
import type { RemoteKitUpdateNotice } from "./kit-store.ts";
import { PublishProgressPanel } from "./publish-progress-panel.tsx";
import {
  createSkillFileActions,
  createSkillSaveAction,
  getSkillEditorOptions,
  useSkillDraft,
  useSkillEditing,
} from "./skill-editor-controller.ts";
import { renderSkillSections } from "./skill-editor-layout.tsx";
import { SkillPreviewPane, SkillSourcePane } from "./skill-editor-panes.tsx";
import { ActionButton, InlineBanner, NO_FOCUS_RING_STYLE, QuietTag } from "./ui-primitives.tsx";

export type SkillEditorMode = "edit" | "split" | "preview";

export interface SkillEditorBodyProps {
  originalName: string | null; // null = create new skill
  initialDraft?: { name: string; skillMd: string } | null;
  kit: HubKitGetOutput | null;
  skills: readonly KitSkillItem[];
  writable: boolean;
  hostModels: readonly HostViewModel[];
  remoteUpdateNotice: RemoteKitUpdateNotice | null;
  rpc: Rpc;
  compact: boolean;
  canvasWidth?: number;
  colors: PluginTheme["colors"];
  closeHandlerRef: { current: (() => void) | null };
  onClose: () => void;
  onDuplicateSkill?: (skill: KitSkillItem) => void;
  onConnectPrivateRepo?: () => void;
  trialLocale?: UpstreamLocale;
  trialLocaleBusy?: boolean;
  onSwitchTrialLocale?: (nextLocale: UpstreamLocale) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onPublishBusyChange: (busy: boolean) => void;
  onGitPublished: (kit: HubKitGetOutput, hubSource: HubSourceInfo) => void;
  onPushHost: HostPushExecutor;
  onReloadKit: () => Promise<boolean>;
  onApplyRemoteUpdate: () => void;
  onDismissRemoteUpdate: () => void;
  toast: { show: (message: string) => void; error: (message: string) => void };
}

export type SkillConfirmAction = null | "delete" | "hide" | "reset";

/**
 * Full-canvas Skill Editor with pinned top/bottom bars, live Markdown split preview,
 * upstream provenance CoW flows, and delta-first publishes (omitting `profiles` everywhere).
 */
export function SkillEditorBody(props: SkillEditorBodyProps) {
  const { kit, colors, onClose, originalName, compact, onReloadKit, writable } = props;
  const draft = useSkillDraft(props);
  const { publish, isCreate, t, existingSkill, skillMd, setSkillMd, setTemplateDirty, setFormError } =
    draft;

  const editing = useSkillEditing(draft, props);
  const { requestClose, provenanceTag } = editing;

  const save = createSkillSaveAction(draft, props, editing);

  const files = createSkillFileActions(draft, props, editing);
  const { handleCopySkill } = files;

  // P0-1 parity: never unmount active PublishProgressPanel mid-delete!
  if (!publish.isActive && !isCreate && !kit) {
    return (
      <View
        style={{
          flex: 1,
          backgroundColor: colors.surface0,
          padding: 28,
          alignItems: "center",
          justifyContent: "center",
          gap: 10,
        }}
      >
        <ActivityIndicator size="small" color={colors.accent} />
        <Text style={{ fontSize: 13, color: colors.foregroundMuted }}>
          {t("skillEdit.loadingSkillContent")}
        </Text>
      </View>
    );
  }

  if (!publish.isActive && !isCreate && !existingSkill) {
    return (
      <DetailPageLayout
        backLabel={t("skillEdit.backLabelArrow")}
        backTestLabel={t("skillEdit.backLabelA11y")}
        onBack={onClose}
        title={originalName || t("skills.title")}
        compact={compact}
        colors={colors}
      >
        <InlineBanner
          tone="neutral"
          title={t("skillEdit.missingSkillTitle")}
          message={t("skillEdit.missingSkillBody")}
          colors={colors}
          actions={
            <ActionButton
              label={t("skillEdit.backLabelA11y")}
              variant="primary"
              size="sm"
              onPress={onClose}
              colors={colors}
            />
          }
        />
      </DetailPageLayout>
    );
  }

  const options = getSkillEditorOptions(props, draft, editing);
  const { isSplitActive, overLimit, companionFiles, effectiveMode } = options;

  const sections = renderSkillSections({ draft, props, editing, options, save, files });
  const {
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
  } = sections;

  return (
    <DetailPageLayout
      backLabel={t("skillEdit.backLabelArrow")}
      backTestLabel={t("skillEdit.backLabelA11y")}
      backDisabled={publish.isGitSaving}
      onBack={requestClose}
      title={isCreate ? t("skillEdit.addTitle") : originalName || t("skillEdit.editFallbackTitle")}
      titleAccessory={
        provenanceTag ? (
          <QuietTag text={provenanceTag.text} tone={provenanceTag.tone} colors={colors} />
        ) : undefined
      }
      headerRight={headerRight}
      topBanner={topBanner}
      footer={footer}
      scrollable={!isSplitActive}
      compact={compact}
      colors={colors}
    >
      {publish.isActive ? (
        <View style={{ width: "100%", maxWidth: 780 }}>
          <PublishProgressPanel
            state={publish.state}
            colors={colors}
            compact={compact}
            onRetryAllFailed={() => void publish.retryFailed()}
            onRetryHostWithAnchor={(sid) => void publish.retryFailed(sid, true)}
            onRetryGit={() => void publish.retryGit()}
            onCopyBackup={handleCopySkill}
            onReloadRemote={() => {
              void onReloadKit().then((ok) => {
                if (ok) {
                  publish.reset();
                  onClose();
                }
              });
            }}
            onBackToEdit={
              !publish.state.withGit || publish.state.gitStatus === "error"
                ? () => publish.reset()
                : undefined
            }
            onDoneClose={() => {
              publish.reset();
              onClose();
            }}
            doneButtonLabel={t("skillEdit.backLabelA11y")}
          />
        </View>
      ) : isSplitActive ? (
        <>
          {readOnlyOrTrialBanner}
          {provenanceBanner}
          {skillNameSection}

          <View style={{ flex: 1, minHeight: 0, flexDirection: "row", gap: 16 }}>
            {/* Left Split Pane: Markdown Source */}
            <SkillSourcePane
              {...{
                colors,
                overLimit,
                t,
                metaStatsText,
                skillMd,
                setSkillMd,
                setTemplateDirty,
                setFormError,
              }}
            />

            {/* Right Split Pane: Live Markdown Preview */}
            <SkillPreviewPane colors={colors} t={t} companionFiles={companionFiles}>
              {previewBody}
            </SkillPreviewPane>
          </View>

          {alertsBlock}
        </>
      ) : (
        <>
          {readOnlyOrTrialBanner}
          {provenanceBanner}
          {skillNameSection}

          <View
            style={{
              borderRadius: 10,
              backgroundColor: colors.surface1,
              borderWidth: 1,
              borderColor: overLimit ? colors.statusDanger : colors.border,
              padding: 14,
              gap: 10,
            }}
          >
            {effectiveMode === "edit" && writable ? (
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
                  minHeight: compact ? 260 : 440,
                  ...NO_FOCUS_RING_STYLE,
                }}
              />
            ) : (
              <View style={{ minHeight: compact ? 200 : 280 }}>{previewBody}</View>
            )}
            {metaBar}
          </View>

          {alertsBlock}
        </>
      )}
    </DetailPageLayout>
  );
}
