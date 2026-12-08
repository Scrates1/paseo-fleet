import { Icon } from "@getpaseo/plugin/client/ui";
import type React from "react";
import { Pressable, Text, View } from "react-native";
import type { ProviderCatalogEntry } from "../shared/remote-ops.ts";
import type { useDeviceDraft } from "./device-manage-controller.ts";
import type { DeviceManageViewProps } from "./device-manage-view.tsx";
import { type HostViewModel, formatLocalTime, shortSha } from "./fleet-model.ts";
import { type TranslateFn, localizeServerMessage } from "./i18n.ts";
import type { ModelProviderCatalog } from "./model-config-form.tsx";
import {
  ActionButton,
  CompactSwitch,
  HairlineList,
  InlineBanner,
  QuietTag,
  StatusIndicator,
} from "./ui-primitives.tsx";

interface DeviceProvidersCardProps {
  hostCatalog: ModelProviderCatalog;
  t: TranslateFn;
  unavailableProviders: ProviderCatalogEntry[];
  setShowUnavailableProviders: React.Dispatch<React.SetStateAction<boolean>>;
  colors: DeviceManageViewProps["colors"];
  showUnavailableProviders: boolean;
  compact: DeviceManageViewProps["compact"];
}

export function DeviceProvidersCard({
  hostCatalog,
  t,
  unavailableProviders,
  setShowUnavailableProviders,
  colors,
  showUnavailableProviders,
  compact,
}: DeviceProvidersCardProps) {
  return (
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
  );
}

interface DeviceSkillsCardProps {
  t: TranslateFn;
  colors: DeviceManageViewProps["colors"];
  compact: DeviceManageViewProps["compact"];
  kitSkills: DeviceManageViewProps["kitSkills"];
  skillsUpToDate: boolean;
  live: NonNullable<HostViewModel["live"]>;
  expectedMcpEnabled: DeviceManageViewProps["expectedMcpEnabled"];
}

export function DeviceSkillsCard({
  t,
  colors,
  compact,
  kitSkills,
  skillsUpToDate,
  live,
  expectedMcpEnabled,
}: DeviceSkillsCardProps) {
  return (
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
        <Text style={{ fontSize: 13, color: colors.foreground }}>{t("settings.mcpSectionTitle")}</Text>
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
          quietText={live.mcpEnabled === expectedMcpEnabled || (!expectedMcpEnabled && live.mcpEnabled)}
          colors={colors}
        />
      </View>
    </HairlineList>
  );
}

interface DeviceSyncControlsProps {
  draft: ReturnType<typeof useDeviceDraft>;
}

export function DeviceSyncControls({ draft }: DeviceSyncControlsProps) {
  const {
    t,
    colors,
    excluded,
    compact,
    policy,
    hubPushPaused,
    hostLocked,
    policySaving,
    h,
    onToggleHubPush,
    onToggleExclude,
    confirmRemove,
    setConfirmRemove,
    onRemoveHubHost,
  } = draft;

  return (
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
            {excluded ? t("devices.row.resumeIncludeAction") : t("deviceDetail.excludeDeviceTitle")}
          </Text>
          <Text style={{ fontSize: 12, lineHeight: 17, color: colors.foregroundMuted }}>
            {excluded ? t("deviceDetail.resumeDeviceHint") : t("deviceDetail.excludeDeviceHint")}
          </Text>
        </View>
        <ActionButton
          label={excluded ? t("devices.row.resumeIncludeAction") : t("deviceDetail.excludeActionBtn")}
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
  );
}

interface DeviceDiagnosticsProps {
  draft: ReturnType<typeof useDeviceDraft>;
  copyDiagnostics: () => void;
}

export function DeviceDiagnostics({ draft, copyDiagnostics }: DeviceDiagnosticsProps) {
  const { setShowTechDetails, showTechDetails, colors, t, h, sourceRev, r, locale, hasFailure, model } =
    draft;

  return (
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
                ? t("surface.hubName")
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
  );
}
