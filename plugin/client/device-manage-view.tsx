import React, { useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, copyText } from "@getpaseo/plugin/client/ui";
import type { SuggestedModelMatch } from "../shared/contracts.ts";
import type { EnrollmentPolicy } from "../shared/settings.ts";
import {
  formatProviderLabel,
  resolveModeIdForProvider,
  type ProviderCatalogEntry,
  type RoleInspection,
} from "../shared/remote-ops.ts";
import {
  compareIsoTime,
  formatLocalTime,
  shortSha,
  translateBlockers,
  type AnchorPromptState,
  type HostBusyState,
  type HostNote,
  type HostViewModel,
} from "./fleet-model.ts";
import { DetailPageLayout } from "./detail-page-layout.tsx";
import { deriveHostStatusPresentation, type HostManageTab } from "./host-row.tsx";
import { localizeServerMessage, useFleetTranslation } from "./i18n.ts";
import {
  ModelConfigForm,
  buildHostProviderCatalog,
  type ModelConfigValue,
} from "./model-config-form.tsx";
import {
  ActionButton,
  CompactSwitch,
  HairlineList,
  InlineBanner,
  QuietTag,
  StatusIndicator,
} from "./ui-primitives.tsx";

export interface DeviceManageViewProps {
  open?: boolean;
  initialTab: HostManageTab;
  model: HostViewModel;
  compact: boolean;
  canvasWidth?: number;
  colors: PluginTheme["colors"];
  policy: EnrollmentPolicy;
  policySaving: boolean;
  kitSkills: readonly string[];
  expectedMcpEnabled: boolean;
  busyThis: HostBusyState | undefined;
  batchBusy: boolean;
  note: HostNote | undefined;
  hostOverrides: Record<string, any> | undefined;
  anchorPrompt: AnchorPromptState | null;
  closeHandlerRef: { current: (() => void) | null };
  onClose: () => void;
  onPush: () => void;
  onInspect: () => void;
  onToggleHubPush: (enable: boolean) => void;
  onToggleExclude: (exclude: boolean) => void;
  onRemoveHubHost: (registrationId: string, label: string, serverId?: string) => void;
  onSetRoleOverride: (
    profileId: string,
    patch: {
      provider?: string;
      model: string;
      thinkingOptionId?: string | null;
      modeId?: string | null;
    },
  ) => void;
  onStageRestoreRoleDefault: (profileId: string) => void;
  onClearRoleOverride: (profileId: string) => void;
  onApplyModelOverrides: (overridePatch?: Record<string, any>) => void;
  onDiscardModelOverrides: () => void;
  onConfirmAnchor: (target: AnchorPromptState) => void;
  onCancelAnchor: () => void;
  toast: { show: (message: string) => void; error: (message: string) => void };
}

function resolveRoleSuggestedMatch(
  role: RoleInspection,
  blockers: readonly any[] | undefined,
): SuggestedModelMatch | null {
  const fromBlocker = (blockers ?? []).find((b: any) => b?.profileId === role.id)
    ?.suggestedMatch as SuggestedModelMatch | null | undefined;
  const candidate = (role.suggestedMatch ?? fromBlocker) as
    | SuggestedModelMatch
    | null
    | undefined;
  if (candidate && candidate.provider?.trim() && candidate.model?.trim()) {
    return candidate;
  }
  return null;
}

function computeAutoExpandedRoles(live: HostViewModel["live"]): Record<string, boolean> {
  const map: Record<string, boolean> = {};
  const roles = live?.roleStatuses ?? [];
  const suggestedBlockedCount = roles.filter(
    (role) => role.state === "blocked" && Boolean(resolveRoleSuggestedMatch(role, live?.blockers)),
  ).length;
  const collapseSuggestedBlocked = suggestedBlockedCount > 2;
  for (const role of roles) {
    if (role.state === "drifted") {
      map[role.id] = true;
    } else if (role.state === "blocked") {
      const hasSug = Boolean(resolveRoleSuggestedMatch(role, live?.blockers));
      if (!collapseSuggestedBlocked || !hasSug) {
        map[role.id] = true;
      }
    }
  }
  return map;
}

/**
 * Full-canvas Device Detail view built on DetailPageLayout.
 * Desktop wide screens (>= 860px) render Roles on the left and Providers + Skills/MCP on the right.
 * Supports 1-click Apply Suggested Models for blocked roles with non-null suggestedMatch.
 */
export function DeviceManageBody(props: DeviceManageViewProps) {
  const { t, locale } = useFleetTranslation();
  const {
    initialTab,
    model,
    compact,
    canvasWidth,
    colors,
    policy,
    policySaving,
    kitSkills,
    expectedMcpEnabled,
    busyThis,
    batchBusy,
    note,
    hostOverrides,
    anchorPrompt,
    closeHandlerRef,
    onClose,
    onPush,
    onInspect,
    onToggleHubPush,
    onToggleExclude,
    onRemoveHubHost,
    onSetRoleOverride,
    onStageRestoreRoleDefault,
    onClearRoleOverride,
    onApplyModelOverrides,
    onDiscardModelOverrides,
    onConfirmAnchor,
    onCancelAnchor,
    toast,
  } = props;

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
  const inlineAnchor =
    anchorPrompt && anchorPrompt.serverId === h.serverId ? anchorPrompt : null;

  useEffect(() => {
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
    if (hostLocked) {
      toast.error(t("deviceDetail.busyCloseError"));
      return;
    }
    if (hasUnsaved) {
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
  }, [hostLocked, hasUnsaved, onClose, toast]);

  const { statusText, statusTone, quietStatusText } = deriveHostStatusPresentation(
    model,
    busyThis,
    t,
  );
  const hostCatalog = useMemo(() => buildHostProviderCatalog(live, t), [live, t]);
  const providerMetaById = useMemo(() => {
    const map = new Map<string, ProviderCatalogEntry>();
    for (const p of live?.providers ?? []) {
      if (p?.id) map.set(p.id, p);
    }
    return map;
  }, [live?.providers]);
  const readyProviderIds = useMemo(
    () => new Set(hostCatalog.providers.map((p) => p.id)),
    [hostCatalog],
  );
  const unavailableProviders = useMemo(
    () => (live?.providers ?? []).filter((p) => !readyProviderIds.has(p.id)),
    [live?.providers, readyProviderIds],
  );

  const displayRoles = live?.roleStatuses ?? [];
  const modelsAttention = unresolvedModelBlockers.length > 0 || hasPendingOverrideEdits;
  const showNoteBanner =
    Boolean(note) &&
    (!note!.ok || !r?.lastSyncAt || compareIsoTime(note!.at, r.lastSyncAt) >= 0);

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

  function applySuggestedModels(syncImmediately: boolean) {
    if (suggestedBlockedRoles.length === 0 || hostLocked) return;
    const overridePatch: Record<string, any> = {};
    for (const { role, suggested } of suggestedBlockedRoles) {
      const nextProv = suggested.provider.trim();
      const nextModel = suggested.model.trim();
      const provMeta = providerMetaById.get(nextProv);
      const nextMode =
        suggested.modeId?.trim() ||
        resolveModeIdForProvider(role.expectedModeId, provMeta) ||
        null;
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
      toast.show(
        t("deviceDetail.appliedSuggestedToast", { count: suggestedBlockedRoles.length }),
      );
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

  const useTwoCol =
    !compact && (canvasWidth === undefined || canvasWidth === 0 || canvasWidth >= 860);
  const hPad = compact ? 14 : 28;
  const skillsUpToDate = Boolean(live?.skillMounted && !versionBehind);

  const providersCard =
    live && (hostCatalog.providers.length > 0 || unavailableProviders.length > 0) ? (
      <HairlineList
        title={
          hostCatalog.providers.length > 0
            ? t("deviceDetail.availableProvidersTitle")
            : t("deviceDetail.providerStatusTitle")
        }
        headerRight={
          unavailableProviders.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => setShowUnavailableProviders((v) => !v)}
              style={{ paddingVertical: 2 }}
            >
              <Text style={{ fontSize: 11, color: colors.foregroundMuted }}>
                {`${t("deviceDetail.moreUnavailableProviders", { count: unavailableProviders.length })} ${showUnavailableProviders ? "▴" : "▾"}`}
              </Text>
            </Pressable>
          ) : undefined
        }
        colors={colors}
      >
        <View style={{ paddingHorizontal: compact ? 12 : 14, paddingVertical: 11, gap: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
            {hostCatalog.providers.length > 0 ? (
              hostCatalog.providers.map((p) => (
                <QuietTag key={p.id} text={`${p.label} (${p.models.length})`} colors={colors} />
              ))
            ) : (
              <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>
                {t("deviceDetail.noEnabledProviders")}
              </Text>
            )}
          </View>
          {showUnavailableProviders && unavailableProviders.length > 0 && (
            <Text
              style={{
                borderTopWidth: 1,
                borderTopColor: colors.border,
                paddingTop: 8,
                fontSize: 11,
                lineHeight: 16,
                color: colors.foregroundMuted,
              }}
            >
              {t("deviceDetail.unavailableProvidersHint", {
                providers: unavailableProviders.map((p) => p.label).join(t("common.dotSeparator")),
              })}
            </Text>
          )}
        </View>
      </HairlineList>
    ) : null;

  const skillsToolsCard = live ? (
    <HairlineList title={t("deviceDetail.skillsAndToolsTitle")} colors={colors}>
      <View
        style={{
          paddingHorizontal: compact ? 12 : 14,
          paddingVertical: 11,
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
        }}
      >
        <Text style={{ fontSize: 13, color: colors.foreground }}>
          {t("deviceDetail.sharedSkillsCount", { count: kitSkills.length })}
        </Text>
        <StatusIndicator
          text={skillsUpToDate ? t("devices.statusSynced") : t("roles.fleetSummary.pendingSync")}
          tone={skillsUpToDate ? "success" : "warning"}
          quietText={skillsUpToDate}
          colors={colors}
        />
      </View>
      <View
        style={{
          borderTopWidth: 1,
          borderTopColor: colors.border,
          paddingHorizontal: compact ? 12 : 14,
          paddingVertical: 11,
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
        }}
      >
        <Text style={{ fontSize: 13, color: colors.foreground }}>
          {t("settings.mcpSectionTitle")}
        </Text>
        <StatusIndicator
          text={
            live.mcpEnabled === expectedMcpEnabled
              ? live.mcpEnabled
                ? t("common.enabled")
                : t("common.disabled")
              : !expectedMcpEnabled && live.mcpEnabled
                ? t("deviceDetail.mcpKeptLocal")
                : t("deviceDetail.mcpPendingEnable")
          }
          tone={
            live.mcpEnabled === expectedMcpEnabled || (!expectedMcpEnabled && live.mcpEnabled)
              ? "success"
              : "warning"
          }
          quietText={
            live.mcpEnabled === expectedMcpEnabled || (!expectedMcpEnabled && live.mcpEnabled)
          }
          colors={colors}
        />
      </View>
    </HairlineList>
  ) : null;

  const headerRight = (
    <>
      {online && !excluded && (
        <ActionButton
          label={inspecting ? t("common.checking") : t("deviceDetail.checkStatusBtn")}
          testActionLabel={t("deviceDetail.recheckDeviceA11y")}
          variant="ghost"
          size="sm"
          disabled={hostLocked || inspecting}
          onPress={onInspect}
          colors={colors}
        />
      )}
      {online && !excluded && !hasUnsaved && (
        <ActionButton
          label={
            busyThis
              ? t("deviceDetail.syncingBtn")
              : hasDeployment
                ? t("deviceDetail.syncNow")
                : t("devices.row.firstSyncAction")
          }
          testActionLabel={t("deviceDetail.syncDeviceA11y")}
          variant={unresolvedModelBlockers.length > 0 ? "secondary" : "primary"}
          size="sm"
          disabled={hostLocked}
          onPress={onPush}
          colors={colors}
        />
      )}
    </>
  );

  const headerExtra = (
    <View
      style={{
        flexDirection: "row",
        alignSelf: compact ? "stretch" : "flex-start",
        padding: 3,
        borderRadius: 8,
        backgroundColor: colors.surface0,
        borderWidth: 1,
        borderColor: colors.border,
        gap: 4,
      }}
    >
      {(
        [
          {
            id: "models" as const,
            label:
              displayRoles.length > 0
                ? `${t("deviceDetail.tabRoleModels")} (${displayRoles.length})${modelsAttention ? " ●" : ""}`
                : `${t("deviceDetail.tabRoleModels")}${modelsAttention ? " ●" : ""}`,
          },
          { id: "manage" as const, label: t("deviceDetail.tabDeviceSettings") },
        ] as const
      ).map((item) => {
        const active = tab === item.id;
        return (
          <Pressable
            key={item.id}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            onPress={() => {
              setTab(item.id);
              setConfirmRemove(false);
            }}
            style={{
              flex: compact ? 1 : undefined,
              minWidth: compact ? undefined : 120,
              minHeight: 30,
              borderRadius: 6,
              paddingHorizontal: 14,
              paddingVertical: 5,
              alignItems: "center",
              justifyContent: "center",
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
              {item.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );

  const topBanner =
    confirmDiscardClose || inlineAnchor ? (
      <View>
        {confirmDiscardClose && (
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
                {t("deviceDetail.discardUnsavedBanner", { count: pendingCount })}
              </Text>
              <View style={{ flexDirection: "row", gap: 8 }}>
                <ActionButton
                  label={t("deviceDetail.continueAdjusting")}
                  variant="secondary"
                  size="sm"
                  onPress={() => setConfirmDiscardClose(false)}
                  colors={colors}
                />
                <ActionButton
                  label={t("common.discardAndBack")}
                  testActionLabel={t("deviceDetail.confirmDiscardOverridesA11y")}
                  variant="primary"
                  size="sm"
                  onPress={() => {
                    setConfirmDiscardClose(false);
                    onDiscardModelOverrides();
                    onClose();
                  }}
                  colors={colors}
                />
              </View>
            </View>
          </View>
        )}
        {inlineAnchor && (
          <View
            style={{
              paddingHorizontal: hPad,
              paddingVertical: 10,
              backgroundColor: colors.surface2,
              borderBottomWidth: 1,
              borderColor: colors.statusWarning,
            }}
          >
            <View style={{ width: "100%", maxWidth: compact ? undefined : 1280, gap: 8 }}>
              <Text style={{ fontSize: 12, lineHeight: 18, color: colors.statusWarning }}>
                {t("deviceDetail.inlineAnchorNotice", { host: inlineAnchor.hostLabel })}
              </Text>
              <View style={{ flexDirection: "row", gap: 8 }}>
                <ActionButton
                  label={t("common.cancel")}
                  variant="secondary"
                  size="sm"
                  onPress={onCancelAnchor}
                  colors={colors}
                />
                <ActionButton
                  label={t("deviceDetail.confirmInitHomeContinue")}
                  testActionLabel={t("deviceDetail.confirmInitHomeA11y")}
                  variant="primary"
                  size="sm"
                  disabled={hostLocked}
                  onPress={() => onConfirmAnchor(inlineAnchor)}
                  colors={colors}
                />
              </View>
            </View>
          </View>
        )}
      </View>
    ) : undefined;

  const footer = hasUnsaved ? (
    <View
      style={{
        flexDirection: compact ? "column" : "row",
        justifyContent: "space-between",
        alignItems: compact ? "stretch" : "center",
        gap: 8,
      }}
    >
      <StatusIndicator
        text={t("deviceDetail.stagedOverridesCount", { count: pendingCount })}
        tone="accent"
        colors={colors}
      />
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
        <ActionButton
          label={t("common.discard")}
          testActionLabel={t("deviceDetail.discardOverridesA11y")}
          variant="secondary"
          disabled={hostLocked}
          onPress={onDiscardModelOverrides}
          colors={colors}
        />
        <ActionButton
          label={t("deviceDetail.applyToThisDevice")}
          testActionLabel={t("deviceDetail.applyOverridesA11y")}
          variant="primary"
          disabled={hostLocked || !online}
          onPress={() => onApplyModelOverrides()}
          colors={colors}
        />
      </View>
    </View>
  ) : undefined;

  return (
    <DetailPageLayout
      backLabel={t("deviceDetail.backLabelArrow")}
      backTestLabel={t("deviceDetail.backLabelA11y")}
      backDisabled={hostLocked}
      onBack={requestClose}
      title={h.label}
      titleAccessory={
        <>
          {h.isSelf && <QuietTag text={t("common.thisDevice")} colors={colors} />}
          <StatusIndicator
            text={statusText}
            tone={statusTone}
            quietText={quietStatusText}
            colors={colors}
          />
        </>
      }
      headerRight={headerRight}
      headerExtra={headerExtra}
      topBanner={topBanner}
      footer={footer}
      compact={compact}
      colors={colors}
    >
      {showNoteBanner && note && (
        <InlineBanner tone={note.ok ? "success" : "danger"} message={note.text} colors={colors} />
      )}

      {tab === "models" && (
        <View style={{ gap: 14 }}>
          {allBlockers.length > 0 &&
            !allBlockers.every((code) => code === "MODEL_OVERRIDE_REQUIRED") && (
              <InlineBanner
                tone="danger"
                message={t("deviceDetail.needsAttentionBanner", {
                  detail: translateBlockers(allBlockers, t) ?? "",
                })}
                colors={colors}
              />
            )}

          {excluded ? (
            <InlineBanner
              tone="neutral"
              title={t("deviceDetail.excludedBannerTitle")}
              message={t("deviceDetail.excludedBannerBody")}
              colors={colors}
              actions={
                <ActionButton
                  label={t("devices.row.resumeIncludeAction")}
                  variant="primary"
                  size="sm"
                  disabled={hostLocked || policySaving}
                  onPress={() => onToggleExclude(false)}
                  colors={colors}
                />
              }
            />
          ) : !live ? (
            <InlineBanner
              tone={inspectState?.state === "error" ? "danger" : "neutral"}
              title={
                !h.hasRealServerId
                  ? h.status === "error"
                    ? t("devices.row.firstConnectFailed")
                    : t("deviceDetail.waitingFirstConnectTitle")
                  : !online
                    ? t("deviceDetail.deviceOfflineTitle")
                    : inspectState?.state === "error"
                      ? t("deviceDetail.loadModelsFailedTitle")
                      : t("deviceDetail.loadingModelsTitle")
              }
              message={
                !online
                  ? (h.errorMessage ?? t("deviceDetail.deviceOfflineHint"))
                  : inspectState?.state === "error"
                    ? (inspectState.error ?? t("deviceDetail.loadModelsFailedHint"))
                    : t("deviceDetail.loadingModelsHint")
              }
              colors={colors}
              actions={
                online ? (
                  <ActionButton
                    label={inspecting ? t("common.checking") : t("deviceDetail.recheck")}
                    variant="secondary"
                    size="sm"
                    disabled={hostLocked || inspecting}
                    onPress={onInspect}
                    colors={colors}
                  />
                ) : undefined
              }
            />
          ) : (
            <View
              style={
                useTwoCol
                  ? { flexDirection: "row", alignItems: "flex-start", gap: 24 }
                  : { gap: 14 }
              }
            >
              {!useTwoCol && providersCard}

              <View style={useTwoCol ? { flex: 12, minWidth: 0, gap: 14 } : { gap: 14 }}>
                {/* 1-Click Apply Suggested Models Banner when blocked roles have suggestedMatch */}
                {suggestedBlockedRoles.length > 0 && online && (
                  <InlineBanner
                    tone="accent"
                    message={t("deviceDetail.applySuggestedModelsHint", {
                      count: suggestedBlockedRoles.length,
                    })}
                    colors={colors}
                    actions={
                      <>
                        <ActionButton
                          label={t("deviceDetail.reviewSuggestedFirst")}
                          variant="secondary"
                          size="sm"
                          disabled={hostLocked}
                          onPress={() => applySuggestedModels(false)}
                          colors={colors}
                        />
                        <ActionButton
                          label={t("deviceDetail.applySuggestedModels")}
                          testActionLabel={t("deviceDetail.applySuggestedModels")}
                          variant="primary"
                          size="sm"
                          disabled={hostLocked}
                          onPress={() => applySuggestedModels(true)}
                          colors={colors}
                        />
                      </>
                    }
                  />
                )}

                <HairlineList
                  title={t("deviceDetail.tabRoleModels")}
                  headerRight={
                    <Text style={{ fontSize: 11, color: colors.foregroundMuted }}>
                      {t("deviceDetail.onlyAffectsThisDevice")}
                    </Text>
                  }
                  colors={colors}
                >
                  {displayRoles.map((role, idx) => {
                    const pending = hostOverrides?.[role.id];
                    const hasPending = pending !== undefined;
                    const isBlocker = role.state === "blocked";
                    const expanded = Boolean(expandedRoles[role.id]);

                    const effectiveProvider =
                      pending === null
                        ? role.expectedProvider
                        : pending?.provider && readyProviderIds.has(pending.provider)
                          ? pending.provider
                          : role.actualProvider && readyProviderIds.has(role.actualProvider)
                            ? role.actualProvider
                            : readyProviderIds.has(role.expectedProvider)
                              ? role.expectedProvider
                              : (hostCatalog.providers[0]?.id ?? role.expectedProvider);

                    const effectiveModel =
                      pending === null
                        ? role.expectedModel
                        : pending?.model !== undefined
                          ? pending.model
                          : effectiveProvider === role.actualProvider && role.actualModel
                            ? role.actualModel
                            : effectiveProvider === role.expectedProvider && role.defaultAvailable
                              ? role.expectedModel
                              : "";

                    const effectiveThinking =
                      pending === null
                        ? (role.expectedThinking ?? "")
                        : pending
                          ? (pending.thinkingOptionId ?? "")
                          : effectiveProvider === role.actualProvider
                            ? (role.actualThinking ?? "")
                            : effectiveProvider === role.expectedProvider && role.defaultAvailable
                              ? (role.expectedThinking ?? "")
                              : "";

                    const provMeta = providerMetaById.get(effectiveProvider);
                    const effectiveModeId =
                      pending === null
                        ? (role.expectedModeId ?? "")
                        : pending
                          ? "modeId" in pending
                            ? (pending.modeId ?? "")
                            : (resolveModeIdForProvider(role.expectedModeId, provMeta) ?? "")
                          : effectiveProvider === role.actualProvider && role.actualModeId
                            ? role.actualModeId
                            : (resolveModeIdForProvider(role.expectedModeId, provMeta) ?? "");

                    const activeProvEntry = hostCatalog.providers.find(
                      (p) => p.id === effectiveProvider,
                    );
                    const activeModelObj = activeProvEntry?.models.find(
                      (m) => m.id === effectiveModel,
                    );
                    const modelDisplay =
                      activeModelObj?.label?.trim() || effectiveModel || t("common.pendingSelect");
                    const provDisplay = formatProviderLabel(effectiveProvider, provMeta?.label);

                    const stateTone = hasPending
                      ? "accent"
                      : isBlocker
                        ? "danger"
                        : role.state === "adapted" ||
                            role.state === "drifted" ||
                            role.state === "missing"
                          ? "warning"
                          : "success";
                    const stateLabel = hasPending
                      ? t("common.pendingApply")
                      : isBlocker
                        ? t("deviceDetail.stateBlocked")
                        : role.state === "adapted"
                          ? t("deviceDetail.stateAdapted")
                          : role.state === "drifted"
                            ? t("deviceDetail.stateDrifted")
                            : role.state === "missing"
                              ? t("deviceDetail.stateMissing")
                              : t("deviceDetail.stateSynced");

                    const expectedProvMeta = providerMetaById.get(role.expectedProvider);
                    const expectedModeIncompatible = Boolean(
                      role.expectedModeId &&
                        expectedProvMeta &&
                        expectedProvMeta.modes.length > 0 &&
                        !expectedProvMeta.modes.some((m) => m.id === role.expectedModeId),
                    );
                    const showHostModeField =
                      effectiveProvider !== role.expectedProvider || expectedModeIncompatible;
                    const expectedModelObj = hostCatalog.providers
                      .find((p) => p.id === role.expectedProvider)
                      ?.models.find((m) => m.id === role.expectedModel);
                    const expectedModelDisplay =
                      expectedModelObj?.label?.trim() || role.expectedModel;
                    const roleSuggested = !hasPending && isBlocker
                      ? resolveRoleSuggestedMatch(role, live?.blockers)
                      : null;
                    const sugProvMeta = roleSuggested
                      ? providerMetaById.get(roleSuggested.provider.trim())
                      : undefined;
                    const sugModelObj = roleSuggested
                      ? hostCatalog.providers
                          .find((p) => p.id === roleSuggested.provider.trim())
                          ?.models.find((m) => m.id === roleSuggested.model.trim())
                      : undefined;
                    const rowSummaryLine = roleSuggested
                      ? `${formatProviderLabel(role.expectedProvider, expectedProvMeta?.label)} · ${expectedModelDisplay} → ${t(
                          "deviceDetail.suggestedShortPrefix",
                          {
                            provider: formatProviderLabel(
                              roleSuggested.provider.trim(),
                              sugProvMeta?.label,
                            ),
                            model: sugModelObj?.label?.trim() || roleSuggested.model.trim(),
                          },
                        )}`
                      : `${provDisplay} · ${modelDisplay}`;

                    const canRestoreDefault =
                      online &&
                      (role.state === "adapted" || role.state === "drifted") &&
                      role.defaultAvailable &&
                      pending !== null;

                    const handleModelFormChange = (nextCfg: ModelConfigValue) => {
                      const nextProv = nextCfg.provider.trim();
                      const nextModel = nextCfg.model.trim();
                      const nextThink = nextCfg.thinkingOptionId.trim() || null;
                      const nextMode = nextCfg.modeId.trim() || null;
                      if (!nextModel) {
                        onClearRoleOverride(role.id);
                        return;
                      }
                      const matchesDefault =
                        Boolean(role.expectedModel) &&
                        nextProv === role.expectedProvider &&
                        nextModel === role.expectedModel &&
                        nextThink === (role.expectedThinking ?? null) &&
                        nextMode === (role.expectedModeId ?? null);
                      if (matchesDefault) {
                        if (role.state === "adapted" || role.state === "drifted") {
                          onStageRestoreRoleDefault(role.id);
                        } else {
                          onClearRoleOverride(role.id);
                        }
                        return;
                      }
                      const matchesActual =
                        role.installed &&
                        role.state !== "drifted" &&
                        nextProv === role.actualProvider &&
                        nextModel === role.actualModel &&
                        nextThink === (role.actualThinking ?? null) &&
                        nextMode === (role.actualModeId ?? null);
                      if (matchesActual) {
                        onClearRoleOverride(role.id);
                        return;
                      }
                      const modeChanged =
                        nextProv !== role.expectedProvider ||
                        nextMode !== (role.expectedModeId ?? null) ||
                        nextMode !== (role.actualModeId ?? null);
                      onSetRoleOverride(role.id, {
                        provider: nextProv,
                        model: nextModel,
                        thinkingOptionId: nextThink,
                        ...(modeChanged ? { modeId: nextMode } : {}),
                      });
                    };

                    return (
                      <View
                        key={role.id}
                        style={{
                          borderTopWidth: idx === 0 ? 0 : 1,
                          borderTopColor: colors.border,
                        }}
                      >
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={t("deviceDetail.expandRoleConfigA11y", {
                            name: role.name,
                          })}
                          onPress={() =>
                            setExpandedRoles((prev) => ({ ...prev, [role.id]: !expanded }))
                          }
                          style={({ pressed, hovered }: any) => ({
                            paddingHorizontal: compact ? 12 : 14,
                            paddingVertical: 11,
                            backgroundColor: hovered ? colors.surface2 : colors.surface1,
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                            opacity: pressed ? 0.85 : 1,
                          })}
                        >
                          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                            <Text
                              numberOfLines={1}
                              style={{ fontSize: 13, fontWeight: "600", color: colors.foreground }}
                            >
                              {role.name}
                            </Text>
                            <Text
                              numberOfLines={1}
                              style={{ fontSize: 12, color: colors.foregroundMuted }}
                            >
                              {rowSummaryLine}
                            </Text>
                          </View>
                          <View
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 8,
                              flexShrink: 0,
                            }}
                          >
                            <StatusIndicator
                              text={stateLabel}
                              tone={stateTone}
                              quietText={stateTone === "success"}
                              colors={colors}
                            />
                            <Icon
                              name={expanded ? "ChevronUp" : "ChevronDown"}
                              size={14}
                              color={colors.foregroundMuted}
                            />
                          </View>
                        </Pressable>

                        {expanded && (
                          <View
                            style={{
                              backgroundColor: colors.surface0,
                              borderTopWidth: 1,
                              borderTopColor: colors.border,
                              paddingBottom: 6,
                            }}
                          >
                            <View
                              style={{
                                paddingHorizontal: compact ? 12 : 14,
                                paddingTop: 8,
                                paddingBottom: 4,
                                flexDirection: "row",
                                justifyContent: "space-between",
                                alignItems: "center",
                                flexWrap: "wrap",
                                gap: 6,
                              }}
                            >
                              <Text style={{ fontSize: 11, color: colors.foregroundMuted }}>
                                {`${t("deviceDetail.sharedDefaultCaption", {
                                  provider: formatProviderLabel(role.expectedProvider),
                                  model: expectedModelDisplay,
                                })}${
                                  !role.defaultAvailable
                                    ? t("deviceDetail.unavailableOnDeviceSuffix")
                                    : ""
                                }`}
                              </Text>
                              {canRestoreDefault && (
                                <ActionButton
                                  label={t("deviceDetail.restoreDefault")}
                                  testActionLabel={t("deviceDetail.resetDefaultA11y", {
                                    name: role.name,
                                  })}
                                  variant="ghost"
                                  size="sm"
                                  disabled={hostLocked}
                                  onPress={() => onStageRestoreRoleDefault(role.id)}
                                  colors={colors}
                                />
                              )}
                            </View>

                            {hostCatalog.providers.length === 0 ? (
                              <Text
                                style={{
                                  paddingHorizontal: compact ? 12 : 14,
                                  paddingVertical: 8,
                                  fontSize: 12,
                                  color: colors.statusDanger,
                                }}
                              >
                                {t("deviceDetail.noProvidersForRoleError")}
                              </Text>
                            ) : (
                              <ModelConfigForm
                                value={{
                                  provider: effectiveProvider,
                                  model: effectiveModel,
                                  modeId: effectiveModeId,
                                  thinkingOptionId: effectiveThinking,
                                }}
                                catalog={hostCatalog}
                                restoreBaseline={
                                  role.installed && role.actualProvider && role.actualModel
                                    ? {
                                        provider: role.actualProvider,
                                        model: role.actualModel,
                                        modeId: role.actualModeId ?? "",
                                        thinkingOptionId: role.actualThinking ?? "",
                                      }
                                    : undefined
                                }
                                allowCustom={false}
                                showModeField={showHostModeField}
                                disabled={hostLocked || !online}
                                compact={compact}
                                colors={colors}
                                fieldPrefix={role.name}
                                onChange={handleModelFormChange}
                              />
                            )}
                          </View>
                        )}
                      </View>
                    );
                  })}
                </HairlineList>
              </View>

              {useTwoCol ? (
                <View style={{ flex: 7, minWidth: 0, gap: 14 }}>
                  {providersCard}
                  {skillsToolsCard}
                </View>
              ) : (
                skillsToolsCard
              )}
            </View>
          )}
        </View>
      )}

      {tab === "manage" && (
        <View style={{ width: "100%", maxWidth: compact ? undefined : 880, gap: 14 }}>
          <HairlineList title={t("deviceDetail.syncControlTitle")} colors={colors}>
            {!excluded && (
              <View
                style={{
                  paddingHorizontal: compact ? 12 : 14,
                  paddingVertical: 11,
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 12,
                }}
              >
                <View style={{ flex: 1, gap: 3 }}>
                  <Text style={{ fontSize: 13, fontWeight: "600", color: colors.foreground }}>
                    {t("deviceDetail.autoBatchSyncTitle")}
                  </Text>
                  <Text style={{ fontSize: 12, lineHeight: 17, color: colors.foregroundMuted }}>
                    {policy.hubAutoPush
                      ? t("deviceDetail.autoBatchSyncHintOn", { count: policy.intervalMinutes })
                      : t("deviceDetail.autoBatchSyncHintOff")}
                  </Text>
                </View>
                <CompactSwitch
                  value={!hubPushPaused}
                  caption={!hubPushPaused ? t("common.enabled") : t("deviceDetail.pausedCaption")}
                  disabled={hostLocked || policySaving}
                  accessibilityLabel={t("deviceDetail.toggleHostAutoSyncA11y", { label: h.label })}
                  onValueChange={onToggleHubPush}
                  colors={colors}
                />
              </View>
            )}

            <View
              style={{
                borderTopWidth: excluded ? 0 : 1,
                borderTopColor: colors.border,
                paddingHorizontal: compact ? 12 : 14,
                paddingVertical: 11,
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 12,
              }}
            >
              <View style={{ flex: 1, gap: 3 }}>
                <Text style={{ fontSize: 13, fontWeight: "600", color: colors.foreground }}>
                  {excluded
                    ? t("devices.row.resumeIncludeAction")
                    : t("deviceDetail.excludeDeviceTitle")}
                </Text>
                <Text style={{ fontSize: 12, lineHeight: 17, color: colors.foregroundMuted }}>
                  {excluded ? t("deviceDetail.resumeDeviceHint") : t("deviceDetail.excludeDeviceHint")}
                </Text>
              </View>
              <ActionButton
                label={
                  excluded ? t("devices.row.resumeIncludeAction") : t("deviceDetail.excludeActionBtn")
                }
                testActionLabel={
                  excluded ? t("devices.row.resumeDeviceA11y") : t("deviceDetail.excludeActionA11y")
                }
                variant="secondary"
                size="sm"
                disabled={hostLocked || policySaving}
                onPress={() => onToggleExclude(!excluded)}
                colors={colors}
              />
            </View>

            {!h.isSelf && h.registrationId && (
              <View
                style={{
                  borderTopWidth: 1,
                  borderTopColor: colors.border,
                  paddingHorizontal: compact ? 12 : 14,
                  paddingVertical: 11,
                  gap: 8,
                }}
              >
                {confirmRemove ? (
                  <InlineBanner
                    tone="danger"
                    title={t("deviceDetail.removeDeviceConfirm", { label: h.label })}
                    message={t("deviceDetail.removeConfirmBody")}
                    colors={colors}
                    actions={
                      <>
                        <ActionButton
                          label={t("common.cancel")}
                          variant="secondary"
                          size="sm"
                          onPress={() => setConfirmRemove(false)}
                          colors={colors}
                        />
                        <ActionButton
                          label={t("deviceDetail.confirmRemoveBtn")}
                          testActionLabel={t("deviceDetail.confirmRemoveA11y", { label: h.label })}
                          variant="primary"
                          tone="danger"
                          size="sm"
                          disabled={hostLocked}
                          onPress={() =>
                            onRemoveHubHost(
                              h.registrationId!,
                              h.label,
                              h.hasRealServerId ? h.serverId : undefined,
                            )
                          }
                          colors={colors}
                        />
                      </>
                    }
                  />
                ) : (
                  <View
                    style={{
                      flexDirection: "row",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 12,
                    }}
                  >
                    <View style={{ flex: 1, gap: 3 }}>
                      <Text style={{ fontSize: 13, fontWeight: "600", color: colors.foreground }}>
                        {t("deviceDetail.removeDeviceTitle")}
                      </Text>
                      <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>
                        {t("deviceDetail.removeDeviceHint")}
                      </Text>
                    </View>
                    <ActionButton
                      label={t("common.remove")}
                      testActionLabel={t("deviceDetail.removeDeviceA11y", { label: h.label })}
                      variant="ghost"
                      tone="danger"
                      size="sm"
                      disabled={hostLocked}
                      onPress={() => setConfirmRemove(true)}
                      colors={colors}
                    />
                  </View>
                )}
              </View>
            )}
          </HairlineList>

          {/* Collapsible Technical Details */}
          <View style={{ gap: 6 }}>
            <Pressable
              accessibilityRole="button"
              onPress={() => setShowTechDetails((v) => !v)}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                paddingVertical: 4,
                alignSelf: "flex-start",
              }}
            >
              <Icon
                name={showTechDetails ? "ChevronDown" : "ChevronRight"}
                size={13}
                color={colors.foregroundMuted}
              />
              <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>
                {t("deviceDetail.techDiagnosticsTitle")}
              </Text>
            </Pressable>

            {showTechDetails && (
              <View
                style={{
                  padding: 12,
                  borderRadius: 10,
                  backgroundColor: colors.surface1,
                  borderWidth: 1,
                  borderColor: colors.border,
                  gap: 6,
                }}
              >
                <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>
                  {t("deviceDetail.diagServerId", {
                    value: h.hasRealServerId ? h.serverId : t("deviceDetail.diagUnassigned"),
                  })}
                </Text>
                <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>
                  {t("deviceDetail.diagAddress", {
                    value: h.isSelf
                      ? t("common.thisDevice")
                      : h.targetDescription || t("deviceDetail.diagNotRecorded"),
                  })}
                </Text>
                <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>
                  {t("deviceDetail.diagConfigRev", {
                    value: sourceRev ? `#${shortSha(sourceRev)}` : t("deviceDetail.diagNotSynced"),
                  })}
                </Text>
                <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>
                  {t("deviceDetail.diagLastSync", {
                    value: r?.lastSyncAt
                      ? formatLocalTime(r.lastSyncAt, t, locale)
                      : t("deviceDetail.diagNeverSynced"),
                  })}
                </Text>
                {hasFailure && r?.lastError && (
                  <Text style={{ fontSize: 12, color: colors.statusDanger }}>
                    {t("deviceDetail.diagLastError", {
                      error: model.needsAnchorConfirmation
                        ? t("errors.fleet.anchorNeededBatch")
                        : localizeServerMessage(r.lastError, "errors.fleet.genericPushFailed", t),
                    })}
                  </Text>
                )}
                <View style={{ alignSelf: "flex-start", paddingTop: 4 }}>
                  <ActionButton
                    label={t("deviceDetail.copyDiagnosticsBtn")}
                    variant="secondary"
                    size="sm"
                    onPress={copyDiagnostics}
                    colors={colors}
                  />
                </View>
              </View>
            )}
          </View>
        </View>
      )}
    </DetailPageLayout>
  );
}
