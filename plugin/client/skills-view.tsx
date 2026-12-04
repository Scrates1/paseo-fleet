import React, { useMemo } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { HubKitGetOutput, KitSkillItem } from "../shared/contracts.ts";
import { shortRepo, shortSha, type HostViewModel } from "./fleet-model.ts";
import { resolveReadOnlyMessage, useFleetTranslation, type UpstreamLocale } from "./i18n.ts";
import { countLines, formatBytes, parseSkillFrontmatter } from "./kit-model.ts";
import type { RemoteKitUpdateNotice } from "./kit-store.ts";
import { PublishProgressPanel } from "./publish-progress-panel.tsx";
import type { HiddenUpstreamController } from "./use-hidden-upstream.ts";
import {
  ActionButton,
  HairlineList,
  InlineBanner,
  ListRow,
  StatusIndicator,
  provenanceTagForOrigin,
} from "./ui-primitives.tsx";

export interface SkillsViewProps {
  kit: HubKitGetOutput | null;
  skills: readonly KitSkillItem[];
  loading: boolean;
  revalidating: boolean;
  loadError: string | null;
  writable: boolean;
  isCheckingWritable: boolean;
  hubSupported: boolean;
  hostModels: readonly HostViewModel[];
  remoteUpdateNotice: RemoteKitUpdateNotice | null;
  hiddenRestore?: HiddenUpstreamController;
  syncableTargetsCount?: number;
  compact: boolean;
  colors: PluginTheme["colors"];
  onOpenCreateSkill: () => void;
  onOpenEditSkill: (skillName: string) => void;
  onConnectPrivateRepo?: () => void;
  trialLocale?: UpstreamLocale;
  trialLocaleBusy?: boolean;
  onSwitchTrialLocale?: (nextLocale: UpstreamLocale) => void;
  onRetryLoad: () => void;
  onApplyRemoteUpdate: () => void;
  onDismissRemoteUpdate: () => void;
  onReloadKit?: () => Promise<boolean>;
}

/**
 * Stateless Skills List view (zero stateful hooks).
 * Displays provenance tags when upstream inheritance is active, truthful mount status,
 * Direct Read-Only Trial CTA, and collapsible Hidden Upstream Skills restoration.
 */
export function SkillsView({
  kit,
  skills,
  loading,
  revalidating,
  loadError,
  writable,
  isCheckingWritable,
  hubSupported,
  hostModels,
  remoteUpdateNotice,
  hiddenRestore,
  syncableTargetsCount = 0,
  compact,
  colors,
  onOpenCreateSkill,
  onOpenEditSkill,
  onConnectPrivateRepo,
  trialLocale,
  trialLocaleBusy = false,
  onSwitchTrialLocale,
  onRetryLoad,
  onApplyRemoteUpdate,
  onDismissRemoteUpdate,
  onReloadKit,
}: SkillsViewProps) {
  const { t, upstreamLocale } = useFleetTranslation();
  const effectiveTrialLocale: UpstreamLocale =
    trialLocale ?? kit?.upstream?.locale ?? upstreamLocale;
  const trialLocaleOptions: ReadonlyArray<{ id: UpstreamLocale; label: string }> = [
    { id: "en", label: t("onboarding.trialLocaleEn") },
    { id: "zh-CN", label: t("onboarding.trialLocaleZh") },
  ];
  const skillMetaByName = useMemo(() => {
    const map = new Map<string, { description?: string; lines: number }>();
    for (const skill of skills) {
      const parsed = parseSkillFrontmatter(skill.skillMd);
      map.set(skill.name, {
        description: parsed.description,
        lines: countLines(skill.skillMd),
      });
    }
    return map;
  }, [skills]);
  const managedOnlineHosts = hostModels.filter(
    (m) => !m.excluded && m.online && m.host.hasRealServerId,
  );
  const managedOnlineCount = managedOnlineHosts.length;
  const inspectedOnlineCount = managedOnlineHosts.filter((m) => Boolean(m.live)).length;
  // Truthful ready count: host MUST be confirmed on the latest target revision AND have skills mounted.
  const syncedMountedCount = managedOnlineHosts.filter(
    (m) => m.isConfirmedSynced && Boolean(m.live?.skillMounted),
  ).length;

  const showCreateBtn = writable || (hubSupported && isCheckingWritable);
  const hasUpstream = Boolean(kit?.extends || kit?.upstream);
  const hiddenSkills = kit?.disabledUpstreamSkills ?? [];
  const isTrialMode = kit?.readOnlyCode === "TRIAL_UPSTREAM_ONLY";
  const resolvedReadOnlyMsg = kit
    ? resolveReadOnlyMessage(kit.readOnlyCode, kit.readOnlyReason, t)
    : null;
  const confirmingHiddenSkill = hiddenRestore?.confirmSkillName
    ? hiddenSkills.find((s) => s.name === hiddenRestore.confirmSkillName) ?? null
    : null;

  return (
    <View style={{ gap: 14 }}>
      <View
        style={{
          flexDirection: compact ? "column" : "row",
          justifyContent: "space-between",
          alignItems: compact ? "stretch" : "flex-start",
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
              {t("skills.title")}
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
          <Text style={{ fontSize: 12, lineHeight: 18, color: colors.foregroundMuted }}>
            {t("skills.subtitleDefault")}
          </Text>
        </View>

        {showCreateBtn && (
          <View style={{ alignSelf: compact ? "flex-start" : "auto" }}>
            <ActionButton
              label={t("skills.addSkillBtn")}
              testActionLabel={t("skills.addSkillA11y")}
              variant="primary"
              disabled={!writable || loading}
              onPress={onOpenCreateSkill}
              colors={colors}
            />
          </View>
        )}
      </View>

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
        <InlineBanner tone="warning" message={resolvedReadOnlyMsg} colors={colors} />
      )}

      {remoteUpdateNotice && !loading && (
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

      {loading && !kit ? (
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
            {t("skills.loadingSkills")}
          </Text>
        </View>
      ) : loadError && !kit ? (
        <InlineBanner
          tone="danger"
          title={t("skills.loadFailedTitle")}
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
              skills.length === 0 ? (
                <View style={{ padding: 24, alignItems: "center" }}>
                  <Text style={{ fontSize: 13, color: colors.foregroundMuted }}>
                    {t("skills.emptyListText")}
                  </Text>
                </View>
              ) : undefined
            }
          >
            {skills.map((skill, index) => {
              const skillMeta = skillMetaByName.get(skill.name);
              const metaParts = [
                t("skills.lineCount", { count: skillMeta?.lines ?? countLines(skill.skillMd) }),
                formatBytes(skill.sizeBytes),
              ];
              if (skill.companionFiles.length > 0) {
                metaParts.push(
                  t("skills.companionFilesMeta", { count: skill.companionFiles.length }),
                );
              }
              const metaText = metaParts.join(t("common.dotSeparator"));
              const provenanceTag = provenanceTagForOrigin(skill.origin, hasUpstream, t);
              const mountStatus =
                managedOnlineCount > 0 && inspectedOnlineCount > 0 ? (
                  <StatusIndicator
                    text={
                      syncedMountedCount === 0
                        ? t("roles.fleetSummary.pendingSync")
                        : syncedMountedCount >= managedOnlineCount
                          ? t("skills.allReadyCount", { count: syncedMountedCount })
                          : t("skills.partialReadyCount", {
                              ready: syncedMountedCount,
                              total: managedOnlineCount,
                            })
                    }
                    tone={syncedMountedCount >= managedOnlineCount ? "success" : "warning"}
                    quietText={syncedMountedCount >= managedOnlineCount}
                    colors={colors}
                  />
                ) : null;

              return (
                <ListRow
                  key={skill.name}
                  index={index}
                  title={skill.name}
                  tag={provenanceTag}
                  subtitle={
                    skillMeta?.description
                      ? `${skillMeta.description}${t("common.dotSeparator")}${metaText}`
                      : metaText
                  }
                  subtitleLines={2}
                  rightMeta={
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                      {mountStatus}
                      <Text style={{ fontSize: 12, fontWeight: "500", color: colors.accent }}>
                        {writable ? t("common.edit") : t("common.view")}
                      </Text>
                    </View>
                  }
                  showChevron
                  accessibilityLabel={
                    writable
                      ? t("skills.editSkillA11y", { name: skill.name })
                      : t("skills.viewSkillA11y", { name: skill.name })
                  }
                  onPress={() => onOpenEditSkill(skill.name)}
                  compact={compact}
                  colors={colors}
                />
              );
            })}
          </HairlineList>

          {/* P0-4: Keep hidden-skill restore PublishProgressPanel mounted even when last hidden skill is restored (count 1 -> 0) */}
          {hiddenRestore?.publish.isActive && hiddenRestore.activeKind === "skill" && (
            <PublishProgressPanel
              state={hiddenRestore.publish.state}
              colors={colors}
              compact={compact}
              onRetryAllFailed={() => void hiddenRestore.publish.retryFailed()}
              onRetryHostWithAnchor={(sid) => void hiddenRestore.publish.retryFailed(sid, true)}
              onRetryGit={() => void hiddenRestore.publish.retryGit()}
              onReloadRemote={
                onReloadKit
                  ? () => {
                      void onReloadKit().then((ok) => {
                        if (ok) hiddenRestore.reset();
                      });
                    }
                  : undefined
              }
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

          {/* Collapsible Hidden Upstream Skills Section */}
          {hiddenSkills.length > 0 && (
            <View style={{ gap: 8 }}>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: Boolean(hiddenRestore?.skillsExpanded) }}
                onPress={() => hiddenRestore?.toggleSkillsExpanded()}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  paddingVertical: 4,
                  alignSelf: "flex-start",
                }}
              >
                <Icon
                  name={hiddenRestore?.skillsExpanded ? "ChevronDown" : "ChevronRight"}
                  size={13}
                  color={colors.foregroundMuted}
                />
                <Text style={{ fontSize: 12, fontWeight: "600", color: colors.foregroundMuted }}>
                  {t("provenance.hiddenSkillsSection", { count: hiddenSkills.length })}
                </Text>
              </Pressable>

              {hiddenRestore?.skillsExpanded &&
                !(hiddenRestore.publish.isActive && hiddenRestore.activeKind === "skill") && (
                  <View style={{ gap: 10 }}>
                    {confirmingHiddenSkill && writable && (
                      <InlineBanner
                        tone="accent"
                        title={t("provenance.restoreConfirmTitle", {
                          name: confirmingHiddenSkill.name,
                        })}
                        message={t("provenance.restoreConfirmBody")}
                        colors={colors}
                        actions={
                          <>
                            <ActionButton
                              label={t("common.cancel")}
                              variant="secondary"
                              size="sm"
                              onPress={() => hiddenRestore.setConfirmSkillName(null)}
                              colors={colors}
                            />
                            {syncableTargetsCount > 0 && (
                              <ActionButton
                                label={t("provenance.restoreInRepoOnly")}
                                variant="secondary"
                                size="sm"
                                onPress={() =>
                                  void hiddenRestore.restoreSkill(
                                    confirmingHiddenSkill.name,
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
                                void hiddenRestore.restoreSkill(
                                  confirmingHiddenSkill.name,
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
                      {hiddenSkills.map((item, idx) => {
                        const subParts: string[] = [];
                        if (item.description) subParts.push(item.description);
                        if (item.companionFiles.length > 0) {
                          subParts.push(
                            t("skills.companionFilesMeta", { count: item.companionFiles.length }),
                          );
                        }
                        return (
                          <ListRow
                            key={item.name}
                            index={idx}
                            title={item.name}
                            tag={{
                              text: item.missingFromUpstream
                                ? t("provenance.hiddenMissingUpstream")
                                : t("provenance.hidden"),
                              tone: "neutral",
                            }}
                            subtitle={subParts.join(t("common.dotSeparator")) || undefined}
                            rightAction={
                              writable && hiddenRestore ? (
                                <ActionButton
                                  label={t("provenance.restore")}
                                  variant="secondary"
                                  size="sm"
                                  disabled={hiddenRestore.publish.isRunning}
                                  onPress={() => hiddenRestore.setConfirmSkillName(item.name)}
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
