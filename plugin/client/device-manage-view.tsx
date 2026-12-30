import type { Rpc } from "../shared/remote-api.ts";
import { DeviceQuota, useDeviceQuota } from "./device-quota.tsx";
import type { PluginTheme } from "@getpaseo/plugin";
import { View } from "react-native";
import type { KitProfileOverride } from "../shared/kit-profile.ts";
import type { EnrollmentPolicy } from "../shared/settings.ts";
import { DetailPageLayout } from "./detail-page-layout.tsx";
import { createDeviceActions, useDeviceCatalog, useDeviceDraft } from "./device-manage-controller.ts";
import { renderDeviceSections } from "./device-manage-layout.tsx";
import { DeviceRoleList } from "./device-manage-roles.tsx";
import { DeviceDiagnostics, DeviceSyncControls } from "./device-manage-sections.tsx";
import {
  type AnchorPromptState,
  type HostBusyState,
  type HostNote,
  type HostViewModel,
  translateBlockers,
} from "./fleet-model.ts";
import type { HostManageTab } from "./host-row.tsx";
import type { HostCatalogProps } from "./model-catalog-hints.tsx";
import { ActionButton, InlineBanner, QuietTag, StatusIndicator } from "./ui-primitives.tsx";

export interface DeviceManageViewProps extends Pick<HostCatalogProps, "fleetCatalog" | "onRefreshHostModels"> {
  open?: boolean;
  rpc: Rpc;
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
  hostOverrides: Record<string, KitProfileOverride | null> | undefined;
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
  onApplyModelOverrides: (overridePatch?: Record<string, KitProfileOverride | null>) => void;
  onDiscardModelOverrides: () => void;
  onConfirmAnchor: (target: AnchorPromptState) => void;
  onCancelAnchor: () => void;
  toast: { show: (message: string) => void; error: (message: string) => void };
}

/**
 * Full-canvas Device Detail view built on DetailPageLayout.
 * Desktop wide screens (>= 860px) render Roles on the left and Providers + Skills/MCP on the right.
 * Supports 1-click Apply Suggested Models for blocked roles with non-null suggestedMatch.
 */
export function DeviceManageBody(props: DeviceManageViewProps) {
  const draft = useDeviceDraft(props);
  const quota = useDeviceQuota(props);
  const {
    t,
    busyThis,
    requestClose,
    h,
    colors,
    compact,
    note,
    tab,
    allBlockers,
    excluded,
    hostLocked,
    policySaving,
    onToggleExclude,
    live,
    inspectState,
    online,
    inspecting,
    onInspect,
  } = draft;

  const catalog = useDeviceCatalog(draft);
  const { statusText, statusTone, quietStatusText, showNoteBanner, suggestedBlockedRoles } = catalog;

  const actions = createDeviceActions(catalog, draft);
  const { useTwoCol, applySuggestedModels } = actions;

  const sections = renderDeviceSections(draft, catalog, actions);
  const { headerRight, headerExtra, topBanner, footer, providersCard, skillsToolsCard } = sections;

  return (
    <DetailPageLayout
      backLabel={t("deviceDetail.backLabelArrow")}
      backTestLabel={t("deviceDetail.backLabelA11y")}
      backDisabled={busyThis?.operation === "remove"}
      onBack={requestClose}
      title={h.label}
      titleAccessory={
        <>
          {h.isSelf && <QuietTag text={t("devices.selfBadge")} colors={colors} />}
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
                useTwoCol ? { flexDirection: "row", alignItems: "flex-start", gap: 24 } : { gap: 14 }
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

                <DeviceRoleList draft={draft} catalog={catalog} live={live} />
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
          <DeviceSyncControls draft={draft} />
          <DeviceQuota quota={quota} t={t} colors={colors} locked={hostLocked} />

          {/* Collapsible Technical Details */}
          <DeviceDiagnostics draft={draft} copyDiagnostics={actions.copyDiagnostics} />
        </View>
      )}
    </DetailPageLayout>
  );
}
