import { ActivityIndicator, Text, View } from "react-native";
import { DetailPageLayout } from "./detail-page-layout.tsx";
import { PublishProgressPanel } from "./publish-progress-panel.tsx";
import {
  createSharedPromptEditActions,
  deriveSharedPromptEditModel,
  useSharedPromptEditState,
  useSharedPromptLifecycleEffects,
  type SharedPromptEditBodyProps,
} from "./shared-prompt-edit-controller.ts";
import {
  SharedPromptEditorCard,
  SharedPromptLeaveAndRemoteBanner,
  SharedPromptPreviewCard,
  SharedPromptStatusBanners,
} from "./shared-prompt-edit-panes.tsx";
import { ActionButton, QuietTag, StatusIndicator } from "./ui-primitives.tsx";

export type { SharedPromptEditBodyProps };

function SharedPromptHeaderRight(props: {
  t: ReturnType<typeof useSharedPromptEditState>["t"];
  colors: SharedPromptEditBodyProps["colors"];
  writable: boolean;
  isDirty: boolean;
  canSave: boolean;
  busy: boolean;
  syncableCount: number;
  copiedRaw: boolean;
  onResetDraft: () => void;
  onSaveRepoOnly: () => void;
  onSavePrimary: () => void;
  onCopyRaw: () => void;
}) {
  const {
    t,
    colors,
    writable,
    isDirty,
    canSave,
    busy,
    syncableCount,
    copiedRaw,
    onResetDraft,
    onSaveRepoOnly,
    onSavePrimary,
    onCopyRaw,
  } = props;
  if (!writable) {
    return (
      <ActionButton
        label={copiedRaw ? t("sharedPrompt.copiedBtn") : t("sharedPrompt.copyRawBtn")}
        variant="secondary"
        size="sm"
        onPress={onCopyRaw}
        colors={colors}
      />
    );
  }
  return (
    <>
      {isDirty ? (
        <StatusIndicator text={t("common.unsavedChanges")} tone="accent" colors={colors} />
      ) : null}
      <ActionButton
        label={t("common.reset")}
        variant="ghost"
        size="sm"
        disabled={!isDirty || busy}
        onPress={onResetDraft}
        colors={colors}
      />
      {syncableCount > 0 ? (
        <ActionButton
          label={t("sharedPrompt.saveToRepoOnly")}
          variant="secondary"
          size="sm"
          disabled={!canSave}
          onPress={onSaveRepoOnly}
          colors={colors}
        />
      ) : null}
      <ActionButton
        label={
          syncableCount > 0
            ? t("sharedPrompt.applyToDevices", { count: syncableCount })
            : t("sharedPrompt.saveToRepoPlain")
        }
        variant="primary"
        size="sm"
        disabled={!canSave}
        onPress={onSavePrimary}
        colors={colors}
      />
    </>
  );
}

/**
 * Stateful boundary component for viewing, previewing, and editing `append_system_prompt`.
 */
export function SharedPromptEditBody(props: SharedPromptEditBodyProps) {
  const {
    kit,
    writable,
    compact,
    colors,
    remoteUpdateNotice,
    trialLocaleBusy = false,
    onClose,
    onNavigateToSkills,
    onConnectPrivateRepo,
    onSwitchTrialLocale,
    onReloadKit,
    onApplyRemoteUpdate,
    onDismissRemoteUpdate,
  } = props;

  const state = useSharedPromptEditState(props);
  const { t, publish } = state;
  const model = deriveSharedPromptEditModel(props, state);
  const requestClose = useSharedPromptLifecycleEffects(props, state, model.isDirty);
  const actions = createSharedPromptEditActions(props, state, model);

  if (!publish.isActive && !kit) {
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
          {t("roles.loadingFirstSyncTitle")}
        </Text>
      </View>
    );
  }

  const syncableCount = model.syncableHosts.length;

  return (
    <DetailPageLayout
      backLabel={t("sharedPrompt.backToRoles")}
      backTestLabel={t("sharedPrompt.backToRolesA11y")}
      backDisabled={publish.isGitSaving}
      onBack={requestClose}
      title={t("sharedPrompt.pageTitle")}
      titleAccessory={
        model.headerTags.length > 0 ? (
          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
            {model.headerTags.map((tag, idx) => (
              <QuietTag key={`${tag.text}-${idx}`} text={tag.text} tone={tag.tone} colors={colors} />
            ))}
          </View>
        ) : undefined
      }
      headerRight={
        !publish.isActive ? (
          <SharedPromptHeaderRight
            t={t}
            colors={colors}
            writable={writable}
            isDirty={model.isDirty}
            canSave={model.canSave}
            busy={publish.isRunning}
            syncableCount={syncableCount}
            copiedRaw={state.copiedRaw}
            onResetDraft={actions.resetDraft}
            onSaveRepoOnly={() => void actions.executeSave(false)}
            onSavePrimary={() => void actions.executeSave(syncableCount > 0)}
            onCopyRaw={actions.copyRawPrompt}
          />
        ) : undefined
      }
      topBanner={
        !publish.isActive ? (
          <SharedPromptLeaveAndRemoteBanner
            t={t}
            colors={colors}
            compact={compact}
            confirmDiscardBack={state.confirmDiscardBack}
            isDirty={model.isDirty}
            remoteUpdateNotice={remoteUpdateNotice}
            onKeepEditing={() => state.setConfirmDiscardBack(false)}
            onConfirmDiscardBack={() => {
              state.setConfirmDiscardBack(false);
              state.setUserEdited(false);
              onClose();
            }}
            onLoadLatest={() => {
              state.setUserEdited(false);
              onApplyRemoteUpdate();
            }}
            onDismissRemoteUpdate={onDismissRemoteUpdate}
          />
        ) : undefined
      }
      maxWidth={1040}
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
            onCopyBackup={actions.copyRawPrompt}
            onReloadRemote={() => {
              void onReloadKit().then((ok) => {
                if (ok) {
                  state.setUserEdited(false);
                  publish.reset();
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
            doneButtonLabel={t("sharedPrompt.backToRolesA11y")}
          />
        </View>
      ) : (
        <>
          <SharedPromptStatusBanners
            t={t}
            colors={colors}
            kit={kit}
            writable={writable}
            isDirty={model.isDirty}
            isDroppedWarning={model.isDroppedWarning}
            droppedSkills={model.droppedSkills}
            upstreamLabel={model.upstreamLabel}
            isTrialMode={model.isTrialMode}
            resolvedReadOnlyMsg={model.resolvedReadOnlyMsg}
            effectiveTrialLocale={model.effectiveTrialLocale}
            trialLocaleOptions={model.trialLocaleOptions}
            trialLocaleBusy={trialLocaleBusy}
            showUpstreamRaw={state.showUpstreamRaw}
            confirmResetUpstream={state.confirmResetUpstream}
            syncableCount={syncableCount}
            busy={publish.isRunning}
            onSwitchTrialLocale={onSwitchTrialLocale}
            onConnectPrivateRepo={onConnectPrivateRepo}
            onResetDraft={actions.resetDraft}
            onToggleUpstreamRaw={() => state.setShowUpstreamRaw((prev) => !prev)}
            onAdoptUpstream={actions.adoptUpstreamIntoEditor}
            onNavigateToSkills={onNavigateToSkills}
            onRequestResetUpstream={() => state.setConfirmResetUpstream(true)}
            onCancelResetUpstream={() => state.setConfirmResetUpstream(false)}
            onConfirmResetUpstream={(withSync) => void actions.executeResetToUpstream(withSync)}
          />

          <SharedPromptEditorCard
            t={t}
            colors={colors}
            compact={compact}
            writable={writable}
            busy={publish.isRunning}
            draftText={state.draftText}
            baselineText={state.baselineText}
            activeSkillNames={model.activeSkillNames}
            showAllSkillVars={state.showAllSkillVars}
            isFocused={state.isFocused}
            lineCount={model.lineCount}
            utf8Bytes={model.utf8Bytes}
            errorMessage={model.validationMessage ?? state.formError}
            onChangeDraft={actions.updateDraft}
            onFocusChange={state.setIsFocused}
            onSelectionChange={state.setSelection}
            onInsertVariable={actions.insertVariable}
            onToggleShowAllSkillVars={() => state.setShowAllSkillVars((prev) => !prev)}
            onClearDraft={actions.clearDraft}
          />

          <SharedPromptPreviewCard
            t={t}
            colors={colors}
            preview={model.preview}
            previewMetaText={model.previewMetaText}
            copiedPreview={state.copiedPreview}
            onCopyFullPreview={actions.copyFullPreview}
          />
        </>
      )}
    </DetailPageLayout>
  );
}
