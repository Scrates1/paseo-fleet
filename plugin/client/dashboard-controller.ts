import { type PluginScreenProps, useSettings } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import type { KitSkillItem } from "../shared/contracts.ts";
import { DEFAULT_SHARED_PROFILES } from "../shared/manifest.ts";
import { type EnrollmentPolicy, isRepositoryConfigured, policySettings } from "../shared/settings.ts";
import { createEditorActions, createNavSwitch, createTrialActions } from "./dashboard-actions.ts";
import { buildNavigationItems, describeFleetHealth, resolveInitialNav } from "./dashboard-model.ts";
import { createTransition, type Destination } from "./dashboard-transition.ts";
import type { PromptEditorState, RoleEditorState, SkillEditorState } from "./dashboard.tsx";
import type { HostViewModel, HubSourceInfo } from "./fleet-model.ts";
import {
  buildHubHosts,
  computeFleetStats,
  computeFleetTargetRevision,
  deriveHostViewModel,
  sortHostModels,
} from "./fleet-model.ts";
import { type UpstreamLocale, useFleetTranslation } from "./i18n.ts";
import { useKitInitDraft } from "./kit-init-card.tsx";
import type { KitProfile } from "./kit-model.ts";
import type { HostPushExecutor } from "./kit-publish-runner.ts";
import type { KitStoreState } from "./kit-store.ts";
import { clearKitMemoryOnly, useKitStore } from "./kit-store.ts";
import { getSharedPolicy, publishSharedPolicy } from "./observer-state.ts";
import { FALLBACK_COLORS } from "./ui-primitives.tsx";
import { useFleetController } from "./use-fleet-controller.ts";
import { useHiddenUpstreamController } from "./use-hidden-upstream.ts";
import { useManagerRpc } from "./use-manager-rpc.ts";
import { useRoleReorderController } from "./use-role-reorder.ts";
import { orderProgress, roleProgress, skillProgress } from "./workflow-viewport.ts";
import type { WorkspaceNav } from "./workspace-nav-rail.tsx";

export function useWorkspaceState(props: Partial<PluginScreenProps> | undefined) {
  const { t, locale, upstreamLocale } = useFleetTranslation();
  const colors = props?.theme?.colors ?? FALLBACK_COLORS;
  const compact = props?.layout?.compact ?? false;
  const policy = useSettings(policySettings);
  const rpc = useManagerRpc();
  const toast = useToast();

  const fleet = useFleetController({ rpc, policy, toast, t, locale });

  // Unified Left-Nav Workspace state (>12 state slots after hubSlot before useKitStore!)
  const [activeNav, setActiveNav] = useState<WorkspaceNav>(() => resolveInitialNav(props?.params?.tab));
  const [pendingNav, setPendingNav] = useState<Destination | null>(null);
  const [roleEditor, setRoleEditor] = useState<RoleEditorState>(() =>
    props?.params?.tab === "roles" && props.params.create === "personal"
      ? { open: true, mode: "create", intent: "personal", instanceKey: "initial" }
      : { open: false },
  );
  const [roleDirty, setRoleDirty] = useState(false);
  const [skillEditor, setSkillEditor] = useState<SkillEditorState>({
    open: false,
    originalName: null,
  });
  const [skillDirty, setSkillDirty] = useState(false);
  const [mcpDirty, setMcpDirty] = useState(false);
  const [policySettingsDirty, setPolicySettingsDirty] = useState(false);
  const [publishBusy, setPublishBusy] = useState(false);
  const [sourceEpoch, setSourceEpoch] = useState(0);
  const [canvasWidth, setCanvasWidth] = useState(0);
  const [highlightRepo, setHighlightRepo] = useState(false);

  // Refs (allocated strictly before any early return)
  const isDraftActiveRef = useRef(false);
  const roleCloseHandlerRef = useRef<(() => void) | null>(null);
  const skillCloseHandlerRef = useRef<(() => void) | null>(null);
  const hostManageCloseRef = useRef<(() => void) | null>(null);
  const prevRepoBranchRef = useRef<string | null>(null);
  const prevParamsRef = useRef<PluginScreenProps["params"] | undefined>(props?.params);
  const prevParamTabRef = useRef<string | undefined>(props?.params?.tab);
  const nextCreateKeyRef = useRef(1);
  const requestNavSwitchRef = useRef<(next: Destination) => void>(() => {});
  return {
    fleet,
    publishBusy,
    policy,
    rpc,
    isDraftActiveRef,
    toast,
    t,
    locale,
    upstreamLocale,
    setPublishBusy,
    activeNav,
    roleEditor,
    skillEditor,
    mcpDirty,
    prevParamsRef,
    prevParamTabRef,
    setActiveNav,
    requestNavSwitchRef,
    prevRepoBranchRef,
    setRoleEditor,
    setRoleDirty,
    setSkillEditor,
    setSkillDirty,
    setSourceEpoch,
    pendingNav,
    roleDirty,
    skillDirty,
    policySettingsDirty,
    setPendingNav,
    colors,
    nextCreateKeyRef,
    setHighlightRepo,
    roleCloseHandlerRef,
    skillCloseHandlerRef,
    hostManageCloseRef,
    setMcpDirty,
    setPolicySettingsDirty,
    compact,
    highlightRepo,
    sourceEpoch,
    canvasWidth,
    setCanvasWidth,
  };
}

export function useWorkspaceKit({
  fleet,
  publishBusy,
  policy,
  rpc,
  isDraftActiveRef,
  toast,
  t,
  upstreamLocale,
  setPublishBusy,
  requestNavSwitchRef,
  roleEditor,
  skillEditor,
  mcpDirty,
}: ReturnType<typeof useWorkspaceState>) {
  fleet.publishInFlightRef.current = publishBusy;
  if (policy.status === "ready") {
    publishSharedPolicy(policy.values);
  }

  const cachedPolicyValues = policy.status === "loading" ? getSharedPolicy() : null;
  const readyValues: EnrollmentPolicy | null =
    policy.status === "ready" ? policy.values : cachedPolicyValues;
  const repoConfigured = Boolean(readyValues && isRepositoryConfigured(readyValues.repository));
  const repoBranchKey = readyValues
    ? `${readyValues.repository}|${readyValues.branch}|${readyValues.locale ?? ""}`
    : null;
  const kitSourceKey =
    readyValues && repoConfigured
      ? `${readyValues.repository}|${readyValues.branch}|${readyValues.locale ?? ""}|${fleet.hubDirectory.supported ? "1" : "0"}`
      : "";

  const kitStore = useKitStore({
    rpc,
    enabled: Boolean(readyValues && repoConfigured && fleet.hubLoaded),
    sourceKey: kitSourceKey,
    isDraftActiveRef,
    publishInFlightRef: fleet.publishInFlightRef,
    onHubSourceUpdated: fleet.handleHubSourceFromKit,
    toast,
    t,
  });

  // Additional Phase 4B hooks placed strictly AFTER useKitStore so kitSlot invariants stay intact!
  const [upstreamDirty, setUpstreamDirty] = useState(false);
  const [trialSaving, setTrialSaving] = useState(false);
  const kitInitDraft = useKitInitDraft(upstreamLocale);
  const promptWorkspace = usePromptEditorWorkspaceState();

  // Derived fleet models computed early so controllers receive live hostModels cleanly.
  const hubSource = fleet.hubDirectory.hubSource;
  const { kitProfiles, kitSkillsList, kitSkillNames, expectedMcpEnabled } = getKitContent(
    kitStore,
    hubSource,
  );

  const hostModels = getWorkspaceHosts(fleet, readyValues, kitProfiles.length, expectedMcpEnabled);
  const pushHostForKit = createHostPushExecutor(fleet);

  const roleReorder = useRoleReorderController({
    kit: kitStore.kit,
    remoteChanged: Boolean(kitStore.remoteUpdateNotice),
    writable: kitStore.writable,
    hostModels,
    fleetCatalog: fleet.fleetCatalog,
    rpc,
    onPublishBusyChange: setPublishBusy,
    onGitPublished: kitStore.applyPublishedKit,
    onPushHost: pushHostForKit,
    isProgressVisible: () => hiddenRestore.flow.ui.viewport.isVisible(orderProgress),
    toast,
    t,
  });

  const hiddenRestore = useHiddenUpstreamController({
    priority: roleReorder.priority,
    onRequestLatest: () => requestNavSwitchRef.current({ kind: "latest" }),
    remoteChanged: Boolean(kitStore.remoteUpdateNotice),
    kit: kitStore.kit,
    writable: kitStore.writable,
    hostModels,
    rpc,
    onPublishBusyChange: setPublishBusy,
    onGitPublished: kitStore.applyPublishedKit,
    onPushHost: pushHostForKit,
    isProgressVisible: (kind, skillName) => {
      const source = kind === "workflow" ? skillName : kind === "role" ? roleProgress : skillProgress;
      return !!source && hiddenRestore.flow.ui.viewport.isVisible(source);
    },
    toast,
    t,
  });

  isDraftActiveRef.current = isAnyKitDraftActive({
    roleOpen: roleEditor.open,
    skillOpen: skillEditor.open,
    promptOpen: promptWorkspace.promptEditor.open,
    reorderActive: roleReorder.active,
    mcpDirty,
    upstreamDirty,
    publishBusy,
    flowCount: hiddenRestore.flow.count,
    confirmRoleId: hiddenRestore.confirmRoleId,
    confirmSkillName: hiddenRestore.confirmSkillName,
  });

  return {
    ...promptWorkspace,
    repoBranchKey,
    roleReorder,
    hiddenRestore,
    managedHostDirty: hasHostDraft(fleet),
    upstreamDirty,
    readyValues,
    hostModels,
    kitStore,
    kitSkillsList,
    trialSaving,
    setTrialSaving,
    repoConfigured,
    hubSource,
    setUpstreamDirty,
    kitInitDraft,
    kitProfiles,
    pushHostForKit,
    kitSkillNames,
    expectedMcpEnabled,
  };
}

export function useWorkspaceNavigationEffects(
  props: Partial<PluginScreenProps> | undefined,
  {
    prevParamsRef,
    prevParamTabRef,
    policy,
    setActiveNav,
    requestNavSwitchRef,
    prevRepoBranchRef,
    fleet,
    setRoleEditor,
    setRoleDirty,
    setSkillEditor,
    setSkillDirty,
    setSourceEpoch,
    pendingNav,
    roleDirty,
    skillDirty,
    mcpDirty,
    policySettingsDirty,
    setPendingNav,
  }: ReturnType<typeof useWorkspaceState>,
  {
    repoBranchKey,
    roleReorder,
    hiddenRestore,
    managedHostDirty,
    upstreamDirty,
    promptDirty,
    setPromptEditor,
    setPromptDirty,
  }: ReturnType<typeof useWorkspaceKit>,
) {
  // React to Command Center / deep-link param changes (works before policy ready AND on repeated same-tab deep links).
  const paramsObj = props?.params;
  const paramTab = paramsObj?.tab;
  useEffect(() => {
    const paramsChanged = paramsObj !== prevParamsRef.current || paramTab !== prevParamTabRef.current;
    if (!paramsChanged) return;
    prevParamsRef.current = paramsObj;
    prevParamTabRef.current = paramTab;
    if (!paramTab) return;
    const targetNav = resolveInitialNav(paramTab);
    if (policy.status !== "ready") {
      setActiveNav(targetNav);
      return;
    }
    requestNavSwitchRef.current(targetNav === "roles" && paramsObj?.create === "personal"
      ? { kind: "personal" } : targetNav);
  }, [paramsObj, paramTab, policy.status]);

  // Invalidate SWR kit cache & close open drafts when repository/branch changes.
  useEffect(() => {
    if (!repoBranchKey) return;
    if (prevRepoBranchRef.current === null) {
      prevRepoBranchRef.current = repoBranchKey;
      return;
    }
    if (prevRepoBranchRef.current === repoBranchKey) return;
    prevRepoBranchRef.current = repoBranchKey;
    clearKitMemoryOnly();
    fleet.resetInspectionsForSourceChange();
    setRoleEditor({ open: false });
    setRoleDirty(false);
    setPromptEditor({ open: false });
    setPromptDirty(false);
    setSkillEditor({ open: false, originalName: null });
    setSkillDirty(false);
    roleReorder.cancel(true);
    hiddenRestore.reset();
    setSourceEpoch((n) => n + 1);
    void fleet.refreshHubDirectory(false).then((latestDir) => {
      if (latestDir?.supported) {
        const online = buildHubHosts(latestDir).filter(
          (h) => h.status === "online" && h.hasRealServerId && !h.autoAligning,
        );
        for (const target of online) {
          void fleet.inspectHostRef.current(target.serverId, target.label, true);
        }
      }
    });
  }, [repoBranchKey]);

  // Auto-clear pendingNav once all dirty state is saved or discarded.
  const anyUnsaved = hasAnyUnsavedDraft({
    roleDirty,
    promptDirty,
    managedHostDirty,
    skillDirty,
    reorderDirty: roleReorder.dirty,
    flowCount: hiddenRestore.flow.count,
    mcpDirty,
    upstreamDirty,
    policySettingsDirty,
  });
  useEffect(() => {
    if (pendingNav && !anyUnsaved) {
      setPendingNav(null);
    }
  }, [pendingNav, anyUnsaved]);
}

export function useWorkspacePolling(
  workspace: ReturnType<typeof useWorkspaceState>,
  kitData: ReturnType<typeof useWorkspaceKit>,
) {
  const { fleet, rpc } = workspace;
  const hasConnectingHost = fleet.hubHosts.some((h) => !h.hasRealServerId || h.status === "connecting");
  const hasAutoAligningHost = fleet.hubHosts.some((h) => Boolean(h.autoAligning));
  const paused = shouldPauseBackgroundPolling(workspace, kitData);

  // Background polling — strictly paused whenever any editor, reorder mode, or draft is active.
  useEffect(() => {
    let cancelled = false;
    const intervalMs = hasConnectingHost || hasAutoAligningHost ? 3000 : 15000;
    const timer = setInterval(() => {
      if (cancelled || paused || fleet.publishInFlightRef.current || fleet.isAnyOperationBusy()) {
        return;
      }
      void fleet.runBackgroundPollTick(() => cancelled);
    }, intervalMs);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [rpc, hasConnectingHost, hasAutoAligningHost, paused]);
}

export function createWorkspaceCommands(
  kitData: ReturnType<typeof useWorkspaceKit>,
  workspace: ReturnType<typeof useWorkspaceState>,
) {
  const { readyValues, hostModels, kitStore } = kitData;
  const { fleet, publishBusy, upstreamLocale } = workspace;
  const values = readyValues!;
  const pushingServerIds = new Set<string>();
  for (const [sid, state] of Object.entries(fleet.busyMap)) {
    if (state?.operation === "hub_push") pushingServerIds.add(sid);
  }
  for (const m of hostModels) {
    if (m.host.autoAligning) pushingServerIds.add(m.host.serverId);
  }
  const pushingDevicesCount = pushingServerIds.size;
  const backgroundSyncing = fleet.batchBusy || pushingDevicesCount > 0;
  const anyBusy = fleet.batchBusy || publishBusy || Object.keys(fleet.busyMap).length > 0;
  const stats = computeFleetStats(hostModels);
  const {
    syncableTargets,
    attentionCount,
    syncedCount,
    unconfirmedCount,
    offlineOrExcludedCount,
    onlineActiveCount,
    managedTotalCount,
  } = stats;

  const fleetObsSettled = !fleet.initialObsFetching;
  const batchPushUrgent =
    fleetObsSettled &&
    syncableTargets.some(
      (m) =>
        m.needsAttention ||
        m.isUnconfirmed ||
        m.autoAdaptableBlockers.length > 0 ||
        m.hasPendingOverrideEdits,
    );

  const actionInputs = { ...workspace, ...kitData };
  const editorActions = createEditorActions(actionInputs);
  const trialActions = createTrialActions(actionInputs);

  function openConnectPrivateRepo() {
    workspace.setHighlightRepo(true);
    requestNavSwitch("settings");
  }

  const activeTrialLocale: UpstreamLocale =
    values.locale ?? kitStore.kit?.upstream?.locale ?? upstreamLocale;

  const switchTab = createNavSwitch({ ...actionInputs, ...editorActions });
  const transition = createTransition(workspace, kitData, switchTab);
  const requestNavSwitch = transition.request;
  workspace.requestNavSwitchRef.current = requestNavSwitch;
  return {
    ...editorActions,
    transition,
    ...trialActions,
    fleetObsSettled,
    syncableTargets,
    managedTotalCount,
    backgroundSyncing,
    pushingDevicesCount,
    attentionCount,
    onlineActiveCount,
    syncedCount,
    offlineOrExcludedCount,
    requestNavSwitch,
    openConnectPrivateRepo,
    activeTrialLocale,
    batchPushUrgent,
    unconfirmedCount,
    anyBusy,
    values,
  };
}

export function getWorkspaceOverview(
  { fleet, activeNav, roleEditor, skillEditor, t }: ReturnType<typeof useWorkspaceState>,
  {
    hostModels,
    repoConfigured,
    kitStore,
    hubSource,
    hiddenRestore,
    promptEditor,
  }: ReturnType<typeof useWorkspaceKit>,
  {
    fleetObsSettled,
    syncableTargets,
    managedTotalCount,
    backgroundSyncing,
    pushingDevicesCount,
    attentionCount,
    onlineActiveCount,
    syncedCount,
    offlineOrExcludedCount,
  }: ReturnType<typeof createWorkspaceCommands>,
) {
  const visibleModels = filterVisibleHostModels(
    hostModels,
    fleet.search,
    fleet.filter,
    fleetObsSettled,
  );

  const managedModel = fleet.managedHost
    ? (hostModels.find((m) => m.host.serverId === fleet.managedHost!.serverId) ?? null)
    : null;

  const retryableFailedIds = fleet.batchOutcome
    ? fleet.batchOutcome.failedServerIds.filter((id) =>
        syncableTargets.some((m) => m.host.serverId === id),
      )
    : [];

  const isRoleDetailOpen = roleEditor.open;
  const isPromptDetailOpen = activeNav === "roles" && !isRoleDetailOpen && promptEditor.open;
  const isSkillDetailOpen = activeNav === "skills" && skillEditor.open;
  const isDeviceDetailOpen = activeNav === "devices" && Boolean(fleet.managedHost && managedModel);
  const isFullHeightDetail =
    isRoleDetailOpen || isPromptDetailOpen || isSkillDetailOpen || isDeviceDetailOpen;

  fleet.setAnchorPromptChecker((sid) => {
    if (activeNav !== "devices") return false;
    if (isRoleDetailOpen || isPromptDetailOpen || isSkillDetailOpen) return false;
    if (isDeviceDetailOpen) return managedModel?.host.serverId === sid;
    return true;
  });

  const isInlineAnchorVisible = Boolean(
    isDeviceDetailOpen && managedModel && fleet.anchorPrompt?.serverId === managedModel.host.serverId,
  );
  const standaloneAnchorPrompt =
    fleet.anchorPrompt && !isInlineAnchorVisible ? fleet.anchorPrompt : null;

  const fleetHealthSummary = describeFleetHealth({
    repoConfigured,
    t,
    kitStore,
    fleet,
    managedTotalCount,
    fleetObsSettled,
    backgroundSyncing,
    pushingDevicesCount,
    attentionCount,
    onlineActiveCount,
    syncedCount,
    offlineOrExcludedCount,
  });

  // Cold-boot-safe nav counts: count ACTIVE roles & skills only (excluding hidden upstream items),
  // and omit until real repository/directory data has arrived.
  const navItems = buildNavigationItems({
    kitStore,
    hubSource,
    fleet,
    hostModels,
    t,
    fleetObsSettled,
    attentionCount,
  });

  if (hiddenRestore.flow.running) {
    const skills = navItems.find((item) => item.id === "skills");
    if (skills) skills.spinning = true;
  }

  const reloadKitFresh = async () => {
    const res = await kitStore.refreshKit({
      manual: true,
      forceRefresh: true,
      forceOverwrite: true,
    });
    return Boolean(res && !res.stale && res.baseRevision);
  };
  return {
    isRoleDetailOpen,
    isPromptDetailOpen,
    reloadKitFresh,
    isSkillDetailOpen,
    isDeviceDetailOpen,
    visibleModels,
    retryableFailedIds,
    managedModel,
    navItems,
    fleetHealthSummary,
    isFullHeightDetail,
    standaloneAnchorPrompt,
  };
}

function usePromptEditorWorkspaceState() {
  const [state, setState] = useState<{ open: boolean; dirty: boolean; copied: boolean }>({
    open: false,
    dirty: false,
    copied: false,
  });
  const refs = useRef({
    close: { current: null as (() => void) | null },
    timer: { current: null as ReturnType<typeof setTimeout> | null },
  });

  useEffect(() => {
    return () => {
      if (refs.current.timer.current) clearTimeout(refs.current.timer.current);
    };
  }, []);

  const promptEditor: PromptEditorState = { open: state.open };
  const setPromptEditor: React.Dispatch<React.SetStateAction<PromptEditorState>> = (next) =>
    setState((prev) => {
      const resolved = typeof next === "function" ? next({ open: prev.open }) : next;
      return prev.open === resolved.open ? prev : { ...prev, open: resolved.open };
    });
  const setPromptDirty: React.Dispatch<React.SetStateAction<boolean>> = (next) =>
    setState((prev) => {
      const resolved = typeof next === "function" ? next(prev.dirty) : next;
      return prev.dirty === resolved ? prev : { ...prev, dirty: resolved };
    });
  const setPromptCopied: React.Dispatch<React.SetStateAction<boolean>> = (next) =>
    setState((prev) => {
      const resolved = typeof next === "function" ? next(prev.copied) : next;
      return prev.copied === resolved ? prev : { ...prev, copied: resolved };
    });

  return {
    promptEditor,
    setPromptEditor,
    promptDirty: state.dirty,
    setPromptDirty,
    promptCopied: state.copied,
    setPromptCopied,
    promptCloseHandlerRef: refs.current.close,
    promptCopyTimerRef: refs.current.timer,
  };
}

function createHostPushExecutor(fleet: ReturnType<typeof useFleetController>): HostPushExecutor {
  return (serverId, opts) =>
    fleet.pushHostDetailed(
      serverId,
      Boolean(opts?.allowHomeAnchor),
      true,
      false,
      opts?.overridePatch,
      false,
      true,
    );
}

function isAnyKitDraftActive(flags: {
  roleOpen: boolean;
  skillOpen: boolean;
  promptOpen: boolean;
  reorderActive: boolean;
  mcpDirty: boolean;
  upstreamDirty: boolean;
  publishBusy: boolean;
  flowCount: number;
  confirmRoleId: string | null;
  confirmSkillName: string | null;
}): boolean {
  return Boolean(
    flags.roleOpen ||
      flags.skillOpen ||
      flags.promptOpen ||
      flags.reorderActive ||
      flags.mcpDirty ||
      flags.upstreamDirty ||
      flags.publishBusy ||
      flags.flowCount ||
      flags.confirmRoleId ||
      flags.confirmSkillName,
  );
}

function hasAnyUnsavedDraft(flags: {
  roleDirty: boolean;
  promptDirty: boolean;
  managedHostDirty: boolean;
  skillDirty: boolean;
  reorderDirty: boolean;
  flowCount: number;
  mcpDirty: boolean;
  upstreamDirty: boolean;
  policySettingsDirty: boolean;
}): boolean {
  return Boolean(
    flags.roleDirty ||
      flags.promptDirty ||
      flags.managedHostDirty ||
      flags.skillDirty ||
      flags.reorderDirty ||
      flags.flowCount ||
      flags.mcpDirty ||
      flags.upstreamDirty ||
      flags.policySettingsDirty,
  );
}

function shouldPauseBackgroundPolling(
  workspace: ReturnType<typeof useWorkspaceState>,
  kitData: ReturnType<typeof useWorkspaceKit>,
): boolean {
  const { fleet, roleEditor, skillEditor, mcpDirty, policySettingsDirty } = workspace;
  const { roleReorder, upstreamDirty, hiddenRestore, promptEditor } = kitData;
  return Boolean(
    roleEditor.open ||
      promptEditor.open ||
      skillEditor.open ||
      roleReorder.active ||
      hiddenRestore.flow.count > 0 ||
      fleet.managedHost ||
      fleet.addHostOpen ||
      fleet.anchorPrompt ||
      mcpDirty ||
      upstreamDirty ||
      policySettingsDirty,
  );
}

function filterVisibleHostModels(
  hostModels: readonly HostViewModel[],
  search: string,
  filter: string,
  fleetObsSettled: boolean,
): HostViewModel[] {
  const normalizedSearch = search.trim().toLowerCase();
  return sortHostModels(
    hostModels.filter((m) => {
      if (
        normalizedSearch &&
        !m.host.label.toLowerCase().includes(normalizedSearch) &&
        !m.host.serverId.toLowerCase().includes(normalizedSearch)
      ) {
        return false;
      }
      if (filter === "attention") return fleetObsSettled && m.needsAttention;
      if (filter === "synced") return m.isConfirmedSynced;
      if (filter === "unconfirmed") return m.isUnconfirmed;
      if (filter === "offline_excluded") return !m.online || m.excluded;
      return true;
    }),
  );
}

function getKitContent(kitStore: KitStoreState, hubSource: HubSourceInfo | null) {
  const kitProfiles: KitProfile[] =
    kitStore.kit?.profiles && kitStore.kit.profiles.length > 0
      ? (kitStore.kit.profiles as KitProfile[])
      : hubSource?.profiles && hubSource.profiles.length > 0
        ? (hubSource.profiles as KitProfile[])
        : (DEFAULT_SHARED_PROFILES as KitProfile[]);
  const kitSkillsList: KitSkillItem[] = kitStore.kit?.skills ?? [];
  const kitSkillNames =
    kitSkillsList.length > 0
      ? kitSkillsList.map((s) => s.name)
      : hubSource?.skills && hubSource.skills.length > 0
        ? hubSource.skills
        : [];
  const expectedMcpEnabled = kitStore.kit?.enablePaseoTools ?? hubSource?.enablePaseoTools ?? true;

  return { kitProfiles, kitSkillsList, kitSkillNames, expectedMcpEnabled };
}

function getWorkspaceHosts(
  fleet: ReturnType<typeof useFleetController>,
  readyValues: EnrollmentPolicy | null,
  profileCount: number,
  expectedMcpEnabled: boolean,
) {
  const hubSource = fleet.hubDirectory.hubSource;
  const { revision: fleetTargetRevision, observedAt: fleetTargetObservedAt } =
    computeFleetTargetRevision(fleet.cache, hubSource);

  return readyValues
    ? fleet.hubHosts.map((h) =>
        deriveHostViewModel({
          host: h,
          observation: fleet.cache[h.serverId],
          live: fleet.inspection[h.serverId],
          inspectState: fleet.inspectStatus[h.serverId],
          policy: readyValues,
          hubProfilesCount: profileCount,
          expectedMcpEnabled,
          fleetTargetRevision,
          fleetTargetObservedAt,
          pendingOverrides: fleet.overrides[h.serverId],
        }),
      )
    : [];
}

function hasHostDraft(fleet: ReturnType<typeof useFleetController>) {
  return Boolean(
    fleet.managedHost &&
      fleet.busyMap[fleet.managedHost.serverId]?.operation !== "hub_push" &&
      Object.keys(fleet.overrides[fleet.managedHost.serverId] ?? {}).length > 0,
  );
}
