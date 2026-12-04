import React from "react";
import { Pressable, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { formatProviderLabel } from "../shared/remote-ops.ts";
import {
  compareIsoTime,
  formatLocalTime,
  shortSha,
  type HostBusyState,
  type HostNote,
  type HostViewModel,
} from "./fleet-model.ts";
import {
  createStaticTranslator,
  localizeServerMessage,
  useFleetTranslation,
  type TranslateFn,
} from "./i18n.ts";
import {
  ActionButton,
  QuietTag,
  StatusIndicator,
  type BadgeTone,
} from "./ui-primitives.tsx";

const defaultZhTranslator = createStaticTranslator("zh-CN");

export type HostManageTab = "models" | "manage";

export interface HostRowProps {
  model: HostViewModel;
  index: number;
  compact: boolean;
  colors: PluginTheme["colors"];
  policySaving: boolean;
  busyThis: HostBusyState | undefined;
  batchBusy: boolean;
  note: HostNote | undefined;
  onOpenManage: (initialTab?: HostManageTab) => void;
  onPush: () => void;
  onInspect: () => void;
  onToggleExclude: (exclude: boolean) => void;
}

function shortRoleLabel(name: string): string {
  const parts = name.split("·");
  return parts.length > 1 ? parts[parts.length - 1].trim() : name;
}

export function deriveHostStatusPresentation(
  model: HostViewModel,
  busyThis: HostBusyState | undefined,
  t?: TranslateFn,
): {
  statusText: string;
  statusTone: BadgeTone;
  quietStatusText: boolean;
  allZeroCandidates: boolean;
  readyToApplyModelSelection: boolean;
} {
  const tr = t ?? defaultZhTranslator;
  const {
    host: h,
    live,
    online,
    excluded,
    hubPushPaused,
    hasDeployment,
    targetRev,
    sourceRev,
    versionBehind,
    hasFailure,
    needsAnchorConfirmation,
    allBlockers,
    unresolvedModelBlockers,
    autoAdaptableBlockers,
    hasPendingOverrideEdits,
    expectedRolesCount,
    rolesReadyCount,
    allRolesHealthy,
    driftedRoles,
    isConfirmedSynced,
  } = model;

  const allZeroCandidates =
    unresolvedModelBlockers.length > 0 &&
    !model.hostHasAnyModels &&
    unresolvedModelBlockers.every((b: any) => !b.candidates || b.candidates.length === 0);
  const readyToApplyModelSelection =
    hasPendingOverrideEdits &&
    unresolvedModelBlockers.length === 0 &&
    allBlockers.length > 0 &&
    allBlockers.every((code) => code === "MODEL_OVERRIDE_REQUIRED");

  let statusText = tr("devices.row.pendingFirstSync");
  let statusTone: BadgeTone = "warning";
  let quietStatusText = false;

  if (busyThis) {
    statusText = busyThis.label;
    statusTone = "accent";
  } else if (h.autoAligning) {
    statusText = tr("devices.row.autoSyncing");
    statusTone = "accent";
  } else if (excluded) {
    statusText = tr("devices.row.excluded");
    statusTone = "neutral";
    quietStatusText = true;
  } else if (!h.hasRealServerId) {
    statusText =
      h.status === "error" ? tr("devices.row.firstConnectFailed") : tr("devices.row.connecting");
    statusTone = h.status === "error" ? "danger" : "accent";
  } else if (!online) {
    statusText =
      h.status === "error"
        ? tr("devices.statusError")
        : h.status === "disabled"
          ? tr("devices.statusDisabled")
          : hasDeployment
            ? sourceRev
              ? tr("devices.row.offlineWithRev", { sha: shortSha(sourceRev) ?? sourceRev })
              : tr("devices.row.offlineSynced")
            : tr("devices.statusOffline");
    statusTone = h.status === "error" ? "danger" : "neutral";
    quietStatusText = h.status !== "error";
  } else if (allZeroCandidates) {
    statusText = tr("devices.row.noModelsAvailable");
    statusTone = "danger";
  } else if (unresolvedModelBlockers.length > 0) {
    statusText = tr("devices.row.needLocalModels", { count: unresolvedModelBlockers.length });
    statusTone = "danger";
  } else if (readyToApplyModelSelection) {
    statusText = tr("devices.row.readyToApplyModels");
    statusTone = "accent";
  } else if (allBlockers.length > 0) {
    statusText = tr("devices.row.needsIssueFix");
    statusTone = "danger";
  } else if (needsAnchorConfirmation) {
    statusText = tr("devices.row.pendingInitDir");
    statusTone = "warning";
  } else if (hasFailure) {
    statusText = tr("devices.row.lastSyncFailed");
    statusTone = "danger";
  } else if (versionBehind) {
    statusText = hubPushPaused
      ? tr("devices.row.pausedBehindRev", { sha: shortSha(sourceRev) ?? "" })
      : tr("devices.row.updateAvailableRev", {
          from: shortSha(sourceRev) ?? "",
          to: shortSha(targetRev) ?? "",
        });
    statusTone = hubPushPaused ? "neutral" : "warning";
    quietStatusText = hubPushPaused;
  } else if (driftedRoles.length > 0) {
    statusText = tr("devices.row.localModelInvalid");
    statusTone = "warning";
  } else if (isConfirmedSynced) {
    statusText = tr("devices.row.syncedRev", { sha: shortSha(sourceRev) ?? "" });
    statusTone = "success";
    quietStatusText = true;
  } else if (autoAdaptableBlockers.length > 0) {
    statusText = tr("devices.row.autoAdaptableModels", { count: autoAdaptableBlockers.length });
    statusTone = "accent";
  } else if (live && !allRolesHealthy && hasDeployment) {
    statusText = tr("devices.row.rolesPartial", {
      ready: rolesReadyCount,
      total: expectedRolesCount,
    });
    statusTone = "warning";
  } else if (hasDeployment && sourceRev) {
    statusText = tr("devices.row.localRevPendingCheck", { sha: shortSha(sourceRev) ?? sourceRev });
    statusTone = "accent";
  } else if (hasDeployment) {
    statusText =
      live && allRolesHealthy
        ? tr("devices.row.rolesReadyPendingRev", {
            ready: rolesReadyCount,
            total: expectedRolesCount,
          })
        : tr("devices.row.pendingVersionSync");
    statusTone = "accent";
  }

  return {
    statusText,
    statusTone,
    quietStatusText,
    allZeroCandidates,
    readyToApplyModelSelection,
  };
}

export function HostRow(props: HostRowProps) {
  const { t, locale } = useFleetTranslation();
  const {
    model,
    index,
    compact,
    colors,
    policySaving,
    busyThis,
    batchBusy,
    note,
    onOpenManage,
    onPush,
    onInspect,
    onToggleExclude,
  } = props;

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
    isPausedBehind,
    hasFailure,
    needsAnchorConfirmation,
    unresolvedModelBlockers,
    autoAdaptableBlockers,
    hasPendingOverrideEdits,
    expectedRolesCount,
    rolesReadyCount,
    allRolesHealthy,
    adaptedRoles,
    driftedRoles,
  } = model;

  const hostLocked = Boolean(busyThis) || Boolean(h.autoAligning) || batchBusy;
  const { statusText, statusTone, quietStatusText, allZeroCandidates } =
    deriveHostStatusPresentation(model, busyThis, t);

  // Presence dot on left edge
  const presenceColor = excluded
    ? colors.foregroundMuted
    : h.status === "error"
      ? colors.statusDanger
      : busyThis || h.autoAligning || (!h.hasRealServerId && h.status === "connecting")
        ? colors.accent
        : online
          ? colors.statusSuccess
          : colors.foregroundMuted;

  // Context-aware single quick action (omitted when host is offline/connecting/auto-aligning)
  let quickAction: {
    label: string;
    testActionLabel: string;
    variant: "primary" | "secondary";
    disabled: boolean;
    onPress: () => void;
  } | null = null;

  if (excluded) {
    quickAction = {
      label: t("devices.row.resumeIncludeAction"),
      testActionLabel: t("devices.row.resumeDeviceA11y"),
      variant: "secondary",
      disabled: hostLocked || policySaving,
      onPress: () => onToggleExclude(false),
    };
  } else if (!h.hasRealServerId && h.status === "error") {
    quickAction = {
      label: t("devices.row.troubleshootAction"),
      testActionLabel: t("devices.row.troubleshootA11y"),
      variant: "secondary",
      disabled: hostLocked,
      onPress: () => onOpenManage("manage"),
    };
  } else if (online && !h.autoAligning) {
    if (allZeroCandidates) {
      quickAction = {
        label: t("deviceDetail.recheck"),
        testActionLabel: t("devices.row.recheckModelsA11y"),
        variant: "secondary",
        disabled: hostLocked,
        onPress: onInspect,
      };
    } else if (unresolvedModelBlockers.length > 0) {
      quickAction = {
        label: t("devices.row.selectModelAction"),
        testActionLabel: t("devices.row.selectModelA11y"),
        variant: "primary",
        disabled: hostLocked,
        onPress: () => onOpenManage("models"),
      };
    } else if (hasPendingOverrideEdits) {
      quickAction = {
        label: t("devices.row.applyModelAction"),
        testActionLabel: t("devices.row.applyModelA11y"),
        variant: "primary",
        disabled: hostLocked,
        onPress: () => onOpenManage("models"),
      };
    } else if (
      !hasDeployment ||
      hasFailure ||
      (versionBehind && !hubPushPaused) ||
      driftedRoles.length > 0 ||
      autoAdaptableBlockers.length > 0 ||
      Boolean(live && !allRolesHealthy && !isPausedBehind)
    ) {
      quickAction = {
        label: !hasDeployment
          ? t("devices.row.firstSyncAction")
          : needsAnchorConfirmation
            ? t("devices.initDirAction")
            : hasFailure
              ? t("devices.row.retrySyncAction")
              : t("devices.row.updateNowAction"),
        testActionLabel: t("devices.syncNow"),
        variant: "primary",
        disabled: hostLocked,
        onPress: onPush,
      };
    } else {
      quickAction = {
        label: hasDeployment && !sourceRev ? t("devices.row.syncShortAction") : t("devices.syncNow"),
        testActionLabel: t("devices.syncNow"),
        variant: "secondary",
        disabled: hostLocked,
        onPress: onPush,
      };
    }
  }

  // Difference-first concise subtitle (single timestamp, zero duplication)
  const timeSummary = r?.lastSyncAt
    ? t("devices.row.lastSyncAt", { time: formatLocalTime(r.lastSyncAt, t, locale) })
    : r?.lastObservedAt
      ? t("devices.row.lastCheckAt", { time: formatLocalTime(r.lastObservedAt, t, locale) })
      : t("devices.row.neverChecked");

  let subtitleText = timeSummary;
  let subtitleColor = colors.foregroundMuted;
  let subtitleMaxLines = 1;

  if (h.status === "error" && h.errorMessage) {
    subtitleText = t("devices.row.connectFailedPrefix", { error: h.errorMessage });
    subtitleColor = colors.statusDanger;
    subtitleMaxLines = 2;
  } else if (h.autoAligning) {
    subtitleText = t("devices.row.autoAligningSubtitle");
    subtitleColor = colors.accent;
  } else if (
    hasFailure &&
    r?.lastError &&
    !(note && !note.ok && compareIsoTime(note.at, r?.lastObservedAt) >= 0)
  ) {
    const displayErr = needsAnchorConfirmation
      ? t("errors.fleet.anchorNeededBatch")
      : localizeServerMessage(r.lastError, "errors.fleet.genericPushFailed", t);
    subtitleText = `${displayErr}${t("common.dotSeparator")}${timeSummary}`;
    subtitleColor = needsAnchorConfirmation ? colors.statusWarning : colors.statusDanger;
    subtitleMaxLines = 2;
  } else if (note && !note.ok) {
    subtitleText = `${note.text}${t("common.dotSeparator")}${timeSummary}`;
    subtitleColor = /初始化工作区|初始化.*目录|workspace|home \(~\)/i.test(note.text)
      ? colors.statusWarning
      : colors.statusDanger;
    subtitleMaxLines = 2;
  } else if (hasPendingOverrideEdits) {
    subtitleText = t("devices.row.pendingOverridesSubtitle");
    subtitleColor = colors.accent;
  } else if (inspectState?.state === "error" && online) {
    subtitleText = t("devices.row.inspectErrorSubtitle", {
      error: inspectState.error ?? t("devices.row.pleaseRetry"),
      time: timeSummary,
    });
    subtitleColor = colors.statusWarning;
  } else {
    const parts: string[] = [];
    if (excluded) {
      parts.push(t("devices.row.excludedSubtitle"));
    } else if (!h.hasRealServerId) {
      parts.push(t("devices.row.waitingFirstConnect"));
    } else {
      if (hubPushPaused) parts.push(t("devices.row.autoSyncPausedTag"));
      if (live) {
        if (adaptedRoles.length > 0) {
          const providerLabelMap = new Map(
            (live.providers ?? []).map((p) => [p.id, p.label]),
          );
          const preview = adaptedRoles
            .slice(0, 2)
            .map((role) => {
              const provId = role.actualProvider ?? role.expectedProvider;
              const catalogModel = (live.catalog?.[provId] ?? []).find(
                (m: any) => m?.id === role.actualModel,
              );
              const modelDisplay =
                (typeof catalogModel?.label === "string" && catalogModel.label.trim()) ||
                role.actualModel ||
                "";
              const isCrossProvider = Boolean(
                role.actualProvider && role.actualProvider !== role.expectedProvider,
              );
              if (isCrossProvider && role.actualProvider) {
                const provDisplay = formatProviderLabel(
                  role.actualProvider,
                  providerLabelMap.get(role.actualProvider),
                );
                return `${shortRoleLabel(role.name)} → ${provDisplay} / ${modelDisplay}`;
              }
              return `${shortRoleLabel(role.name)} → ${modelDisplay}`;
            })
            .join(t("common.listJoinSeparator"));
          const more =
            adaptedRoles.length > 2
              ? t("devices.row.adaptedMoreSuffix", { count: adaptedRoles.length })
              : "";
          parts.push(
            t("devices.row.rolesReadyAdapted", {
              ready: rolesReadyCount,
              total: expectedRolesCount,
              preview,
              more,
            }),
          );
        } else if (allRolesHealthy) {
          parts.push(
            t("devices.row.rolesReadyAllDefault", {
              ready: rolesReadyCount,
              total: expectedRolesCount,
            }),
          );
        } else {
          parts.push(
            t("devices.row.rolesReadyBasic", {
              ready: rolesReadyCount,
              total: expectedRolesCount,
            }),
          );
        }
      } else if (note && note.ok) {
        parts.push(note.text);
      }
      parts.push(timeSummary);
    }
    subtitleText = parts.join(t("common.dotSeparator"));
  }

  const defaultTab: HostManageTab =
    excluded || (!h.hasRealServerId && h.status === "error") ? "manage" : "models";

  return (
    <View
      style={{
        borderTopWidth: index === 0 ? 0 : 1,
        borderTopColor: colors.border,
        backgroundColor: colors.surface1,
        paddingHorizontal: compact ? 12 : 16,
        paddingVertical: compact ? 11 : 12,
        flexDirection: compact ? "column" : "row",
        alignItems: compact ? "stretch" : "center",
        justifyContent: "space-between",
        gap: compact ? 8 : 12,
      }}
    >
      {/* Row primary body: opens device detail */}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("devices.row.manageDeviceA11y", { label: h.label })}
        onPress={() => onOpenManage(defaultTab)}
        style={({ pressed, hovered }: any) => ({
          flex: compact ? undefined : 1,
          gap: 4,
          borderRadius: 6,
          opacity: pressed ? 0.78 : hovered ? 0.92 : 1,
        })}
      >
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          <View
            style={{
              width: 8,
              height: 8,
              borderRadius: 999,
              backgroundColor: presenceColor,
            }}
          />
          <Text
            style={{
              fontSize: 14,
              lineHeight: 20,
              fontWeight: "600",
              color: excluded ? colors.foregroundMuted : colors.foreground,
            }}
          >
            {h.label}
          </Text>
          {h.isSelf && <QuietTag text={t("common.thisDevice")} colors={colors} />}
          <StatusIndicator
            text={statusText}
            tone={statusTone}
            quietText={quietStatusText}
            colors={colors}
          />
          {adaptedRoles.length > 0 && !excluded && online && !busyThis && !h.autoAligning && (
            <QuietTag
              text={t("devices.row.customOverrideCount", { count: adaptedRoles.length })}
              tone="accent"
              colors={colors}
            />
          )}
        </View>

        <Text
          numberOfLines={subtitleMaxLines}
          style={{
            fontSize: 12,
            lineHeight: 17,
            color: subtitleColor,
            paddingLeft: 16,
          }}
        >
          {subtitleText}
        </Text>
      </Pressable>

      {/* Compact right actions: at most 1 contextual quick button + Manage entry */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "flex-end",
          gap: 8,
          flexShrink: 0,
        }}
      >
        {quickAction && (
          <ActionButton
            label={busyThis ? t("common.busyWorking") : quickAction.label}
            testActionLabel={quickAction.testActionLabel}
            variant={quickAction.variant}
            size="sm"
            disabled={quickAction.disabled}
            onPress={quickAction.onPress}
            colors={colors}
          />
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("devices.row.openManageA11y", { label: h.label })}
          onPress={() => onOpenManage(defaultTab)}
          style={({ pressed, hovered }: any) => ({
            minHeight: 28,
            paddingHorizontal: 6,
            borderRadius: 6,
            flexDirection: "row",
            alignItems: "center",
            gap: 2,
            backgroundColor: hovered ? colors.surface2 : "transparent",
            opacity: pressed ? 0.72 : 1,
          })}
        >
          <Text style={{ fontSize: 12, lineHeight: 16, color: colors.foregroundMuted }}>
            {t("devices.manageDevice")}
          </Text>
          <Icon name="ChevronRight" size={14} color={colors.foregroundMuted} />
        </Pressable>
      </View>
    </View>
  );
}
