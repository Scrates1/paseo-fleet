import { Icon } from "@getpaseo/plugin/client/ui";
import type React from "react";
import { Pressable, Text, View } from "react-native";
import { formatProviderLabel, type RoleInspection } from "../shared/remote-ops.ts";
import type { useDeviceCatalog, useDeviceDraft } from "./device-manage-controller.ts";
import { describeDeviceRole, resolveDeviceRoleConfig } from "./device-manage-model.ts";
import type { DeviceManageViewProps } from "./device-manage-view.tsx";
import type { HostViewModel } from "./fleet-model.ts";
import type { TranslateFn } from "./i18n.ts";
import type { ModelProviderCatalog } from "./model-config-form.tsx";
import { ModelConfigForm, type ModelConfigValue } from "./model-config-form.tsx";
import {
  DeviceFollowDefaultStrip,
  OverrideProvenanceBadges,
  SuspendedPinNotice,
} from "./role-override-badges.tsx";
import { ActionButton, HairlineList, StatusIndicator } from "./ui-primitives.tsx";

interface DeviceRoleFieldsProps {
  colors: DeviceManageViewProps["colors"];
  compact: DeviceManageViewProps["compact"];
  t: TranslateFn;
  role: RoleInspection;
  expectedModelDisplay: string;
  canRestoreDefault: boolean | undefined;
  hostLocked: boolean;
  onStageRestoreRoleDefault: DeviceManageViewProps["onStageRestoreRoleDefault"];
  hostCatalog: ModelProviderCatalog;
  effectiveProvider: string;
  effectiveModel: string;
  effectiveModeId: string;
  effectiveThinking: string;
  showHostModeField: boolean;
  online: boolean;
  handleModelFormChange: (nextCfg: ModelConfigValue) => void;
}

function DeviceRoleFields({
  colors,
  compact,
  t,
  role,
  expectedModelDisplay,
  canRestoreDefault,
  hostLocked,
  onStageRestoreRoleDefault,
  hostCatalog,
  effectiveProvider,
  effectiveModel,
  effectiveModeId,
  effectiveThinking,
  showHostModeField,
  online,
  handleModelFormChange,
}: DeviceRoleFieldsProps) {
  return (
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
          })}${!role.defaultAvailable ? t("deviceDetail.unavailableOnDeviceSuffix") : ""}`}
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

      <SuspendedPinNotice role={role} compact={compact} t={t} colors={colors} />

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
  );
}

interface DeviceRoleToggleProps {
  t: TranslateFn;
  role: RoleInspection;
  setExpandedRoles: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  expanded: boolean;
  compact: DeviceManageViewProps["compact"];
  colors: DeviceManageViewProps["colors"];
  rowSummaryLine: string;
  stateLabel: string;
  stateTone: "accent" | "danger" | "warning" | "success";
}

function DeviceRoleToggle({
  t,
  role,
  setExpandedRoles,
  expanded,
  compact,
  colors,
  rowSummaryLine,
  stateLabel,
  stateTone,
}: DeviceRoleToggleProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("deviceDetail.expandRoleConfigA11y", {
        name: role.name,
      })}
      onPress={() => setExpandedRoles((prev) => ({ ...prev, [role.id]: !expanded }))}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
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
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <Text numberOfLines={1} style={{ fontSize: 13, fontWeight: "600", color: colors.foreground }}>
            {role.name}
          </Text>
          <OverrideProvenanceBadges role={role} t={t} colors={colors} />
        </View>
        <Text numberOfLines={1} style={{ fontSize: 12, color: colors.foregroundMuted }}>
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
        <Icon name={expanded ? "ChevronUp" : "ChevronDown"} size={14} color={colors.foregroundMuted} />
      </View>
    </Pressable>
  );
}

interface DeviceRoleRowProps {
  role: RoleInspection;
  idx: number;
  colors: DeviceManageViewProps["colors"];
  t: TranslateFn;
  setExpandedRoles: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  expanded: boolean;
  compact: DeviceManageViewProps["compact"];
  rowSummaryLine: string;
  stateLabel: string;
  stateTone: "accent" | "danger" | "warning" | "success";
  expectedModelDisplay: string;
  canRestoreDefault: boolean | undefined;
  hostLocked: boolean;
  onStageRestoreRoleDefault: DeviceManageViewProps["onStageRestoreRoleDefault"];
  hostCatalog: ModelProviderCatalog;
  effectiveProvider: string;
  effectiveModel: string;
  effectiveModeId: string;
  effectiveThinking: string;
  showHostModeField: boolean;
  online: boolean;
  handleModelFormChange: (nextCfg: ModelConfigValue) => void;
}

function DeviceRoleRow({
  role,
  idx,
  colors,
  t,
  setExpandedRoles,
  expanded,
  compact,
  rowSummaryLine,
  stateLabel,
  stateTone,
  expectedModelDisplay,
  canRestoreDefault,
  hostLocked,
  onStageRestoreRoleDefault,
  hostCatalog,
  effectiveProvider,
  effectiveModel,
  effectiveModeId,
  effectiveThinking,
  showHostModeField,
  online,
  handleModelFormChange,
}: DeviceRoleRowProps) {
  return (
    <View
      style={{
        borderTopWidth: idx === 0 ? 0 : 1,
        borderTopColor: colors.border,
      }}
    >
      <DeviceRoleToggle
        {...{
          t,
          role,
          setExpandedRoles,
          expanded,
          compact,
          colors,
          rowSummaryLine,
          stateLabel,
          stateTone,
        }}
      />

      <DeviceFollowDefaultStrip
        role={role}
        canRestoreDefault={Boolean(canRestoreDefault)}
        expanded={expanded}
        disabled={hostLocked}
        compact={compact}
        t={t}
        colors={colors}
        onFollowDefault={() => onStageRestoreRoleDefault(role.id)}
      />

      {expanded && (
        <DeviceRoleFields
          {...{
            colors,
            compact,
            t,
            role,
            expectedModelDisplay,
            canRestoreDefault,
            hostLocked,
            onStageRestoreRoleDefault,
            hostCatalog,
            effectiveProvider,
            effectiveModel,
            effectiveModeId,
            effectiveThinking,
            showHostModeField,
            online,
            handleModelFormChange,
          }}
        />
      )}
    </View>
  );
}

interface DeviceRoleListProps {
  draft: ReturnType<typeof useDeviceDraft>;
  catalog: ReturnType<typeof useDeviceCatalog>;
  live: NonNullable<HostViewModel["live"]>;
}

export function DeviceRoleList({ draft, catalog, live }: DeviceRoleListProps) {
  const {
    t,
    colors,
    hostOverrides,
    expandedRoles,
    online,
    onClearRoleOverride,
    onStageRestoreRoleDefault,
    onSetRoleOverride,
    setExpandedRoles,
    compact,
    hostLocked,
  } = draft;
  const { displayRoles, readyProviderIds, hostCatalog, providerMetaById } = catalog;

  return (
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

        const { effectiveProvider, effectiveModel, effectiveThinking } = resolveDeviceRoleConfig({
          pending,
          role,
          readyProviderIds,
          hostCatalog,
        });

        const {
          effectiveModeId,
          stateTone,
          stateLabel,
          showHostModeField,
          expectedModelDisplay,
          rowSummaryLine,
          canRestoreDefault,
        } = describeDeviceRole({
          providerMetaById,
          effectiveProvider,
          pending,
          role,
          hostCatalog,
          effectiveModel,
          t,
          hasPending,
          isBlocker,
          live,
          online,
        });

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
          <DeviceRoleRow
            key={role.id}
            {...{
              role,
              idx,
              colors,
              t,
              setExpandedRoles,
              expanded,
              compact,
              rowSummaryLine,
              stateLabel,
              stateTone,
              expectedModelDisplay,
              canRestoreDefault,
              hostLocked,
              onStageRestoreRoleDefault,
              hostCatalog,
              effectiveProvider,
              effectiveModel,
              effectiveModeId,
              effectiveThinking,
              showHostModeField,
              online,
              handleModelFormChange,
            }}
          />
        );
      })}
    </HairlineList>
  );
}
