import { TextInput } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import { PublishProgressPanel } from "./publish-progress-panel.tsx";
import type { SettingsCardInputs } from "./settings-layout.tsx";
import { ActionButton, CompactSwitch, HairlineList, InlineBanner } from "./ui-primitives.tsx";
import type { DraftPolicy } from "./use-policy-draft.ts";

export function SharedToolsCard(
  inputs: Pick<SettingsCardInputs, "draft" | "props" | "model" | "dirty" | "repoActions">,
) {
  const { t, setMcpDraft, baselineMcp, mcpPublish } = inputs.draft;
  const { colors, writable, isCheckingWritable, needsInit = false, compact, onReloadKit } = inputs.props;
  const { rowPadH, isRunning, resolvedReadOnlyMsg } = inputs.model;
  const { effectiveMcp, mcpDirty, syncableHosts } = inputs.dirty;
  const { saveMcpChange } = inputs.repoActions;
  return (
    <HairlineList title={t("settings.sharedToolsTitle")} colors={colors}>
      <View style={{ paddingHorizontal: rowPadH, paddingVertical: 12, gap: 10 }}>
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 12,
          }}
        >
          <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
            <Text style={{ fontSize: 14, fontWeight: "600", color: colors.foreground }}>
              {t("settings.mcpFullLabel")}
            </Text>
            <Text style={{ fontSize: 12, lineHeight: 18, color: colors.foregroundMuted }}>
              {t("settings.mcpFullHint")}
            </Text>
          </View>
          <CompactSwitch
            value={effectiveMcp}
            caption={effectiveMcp ? t("common.enabled") : t("common.disabled")}
            disabled={!writable || isRunning}
            accessibilityLabel={t("settings.mcpToggleA11y")}
            onValueChange={(next) => {
              setMcpDraft(next === baselineMcp ? null : next);
              mcpPublish.reset();
            }}
            colors={colors}
          />
        </View>

        {!writable && !isCheckingWritable && !needsInit && resolvedReadOnlyMsg && (
          <Text style={{ fontSize: 12, lineHeight: 18, color: colors.statusWarning }}>
            {resolvedReadOnlyMsg}
          </Text>
        )}

        {mcpDirty && !mcpPublish.isActive && (
          <InlineBanner
            tone="accent"
            message={t("settings.mcpDirtyBanner", {
              state: effectiveMcp ? t("common.enabled") : t("common.disabled"),
            })}
            colors={colors}
            actions={
              <>
                <ActionButton
                  label={t("common.discard")}
                  variant="secondary"
                  size="sm"
                  onPress={() => setMcpDraft(null)}
                  colors={colors}
                />
                {syncableHosts.length > 0 && (
                  <ActionButton
                    label={t("roleEdit.saveOnly")}
                    variant="secondary"
                    size="sm"
                    onPress={() => void saveMcpChange(false)}
                    colors={colors}
                  />
                )}
                <ActionButton
                  label={
                    syncableHosts.length > 0
                      ? t("roleEdit.saveAndSync", { count: syncableHosts.length })
                      : t("roleEdit.saveOnly")
                  }
                  testActionLabel={t("settings.saveMcpA11y")}
                  variant="primary"
                  size="sm"
                  onPress={() => void saveMcpChange(syncableHosts.length > 0)}
                  colors={colors}
                />
              </>
            }
          />
        )}

        {mcpPublish.isActive && (
          <PublishProgressPanel
            state={mcpPublish.state}
            colors={colors}
            compact={compact}
            onRetryAllFailed={() => void mcpPublish.retryFailed()}
            onRetryHostWithAnchor={(sid) => void mcpPublish.retryFailed(sid, true)}
            onRetryGit={() => void mcpPublish.retryGit()}
            onReloadRemote={() => {
              void onReloadKit().then((ok) => {
                if (ok) {
                  setMcpDraft(null);
                  mcpPublish.reset();
                }
              });
            }}
            onBackToEdit={
              !mcpPublish.state.withGit || mcpPublish.state.gitStatus === "error"
                ? () => mcpPublish.reset()
                : undefined
            }
            onDoneClose={() => {
              setMcpDraft(null);
              mcpPublish.reset();
            }}
            doneButtonLabel={t("common.done")}
          />
        )}
      </View>
    </HairlineList>
  );
}

export function PolicySaveBanner(inputs: Pick<SettingsCardInputs, "draft" | "props" | "model">) {
  const { policy, t } = inputs.draft;
  const { colors } = inputs.props;
  const { policySaving } = inputs.model;
  return (
    <InlineBanner
      tone={policy.displayedSaveError ? "danger" : policy.externalChanged ? "warning" : "accent"}
      title={
        policy.externalChanged
          ? t("settings.externalChangedTitle")
          : policy.displayedSaveError
            ? t("settings.policySaveFailedTitle")
            : t("settings.dirtyTitle")
      }
      message={
        policy.displayedSaveError ??
        (policy.externalChanged
          ? t("settings.externalChangedInlineHint")
          : t("settings.dirtyInlineHint"))
      }
      colors={colors}
      actions={
        <>
          {policy.dirty && !policy.externalChanged && (
            <ActionButton
              label={t("common.discard")}
              testActionLabel={t("settings.revertPolicyA11y")}
              variant="secondary"
              size="sm"
              disabled={policySaving}
              onPress={policy.resetToSaved}
              colors={colors}
            />
          )}
          {(policy.externalChanged || Boolean(policy.displayedSaveError)) && (
            <ActionButton
              label={t("settings.reloadLatestAction")}
              testActionLabel={t("settings.reloadPolicyA11y")}
              variant="secondary"
              size="sm"
              disabled={policySaving}
              onPress={() => void policy.reloadLatest()}
              colors={colors}
            />
          )}
          <ActionButton
            label={policySaving ? t("common.saving") : t("settings.saveSettingsBtn")}
            testActionLabel={t("settings.savePolicyA11y")}
            variant="primary"
            size="sm"
            disabled={!policy.canSave}
            onPress={() => void policy.saveChanges()}
            colors={colors}
          />
        </>
      }
    />
  );
}

interface AutoSyncCardProps extends Pick<SettingsCardInputs, "draft" | "props" | "model"> {
  activeDraft: DraftPolicy;
}

export function AutoSyncCard(inputs: AutoSyncCardProps) {
  const { t, policy } = inputs.draft;
  const { colors, compact } = inputs.props;
  const { rowPadH, policySaving, fieldInputStyle } = inputs.model;
  const { activeDraft } = inputs;
  return (
    <HairlineList title={t("settings.autoSyncSectionTitle")} colors={colors}>
      <View
        style={{
          paddingHorizontal: rowPadH,
          paddingVertical: 12,
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 12,
        }}
      >
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text style={{ fontSize: 14, fontWeight: "600", color: colors.foreground }}>
            {t("settings.autoSyncLabel")}
          </Text>
          <Text style={{ fontSize: 12, lineHeight: 18, color: colors.foregroundMuted }}>
            {t("settings.autoSyncHint")}
          </Text>
        </View>
        <CompactSwitch
          value={activeDraft.hubAutoPush}
          caption={activeDraft.hubAutoPush ? t("common.enabled") : t("common.disabled")}
          disabled={policySaving}
          accessibilityLabel={t("settings.autoSyncToggleA11y")}
          onValueChange={(hubAutoPush) => policy.patchDraft({ hubAutoPush })}
          colors={colors}
        />
      </View>

      <View
        style={{
          borderTopWidth: 1,
          borderTopColor: colors.border,
          paddingHorizontal: rowPadH,
          paddingVertical: 12,
          flexDirection: compact ? "column" : "row",
          alignItems: compact ? "stretch" : "center",
          justifyContent: "space-between",
          gap: compact ? 8 : 16,
        }}
      >
        <View style={{ flex: compact ? undefined : 1, minWidth: 0, gap: 3 }}>
          <Text style={{ fontSize: 13, fontWeight: "600", color: colors.foreground }}>
            {t("settings.intervalLabel")}
          </Text>
          <Text style={{ fontSize: 12, lineHeight: 17, color: colors.foregroundMuted }}>
            {t("settings.intervalHint")}
          </Text>
          {policy.validation.errors.interval && (
            <Text style={{ fontSize: 12, color: colors.statusDanger }}>
              {policy.validation.errors.interval}
            </Text>
          )}
        </View>
        <View style={{ width: compact ? undefined : 132 }}>
          <TextInput
            key={`${policy.inputKeyPrefix}:interval`}
            value={activeDraft.intervalText}
            editable={activeDraft.hubAutoPush && !policySaving}
            onChangeText={(intervalText: string) => policy.patchDraft({ intervalText })}
            placeholder="15"
            placeholderTextColor={colors.foregroundMuted}
            keyboardType="numeric"
            accessibilityLabel={t("settings.intervalLabel")}
            style={fieldInputStyle(
              Boolean(policy.validation.errors.interval),
              !activeDraft.hubAutoPush || policySaving,
            )}
          />
        </View>
      </View>
    </HairlineList>
  );
}
