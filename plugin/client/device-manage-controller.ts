import { copyText } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState } from "react";
import type { SuggestedModelMatch } from "../shared/contracts.ts";
import type { KitProfileOverride } from "../shared/kit-profile.ts";
import {
  type ProviderCatalogEntry,
  type RoleInspection,
  resolveModeIdForProvider,
} from "../shared/remote-ops.ts";
import { computeAutoExpandedRoles, resolveRoleSuggestedMatch } from "./device-manage-model.ts";
import type { DeviceManageViewProps } from "./device-manage-view.tsx";
import { compareIsoTime } from "./fleet-model.ts";
import { type HostManageTab, deriveHostStatusPresentation } from "./host-row.tsx";
import { useFleetTranslation } from "./i18n.ts";
import type { CatalogRefreshState } from "./model-catalog-hints.tsx";
import { buildHostProviderCatalog } from "./model-config-form.tsx";

export function useDeviceDraft(props: DeviceManageViewProps) {
  const { t, locale } = useFleetTranslation();
  const {
    initialTab,
    model,
    busyThis,
    batchBusy,
    hostOverrides,
    anchorPrompt,
    closeHandlerRef,
    onClose,
  } = props;

  const [modelRefresh, setModelRefresh] = useState<Record<string, CatalogRefreshState>>({});
  const [tab, setTab] = useState<HostManageTab>(initialTab);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [confirmDiscardClose, setConfirmDiscardClose] = useState(false);
  const [showUnavailableProviders, setShowUnavailableProviders] = useState(false);
  const [showTechDetails, setShowTechDetails] = useState(false);

  const {
    host: h,
    r,
    live,
    inspectState,
    online,
    excluded,
    hubPushPaused,
    hasDeployment,
    sourceRev,
    versionBehind,
    hasFailure,
    allBlockers,
    unresolvedModelBlockers,
    hasPendingOverrideEdits,
  } = model;

  // Auto-expand blocked/drifted roles, keeping blocked roles with suggestions collapsed when >2 to prevent form walls.
  const [expandedRoles, setExpandedRoles] = useState<Record<string, boolean>>(() =>
    computeAutoExpandedRoles(live),
  );

  useEffect(() => {
    if (!live?.roleStatuses) return;
    const autoMap = computeAutoExpandedRoles(live);
    setExpandedRoles((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const [roleId, shouldExpand] of Object.entries(autoMap)) {
        if (!(roleId in next) && shouldExpand) {
          next[roleId] = true;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [live?.inspectedAt]);

  const hostLocked = Boolean(busyThis) || Boolean(h.autoAligning) || batchBusy;
  const inspecting = inspectState?.state === "loading";
  const pendingCount = Object.keys(hostOverrides ?? {}).length;
  const hasUnsaved = pendingCount > 0;
  const inlineAnchor = anchorPrompt && anchorPrompt.serverId === h.serverId ? anchorPrompt : null;

  useEffect(() => {
    setModelRefresh((prev) =>
      Object.values(prev).some((request) => request.serverId !== h.serverId) ? {} : prev,
    );
    setTab(initialTab);
    setConfirmRemove(false);
    setConfirmDiscardClose(false);
  }, [h.serverId, initialTab]);

  useEffect(() => {
    if (confirmDiscardClose && !hasUnsaved) {
      setConfirmDiscardClose(false);
    }
  }, [confirmDiscardClose, hasUnsaved]);

  const requestClose = () => {
    if (hasUnsaved && busyThis?.operation !== "hub_push") {
      setConfirmDiscardClose(true);
      return;
    }
    onClose();
  };

  useEffect(() => {
    closeHandlerRef.current = requestClose;
    return () => {
      closeHandlerRef.current = null;
    };
  }, [busyThis, hasUnsaved, onClose]);
  return {
    ...props,
    refresh: { state: modelRefresh, setState: setModelRefresh },
    t,
    live,
    unresolvedModelBlockers,
    hasPendingOverrideEdits,
    r,
    hostLocked,
    h,
    excluded,
    hubPushPaused,
    sourceRev,
    allBlockers,
    versionBehind,
    setShowUnavailableProviders,
    showUnavailableProviders,
    online,
    inspecting,
    hasUnsaved,
    hasDeployment,
    tab,
    setTab,
    setConfirmRemove,
    confirmDiscardClose,
    inlineAnchor,
    pendingCount,
    setConfirmDiscardClose,
    requestClose,
    inspectState,
    expandedRoles,
    setExpandedRoles,
    confirmRemove,
    setShowTechDetails,
    showTechDetails,
    locale,
    hasFailure,
  };
}

export function useDeviceCatalog({
  model,
  busyThis,
  t,
  live,
  unresolvedModelBlockers,
  hasPendingOverrideEdits,
  note,
  r,
  hostOverrides,
}: ReturnType<typeof useDeviceDraft>) {
  const { statusText, statusTone, quietStatusText } = deriveHostStatusPresentation(model, busyThis, t);
  const hostCatalog = useMemo(() => buildHostProviderCatalog(live, t), [live, t]);
  const providerMetaById = useMemo(() => {
    const map = new Map<string, ProviderCatalogEntry>();
    for (const p of live?.providers ?? []) {
      if (p?.id) map.set(p.id, p);
    }
    return map;
  }, [live?.providers]);
  const readyProviderIds = useMemo(() => new Set(hostCatalog.providers.map((p) => p.id)), [hostCatalog]);
  const unavailableProviders = useMemo(
    () => (live?.providers ?? []).filter((p) => !readyProviderIds.has(p.id)),
    [live?.providers, readyProviderIds],
  );

  const displayRoles = useMemo(
    () =>
      (live?.roleStatuses ?? []).filter(
        (role) => role.state !== "skipped" || hostOverrides?.[role.id] !== undefined,
      ),
    [live?.roleStatuses, hostOverrides],
  );
  const modelsAttention = unresolvedModelBlockers.length > 0 || hasPendingOverrideEdits;
  const showNoteBanner =
    Boolean(note) && (!note!.ok || !r?.lastSyncAt || compareIsoTime(note!.at, r.lastSyncAt) >= 0);

  // Blocked roles that carry a non-null suggestedMatch (either on RoleInspection or matching ModelBlocker)
  const suggestedBlockedRoles = useMemo(() => {
    const list: Array<{ role: RoleInspection; suggested: SuggestedModelMatch }> = [];
    for (const role of displayRoles) {
      if (role.state !== "blocked") continue;
      if (hostOverrides && hostOverrides[role.id] !== undefined) continue;
      const candidate = resolveRoleSuggestedMatch(role, live?.blockers);
      if (candidate) {
        list.push({ role, suggested: candidate });
      }
    }
    return list;
  }, [displayRoles, hostOverrides, live?.blockers]);
  return {
    suggestedBlockedRoles,
    providerMetaById,
    hostCatalog,
    unavailableProviders,
    displayRoles,
    modelsAttention,
    statusText,
    statusTone,
    quietStatusText,
    showNoteBanner,
    readyProviderIds,
  };
}

export function createDeviceActions(
  { suggestedBlockedRoles, providerMetaById }: ReturnType<typeof useDeviceCatalog>,
  {
    hostLocked,
    onSetRoleOverride,
    onApplyModelOverrides,
    toast,
    t,
    h,
    excluded,
    hubPushPaused,
    sourceRev,
    live,
    r,
    allBlockers,
    compact,
    canvasWidth,
    versionBehind,
  }: ReturnType<typeof useDeviceDraft>,
) {
  function applySuggestedModels(syncImmediately: boolean) {
    if (suggestedBlockedRoles.length === 0 || hostLocked) return;
    const overridePatch: Record<string, KitProfileOverride | null> = {};
    for (const { role, suggested } of suggestedBlockedRoles) {
      const nextProv = suggested.provider.trim();
      const nextModel = suggested.model.trim();
      const provMeta = providerMetaById.get(nextProv);
      const nextMode =
        suggested.modeId?.trim() || resolveModeIdForProvider(role.expectedModeId, provMeta) || null;
      const modeChanged =
        nextProv !== role.expectedProvider || nextMode !== (role.expectedModeId ?? null);
      const patch = {
        provider: nextProv,
        model: nextModel,
        thinkingOptionId: suggested.thinkingOptionId ?? null,
        ...(modeChanged ? { modeId: nextMode } : {}),
      };
      overridePatch[role.id] = patch;
      onSetRoleOverride(role.id, patch);
    }
    if (syncImmediately) {
      onApplyModelOverrides(overridePatch);
    } else {
      toast.show(t("deviceDetail.appliedSuggestedToast", { count: suggestedBlockedRoles.length }));
    }
  }

  function copyDiagnostics() {
    const payload = {
      label: h.label,
      serverId: h.serverId,
      isSelf: h.isSelf,
      status: h.status,
      target: h.targetDescription,
      excluded,
      hubPushPaused,
      sourceRevision: sourceRev,
      installedDigest: live?.installedDigest ?? r?.installedDigest ?? null,
      lastSyncAt: r?.lastSyncAt ?? null,
      lastObservedAt: r?.lastObservedAt ?? null,
      lastError: r?.lastError ?? null,
      blockers: allBlockers,
      roleStatuses: (live?.roleStatuses ?? []).map((rs) => ({
        id: rs.id,
        state: rs.state,
        expectedProvider: rs.expectedProvider,
        expectedModel: rs.expectedModel,
        actualProvider: rs.actualProvider,
        actualModel: rs.actualModel,
        blocker: (live?.blockers ?? []).find((b) => b.profileId === rs.id) ?? null,
      })),
    };
    void copyText(JSON.stringify(payload, null, 2))
      .then(() => toast.show(t("deviceDetail.copiedDiagnostics")))
      .catch(() => toast.error(t("common.copyFailed")));
  }

  const useTwoCol = !compact && (canvasWidth === undefined || canvasWidth === 0 || canvasWidth >= 860);
  const hPad = compact ? 14 : 28;
  const skillsUpToDate = Boolean(live?.skillMounted && !versionBehind);
  return { skillsUpToDate, hPad, useTwoCol, applySuggestedModels, copyDiagnostics };
}
