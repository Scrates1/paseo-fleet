import React from "react";
import { Pressable, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { DisabledUpstreamProfile, HubKitGetOutput } from "../shared/contracts.ts";
import { formatProviderLabel } from "../shared/remote-ops.ts";
import type { RoleRoutes, RouteRole } from "../shared/role-routes.ts";
import type { HostViewModel } from "./fleet-model.ts";
import type { RemoteKitUpdateNotice } from "./kit-store.ts";
import type { TranslateFn } from "./i18n-resources.ts";
import { resolveReadOnlyMessage, type UpstreamLocale } from "./i18n.ts";
import { shortRepo, shortSha } from "./fleet-model.ts";
import {
  computeRoleFleetSummary,
  formatModeOption,
  formatThinkingShortLabel,
  type FleetCatalogAggregate,
  type KitProfile,
} from "./kit-model.ts";
import { profileRoleReferences } from "./role-candidate-model.ts";
import type { HiddenUpstreamController } from "./use-hidden-upstream.ts";
import type { RoleReorderController } from "./use-role-reorder.ts";
import {
  ActionButton,
  HairlineList,
  InlineBanner,
  ListRow,
  QuietTag,
  StatusIndicator,
  provenanceTagForOrigin,
} from "./ui-primitives.tsx";

export interface ClassicRoleListProps {
  t: TranslateFn;
  colors: PluginTheme["colors"];
  compact: boolean;
  orderMode: boolean;
  orderedProfiles: readonly KitProfile[];
  profiles: readonly KitProfile[];
  kit: HubKitGetOutput | null;
  hostModels: readonly HostViewModel[];
  fleetCatalog: FleetCatalogAggregate;
  writable: boolean;
  reorder: RoleReorderController;
  onOpenEditRole: (id: string) => void;
  onDuplicateRole: (role: KitProfile) => void;
}

interface ClassicSubtitleOptions {
  role: KitProfile;
  fleetCatalog: FleetCatalogAggregate;
  hasUpstream: boolean;
  orderMode: boolean;
  hostModels: readonly HostViewModel[];
  t: TranslateFn;
}

function classicSubtitle(options: ClassicSubtitleOptions): string {
  const { role, fleetCatalog, hasUpstream, orderMode, hostModels, t } = options;
  const provMeta = fleetCatalog.providerDetails?.[role.provider];
  const provLabel = formatProviderLabel(role.provider, provMeta?.label);
  const modelEntry = (fleetCatalog.modelsByProvider[role.provider] ?? []).find(
    (model) => model.id === role.model,
  );
  const modelLabel = modelEntry?.label?.trim() || role.model;
  const parts = [`${provLabel} · ${modelLabel}`];
  if (role.modeId) {
    const modeEntry = provMeta?.modes?.find((mode) => mode.id === role.modeId);
    parts.push(
      formatModeOption(role.modeId, modeEntry?.label, modeEntry?.description, t).shortLabel,
    );
  }
  if (role.thinkingOptionId) {
    parts.push(t("roles.thinkingPrefix", { level: formatThinkingShortLabel(role.thinkingOptionId, t) }));
  }
  if (!orderMode && hasUpstream) {
    const summary = computeRoleFleetSummary(role, hostModels, t);
    if (summary.attentionHosts.length > 0) {
      parts.push(
        t("roles.hostsNeedFallbackModel", {
          hosts: summary.attentionHosts.join(t("common.listJoinSeparator")),
        }),
      );
    }
  }
  return parts.join(t("common.dotSeparator"));
}

/** Stateless classic profile list used when the repo has no `roleRoutes` or in display-order mode. */
export function ClassicRoleList(props: ClassicRoleListProps) {
  const { t, colors, compact, orderMode, orderedProfiles, profiles, kit, reorder } = props;
  const displayedProfiles = orderMode ? orderedProfiles : profiles;
  const hasUpstream = Boolean(kit?.extends || kit?.upstream);
  return (
    <HairlineList
      colors={colors}
      emptyState={
        displayedProfiles.length === 0 ? (
          <View style={{ padding: 24, alignItems: "center", gap: 6 }}>
            <Text style={{ fontSize: 13, color: colors.foregroundMuted }}>{t("roles.emptyListText")}</Text>
          </View>
        ) : undefined
      }
    >
      {displayedProfiles.map((role, index) => {
        const summary = computeRoleFleetSummary(role, props.hostModels, t);
        const provenanceTag = provenanceTagForOrigin(kit?.profileOrigins?.[role.id], hasUpstream, t);
        const subtitle = classicSubtitle({
          role,
          fleetCatalog: props.fleetCatalog,
          hasUpstream,
          orderMode,
          hostModels: props.hostModels,
          t,
        });
        if (orderMode) {
          return (
            <ListRow
              key={role.id}
              index={index}
              title={`${index + 1}. ${role.name || role.id}`}
              tag={provenanceTag}
              subtitle={subtitle}
              rightAction={
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <ActionButton
                    label="↑"
                    testActionLabel={t("roles.moveUp", { id: role.id })}
                    variant="secondary"
                    size="sm"
                    disabled={index === 0}
                    onPress={() => reorder.move(index, -1)}
                    colors={colors}
                  />
                  <ActionButton
                    label="↓"
                    testActionLabel={t("roles.moveDown", { id: role.id })}
                    variant="secondary"
                    size="sm"
                    disabled={index === displayedProfiles.length - 1}
                    onPress={() => reorder.move(index, 1)}
                    colors={colors}
                  />
                </View>
              }
              compact={compact}
              colors={colors}
            />
          );
        }
        const showPerHostDots =
          !compact &&
          summary.adaptedCount > 0 &&
          summary.attentionHosts.length === 0 &&
          summary.dots.length > 0 &&
          summary.dots.length <= 3;
        const rightMeta = showPerHostDots ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            {summary.dots.map((dot) => (
              <StatusIndicator
                key={dot.serverId}
                text={dot.label}
                tone={
                  dot.state === "attention"
                    ? "danger"
                    : dot.state === "adapted"
                      ? "warning"
                      : dot.state === "pending"
                        ? "accent"
                        : dot.state === "default"
                          ? "success"
                          : "neutral"
                }
                quietText={dot.state !== "attention"}
                colors={colors}
              />
            ))}
          </View>
        ) : (
          <StatusIndicator
            text={summary.summaryText}
            tone={summary.tone}
            quietText={summary.tone === "success" || summary.tone === "neutral"}
            colors={colors}
          />
        );
        return (
          <ListRow
            key={role.id}
            index={index}
            title={role.name || role.id}
            tag={provenanceTag}
            subtitle={subtitle}
            subtitleColor={summary.attentionHosts.length > 0 ? colors.statusDanger : colors.foregroundMuted}
            rightMeta={rightMeta}
            rightAction={
              props.writable && kit ? (
                <ActionButton
                  label={t("roles.duplicateRole")}
                  testActionLabel={t("roles.duplicateRoleA11y", { id: role.id })}
                  variant="ghost"
                  size="sm"
                  onPress={() => props.onDuplicateRole(role)}
                  colors={colors}
                />
              ) : undefined
            }
            showChevron
            accessibilityLabel={
              props.writable
                ? t("roles.editRoleA11y", { name: role.name || role.id })
                : t("roles.viewRoleA11y", { name: role.name || role.id })
            }
            onPress={() => props.onOpenEditRole(role.id)}
            compact={compact}
            colors={colors}
          />
        );
      })}
    </HairlineList>
  );
}

export interface HiddenUpstreamRolesSectionProps {
  t: TranslateFn;
  colors: PluginTheme["colors"];
  compact: boolean;
  writable: boolean;
  syncableTargetsCount: number;
  hiddenRestore?: HiddenUpstreamController;
  hiddenProfiles: readonly DisabledUpstreamProfile[];
  locked?: boolean;
}

/** Stateless collapsible hidden-upstream restore section shared by classic and workbench views. */
export function HiddenUpstreamRolesSection({
  t,
  colors,
  compact,
  writable,
  syncableTargetsCount,
  hiddenRestore,
  hiddenProfiles,
  locked = false,
}: HiddenUpstreamRolesSectionProps) {
  if (hiddenProfiles.length === 0) return null;
  const confirming = hiddenRestore?.confirmRoleId
    ? (hiddenProfiles.find((profile) => profile.id === hiddenRestore.confirmRoleId) ?? null)
    : null;
  return (
    <View style={{ gap: 8 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: Boolean(hiddenRestore?.rolesExpanded) }}
        onPress={() => hiddenRestore?.toggleRolesExpanded()}
        style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 4, alignSelf: "flex-start" }}
      >
        <Icon
          name={hiddenRestore?.rolesExpanded ? "ChevronDown" : "ChevronRight"}
          size={13}
          color={colors.foregroundMuted}
        />
        <Text style={{ fontSize: 12, fontWeight: "600", color: colors.foregroundMuted }}>
          {t("provenance.hiddenRolesSection", { count: hiddenProfiles.length })}
        </Text>
      </Pressable>
      {hiddenRestore?.rolesExpanded && !(hiddenRestore.publish.isActive && hiddenRestore.activeKind === "role") && (
        <View style={{ gap: 10 }}>
          {confirming && writable && (
            <InlineBanner
              tone="accent"
              title={t("provenance.restoreConfirmTitle", { name: confirming.name || confirming.id })}
              message={t("provenance.restoreConfirmBody")}
              colors={colors}
              actions={
                <>
                  <ActionButton
                    label={t("common.cancel")}
                    variant="secondary"
                    size="sm"
                    disabled={locked}
                    onPress={() => hiddenRestore.setConfirmRoleId(null)}
                    colors={colors}
                  />
                  {syncableTargetsCount > 0 && (
                    <ActionButton
                      label={t("provenance.restoreInRepoOnly")}
                      variant="secondary"
                      size="sm"
                      disabled={locked}
                      onPress={() =>
                        void hiddenRestore.restoreRole(confirming.id, confirming.name || confirming.id, false)
                      }
                      colors={colors}
                    />
                  )}
                  <ActionButton
                    label={
                      syncableTargetsCount > 0
                        ? t("provenance.restoreAndSync", { count: syncableTargetsCount })
                        : t("provenance.restore")
                    }
                    variant="primary"
                    size="sm"
                    disabled={locked}
                    onPress={() =>
                      void hiddenRestore.restoreRole(
                        confirming.id,
                        confirming.name || confirming.id,
                        syncableTargetsCount > 0,
                      )
                    }
                    colors={colors}
                  />
                </>
              }
            />
          )}
          <HairlineList colors={colors}>
            {hiddenProfiles.map((item, idx) => {
              const sub = item.provider && item.model ? `${formatProviderLabel(item.provider)} · ${item.model}` : item.id;
              return (
                <ListRow
                  key={item.id}
                  index={idx}
                  title={item.name || item.id}
                  tag={{
                    text: item.missingFromUpstream ? t("provenance.hiddenMissingUpstream") : t("provenance.hidden"),
                    tone: "neutral",
                  }}
                  subtitle={sub}
                  rightAction={
                    writable && hiddenRestore ? (
                      <ActionButton
                        label={t("provenance.restore")}
                        variant="secondary"
                        size="sm"
                        disabled={locked || hiddenRestore.publish.isRunning}
                        onPress={() => hiddenRestore.setConfirmRoleId(item.id)}
                        colors={colors}
                      />
                    ) : undefined
                  }
                  compact={compact}
                  colors={colors}
                />
              );
            })}
          </HairlineList>
        </View>
      )}
    </View>
  );
}

export interface RolePoolSectionProps {
  t: TranslateFn;
  colors: PluginTheme["colors"];
  compact: boolean;
  kit: HubKitGetOutput;
  reorder: RoleReorderController;
  profiles: readonly KitProfile[];
  routes: RoleRoutes;
  hiddenRestore?: HiddenUpstreamController;
  writable: boolean;
  syncableTargetsCount: number;
  poolLocked: boolean;
  hiddenRestoreBusy: boolean;
  onOpenEditRole: (id: string) => void;
  onOpenCreateRole: () => void;
}

function usedByText(
  refs: ReadonlyMap<string, readonly RouteRole[]>,
  profileId: string,
  t: TranslateFn,
): string {
  const roles = refs.get(profileId) ?? [];
  if (roles.length === 0) return t("routing.unassignedStandalone");
  return t("routing.usedByRoles", { roles: roles.map((role) => t(`routing.${role}`)).join(t("common.listSeparator")) });
}

/** Stateless collapsible bottom pool: every profile, display-order entry, and hidden-upstream restore. */
export function RolePoolSection(props: RolePoolSectionProps) {
  const { t, colors, compact, kit, reorder, profiles, routes, hiddenRestore, writable } = props;
  const priority = reorder.priority;
  const expanded = priority.poolExpanded;
  const refs = profileRoleReferences(routes);
  const standaloneCount = profiles.filter((profile) => (refs.get(profile.id) ?? []).length === 0).length;
  const hiddenProfiles = kit.disabledUpstreamProfiles ?? [];
  const hasUpstream = Boolean(kit.extends || kit.upstream);
  const title = t("routing.poolSectionTitle", { count: profiles.length });
  return (
    <View style={{ gap: 8 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={priority.togglePool}
        style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, paddingVertical: 4 }}
      >
        <Icon name={expanded ? "ChevronDown" : "ChevronRight"} size={13} color={colors.foregroundMuted} />
        <Text style={{ fontSize: 12, fontWeight: "600", color: colors.foregroundMuted }}>{title}</Text>
        {standaloneCount > 0 && (
          <QuietTag text={t("routing.poolStandaloneCount", { count: standaloneCount })} colors={colors} />
        )}
        {hiddenProfiles.length > 0 && (
          <QuietTag text={t("provenance.countHidden", { count: hiddenProfiles.length })} colors={colors} />
        )}
      </Pressable>
      {expanded && (
        <View style={{ gap: 10 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <ActionButton
              label={t("roles.reorderRoles")}
              testActionLabel={t("roles.reorderA11y")}
              variant="secondary"
              size="sm"
              disabled={props.poolLocked || props.hiddenRestoreBusy || !writable || profiles.length < 2}
              onPress={reorder.enter}
              colors={colors}
            />
            <ActionButton
              label={t("routing.addStandaloneBtn")}
              variant="secondary"
              size="sm"
              disabled={props.poolLocked || props.hiddenRestoreBusy || !writable}
              onPress={props.onOpenCreateRole}
              colors={colors}
            />
          </View>
          <HairlineList colors={colors}>
            {profiles.map((profile, index) => {
              const modelLabel = profile.model;
              const tag = provenanceTagForOrigin(kit.profileOrigins?.[profile.id], hasUpstream, t);
              const subtitle = `${formatProviderLabel(profile.provider)} · ${modelLabel} · ${usedByText(refs, profile.id, t)}`;
              const rowLocked = props.poolLocked || props.hiddenRestoreBusy;
              const profileName = profile.name || profile.id;
              return (
                <ListRow
                  key={profile.id}
                  index={index}
                  title={profileName}
                  tag={tag}
                  subtitle={subtitle}
                  showChevron={!rowLocked}
                  accessibilityLabel={
                    writable
                      ? t("roles.editRoleA11y", { name: profileName })
                      : t("roles.viewRoleA11y", { name: profileName })
                  }
                  onPress={rowLocked ? undefined : () => props.onOpenEditRole(profile.id)}
                  compact={compact}
                  colors={colors}
                />
              );
            })}
          </HairlineList>
          <HiddenUpstreamRolesSection
            t={t}
            colors={colors}
            compact={compact}
            writable={writable}
            syncableTargetsCount={props.syncableTargetsCount}
            hiddenRestore={hiddenRestore}
            hiddenProfiles={hiddenProfiles}
            locked={props.poolLocked}
          />
        </View>
      )}
    </View>
  );
}

export interface RolesAccessBannersProps {
  t: TranslateFn;
  colors: PluginTheme["colors"];
  kit: HubKitGetOutput | null;
  loading: boolean;
  writable: boolean;
  isCheckingWritable: boolean;
  upstreamLocale: UpstreamLocale;
  trialLocale?: UpstreamLocale;
  trialLocaleBusy: boolean;
  onSwitchTrialLocale?: (nextLocale: UpstreamLocale) => void;
  onConnectPrivateRepo?: () => void;
  reorder: RoleReorderController;
  remoteUpdateNotice: RemoteKitUpdateNotice | null;
  onCopyBackup: () => void;
  onReloadKit: () => Promise<boolean>;
  onApplyRemoteUpdate: () => void;
  onDismissRemoteUpdate: () => void;
}

/** Stateless trial/read-only/recovery banners shared by the workbench and classic list. */
export function RolesAccessBanners({
  t,
  colors,
  kit,
  loading,
  writable,
  isCheckingWritable,
  upstreamLocale,
  trialLocale,
  trialLocaleBusy,
  onSwitchTrialLocale,
  onConnectPrivateRepo,
  reorder,
  remoteUpdateNotice,
  onCopyBackup,
  onReloadKit,
  onApplyRemoteUpdate,
  onDismissRemoteUpdate,
}: RolesAccessBannersProps) {
  const priority = reorder.priority;
  const publishActive = Boolean(reorder.publish?.isActive);
  const isTrialMode = kit?.readOnlyCode === "TRIAL_UPSTREAM_ONLY";
  const resolvedReadOnlyMsg = kit
    ? resolveReadOnlyMessage(kit.readOnlyCode, kit.readOnlyReason, t)
    : null;
  const effectiveTrialLocale: UpstreamLocale = trialLocale ?? kit?.upstream?.locale ?? upstreamLocale;
  const trialLocaleOptions: ReadonlyArray<{ id: UpstreamLocale; label: string }> = [
    { id: "en", label: t("onboarding.trialLocaleEn") },
    { id: "zh-CN", label: t("onboarding.trialLocaleZh") },
  ];
  const hasDraftChanges = Boolean(priority?.hasDraftChanges);
  const showRecovery = !publishActive && Boolean(remoteUpdateNotice || priority?.stale);
  const loadLatest = () => {
    if (remoteUpdateNotice) {
      onApplyRemoteUpdate();
      reorder.cancel();
      return;
    }
    void onReloadKit().then((ok) => {
      if (ok) reorder.cancel();
    });
  };
  return (
    <>
      {!loading && kit && !writable && !isCheckingWritable && isTrialMode && (
        <InlineBanner
          tone="accent"
          title={t("onboarding.trialBadge")}
          message={t("onboarding.trialBanner", { repo: shortRepo(kit.repository) })}
          colors={colors}
          actions={
            onSwitchTrialLocale || onConnectPrivateRepo ? (
              <>
                {onSwitchTrialLocale && (
                  <View style={{ flexDirection: "row", padding: 2, borderRadius: 7, backgroundColor: colors.surface0, borderWidth: 1, borderColor: colors.border, gap: 2 }}>
                    {trialLocaleOptions.map((opt) => {
                      const selected = effectiveTrialLocale === opt.id;
                      return (
                        <Pressable
                          key={opt.id}
                          accessibilityRole="button"
                          accessibilityLabel={t("onboarding.trialLocaleSwitchA11y", { locale: opt.label })}
                          accessibilityState={{ selected, disabled: trialLocaleBusy }}
                          disabled={trialLocaleBusy}
                          onPress={() => onSwitchTrialLocale(opt.id)}
                          style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 5, backgroundColor: selected ? colors.surface2 : "transparent", opacity: trialLocaleBusy ? 0.5 : 1 }}
                        >
                          <Text style={{ fontSize: 11, fontWeight: selected ? "600" : "400", color: selected ? colors.foreground : colors.foregroundMuted }}>{opt.label}</Text>
                        </Pressable>
                      );
                    })}
                  </View>
                )}
                {onConnectPrivateRepo && (
                  <ActionButton label={t("onboarding.trialBannerConnect")} testActionLabel={t("onboarding.connectPrivateRepoA11y")} variant="primary" size="sm" onPress={onConnectPrivateRepo} colors={colors} />
                )}
              </>
            ) : undefined
          }
        />
      )}
      {!loading && kit && !writable && !isCheckingWritable && !isTrialMode && resolvedReadOnlyMsg && (
        <InlineBanner tone="warning" message={t("roles.readOnlyDetailHint", { reason: resolvedReadOnlyMsg })} colors={colors} />
      )}
      {showRecovery && !loading && (
        <InlineBanner
          tone="accent"
          message={
            remoteUpdateNotice
              ? t("roles.remoteUpdatedShort", { rev: shortSha(remoteUpdateNotice.revision) ?? remoteUpdateNotice.revision })
              : t("routing.stale")
          }
          colors={colors}
          actions={
            <>
              {hasDraftChanges && (
                <ActionButton label={t("common.copyBackup")} variant="secondary" size="sm" onPress={onCopyBackup} colors={colors} />
              )}
              <ActionButton label={t("common.loadLatest")} variant="primary" size="sm" onPress={loadLatest} colors={colors} />
              {remoteUpdateNotice && !hasDraftChanges && (
                <ActionButton label={t("common.ignore")} variant="ghost" size="sm" onPress={onDismissRemoteUpdate} colors={colors} />
              )}
            </>
          }
        />
      )}
    </>
  );
}
