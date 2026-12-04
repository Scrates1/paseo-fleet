import React, { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, TextInput, copyText } from "@getpaseo/plugin/client/ui";
import {
  sanitizeCommitMessage,
  type HubKitGetOutput,
  type KitItemOrigin,
} from "../shared/contracts.ts";
import {
  formatProviderLabel,
  resolveModeIdForProvider,
  type Rpc,
} from "../shared/remote-ops.ts";
import { shortRepo, type HostViewModel, type HubSourceInfo } from "./fleet-model.ts";
import {
  resolveReadOnlyMessage,
  useFleetTranslation,
  type TranslateFn,
  type UpstreamLocale,
} from "./i18n.ts";
import {
  areRolesEqual,
  createStableFallbackRoleId,
  generateRoleId,
  isModelConfigAvailableOnHost,
  normalizeRoleForSave,
  validateRoleDraft,
  type FleetCatalogAggregate,
  type KitProfile,
} from "./kit-model.ts";
import type {
  HostPushExecutor,
  KitPublishInputDraft,
  PushTargetSpec,
} from "./kit-publish-runner.ts";
import {
  ModelConfigForm,
  buildFleetProviderCatalog,
  buildHostProviderCatalog,
  resolveProviderModeMetaFromCatalog,
  type ModelConfigValue,
} from "./model-config-form.tsx";
import { DetailPageLayout } from "./detail-page-layout.tsx";
import { PublishProgressPanel } from "./publish-progress-panel.tsx";
import {
  RoleHostsSection,
  areHostDraftsEqual,
  baselineHostDraftForRole,
  initialHostDraftForRole,
  type HostOverrideDraft,
  type OtherBlockedRoleInfo,
} from "./role-hosts-section.tsx";
import { useKitPublishController } from "./use-kit-publish.ts";
import {
  ActionButton,
  HairlineList,
  InlineBanner,
  QuietTag,
  SectionHeader,
  StatusIndicator,
  provenanceTagForOrigin,
} from "./ui-primitives.tsx";

export interface RoleEditViewProps {
  open?: boolean;
  roleId: string | null; // null = create new role
  initialDraft?: Partial<KitProfile> | null;
  kit: HubKitGetOutput | null;
  writable: boolean;
  isCheckingWritable: boolean;
  hubAutoPush?: boolean;
  hostModels: readonly HostViewModel[];
  fleetCatalog: FleetCatalogAggregate;
  rpc: Rpc;
  compact: boolean;
  canvasWidth?: number;
  colors: PluginTheme["colors"];
  closeHandlerRef: { current: (() => void) | null };
  onClose: () => void;
  onSwitchRole?: (nextRoleId: string) => void;
  onDuplicateRole?: (role: KitProfile) => void;
  onConnectPrivateRepo?: () => void;
  onOpenDeviceManage?: (serverId: string) => void;
  trialLocale?: UpstreamLocale;
  trialLocaleBusy?: boolean;
  onSwitchTrialLocale?: (nextLocale: UpstreamLocale) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onPublishBusyChange: (busy: boolean) => void;
  onGitPublished: (kit: HubKitGetOutput, hubSource: HubSourceInfo) => void;
  onPushHost: HostPushExecutor;
  onClearHostRoleOverride: (serverId: string, roleId: string) => void;
  onReloadKit: () => Promise<boolean>;
  toast: { show: (message: string) => void; error: (message: string) => void };
}

type PendingLeaveAction =
  | { kind: "close" }
  | { kind: "switch"; roleId: string; roleName: string }
  | { kind: "duplicate"; role: KitProfile }
  | { kind: "device"; serverId: string };

type RoleConfirmAction = null | "delete" | "hide" | "reset";

function pickDefaultCreateConfig(
  fleetCatalog: FleetCatalogAggregate,
  t?: TranslateFn,
): ModelConfigValue {
  const catalog = buildFleetProviderCatalog(fleetCatalog, t);
  const firstReady = catalog.providers.find((p) => p.available) ?? catalog.providers[0];
  const provider = firstReady?.id ?? "codex";
  const models = firstReady?.models ?? [];
  const defaultModel = models.find((m) => m.isDefault) ?? models[0] ?? null;
  const modeMeta = resolveProviderModeMetaFromCatalog(catalog, provider);
  const thinking =
    defaultModel && defaultModel.thinkingOptions.length === 0
      ? ""
      : (defaultModel?.defaultThinkingOptionId ??
          (defaultModel?.thinkingOptions.some((o) => o.id === "high")
            ? "high"
            : defaultModel
              ? ""
              : "high"));
  return {
    provider,
    model: defaultModel?.id ?? "",
    modeId: modeMeta.defaultModeId ?? "",
    thinkingOptionId: thinking,
  };
}

function stripTransientOrigin(profile: KitProfile): KitProfile {
  if (!("origin" in profile)) return profile;
  const copy = { ...profile };
  delete copy.origin;
  return copy;
}

/**
 * Full-canvas Role Editor built on DetailPageLayout + useKitPublishController + RoleHostsSection.
 * Uses delta-first Copy-on-Write payloads (upsertedProfiles/deletedProfiles/resetProfiles/disabledUpstreamProfiles)
 * so editing or overriding one role NEVER materializes untouched upstream roles.
 */
export function RoleEditBody({
  roleId,
  initialDraft,
  kit,
  writable,
  isCheckingWritable,
  hubAutoPush = true,
  hostModels,
  fleetCatalog,
  rpc,
  compact,
  canvasWidth,
  colors,
  closeHandlerRef,
  onClose,
  onSwitchRole,
  onDuplicateRole,
  onConnectPrivateRepo,
  onOpenDeviceManage,
  trialLocale,
  trialLocaleBusy = false,
  onSwitchTrialLocale,
  onDirtyChange,
  onPublishBusyChange,
  onGitPublished,
  onPushHost,
  onClearHostRoleOverride,
  onReloadKit,
  toast,
}: RoleEditViewProps) {
  const { t, upstreamLocale } = useFleetTranslation();
  const effectiveTrialLocale: UpstreamLocale =
    trialLocale ?? kit?.upstream?.locale ?? upstreamLocale;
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

  const [roleForm, setRoleForm] = useState<Record<string, any>>(() => {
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

  // Per-host baseline, draft & explicit-touch tracking.
  const [hostBaselines, setHostBaselines] = useState<Record<string, HostOverrideDraft>>(() => {
    const map: Record<string, HostOverrideDraft> = {};
    if (!existingRole) return map;
    for (const m of hostModels) {
      if (m.excluded || !m.online || !m.host.hasRealServerId || !m.live) continue;
      map[m.host.serverId] = baselineHostDraftForRole(m, existingRole);
      hydratedHostIdsRef.current.add(m.host.serverId);
    }
    return map;
  });

  const [hostDrafts, setHostDrafts] = useState<Record<string, HostOverrideDraft>>(() => {
    const map: Record<string, HostOverrideDraft> = {};
    if (!existingRole) return map;
    for (const m of hostModels) {
      if (m.excluded || !m.online || !m.host.hasRealServerId || !m.live) continue;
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
      if (m.excluded || !m.online || !m.host.hasRealServerId || !m.live) continue;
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
      if (m.excluded || !m.online || !m.host.hasRealServerId || !m.live) continue;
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

  const sharedDirty = useMemo(() => {
    if (isCreate) {
      return Boolean(String(roleForm.name ?? "").trim() || String(roleForm.notes ?? "").trim());
    }
    if (!existingRole) return false;
    return !areRolesEqual(existingRole, { ...roleForm, id: existingRole.id });
  }, [isCreate, existingRole, roleForm]);

  const dirtyHostServerIds = useMemo(() => {
    if (isCreate || !existingRole) return [];
    const out: string[] = [];
    for (const m of hostModels) {
      if (m.excluded || !m.online || !m.host.hasRealServerId || !m.live) continue;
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
  const activeDirty =
    hasUnsaved && (publish.state.phase === "idle" || publish.state.phase === "error");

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
    if (publish.isRunning) {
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
  }, [publish.isRunning, activeDirty, onClose, toast]);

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
      hostModels.filter(
        (m) => !m.excluded && m.online && m.host.hasRealServerId && !m.hubPushPaused,
      ),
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
  const canRemoveOrHide = Boolean(writable && existingRole && activeProfilesCount > 1);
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

  const selectedProvMeta = fleetCatalog.providerDetails?.[modelValue.provider.trim()];
  const inspectedCount = fleetCatalog.inspectedHostCount ?? 0;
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

  function buildValidatedNormalizedRole(): KitProfile | null {
    if (!kit) return null;
    const candidate: Partial<KitProfile> = { ...roleForm, id: effectiveRoleId };
    delete candidate.origin;
    const hiddenIds = (kit.disabledUpstreamProfiles ?? []).map((p) => p.id);
    if (effectiveRoleId !== existingRole?.id && hiddenIds.includes(effectiveRoleId)) {
      setFormError(t("validation.role.idHiddenDuplicate", { id: effectiveRoleId }));
      return null;
    }
    const existingIds = [...kit.profiles.map((p) => p.id), ...hiddenIds];
    const err = validateRoleDraft(candidate, existingIds, existingRole?.id, t);
    if (err) {
      setFormError(err);
      return null;
    }
    const normalized = stripTransientOrigin(normalizeRoleForSave(candidate));
    const provEntry = fleetProviderCatalog.providers.find((p) => p.id === normalized.provider);
    const savedModelObj = provEntry?.models.find((m) => m.id === normalized.model);
    if (savedModelObj && savedModelObj.thinkingOptions.length === 0) {
      delete normalized.thinkingOptionId;
    }
    const modeMeta = resolveProviderModeMetaFromCatalog(fleetProviderCatalog, normalized.provider);
    if (
      normalized.modeId &&
      modeMeta.modes.length > 0 &&
      !modeMeta.modes.some((m) => m.id === normalized.modeId)
    ) {
      const provLabel = formatProviderLabel(normalized.provider, provEntry?.label);
      const validList = modeMeta.modes.map((m) => m.label || m.id).join(" / ");
      setFormError(
        t("roleEdit.unsupportedProviderMode", {
          provider: provLabel,
          mode: normalized.modeId,
          valid: validList,
        }),
      );
      return null;
    }
    return normalized;
  }

  function buildHostOverridePatch(
    hostModel: HostViewModel,
    draft: HostOverrideDraft,
    targetRole: KitProfile,
  ): Record<string, any> | undefined {
    const targetId = targetRole.id;
    if (draft.mode === "default") {
      return { [targetId]: null };
    }
    const cfg = draft.config;
    if (!cfg.provider.trim() || !cfg.model.trim()) return undefined;
    const hostCatalog = buildHostProviderCatalog(hostModel.live, t);
    const provEntry = hostCatalog.providers.find((p) => p.id === cfg.provider.trim());
    const modelObj = provEntry?.models.find((m) => m.id === cfg.model.trim());
    const nextThinking =
      modelObj && modelObj.thinkingOptions.length === 0
        ? null
        : cfg.thinkingOptionId.trim() || null;
    const nextMode = cfg.modeId.trim() || null;
    const modeChanged =
      cfg.provider.trim() !== targetRole.provider || nextMode !== (targetRole.modeId ?? null);
    return {
      [targetId]: {
        provider: cfg.provider.trim(),
        model: cfg.model.trim(),
        thinkingOptionId: nextThinking,
        ...(modeChanged ? { modeId: nextMode } : {}),
      },
    };
  }

  async function executeSave(withFleetPush: boolean, forceOverrideSnapshot = false) {
    if (publish.isRunning || !kit) return;
    setFormError(null);
    setConfirmAction(null);
    setPendingLeave(null);

    const needsGit = isCreate || sharedDirty || forceOverrideSnapshot;
    const dirtyHosts = dirtyHostServerIds;

    if (!needsGit && dirtyHosts.length === 0) {
      onClose();
      return;
    }

    if (needsGit && !writable) {
      setFormError(resolvedReadOnlyMsg ?? t("roleEdit.readOnlyCannotEdit"));
      return;
    }

    for (const sid of dirtyHosts) {
      const hd = hostDrafts[sid];
      const hm = hostModels.find((m) => m.host.serverId === sid);
      if (hd?.mode === "custom" && (!hd.config.provider.trim() || !hd.config.model.trim())) {
        setFormError(t("roleEdit.hostIncompleteModel", { host: hm?.host.label ?? sid }));
        return;
      }
    }

    let publishInput: KitPublishInputDraft | null = null;
    let targetRole: KitProfile;

    if (needsGit) {
      const normalized = buildValidatedNormalizedRole();
      if (!normalized) return;
      targetRole = normalized;
      if (!kit.baseRevision) {
        setFormError(t("roleEdit.repoNotSyncedYet"));
        return;
      }
      // Delta-first CoW publish: NEVER send full `profiles` array!
      publishInput = {
        baseRevision: kit.baseRevision,
        enablePaseoTools: kit.enablePaseoTools,
        upsertedProfiles: [normalized],
        upsertedSkills: [],
        deletedSkills: [],
        commitMessage: sanitizeCommitMessage(
          isCreate
            ? `chore(kit): add role ${normalized.id}`
            : forceOverrideSnapshot
              ? `chore(kit): override role ${normalized.id}`
              : `chore(kit): update role ${normalized.id}`,
        ),
      };
    } else {
      if (!existingRole) return;
      targetRole = existingRole;
    }

    const defaultModelChanged =
      Boolean(existingRole && needsGit) &&
      (existingRole!.provider !== targetRole.provider ||
        existingRole!.model !== targetRole.model ||
        (existingRole!.modeId ?? "") !== (targetRole.modeId ?? "") ||
        (existingRole!.thinkingOptionId ?? "") !== (targetRole.thinkingOptionId ?? ""));

    const targetMap = new Map<string, PushTargetSpec>();
    if (withFleetPush) {
      if (needsGit) {
        for (const m of syncableHosts) {
          const sid = m.host.serverId;
          if (dirtyHosts.includes(sid)) continue;
          let overridePatch: Record<string, any> | undefined;
          if (defaultModelChanged && existingRole) {
            const rs = m.live?.roleStatuses?.find((r) => r.id === existingRole.id);
            const wasFollowingDefault = !rs || rs.state !== "adapted";
            if (wasFollowingDefault && isModelConfigAvailableOnHost(targetRole, m.live)) {
              overridePatch = { [targetRole.id]: null };
            }
          }
          targetMap.set(sid, { serverId: sid, label: m.host.label, overridePatch });
        }
      }
      for (const sid of dirtyHosts) {
        const m = hostModels.find((x) => x.host.serverId === sid);
        const draft = hostDrafts[sid];
        if (!m || !draft) continue;
        targetMap.set(sid, {
          serverId: sid,
          label: m.host.label,
          overridePatch: buildHostOverridePatch(m, draft, targetRole),
        });
      }
    }

    const targets = [...targetMap.values()];
    const roleIdToClear = targetRole.id;
    const successToast = !needsGit
      ? t("roleEdit.hostOnlyApplied", { name: targetRole.name, count: targets.length })
      : forceOverrideSnapshot
        ? targets.length > 0
          ? t("provenance.convertedOverrideAndSynced", {
              name: targetRole.name,
              count: targets.length,
            })
          : t("provenance.convertedOverrideOnly", { name: targetRole.name })
        : targets.length > 0
          ? t("roleEdit.roleSavedAndSyncedNamed", { name: targetRole.name, count: targets.length })
          : t("roleEdit.roleSavedOnlyNamed", { name: targetRole.name });

    await publish.run({
      publishInput,
      targets,
      onHostSucceeded: (sid) => onClearHostRoleOverride(sid, roleIdToClear),
      successToast,
      retrySuccessToast: forceOverrideSnapshot
        ? t("provenance.convertSuccessRetry")
        : t("publish.retryHostSuccessToast"),
      onAllSucceeded: onClose,
    });
  }

  async function executeAutoFillOthersAndApply(
    serverId: string,
    otherBlockedRoles: readonly OtherBlockedRoleInfo[],
  ) {
    if (publish.isRunning || !kit || !existingRole) return;
    const hostModel = hostModels.find((m) => m.host.serverId === serverId);
    if (!hostModel || !hostModel.live) return;
    setFormError(null);
    setConfirmAction(null);
    setPendingLeave(null);

    const hostCatalog = buildHostProviderCatalog(hostModel.live, t);
    const draft = hostDrafts[serverId] ?? initialHostDraftForRole(hostModel, existingRole);
    if (draft.mode === "custom" && (!draft.config.provider.trim() || !draft.config.model.trim())) {
      setFormError(t("roleEdit.hostIncompleteModel", { host: hostModel.host.label }));
      return;
    }

    const currentPatch = buildHostOverridePatch(hostModel, draft, existingRole) ?? {};
    const mergedPatch: Record<string, any> = { ...currentPatch };
    const roleIdsToClear = new Set<string>([existingRole.id]);
    for (const item of otherBlockedRoles) {
      const sug = item.suggestedMatch;
      if (!sug || !sug.provider.trim() || !sug.model.trim()) continue;
      const nextProv = sug.provider.trim();
      const nextModel = sug.model.trim();
      const modeMeta = resolveProviderModeMetaFromCatalog(hostCatalog, nextProv);
      const nextMode =
        sug.modeId?.trim() ||
        resolveModeIdForProvider(item.role.expectedModeId, modeMeta) ||
        null;
      const modeChanged =
        nextProv !== item.role.expectedProvider ||
        nextMode !== (item.role.expectedModeId ?? null);
      mergedPatch[item.role.id] = {
        provider: nextProv,
        model: nextModel,
        thinkingOptionId: sug.thinkingOptionId ?? null,
        ...(modeChanged ? { modeId: nextMode } : {}),
      };
      roleIdsToClear.add(item.role.id);
    }

    await publish.run({
      publishInput: null,
      targets: [
        {
          serverId,
          label: hostModel.host.label,
          overridePatch: mergedPatch,
        },
      ],
      onHostSucceeded: (sid) => {
        for (const rid of roleIdsToClear) {
          onClearHostRoleOverride(sid, rid);
        }
      },
      successToast: t("roleEdit.hostOnlyApplied", { name: existingRole.name, count: 1 }),
      retrySuccessToast: t("publish.retryHostSuccessToast"),
      onAllSucceeded: onClose,
    });
  }

  async function executeDelete(withFleetPush: boolean) {
    if (publish.isRunning || !kit || !existingRole || !kit.baseRevision || !canRemoveOrHide) return;
    setConfirmAction(null);
    setPendingLeave(null);
    const delId = existingRole.id;
    const delName = existingRole.name;
    // Delta-first CoW delete: omit `profiles`!
    const publishInput: KitPublishInputDraft = {
      baseRevision: kit.baseRevision,
      enablePaseoTools: kit.enablePaseoTools,
      deletedProfiles: [delId],
      upsertedSkills: [],
      deletedSkills: [],
      commitMessage: sanitizeCommitMessage(`chore(kit): remove role ${delId}`),
    };
    const targets: PushTargetSpec[] = withFleetPush
      ? syncableHosts.map((m) => ({ serverId: m.host.serverId, label: m.host.label }))
      : [];
    await publish.run({
      publishInput,
      targets,
      onHostSucceeded: (sid) => onClearHostRoleOverride(sid, delId),
      successToast:
        targets.length > 0
          ? t("roleEdit.roleDeletedAndSyncedNamed", { name: delName, count: targets.length })
          : t("roleEdit.roleDeletedOnlyNamed", { name: delName }),
      retrySuccessToast: t("roleEdit.roleDeleteRetrySuccess"),
      onAllSucceeded: onClose,
    });
  }

  async function executeResetToUpstream(withFleetPush: boolean) {
    if (publish.isRunning || !kit || !existingRole || !kit.baseRevision || !writable) return;
    setConfirmAction(null);
    setPendingLeave(null);
    const targetId = existingRole.id;
    const publishInput: KitPublishInputDraft = {
      baseRevision: kit.baseRevision,
      enablePaseoTools: kit.enablePaseoTools,
      resetProfiles: [targetId],
      upsertedSkills: [],
      deletedSkills: [],
      commitMessage: sanitizeCommitMessage(`chore(kit): reset role ${targetId} to upstream`),
    };
    const targets: PushTargetSpec[] = withFleetPush
      ? syncableHosts.map((m) => ({ serverId: m.host.serverId, label: m.host.label }))
      : [];
    await publish.run({
      publishInput,
      targets,
      onHostSucceeded: (sid) => onClearHostRoleOverride(sid, targetId),
      successToast:
        targets.length > 0
          ? t("roleEdit.resetAndSynced", { count: targets.length })
          : t("roleEdit.resetOnly"),
      retrySuccessToast: t("roleEdit.roleResetRetrySuccess"),
      onAllSucceeded: onClose,
    });
  }

  async function executeHideUpstream(withFleetPush: boolean) {
    if (publish.isRunning || !kit || !existingRole || !kit.baseRevision || !canRemoveOrHide) return;
    setConfirmAction(null);
    setPendingLeave(null);
    const hideId = existingRole.id;
    const nextDisabled = [
      ...new Set([...(kit.disabledUpstreamProfiles ?? []).map((p) => p.id), hideId]),
    ];
    const publishInput: KitPublishInputDraft = {
      baseRevision: kit.baseRevision,
      enablePaseoTools: kit.enablePaseoTools,
      disabledUpstreamProfiles: nextDisabled,
      upsertedSkills: [],
      deletedSkills: [],
      commitMessage: sanitizeCommitMessage(`chore(kit): hide upstream role ${hideId}`),
    };
    const targets: PushTargetSpec[] = withFleetPush
      ? syncableHosts.map((m) => ({ serverId: m.host.serverId, label: m.host.label }))
      : [];
    await publish.run({
      publishInput,
      targets,
      onHostSucceeded: (sid) => onClearHostRoleOverride(sid, hideId),
      successToast:
        targets.length > 0
          ? t("roleEdit.hiddenAndSynced", { count: targets.length })
          : t("roleEdit.hiddenOnly"),
      retrySuccessToast: t("roleEdit.roleHideRetrySuccess"),
      onAllSucceeded: onClose,
    });
  }

  function handleCopyRoleBackup() {
    const payload = JSON.stringify(
      stripTransientOrigin(normalizeRoleForSave({ ...roleForm, id: effectiveRoleId })),
      null,
      2,
    );
    void copyText(payload)
      .then(() => toast.show(t("roleEdit.copiedRoleJson")))
      .catch(() => toast.error(t("common.copyFailed")));
  }

  // P0-1 & P0-2: Never destroy active PublishProgressPanel mid-delete, and show loading if kit hasn't arrived yet.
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
          {t("roleEdit.loadingRoleConfig")}
        </Text>
      </View>
    );
  }

  if (!publish.isActive && !isCreate && !existingRole) {
    return (
      <DetailPageLayout
        backLabel={t("roleEdit.backLabelArrow")}
        backTestLabel={t("roleEdit.backLabelA11y")}
        onBack={onClose}
        title={t("roles.title")}
        compact={compact}
        colors={colors}
      >
        <InlineBanner
          tone="neutral"
          title={t("roleEdit.missingRoleTitle")}
          message={t("roleEdit.missingRoleBody")}
          colors={colors}
          actions={
            <ActionButton
              label={t("roles.backToRolesDone")}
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

  const provenanceBanner =
    !isCreate && existingRole && writable ? (
      isUpstreamRole ? (
        sharedDirty ? (
          <InlineBanner
            tone="accent"
            title={t("provenance.willSaveAsOverrideTitle")}
            message={t("provenance.willSaveAsOverrideBody")}
            colors={colors}
            actions={
              <ActionButton
                label={t("provenance.discardSharedChanges")}
                variant="secondary"
                size="sm"
                onPress={() => {
                  setRoleForm({ ...existingRole });
                  setFormError(null);
                }}
                colors={colors}
              />
            }
          />
        ) : (
          <InlineBanner
            tone="neutral"
            title={t("provenance.inheritedDetail")}
            message={t("provenance.inheritedEditNotice")}
            colors={colors}
            actions={
              <>
                <ActionButton
                  label={t("provenance.convertToOverride")}
                  variant="secondary"
                  size="sm"
                  disabled={publish.isRunning}
                  onPress={() => void executeSave(syncableHosts.length > 0, true)}
                  colors={colors}
                />
                {onDuplicateRole && (
                  <ActionButton
                    label={t("provenance.duplicateAsPrivate")}
                    variant="ghost"
                    size="sm"
                    disabled={publish.isRunning}
                    onPress={() => requestLeave({ kind: "duplicate", role: existingRole })}
                    colors={colors}
                  />
                )}
              </>
            }
          />
        )
      ) : isOverrideRole ? (
        <InlineBanner
          tone="accent"
          title={t("provenance.overrideDetail")}
          message={t("provenance.overrideDetachedNotice")}
          colors={colors}
          actions={
            <>
              <ActionButton
                label={t("provenance.resetToUpstream")}
                variant="secondary"
                size="sm"
                disabled={publish.isRunning}
                onPress={() => setConfirmAction("reset")}
                colors={colors}
              />
              {onDuplicateRole && (
                <ActionButton
                  label={t("provenance.duplicateAsPrivate")}
                  variant="ghost"
                  size="sm"
                  disabled={publish.isRunning}
                  onPress={() => requestLeave({ kind: "duplicate", role: existingRole })}
                  colors={colors}
                />
              )}
            </>
          }
        />
      ) : null
    ) : null;

  const nameAndDefaultFields = (
    <>
      <View style={{ gap: 6 }}>
        <SectionHeader title={t("roleEdit.nameSection")} colors={colors} />
        <TextInput
          value={String(roleForm.name ?? "")}
          editable={writable}
          onChangeText={(text: string) => {
            setRoleForm((old) => ({ ...old, name: text }));
            setFormError(null);
          }}
          placeholder={t("roleEdit.nameInputPlaceholder")}
          placeholderTextColor={colors.foregroundMuted}
          style={{
            fontSize: 14,
            fontWeight: "500",
            color: colors.foreground,
            backgroundColor: colors.surface1,
            borderWidth: 1,
            borderColor: colors.border,
            borderRadius: 10,
            paddingHorizontal: 12,
            paddingVertical: 10,
            opacity: writable ? 1 : 0.65,
          }}
        />
      </View>

      <View style={{ gap: 6 }}>
        <SectionHeader
          title={t("roleEdit.defaultConfigSection")}
          right={
            <Text style={{ fontSize: 11, color: colors.foregroundMuted }}>
              {t("roleEdit.defaultConfigHint")}
            </Text>
          }
          colors={colors}
        />
        <HairlineList colors={colors}>
          <ModelConfigForm
            value={modelValue}
            catalog={fleetProviderCatalog}
            restoreBaseline={
              existingRole
                ? {
                    provider: existingRole.provider,
                    model: existingRole.model,
                    modeId: existingRole.modeId,
                    thinkingOptionId: existingRole.thinkingOptionId ?? undefined,
                  }
                : undefined
            }
            allowCustom
            disabled={!writable}
            compact={compact}
            colors={colors}
            fieldPrefix={t("common.default")}
            onChange={(next) => {
              setRoleForm((old) => ({
                ...old,
                provider: next.provider,
                model: next.model,
                modeId: next.modeId,
                thinkingOptionId: next.thinkingOptionId,
              }));
              setFormError(null);
            }}
          />
        </HairlineList>
        {showCoverageHint && (
          <Text
            style={{
              fontSize: 11,
              lineHeight: 16,
              color: colors.foregroundMuted,
              paddingHorizontal: 2,
            }}
          >
            {t("roleEdit.providerCoverageHint", {
              avail: selectedProvAvail,
              total: inspectedCount,
              provider: formatProviderLabel(
                modelValue.provider.trim(),
                selectedProvMeta?.label,
              ),
            })}
          </Text>
        )}
      </View>
    </>
  );

  const hostsSection =
    hasHostsSection && existingRole ? (
      <RoleHostsSection
        existingRole={existingRole}
        modelValue={modelValue}
        defaultConfigChanged={defaultConfigChanged}
        managedHosts={managedHosts}
        hostDrafts={hostDrafts}
        dirtyHostServerIds={dirtyHostServerIds}
        touchedHostIds={touchedHostIds}
        expandedHosts={expandedHosts}
        hubAutoPush={hubAutoPush}
        compact={compact}
        colors={colors}
        onToggleExpand={(sid) =>
          setExpandedHosts((prev) => ({ ...prev, [sid]: !prev[sid] }))
        }
        onExpandHosts={(sids) =>
          setExpandedHosts((prev) => {
            const next = { ...prev };
            for (const id of sids) next[id] = true;
            return next;
          })
        }
        onSelectDefaultMode={(sid) => {
          setTouchedHostIds((prev) => ({ ...prev, [sid]: true }));
          setHostDrafts((prev) => ({ ...prev, [sid]: { mode: "default" } }));
          setFormError(null);
        }}
        onSelectCustomMode={(sid, initialConfig) => {
          setTouchedHostIds((prev) => ({ ...prev, [sid]: true }));
          setHostDrafts((prev) => ({
            ...prev,
            [sid]: { mode: "custom", config: initialConfig },
          }));
          setFormError(null);
        }}
        onChangeHostConfig={(sid, nextCfg) => {
          setTouchedHostIds((prev) => ({ ...prev, [sid]: true }));
          setHostDrafts((prev) => ({ ...prev, [sid]: { mode: "custom", config: nextCfg } }));
          setFormError(null);
        }}
        onAdoptRecommended={(sid) => {
          setTouchedHostIds((prev) => ({ ...prev, [sid]: true }));
          setFormError(null);
        }}
        onRevertHost={(sid, hostModel) => {
          setTouchedHostIds((prev) => {
            const next = { ...prev };
            delete next[sid];
            return next;
          });
          setHostDrafts((prev) => ({
            ...prev,
            [sid]: initialHostDraftForRole(hostModel, existingRole),
          }));
        }}
        onAutoFillOthersAndApply={(sid, others) =>
          void executeAutoFillOthersAndApply(sid, others)
        }
        onOpenDeviceManage={
          onOpenDeviceManage
            ? (sid) => requestLeave({ kind: "device", serverId: sid })
            : undefined
        }
      />
    ) : null;

  const descriptionAndAdvancedFields = (
    <>
      <View style={{ gap: 6 }}>
        <SectionHeader title={t("roleEdit.descriptionSection")} colors={colors} />
        <View
          style={{
            borderRadius: 10,
            backgroundColor: colors.surface1,
            borderWidth: 1,
            borderColor: colors.border,
            padding: 12,
          }}
        >
          <TextInput
            value={String(roleForm.notes ?? "")}
            editable={writable}
            onChangeText={(text: string) => {
              setRoleForm((old) => ({ ...old, notes: text }));
              setFormError(null);
            }}
            multiline
            textAlignVertical="top"
            placeholder={t("roleEdit.descriptionPlaceholder")}
            placeholderTextColor={colors.foregroundMuted}
            style={{
              fontSize: 13,
              lineHeight: 20,
              color: colors.foreground,
              minHeight: compact ? 96 : 132,
              opacity: writable ? 1 : 0.7,
            }}
          />
        </View>
      </View>

      <View style={{ gap: 6 }}>
        <Pressable
          accessibilityRole="button"
          onPress={() => setShowAdvanced((v) => !v)}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingVertical: 4,
            alignSelf: "flex-start",
          }}
        >
          <Icon
            name={showAdvanced ? "ChevronDown" : "ChevronRight"}
            size={13}
            color={colors.foregroundMuted}
          />
          <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>
            {t("roleEdit.advancedOptions")}
          </Text>
        </Pressable>

        {showAdvanced && (
          <View
            style={{
              padding: 12,
              borderRadius: 10,
              backgroundColor: colors.surface1,
              borderWidth: 1,
              borderColor: colors.border,
              gap: 10,
            }}
          >
            {isCreate ? (
              <View style={{ gap: 4 }}>
                <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>
                  {t("roleEdit.customIdHint")}
                </Text>
                <TextInput
                  value={String(roleForm.id ?? "")}
                  onChangeText={(text: string) => {
                    setRoleForm((old) => ({ ...old, id: text }));
                    setFormError(null);
                  }}
                  placeholder={effectiveRoleId}
                  placeholderTextColor={colors.foregroundMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={{
                    fontSize: 12,
                    color: colors.foreground,
                    backgroundColor: colors.surface0,
                    borderWidth: 1,
                    borderColor: colors.border,
                    borderRadius: 7,
                    paddingHorizontal: 10,
                    paddingVertical: 7,
                  }}
                />
              </View>
            ) : (
              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 8,
                  flexWrap: "wrap",
                }}
              >
                <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>
                  {t("roleEdit.internalIdLabel", { id: existingRole?.id ?? "" })}
                </Text>
                <ActionButton
                  label={t("roleEdit.copyConfigJson")}
                  variant="secondary"
                  size="sm"
                  onPress={handleCopyRoleBackup}
                  colors={colors}
                />
              </View>
            )}
          </View>
        )}
      </View>
    </>
  );

  const headerRight = !publish.isActive ? (
    <>
      {hasUnsaved && <StatusIndicator text={t("common.unsavedChanges")} tone="accent" colors={colors} />}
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
  ) : undefined;

  const topBanner = pendingLeave ? (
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
  ) : undefined;

  const footer = !publish.isActive ? (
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
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          {!isCreate && writable && (isUpstreamRole || isOverrideRole) && (
            <>
              <ActionButton
                label={t("provenance.hideUpstreamItem")}
                testActionLabel={`${t("provenance.hideUpstreamItem")} ${existingRole?.id ?? ""}`}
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
          {!isCreate && writable && isPrivateRole && (
            <>
              <ActionButton
                label={t("roleEdit.deleteRole")}
                testActionLabel={t("roleEdit.deleteRoleA11y", { id: existingRole?.id ?? "" })}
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
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          <ActionButton
            label={!writable && !hasUnsaved ? t("common.back") : t("common.cancel")}
            variant="secondary"
            disabled={publish.isRunning}
            onPress={requestClose}
            colors={colors}
          />
          {showSaveRepoOnlyBtn && (
            <ActionButton
              label={
                isSavingAsOverride ? t("roleEdit.saveOverrideRepoOnly") : t("roleEdit.saveOnly")
              }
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
  ) : undefined;

  const titleAccessory = (
    <>
      {provenanceTag && (
        <QuietTag text={provenanceTag.text} tone={provenanceTag.tone} colors={colors} />
      )}
      {!writable && !isCheckingWritable && (
        <QuietTag text={t("common.readOnlyPreview")} colors={colors} />
      )}
    </>
  );

  return (
    <DetailPageLayout
      backLabel={t("roleEdit.backLabelArrow")}
      backTestLabel={t("roleEdit.backLabelA11y")}
      backDisabled={publish.isRunning}
      onBack={requestClose}
      title={pageTitle}
      titleAccessory={titleAccessory}
      headerRight={headerRight}
      topBanner={topBanner}
      footer={footer}
      maxWidth={contentMaxWidth}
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
            onCopyBackup={handleCopyRoleBackup}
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
            onDoneClose={onClose}
            doneButtonLabel={t("roles.backToRolesDone")}
          />
        </View>
      ) : (
        <>
          <Text style={{ fontSize: 12, lineHeight: 18, color: colors.foregroundMuted }}>
            {isCreate
              ? initialDraft
                ? t("roleEdit.introDuplicate")
                : t("roleEdit.introCreate")
              : t("roleEdit.introEdit")}
          </Text>

          {/* Direct Read-Only Trial Banner */}
          {!writable && !isCheckingWritable && isTrialMode && kit && (
            <InlineBanner
              tone="accent"
              title={t("onboarding.trialBadge")}
              message={
                hasHostsSection
                  ? t("roleEdit.readOnlyHostsStillEditable", {
                      reason: t("onboarding.trialBanner", { repo: shortRepo(kit.repository) }),
                    })
                  : t("onboarding.trialBanner", { repo: shortRepo(kit.repository) })
              }
              colors={colors}
              actions={
                onSwitchTrialLocale || onConnectPrivateRepo ? (
                  <>
                    {onSwitchTrialLocale && (
                      <View
                        style={{
                          flexDirection: "row",
                          padding: 2,
                          borderRadius: 7,
                          backgroundColor: colors.surface0,
                          borderWidth: 1,
                          borderColor: colors.border,
                          gap: 2,
                        }}
                      >
                        {trialLocaleOptions.map((opt) => {
                          const selected = effectiveTrialLocale === opt.id;
                          return (
                            <Pressable
                              key={opt.id}
                              accessibilityRole="button"
                              accessibilityLabel={t("onboarding.trialLocaleSwitchA11y", {
                                locale: opt.label,
                              })}
                              accessibilityState={{ selected, disabled: trialLocaleBusy }}
                              disabled={trialLocaleBusy}
                              onPress={() => onSwitchTrialLocale(opt.id)}
                              style={{
                                paddingHorizontal: 8,
                                paddingVertical: 4,
                                borderRadius: 5,
                                backgroundColor: selected ? colors.surface2 : "transparent",
                                opacity: trialLocaleBusy ? 0.5 : 1,
                              }}
                            >
                              <Text
                                style={{
                                  fontSize: 11,
                                  fontWeight: selected ? "600" : "400",
                                  color: selected ? colors.foreground : colors.foregroundMuted,
                                }}
                              >
                                {opt.label}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                    )}
                    {onConnectPrivateRepo && (
                      <ActionButton
                        label={t("onboarding.trialBannerConnect")}
                        testActionLabel={t("onboarding.connectPrivateRepoA11y")}
                        variant="primary"
                        size="sm"
                        onPress={onConnectPrivateRepo}
                        colors={colors}
                      />
                    )}
                  </>
                ) : undefined
              }
            />
          )}

          {!writable && !isCheckingWritable && !isTrialMode && resolvedReadOnlyMsg && (
            <InlineBanner
              tone="warning"
              message={
                hasHostsSection
                  ? t("roleEdit.readOnlyHostsStillEditable", { reason: resolvedReadOnlyMsg })
                  : resolvedReadOnlyMsg
              }
              colors={colors}
            />
          )}

          {provenanceBanner}

          {confirmAction === "reset" && existingRole && (
            <InlineBanner
              tone="warning"
              title={t("provenance.resetConfirmTitle")}
              message={t("provenance.resetConfirmBody", { upstream: upstreamLabel })}
              colors={colors}
              actions={
                <>
                  <ActionButton
                    label={t("common.copyBackup")}
                    variant="secondary"
                    size="sm"
                    onPress={handleCopyRoleBackup}
                    colors={colors}
                  />
                  <ActionButton
                    label={t("common.cancel")}
                    variant="ghost"
                    size="sm"
                    onPress={() => setConfirmAction(null)}
                    colors={colors}
                  />
                  {syncableHosts.length > 0 && (
                    <ActionButton
                      label={t("provenance.resetInRepoOnly")}
                      variant="secondary"
                      size="sm"
                      onPress={() => void executeResetToUpstream(false)}
                      colors={colors}
                    />
                  )}
                  <ActionButton
                    label={
                      syncableHosts.length > 0
                        ? t("provenance.resetAndSync", { count: syncableHosts.length })
                        : t("provenance.resetToUpstream")
                    }
                    variant="primary"
                    size="sm"
                    onPress={() => void executeResetToUpstream(syncableHosts.length > 0)}
                    colors={colors}
                  />
                </>
              }
            />
          )}

          {useTwoCol ? (
            <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 24 }}>
              <View style={{ flex: 11, minWidth: 0, gap: 16 }}>
                {nameAndDefaultFields}
                {descriptionAndAdvancedFields}
              </View>
              <View style={{ flex: 9, minWidth: 0, gap: 14 }}>{hostsSection}</View>
            </View>
          ) : (
            <View style={{ gap: 16 }}>
              {nameAndDefaultFields}
              {hostsSection}
              {descriptionAndAdvancedFields}
            </View>
          )}

          {formError && (
            <Text style={{ fontSize: 12, lineHeight: 18, color: colors.statusDanger }}>
              {formError}
            </Text>
          )}
        </>
      )}
    </DetailPageLayout>
  );
}
