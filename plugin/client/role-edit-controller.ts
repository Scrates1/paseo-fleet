import { copyText } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import type { KitItemOrigin } from "../shared/contracts.ts";
import { type HostViewModel, shortRepo } from "./fleet-model.ts";
import { type UpstreamLocale, resolveReadOnlyMessage, useFleetTranslation } from "./i18n.ts";
import type { CatalogRefreshState } from "./model-catalog-hints.tsx";
import {
  type KitProfile,
  areRolesEqual,
  createStableFallbackRoleId,
  generateRoleId,
  normalizeRoleForSave,
} from "./kit-model.ts";
import { type ModelConfigValue, buildFleetProviderCatalog } from "./model-config-form.tsx";
import {
  createAutoFillAction,
  createOverridePatchBuilder,
  createRoleRemovalActions,
  createRoleSaveAction,
  createRoleValidation,
} from "./role-edit-actions.ts";
import { pickDefaultCreateConfig, stripTransientOrigin } from "./role-edit-model.ts";
import { useRoleModels } from "./role-models.ts";
import type { PendingLeaveAction, RoleConfirmAction, RoleEditViewProps } from "./role-edit-view.tsx";
import {
  type HostOverrideDraft,
  areHostDraftsEqual,
  baselineHostDraftForRole,
  initialHostDraftForRole,
} from "./role-hosts-section.tsx";
import { provenanceTagForOrigin } from "./ui-primitives.tsx";
import { useKitPublishController } from "./use-kit-publish.ts";

const emptyCatalog = { providers: [], modelsByProvider: {} };

export function useRoleDraft({
  trialLocale,
  kit,
  roleId,
  writable,
  remoteChanged,
  fleetCatalog = emptyCatalog,
  initialDraft,
  rpc,
  onPublishBusyChange,
  onGitPublished,
  onPushHost,
  toast,
}: RoleEditViewProps) {
  const { t, upstreamLocale } = useFleetTranslation();
  const effectiveTrialLocale: UpstreamLocale = trialLocale ?? kit?.upstream?.locale ?? upstreamLocale;
  const trialLocaleOptions: ReadonlyArray<{ id: UpstreamLocale; label: string }> = [
    { id: "en", label: t("onboarding.trialLocaleEn") },
    { id: "zh-CN", label: t("onboarding.trialLocaleZh") },
  ];
  const isCreate = roleId === null;
  const existingRole = useMemo<KitProfile | null>(() => {
    if (!roleId || !kit) return null;
    const found = kit.profiles.find((p) => p.id === roleId);
    if (!found) return null;
    return { ...found, name: found.name ?? found.id } as KitProfile;
  }, [roleId, kit]);
  const stableFallbackIdRef = useRef<string>(createStableFallbackRoleId());
  const hydratedRoleIdRef = useRef<string | null>(existingRole?.id ?? null);
  const hydratedHostIdsRef = useRef<Set<string>>(new Set());

  const [roleForm, setRoleForm] = useState<KitProfile>(() => {
    if (existingRole) return { ...existingRole };
    const def = pickDefaultCreateConfig(fleetCatalog, t);
    if (initialDraft) {
      return {
        id: "",
        name: initialDraft.name ?? "",
        provider: initialDraft.provider ?? def.provider,
        model: initialDraft.model ?? def.model,
        modeId: initialDraft.modeId ?? "",
        thinkingOptionId: initialDraft.thinkingOptionId ?? "",
        notes: initialDraft.notes ?? "",
      };
    }
    return {
      id: "",
      name: "",
      provider: def.provider,
      model: def.model,
      modeId: def.modeId,
      thinkingOptionId: def.thinkingOptionId,
      notes: "",
    };
  });
  const [modelRefresh, setModelRefresh] = useState<Record<string, CatalogRefreshState>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [confirmAction, setConfirmAction] = useState<RoleConfirmAction>(null);
  const [pendingLeave, setPendingLeave] = useState<PendingLeaveAction | null>(null);

  const publish = useKitPublishController({
    rpc,
    onPublishBusyChange,
    onGitPublished,
    onPushHost,
    toast,
    t,
  });
  const models = useRoleModels({
    kit, roleId, writable, remoteChanged, roleForm, setRoleForm, setFormError, busy: publish.isActive,
  });
  return {
    models,
    refresh: { state: modelRefresh, setState: setModelRefresh },
    existingRole,
    hydratedHostIdsRef,
    isCreate,
    hydratedRoleIdRef,
    setRoleForm,
    t,
    roleForm,
    stableFallbackIdRef,
    publish,
    setPendingLeave,
    pendingLeave,
    setFormError,
    setConfirmAction,
    setShowAdvanced,
    showAdvanced,
    confirmAction,
    trialLocaleOptions,
    effectiveTrialLocale,
    formError,
  };
}

function hasInspectedRoleHost(
  host: HostViewModel,
): host is HostViewModel & { live: NonNullable<HostViewModel["live"]> } {
  return !host.excluded && host.online && host.host.hasRealServerId && Boolean(host.live);
}

export function useRoleHostDrafts(
  {
    existingRole,
    hydratedHostIdsRef,
    isCreate,
    hydratedRoleIdRef,
    refresh,
    setRoleForm,
  }: ReturnType<typeof useRoleDraft>,
  { hostModels }: RoleEditViewProps,
) {
  // Per-host baseline, draft & explicit-touch tracking.
  const [hostBaselines, setHostBaselines] = useState<Record<string, HostOverrideDraft>>(() => {
    const map: Record<string, HostOverrideDraft> = {};
    if (!existingRole) return map;
    for (const m of hostModels) {
      if (!hasInspectedRoleHost(m)) continue;
      map[m.host.serverId] = baselineHostDraftForRole(m, existingRole);
      hydratedHostIdsRef.current.add(m.host.serverId);
    }
    return map;
  });

  const [hostDrafts, setHostDrafts] = useState<Record<string, HostOverrideDraft>>(() => {
    const map: Record<string, HostOverrideDraft> = {};
    if (!existingRole) return map;
    for (const m of hostModels) {
      if (!hasInspectedRoleHost(m)) continue;
      map[m.host.serverId] = initialHostDraftForRole(m, existingRole);
    }
    return map;
  });

  const [touchedHostIds, setTouchedHostIds] = useState<Record<string, boolean>>({});

  // Auto-expand ONLY hosts that have a blocked / drifted state for this role.
  const [expandedHosts, setExpandedHosts] = useState<Record<string, boolean>>(() => {
    const map: Record<string, boolean> = {};
    if (!existingRole) return map;
    for (const m of hostModels) {
      if (!hasInspectedRoleHost(m)) continue;
      const rs = m.live.roleStatuses?.find((r) => r.id === existingRole.id);
      if (rs && (rs.state === "blocked" || rs.state === "drifted")) {
        map[m.host.serverId] = true;
      }
    }
    return map;
  });

  // Hydrate roleForm if existingRole arrives after cold mount.
  useEffect(() => {
    if (isCreate || !existingRole) return;
    if (hydratedRoleIdRef.current === existingRole.id) return;
    hydratedRoleIdRef.current = existingRole.id;
    refresh.setState({});
    setRoleForm({ ...existingRole });
  }, [isCreate, existingRole]);

  // Hydrate per-host baseline/draft/expansion if host inspection completes while open.
  useEffect(() => {
    if (isCreate || !existingRole) return;
    const newBaselines: Record<string, HostOverrideDraft> = {};
    const newDrafts: Record<string, HostOverrideDraft> = {};
    const newExpanded: Record<string, boolean> = {};
    let changed = false;
    for (const m of hostModels) {
      if (!hasInspectedRoleHost(m)) continue;
      const sid = m.host.serverId;
      if (hydratedHostIdsRef.current.has(sid)) continue;
      hydratedHostIdsRef.current.add(sid);
      changed = true;
      newBaselines[sid] = baselineHostDraftForRole(m, existingRole);
      newDrafts[sid] = initialHostDraftForRole(m, existingRole);
      const rs = m.live.roleStatuses?.find((r) => r.id === existingRole.id);
      if (rs && (rs.state === "blocked" || rs.state === "drifted")) {
        newExpanded[sid] = true;
      }
    }
    if (!changed) return;
    setHostBaselines((prev) => ({ ...prev, ...newBaselines }));
    setHostDrafts((prev) => {
      const next = { ...prev };
      for (const [sid, draft] of Object.entries(newDrafts)) {
        if (!touchedHostIds[sid]) next[sid] = draft;
      }
      return next;
    });
    if (Object.keys(newExpanded).length > 0) {
      setExpandedHosts((prev) => ({ ...newExpanded, ...prev }));
    }
  }, [isCreate, existingRole, hostModels, touchedHostIds]);
  return {
    touchedHostIds,
    hostDrafts,
    hostBaselines,
    expandedHosts,
    setExpandedHosts,
    setTouchedHostIds,
    setHostDrafts,
  };
}

export function useRoleNavigation(
  {
    fleetCatalog = emptyCatalog,
    kit,
    hostModels,
    onClose,
    onSwitchRole,
    onDuplicateRole,
    onOpenDeviceManage,
    toast,
    closeHandlerRef,
    onDirtyChange,
  }: RoleEditViewProps,
  {
    t,
    models,
    existingRole,
    roleForm,
    stableFallbackIdRef,
    isCreate,
    publish,
    setPendingLeave,
    pendingLeave,
  }: ReturnType<typeof useRoleDraft>,
  { touchedHostIds, hostDrafts, hostBaselines }: ReturnType<typeof useRoleHostDrafts>,
) {
  const fleetProviderCatalog = useMemo(
    () => buildFleetProviderCatalog(fleetCatalog, t),
    [fleetCatalog, t],
  );

  const effectiveRoleId = useMemo(() => {
    if (existingRole) return existingRole.id;
    const manual = String(roleForm.id ?? "").trim();
    if (manual) return manual;
    const existingIds = [
      ...(kit?.profiles ?? []).map((p) => p.id),
      ...(kit?.disabledUpstreamProfiles ?? []).map((p) => p.id),
    ];
    return generateRoleId(String(roleForm.name ?? ""), existingIds, stableFallbackIdRef.current);
  }, [existingRole, roleForm.id, roleForm.name, kit?.profiles, kit?.disabledUpstreamProfiles]);

  const profileDirty = useMemo(() => {
    if (isCreate) {
      return Boolean(String(roleForm.name ?? "").trim() || String(roleForm.notes ?? "").trim());
    }
    if (!existingRole) return false;
    return !areRolesEqual(existingRole, { ...roleForm, id: existingRole.id });
  }, [isCreate, existingRole, roleForm]);
  const sharedDirty = profileDirty || models.dirty || (isCreate && models.defaultChanged) || Boolean(models.editor);

  const dirtyHostServerIds = useMemo(() => {
    if (isCreate || !existingRole) return [];
    const out: string[] = [];
    for (const m of hostModels) {
      if (!hasInspectedRoleHost(m)) continue;
      const sid = m.host.serverId;
      if (!touchedHostIds[sid]) continue;
      const draft = hostDrafts[sid];
      const base = hostBaselines[sid] ?? { mode: "default" };
      if (!draft) continue;
      if (!areHostDraftsEqual(draft, base)) {
        out.push(sid);
      }
    }
    return out;
  }, [isCreate, existingRole, hostModels, hostDrafts, hostBaselines, touchedHostIds]);

  const hasUnsaved = sharedDirty || dirtyHostServerIds.length > 0;
  const activeDirty = hasUnsaved && (publish.state.phase === "idle" || publish.state.phase === "error");

  const executeLeaveAction = (action: PendingLeaveAction) => {
    setPendingLeave(null);
    if (action.kind === "close") {
      onClose();
    } else if (action.kind === "switch") {
      onSwitchRole?.(action.roleId);
    } else if (action.kind === "duplicate") {
      onDuplicateRole?.(action.role);
    } else if (action.kind === "device") {
      onOpenDeviceManage?.(action.serverId);
    }
  };

  const requestLeave = (action: PendingLeaveAction) => {
    if (publish.isGitSaving) {
      toast.error(t("roleEdit.busyWaitError"));
      return;
    }
    if (activeDirty) {
      setPendingLeave(action);
      return;
    }
    executeLeaveAction(action);
  };

  const requestClose = () => requestLeave({ kind: "close" });

  useEffect(() => {
    closeHandlerRef.current = requestClose;
    return () => {
      closeHandlerRef.current = null;
    };
  }, [publish.isGitSaving, activeDirty, onClose, toast]);

  useEffect(() => {
    onDirtyChange?.(activeDirty);
    return () => {
      onDirtyChange?.(false);
    };
  }, [activeDirty, onDirtyChange]);

  useEffect(() => {
    if (pendingLeave && !activeDirty) {
      setPendingLeave(null);
    }
  }, [pendingLeave, activeDirty]);
  return {
    effectiveRoleId,
    fleetProviderCatalog,
    sharedDirty,
    dirtyHostServerIds,
    requestLeave,
    hasUnsaved,
    executeLeaveAction,
    requestClose,
  };
}

export function useRoleDetails(
  { roleForm, existingRole, isCreate, t }: ReturnType<typeof useRoleDraft>,
  { hostModels, kit, writable, fleetCatalog }: RoleEditViewProps,
) {
  const modelValue: ModelConfigValue = {
    provider: String(roleForm.provider ?? ""),
    model: String(roleForm.model ?? ""),
    modeId: String(roleForm.modeId ?? ""),
    thinkingOptionId: String(roleForm.thinkingOptionId ?? ""),
  };

  const defaultConfigChanged = Boolean(
    existingRole &&
      (existingRole.provider !== modelValue.provider.trim() ||
        existingRole.model !== modelValue.model.trim() ||
        (existingRole.modeId ?? "") !== modelValue.modeId.trim() ||
        (existingRole.thinkingOptionId ?? "") !== modelValue.thinkingOptionId.trim()),
  );

  const syncableHosts = useMemo(
    () =>
      hostModels.filter((m) => !m.excluded && m.online && m.host.hasRealServerId && !m.hubPushPaused),
    [hostModels],
  );

  const managedHosts = useMemo(() => hostModels.filter((m) => !m.excluded), [hostModels]);
  const activeProfilesCount = kit?.profiles.length ?? 0;
  const hasUpstream = Boolean(kit?.extends || kit?.upstream);
  const roleOrigin: KitItemOrigin | undefined =
    !isCreate && existingRole ? kit?.profileOrigins?.[existingRole.id] : undefined;
  const isUpstreamRole = hasUpstream && roleOrigin === "upstream";
  const isOverrideRole = hasUpstream && roleOrigin === "override";
  const isPrivateRole = !isCreate && !isUpstreamRole && !isOverrideRole;
  const inPriority = Boolean(existingRole && kit?.roleRoutes &&
    Object.values(kit.roleRoutes.roles).some((ids) => ids.includes(existingRole.id)));
  const canRemoveOrHide = Boolean(writable && existingRole && activeProfilesCount > 1 && !inPriority);
  const provenanceTag = provenanceTagForOrigin(roleOrigin, hasUpstream, t);
  const isTrialMode = kit?.readOnlyCode === "TRIAL_UPSTREAM_ONLY";
  const resolvedReadOnlyMsg = kit
    ? resolveReadOnlyMessage(kit.readOnlyCode, kit.readOnlyReason, t)
    : null;
  const upstreamLabel = kit?.extends?.repository
    ? shortRepo(kit.extends.repository)
    : kit?.upstream?.repository
      ? shortRepo(kit.upstream.repository)
      : t("surface.companionName");

  const selectedProvMeta = fleetCatalog?.providerDetails?.[modelValue.provider.trim()];
  const inspectedCount = fleetCatalog?.inspectedHostCount ?? 0;
  const selectedProvAvail = selectedProvMeta?.availableHostCount ?? 0;
  const showCoverageHint =
    Boolean(modelValue.provider.trim()) && inspectedCount > 0 && selectedProvAvail < inspectedCount;

  // Prev/Next navigation context when browsing existing roles
  const profilesList = kit?.profiles ?? [];
  const currentRoleIdx =
    !isCreate && existingRole ? profilesList.findIndex((p) => p.id === existingRole.id) : -1;
  const prevRole = currentRoleIdx > 0 ? profilesList[currentRoleIdx - 1] : null;
  const nextRole =
    currentRoleIdx >= 0 && currentRoleIdx < profilesList.length - 1
      ? profilesList[currentRoleIdx + 1]
      : null;
  return {
    resolvedReadOnlyMsg,
    syncableHosts,
    canRemoveOrHide,
    inPriority,
    modelValue,
    isUpstreamRole,
    managedHosts,
    showCoverageHint,
    selectedProvAvail,
    inspectedCount,
    selectedProvMeta,
    defaultConfigChanged,
    isOverrideRole,
    hasUpstream,
    profilesList,
    prevRole,
    currentRoleIdx,
    nextRole,
    isPrivateRole,
    provenanceTag,
    isTrialMode,
    upstreamLabel,
  };
}

export function createRoleCommands(sources: {
  props: RoleEditViewProps;
  draft: ReturnType<typeof useRoleDraft>;
  navigation: ReturnType<typeof useRoleNavigation>;
  details: ReturnType<typeof useRoleDetails>;
  hosts: ReturnType<typeof useRoleHostDrafts>;
}) {
  const { kit, onClose, writable, hostModels, onClearHostRoleOverride, toast } = sources.props;
  const {
    roleForm,
    existingRole,
    setFormError,
    t,
    publish,
    setConfirmAction,
    setPendingLeave,
    isCreate,
  } = sources.draft;
  const { effectiveRoleId, fleetProviderCatalog, sharedDirty, dirtyHostServerIds } = sources.navigation;
  const { resolvedReadOnlyMsg, syncableHosts, canRemoveOrHide } = sources.details;
  const { hostDrafts } = sources.hosts;
  const buildValidatedNormalizedRole = createRoleValidation({
    kit,
    roleForm,
    effectiveRoleId,
    existingRole,
    preserveReasoning: sources.draft.models.supported,
    setFormError,
    t,
    fleetProviderCatalog,
  });

  const buildHostOverridePatch = createOverridePatchBuilder({ t });

  const executeSave = createRoleSaveAction({
    models: sources.draft.models,
    publish,
    kit,
    setFormError,
    setConfirmAction,
    setPendingLeave,
    isCreate,
    sharedDirty,
    dirtyHostServerIds,
    onClose,
    writable,
    resolvedReadOnlyMsg,
    t,
    hostDrafts,
    hostModels,
    buildValidatedNormalizedRole,
    existingRole,
    syncableHosts,
    buildHostOverridePatch,
    onClearHostRoleOverride,
  });

  const executeAutoFillOthersAndApply = createAutoFillAction({
    publish,
    kit,
    existingRole,
    hostModels,
    setFormError,
    setConfirmAction,
    setPendingLeave,
    t,
    hostDrafts,
    buildHostOverridePatch,
    onClearHostRoleOverride,
    onClose,
  });

  const { executeDelete, executeResetToUpstream, executeHideUpstream } = createRoleRemovalActions({
    models: sources.draft.models,
    publish,
    kit,
    existingRole,
    canRemoveOrHide,
    setConfirmAction,
    setPendingLeave,
    syncableHosts,
    onClearHostRoleOverride,
    t,
    onClose,
    writable,
  });

  function handleCopyRoleBackup() {
    const profile = stripTransientOrigin(normalizeRoleForSave({ ...roleForm, id: effectiveRoleId }));
    const { list, previousModelCandidates } = sources.draft.models;
    // Clipboard-only envelope. Never put routing fields into a shared profile.
    const backup = list
      ? { version: 1, profile, modelCandidates: list }
      : previousModelCandidates
        ? { version: 1, profile, restoreRoleMapping: true, previousModelCandidates }
        : profile;
    const payload = JSON.stringify(backup, null, 2);
    void copyText(payload)
      .then(() => toast.show(t("roleEdit.copiedRoleJson")))
      .catch(() => toast.error(t("common.copyFailed")));
  }
  return {
    executeAutoFillOthersAndApply,
    handleCopyRoleBackup,
    executeSave,
    executeHideUpstream,
    executeDelete,
    executeResetToUpstream,
  };
}

export function getRoleSaveOptions(
  { isCreate, roleForm, t, existingRole, models }: ReturnType<typeof useRoleDraft>,
  { sharedDirty, dirtyHostServerIds }: ReturnType<typeof useRoleNavigation>,
  { writable, compact, canvasWidth, initialDraft }: RoleEditViewProps,
  { modelValue, isUpstreamRole, syncableHosts, managedHosts }: ReturnType<typeof useRoleDetails>,
) {
  const onlyHostOverridesDirty = !isCreate && !sharedDirty && dirtyHostServerIds.length > 0;
  const bothDirty = !isCreate && sharedDirty && dirtyHostServerIds.length > 0;
  const canSubmit = isCreate
    ? writable &&
      Boolean(String(roleForm.name ?? "").trim()) &&
      Boolean(modelValue.provider.trim()) &&
      Boolean(modelValue.model.trim())
    : (sharedDirty && writable) || dirtyHostServerIds.length > 0;

  const isSavingAsOverride = isUpstreamRole && sharedDirty;
  const combinedSyncTargetCount = new Set([
    ...syncableHosts.map((m) => m.host.serverId),
    ...dirtyHostServerIds,
  ]).size;
  const primaryLabel = onlyHostOverridesDirty
    ? t("roleEdit.applyToDevices", { count: dirtyHostServerIds.length })
    : isSavingAsOverride
      ? combinedSyncTargetCount > 0
        ? t("roleEdit.saveAsOverrideAndSync", { count: combinedSyncTargetCount })
        : t("roleEdit.saveAsOverride")
      : syncableHosts.length > 0 || dirtyHostServerIds.length > 0
        ? syncableHosts.length > 0 && !bothDirty
          ? t("roleEdit.saveAndSync", { count: syncableHosts.length })
          : t("roleEdit.saveAndSyncPlain")
        : t("roleEdit.saveOnly");

  const showSaveRepoOnlyBtn =
    (isCreate || (sharedDirty && !bothDirty)) && writable && syncableHosts.length > 0;

  const { hasHostsSection, useTwoCol, contentMaxWidth, hPad, pageTitle } = getRolePageLayout({
    compact,
    canvasWidth,
    initialDraft,
    isCreate,
    existingRole,
    managedHosts,
    t,
    roleForm,
  });
  return {
    hasHostsSection,
    hPad,
    contentMaxWidth,
    bothDirty,
    showSaveRepoOnlyBtn,
    isSavingAsOverride,
    canSubmit: canSubmit && (onlyHostOverridesDirty || !models.blocked),
    primaryLabel,
    pageTitle,
    useTwoCol,
  };
}

function getRolePageLayout({
  compact,
  canvasWidth,
  initialDraft,
  isCreate,
  existingRole,
  managedHosts,
  t,
  roleForm,
}: Pick<RoleEditViewProps, "compact" | "canvasWidth" | "initialDraft"> &
  Pick<ReturnType<typeof useRoleDraft>, "isCreate" | "existingRole" | "roleForm" | "t"> &
  Pick<ReturnType<typeof useRoleDetails>, "managedHosts">) {
  const hasHostsSection = !isCreate && Boolean(existingRole) && managedHosts.length > 0;
  const useTwoCol =
    !compact &&
    hasHostsSection &&
    (canvasWidth === undefined || canvasWidth === 0 || canvasWidth >= 860);
  const contentMaxWidth = useTwoCol ? 1280 : 920;
  const hPad = compact ? 14 : 28;
  const pageTitle = isCreate
    ? initialDraft
      ? t("roleEdit.duplicateTitle")
      : t("roleEdit.addTitle")
    : existingRole?.name || String(roleForm.name ?? "").trim() || t("roleEdit.editFallbackTitle");
  return { hasHostsSection, useTwoCol, contentMaxWidth, hPad, pageTitle };
}
