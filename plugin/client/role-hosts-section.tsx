import React from "react";
import { Pressable, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { SuggestedModelMatch } from "../shared/contracts.ts";
import {
  formatProviderLabel,
  resolveModeIdForProvider,
  type RoleInspection,
} from "../shared/remote-ops.ts";
import { clearCatalogRefresh, OtherDevicesModelsHint, type HostCatalogProps } from "./model-catalog-hints.tsx";
import type { HostViewModel } from "./fleet-model.ts";
import { useFleetTranslation, type TranslateFn } from "./i18n.ts";
import { isModelConfigAvailableOnHost, type KitProfile } from "./kit-model.ts";
import {
  ModelConfigForm,
  buildHostProviderCatalog,
  resolveProviderModeMetaFromCatalog,
  type ModelConfigValue,
} from "./model-config-form.tsx";
import {
  ActionButton,
  HairlineList,
  InlineBanner,
  SectionHeader,
} from "./ui-primitives.tsx";
import {
  RoleHostFollowDefaultStrip,
  RoleHostOtherBlockedNotice,
  RoleHostRowTags,
} from "./role-override-badges.tsx";

export type HostOverrideDraft =
  | { mode: "default" }
  | { mode: "custom"; config: ModelConfigValue };

export interface OtherBlockedRoleInfo {
  role: RoleInspection;
  suggestedMatch: SuggestedModelMatch | null;
}

function findIncompatibleDefaultHosts(
  managedHosts: readonly HostViewModel[],
  hostDrafts: Record<string, HostOverrideDraft>,
  roleId: string,
  defaultCfg: Parameters<typeof isModelConfigAvailableOnHost>[0],
): HostViewModel[] {
  const out: HostViewModel[] = [];
  for (const m of managedHosts) {
    if (!m.online || !m.host.hasRealServerId || !m.live) continue;
    const rs = m.live.roleStatuses?.find((r) => r.id === roleId);
    if (rs?.state === "skipped") continue;
    const draft = hostDrafts[m.host.serverId] ?? { mode: "default" as const };
    if (draft.mode === "default" && !isModelConfigAvailableOnHost(defaultCfg, m.live)) {
      out.push(m);
    }
  }
  return out;
}

function formatCustomHostSummary(
  hostCatalog: ReturnType<typeof buildHostProviderCatalog>,
  provider: string,
  model: string,
  t: TranslateFn,
): string {
  const modelLabel =
    hostCatalog.providers.find((p) => p.id === provider)?.models.find((x) => x.id === model)?.label ||
    model ||
    t("common.pendingSelect");
  return t("roleEdit.customSummaryLine", {
    provider: formatProviderLabel(provider),
    model: modelLabel,
  });
}

function describeRoleHostRow({
  m,
  rs,
  draft,
  hostCatalog,
  defaultAvailOnHost,
  defaultConfigChanged,
  isDirtyHost,
  isTouched,
  colors,
  t,
}: {
  m: HostViewModel;
  rs: RoleInspection | undefined;
  draft: HostOverrideDraft;
  hostCatalog: ReturnType<typeof buildHostProviderCatalog>;
  defaultAvailOnHost: boolean;
  defaultConfigChanged: boolean;
  isDirtyHost: boolean;
  isTouched: boolean;
  colors: PluginTheme["colors"];
  t: TranslateFn;
}) {
  const isBlockedOrDrifted = Boolean(rs && (rs.state === "blocked" || rs.state === "drifted"));
  const isMissingRole = Boolean(rs && rs.state === "missing");
  const isSkippedPreset = draft.mode === "default" && !defaultAvailOnHost && rs?.state === "skipped";
  const defaultNeedsOverride = draft.mode === "default" && !defaultAvailOnHost && !isSkippedPreset;
  const willFollowNewDefault =
    defaultConfigChanged && draft.mode === "default" && defaultAvailOnHost && !isBlockedOrDrifted && !isMissingRole;
  const dotColor = !m.online || isSkippedPreset
    ? colors.foregroundMuted
    : (isBlockedOrDrifted && !isDirtyHost) || defaultNeedsOverride
      ? colors.statusDanger
      : draft.mode === "custom"
        ? colors.statusWarning
        : isMissingRole || willFollowNewDefault
          ? colors.accent
          : colors.statusSuccess;
  let summaryText = t("roleEdit.followDefaultMode");
  if (!m.online) summaryText = t("roles.fleetSummary.offline");
  else if (!m.live) summaryText = t("roles.fleetSummary.checkingStatus");
  else if (isBlockedOrDrifted && !isTouched) {
    summaryText = rs?.state === "drifted" ? t("roles.fleetSummary.modelInvalid") : t("devices.row.noModelsAvailable");
  } else if (isSkippedPreset) summaryText = t("roleEdit.presetSkippedOnHost");
  else if (defaultNeedsOverride) {
    summaryText = t(defaultConfigChanged ? "roleEdit.newDefaultUnavailable" : "roleEdit.curDefaultUnavailable");
  } else if (draft.mode === "custom") {
    summaryText = formatCustomHostSummary(hostCatalog, draft.config.provider, draft.config.model, t);
  } else if (isMissingRole) summaryText = t("roles.fleetSummary.pendingSync");
  else if (willFollowNewDefault) summaryText = t("roleEdit.willSyncNewDefault");
  return { isBlockedOrDrifted, defaultNeedsOverride, dotColor, summaryText };
}

export function findOtherBlockedRoles(
  hostModel: HostViewModel,
  currentRoleId: string,
): OtherBlockedRoleInfo[] {
  const live = hostModel.live;
  if (!live) return [];
  const detected = live.detectedOverrides ?? {};
  const out: OtherBlockedRoleInfo[] = [];
  for (const rs of live.roleStatuses ?? []) {
    if (rs.id === currentRoleId) continue;
    const isUnresolvable =
      (rs.state === "blocked" || (rs.state === "missing" && !rs.defaultAvailable)) &&
      !rs.autoMatch?.model &&
      !detected[rs.id]?.model;
    if (!isUnresolvable) continue;
    const fromBlocker = (live.blockers ?? []).find((b: any) => b?.profileId === rs.id)
      ?.suggestedMatch as SuggestedModelMatch | null | undefined;
    const candidate = (rs.suggestedMatch ?? fromBlocker ?? null) as SuggestedModelMatch | null;
    const validSug =
      candidate &&
      typeof candidate.provider === "string" &&
      candidate.provider.trim() &&
      typeof candidate.model === "string" &&
      candidate.model.trim()
        ? candidate
        : null;
    out.push({ role: rs, suggestedMatch: validSug });
  }
  return out;
}

export function baselineHostDraftForRole(
  hostModel: HostViewModel,
  role: KitProfile,
): HostOverrideDraft {
  const rs = hostModel.live?.roleStatuses?.find((r) => r.id === role.id);
  const autoHealable = rs?.overrideSource === "auto" && rs.defaultAvailable === true;
  if (rs && rs.state === "adapted" && !autoHealable && rs.actualProvider && rs.actualModel) {
    return {
      mode: "custom",
      config: {
        provider: rs.actualProvider,
        model: rs.actualModel,
        modeId: rs.actualModeId ?? "",
        thinkingOptionId: rs.actualThinking ?? "",
      },
    };
  }
  return { mode: "default" };
}

export function initialHostDraftForRole(
  hostModel: HostViewModel,
  role: KitProfile,
): HostOverrideDraft {
  const rs = hostModel.live?.roleStatuses?.find((r) => r.id === role.id);
  const hostCatalog = buildHostProviderCatalog(hostModel.live);
  const readySet = new Set(hostCatalog.providers.map((p) => p.id));
  const autoHealable = rs?.overrideSource === "auto" && rs.defaultAvailable === true;
  if (rs && rs.state === "adapted" && !autoHealable && rs.actualProvider && rs.actualModel) {
    return {
      mode: "custom",
      config: {
        provider: rs.actualProvider,
        model: rs.actualModel,
        modeId: rs.actualModeId ?? "",
        thinkingOptionId: rs.actualThinking ?? "",
      },
    };
  }
  if (rs && (rs.state === "blocked" || rs.state === "drifted")) {
    const blockerSuggested = (hostModel.live?.blockers ?? []).find(
      (b: any) => b?.profileId === role.id,
    )?.suggestedMatch as SuggestedModelMatch | null | undefined;
    const suggested = (rs.suggestedMatch ?? blockerSuggested ?? null) as SuggestedModelMatch | null;
    if (
      !rs.autoMatch?.model &&
      suggested &&
      typeof suggested.provider === "string" &&
      suggested.provider.trim() &&
      typeof suggested.model === "string" &&
      suggested.model.trim() &&
      (readySet.size === 0 || readySet.has(suggested.provider.trim()))
    ) {
      const sugProv = suggested.provider.trim();
      const sugModel = suggested.model.trim();
      const provEntry = hostCatalog.providers.find((p) => p.id === sugProv);
      const sugModelObj = provEntry?.models.find((m) => m.id === sugModel);
      const modeMeta = resolveProviderModeMetaFromCatalog(hostCatalog, sugProv);
      return {
        mode: "custom",
        config: {
          provider: sugProv,
          model: sugModel,
          modeId:
            suggested.modeId?.trim() ||
            resolveModeIdForProvider(role.modeId, modeMeta) ||
            "",
          thinkingOptionId:
            sugModelObj && sugModelObj.thinkingOptions.length === 0
              ? ""
              : (suggested.thinkingOptionId ?? sugModelObj?.defaultThinkingOptionId ?? ""),
        },
      };
    }
    const prov =
      rs.autoMatch?.model && readySet.has(role.provider)
        ? role.provider
        : hostCatalog.providers[0]?.id ?? role.provider;
    const provEntry = hostCatalog.providers.find((p) => p.id === prov);
    const eligible = provEntry?.models;
    const autoModel =
      prov === role.provider && rs.autoMatch?.model
        ? eligible?.find((m) => m.id === rs.autoMatch!.model)
        : null;
    const picked =
      autoModel ?? eligible?.find((m) => m.isDefault) ?? eligible?.[0];
    const modeMeta = resolveProviderModeMetaFromCatalog(hostCatalog, prov);
    return {
      mode: "custom",
      config: {
        provider: prov,
        model: picked?.id ?? "",
        modeId: resolveModeIdForProvider(role.modeId, modeMeta) ?? "",
        thinkingOptionId:
          picked && picked.thinkingOptions.length === 0
            ? ""
            : (rs.autoMatch?.thinkingOptionId ?? picked?.defaultThinkingOptionId ?? ""),
      },
    };
  }
  return { mode: "default" };
}

export function areHostDraftsEqual(a: HostOverrideDraft, b: HostOverrideDraft): boolean {
  if (a.mode !== b.mode) return false;
  if (a.mode === "default" && b.mode === "default") return true;
  if (a.mode === "custom" && b.mode === "custom") {
    return (
      a.config.provider.trim() === b.config.provider.trim() &&
      a.config.model.trim() === b.config.model.trim() &&
      a.config.modeId.trim() === b.config.modeId.trim() &&
      a.config.thinkingOptionId.trim() === b.config.thinkingOptionId.trim()
    );
  }
  return false;
}

function initialCustomConfig(
  catalog: ReturnType<typeof buildHostProviderCatalog>,
  value: ModelConfigValue,
): ModelConfigValue {
  const provider = catalog.providers.find((p) => p.id === value.provider.trim()) ?? catalog.providers[0];
  const model = provider?.models.find((m) => m.id === value.model.trim()) ??
    provider?.models.find((m) => m.isDefault) ?? provider?.models[0];
  const modeMeta = resolveProviderModeMetaFromCatalog(catalog, provider?.id ?? "");
  return {
    provider: provider?.id ?? "",
    model: model?.id ?? "",
    modeId: resolveModeIdForProvider(value.modeId, modeMeta) ?? "",
    thinkingOptionId: model && model.thinkingOptions.length === 0
      ? ""
      : (model?.defaultThinkingOptionId ?? ""),
  };
}

export interface RoleHostsSectionProps extends HostCatalogProps {
  existingRole: KitProfile;
  modelValue: ModelConfigValue;
  defaultConfigChanged: boolean;
  managedHosts: readonly HostViewModel[];
  hostDrafts: Record<string, HostOverrideDraft>;
  dirtyHostServerIds: readonly string[];
  touchedHostIds: Record<string, boolean>;
  expandedHosts: Record<string, boolean>;
  hubAutoPush: boolean;
  compact: boolean;
  colors: PluginTheme["colors"];
  onToggleExpand: (serverId: string) => void;
  onExpandHosts: (serverIds: readonly string[]) => void;
  onSelectDefaultMode: (serverId: string) => void;
  onSelectCustomMode: (serverId: string, initialConfig: ModelConfigValue) => void;
  onChangeHostConfig: (serverId: string, nextCfg: ModelConfigValue) => void;
  onAdoptRecommended: (serverId: string) => void;
  onRevertHost: (serverId: string, hostModel: HostViewModel) => void;
  onAutoFillOthersAndApply?: (
    serverId: string,
    otherBlockedRoles: readonly OtherBlockedRoleInfo[],
  ) => void;
  onOpenDeviceManage?: (serverId: string) => void;
}

/**
 * Stateless per-device `Runs On` accordion section rendered inside RoleEditBody.
 * Surfaces live default-change impact, incompatible-host warnings, and offline auto-sync reassurance.
 */
export function RoleHostsSection({
  fleetCatalog,
  onRefreshHostModels,
  refresh,
  existingRole,
  modelValue,
  defaultConfigChanged,
  managedHosts,
  hostDrafts,
  dirtyHostServerIds,
  touchedHostIds,
  expandedHosts,
  hubAutoPush,
  compact,
  colors,
  onToggleExpand,
  onExpandHosts,
  onSelectDefaultMode,
  onSelectCustomMode,
  onChangeHostConfig,
  onAdoptRecommended,
  onRevertHost,
  onAutoFillOthersAndApply,
  onOpenDeviceManage,
}: RoleHostsSectionProps) {
  const { t } = useFleetTranslation();
  const hostCatalogsById = new Map<string, ReturnType<typeof buildHostProviderCatalog>>();
  for (const m of managedHosts) {
    hostCatalogsById.set(m.host.serverId, buildHostProviderCatalog(m.live, t));
  }
  const defaultCfgForCheck = {
    provider: modelValue.provider.trim(),
    model: modelValue.model.trim(),
    modeId: modelValue.modeId.trim() || null,
    thinkingOptionId: modelValue.thinkingOptionId.trim() || null,
  };

  const incompatibleHosts = findIncompatibleDefaultHosts(
    managedHosts,
    hostDrafts,
    existingRole.id,
    defaultCfgForCheck,
  );
  const collapsedIncompatibleIds = incompatibleHosts
    .filter((m) => !expandedHosts[m.host.serverId])
    .map((m) => m.host.serverId);

  const hasOfflineHosts = managedHosts.some(
    (m) => !m.online && m.host.status !== "error" && m.host.status !== "disabled",
  );

  return (
    <View style={{ gap: 8 }}>
      <SectionHeader
        title={t("roleEdit.runningOnSection")}
        right={
          <Text style={{ fontSize: 11, color: colors.foregroundMuted }}>
            {dirtyHostServerIds.length > 0
              ? t("roleEdit.hostsCountWithDirty", {
                  total: managedHosts.length,
                  dirty: dirtyHostServerIds.length,
                })
              : t("roleEdit.hostsCount", { count: managedHosts.length })}
          </Text>
        }
        colors={colors}
      />

      {incompatibleHosts.length > 0 && (
        <InlineBanner
          tone="warning"
          message={
            defaultConfigChanged
              ? t("roleEdit.incompatibleHostsNewBanner", {
                  count: incompatibleHosts.length,
                  hosts: incompatibleHosts.map((m) => m.host.label).join(t("common.listJoinSeparator")),
                })
              : t("roleEdit.incompatibleHostsCurBanner", {
                  count: incompatibleHosts.length,
                  hosts: incompatibleHosts.map((m) => m.host.label).join(t("common.listJoinSeparator")),
                })
          }
          colors={colors}
          actions={
            collapsedIncompatibleIds.length > 0 ? (
              <ActionButton
                label={t("roleEdit.expandAffectedHosts")}
                testActionLabel={t("roleEdit.expandAffectedHostsA11y")}
                variant="secondary"
                size="sm"
                onPress={() => onExpandHosts(collapsedIncompatibleIds)}
                colors={colors}
              />
            ) : undefined
          }
        />
      )}

      <HairlineList colors={colors}>
        {managedHosts.map((m, idx) => {
          const sid = m.host.serverId;
          const editableHost = m.online && m.host.hasRealServerId && Boolean(m.live);
          const expanded = Boolean(expandedHosts[sid]) && editableHost;
          const rs = m.live?.roleStatuses?.find((r) => r.id === existingRole.id);
          const draft = hostDrafts[sid] ?? { mode: "default" as const };
          const isDirtyHost = dirtyHostServerIds.includes(sid);
          const isTouched = Boolean(touchedHostIds[sid]);
          const hostCatalog = hostCatalogsById.get(sid) ?? buildHostProviderCatalog(m.live, t);
          const otherBlockedRoles = findOtherBlockedRoles(m, existingRole.id);
          const allOthersHaveSuggestion =
            otherBlockedRoles.length > 0 &&
            otherBlockedRoles.every((item) => Boolean(item.suggestedMatch));
          const defaultAvailOnHost = isModelConfigAvailableOnHost(defaultCfgForCheck, m.live);
          const hostExpectedProv = hostCatalog.providers.find(
            (p) => p.id === modelValue.provider.trim(),
          );
          const hostExpectedModeIncompatible = Boolean(
            modelValue.modeId.trim() &&
              hostExpectedProv &&
              hostExpectedProv.modes.length > 0 &&
              !hostExpectedProv.modes.some((md) => md.id === modelValue.modeId.trim()),
          );
          const showHostModeField =
            draft.mode === "custom" &&
            (draft.config.provider.trim() !== modelValue.provider.trim() ||
              hostExpectedModeIncompatible);
          const { isBlockedOrDrifted, defaultNeedsOverride, dotColor, summaryText } =
            describeRoleHostRow({
              m,
              rs,
              draft,
              hostCatalog,
              defaultAvailOnHost,
              defaultConfigChanged,
              isDirtyHost,
              isTouched,
              colors,
              t,
            });

          return (
            <View
              key={sid}
              style={{
                borderTopWidth: idx === 0 ? 0 : 1,
                borderTopColor: colors.border,
              }}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("roleEdit.expandHostConfigA11y", { label: m.host.label })}
                disabled={!editableHost}
                onPress={() => onToggleExpand(sid)}
                style={({ pressed, hovered }: any) => ({
                  paddingHorizontal: compact ? 12 : 14,
                  paddingVertical: 11,
                  backgroundColor: hovered && editableHost ? colors.surface2 : colors.surface1,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  opacity: !editableHost ? 0.65 : pressed ? 0.85 : 1,
                })}
              >
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                    flex: 1,
                    minWidth: 0,
                  }}
                >
                  <View
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: 999,
                      backgroundColor: dotColor,
                      flexShrink: 0,
                    }}
                  />
                  <Text
                    numberOfLines={1}
                    style={{
                      fontSize: 13,
                      fontWeight: "600",
                      color: colors.foreground,
                      flexShrink: 1,
                    }}
                  >
                    {m.host.label}
                  </Text>
                  <RoleHostRowTags isSelf={m.host.isSelf} isDirty={isDirtyHost} role={rs} t={t} colors={colors} />
                </View>
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    flexShrink: 0,
                  }}
                >
                  <Text
                    numberOfLines={1}
                    style={{
                      fontSize: 12,
                      color:
                        dotColor === colors.statusDanger
                          ? colors.statusDanger
                          : dotColor === colors.accent
                            ? colors.accent
                            : colors.foregroundMuted,
                      maxWidth: compact ? 140 : 260,
                    }}
                  >
                    {summaryText}
                  </Text>
                  {editableHost && (
                    <Icon
                      name={expanded ? "ChevronUp" : "ChevronDown"}
                      size={14}
                      color={colors.foregroundMuted}
                    />
                  )}
                </View>
              </Pressable>

              <RoleHostFollowDefaultStrip
                role={rs}
                editableHost={editableHost}
                defaultAvailable={defaultAvailOnHost}
                draftMode={draft.mode}
                compact={compact}
                hostLabel={m.host.label}
                t={t}
                colors={colors}
                onFollowDefault={() => onSelectDefaultMode(sid)}
              />

              {expanded && (
                <View
                  style={{
                    backgroundColor: colors.surface0,
                    borderTopWidth: 1,
                    borderTopColor: colors.border,
                    paddingBottom: 8,
                  }}
                >
                  <View
                    style={{
                      paddingHorizontal: compact ? 12 : 14,
                      paddingVertical: 10,
                      flexDirection: compact ? "column" : "row",
                      alignItems: compact ? "stretch" : "center",
                      gap: compact ? 6 : 10,
                    }}
                  >
                    <Text
                      style={{
                        width: compact ? undefined : 78,
                        fontSize: 12,
                        fontWeight: "500",
                        color: colors.foregroundMuted,
                      }}
                    >
                      {t("roleEdit.configModeLabel")}
                    </Text>
                    <View
                      style={{ flexDirection: "row", gap: 6, flex: compact ? undefined : 1 }}
                    >
                      {(
                        [
                          {
                            id: "default",
                            label: t("roleEdit.followDefaultMode"),
                            disabled: !defaultAvailOnHost,
                          },
                          {
                            id: "custom",
                            label: t("roleEdit.customOverrideMode"),
                            disabled: hostCatalog.providers.length === 0,
                          },
                        ] as const
                      ).map((opt) => {
                        const selected = draft.mode === opt.id;
                        return (
                          <Pressable
                            key={opt.id}
                            accessibilityRole="button"
                            accessibilityState={{ selected, disabled: opt.disabled }}
                            disabled={opt.disabled}
                            onPress={() => {
                              if (selected) return;
                              if (opt.id === "default") {
                                onSelectDefaultMode(sid);
                              } else {
                                onSelectCustomMode(sid, initialCustomConfig(hostCatalog, modelValue));
                              }
                            }}
                            style={{
                              flex: 1,
                              minHeight: 32,
                              paddingHorizontal: 10,
                              paddingVertical: 5,
                              borderRadius: 7,
                              alignItems: "center",
                              justifyContent: "center",
                              backgroundColor: selected ? colors.surface2 : colors.surface1,
                              borderWidth: 1,
                              borderColor: selected ? colors.accent : colors.border,
                              opacity: opt.disabled ? 0.45 : 1,
                            }}
                          >
                            <Text
                              style={{
                                fontSize: 12,
                                fontWeight: selected ? "600" : "400",
                                color: selected ? colors.foreground : colors.foregroundMuted,
                              }}
                            >
                              {opt.label}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>

                  {!defaultAvailOnHost && (
                    <Text
                      style={{
                        paddingHorizontal: compact ? 12 : 14,
                        paddingBottom: 6,
                        fontSize: 11,
                        lineHeight: 16,
                        color: colors.statusWarning,
                      }}
                    >
                      {draft.mode === "custom"
                        ? t("roleEdit.hostNoDefaultCustomHint")
                        : t("roleEdit.hostNoDefaultSwitchHint")}
                    </Text>
                  )}

                  <OtherDevicesModelsHint
                    t={t}
                    colors={colors}
                    catalog={hostCatalog}
                    provider={draft.mode === "custom" ? draft.config.provider : modelValue.provider}
                    serverId={sid}
                    fleetCatalog={fleetCatalog}
                    onRefreshHostModels={onRefreshHostModels}
                    refresh={refresh}
                  />
                  {hostCatalog.providers.length === 0 ? (
                    <Text
                      style={{
                        paddingHorizontal: compact ? 12 : 14,
                        paddingBottom: 8,
                        fontSize: 12,
                        color: colors.statusDanger,
                      }}
                    >
                      {t("roleEdit.hostNoProvidersError")}
                    </Text>
                  ) : draft.mode === "custom" ? (
                    <>
                      <ModelConfigForm
                        value={draft.config}
                        catalog={hostCatalog}
                        allowCustom={false}
                        showModeField={showHostModeField}
                        compact={compact}
                        colors={colors}
                        fieldPrefix={m.host.label}
                        onChange={(nextCfg) => {
                          if (nextCfg.provider !== draft.config.provider) {
                            clearCatalogRefresh(refresh, draft.config.provider, sid);
                          }
                          onChangeHostConfig(sid, nextCfg);
                        }}
                      />
                      {isBlockedOrDrifted && !isTouched && draft.config.model.trim() && (
                        <View
                          style={{
                            paddingHorizontal: compact ? 12 : 14,
                            paddingTop: 8,
                            flexDirection: "row",
                            justifyContent: "space-between",
                            alignItems: "center",
                            flexWrap: "wrap",
                            gap: 8,
                          }}
                        >
                          <Text style={{ fontSize: 11, color: colors.foregroundMuted }}>
                            {t("roleEdit.hostPreselectedHint")}
                          </Text>
                          <ActionButton
                            label={t("roleEdit.hostConfirmConfig")}
                            testActionLabel={t("roleEdit.hostAdoptRecommendedA11y", {
                              label: m.host.label,
                            })}
                            variant="primary"
                            size="sm"
                            onPress={() => onAdoptRecommended(sid)}
                            colors={colors}
                          />
                        </View>
                      )}
                      {isBlockedOrDrifted && isTouched && (
                        <View
                          style={{
                            paddingHorizontal: compact ? 12 : 14,
                            paddingTop: 6,
                            flexDirection: "row",
                            justifyContent: "flex-end",
                          }}
                        >
                          <ActionButton
                            label={t("roleEdit.hostRevertEdit")}
                            variant="ghost"
                            size="sm"
                            onPress={() => onRevertHost(sid, m)}
                            colors={colors}
                          />
                        </View>
                      )}
                    </>
                  ) : null}

                  <RoleHostOtherBlockedNotice
                    otherBlockedRoles={otherBlockedRoles}
                    allOthersHaveSuggestion={allOthersHaveSuggestion}
                    compact={compact}
                    serverId={sid}
                    t={t}
                    colors={colors}
                    onAutoFillOthersAndApply={onAutoFillOthersAndApply}
                    onOpenDeviceManage={onOpenDeviceManage}
                  />
                </View>
              )}
            </View>
          );
        })}
      </HairlineList>

      {hubAutoPush && hasOfflineHosts && (
        <Text
          style={{
            fontSize: 11,
            lineHeight: 16,
            color: colors.foregroundMuted,
            paddingHorizontal: 2,
          }}
        >
          {t("roleEdit.offlineReassurance")}
        </Text>
      )}
    </View>
  );
}
