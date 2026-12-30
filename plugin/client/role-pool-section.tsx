import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import type { DisabledUpstreamProfile, HubKitGetOutput } from "../shared/contracts.ts";
import { formatProviderLabel } from "../shared/remote-ops.ts";
import { shortRepo, shortSha } from "./fleet-model.ts";
import { resolveReadOnlyMessage, type UpstreamLocale } from "./i18n.ts";
import type { TranslateFn } from "./i18n-resources.ts";
import {
  formatModeOption,
  formatThinkingShortLabel,
  isPersonalAgentProfile,
  type FleetCatalogAggregate,
  type KitProfile,
} from "./kit-model.ts";
import type { RemoteKitUpdateNotice } from "./kit-store.ts";
import {
  ActionButton,
  HairlineList,
  InlineBanner,
  ListRow,
  provenanceTagForOrigin,
} from "./ui-primitives.tsx";
import type { HiddenUpstreamController } from "./use-hidden-upstream.ts";
import type { RoleReorderController } from "./use-role-reorder.ts";

export interface ProfileOrderListProps {
  t: TranslateFn;
  colors: PluginTheme["colors"];
  compact: boolean;
  orderedProfiles: readonly KitProfile[];
  kit: HubKitGetOutput | null;
  fleetCatalog: FleetCatalogAggregate;
  reorder: RoleReorderController;
}

/** Focused display-order editor list (only rendered when orderMode is active). */
export function ProfileOrderList(props: ProfileOrderListProps) {
  const { t, colors, compact, orderedProfiles, kit, fleetCatalog, reorder } = props;
  const hasUpstream = Boolean(kit?.extends || kit?.upstream);
  return (
    <HairlineList
      colors={colors}
      emptyState={
        orderedProfiles.length === 0 ? (
          <View style={{ padding: 24, alignItems: "center", gap: 6 }}>
            <Text style={{ fontSize: 13, color: colors.foregroundMuted }}>
              {t("roles.emptyListText")}
            </Text>
          </View>
        ) : undefined
      }
    >
      {orderedProfiles.map((role, index) => {
        const provMeta = fleetCatalog.providerDetails?.[role.provider];
        const provLabel = formatProviderLabel(role.provider, provMeta?.label);
        const parts = [`${provLabel} · ${role.model}`];
        if (role.modeId) {
          parts.push(formatModeOption(role.modeId, undefined, undefined, t).shortLabel);
        }
        if (role.thinkingOptionId) {
          parts.push(
            t("roles.thinkingPrefix", {
              level: formatThinkingShortLabel(role.thinkingOptionId, t),
            }),
          );
        }
        const tag = isPersonalAgentProfile(role)
          ? { text: t("personalAgents.tag"), tone: "accent" as const }
          : provenanceTagForOrigin(kit?.profileOrigins?.[role.id], hasUpstream, t);
        return (
          <ListRow
            key={role.id}
            index={index}
            title={`${index + 1}. ${role.name || role.id}`}
            tag={tag}
            subtitle={parts.join(t("common.dotSeparator"))}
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
                  disabled={index === orderedProfiles.length - 1}
                  onPress={() => reorder.move(index, 1)}
                  colors={colors}
                />
              </View>
            }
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

/** Stateless collapsible hidden-upstream restore section. */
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
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingVertical: 4,
          alignSelf: "flex-start",
        }}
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
      {hiddenRestore?.rolesExpanded &&
        !(hiddenRestore.publish.isActive && hiddenRestore.activeKind === "role") && (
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
                          void hiddenRestore.restoreRole(
                            confirming.id,
                            confirming.name || confirming.id,
                            false,
                          )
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
                const sub =
                  item.provider && item.model
                    ? `${formatProviderLabel(item.provider)} · ${item.model}`
                    : item.id;
                return (
                  <ListRow
                    key={item.id}
                    index={idx}
                    title={item.name || item.id}
                    tag={{
                      text: item.missingFromUpstream
                        ? t("provenance.hiddenMissingUpstream")
                        : t("provenance.hidden"),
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

/** Stateless trial/read-only/recovery banners for RolesView. */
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
                  <View
                    style={{
                      flexDirection: "row",
                      padding: 2,
                      borderRadius: 7,
                      backgroundColor: colors.surface0,
                      borderWidth: 1,
                      borderColor: colors.border,
                      gap: 2,
                    }}
                  >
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
                          style={{
                            paddingHorizontal: 8,
                            paddingVertical: 4,
                            borderRadius: 5,
                            backgroundColor: selected ? colors.surface2 : "transparent",
                            opacity: trialLocaleBusy ? 0.5 : 1,
                          }}
                        >
                          <Text
                            style={{
                              fontSize: 11,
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
                )}
                {onConnectPrivateRepo && (
                  <ActionButton
                    label={t("onboarding.trialBannerConnect")}
                    testActionLabel={t("onboarding.connectPrivateRepoA11y")}
                    variant="primary"
                    size="sm"
                    onPress={onConnectPrivateRepo}
                    colors={colors}
                  />
                )}
              </>
            ) : undefined
          }
        />
      )}
      {!loading && kit && !writable && !isCheckingWritable && !isTrialMode && resolvedReadOnlyMsg && (
        <InlineBanner
          tone="warning"
          message={t("roles.readOnlyDetailHint", { reason: resolvedReadOnlyMsg })}
          colors={colors}
        />
      )}
      {showRecovery && !loading && (
        <InlineBanner
          tone="accent"
          message={
            remoteUpdateNotice
              ? t("roles.remoteUpdatedShort", {
                  rev: shortSha(remoteUpdateNotice.revision) ?? remoteUpdateNotice.revision,
                })
              : t("routing.stale")
          }
          colors={colors}
          actions={
            <>
              {hasDraftChanges && (
                <ActionButton
                  label={t("common.copyBackup")}
                  variant="secondary"
                  size="sm"
                  onPress={onCopyBackup}
                  colors={colors}
                />
              )}
              <ActionButton
                label={t("common.loadLatest")}
                variant="primary"
                size="sm"
                onPress={loadLatest}
                colors={colors}
              />
              {remoteUpdateNotice && !hasDraftChanges && (
                <ActionButton
                  label={t("common.ignore")}
                  variant="ghost"
                  size="sm"
                  onPress={onDismissRemoteUpdate}
                  colors={colors}
                />
              )}
            </>
          }
        />
      )}
    </>
  );
}
