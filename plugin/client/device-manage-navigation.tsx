import type React from "react";
import { Pressable, Text, View } from "react-native";
import type { RoleInspection } from "../shared/remote-ops.ts";
import type { DeviceManageViewProps } from "./device-manage-view.tsx";
import type { AnchorPromptState } from "./fleet-model.ts";
import type { HostManageTab } from "./host-row.tsx";
import type { TranslateFn } from "./i18n.ts";
import { ActionButton, StatusIndicator } from "./ui-primitives.tsx";

interface DeviceTabBarProps {
  compact: DeviceManageViewProps["compact"];
  colors: DeviceManageViewProps["colors"];
  displayRoles: RoleInspection[];
  t: TranslateFn;
  modelsAttention: boolean;
  tab: HostManageTab;
  setTab: React.Dispatch<React.SetStateAction<HostManageTab>>;
  setConfirmRemove: React.Dispatch<React.SetStateAction<boolean>>;
}

export function DeviceTabBar({
  compact,
  colors,
  displayRoles,
  t,
  modelsAttention,
  tab,
  setTab,
  setConfirmRemove,
}: DeviceTabBarProps) {
  return (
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
}

interface DeviceActionBannerProps {
  confirmDiscardClose: boolean;
  hPad: number;
  colors: DeviceManageViewProps["colors"];
  compact: DeviceManageViewProps["compact"];
  t: TranslateFn;
  pendingCount: number;
  setConfirmDiscardClose: React.Dispatch<React.SetStateAction<boolean>>;
  onDiscardModelOverrides: DeviceManageViewProps["onDiscardModelOverrides"];
  onClose: DeviceManageViewProps["onClose"];
  inlineAnchor: AnchorPromptState | null;
  onCancelAnchor: DeviceManageViewProps["onCancelAnchor"];
  hostLocked: boolean;
  onConfirmAnchor: DeviceManageViewProps["onConfirmAnchor"];
}

export function DeviceActionBanner({
  confirmDiscardClose,
  hPad,
  colors,
  compact,
  t,
  pendingCount,
  setConfirmDiscardClose,
  onDiscardModelOverrides,
  onClose,
  inlineAnchor,
  onCancelAnchor,
  hostLocked,
  onConfirmAnchor,
}: DeviceActionBannerProps) {
  return (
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
  );
}

interface DeviceFooterProps {
  compact: DeviceManageViewProps["compact"];
  t: TranslateFn;
  pendingCount: number;
  colors: DeviceManageViewProps["colors"];
  hostLocked: boolean;
  onDiscardModelOverrides: DeviceManageViewProps["onDiscardModelOverrides"];
  online: boolean;
  onApplyModelOverrides: DeviceManageViewProps["onApplyModelOverrides"];
}

export function DeviceFooter({
  compact,
  t,
  pendingCount,
  colors,
  hostLocked,
  onDiscardModelOverrides,
  online,
  onApplyModelOverrides,
}: DeviceFooterProps) {
  return (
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
  );
}
