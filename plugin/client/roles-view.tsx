import React from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { HubKitGetOutput } from "../shared/contracts.ts";
import { formatProviderLabel } from "../shared/remote-ops.ts";
import { shortRepo, shortSha, type HostViewModel } from "./fleet-model.ts";
import { resolveReadOnlyMessage, useFleetTranslation, type UpstreamLocale } from "./i18n.ts";
import {
  computeRoleFleetSummary,
  formatModeOption,
  formatThinkingShortLabel,
  type FleetCatalogAggregate,
  type KitProfile,
} from "./kit-model.ts";
import type { RemoteKitUpdateNotice } from "./kit-store.ts";
import type { TranslateFn } from "./i18n-resources.ts";
import { RolePriorities } from "./role-priorities.tsx";
import { PublishProgressPanel } from "./publish-progress-panel.tsx";
import type { HiddenUpstreamController } from "./use-hidden-upstream.ts";
import type { RoleReorderController } from "./use-role-reorder.ts";
import {
  ActionButton,
  HairlineList,
  InlineBanner,
  ListRow,
  StatusIndicator,
  provenanceTagForOrigin,
} from "./ui-primitives.tsx";

export interface RolesViewProps {
  kit: HubKitGetOutput | null;
  profiles: readonly KitProfile[];
  loading: boolean;
  revalidating: boolean;
  loadError: string | null;
  writable: boolean;
  isCheckingWritable: boolean;
  hubSupported: boolean;
  hostModels: readonly HostViewModel[];
  fleetCatalog: FleetCatalogAggregate;
  remoteUpdateNotice: RemoteKitUpdateNotice | null;
  reorder: RoleReorderController;
  hiddenRestore?: HiddenUpstreamController;
  syncableTargetsCount: number;
  compact: boolean;
  colors: PluginTheme["colors"];
  onOpenCreateRole: () => void;
  onOpenEditRole: (roleId: string) => void;
  onDuplicateRole: (role: KitProfile) => void;
  onConnectPrivateRepo?: () => void;
  trialLocale?: UpstreamLocale;
  trialLocaleBusy?: boolean;
  onSwitchTrialLocale?: (nextLocale: UpstreamLocale) => void;
  onRetryLoad: () => void;
  onApplyRemoteUpdate: () => void;
  onDismissRemoteUpdate: () => void;
  onReloadKit: () => Promise<boolean>;
}

function profileSubtitle(kit: HubKitGetOutput | null, id: string, model: string, t: TranslateFn) {
  const map = kit?.roleRoutes?.modelCandidates;
  return map && Object.hasOwn(map, id) ? [model, t("models.count", { count: map[id].length })] : [model];
}

function RoleListActions({
  t, colors, reorder, kit, profiles, loading, writable, hubSupported, isCheckingWritable, hiddenRestore, onOpenCreateRole,
}: Pick<RolesViewProps,
  "colors" | "reorder" | "kit" | "profiles" | "loading" | "writable" | "hubSupported" | "isCheckingWritable" |
  "hiddenRestore" | "onOpenCreateRole"
> & { t: TranslateFn }) {
  const showCreateBtn = writable || (hubSupported && isCheckingWritable);
  const canReorder = Boolean(writable && !loading && kit && profiles.length > 1);
  return (
    <>
      {kit?.roleRoutes && (
        <ActionButton
          label={t(kit.roleRoutes.modelCandidates ? "models.mapping" : "routing.title")}
          variant={kit.roleRoutes.modelCandidates ? "ghost" : "secondary"}
          disabled={loading || Boolean(hiddenRestore?.confirmRoleId || hiddenRestore?.publish.isActive)}
          onPress={reorder.priority.open}
          colors={colors}
        />
      )}
      {canReorder && (
        <ActionButton
          label={t(kit?.roleRoutes?.modelCandidates ? "models.display" : "roles.reorderRoles")}
          testActionLabel={t("roles.reorderA11y")}
          variant="secondary"
          onPress={reorder.enter}
          colors={colors}
        />
      )}
      {showCreateBtn && (
        <ActionButton
          label={t("roles.addRoleBtn")}
          testActionLabel={t("roles.addRoleA11y")}
          variant="primary"
          disabled={!writable || loading}
          onPress={onOpenCreateRole}
          colors={colors}
        />
      )}
    </>
  );
}

function RolePublishProgress({
  t, reorder, colors, compact, onReloadKit, writable,
}: Pick<RolesViewProps, "reorder" | "colors" | "compact" | "onReloadKit" | "writable"> & { t: TranslateFn }) {
  const retryBlocked = reorder.priority?.draft && (reorder.priority.stale || !writable);
  return (
    <View style={{ width: "100%", maxWidth: 780 }}>
      <PublishProgressPanel
        state={reorder.publish.state}
        colors={colors}
        compact={compact}
        onRetryAllFailed={() => void reorder.publish.retryFailed()}
        onRetryHostWithAnchor={(sid) => void reorder.publish.retryFailed(sid, true)}
        onRetryGit={retryBlocked ? undefined : () => void reorder.publish.retryGit()}
        onReloadRemote={() => {
          void onReloadKit().then((ok) => {
            if (ok) reorder.cancel();
          });
        }}
        onBackToEdit={
          !reorder.publish.state.withGit || reorder.publish.state.gitStatus === "error"
            ? () => reorder.publish.reset()
            : undefined
        }
        onDoneClose={reorder.cancel}
        doneButtonLabel={t("roles.backToRolesDone")}
      />
    </View>
  );
}

/**
 * Stateless Roles List view (zero stateful hooks).
 * Displays provenance tags when upstream inheritance is active, permission mode & thinking level,
 * 1-click Duplicate, low-noise Reorder mode, and collapsible Hidden Upstream Roles restoration.
 */
export function RolesView({
  kit,
  profiles,
  loading,
  revalidating,
  loadError,
  writable,
  isCheckingWritable,
  hubSupported,
  hostModels,
  fleetCatalog,
  remoteUpdateNotice,
  reorder,
  hiddenRestore,
  syncableTargetsCount,
  compact,
  colors,
  onOpenCreateRole,
  onOpenEditRole,
  onDuplicateRole,
  onConnectPrivateRepo,
  trialLocale,
  trialLocaleBusy = false,
  onSwitchTrialLocale,
  onRetryLoad,
  onApplyRemoteUpdate,
  onDismissRemoteUpdate,
  onReloadKit,
}: RolesViewProps) {
  const { t, upstreamLocale } = useFleetTranslation();
  const effectiveTrialLocale: UpstreamLocale =
    trialLocale ?? kit?.upstream?.locale ?? upstreamLocale;
  const trialLocaleOptions: ReadonlyArray<{ id: UpstreamLocale; label: string }> = [
    { id: "en", label: t("onboarding.trialLocaleEn") },
    { id: "zh-CN", label: t("onboarding.trialLocaleZh") },
  ];
  const displayedProfiles = reorder.active ? reorder.orderedProfiles : profiles;
  const hasUpstream = Boolean(kit?.extends || kit?.upstream);
  const hiddenProfiles = kit?.disabledUpstreamProfiles ?? [];
  const isTrialMode = kit?.readOnlyCode === "TRIAL_UPSTREAM_ONLY";
  const resolvedReadOnlyMsg = kit
    ? resolveReadOnlyMessage(kit.readOnlyCode, kit.readOnlyReason, t)
    : null;
  const confirmingHiddenRole = hiddenRestore?.confirmRoleId
    ? hiddenProfiles.find((p) => p.id === hiddenRestore.confirmRoleId) ?? null
    : null;

  const draft = reorder.priority?.draft;
  if (draft && !reorder.publish.isActive) {
    return <RolePriorities t={t} draft={draft} reorder={reorder} profiles={profiles}
      compact={compact} colors={colors} syncableTargetsCount={syncableTargetsCount} onOpenEditRole={onOpenEditRole} />;
  }

  return (
    <View style={{ gap: 14 }}>
      {/* Page Header */}
      <View
        style={{
          flexDirection: compact ? "column" : "row",
          justifyContent: "space-between",
          alignItems: compact ? "stretch" : reorder.active ? "flex-start" : "center",
          gap: 10,
        }}
      >
        <View style={{ flex: compact ? undefined : 1, gap: 4 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <Text
              style={{
                fontSize: 20,
                lineHeight: 26,
                fontWeight: "600",
                color: colors.foreground,
              }}
            >
              {t("roles.title")}
            </Text>
            {revalidating && !loading && (
              <StatusIndicator text={t("common.syncingLatest")} tone="accent" quietText colors={colors} />
            )}
            {!loading && kit && !writable && isCheckingWritable && (
              <StatusIndicator
                text={t("common.checkingWriteAccess")}
                tone="neutral"
                quietText
                colors={colors}
              />
            )}
          </View>
          {reorder.active && !draft && (
            <Text style={{ fontSize: 12, lineHeight: 18, color: colors.foregroundMuted }}>
              {t("roles.reorderHint")}
            </Text>
          )}
        </View>

        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          {reorder.active ? (
            !reorder.publish.isActive && (
              <>
                <ActionButton
                  label={t("common.cancel")}
                  testActionLabel={t("roles.cancelReorderA11y")}
                  variant="secondary"
                  onPress={reorder.cancel}
                  colors={colors}
                />
                {syncableTargetsCount > 0 && (
                  <ActionButton
                    label={t("roleEdit.saveOnly")}
                    variant="secondary"
                    disabled={!reorder.dirty}
                    onPress={() => void reorder.save(false)}
                    colors={colors}
                  />
                )}
                <ActionButton
                  label={
                    syncableTargetsCount > 0
                      ? t("roles.saveOrderAndSyncCount", { count: syncableTargetsCount })
                      : t("roles.saveOrder")
                  }
                  testActionLabel={t("roles.saveOrderA11y")}
                  variant="primary"
                  disabled={!reorder.dirty}
                  onPress={() => void reorder.save(syncableTargetsCount > 0)}
                  colors={colors}
                />
              </>
            )
          ) : (
            <RoleListActions
              t={t} colors={colors} reorder={reorder} kit={kit} profiles={profiles}
              loading={loading} writable={writable} hubSupported={hubSupported} isCheckingWritable={isCheckingWritable}
              hiddenRestore={hiddenRestore} onOpenCreateRole={onOpenCreateRole}
            />
          )}
        </View>
      </View>

      {/* Read-Only Trial Banner vs Generic Read-Only Warning */}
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
                          accessibilityLabel={t("onboarding.trialLocaleSwitchA11y", {
                            locale: opt.label,
                          })}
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

      {/* Background remote update banner */}
      {remoteUpdateNotice && !loading && !reorder.active && (
        <InlineBanner
          tone="accent"
          message={t("roles.remoteUpdatedShort", {
            rev: shortSha(remoteUpdateNotice.revision) ?? remoteUpdateNotice.revision,
          })}
          colors={colors}
          actions={
            <>
              <ActionButton
                label={t("common.loadLatest")}
                variant="primary"
                size="sm"
                onPress={onApplyRemoteUpdate}
                colors={colors}
              />
              <ActionButton
                label={t("common.ignore")}
                variant="ghost"
                size="sm"
                onPress={onDismissRemoteUpdate}
                colors={colors}
              />
            </>
          }
        />
      )}

      {/* Reorder publish progress panel */}
      {reorder.active && reorder.publish.isActive ? (
        <RolePublishProgress t={t} reorder={reorder} colors={colors} compact={compact}
          writable={writable} onReloadKit={onReloadKit} />
      ) : loading && !kit ? (
        <View
          style={{
            paddingVertical: 36,
            borderRadius: 10,
            backgroundColor: colors.surface1,
            borderWidth: 1,
            borderColor: colors.border,
            alignItems: "center",
            gap: 10,
          }}
        >
          <ActivityIndicator size="small" color={colors.accent} />
          <Text style={{ fontSize: 13, fontWeight: "600", color: colors.foreground }}>
            {t("roles.loadingFirstSyncTitle")}
          </Text>
          <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>
            {t("roles.loadingFirstSyncHint")}
          </Text>
        </View>
      ) : loadError && !kit ? (
        <InlineBanner
          tone="danger"
          title={t("roles.loadFailedTitle")}
          message={loadError}
          colors={colors}
          actions={
            <ActionButton
              label={t("common.retry")}
              variant="primary"
              size="sm"
              onPress={onRetryLoad}
              colors={colors}
            />
          }
        />
      ) : (
        <>
          <HairlineList
            colors={colors}
            emptyState={
              displayedProfiles.length === 0 ? (
                <View style={{ padding: 24, alignItems: "center", gap: 6 }}>
                  <Text style={{ fontSize: 13, color: colors.foregroundMuted }}>
                    {t("roles.emptyListText")}
                  </Text>
                </View>
              ) : undefined
            }
          >
            {displayedProfiles.map((role, index) => {
              const provMeta = fleetCatalog.providerDetails?.[role.provider];
              const provLabel = formatProviderLabel(role.provider, provMeta?.label);
              const modelEntry = (fleetCatalog.modelsByProvider[role.provider] ?? []).find(
                (m) => m.id === role.model,
              );
              const modelLabel = modelEntry?.label?.trim() || role.model;
              const summary = computeRoleFleetSummary(role, hostModels, t);
              const provenanceTag = provenanceTagForOrigin(
                kit?.profileOrigins?.[role.id],
                hasUpstream,
                t,
              );

              const subtitleParts = profileSubtitle(kit, role.id, `${provLabel} · ${modelLabel}`, t);
              if (role.modeId) {
                const modeEntry = provMeta?.modes?.find((m) => m.id === role.modeId);
                subtitleParts.push(
                  formatModeOption(role.modeId, modeEntry?.label, modeEntry?.description, t)
                    .shortLabel,
                );
              }
              if (role.thinkingOptionId) {
                subtitleParts.push(
                  t("roles.thinkingPrefix", {
                    level: formatThinkingShortLabel(role.thinkingOptionId, t),
                  }),
                );
              }
              if (!reorder.active && summary.attentionHosts.length > 0) {
                subtitleParts.push(
                  t("roles.hostsNeedFallbackModel", {
                    hosts: summary.attentionHosts.join(t("common.listJoinSeparator")),
                  }),
                );
              }

              if (reorder.active) {
                return (
                  <ListRow
                    key={role.id}
                    index={index}
                    title={`${index + 1}. ${role.name || role.id}`}
                    tag={provenanceTag}
                    subtitle={subtitleParts.join(t("common.dotSeparator"))}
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
                  subtitle={subtitleParts.join(t("common.dotSeparator"))}
                  subtitleColor={
                    summary.attentionHosts.length > 0 ? colors.statusDanger : colors.foregroundMuted
                  }
                  rightMeta={rightMeta}
                  rightAction={
                    writable && kit ? (
                      <ActionButton
                        label={t("roles.duplicateRole")}
                        testActionLabel={t("roles.duplicateRoleA11y", { id: role.id })}
                        variant="ghost"
                        size="sm"
                        onPress={() => onDuplicateRole(role)}
                        colors={colors}
                      />
                    ) : undefined
                  }
                  showChevron
                  accessibilityLabel={
                    writable
                      ? t("roles.editRoleA11y", { name: role.name || role.id })
                      : t("roles.viewRoleA11y", { name: role.name || role.id })
                  }
                  onPress={() => onOpenEditRole(role.id)}
                  compact={compact}
                  colors={colors}
                />
              );
            })}
          </HairlineList>

          {/* P0-4: Keep hidden-role restore PublishProgressPanel mounted even when last hidden role is restored (count 1 -> 0) */}
          {!reorder.active &&
            hiddenRestore?.publish.isActive &&
            hiddenRestore.activeKind === "role" && (
              <PublishProgressPanel
                state={hiddenRestore.publish.state}
                colors={colors}
                compact={compact}
                onRetryAllFailed={() => void hiddenRestore.publish.retryFailed()}
                onRetryHostWithAnchor={(sid) => void hiddenRestore.publish.retryFailed(sid, true)}
                onRetryGit={() => void hiddenRestore.publish.retryGit()}
                onReloadRemote={() => {
                  void onReloadKit().then((ok) => {
                    if (ok) hiddenRestore.reset();
                  });
                }}
                onBackToEdit={
                  !hiddenRestore.publish.state.withGit ||
                  hiddenRestore.publish.state.gitStatus === "error"
                    ? () => hiddenRestore.dismiss()
                    : undefined
                }
                onDoneClose={() => hiddenRestore.dismiss()}
                doneButtonLabel={t("common.done")}
              />
            )}

          {/* Collapsible Hidden Upstream Roles Section */}
          {!reorder.active && hiddenProfiles.length > 0 && (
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
                    {confirmingHiddenRole && writable && (
                      <InlineBanner
                        tone="accent"
                        title={t("provenance.restoreConfirmTitle", {
                          name: confirmingHiddenRole.name || confirmingHiddenRole.id,
                        })}
                        message={t("provenance.restoreConfirmBody")}
                        colors={colors}
                        actions={
                          <>
                            <ActionButton
                              label={t("common.cancel")}
                              variant="secondary"
                              size="sm"
                              onPress={() => hiddenRestore.setConfirmRoleId(null)}
                              colors={colors}
                            />
                            {syncableTargetsCount > 0 && (
                              <ActionButton
                                label={t("provenance.restoreInRepoOnly")}
                                variant="secondary"
                                size="sm"
                                onPress={() =>
                                  void hiddenRestore.restoreRole(
                                    confirmingHiddenRole.id,
                                    confirmingHiddenRole.name || confirmingHiddenRole.id,
                                    false,
                                  )
                                }
                                colors={colors}
                              />
                            )}
                            <ActionButton
                              label={
                                syncableTargetsCount > 0
                                  ? t("provenance.restoreAndSync", {
                                      count: syncableTargetsCount,
                                    })
                                  : t("provenance.restore")
                              }
                              variant="primary"
                              size="sm"
                              onPress={() =>
                                void hiddenRestore.restoreRole(
                                  confirmingHiddenRole.id,
                                  confirmingHiddenRole.name || confirmingHiddenRole.id,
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
                                  disabled={hiddenRestore.publish.isRunning}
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
          )}
        </>
      )}
    </View>
  );
}
