import React from "react";
import { Pressable, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import {
  formatLocalTime,
  type BatchOutcome,
  type FilterKind,
  type HostBusyState,
  type HostNote,
  type HostViewModel,
} from "./fleet-model.ts";
import { HostRow, type HostManageTab } from "./host-row.tsx";
import type { TranslateFn } from "./i18n.ts";
import { ActionButton, HairlineList, NO_FOCUS_RING_STYLE, SectionHeader, type BadgeTone } from "./ui-primitives.tsx";

export interface DevicesViewProps {
  t: TranslateFn;
  locale: string;
  hubSupported: boolean;
  hubLoaded: boolean;
  hubLoadError: string | null;
  obsSettled?: boolean;
  hostModels: readonly HostViewModel[];
  visibleModels: readonly HostViewModel[];
  syncableTargetsCount: number;
  batchPushUrgent: boolean;
  attentionCount: number;
  syncedCount: number;
  unconfirmedCount: number;
  offlineOrExcludedCount: number;
  filter: FilterKind;
  search: string;
  anyBusy: boolean;
  batchBusy: boolean;
  backgroundSyncing?: boolean;
  refreshing: boolean;
  policySaving: boolean;
  busyMap: Record<string, HostBusyState>;
  lastHostNote: Record<string, HostNote>;
  batchProgress: string | null;
  batchOutcome: BatchOutcome | null;
  retryableFailedIds: readonly string[];
  addHostOpen: boolean;
  addHostLabel: string;
  addHostConnection: string;
  addHostSaving: boolean;
  addHostError: string | null;
  hubAutoPush: boolean;
  compact: boolean;
  colors: PluginTheme["colors"];
  onChangeFilter: (next: FilterKind) => void;
  onChangeSearch: (next: string) => void;
  onBatchPush: (targetIds?: string[]) => void;
  onDismissBatchOutcome: () => void;
  onOpenAddHost: () => void;
  onCloseAddHost: () => void;
  onChangeAddHostLabel: (text: string) => void;
  onChangeAddHostConnection: (text: string) => void;
  onSubmitAddHost: () => void;
  onCopyPairCommand: () => void;
  onRetryHubConnect: () => void;
  onOpenManage: (serverId: string, initialTab?: HostManageTab) => void;
  onPushHost: (serverId: string) => void;
  onInspectHost: (serverId: string, label: string) => void;
  onToggleExclude: (serverId: string, exclude: boolean) => void;
}

function pendingHomeConfirmations(
  batchOutcome: DevicesViewProps["batchOutcome"],
  hostModels: DevicesViewProps["hostModels"],
) {
  return batchOutcome?.anchorNeededServerIds?.filter((id) => {
    const model = hostModels.find((item) => item.host.serverId === id);
    return model?.online && !model.excluded && !model.isConfirmedSynced;
  }) ?? [];
}

export function DevicesView({
  t, locale,
  hubSupported,
  hubLoaded,
  hubLoadError,
  obsSettled = true,
  hostModels,
  visibleModels,
  syncableTargetsCount,
  batchPushUrgent,
  attentionCount,
  syncedCount,
  unconfirmedCount,
  offlineOrExcludedCount,
  filter,
  search,
  anyBusy,
  batchBusy,
  backgroundSyncing = false,
  refreshing,
  policySaving,
  busyMap,
  lastHostNote,
  batchProgress,
  batchOutcome,
  retryableFailedIds,
  addHostOpen,
  addHostLabel,
  addHostConnection,
  addHostSaving,
  addHostError,
  hubAutoPush,
  compact,
  colors,
  onChangeFilter,
  onChangeSearch,
  onBatchPush,
  onDismissBatchOutcome,
  onOpenAddHost,
  onCloseAddHost,
  onChangeAddHostLabel,
  onChangeAddHostConnection,
  onSubmitAddHost,
  onCopyPairCommand,
  onRetryHubConnect,
  onOpenManage,
  onPushHost,
  onInspectHost,
  onToggleExclude,
}: DevicesViewProps) {
  const effectiveAttentionCount = obsSettled ? attentionCount : 0;
  const effectiveSyncedCount = obsSettled ? syncedCount : 0;
  const effectiveUnconfirmedCount = obsSettled ? unconfirmedCount : 0;
  const showFilterBar = hostModels.length > 3 || filter !== "all" || search.trim().length > 0;
  const allFilterTabs: Array<{ id: FilterKind; label: string; count: number; tone?: BadgeTone }> = [
    { id: "all", label: t("devices.filterAll"), count: hostModels.length },
    {
      id: "attention",
      label: t("devices.filterAttention"),
      count: effectiveAttentionCount,
      tone: effectiveAttentionCount > 0 ? "warning" : "neutral",
    },
    {
      id: "synced",
      label: t("devices.filterSynced"),
      count: effectiveSyncedCount,
      tone: effectiveSyncedCount > 0 ? "success" : "neutral",
    },
    { id: "unconfirmed", label: t("devices.filterUnconfirmed"), count: effectiveUnconfirmedCount },
    {
      id: "offline_excluded",
      label: t("devices.filterOfflineExcluded"),
      count: offlineOrExcludedCount,
    },
  ];
  const visibleFilterTabs = allFilterTabs.filter(
    (tab) => tab.id === "all" || tab.count > 0 || filter === tab.id,
  );

  const activeAnchorNeededIds = pendingHomeConfirmations(batchOutcome, hostModels);

  return (
    <View style={{ gap: 14 }}>
      {/* Header */}
      <View
        style={{
          flexDirection: compact ? "column" : "row",
          justifyContent: "space-between",
          alignItems: compact ? "stretch" : "center",
          gap: 10,
        }}
      >
        <Text
          style={{
            fontSize: 20,
            lineHeight: 26,
            fontWeight: "600",
            color: colors.foreground,
          }}
        >
          {t("devices.title")}
        </Text>

        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          {(obsSettled || backgroundSyncing) && syncableTargetsCount > 0 && (
            <ActionButton
              label={
                backgroundSyncing
                  ? t("nav.syncingInBackground")
                  : t("nav.syncAllButton", { count: syncableTargetsCount })
              }
              testActionLabel={t("devices.syncAllA11y")}
              variant={backgroundSyncing ? "secondary" : batchPushUrgent ? "primary" : "secondary"}
              disabled={anyBusy || backgroundSyncing}
              onPress={() => onBatchPush()}
              colors={colors}
            />
          )}
          {hubSupported && (
            <ActionButton
              label={addHostOpen ? t("devices.collapseAddDevice") : t("devices.addDeviceBtn")}
              testActionLabel={t("devices.addDevice")}
              variant={addHostOpen ? "ghost" : hostModels.length === 0 ? "primary" : "secondary"}
              disabled={batchBusy || addHostSaving}
              onPress={addHostOpen ? onCloseAddHost : onOpenAddHost}
              colors={colors}
            />
          )}
        </View>
      </View>

      {/* Inline Add Device Card (full canvas width for long pairing links) */}
      {addHostOpen && hubSupported && (
        <View
          style={{
            padding: compact ? 14 : 18,
            borderRadius: 10,
            backgroundColor: colors.surface1,
            borderWidth: 1,
            borderColor: colors.accent,
            gap: 12,
          }}
        >
          <View style={{ gap: 6 }}>
            <Text style={{ fontSize: 14, fontWeight: "600", color: colors.foreground }}>
              {t("devices.connectNewDeviceTitle")}
            </Text>
            <Text style={{ fontSize: 12, lineHeight: 18, color: colors.foregroundMuted }}>
              {hubAutoPush
                ? t("devices.connectNewDeviceHintAuto")
                : t("devices.connectNewDeviceHintManual")}
            </Text>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                flexWrap: "wrap",
                gap: 8,
                paddingHorizontal: 10,
                paddingVertical: 7,
                borderRadius: 8,
                backgroundColor: colors.surface0,
                borderWidth: 1,
                borderColor: colors.border,
              }}
            >
              <Text style={{ fontSize: 12, fontWeight: "600", color: colors.foreground }}>
                paseo pair --relay
              </Text>
              <ActionButton
                label={t("devices.copyCommandBtn")}
                testActionLabel={t("devices.copyPairCommand")}
                variant="secondary"
                size="sm"
                onPress={onCopyPairCommand}
                colors={colors}
              />
            </View>
          </View>

          <View
            style={{
              flexDirection: compact ? "column" : "row",
              gap: 12,
              alignItems: compact ? "stretch" : "flex-start",
            }}
          >
            <View style={{ flex: compact ? undefined : 1, minWidth: 0, gap: 5 }}>
              <SectionHeader title={t("devices.addDeviceLabel")} colors={colors} />
              <TextInput
                value={addHostLabel}
                editable={!addHostSaving}
                onChangeText={onChangeAddHostLabel}
                placeholder={t("devices.addDeviceLabelExample")}
                placeholderTextColor={colors.foregroundMuted}
                style={{
                  fontSize: 13,
                  color: colors.foreground,
                  backgroundColor: colors.surface0,
                  borderWidth: 1,
                  borderColor: colors.border,
                  borderRadius: 8,
                  paddingHorizontal: 11,
                  paddingVertical: 9,
                  ...NO_FOCUS_RING_STYLE,
                }}
              />
            </View>

            <View style={{ flex: compact ? undefined : 2, minWidth: 0, gap: 5 }}>
              <SectionHeader title={t("devices.addDeviceConnection")} colors={colors} />
              <TextInput
                value={addHostConnection}
                editable={!addHostSaving}
                onChangeText={onChangeAddHostConnection}
                placeholder={t("devices.addDeviceConnExample")}
                placeholderTextColor={colors.foregroundMuted}
                autoCapitalize="none"
                autoCorrect={false}
                style={{
                  fontSize: 13,
                  color: colors.foreground,
                  backgroundColor: colors.surface0,
                  borderWidth: 1,
                  borderColor: addHostError ? colors.statusDanger : colors.border,
                  borderRadius: 8,
                  paddingHorizontal: 11,
                  paddingVertical: 9,
                  ...NO_FOCUS_RING_STYLE,
                }}
              />
            </View>
          </View>

          {addHostError && (
            <Text style={{ fontSize: 12, lineHeight: 18, color: colors.statusDanger }}>
              {addHostError}
            </Text>
          )}

          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
            <ActionButton
              label={t("common.cancel")}
              variant="secondary"
              size="sm"
              disabled={addHostSaving}
              onPress={onCloseAddHost}
              colors={colors}
            />
            <ActionButton
              label={addHostSaving ? t("devices.addDeviceConnecting") : t("devices.addDeviceSubmit")}
              testActionLabel={t("devices.addDeviceConfirmA11y")}
              variant="primary"
              size="sm"
              disabled={addHostSaving || !addHostConnection.trim()}
              onPress={onSubmitAddHost}
              colors={colors}
            />
          </View>
        </View>
      )}

      {/* Batch progress / outcome bar */}
      {(batchProgress || batchOutcome) && (
        <View
          style={{
            paddingHorizontal: 12,
            paddingVertical: 10,
            borderRadius: 8,
            backgroundColor: colors.surface1,
            borderWidth: 1,
            borderColor: colors.border,
            gap: 8,
          }}
        >
          <View
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 8,
            }}
          >
            <Text
              style={{
                fontSize: 12,
                lineHeight: 18,
                color: batchProgress
                  ? colors.accent
                  : batchOutcome?.failedServerIds.length
                    ? colors.statusWarning
                    : colors.statusSuccess,
              }}
            >
              {batchProgress
                ? batchProgress
                : batchOutcome
                  ? `${t("devices.batchSummaryLine", {
                      time: formatLocalTime(batchOutcome.finishedAt, t, locale),
                      succeeded: batchOutcome.succeeded,
                      total: batchOutcome.total,
                    })}${
                      batchOutcome.failedServerIds.length > 0
                        ? t("devices.batchSummaryFailedPart", {
                            count: batchOutcome.failedServerIds.length,
                          })
                        : ""
                    }`
                  : ""}
            </Text>
            {!batchProgress && batchOutcome && (
              <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                {retryableFailedIds.length > 0 && (
                  <ActionButton
                    label={t("devices.retryFailedItems", { count: retryableFailedIds.length })}
                    variant="secondary"
                    size="sm"
                    disabled={anyBusy}
                    onPress={() => onBatchPush([...retryableFailedIds])}
                    colors={colors}
                  />
                )}
                <ActionButton
                  label={t("common.close")}
                  testActionLabel={t("devices.closeBatchOutcomeA11y")}
                  variant="ghost"
                  size="sm"
                  onPress={onDismissBatchOutcome}
                  colors={colors}
                />
              </View>
            )}
          </View>
          {!batchProgress && activeAnchorNeededIds.length > 0 && (
            <View
              style={{
                borderTopWidth: 1,
                borderTopColor: colors.border,
                paddingTop: 8,
                flexDirection: "row",
                flexWrap: "wrap",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 8,
              }}
            >
              <Text
                style={{
                  fontSize: 12,
                  lineHeight: 17,
                  color: colors.statusWarning,
                  flex: 1,
                  minWidth: 200,
                }}
              >
                {t("devices.batchAnchorDetail", { count: activeAnchorNeededIds.length })}
              </Text>
              {activeAnchorNeededIds.length === 1 ? (
                <ActionButton
                  label={t("devices.initDirAction")}
                  testActionLabel={t("devices.initDirBatchA11y")}
                  variant="primary"
                  size="sm"
                  disabled={anyBusy}
                  onPress={() => onPushHost(activeAnchorNeededIds[0])}
                  colors={colors}
                />
              ) : (
                <ActionButton
                  label={t("devices.viewAttentionAction")}
                  testActionLabel={t("devices.viewAttentionA11y")}
                  variant="secondary"
                  size="sm"
                  onPress={() => onChangeFilter("attention")}
                  colors={colors}
                />
              )}
            </View>
          )}
        </View>
      )}

      {/* Filter bar + search (only when >3 hosts or filtering active) */}
      {showFilterBar && (
        <View
          style={{
            flexDirection: compact ? "column" : "row",
            justifyContent: "space-between",
            alignItems: compact ? "stretch" : "center",
            gap: 10,
          }}
        >
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {visibleFilterTabs.map((tab) => {
              const selected = filter === tab.id;
              const countColor =
                tab.tone === "warning"
                  ? colors.statusWarning
                  : tab.tone === "success"
                    ? colors.statusSuccess
                    : selected
                      ? colors.foreground
                      : colors.foregroundMuted;
              return (
                <Pressable
                  key={tab.id}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  onPress={() => onChangeFilter(tab.id)}
                  style={({ hovered }: any) => ({
                    minHeight: 30,
                    paddingHorizontal: 10,
                    paddingVertical: 5,
                    borderRadius: 8,
                    backgroundColor: selected
                      ? colors.surface2
                      : hovered
                        ? colors.surface1
                        : "transparent",
                    borderWidth: 1,
                    borderColor: selected ? colors.border : "transparent",
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                  })}
                >
                  <Text
                    style={{
                      fontSize: 12,
                      fontWeight: selected ? "600" : "500",
                      color: selected ? colors.foreground : colors.foregroundMuted,
                    }}
                  >
                    {tab.label}
                  </Text>
                  <Text style={{ fontSize: 12, fontWeight: "600", color: countColor }}>
                    {String(tab.count)}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <View
            style={{
              minWidth: compact ? undefined : 200,
              backgroundColor: colors.surface1,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: colors.border,
              paddingHorizontal: 10,
              paddingVertical: 5,
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
            }}
          >
            <TextInput
              value={search}
              onChangeText={onChangeSearch}
              placeholder={t("devices.searchPlaceholder")}
              placeholderTextColor={colors.foregroundMuted}
              style={{ flex: 1, fontSize: 12, color: colors.foreground, padding: 0, ...NO_FOCUS_RING_STYLE }}
            />
            {search.length > 0 && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("devices.clearDeviceSearchA11y")}
                onPress={() => onChangeSearch("")}
                style={{ padding: 2 }}
              >
                <Icon name="X" size={13} color={colors.foregroundMuted} />
              </Pressable>
            )}
          </View>
        </View>
      )}

      {/* Device Hairline List */}
      <HairlineList
        colors={colors}
        emptyState={
          visibleModels.length === 0 ? (
            <View style={{ padding: 24, alignItems: "center", gap: 8 }}>
              <Text style={{ fontSize: 14, fontWeight: "600", color: colors.foreground }}>
                {!hubSupported
                  ? hubLoadError
                    ? t("devices.loadHostsFailedTitle")
                    : hubLoaded
                      ? t("devices.hubUnsupportedListTitle")
                      : t("devices.hubConnectingTitle")
                  : hostModels.length === 0
                    ? t("devices.noDevicesAddedTitle")
                    : t("devices.noMatchingDevicesTitle")}
              </Text>
              <Text
                style={{
                  fontSize: 12,
                  lineHeight: 18,
                  color: colors.foregroundMuted,
                  textAlign: "center",
                }}
              >
                {!hubSupported
                  ? hubLoadError
                    ? hubLoadError
                    : hubLoaded
                      ? t("devices.hubUnsupportedListHint")
                      : t("devices.hubConnectingHint")
                  : hostModels.length === 0
                    ? t("devices.noDevicesAddedHint")
                    : t("devices.noMatchingDevicesHint")}
              </Text>
              {!hubSupported && hubLoadError && (
                <ActionButton
                  label={t("devices.retryConnectBtn")}
                  variant="secondary"
                  size="sm"
                  disabled={refreshing}
                  onPress={onRetryHubConnect}
                  colors={colors}
                />
              )}
              {hostModels.length > 0 && (
                <ActionButton
                  label={t("devices.showAllDevicesBtn")}
                  variant="secondary"
                  size="sm"
                  onPress={() => {
                    onChangeFilter("all");
                    onChangeSearch("");
                  }}
                  colors={colors}
                />
              )}
            </View>
          ) : undefined
        }
      >
        {visibleModels.map((m, index) => {
          const h = m.host;
          return (
            <HostRow
              t={t}
              locale={locale}
              key={h.serverId}
              model={m}
              index={index}
              obsSettled={obsSettled}
              compact={compact}
              colors={colors}
              policySaving={policySaving}
              busyThis={busyMap[h.serverId]}
              batchBusy={batchBusy}
              note={lastHostNote[h.serverId]}
              onOpenManage={(initialTab = "models") => onOpenManage(h.serverId, initialTab)}
              onPush={() => onPushHost(h.serverId)}
              onInspect={() => onInspectHost(h.serverId, h.label)}
              onToggleExclude={(exclude) => onToggleExclude(h.serverId, exclude)}
            />
          );
        })}
      </HairlineList>
    </View>
  );
}
