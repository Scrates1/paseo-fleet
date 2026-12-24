import { Text, View } from "react-native";
import type { KitProfile } from "./kit-model.ts";
import type { RoleEditorInputs } from "./role-edit-layout.tsx";
import type { PendingLeaveAction } from "./role-edit-view.tsx";
import { ActionButton, InlineBanner, StatusIndicator } from "./ui-primitives.tsx";

interface RoleHeaderActionsProps
  extends Pick<RoleEditorInputs, "navigation" | "draft" | "props" | "details" | "commands"> {
  existingRole: KitProfile | null;
}

export function RoleHeaderActions(inputs: RoleHeaderActionsProps) {
  const { hasUnsaved, sharedDirty, requestLeave } = inputs.navigation;
  const { t, isCreate, publish, setConfirmAction } = inputs.draft;
  const { colors, writable, onDuplicateRole, onSwitchRole } = inputs.props;
  const {
    isUpstreamRole,
    syncableHosts,
    isOverrideRole,
    hasUpstream,
    profilesList,
    prevRole,
    currentRoleIdx,
    nextRole,
  } = inputs.details;
  const { executeSave } = inputs.commands;
  const { existingRole } = inputs;
  return (
    <>
      {hasUnsaved && <StatusIndicator text={t("common.unsavedChanges")} tone="accent" colors={colors} />}
      {!isCreate && existingRole && writable && isUpstreamRole && !sharedDirty && (
        <ActionButton
          label={t("provenance.convertToOverride")}
          variant="secondary"
          size="sm"
          disabled={publish.isRunning || inputs.draft.models.blocked}
          onPress={() => void executeSave(syncableHosts.length > 0, true)}
          colors={colors}
        />
      )}
      {!isCreate && existingRole && writable && isOverrideRole && (
        <ActionButton
          label={t("provenance.resetToUpstream")}
          variant="secondary"
          size="sm"
          disabled={publish.isRunning || inputs.draft.models.blocked}
          onPress={() => setConfirmAction("reset")}
          colors={colors}
        />
      )}
      {!isCreate && existingRole && writable && onDuplicateRole && (
        <ActionButton
          label={hasUpstream ? t("provenance.duplicateAsPrivate") : t("roleEdit.duplicateRole")}
          testActionLabel={t("roleEdit.duplicateCurrentRoleA11y", { id: existingRole.id })}
          variant="ghost"
          size="sm"
          onPress={() => requestLeave({ kind: "duplicate", role: existingRole })}
          colors={colors}
        />
      )}
      {!isCreate && existingRole && profilesList.length > 1 && onSwitchRole && (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 4,
            paddingHorizontal: 4,
            paddingVertical: 2,
            borderRadius: 7,
            backgroundColor: colors.surface0,
            borderWidth: 1,
            borderColor: colors.border,
          }}
        >
          <ActionButton
            label="‹"
            testActionLabel={t("roleEdit.prevRole")}
            variant="ghost"
            size="sm"
            disabled={!prevRole}
            onPress={() => {
              if (prevRole) {
                requestLeave({
                  kind: "switch",
                  roleId: prevRole.id,
                  roleName: prevRole.name || prevRole.id,
                });
              }
            }}
            colors={colors}
          />
          <Text style={{ fontSize: 11, color: colors.foregroundMuted, paddingHorizontal: 2 }}>
            {`${currentRoleIdx + 1}/${profilesList.length}`}
          </Text>
          <ActionButton
            label="›"
            testActionLabel={t("roleEdit.nextRole")}
            variant="ghost"
            size="sm"
            disabled={!nextRole}
            onPress={() => {
              if (nextRole) {
                requestLeave({
                  kind: "switch",
                  roleId: nextRole.id,
                  roleName: nextRole.name || nextRole.id,
                });
              }
            }}
            colors={colors}
          />
        </View>
      )}
    </>
  );
}

interface RoleLeaveBannerProps
  extends Pick<RoleEditorInputs, "options" | "props" | "draft" | "navigation"> {
  pendingLeave: PendingLeaveAction;
}

export function RoleLeaveBanner(inputs: RoleLeaveBannerProps) {
  const { hPad, contentMaxWidth } = inputs.options;
  const { colors, compact } = inputs.props;
  const { t, setPendingLeave } = inputs.draft;
  const { executeLeaveAction } = inputs.navigation;
  const { pendingLeave } = inputs;
  return (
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
          maxWidth: compact ? undefined : contentMaxWidth,
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 8,
        }}
      >
        <Text style={{ fontSize: 12, lineHeight: 18, color: colors.statusWarning }}>
          {pendingLeave.kind === "switch"
            ? t("roleEdit.leaveSwitchConfirm", { name: pendingLeave.roleName })
            : pendingLeave.kind === "duplicate"
              ? t("roleEdit.leaveDuplicateConfirm")
              : pendingLeave.kind === "device"
                ? t("roleEdit.leaveDeviceConfirm")
                : t("roleEdit.leaveCloseConfirm")}
        </Text>
        <View style={{ flexDirection: "row", gap: 8 }}>
          <ActionButton
            label={t("common.keepEditing")}
            variant="secondary"
            size="sm"
            onPress={() => setPendingLeave(null)}
            colors={colors}
          />
          <ActionButton
            label={
              pendingLeave.kind === "switch"
                ? t("nav.discardAndSwitch")
                : pendingLeave.kind === "duplicate"
                  ? t("roleEdit.discardAndDuplicate")
                  : pendingLeave.kind === "device"
                    ? t("roleEdit.discardAndOpenDevice")
                    : t("common.discardAndBack")
            }
            testActionLabel={t("common.confirmDiscardA11y")}
            variant="primary"
            size="sm"
            onPress={() => executeLeaveAction(pendingLeave)}
            colors={colors}
          />
        </View>
      </View>
    </View>
  );
}

interface RoleFooterProps
  extends Pick<RoleEditorInputs, "draft" | "props" | "details" | "commands" | "options" | "navigation"> {
  existingRole: KitProfile | null;
}

function removalHintKey(inputs: RoleFooterProps) {
  if (!inputs.details.inPriority) return "common.keepAtLeastOne";
  return inputs.draft.models.supported ? "models.referenced" : "routing.referenced";
}

export function RoleFooter(inputs: RoleFooterProps) {
  const { confirmAction, t, setConfirmAction, isCreate, publish } = inputs.draft;
  const { colors, writable } = inputs.props;
  const { syncableHosts, isUpstreamRole, isOverrideRole, canRemoveOrHide, isPrivateRole } =
    inputs.details;
  const removalHint = removalHintKey(inputs);
  const removalDisabled = !canRemoveOrHide || publish.isRunning || inputs.draft.models.blocked;
  const { executeHideUpstream, executeDelete, executeSave } = inputs.commands;
  const { bothDirty, showSaveRepoOnlyBtn, isSavingAsOverride, canSubmit, primaryLabel } = inputs.options;
  const { dirtyHostServerIds, hasUnsaved, requestClose } = inputs.navigation;
  const { existingRole } = inputs;
  return (
    <>
      {confirmAction === "hide" && existingRole && (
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
      )}
      {confirmAction === "delete" && existingRole && (
        <InlineBanner
          tone="danger"
          title={t("roleEdit.deleteRoleModalTitle", { name: existingRole.name })}
          message={t("roleEdit.deleteRoleModalBody")}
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
                testActionLabel={t("roleEdit.confirmDeleteRoleA11y", { id: existingRole.id })}
                variant="primary"
                tone="danger"
                size="sm"
                onPress={() => void executeDelete(syncableHosts.length > 0)}
                colors={colors}
              />
            </>
          }
        />
      )}
      {bothDirty && (
        <Text style={{ fontSize: 11, color: colors.foregroundMuted }}>
          {t("roleEdit.bothDirtySummary", { count: dirtyHostServerIds.length })}
        </Text>
      )}
      <View
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 8,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", maxWidth: "100%", gap: 6 }}>
          {!isCreate && writable && (isUpstreamRole || isOverrideRole) && (
            <>
              <ActionButton
                label={t("provenance.hideUpstreamItem")}
                testActionLabel={`${t("provenance.hideUpstreamItem")} ${existingRole?.id ?? ""}`}
                variant="ghost"
                tone="danger"
                size="sm"
                disabled={removalDisabled}
                onPress={() => setConfirmAction("hide")}
                colors={colors}
              />
              {!canRemoveOrHide && (
                <Text style={{ fontSize: 11, color: colors.foregroundMuted, flexShrink: 1, minWidth: 0 }}>
                  {t(removalHint)}
                </Text>
              )}
            </>
          )}
          {!isCreate && writable && isPrivateRole && (
            <>
              <ActionButton
                label={t("roleEdit.deleteRole")}
                testActionLabel={t("roleEdit.deleteRoleA11y", { id: existingRole?.id ?? "" })}
                variant="ghost"
                tone="danger"
                size="sm"
                disabled={removalDisabled}
                onPress={() => setConfirmAction("delete")}
                colors={colors}
              />
              {!canRemoveOrHide && (
                <Text style={{ fontSize: 11, color: colors.foregroundMuted, flexShrink: 1, minWidth: 0 }}>
                  {t(removalHint)}
                </Text>
              )}
            </>
          )}
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", maxWidth: "100%", gap: 8 }}>
          <ActionButton
            label={!writable && !hasUnsaved ? t("common.back") : t("common.cancel")}
            variant="secondary"
            disabled={publish.isRunning}
            onPress={requestClose}
            colors={colors}
          />
          {showSaveRepoOnlyBtn && (
            <ActionButton
              label={isSavingAsOverride ? t("roleEdit.saveOverrideRepoOnly") : t("roleEdit.saveOnly")}
              testActionLabel={t("roleEdit.saveRepoOnlyA11y")}
              variant="secondary"
              disabled={!canSubmit || publish.isRunning}
              onPress={() => void executeSave(false)}
              colors={colors}
            />
          )}
          {(writable || dirtyHostServerIds.length > 0) && (
            <ActionButton
              label={primaryLabel}
              testActionLabel={t("roleEdit.saveAndSyncRoleA11y")}
              variant="primary"
              disabled={!canSubmit || publish.isRunning}
              onPress={() => void executeSave(true)}
              colors={colors}
            />
          )}
        </View>
      </View>
    </>
  );
}
