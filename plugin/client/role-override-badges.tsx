import type { PluginTheme } from "@getpaseo/plugin";
import React from "react";
import { Text, View } from "react-native";
import { formatProviderLabel, type RoleInspection } from "../shared/remote-ops.ts";
import type { TranslateFn } from "./i18n.ts";
import { ActionButton, InlineBanner, QuietTag } from "./ui-primitives.tsx";

interface OverrideProvenanceBadgesProps {
  role: RoleInspection | undefined;
  t: TranslateFn;
  colors: PluginTheme["colors"];
}

/**
 * Stateless provenance badge group (strictly 0 React hooks).
 * Surfaces auto / legacy / explicit / suspended override provenance on host/role rows.
 */
export function OverrideProvenanceBadges({ role, t, colors }: OverrideProvenanceBadgesProps) {
  if (!role) return null;
  const source = role.overrideSource;
  const hasSuspended = Boolean(role.suspendedOverride);
  if (!source && !hasSuspended) return null;

  const sourceTag =
    source === "auto"
      ? { text: t("deviceDetail.provenanceAuto"), tone: "accent" as const }
      : source === "legacy"
        ? { text: t("deviceDetail.provenanceLegacy"), tone: "warning" as const }
        : source === "explicit" && !hasSuspended
          ? { text: t("deviceDetail.provenanceExplicit"), tone: undefined }
          : null;

  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
      {sourceTag ? <QuietTag text={sourceTag.text} tone={sourceTag.tone} colors={colors} /> : null}
      {hasSuspended ? (
        <QuietTag text={t("deviceDetail.provenanceSuspended")} tone="warning" colors={colors} />
      ) : null}
    </View>
  );
}

interface RoleHostRowTagsProps {
  isSelf: boolean;
  isDirty: boolean;
  role: RoleInspection | undefined;
  t: TranslateFn;
  colors: PluginTheme["colors"];
}

export function RoleHostRowTags({ isSelf, isDirty, role, t, colors }: RoleHostRowTagsProps) {
  return (
    <>
      {isSelf ? <QuietTag text={t("devices.selfBadge")} colors={colors} /> : null}
      <OverrideProvenanceBadges role={role} t={t} colors={colors} />
      {isDirty ? <QuietTag text={t("common.pendingApply")} tone="accent" colors={colors} /> : null}
    </>
  );
}

interface DeviceFollowDefaultStripProps {
  role: RoleInspection;
  canRestoreDefault: boolean;
  expanded: boolean;
  disabled: boolean;
  compact: boolean;
  t: TranslateFn;
  colors: PluginTheme["colors"];
  onFollowDefault: () => void;
}

export function DeviceFollowDefaultStrip({
  role,
  canRestoreDefault,
  expanded,
  disabled,
  compact,
  t,
  colors,
  onFollowDefault,
}: DeviceFollowDefaultStripProps) {
  const showQuick =
    !expanded &&
    canRestoreDefault &&
    (role.overrideSource === "legacy" ||
      role.overrideSource === "explicit" ||
      Boolean(role.suspendedOverride) ||
      role.state === "adapted");
  if (!showQuick) return null;

  return (
    <View
      style={{
        paddingHorizontal: compact ? 12 : 14,
        paddingBottom: 8,
        backgroundColor: colors.surface1,
        flexDirection: "row",
        justifyContent: "flex-end",
      }}
    >
      <ActionButton
        label={t("deviceDetail.followKitDefault")}
        testActionLabel={t("deviceDetail.followKitDefaultA11y", { name: role.name })}
        variant="ghost"
        size="sm"
        disabled={disabled}
        onPress={onFollowDefault}
        colors={colors}
      />
    </View>
  );
}

interface RoleHostFollowDefaultStripProps {
  role: RoleInspection | undefined;
  editableHost: boolean;
  defaultAvailable: boolean;
  draftMode: "default" | "custom";
  compact: boolean;
  hostLabel: string;
  t: TranslateFn;
  colors: PluginTheme["colors"];
  onFollowDefault: () => void;
}

export function RoleHostFollowDefaultStrip({
  role,
  editableHost,
  defaultAvailable,
  draftMode,
  compact,
  hostLabel,
  t,
  colors,
  onFollowDefault,
}: RoleHostFollowDefaultStripProps) {
  const showQuick =
    editableHost &&
    defaultAvailable &&
    draftMode === "custom" &&
    Boolean(
      role &&
        (role.overrideSource === "legacy" ||
          role.overrideSource === "explicit" ||
          role.state === "adapted"),
    );
  if (!showQuick) return null;

  return (
    <View
      style={{
        paddingHorizontal: compact ? 12 : 14,
        paddingBottom: 8,
        backgroundColor: colors.surface1,
        flexDirection: "row",
        justifyContent: "flex-end",
      }}
    >
      <ActionButton
        label={t("deviceDetail.followKitDefault")}
        testActionLabel={t("deviceDetail.followKitDefaultA11y", { name: hostLabel })}
        variant="ghost"
        size="sm"
        onPress={onFollowDefault}
        colors={colors}
      />
    </View>
  );
}

interface SuspendedPinNoticeProps {
  role: RoleInspection | undefined;
  compact: boolean;
  t: TranslateFn;
  colors: PluginTheme["colors"];
}

export function SuspendedPinNotice({ role, compact, t, colors }: SuspendedPinNoticeProps) {
  const pin = role?.suspendedOverride;
  if (!pin || (!pin.provider && !pin.model)) return null;
  return (
    <Text
      style={{
        paddingHorizontal: compact ? 12 : 14,
        paddingBottom: 6,
        fontSize: 11,
        lineHeight: 16,
        color: colors.statusWarning,
      }}
    >
      {t("deviceDetail.suspendedPinHint", {
        provider: pin.provider ? formatProviderLabel(pin.provider) : "-",
        model: pin.model ?? "-",
      })}
    </Text>
  );
}

interface RoleHostOtherBlockedNoticeProps<TItem> {
  otherBlockedRoles: readonly TItem[];
  allOthersHaveSuggestion: boolean;
  compact: boolean;
  serverId: string;
  t: TranslateFn;
  colors: PluginTheme["colors"];
  onAutoFillOthersAndApply?: (serverId: string, items: readonly TItem[]) => void;
  onOpenDeviceManage?: (serverId: string) => void;
}

export function RoleHostOtherBlockedNotice<TItem>({
  otherBlockedRoles,
  allOthersHaveSuggestion,
  compact,
  serverId,
  t,
  colors,
  onAutoFillOthersAndApply,
  onOpenDeviceManage,
}: RoleHostOtherBlockedNoticeProps<TItem>) {
  if (otherBlockedRoles.length === 0) return null;
  return (
    <View style={{ paddingHorizontal: compact ? 12 : 14, paddingTop: 8 }}>
      <InlineBanner
        tone="warning"
        message={t("roleEdit.hostOtherBlockedNotice", { count: otherBlockedRoles.length })}
        colors={colors}
        actions={
          <>
            {allOthersHaveSuggestion && onAutoFillOthersAndApply ? (
              <ActionButton
                label={t("roleEdit.autoFillOthersAndApply", { count: otherBlockedRoles.length })}
                variant="primary"
                size="sm"
                onPress={() => onAutoFillOthersAndApply(serverId, otherBlockedRoles)}
                colors={colors}
              />
            ) : null}
            {onOpenDeviceManage ? (
              <ActionButton
                label={t("roleEdit.configureAllOnDevice")}
                variant="secondary"
                size="sm"
                onPress={() => onOpenDeviceManage(serverId)}
                colors={colors}
              />
            ) : null}
          </>
        }
      />
    </View>
  );
}
