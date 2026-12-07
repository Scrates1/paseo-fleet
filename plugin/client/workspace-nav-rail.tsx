import React from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { Rpc } from "../shared/remote-ops.ts";
import { useFleetTranslation } from "./i18n.ts";
import { PluginUpdateCompactDot, PluginUpdateRailPill } from "./plugin-update-banner.tsx";
import { ActionButton, StatusIndicator, type BadgeTone } from "./ui-primitives.tsx";

export type WorkspaceNav = "roles" | "skills" | "devices" | "settings";

export interface WorkspaceNavItem {
  id: WorkspaceNav;
  label: string;
  compactLabel: string;
  icon: string;
  group: "workspace" | "config";
  count?: number;
  alertDot?: boolean;
}

export interface FleetHealthSummary {
  text: string;
  tone: BadgeTone;
  quiet: boolean;
  spinning?: boolean;
}

export interface WorkspaceNavChromeProps {
  activeNav: WorkspaceNav;
  navItems: readonly WorkspaceNavItem[];
  fleetHealthSummary: FleetHealthSummary;
  syncableTargetsCount: number;
  batchPushUrgent: boolean;
  backgroundSyncing?: boolean;
  anyBusy: boolean;
  refreshing: boolean;
  rpc?: Rpc;
  colors: PluginTheme["colors"];
  onSelectNav: (next: WorkspaceNav) => void;
  onRefreshAll: () => void;
  onBatchPush: () => void;
}

/**
 * Stateless desktop left navigation rail (zero hooks).
 */
export function WorkspaceNavRail({
  activeNav,
  navItems,
  fleetHealthSummary,
  syncableTargetsCount,
  batchPushUrgent,
  backgroundSyncing = false,
  anyBusy,
  refreshing,
  rpc,
  colors,
  onSelectNav,
  onRefreshAll,
  onBatchPush,
}: WorkspaceNavChromeProps) {
  const { t } = useFleetTranslation();
  return (
    <View
      style={{
        width: 204,
        backgroundColor: colors.surface1,
        borderRightWidth: 1,
        borderRightColor: colors.border,
        padding: 14,
        justifyContent: "space-between",
        gap: 16,
      }}
    >
      <View style={{ gap: 16 }}>
        {/* Rail Header */}
        <View style={{ gap: 6, paddingHorizontal: 4 }}>
          <View
            style={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 6,
            }}
          >
            <Text
              style={{ fontSize: 15, lineHeight: 20, fontWeight: "700", color: colors.foreground }}
            >
              {t("surface.workspaceName")}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("nav.refreshAllA11y")}
              disabled={anyBusy || refreshing}
              onPress={onRefreshAll}
              style={({ pressed, hovered }: any) => ({
                width: 26,
                height: 26,
                borderRadius: 6,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: hovered ? colors.surface2 : "transparent",
                opacity: anyBusy || refreshing ? 0.45 : pressed ? 0.75 : 1,
              })}
            >
              {refreshing ? (
                <ActivityIndicator size="small" color={colors.accent} />
              ) : (
                <Icon name="RefreshCw" size={14} color={colors.foregroundMuted} />
              )}
            </Pressable>
          </View>
          {fleetHealthSummary.spinning ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <ActivityIndicator size="small" color={colors.accent} />
              <Text
                numberOfLines={1}
                style={{ fontSize: 12, fontWeight: "600", color: colors.accent }}
              >
                {fleetHealthSummary.text}
              </Text>
            </View>
          ) : (
            <StatusIndicator
              text={fleetHealthSummary.text}
              tone={fleetHealthSummary.tone}
              quietText={fleetHealthSummary.quiet}
              colors={colors}
            />
          )}
        </View>

        {/* Workspace Group */}
        <View style={{ gap: 4 }}>
          <Text
            style={{
              fontSize: 11,
              fontWeight: "600",
              color: colors.foregroundMuted,
              paddingHorizontal: 8,
              paddingBottom: 2,
            }}
          >
            {t("nav.workspaceGroup")}
          </Text>
          {navItems
            .filter((item) => item.group === "workspace")
            .map((item) => {
              const active = activeNav === item.id;
              return (
                <Pressable
                  key={item.id}
                  accessibilityRole="tab"
                  accessibilityLabel={item.label}
                  accessibilityState={{ selected: active }}
                  onPress={() => onSelectNav(item.id)}
                  style={({ pressed, hovered }: any) => ({
                    minHeight: 34,
                    paddingHorizontal: 10,
                    paddingVertical: 7,
                    borderRadius: 8,
                    backgroundColor: active
                      ? colors.surface2
                      : hovered
                        ? colors.surface0
                        : "transparent",
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    opacity: pressed ? 0.82 : 1,
                  })}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
                    <Icon
                      name={item.icon}
                      size={15}
                      color={active ? colors.foreground : colors.foregroundMuted}
                    />
                    <Text
                      style={{
                        fontSize: 13,
                        fontWeight: active ? "600" : "500",
                        color: active ? colors.foreground : colors.foregroundMuted,
                      }}
                    >
                      {item.label}
                    </Text>
                  </View>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    {item.alertDot && (
                      <View
                        style={{
                          width: 6,
                          height: 6,
                          borderRadius: 999,
                          backgroundColor: colors.statusDanger,
                        }}
                      />
                    )}
                    {item.count !== undefined && (
                      <Text
                        style={{
                          fontSize: 11,
                          fontWeight: "600",
                          color: active ? colors.foreground : colors.foregroundMuted,
                        }}
                      >
                        {String(item.count)}
                      </Text>
                    )}
                  </View>
                </Pressable>
              );
            })}
        </View>

        {/* Config Group */}
        <View style={{ gap: 4 }}>
          <Text
            style={{
              fontSize: 11,
              fontWeight: "600",
              color: colors.foregroundMuted,
              paddingHorizontal: 8,
              paddingBottom: 2,
            }}
          >
            {t("nav.configGroup")}
          </Text>
          {navItems
            .filter((item) => item.group === "config")
            .map((item) => {
              const active = activeNav === item.id;
              return (
                <Pressable
                  key={item.id}
                  accessibilityRole="tab"
                  accessibilityLabel={item.label}
                  accessibilityState={{ selected: active }}
                  onPress={() => onSelectNav(item.id)}
                  style={({ pressed, hovered }: any) => ({
                    minHeight: 34,
                    paddingHorizontal: 10,
                    paddingVertical: 7,
                    borderRadius: 8,
                    backgroundColor: active
                      ? colors.surface2
                      : hovered
                        ? colors.surface0
                        : "transparent",
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                    opacity: pressed ? 0.82 : 1,
                  })}
                >
                  <Icon
                    name={item.icon}
                    size={15}
                    color={active ? colors.foreground : colors.foregroundMuted}
                  />
                  <Text
                    style={{
                      fontSize: 13,
                      fontWeight: active ? "600" : "500",
                      color: active ? colors.foreground : colors.foregroundMuted,
                    }}
                  >
                    {item.label}
                  </Text>
                </Pressable>
              );
            })}
        </View>
      </View>

      {/* Bottom footer: single stable <View> wrapper so PluginUpdateRailPill never unmounts when backgroundSyncing toggles */}
      {(() => {
        const showSyncFooter = backgroundSyncing || (syncableTargetsCount > 0 && batchPushUrgent);
        if (!showSyncFooter && !rpc) return null;
        return (
          <View
            style={
              showSyncFooter
                ? {
                    paddingTop: 10,
                    borderTopWidth: 1,
                    borderTopColor: colors.border,
                    gap: 8,
                  }
                : undefined
            }
          >
            {rpc && (
              <PluginUpdateRailPill
                standalone={!showSyncFooter}
                rpc={rpc}
                colors={colors}
                onOpenSettings={() => onSelectNav("settings")}
              />
            )}
            {showSyncFooter && (
              <ActionButton
                label={
                  backgroundSyncing
                    ? t("nav.syncingInBackground")
                    : t("nav.syncAllButton", { count: syncableTargetsCount })
                }
                testActionLabel={
                  backgroundSyncing ? t("nav.syncingInBackground") : t("nav.railSyncAllA11y")
                }
                variant={backgroundSyncing ? "secondary" : "primary"}
                size="sm"
                disabled={anyBusy || backgroundSyncing}
                onPress={onBatchPush}
                colors={colors}
              />
            )}
          </View>
        );
      })()}
    </View>
  );
}

/**
 * Stateless mobile compact top navigation bar (zero hooks).
 */
export function WorkspaceCompactBar({
  activeNav,
  navItems,
  fleetHealthSummary,
  anyBusy,
  refreshing,
  rpc,
  colors,
  onSelectNav,
  onRefreshAll,
}: Omit<WorkspaceNavChromeProps, "syncableTargetsCount" | "batchPushUrgent" | "onBatchPush">) {
  const { t } = useFleetTranslation();
  return (
    <View
      style={{
        backgroundColor: colors.surface1,
        borderBottomWidth: 1,
        borderBottomColor: colors.border,
        paddingHorizontal: 14,
        paddingTop: 12,
        paddingBottom: 8,
        gap: 10,
      }}
    >
      <View
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
        }}
      >
        <View
          style={{
            flex: 1,
            minWidth: 0,
            flexDirection: "row",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 8,
          }}
        >
          <Text style={{ fontSize: 16, fontWeight: "700", color: colors.foreground }}>
            {t("surface.workspaceName")}
          </Text>
          {fleetHealthSummary.spinning ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <ActivityIndicator size="small" color={colors.accent} />
              <Text
                numberOfLines={1}
                style={{ fontSize: 12, fontWeight: "600", color: colors.accent }}
              >
                {fleetHealthSummary.text}
              </Text>
            </View>
          ) : (
            <StatusIndicator
              text={fleetHealthSummary.text}
              tone={fleetHealthSummary.tone}
              quietText={fleetHealthSummary.quiet}
              colors={colors}
            />
          )}
        </View>
        <ActionButton
          label={refreshing ? t("nav.refreshing") : t("nav.refresh")}
          testActionLabel={t("nav.refreshDevicesA11y")}
          variant="ghost"
          size="sm"
          disabled={anyBusy || refreshing}
          onPress={onRefreshAll}
          colors={colors}
        />
      </View>

      <View style={{ flexDirection: "row", gap: 4 }}>
        {navItems.map((item) => {
          const active = activeNav === item.id;
          return (
            <Pressable
              key={item.id}
              accessibilityRole="tab"
              accessibilityLabel={item.label}
              accessibilityState={{ selected: active }}
              onPress={() => onSelectNav(item.id)}
              style={{
                flex: 1,
                minHeight: 32,
                paddingVertical: 5,
                paddingHorizontal: 6,
                borderRadius: 7,
                backgroundColor: active ? colors.surface2 : "transparent",
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                gap: 4,
              }}
            >
              <Text
                style={{
                  fontSize: 12,
                  fontWeight: active ? "600" : "500",
                  color: active ? colors.foreground : colors.foregroundMuted,
                }}
              >
                {item.compactLabel}
              </Text>
              {item.alertDot && (
                <View
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: 999,
                    backgroundColor: colors.statusDanger,
                  }}
                />
              )}
              {rpc && item.id === "settings" && (
                <PluginUpdateCompactDot rpc={rpc} colors={colors} />
              )}
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
