import React, { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { useSettings, type PluginScreenProps } from "@getpaseo/plugin/client";
import {
  ScrollView,
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  copyText,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { DEFAULT_SHARED_PROFILES } from "../shared/manifest.ts";
import {
  DEFAULT_UPSTREAM_BRANCH,
  DEFAULT_UPSTREAM_REPOSITORY,
  isRepositoryConfigured,
  policySettings,
  type EnrollmentPolicy,
} from "../shared/settings.ts";
import type { KitSkillItem } from "../shared/contracts.ts";
import { useManagerRpc } from "./use-manager-rpc.ts";
import { useFleetTranslation, type UpstreamLocale } from "./i18n.ts";
import { ActionButton, FALLBACK_COLORS, InlineBanner } from "./ui-primitives.tsx";
import {
  buildHubHosts,
  computeFleetStats,
  computeFleetTargetRevision,
  deriveHostViewModel,
  sortHostModels,
} from "./fleet-model.ts";
import { AnchorPromptModal } from "./host-modals.tsx";
import type { KitProfile } from "./kit-model.ts";
import { KitInitCard, useKitInitDraft } from "./kit-init-card.tsx";
import { clearKitMemoryOnly, useKitStore } from "./kit-store.ts";
import { getSharedPolicy, publishSharedPolicy } from "./observer-state.ts";
import { useFleetController } from "./use-fleet-controller.ts";
import { useHiddenUpstreamController } from "./use-hidden-upstream.ts";
import { useRoleReorderController } from "./use-role-reorder.ts";
import {
  WorkspaceCompactBar,
  WorkspaceNavRail,
  type FleetHealthSummary,
  type WorkspaceNav,
  type WorkspaceNavItem,
} from "./workspace-nav-rail.tsx";
import { RolesView } from "./roles-view.tsx";
import { RoleEditBody } from "./role-edit-view.tsx";
import { SkillsView } from "./skills-view.tsx";
import { SkillEditorBody } from "./skill-editor-view.tsx";
import { DevicesView } from "./devices-view.tsx";
import { DeviceManageBody } from "./device-manage-view.tsx";
import { SettingsView } from "./settings-view.tsx";

export type { WorkspaceNav };

type RoleEditorState =
  | { open: false }
  | { open: true; mode: "edit"; roleId: string }
  | { open: true; mode: "create"; instanceKey: string; initialDraft?: Partial<KitProfile> };

type SkillEditorState =
  | { open: false; originalName: null }
  | { open: true; originalName: string }
  | {
      open: true;
      originalName: null;
      instanceKey: string;
      initialDraft?: { name: string; skillMd: string };
    };

function resolveInitialNav(raw?: string): WorkspaceNav {
  if (raw === "skills" || raw === "devices" || raw === "settings" || raw === "roles") {
    return raw;
  }
  return "roles";
}

function generateDuplicateSkillSlug(baseName: string, existingNames: readonly string[]): string {
  const used = new Set(existingNames);
  const base = `${baseName.slice(0, 56)}-copy`;
  if (!used.has(base)) return base;
  for (let i = 2; i < 100; i++) {
    const candidate = `${baseName.slice(0, 52)}-copy-${i}`;
    if (!used.has(candidate)) return candidate;
  }
  return `skill-${Date.now().toString(36)}`;
}

export function Dashboard(props?: Partial<PluginScreenProps>) {
  const { t, locale, upstreamLocale } = useFleetTranslation();
  const colors = props?.theme?.colors ?? FALLBACK_COLORS;
  const compact = props?.layout?.compact ?? false;
  const policy = useSettings(policySettings);
  const rpc = useManagerRpc();
  const toast = useToast();

  const fleet = useFleetController({ rpc, policy, toast, t, locale });

  // Unified Left-Nav Workspace state (>12 state slots after hubSlot before useKitStore!)
  const [activeNav, setActiveNav] = useState<WorkspaceNav>(() =>
    resolveInitialNav(props?.params?.tab),
  );
  const [pendingNav, setPendingNav] = useState<WorkspaceNav | null>(null);
  const [roleEditor, setRoleEditor] = useState<RoleEditorState>({ open: false });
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
  const requestNavSwitchRef = useRef<(next: WorkspaceNav) => void>(() => {});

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

  // Derived fleet models computed early so controllers receive live hostModels cleanly.
  const hubSource = fleet.hubDirectory.hubSource;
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
  const expectedMcpEnabled =
    kitStore.kit?.enablePaseoTools ?? hubSource?.enablePaseoTools ?? true;

  const { revision: fleetTargetRevision, observedAt: fleetTargetObservedAt } =
    computeFleetTargetRevision(fleet.cache, hubSource);

  const hostModels = readyValues
    ? fleet.hubHosts.map((h) =>
        deriveHostViewModel({
          host: h,
          observation: fleet.cache[h.serverId],
          live: fleet.inspection[h.serverId],
          inspectState: fleet.inspectStatus[h.serverId],
          policy: readyValues,
          hubProfilesCount: kitProfiles.length,
          expectedMcpEnabled,
          fleetTargetRevision,
          fleetTargetObservedAt,
          pendingOverrides: fleet.overrides[h.serverId],
        }),
      )
    : [];

  const pushHostForKit = (
    serverId: string,
    opts?: { allowHomeAnchor?: boolean; overridePatch?: Record<string, any> },
  ) =>
    fleet.pushHostDetailed(
      serverId,
      Boolean(opts?.allowHomeAnchor),
      true,
      false,
      opts?.overridePatch,
      false,
      true,
    );

  const roleReorder = useRoleReorderController({
    kit: kitStore.kit,
    writable: kitStore.writable,
    hostModels,
    rpc,
    onPublishBusyChange: setPublishBusy,
    onGitPublished: kitStore.applyPublishedKit,
    onPushHost: pushHostForKit,
    isProgressVisible: () => activeNav === "roles" && !roleEditor.open,
    toast,
    t,
  });

  const hiddenRestore = useHiddenUpstreamController({
    kit: kitStore.kit,
    writable: kitStore.writable,
    hostModels,
    rpc,
    onPublishBusyChange: setPublishBusy,
    onGitPublished: kitStore.applyPublishedKit,
    onPushHost: pushHostForKit,
    isProgressVisible: () =>
      (activeNav === "roles" && !roleEditor.open) ||
      (activeNav === "skills" && !skillEditor.open),
    toast,
    t,
  });

  isDraftActiveRef.current = Boolean(
    roleEditor.open ||
      skillEditor.open ||
      roleReorder.active ||
      mcpDirty ||
      upstreamDirty ||
      publishBusy ||
      hiddenRestore.confirmRoleId ||
      hiddenRestore.confirmSkillName,
  );

  const managedHostDirty = Boolean(
    fleet.managedHost &&
      fleet.busyMap[fleet.managedHost.serverId]?.operation !== "hub_push" &&
      Object.keys(fleet.overrides[fleet.managedHost.serverId] ?? {}).length > 0,
  );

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
    requestNavSwitchRef.current(targetNav);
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
  useEffect(() => {
    if (
      pendingNav &&
      !roleDirty &&
      !managedHostDirty &&
      !skillDirty &&
      !roleReorder.dirty &&
      !mcpDirty &&
      !upstreamDirty &&
      !policySettingsDirty
    ) {
      setPendingNav(null);
    }
  }, [
    pendingNav,
    roleDirty,
    managedHostDirty,
    skillDirty,
    roleReorder.dirty,
    mcpDirty,
    upstreamDirty,
    policySettingsDirty,
  ]);

  const hasConnectingHost = fleet.hubHosts.some(
    (h) => !h.hasRealServerId || h.status === "connecting",
  );
  const hasAutoAligningHost = fleet.hubHosts.some((h) => Boolean(h.autoAligning));

  // Background polling — strictly paused whenever any editor, reorder mode, or draft is active.
  useEffect(() => {
    let cancelled = false;
    const intervalMs = hasConnectingHost || hasAutoAligningHost ? 3000 : 15000;
    const timer = setInterval(() => {
      if (
        cancelled ||
        fleet.publishInFlightRef.current ||
        fleet.isAnyOperationBusy() ||
        roleEditor.open ||
        skillEditor.open ||
        roleReorder.active ||
        Boolean(fleet.managedHost) ||
        fleet.addHostOpen ||
        Boolean(fleet.anchorPrompt) ||
        mcpDirty ||
        upstreamDirty ||
        policySettingsDirty
      ) {
        return;
      }
      void fleet.runBackgroundPollTick(() => cancelled);
    }, intervalMs);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [
    rpc,
    hasConnectingHost,
    hasAutoAligningHost,
    roleEditor.open,
    skillEditor.open,
    roleReorder.active,
    fleet.managedHost,
    fleet.addHostOpen,
    fleet.anchorPrompt,
    mcpDirty,
    upstreamDirty,
    policySettingsDirty,
  ]);

  if (policy.status === "loading" && !readyValues) {
    return (
      <ScrollView
        style={{ flex: 1, backgroundColor: colors.surface0 }}
        contentContainerStyle={{ padding: 24 }}
      >
        <SettingsSection title={t("surface.workspaceName")}>
          <SettingsCard>
            <SettingsRow label={t("surface.loadingWorkspace")} />
          </SettingsCard>
        </SettingsSection>
      </ScrollView>
    );
  }

  if (policy.status !== "ready" && !readyValues) {
    return (
      <ScrollView
        style={{ flex: 1, backgroundColor: colors.surface0 }}
        contentContainerStyle={{ padding: 24 }}
      >
        <SettingsSection title={t("surface.workspaceName")}>
          <SettingsCard>
            <SettingsAction
              label={t("surface.policyUnavailable")}
              error={"error" in policy ? policy.error : undefined}
              actionLabel={t("common.reload")}
              onPress={() => void policy.reload()}
            />
          </SettingsCard>
        </SettingsSection>
      </ScrollView>
    );
  }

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

  function closeRoleDetail() {
    setRoleEditor({ open: false });
    setRoleDirty(false);
    setPendingNav(null);
  }

  function closeSkillDetail() {
    setSkillEditor({ open: false, originalName: null });
    setSkillDirty(false);
    setPendingNav(null);
  }

  function closeDeviceDetail() {
    const closingId = fleet.managedHost?.serverId;
    fleet.setManagedHost(null);
    setPendingNav(null);
    if (closingId && fleet.anchorPrompt?.serverId === closingId) {
      fleet.clearHostNote(closingId);
      fleet.setAnchorPrompt(null);
    }
  }

  function openDuplicateRole(role: KitProfile) {
    if (!kitStore.kit) {
      toast.show(t("nav.loadingKitWait"));
      return;
    }
    const key = `clone_${nextCreateKeyRef.current++}`;
    setRoleDirty(false);
    setRoleEditor({
      open: true,
      mode: "create",
      instanceKey: key,
      initialDraft: {
        name: `${role.name || role.id} ${t("roles.copySuffix")}`,
        provider: role.provider,
        model: role.model,
        modeId: role.modeId ?? "",
        thinkingOptionId: role.thinkingOptionId ?? "",
        notes: role.notes ?? "",
      },
    });
  }

  function openDuplicateSkill(skill: KitSkillItem) {
    if (!kitStore.kit) {
      toast.show(t("nav.loadingKitWait"));
      return;
    }
    const existingNames = [
      ...kitSkillsList.map((s) => s.name),
      ...(kitStore.disabledUpstreamSkills ?? []).map((s) => s.name),
    ];
    const nextSlug = generateDuplicateSkillSlug(skill.name, existingNames);
    const key = `skill_clone_${nextCreateKeyRef.current++}`;
    setSkillDirty(false);
    setSkillEditor({
      open: true,
      originalName: null,
      instanceKey: key,
      initialDraft: {
        name: nextSlug,
        skillMd: skill.skillMd,
      },
    });
  }

  function openConnectPrivateRepo() {
    setHighlightRepo(true);
    requestNavSwitch("settings");
  }

  async function startReadOnlyTrial() {
    if (policy.status !== "ready" || policy.saving || trialSaving) return;
    setTrialSaving(true);
    try {
      const nextPolicy: EnrollmentPolicy = {
        ...policy.values,
        repository: DEFAULT_UPSTREAM_REPOSITORY,
        branch: DEFAULT_UPSTREAM_BRANCH,
        locale: upstreamLocale,
      };
      const ok = await policy.save(nextPolicy, policy.revision);
      if (ok) {
        setHighlightRepo(false);
        toast.show(t("onboarding.tryUpstreamSuccess"));
      } else {
        toast.error(t("onboarding.tryUpstreamFailed"));
      }
    } finally {
      setTrialSaving(false);
    }
  }

  async function switchTrialLocale(nextLocale: UpstreamLocale) {
    if (policy.status !== "ready" || policy.saving || trialSaving) return;
    if (policy.values.locale === nextLocale) return;
    setTrialSaving(true);
    try {
      const nextPolicy: EnrollmentPolicy = {
        ...policy.values,
        locale: nextLocale,
      };
      const ok = await policy.save(nextPolicy, policy.revision);
      if (ok) {
        toast.show(
          t("onboarding.trialLocaleSwitched", {
            locale: nextLocale === "zh-CN" ? t("upstream.localeZh") : t("upstream.localeEn"),
          }),
        );
      } else {
        toast.error(t("onboarding.tryUpstreamFailed"));
      }
    } finally {
      setTrialSaving(false);
    }
  }

  const activeTrialLocale: UpstreamLocale =
    values.locale ?? kitStore.kit?.upstream?.locale ?? upstreamLocale;

  function requestNavSwitch(nextNav: WorkspaceNav) {
    if (nextNav === activeNav) {
      if (activeNav === "roles" && roleEditor.open) {
        if (roleCloseHandlerRef.current) roleCloseHandlerRef.current();
        else closeRoleDetail();
      } else if (activeNav === "roles" && roleReorder.active) {
        if (roleReorder.publish.isRunning || roleReorder.dirty) {
          // Stage-2 background sync is already running or user is still reordering on Roles:
          // never pop a busy error toast or dirty switch banner when clicking the already-active Roles tab.
          return;
        }
        roleReorder.cancel();
      } else if (activeNav === "skills" && skillEditor.open) {
        if (skillCloseHandlerRef.current) skillCloseHandlerRef.current();
        else closeSkillDetail();
      } else if (activeNav === "devices" && fleet.managedHost) {
        if (hostManageCloseRef.current) hostManageCloseRef.current();
        else closeDeviceDetail();
      }
      return;
    }
    if (fleet.publishInFlightRef.current || policy.saving) {
      toast.error(t("nav.busySwitchError"));
      return;
    }
    if (
      roleDirty ||
      managedHostDirty ||
      skillDirty ||
      roleReorder.dirty ||
      mcpDirty ||
      upstreamDirty ||
      policySettingsDirty
    ) {
      setPendingNav(nextNav);
      return;
    }
    if (roleEditor.open) {
      setRoleEditor({ open: false });
      setRoleDirty(false);
    }
    if (roleReorder.active && !roleReorder.publish.isRunning) roleReorder.cancel();
    if (skillEditor.open) {
      setSkillEditor({ open: false, originalName: null });
      setSkillDirty(false);
    }
    if (fleet.managedHost) closeDeviceDetail();
    if (fleet.addHostOpen) fleet.closeAddHostModal();
    setPendingNav(null);
    setActiveNav(nextNav);
  }

  requestNavSwitchRef.current = requestNavSwitch;

  const normalizedSearch = fleet.search.trim().toLowerCase();
  const visibleModels = sortHostModels(
    hostModels.filter((m) => {
      if (
        normalizedSearch &&
        !m.host.label.toLowerCase().includes(normalizedSearch) &&
        !m.host.serverId.toLowerCase().includes(normalizedSearch)
      ) {
        return false;
      }
      if (fleet.filter === "attention") return fleetObsSettled && m.needsAttention;
      if (fleet.filter === "synced") return m.isConfirmedSynced;
      if (fleet.filter === "unconfirmed") return m.isUnconfirmed;
      if (fleet.filter === "offline_excluded") return !m.online || m.excluded;
      return true;
    }),
  );

  const managedModel = fleet.managedHost
    ? hostModels.find((m) => m.host.serverId === fleet.managedHost!.serverId) ?? null
    : null;

  const retryableFailedIds = fleet.batchOutcome
    ? fleet.batchOutcome.failedServerIds.filter((id) =>
        syncableTargets.some((m) => m.host.serverId === id),
      )
    : [];

  const isRoleDetailOpen = activeNav === "roles" && roleEditor.open;
  const isSkillDetailOpen = activeNav === "skills" && skillEditor.open;
  const isDeviceDetailOpen = activeNav === "devices" && Boolean(fleet.managedHost && managedModel);
  const isFullHeightDetail = isRoleDetailOpen || isSkillDetailOpen || isDeviceDetailOpen;

  fleet.setAnchorPromptChecker((sid) => {
    if (activeNav !== "devices") return false;
    if (isRoleDetailOpen || isSkillDetailOpen) return false;
    if (isDeviceDetailOpen) return managedModel?.host.serverId === sid;
    return true;
  });

  const isInlineAnchorVisible = Boolean(
    isDeviceDetailOpen &&
      managedModel &&
      fleet.anchorPrompt?.serverId === managedModel.host.serverId,
  );
  const standaloneAnchorPrompt =
    fleet.anchorPrompt && !isInlineAnchorVisible ? fleet.anchorPrompt : null;

  const fleetHealthSummary: FleetHealthSummary = (() => {
    if (!repoConfigured) {
      return { text: t("surface.sidebarUnconfigured"), tone: "warning", quiet: false };
    }
    if (kitStore.needsInit) {
      return { text: t("surface.fleetNeedsInit"), tone: "accent", quiet: false };
    }
    if (!fleet.hubDirectory.supported) {
      return {
        text: fleet.hubLoaded ? t("surface.fleetLocalPreviewOnly") : t("surface.sidebarConnecting"),
        tone: "neutral",
        quiet: true,
      };
    }
    if (managedTotalCount === 0) {
      return { text: t("surface.sidebarNoDevices"), tone: "neutral", quiet: true };
    }
    if (!fleetObsSettled) {
      return { text: t("surface.sidebarChecking"), tone: "neutral", quiet: true };
    }
    if (backgroundSyncing) {
      return {
        text:
          fleet.batchBusy && fleet.batchProgress
            ? fleet.batchProgress
            : t("surface.fleetSyncingBackground", { count: Math.max(1, pushingDevicesCount) }),
        tone: "accent",
        quiet: false,
        spinning: true,
      };
    }
    if (attentionCount > 0) {
      return {
        text: t("surface.sidebarAttention", { count: attentionCount }),
        tone: "danger",
        quiet: false,
      };
    }
    if (onlineActiveCount === 0) {
      return {
        text: t("surface.fleetZeroOnline", { total: managedTotalCount }),
        tone: "neutral",
        quiet: true,
      };
    }
    if (syncedCount >= onlineActiveCount) {
      return {
        text:
          offlineOrExcludedCount > 0
            ? t("surface.fleetOnlineSynced", {
                online: onlineActiveCount,
                total: managedTotalCount,
              })
            : t("surface.fleetSynced", { synced: syncedCount, total: managedTotalCount }),
        tone: "success",
        quiet: true,
      };
    }
    return {
      text: t("surface.fleetOnline", { online: onlineActiveCount, total: managedTotalCount }),
      tone: "accent",
      quiet: true,
    };
  })();

  // Cold-boot-safe nav counts: count ACTIVE roles & skills only (excluding hidden upstream items),
  // and omit until real repository/directory data has arrived.
  const rolesBadgeCount = kitStore.needsInit
    ? undefined
    : kitStore.kit
      ? kitStore.kit.profiles.length
      : hubSource?.profiles
        ? hubSource.profiles.length
        : undefined;
  const skillsBadgeCount = kitStore.needsInit
    ? undefined
    : kitStore.kit
      ? kitStore.kit.skills.length
      : hubSource?.skills
        ? hubSource.skills.length
        : undefined;
  const devicesBadgeCount = fleet.hubLoaded ? hostModels.length : undefined;

  const navItems: WorkspaceNavItem[] = [
    {
      id: "roles",
      label: t("nav.roles"),
      compactLabel: t("nav.rolesShort"),
      icon: "Users",
      group: "workspace",
      count: rolesBadgeCount,
    },
    {
      id: "skills",
      label: t("nav.skills"),
      compactLabel: t("nav.skillsShort"),
      icon: "FileText",
      group: "workspace",
      count: skillsBadgeCount,
    },
    {
      id: "devices",
      label: t("nav.devices"),
      compactLabel: t("nav.devicesShort"),
      icon: "Monitor",
      group: "workspace",
      count: devicesBadgeCount,
      alertDot: fleetObsSettled && attentionCount > 0,
    },
    {
      id: "settings",
      label: t("nav.settings"),
      compactLabel: t("nav.settingsShort"),
      icon: "Settings",
      group: "config",
    },
  ];

  const reloadKitFresh = async () => {
    const res = await kitStore.refreshKit({
      manual: true,
      forceRefresh: true,
      forceOverwrite: true,
    });
    return Boolean(res && !res.stale && res.baseRevision);
  };

  const pendingNavBanner = pendingNav ? (
    <InlineBanner
      tone="warning"
      message={t("nav.dirtySwitchBanner")}
      colors={colors}
      actions={
        <>
          <ActionButton
            label={t("nav.stayHere")}
            variant="secondary"
            size="sm"
            onPress={() => setPendingNav(null)}
            colors={colors}
          />
          <ActionButton
            label={t("nav.discardAndSwitch")}
            testActionLabel={t("nav.dirtySwitchConfirmA11y")}
            variant="primary"
            size="sm"
            disabled={publishBusy || policy.saving}
            onPress={() => {
              if (fleet.publishInFlightRef.current || policy.saving) {
                toast.error(t("nav.busySwitchError"));
                return;
              }
              const next = pendingNav;
              setPendingNav(null);
              if (roleEditor.open) setRoleEditor({ open: false });
              setRoleDirty(false);
              if (roleReorder.active) roleReorder.cancel();
              if (skillEditor.open) setSkillEditor({ open: false, originalName: null });
              setSkillDirty(false);
              if (fleet.managedHost) {
                fleet.clearAllHostOverrides(fleet.managedHost.serverId);
                closeDeviceDetail();
              }
              if (fleet.addHostOpen) fleet.closeAddHostModal();
              setMcpDirty(false);
              setUpstreamDirty(false);
              setPolicySettingsDirty(false);
              setActiveNav(next);
            }}
            colors={colors}
          />
        </>
      }
    />
  ) : null;

  // Stage A suppresses empty Roles/Skills list below the Welcome Setup Card when no kit data exists.
  // Stage B suppresses empty Roles/Skills list below the Initialize Repository Card.
  const suppressEmptyRolesSkills =
    (!repoConfigured && !kitStore.kit) || (repoConfigured && kitStore.needsInit);

  const welcomeSetupCard = (
    <View
      style={{
        padding: compact ? 14 : 20,
        borderRadius: 12,
        backgroundColor: colors.surface1,
        borderWidth: 1,
        borderColor: colors.accent,
        gap: 14,
      }}
    >
      <View style={{ gap: 6 }}>
        <Text
          style={{
            fontSize: 18,
            lineHeight: 24,
            fontWeight: "700",
            color: colors.foreground,
          }}
        >
          {t("onboarding.welcomeTitle")}
        </Text>
        <Text style={{ fontSize: 13, lineHeight: 20, color: colors.foregroundMuted }}>
          {t("onboarding.welcomeSubtitle")}
        </Text>
      </View>

      <View
        style={{
          borderRadius: 8,
          backgroundColor: colors.surface0,
          borderWidth: 1,
          borderColor: colors.border,
          padding: 12,
          gap: 6,
        }}
      >
        <Text style={{ fontSize: 12, fontWeight: "600", color: colors.foreground }}>
          {t("onboarding.setupPrivateRepoTitle")}
        </Text>
        <Text style={{ fontSize: 12, lineHeight: 18, color: colors.foregroundMuted }}>
          {t("onboarding.setupPrivateRepoHint")}
        </Text>
      </View>

      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
        <ActionButton
          label={t("onboarding.connectPrivateRepo")}
          testActionLabel={t("onboarding.connectPrivateRepoA11y")}
          variant="primary"
          disabled={trialSaving || policy.saving}
          onPress={() => {
            setHighlightRepo(true);
            requestNavSwitch("settings");
          }}
          colors={colors}
        />
        <ActionButton
          label={
            trialSaving ? t("onboarding.tryUpstreamSaving") : t("onboarding.tryUpstreamAction")
          }
          testActionLabel={t("onboarding.tryUpstreamA11y")}
          variant="secondary"
          disabled={trialSaving || policy.saving}
          onPress={() => void startReadOnlyTrial()}
          colors={colors}
        />
      </View>
    </View>
  );

  const mainContent = (
    <View style={{ gap: 14 }}>
      {pendingNavBanner}

      {/* Stage A: Welcome Setup Card on roles / skills / devices tabs */}
      {!repoConfigured && activeNav !== "settings" && welcomeSetupCard}

      {/* Stage B: Unified Initialize Repository Card on roles / skills; compact banner on devices */}
      {repoConfigured && kitStore.needsInit && (activeNav === "roles" || activeNav === "skills") && (
        <KitInitCard
          initKind={kitStore.initKind}
          initBusy={kitStore.initBusy}
          initError={kitStore.initError}
          initErrorCode={kitStore.initErrorCode}
          disabled={publishBusy}
          draft={kitInitDraft}
          compact={compact}
          colors={colors}
          onInitRepo={(opts) => kitStore.initKitRepo(opts)}
        />
      )}

      {repoConfigured && kitStore.needsInit && activeNav === "devices" && (
        <InlineBanner
          tone="accent"
          title={
            kitStore.initKind === "empty_repo"
              ? t("onboarding.emptyRepoReadyTitle")
              : t("onboarding.missingKitReadyTitle")
          }
          message={t("onboarding.initCompactBanner")}
          colors={colors}
          actions={
            <ActionButton
              label={t("onboarding.initOpenSettingsAction")}
              variant="primary"
              size="sm"
              onPress={() => {
                setHighlightRepo(true);
                requestNavSwitch("settings");
              }}
              colors={colors}
            />
          }
        />
      )}

      {repoConfigured && activeNav !== "devices" && fleetObsSettled && attentionCount > 0 && (
        <InlineBanner
          tone="warning"
          message={t("surface.attentionBanner", { count: attentionCount })}
          colors={colors}
          actions={
            <ActionButton
              label={t("surface.handleAttentionAction")}
              testActionLabel={t("surface.handleAttentionA11y")}
              variant="secondary"
              size="sm"
              onPress={() => requestNavSwitch("devices")}
              colors={colors}
            />
          }
        />
      )}

      {activeNav === "roles" && !isRoleDetailOpen && !suppressEmptyRolesSkills && (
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
          onOpenEditRole={(roleId) => {
            if (!kitStore.kit) {
              toast.show(t("nav.loadingKitWait"));
              return;
            }
            setRoleEditor({ open: true, mode: "edit", roleId });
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
      )}

      {activeNav === "skills" && !isSkillDetailOpen && !suppressEmptyRolesSkills && (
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
          remoteUpdateNotice={kitStore.remoteUpdateNotice}
          hiddenRestore={hiddenRestore}
          syncableTargetsCount={syncableTargets.length}
          compact={compact}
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
          onConnectPrivateRepo={openConnectPrivateRepo}
          trialLocale={activeTrialLocale}
          trialLocaleBusy={trialSaving || policy.saving}
          onSwitchTrialLocale={(loc) => void switchTrialLocale(loc)}
          onRetryLoad={() => void kitStore.refreshKit({ manual: true, forceRefresh: true })}
          onApplyRemoteUpdate={kitStore.applyRemoteUpdate}
          onDismissRemoteUpdate={kitStore.dismissRemoteUpdate}
          onReloadKit={reloadKitFresh}
        />
      )}

      {activeNav === "devices" && !isDeviceDetailOpen && (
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
      )}

      {activeNav === "settings" && (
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
      )}
    </View>
  );

  const fullHeightDetailView = isRoleDetailOpen ? (
    <RoleEditBody
      key={roleEditor.mode === "edit" ? roleEditor.roleId : roleEditor.instanceKey}
      open
      roleId={roleEditor.mode === "edit" ? roleEditor.roleId : null}
      initialDraft={roleEditor.mode === "create" ? roleEditor.initialDraft : undefined}
      kit={kitStore.kit}
      writable={kitStore.writable}
      isCheckingWritable={kitStore.isCheckingWritable}
      hubAutoPush={values.hubAutoPush}
      hostModels={hostModels}
      fleetCatalog={fleet.fleetCatalog}
      rpc={rpc}
      compact={compact}
      canvasWidth={canvasWidth}
      colors={colors}
      closeHandlerRef={roleCloseHandlerRef}
      onClose={closeRoleDetail}
      onSwitchRole={(nextRoleId) => {
        setRoleDirty(false);
        setPendingNav(null);
        setRoleEditor({ open: true, mode: "edit", roleId: nextRoleId });
      }}
      onDuplicateRole={openDuplicateRole}
      onConnectPrivateRepo={openConnectPrivateRepo}
      onOpenDeviceManage={(serverId) => {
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
  ) : isSkillDetailOpen ? (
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
  ) : isDeviceDetailOpen && managedModel ? (
    <DeviceManageBody
      key={managedModel.host.serverId}
      open
      initialTab={fleet.managedHost?.initialTab ?? "models"}
      model={managedModel}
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
        void fleet.toggleHubAutoPushHost(
          managedModel.host.serverId,
          managedModel.host.label,
          enable,
        )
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
  ) : null;

  const triggerRefreshAll = () =>
    void fleet.refreshAllNow(() =>
      kitStore.refreshKit({ manual: false, forceRefresh: true, forceOverwrite: false }),
    );

  return (
    <View style={{ flex: 1, backgroundColor: colors.surface0 }}>
      {compact ? (
        <View style={{ flex: 1 }}>
          <WorkspaceCompactBar
            activeNav={activeNav}
            navItems={navItems}
            fleetHealthSummary={fleetHealthSummary}
            anyBusy={anyBusy}
            refreshing={fleet.refreshing}
            rpc={rpc}
            colors={colors}
            onSelectNav={requestNavSwitch}
            onRefreshAll={triggerRefreshAll}
          />
          {isFullHeightDetail ? (
            <View style={{ flex: 1 }}>
              {pendingNavBanner && (
                <View style={{ paddingHorizontal: 14, paddingTop: 10 }}>{pendingNavBanner}</View>
              )}
              {fullHeightDetailView}
            </View>
          ) : (
            <ScrollView
              style={{ flex: 1, backgroundColor: colors.surface0 }}
              contentContainerStyle={{ padding: 14, gap: 14 }}
            >
              {mainContent}
            </ScrollView>
          )}
        </View>
      ) : (
        <View style={{ flex: 1, flexDirection: "row" }}>
          <WorkspaceNavRail
            activeNav={activeNav}
            navItems={navItems}
            fleetHealthSummary={fleetHealthSummary}
            syncableTargetsCount={syncableTargets.length}
            batchPushUrgent={batchPushUrgent}
            backgroundSyncing={backgroundSyncing}
            anyBusy={anyBusy}
            refreshing={fleet.refreshing}
            rpc={rpc}
            colors={colors}
            onSelectNav={requestNavSwitch}
            onRefreshAll={triggerRefreshAll}
            onBatchPush={() => void fleet.runBatchPush(syncableTargets)}
          />
          <View
            style={{ flex: 1, minWidth: 0, backgroundColor: colors.surface0 }}
            onLayout={(e: any) => {
              const w = Math.round(e?.nativeEvent?.layout?.width ?? 0);
              if (w > 0 && Math.abs(w - canvasWidth) >= 8) {
                setCanvasWidth(w);
              }
            }}
          >
            {isFullHeightDetail ? (
              <View style={{ flex: 1 }}>
                {pendingNavBanner && (
                  <View style={{ paddingHorizontal: 28, paddingTop: 12 }}>
                    <View style={{ width: "100%", maxWidth: 1280 }}>{pendingNavBanner}</View>
                  </View>
                )}
                {fullHeightDetailView}
              </View>
            ) : (
              <ScrollView
                style={{ flex: 1, backgroundColor: colors.surface0 }}
                contentContainerStyle={{
                  paddingHorizontal: 28,
                  paddingVertical: 22,
                  maxWidth: 1280,
                  width: "100%",
                  gap: 14,
                }}
              >
                {mainContent}
              </ScrollView>
            )}
          </View>
        </View>
      )}

      <AnchorPromptModal
        anchorPrompt={standaloneAnchorPrompt}
        busy={
          Boolean(standaloneAnchorPrompt && fleet.busyMap[standaloneAnchorPrompt.serverId]) ||
          fleet.batchBusy
        }
        onConfirm={fleet.confirmAnchorTarget}
        onCancel={fleet.cancelAnchorTarget}
      />
    </View>
  );
}
