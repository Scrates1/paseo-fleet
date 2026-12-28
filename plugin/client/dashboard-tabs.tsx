import { copyText } from "@getpaseo/plugin/client/ui";
import { isRepositoryConfigured } from "../shared/settings.ts";
import type { DashboardPageProps } from "./dashboard-layout.tsx";
import { DevicesView } from "./devices-view.tsx";
import { RolesView } from "./roles-view.tsx";
import { SettingsView } from "./settings-view.tsx";
import { SkillsView } from "./skills-view.tsx";

export function DashboardRoles(page: DashboardPageProps) {
  const {
    fleet,
    compact,
    colors,
    toast,
    t,
    setRoleEditor,
    setSkillEditor,
    nextCreateKeyRef,
    policy,
  } = page.workspace;
  const { kitStore, kitProfiles, repoConfigured, hostModels, roleReorder, hiddenRestore, trialSaving } =
    page.kitData;
  const {
    syncableTargets,
    openDuplicateRole,
    openConnectPrivateRepo,
    activeTrialLocale,
    switchTrialLocale,
  } = page.commands;
  const { reloadKitFresh } = page.overview;
  return (
    <RolesView
      kit={kitStore.kit}
      profiles={kitProfiles}
      loading={
        repoConfigured &&
        (kitStore.loading || (!kitStore.kit && !kitStore.needsInit && !kitStore.loadError))
      }
      revalidating={kitStore.revalidating}
      loadError={kitStore.loadError}
      writable={kitStore.writable}
      isCheckingWritable={kitStore.isCheckingWritable}
      hubSupported={fleet.hubDirectory.supported}
      hostModels={hostModels}
      fleetCatalog={fleet.fleetCatalog}
      remoteUpdateNotice={kitStore.remoteUpdateNotice}
      reorder={roleReorder}
      hiddenRestore={hiddenRestore}
      syncableTargetsCount={syncableTargets.length}
      compact={compact}
      canvasWidth={page.workspace.canvasWidth}
      colors={colors}
      onOpenCreateRole={() => {
        if (!kitStore.kit) {
          toast.show(t("nav.loadingKitWait"));
          return;
        }
        setRoleEditor({
          open: true,
          mode: "create",
          instanceKey: `create_${nextCreateKeyRef.current++}`,
        });
      }}
      onOpenCreatePersonalAgent={() => {
        if (!kitStore.kit) {
          toast.show(t("nav.loadingKitWait"));
          return;
        }
        setRoleEditor({
          open: true,
          mode: "create",
          instanceKey: `create_personal_${nextCreateKeyRef.current++}`,
        });
      }}
      onOpenEditRole={(roleId) => {
        if (!kitStore.kit) {
          toast.show(t("nav.loadingKitWait"));
          return;
        }
        setRoleEditor({ open: true, mode: "edit", roleId });
      }}
      onOpenEditSkill={(skillName) => {
        if (!kitStore.kit) {
          toast.show(t("nav.loadingKitWait"));
          return;
        }
        setSkillEditor({ open: true, originalName: skillName });
      }}
      onDuplicateRole={openDuplicateRole}
      onConnectPrivateRepo={openConnectPrivateRepo}
      trialLocale={activeTrialLocale}
      trialLocaleBusy={trialSaving || policy.saving}
      onSwitchTrialLocale={(loc) => void switchTrialLocale(loc)}
      onRetryLoad={() => void kitStore.refreshKit({ manual: true, forceRefresh: true })}
      onApplyRemoteUpdate={kitStore.applyRemoteUpdate}
      onDismissRemoteUpdate={kitStore.dismissRemoteUpdate}
      onReloadKit={reloadKitFresh}
    />
  );
}

export function DashboardSkills(page: DashboardPageProps) {
  const {
    fleet,
    compact,
    colors,
    toast,
    t,
    setSkillEditor,
    setRoleEditor,
    nextCreateKeyRef,
    policy,
  } = page.workspace;
  const {
    kitStore,
    kitSkillsList,
    repoConfigured,
    hostModels,
    roleReorder,
    hiddenRestore,
    trialSaving,
  } = page.kitData;
  const { syncableTargets, openConnectPrivateRepo, activeTrialLocale, switchTrialLocale } =
    page.commands;
  const { reloadKitFresh } = page.overview;
  return (
    <SkillsView
      kit={kitStore.kit}
      skills={kitSkillsList}
      loading={
        repoConfigured &&
        (kitStore.loading || (!kitStore.kit && !kitStore.needsInit && !kitStore.loadError))
      }
      revalidating={kitStore.revalidating}
      loadError={kitStore.loadError}
      writable={kitStore.writable}
      isCheckingWritable={kitStore.isCheckingWritable}
      hubSupported={fleet.hubDirectory.supported}
      hostModels={hostModels}
      fleetCatalog={fleet.fleetCatalog}
      reorder={roleReorder}
      remoteUpdateNotice={kitStore.remoteUpdateNotice}
      hiddenRestore={hiddenRestore}
      syncableTargetsCount={syncableTargets.length}
      compact={compact}
      canvasWidth={page.workspace.canvasWidth}
      colors={colors}
      onOpenCreateSkill={() => {
        if (!kitStore.kit) {
          toast.show(t("nav.loadingKitWait"));
          return;
        }
        setSkillEditor({
          open: true,
          originalName: null,
          instanceKey: `skill_create_${nextCreateKeyRef.current++}`,
        });
      }}
      onOpenEditSkill={(skillName) => {
        if (!kitStore.kit) {
          toast.show(t("nav.loadingKitWait"));
          return;
        }
        setSkillEditor({ open: true, originalName: skillName });
      }}
      onOpenEditRole={(roleId) => {
        if (!kitStore.kit) {
          toast.show(t("nav.loadingKitWait"));
          return;
        }
        setRoleEditor({ open: true, mode: "edit", roleId });
      }}
      onConnectPrivateRepo={openConnectPrivateRepo}
      trialLocale={activeTrialLocale}
      trialLocaleBusy={trialSaving || policy.saving}
      onSwitchTrialLocale={(loc) => void switchTrialLocale(loc)}
      onRetryLoad={() => void kitStore.refreshKit({ manual: true, forceRefresh: true })}
      onApplyRemoteUpdate={kitStore.applyRemoteUpdate}
      onDismissRemoteUpdate={kitStore.dismissRemoteUpdate}
      onReloadKit={reloadKitFresh}
    />
  );
}

export function DashboardDevices(page: DashboardPageProps) {
  const { fleet, policy, compact, colors, toast, t } = page.workspace;
  const { hostModels, kitStore } = page.kitData;
  const {
    fleetObsSettled,
    syncableTargets,
    batchPushUrgent,
    attentionCount,
    syncedCount,
    unconfirmedCount,
    offlineOrExcludedCount,
    anyBusy,
    backgroundSyncing,
    values,
  } = page.commands;
  const { visibleModels, retryableFailedIds } = page.overview;
  return (
    <DevicesView
      hubSupported={fleet.hubDirectory.supported}
      hubLoaded={fleet.hubLoaded}
      hubLoadError={fleet.hubLoadError}
      obsSettled={fleetObsSettled}
      hostModels={hostModels}
      visibleModels={visibleModels}
      syncableTargetsCount={syncableTargets.length}
      batchPushUrgent={batchPushUrgent}
      attentionCount={attentionCount}
      syncedCount={syncedCount}
      unconfirmedCount={unconfirmedCount}
      offlineOrExcludedCount={offlineOrExcludedCount}
      filter={fleet.filter}
      search={fleet.search}
      anyBusy={anyBusy}
      batchBusy={fleet.batchBusy}
      backgroundSyncing={backgroundSyncing}
      refreshing={fleet.refreshing}
      policySaving={policy.saving}
      busyMap={fleet.busyMap}
      lastHostNote={fleet.lastHostNote}
      batchProgress={fleet.batchProgress}
      batchOutcome={fleet.batchOutcome}
      retryableFailedIds={retryableFailedIds}
      addHostOpen={fleet.addHostOpen}
      addHostLabel={fleet.addHostLabel}
      addHostConnection={fleet.addHostConnection}
      addHostSaving={fleet.addHostSaving}
      addHostError={fleet.addHostError}
      hubAutoPush={values.hubAutoPush}
      compact={compact}
      colors={colors}
      onChangeFilter={fleet.setFilter}
      onChangeSearch={fleet.setSearch}
      onBatchPush={(ids) => void fleet.runBatchPush(syncableTargets, ids)}
      onDismissBatchOutcome={() => fleet.setBatchOutcome(null)}
      onOpenAddHost={() => {
        fleet.setAddHostError(null);
        fleet.setAddHostOpen(true);
      }}
      onCloseAddHost={fleet.closeAddHostModal}
      onChangeAddHostLabel={(text) => {
        fleet.setAddHostLabel(text);
        fleet.setAddHostError(null);
      }}
      onChangeAddHostConnection={(text) => {
        fleet.setAddHostConnection(text);
        fleet.setAddHostError(null);
      }}
      onSubmitAddHost={() => void fleet.submitAddHost(values.hubAutoPush)}
      onCopyPairCommand={() => {
        void copyText("paseo pair --relay")
          .then(() => toast.show(t("devices.pairCommandCopied")))
          .catch(() => toast.error(t("common.copyFailed")));
      }}
      onRetryHubConnect={() =>
        void fleet.refreshAllNow(() =>
          kitStore.refreshKit({ manual: false, forceRefresh: true, forceOverwrite: false }),
        )
      }
      onOpenManage={(serverId, initialTab = "models") => {
        if (fleet.addHostOpen) fleet.closeAddHostModal();
        fleet.setManagedHost({ serverId, initialTab });
      }}
      onPushHost={(serverId) => void fleet.pushHost(serverId, false, false, true)}
      onInspectHost={(serverId, label) => void fleet.inspectSingleHost(serverId, label, false)}
      onToggleExclude={(serverId, exclude) => void fleet.toggleExcludeHost(serverId, exclude)}
    />
  );
}

export function DashboardSettings(page: DashboardPageProps) {
  const {
    highlightRepo,
    sourceEpoch,
    rpc,
    compact,
    colors,
    setMcpDirty,
    setPolicySettingsDirty,
    setPublishBusy,
    setHighlightRepo,
    prevRepoBranchRef,
    fleet,
    toast,
  } = page.workspace;
  const { kitStore, kitInitDraft, hostModels, setUpstreamDirty, pushHostForKit } = page.kitData;
  const { requestNavSwitch } = page.commands;
  const { reloadKitFresh } = page.overview;
  return (
    <SettingsView
      kit={kitStore.kit}
      loading={kitStore.loading}
      loadError={kitStore.loadError}
      writable={kitStore.writable}
      isCheckingWritable={kitStore.isCheckingWritable}
      revalidating={kitStore.revalidating}
      needsInit={kitStore.needsInit}
      initKind={kitStore.initKind}
      initBusy={kitStore.initBusy}
      initError={kitStore.initError}
      initErrorCode={kitStore.initErrorCode}
      initDraft={kitInitDraft}
      highlightRepo={highlightRepo}
      hostModels={hostModels}
      sourceEpoch={sourceEpoch}
      rpc={rpc}
      compact={compact}
      colors={colors}
      onMcpDirtyChange={setMcpDirty}
      onUpstreamDirtyChange={setUpstreamDirty}
      onPolicyDirtyChange={setPolicySettingsDirty}
      onPublishBusyChange={setPublishBusy}
      onGitPublished={kitStore.applyPublishedKit}
      onPushHost={pushHostForKit}
      onTestAndRefreshGit={() =>
        void kitStore.refreshKit({ manual: true, forceRefresh: true, forceOverwrite: false })
      }
      onInitRepo={(opts) => kitStore.initKitRepo(opts)}
      onReloadKit={reloadKitFresh}
      onNavigateTab={(tab) => requestNavSwitch(tab)}
      onPolicySaved={(saved) => {
        if (isRepositoryConfigured(saved.repository)) {
          setHighlightRepo(false);
        }
        const nextKey = `${saved.repository}|${saved.branch}|${saved.locale ?? ""}`;
        if (nextKey === prevRepoBranchRef.current) {
          void fleet.refreshHubDirectory(false);
        }
      }}
      toast={toast}
    />
  );
}
