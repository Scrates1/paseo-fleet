import { Pressable, Text, View } from "react-native";
import { shortSha } from "./fleet-model.ts";
import type { SkillEditorInputs } from "./skill-editor-layout.tsx";
import { ActionButton, InlineBanner, QuietTag, StatusIndicator } from "./ui-primitives.tsx";

export function SkillHeaderActions(
  inputs: Pick<SkillEditorInputs, "editing" | "draft" | "props" | "options" | "save" | "files">,
) {
  const { activeDirty, isDirty, syncableHosts } = inputs.editing;
  const {
    t,
    isCreate,
    existingSkill,
    isUpstreamSkill,
    userSelectedModeRef,
    setEditorMode,
    canSplit,
    publish,
    isOverrideSkill,
    setConfirmAction,
  } = inputs.draft;
  const { colors, writable, onDuplicateSkill } = inputs.props;
  const { effectiveMode, modeChoices } = inputs.options;
  const { executeSave } = inputs.save;
  const { handleCopySkill } = inputs.files;
  return (
    <>
      {activeDirty && (
        <StatusIndicator text={t("common.unsavedChanges")} tone="accent" colors={colors} />
      )}
      {!isCreate &&
        existingSkill &&
        writable &&
        isUpstreamSkill &&
        !isDirty &&
        (effectiveMode === "preview" ? (
          <ActionButton
            label={t("provenance.editAsOverride")}
            variant="secondary"
            size="sm"
            onPress={() => {
              userSelectedModeRef.current = true;
              setEditorMode(canSplit ? "split" : "edit");
            }}
            colors={colors}
          />
        ) : (
          <ActionButton
            label={t("provenance.freezeAsOverride")}
            variant="secondary"
            size="sm"
            disabled={publish.isRunning}
            onPress={() => void executeSave(syncableHosts.length > 0, true)}
            colors={colors}
          />
        ))}
      {!isCreate && existingSkill && writable && isOverrideSkill && (
        <ActionButton
          label={t("provenance.resetToUpstream")}
          variant="secondary"
          size="sm"
          disabled={publish.isRunning}
          onPress={() => setConfirmAction("reset")}
          colors={colors}
        />
      )}
      {!isCreate &&
        existingSkill &&
        writable &&
        onDuplicateSkill &&
        (isUpstreamSkill || isOverrideSkill) && (
          <ActionButton
            label={t("provenance.duplicateAsPrivate")}
            variant="ghost"
            size="sm"
            disabled={publish.isRunning}
            onPress={() => onDuplicateSkill(existingSkill)}
            colors={colors}
          />
        )}
      {writable ? (
        <View
          style={{
            flexDirection: "row",
            padding: 2,
            borderRadius: 8,
            backgroundColor: colors.surface0,
            borderWidth: 1,
            borderColor: colors.border,
            gap: 2,
          }}
        >
          {modeChoices.map((m) => {
            const active = effectiveMode === m;
            return (
              <Pressable
                key={m}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                onPress={() => {
                  userSelectedModeRef.current = true;
                  setEditorMode(m);
                }}
                style={{
                  paddingHorizontal: 11,
                  paddingVertical: 4,
                  borderRadius: 6,
                  backgroundColor: active ? colors.surface2 : "transparent",
                }}
              >
                <Text
                  style={{
                    fontSize: 12,
                    fontWeight: active ? "600" : "400",
                    color: active ? colors.foreground : colors.foregroundMuted,
                  }}
                >
                  {m === "edit"
                    ? t("skillEdit.modeEdit")
                    : m === "split"
                      ? t("skillEdit.modeSplit")
                      : t("skillEdit.modePreview")}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : (
        <QuietTag text={t("common.readOnlyPreview")} colors={colors} />
      )}
      <ActionButton
        label={t("skillEdit.copyRaw")}
        variant="secondary"
        size="sm"
        onPress={handleCopySkill}
        colors={colors}
      />
    </>
  );
}

export function SkillLeaveBanner(
  inputs: Pick<SkillEditorInputs, "draft" | "options" | "props" | "editing">,
) {
  const { confirmDiscardBack, t, setConfirmDiscardBack, publish } = inputs.draft;
  const { hPad } = inputs.options;
  const { colors, compact, onClose, remoteUpdateNotice, onApplyRemoteUpdate, onDismissRemoteUpdate } =
    inputs.props;
  const { isDirty } = inputs.editing;
  return (
    <View>
      {confirmDiscardBack && (
        <View
          style={{
            paddingHorizontal: hPad,
            paddingVertical: 10,
            backgroundColor: colors.surface2,
            borderBottomWidth: 1,
            borderColor: colors.statusWarning,
          }}
        >
          <View
            style={{
              width: "100%",
              maxWidth: compact ? undefined : 1280,
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 8,
            }}
          >
            <Text style={{ fontSize: 12, lineHeight: 18, color: colors.statusWarning }}>
              {t("skillEdit.discardBackConfirm")}
            </Text>
            <View style={{ flexDirection: "row", gap: 8 }}>
              <ActionButton
                label={t("common.keepEditing")}
                variant="secondary"
                size="sm"
                onPress={() => setConfirmDiscardBack(false)}
                colors={colors}
              />
              <ActionButton
                label={t("common.discardAndBack")}
                testActionLabel={t("skillEdit.discardBackA11y")}
                variant="primary"
                size="sm"
                onPress={() => {
                  setConfirmDiscardBack(false);
                  onClose();
                }}
                colors={colors}
              />
            </View>
          </View>
        </View>
      )}
      {remoteUpdateNotice && !publish.isActive && (
        <View style={{ paddingHorizontal: hPad, paddingTop: 10 }}>
          <View style={{ width: "100%", maxWidth: compact ? undefined : 1280 }}>
            <InlineBanner
              tone="accent"
              message={`${t("roles.remoteUpdatedShort", {
                rev: shortSha(remoteUpdateNotice.revision) ?? remoteUpdateNotice.revision,
              })}${isDirty ? t("skillEdit.remoteUpdateDirtySuffix") : ""}`}
              colors={colors}
              actions={
                <>
                  <ActionButton
                    label={isDirty ? t("skillEdit.discardAndLoadLatest") : t("common.loadLatest")}
                    variant="primary"
                    size="sm"
                    onPress={() => {
                      onApplyRemoteUpdate();
                      onClose();
                    }}
                    colors={colors}
                  />
                  <ActionButton
                    label={t("common.later")}
                    variant="ghost"
                    size="sm"
                    onPress={onDismissRemoteUpdate}
                    colors={colors}
                  />
                </>
              }
            />
          </View>
        </View>
      )}
    </View>
  );
}

export function SkillHideBanner(
  inputs: Pick<SkillEditorInputs, "draft" | "props" | "editing" | "files">,
) {
  const { t, setConfirmAction } = inputs.draft;
  const { colors } = inputs.props;
  const { syncableHosts } = inputs.editing;
  const { executeHideUpstream } = inputs.files;
  return (
    <InlineBanner
      tone="warning"
      title={t("provenance.hideConfirmTitle")}
      message={t("provenance.hideConfirmBody")}
      colors={colors}
      actions={
        <>
          <ActionButton
            label={t("common.cancel")}
            variant="secondary"
            size="sm"
            onPress={() => setConfirmAction(null)}
            colors={colors}
          />
          {syncableHosts.length > 0 && (
            <ActionButton
              label={t("provenance.hideInRepoOnly")}
              variant="secondary"
              size="sm"
              onPress={() => void executeHideUpstream(false)}
              colors={colors}
            />
          )}
          <ActionButton
            label={
              syncableHosts.length > 0
                ? t("provenance.hideAndSync", { count: syncableHosts.length })
                : t("provenance.hideUpstreamItem")
            }
            variant="primary"
            tone="danger"
            size="sm"
            onPress={() => void executeHideUpstream(syncableHosts.length > 0)}
            colors={colors}
          />
        </>
      }
    />
  );
}

interface SkillDeleteBannerProps
  extends Pick<SkillEditorInputs, "draft" | "options" | "props" | "editing" | "files"> {
  originalName: string;
}

export function SkillDeleteBanner(inputs: SkillDeleteBannerProps) {
  const { t, setConfirmAction } = inputs.draft;
  const { companionFiles } = inputs.options;
  const { colors } = inputs.props;
  const { syncableHosts } = inputs.editing;
  const { executeDelete } = inputs.files;
  const { originalName } = inputs;
  return (
    <InlineBanner
      tone="danger"
      title={t("skillEdit.deleteModalTitle", { name: originalName })}
      message={
        companionFiles.length > 0
          ? t("skillEdit.deleteModalWithCompanions", {
              files: companionFiles.join(t("common.listJoinSeparator")),
            })
          : t("skillEdit.deleteModalBody")
      }
      colors={colors}
      actions={
        <>
          <ActionButton
            label={t("common.cancel")}
            variant="secondary"
            size="sm"
            onPress={() => setConfirmAction(null)}
            colors={colors}
          />
          {syncableHosts.length > 0 && (
            <ActionButton
              label={t("roleEdit.deleteFromRepoOnly")}
              variant="secondary"
              size="sm"
              onPress={() => void executeDelete(false)}
              colors={colors}
            />
          )}
          <ActionButton
            label={
              syncableHosts.length > 0
                ? t("roleEdit.deleteAndSync", { count: syncableHosts.length })
                : t("roleEdit.confirmDelete")
            }
            testActionLabel={t("skillEdit.confirmDeleteSkillA11y", { name: originalName })}
            variant="primary"
            tone="danger"
            size="sm"
            onPress={() => void executeDelete(syncableHosts.length > 0)}
            colors={colors}
          />
        </>
      }
    />
  );
}

interface SkillSaveActionsProps
  extends Pick<SkillEditorInputs, "draft" | "options" | "props" | "editing" | "save"> {
  originalName: string | null;
}

export function SkillSaveActions(inputs: SkillSaveActionsProps) {
  const { isCreate, isUpstreamSkill, isOverrideSkill, t, publish, setConfirmAction, isPrivateSkill } =
    inputs.draft;
  const { canRemoveOrHide, isSavingAsOverride, canSave } = inputs.options;
  const { colors } = inputs.props;
  const { requestClose, syncableHosts } = inputs.editing;
  const { executeSave } = inputs.save;
  const { originalName } = inputs;
  return (
    <View
      style={{
        flexDirection: "row",
        justifyContent: "space-between",
        alignItems: "center",
        flexWrap: "wrap",
        gap: 8,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        {!isCreate && (isUpstreamSkill || isOverrideSkill) && (
          <>
            <ActionButton
              label={t("provenance.hideUpstreamItem")}
              testActionLabel={`${t("provenance.hideUpstreamItem")} ${originalName ?? ""}`}
              variant="ghost"
              tone="danger"
              size="sm"
              disabled={!canRemoveOrHide || publish.isRunning}
              onPress={() => setConfirmAction("hide")}
              colors={colors}
            />
            {!canRemoveOrHide && (
              <Text style={{ fontSize: 11, color: colors.foregroundMuted }}>
                {t("common.keepAtLeastOne")}
              </Text>
            )}
          </>
        )}
        {!isCreate && isPrivateSkill && (
          <>
            <ActionButton
              label={t("skillEdit.deleteSkill")}
              testActionLabel={t("skillEdit.deleteSkillA11y", { name: originalName ?? "" })}
              variant="ghost"
              tone="danger"
              size="sm"
              disabled={!canRemoveOrHide || publish.isRunning}
              onPress={() => setConfirmAction("delete")}
              colors={colors}
            />
            {!canRemoveOrHide && (
              <Text style={{ fontSize: 11, color: colors.foregroundMuted }}>
                {t("common.keepAtLeastOne")}
              </Text>
            )}
          </>
        )}
      </View>
      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
        <ActionButton
          label={t("common.cancel")}
          variant="secondary"
          disabled={publish.isRunning}
          onPress={requestClose}
          colors={colors}
        />
        {syncableHosts.length > 0 && (
          <ActionButton
            label={isSavingAsOverride ? t("skillEdit.saveOverrideRepoOnly") : t("skillEdit.saveOnly")}
            variant="secondary"
            disabled={!canSave || publish.isRunning}
            onPress={() => void executeSave(false)}
            colors={colors}
          />
        )}
        <ActionButton
          label={
            isSavingAsOverride
              ? syncableHosts.length > 0
                ? t("skillEdit.saveAsOverrideAndSync", { count: syncableHosts.length })
                : t("skillEdit.saveAsOverride")
              : syncableHosts.length > 0
                ? t("skillEdit.saveAndSync", { count: syncableHosts.length })
                : t("skillEdit.saveOnly")
          }
          testActionLabel={t("skillEdit.saveAndSyncSkillA11y")}
          variant="primary"
          disabled={!canSave || publish.isRunning}
          onPress={() => void executeSave(syncableHosts.length > 0)}
          colors={colors}
        />
      </View>
    </View>
  );
}
