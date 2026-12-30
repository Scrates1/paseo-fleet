import { flowRoleInfo } from "./dashboard-transition.ts";
import type { DashboardPageProps } from "./dashboard-layout.tsx";
import type { RoleEditorState } from "./dashboard.tsx";
import { DeviceManageBody } from "./device-manage-view.tsx";
import type { HostViewModel } from "./fleet-model.ts";
import { RoleEditBody } from "./role-edit-view.tsx";
import { SharedPromptEditBody } from "./shared-prompt-edit-view.tsx";
import { SkillEditorBody } from "./skill-editor-view.tsx";

export function DashboardRoleDetail(
  page: DashboardPageProps & { roleEditor: Extract<RoleEditorState, { open: true }> },
) {
  const { roleEditor } = page;
  const returnTo = roleEditor.mode === "edit" && roleEditor.returnTo?.sourceEpoch === page.workspace.sourceEpoch
    ? roleEditor.returnTo : undefined;
  const roleId = roleEditor.mode === "edit" ? roleEditor.roleId : null;
  const {
    fleet,
    rpc,
    compact,
    canvasWidth,
    colors,
    roleCloseHandlerRef,
    setRoleDirty,
    setPendingNav,
    setRoleEditor,
    setActiveNav,
    policy,
    setPublishBusy,
    toast,
  } = page.workspace;
  const { kitStore, hostModels, trialSaving, pushHostForKit } = page.kitData;
  const {
    values,
    closeRoleDetail,
    openDuplicateRole,
    openConnectPrivateRepo,
    activeTrialLocale,
    switchTrialLocale,
  } = page.commands;
  const { reloadKitFresh } = page.overview;
  return (
    <RoleEditBody
      key={roleEditor.mode === "edit" ? roleEditor.roleId : roleEditor.instanceKey}
      open
      roleId={roleId}
      intent={roleEditor.mode === "create" ? roleEditor.intent : undefined}
      returnTo={returnTo}
      {...(returnTo && roleId ? flowRoleInfo(returnTo, roleId, page.kitData, page.workspace) : {})}
      initialDraft={roleEditor.mode === "create" ? roleEditor.initialDraft : undefined}
      kit={kitStore.kit}
      writable={kitStore.writable}
      isCheckingWritable={kitStore.isCheckingWritable}
      hubAutoPush={values.hubAutoPush}
      hostModels={hostModels}
      fleetCatalog={fleet.fleetCatalog}
      onRefreshFleetModels={fleet.refreshFleetModels}
      onRefreshHostModels={fleet.refreshHostModels}
      rpc={rpc}
      compact={compact}
      canvasWidth={canvasWidth}
      colors={colors}
      closeHandlerRef={roleCloseHandlerRef}
      onClose={() => {
        if (returnTo) page.kitData.hiddenRestore.flow.returnFromRole(returnTo);
        closeRoleDetail();
      }}
      onSaved={() => {
        if (returnTo && roleId) page.kitData.hiddenRestore.flow.returnFromRole(returnTo, roleId);
        closeRoleDetail();
      }}
      onSwitchRole={(nextRoleId) => {
        setRoleDirty(false);
        setPendingNav(null);
        setRoleEditor({ open: true, mode: "edit", roleId: nextRoleId });
      }}
      onDuplicateRole={openDuplicateRole}
      onConnectPrivateRepo={openConnectPrivateRepo}
      onOpenDeviceManage={(serverId) => {
        if (returnTo) return page.commands.transition.request({ kind: "device", serverId });
        setRoleEditor({ open: false });
        setRoleDirty(false);
        setPendingNav(null);
        setActiveNav("devices");
        fleet.setManagedHost({ serverId, initialTab: "models" });
      }}
      trialLocale={activeTrialLocale}
      trialLocaleBusy={trialSaving || policy.saving}
      onSwitchTrialLocale={(loc) => void switchTrialLocale(loc)}
      onDirtyChange={setRoleDirty}
      onPublishBusyChange={setPublishBusy}
      onGitPublished={kitStore.applyPublishedKit}
      onPushHost={pushHostForKit}
      onClearHostRoleOverride={fleet.clearHostRoleOverride}
      onReloadKit={reloadKitFresh}
      toast={toast}
    />
  );
}

export function DashboardSharedPromptDetail(page: DashboardPageProps) {
  const { rpc, compact, colors, policy, setPublishBusy, toast } = page.workspace;
  const {
    kitStore,
    kitProfiles,
    hostModels,
    trialSaving,
    pushHostForKit,
    promptCloseHandlerRef,
    setPromptDirty,
  } = page.kitData;
  const {
    closePromptDetail,
    openConnectPrivateRepo,
    activeTrialLocale,
    switchTrialLocale,
  } = page.commands;
  const { reloadKitFresh } = page.overview;

  return (
    <SharedPromptEditBody
      kit={kitStore.kit}
      profiles={kitProfiles}
      writable={kitStore.writable}
      isCheckingWritable={kitStore.isCheckingWritable}
      hostModels={hostModels}
      remoteUpdateNotice={kitStore.remoteUpdateNotice}
      rpc={rpc}
      compact={compact}
      colors={colors}
      closeHandlerRef={promptCloseHandlerRef}
      onClose={closePromptDetail}
      onNavigateToSkills={() => page.commands.transition.request("skills")}
      onConnectPrivateRepo={openConnectPrivateRepo}
      trialLocale={activeTrialLocale}
      trialLocaleBusy={trialSaving || policy.saving}
      onSwitchTrialLocale={(loc) => void switchTrialLocale(loc)}
      onDirtyChange={setPromptDirty}
      onPublishBusyChange={setPublishBusy}
      onGitPublished={kitStore.applyPublishedKit}
      onPushHost={pushHostForKit}
      onReloadKit={reloadKitFresh}
      onApplyRemoteUpdate={kitStore.applyRemoteUpdate}
      onDismissRemoteUpdate={kitStore.dismissRemoteUpdate}
      toast={toast}
    />
  );
}

export function DashboardSkillDetail(page: DashboardPageProps) {
  const {
    skillEditor,
    rpc,
    compact,
    canvasWidth,
    colors,
    skillCloseHandlerRef,
    policy,
    setSkillDirty,
    setPublishBusy,
    toast,
  } = page.workspace;
  const { kitStore, kitSkillsList, hostModels, trialSaving, pushHostForKit } = page.kitData;
  const {
    closeSkillDetail,
    openDuplicateSkill,
    openConnectPrivateRepo,
    activeTrialLocale,
    switchTrialLocale,
  } = page.commands;
  const { reloadKitFresh } = page.overview;
  return (
    <SkillEditorBody
      key={
        skillEditor.originalName ??
        ("instanceKey" in skillEditor ? skillEditor.instanceKey : "__create_skill__")
      }
      originalName={skillEditor.originalName}
      initialDraft={"initialDraft" in skillEditor ? skillEditor.initialDraft : undefined}
      kit={kitStore.kit}
      skills={kitSkillsList}
      writable={kitStore.writable}
      hostModels={hostModels}
      remoteUpdateNotice={kitStore.remoteUpdateNotice}
      rpc={rpc}
      compact={compact}
      canvasWidth={canvasWidth}
      colors={colors}
      closeHandlerRef={skillCloseHandlerRef}
      onClose={closeSkillDetail}
      onDuplicateSkill={openDuplicateSkill}
      onConnectPrivateRepo={openConnectPrivateRepo}
      trialLocale={activeTrialLocale}
      trialLocaleBusy={trialSaving || policy.saving}
      onSwitchTrialLocale={(loc) => void switchTrialLocale(loc)}
      onDirtyChange={setSkillDirty}
      onPublishBusyChange={setPublishBusy}
      onGitPublished={kitStore.applyPublishedKit}
      onPushHost={pushHostForKit}
      onReloadKit={reloadKitFresh}
      onApplyRemoteUpdate={kitStore.applyRemoteUpdate}
      onDismissRemoteUpdate={kitStore.dismissRemoteUpdate}
      toast={toast}
    />
  );
}

export function DashboardDeviceDetail(page: DashboardPageProps & { managedModel: HostViewModel }) {
  const { managedModel } = page;
  const { fleet, compact, canvasWidth, colors, policy, hostManageCloseRef, toast } = page.workspace;
  const { kitSkillNames, expectedMcpEnabled } = page.kitData;
  const { values, closeDeviceDetail } = page.commands;
  return (
    <DeviceManageBody
      key={managedModel.host.serverId}
      rpc={page.workspace.rpc}
      open
      initialTab={fleet.managedHost?.initialTab ?? "models"}
      model={managedModel}
      fleetCatalog={fleet.fleetCatalog}
      onRefreshHostModels={fleet.refreshHostModels}
      compact={compact}
      canvasWidth={canvasWidth}
      colors={colors}
      policy={values}
      policySaving={policy.saving}
      kitSkills={kitSkillNames}
      expectedMcpEnabled={expectedMcpEnabled}
      busyThis={fleet.busyMap[managedModel.host.serverId]}
      batchBusy={fleet.batchBusy}
      note={fleet.lastHostNote[managedModel.host.serverId]}
      hostOverrides={fleet.overrides[managedModel.host.serverId]}
      anchorPrompt={fleet.anchorPrompt}
      closeHandlerRef={hostManageCloseRef}
      onClose={closeDeviceDetail}
      onPush={() => void fleet.pushHost(managedModel.host.serverId, false, false, true)}
      onInspect={() =>
        void fleet.inspectSingleHost(managedModel.host.serverId, managedModel.host.label, false)
      }
      onToggleHubPush={(enable) =>
        void fleet.toggleHubAutoPushHost(managedModel.host.serverId, managedModel.host.label, enable)
      }
      onToggleExclude={(exclude) => void fleet.toggleExcludeHost(managedModel.host.serverId, exclude)}
      onRemoveHubHost={(registrationId, label, serverId) =>
        void fleet.removeHubHost(registrationId, label, serverId)
      }
      onSetRoleOverride={(profileId, patch) => {
        const sid = managedModel.host.serverId;
        fleet.setOverrides((old) => ({
          ...old,
          [sid]: { ...old[sid], [profileId]: patch },
        }));
      }}
      onStageRestoreRoleDefault={(profileId) => {
        const sid = managedModel.host.serverId;
        fleet.setOverrides((old) => ({
          ...old,
          [sid]: { ...old[sid], [profileId]: null },
        }));
      }}
      onClearRoleOverride={(profileId) =>
        fleet.clearHostRoleOverride(managedModel.host.serverId, profileId)
      }
      onApplyModelOverrides={(overridePatch) =>
        void fleet.pushHost(managedModel.host.serverId, false, false, false, overridePatch)
      }
      onDiscardModelOverrides={() => fleet.clearAllHostOverrides(managedModel.host.serverId)}
      onConfirmAnchor={fleet.confirmAnchorTarget}
      onCancelAnchor={fleet.cancelAnchorTarget}
      toast={toast}
    />
  );
}
