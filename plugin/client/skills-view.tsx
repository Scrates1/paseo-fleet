import React from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import type {
  DisabledSkillItem,
  DisabledUpstreamSkill,
  HubKitGetOutput,
  KitItemOrigin,
  KitSkillItem,
} from "../shared/contracts.ts";
import { shortRepo, shortSha, type HostViewModel } from "./fleet-model.ts";
import { resolveReadOnlyMessage, useFleetTranslation, type UpstreamLocale } from "./i18n.ts";
import type { TranslateFn } from "./i18n-resources.ts";
import { countLines, formatBytes, parseSkillFrontmatter, type FleetCatalogAggregate } from "./kit-model.ts";
import type { RemoteKitUpdateNotice } from "./kit-store.ts";
import { PublishProgressPanel } from "./publish-progress-panel.tsx";
import { SkillWorkflowCard, buildWorkflowStudioBindings } from "./skill-workflow-card.tsx";
import type { HiddenUpstreamController } from "./use-hidden-upstream.ts";
import type { RoleReorderController } from "./use-role-reorder.ts";
import {
  ActionButton,
  CompactSwitch,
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
  fleetCatalog?: FleetCatalogAggregate;
  reorder?: RoleReorderController;
  remoteUpdateNotice: RemoteKitUpdateNotice | null;
  hiddenRestore?: HiddenUpstreamController;
  syncableTargetsCount?: number;
  compact: boolean;
  canvasWidth?: number;
  colors: PluginTheme["colors"];
  onOpenCreateSkill: () => void;
  onOpenEditSkill: (skillName: string) => void;
  onOpenEditRole?: (roleId: string) => void;
  onConnectPrivateRepo?: () => void;
  trialLocale?: UpstreamLocale;
  trialLocaleBusy?: boolean;
  onSwitchTrialLocale?: (nextLocale: UpstreamLocale) => void;
  onRetryLoad: () => void;
  onApplyRemoteUpdate: () => void;
  onDismissRemoteUpdate: () => void;
  onReloadKit?: () => Promise<boolean>;
}

interface UnifiedSkillEntry {
  name: string;
  skillMd: string;
  companionFiles: string[];
  sizeBytes: number;
  origin?: KitItemOrigin;
  enabled: boolean;
}

function buildUnifiedSkills(
  skills: readonly KitSkillItem[],
  disabledSkills: readonly DisabledSkillItem[],
): UnifiedSkillEntry[] {
  const out: UnifiedSkillEntry[] = skills.map((s) => ({ ...s, enabled: true }));
  for (const d of disabledSkills) {
    out.push({
      name: d.name,
      skillMd: d.skillMd,
      companionFiles: d.companionFiles,
      sizeBytes: d.sizeBytes,
      origin: d.origin,
      enabled: false,
    });
  }
  return out;
}

function SkillsMainList(props: {
  unifiedSkills: readonly UnifiedSkillEntry[];
  activeSkillCount: number;
  kit: HubKitGetOutput | null;
  hasUpstream: boolean;
  writable: boolean;
  toggleBusy: boolean;
  workflowBusy: boolean;
  managedOnlineCount: number;
  inspectedOnlineCount: number;
  syncedMountedCount: number;
  syncableTargetsCount: number;
  hostModels: readonly HostViewModel[];
  fleetCatalog?: FleetCatalogAggregate;
  reorder?: RoleReorderController;
  hiddenRestore?: HiddenUpstreamController;
  uiLocale: UpstreamLocale;
  compact: boolean;
  canvasWidth?: number;
  colors: PluginTheme["colors"];
  t: TranslateFn;
  onOpenEditSkill: (skillName: string) => void;
  onOpenEditRole?: (roleId: string) => void;
}) {
  const {
    unifiedSkills,
    activeSkillCount,
    kit,
    hasUpstream,
    writable,
    toggleBusy,
    workflowBusy,
    managedOnlineCount,
    inspectedOnlineCount,
    syncedMountedCount,
    syncableTargetsCount,
    hostModels,
    fleetCatalog,
    reorder,
    hiddenRestore,
    uiLocale,
    compact,
    canvasWidth,
    colors,
    t,
    onOpenEditSkill,
    onOpenEditRole,
  } = props;

  return (
    <HairlineList
      colors={colors}
      emptyState={
        unifiedSkills.length === 0 ? (
          <View style={{ padding: 24, alignItems: "center" }}>
            <Text style={{ fontSize: 13, color: colors.foregroundMuted }}>
              {t("skills.emptyListText")}
            </Text>
          </View>
        ) : undefined
      }
    >
      {unifiedSkills.map((skill, index) => {
        const parsed = parseSkillFrontmatter(skill.skillMd);
        const wf = kit?.skillWorkflows?.[skill.name];
        const flowOpen = Boolean(hiddenRestore?.expandedWorkflows?.[skill.name]);
        const metaParts = [
          t("skills.lineCount", { count: countLines(skill.skillMd) }),
          formatBytes(skill.sizeBytes),
          ...(skill.companionFiles.length > 0
            ? [t("skills.companionFilesMeta", { count: skill.companionFiles.length })]
            : []),
        ];
        const metaText = metaParts.join(t("common.dotSeparator"));
        const provenanceTag = !skill.enabled
          ? { text: t("personalAgents.disabledTag"), tone: "neutral" as const }
          : provenanceTagForOrigin(skill.origin, hasUpstream, t);
        const mountStatus =
          skill.enabled && managedOnlineCount > 0 && inspectedOnlineCount > 0 ? (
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
        const disableTurnOff = skill.enabled && activeSkillCount <= 1;

        return (
          <View key={skill.name}>
            <ListRow
              index={index}
              title={skill.name}
              tag={provenanceTag}
              subtitle={
                parsed.description
                  ? `${parsed.description}${t("common.dotSeparator")}${metaText}`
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
              rightAction={
                Boolean(hiddenRestore?.toggleSkill) || Boolean(wf) ? (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    {wf && hiddenRestore?.toggleWorkflowExpanded ? (
                      <ActionButton
                        label={
                          flowOpen
                            ? t("workflow.hideFlowBtn")
                            : t("workflow.viewFlowBtn", { count: wf.roles.length })
                        }
                        testActionLabel={t("workflow.viewFlowA11y", { name: skill.name })}
                        variant="secondary"
                        size="sm"
                        onPress={() => hiddenRestore.toggleWorkflowExpanded(skill.name)}
                        colors={colors}
                      />
                    ) : null}
                    {hiddenRestore?.toggleSkill ? (
                      <CompactSwitch
                        value={skill.enabled}
                        caption={skill.enabled ? t("common.enabled") : t("common.disabled")}
                        disabled={!writable || toggleBusy || disableTurnOff}
                        accessibilityLabel={t("personalAgents.toggleSkillA11y", { name: skill.name })}
                        onValueChange={(next) =>
                          void hiddenRestore.toggleSkill(skill.name, skill.origin, next)
                        }
                        colors={colors}
                      />
                    ) : null}
                  </View>
                ) : undefined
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
            {wf && flowOpen ? (
              <View style={{ padding: 12, borderTopWidth: 1, borderTopColor: colors.border }}>
                <SkillWorkflowCard
                  skillName={skill.name}
                  workflow={wf}
                  skillEnabled={skill.enabled}
                  skillOrigin={skill.origin}
                  kit={kit}
                  reorder={reorder}
                  fleetCatalog={fleetCatalog}
                  hostModels={hostModels}
                  writable={writable}
                  busy={workflowBusy}
                  syncableTargetsCount={syncableTargetsCount}
                  {...buildWorkflowStudioBindings({
                    skillName: skill.name,
                    workflow: wf,
                    skillEnabled: skill.enabled,
                    locale: uiLocale,
                    hiddenRestore,
                    reorder,
                    onOpenEditSkill,
                  })}
                  onOpenEditRole={onOpenEditRole}
                  canvasWidth={canvasWidth}
                  locale={uiLocale}
                  compact={compact}
                  colors={colors}
                  t={t}
                />
              </View>
            ) : null}
          </View>
        );
      })}
    </HairlineList>
  );
}

function HiddenSkillRestoreBanner(props: {
  skill: DisabledUpstreamSkill | null;
  writable: boolean;
  syncableTargetsCount: number;
  hiddenRestore: HiddenUpstreamController;
  colors: PluginTheme["colors"];
  t: TranslateFn;
}) {
  const { skill, writable, syncableTargetsCount, hiddenRestore, colors, t } = props;
  if (!skill || !writable) return null;
  return (
    <InlineBanner
      tone="accent"
      title={t("provenance.restoreConfirmTitle", { name: skill.name })}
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
              onPress={() => void hiddenRestore.restoreSkill(skill.name, false)}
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
            onPress={() => void hiddenRestore.restoreSkill(skill.name, syncableTargetsCount > 0)}
            colors={colors}
          />
        </>
      }
    />
  );
}

function HiddenUpstreamSkillsList(props: {
  hiddenSkills: readonly DisabledUpstreamSkill[];
  kit: HubKitGetOutput | null;
  writable: boolean;
  toggleBusy: boolean;
  workflowBusy: boolean;
  syncableTargetsCount: number;
  hostModels: readonly HostViewModel[];
  fleetCatalog?: FleetCatalogAggregate;
  reorder?: RoleReorderController;
  hiddenRestore?: HiddenUpstreamController;
  uiLocale: UpstreamLocale;
  compact: boolean;
  canvasWidth?: number;
  colors: PluginTheme["colors"];
  t: TranslateFn;
  onOpenEditSkill: (skillName: string) => void;
  onOpenEditRole?: (roleId: string) => void;
}) {
  const {
    hiddenSkills,
    kit,
    writable,
    toggleBusy,
    workflowBusy,
    syncableTargetsCount,
    hostModels,
    fleetCatalog,
    reorder,
    hiddenRestore,
    uiLocale,
    compact,
    canvasWidth,
    colors,
    t,
    onOpenEditSkill,
    onOpenEditRole,
  } = props;
  if (hiddenSkills.length === 0) return null;
  const confirmingHiddenSkill = hiddenRestore?.confirmSkillName
    ? hiddenSkills.find((s) => s.name === hiddenRestore.confirmSkillName) ?? null
    : null;

  return (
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
            <HiddenSkillRestoreBanner
              skill={confirmingHiddenSkill}
              writable={writable}
              syncableTargetsCount={syncableTargetsCount}
              hiddenRestore={hiddenRestore}
              colors={colors}
              t={t}
            />

            <HairlineList colors={colors}>
              {hiddenSkills.map((item, idx) => {
                const wf = kit?.skillWorkflows?.[item.name];
                const flowOpen = Boolean(hiddenRestore.expandedWorkflows?.[item.name]);
                const subParts = [
                  ...(item.description ? [item.description] : []),
                  ...(item.companionFiles.length > 0
                    ? [t("skills.companionFilesMeta", { count: item.companionFiles.length })]
                    : []),
                ];
                return (
                  <View key={item.name}>
                    <ListRow
                      index={idx}
                      title={item.name}
                      tag={{
                        text: item.missingFromUpstream
                          ? t("provenance.hiddenMissingUpstream")
                          : t("provenance.hidden"),
                        tone: "neutral",
                      }}
                      subtitle={subParts.join(t("common.dotSeparator")) || undefined}
                      onPress={item.skillMd ? () => onOpenEditSkill(item.name) : undefined}
                      showChevron={Boolean(item.skillMd)}
                      rightAction={
                        writable || Boolean(wf) ? (
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                            {wf && Boolean(hiddenRestore.toggleWorkflowExpanded) ? (
                              <ActionButton
                                label={
                                  flowOpen
                                    ? t("workflow.hideFlowBtn")
                                    : t("workflow.viewFlowBtn", { count: wf.roles.length })
                                }
                                testActionLabel={t("workflow.viewFlowA11y", { name: item.name })}
                                variant="secondary"
                                size="sm"
                                onPress={() => hiddenRestore.toggleWorkflowExpanded(item.name)}
                                colors={colors}
                              />
                            ) : null}
                            {writable && Boolean(hiddenRestore.toggleSkill) && !item.missingFromUpstream ? (
                              <CompactSwitch
                                value={false}
                                caption={t("common.disabled")}
                                disabled={toggleBusy}
                                accessibilityLabel={t("personalAgents.toggleSkillA11y", {
                                  name: item.name,
                                })}
                                onValueChange={(next) =>
                                  void hiddenRestore.toggleSkill(item.name, "upstream", next)
                                }
                                colors={colors}
                              />
                            ) : null}
                            {writable ? (
                              <ActionButton
                                label={t("provenance.restore")}
                                variant="secondary"
                                size="sm"
                                disabled={hiddenRestore.publish.isRunning}
                                onPress={() => hiddenRestore.setConfirmSkillName(item.name)}
                                colors={colors}
                              />
                            ) : null}
                          </View>
                        ) : undefined
                      }
                      compact={compact}
                      colors={colors}
                    />
                    {wf && flowOpen ? (
                      <View style={{ padding: 12, borderTopWidth: 1, borderTopColor: colors.border }}>
                        <SkillWorkflowCard
                          skillName={item.name}
                          workflow={wf}
                          skillEnabled={false}
                          skillOrigin="upstream"
                          kit={kit}
                          reorder={reorder}
                          fleetCatalog={fleetCatalog}
                          hostModels={hostModels}
                          writable={writable}
                          busy={workflowBusy}
                          syncableTargetsCount={syncableTargetsCount}
                          {...buildWorkflowStudioBindings({
                            skillName: item.name,
                            workflow: wf,
                            skillEnabled: false,
                            locale: uiLocale,
                            hiddenRestore,
                            reorder,
                            onOpenEditSkill: item.skillMd ? onOpenEditSkill : undefined,
                          })}
                          onOpenEditRole={onOpenEditRole}
                          canvasWidth={canvasWidth}
                          locale={uiLocale}
                          compact={compact}
                          colors={colors}
                          t={t}
                        />
                      </View>
                    ) : null}
                  </View>
                );
              })}
            </HairlineList>
          </View>
        )}
    </View>
  );
}

function SkillRoutePublishBanner(props: {
  reorder?: RoleReorderController;
  compact: boolean;
  colors: PluginTheme["colors"];
  t: TranslateFn;
  onReloadKit?: () => Promise<boolean>;
}) {
  const { reorder, compact, colors, t, onReloadKit } = props;
  if (!reorder?.publish.isActive) return null;
  return (
    <PublishProgressPanel
      state={reorder.publish.state}
      colors={colors}
      compact={compact}
      onRetryAllFailed={() => void reorder.publish.retryFailed()}
      onRetryHostWithAnchor={(sid) => void reorder.publish.retryFailed(sid, true)}
      onRetryGit={() => void reorder.publish.retryGit()}
      onReloadRemote={
        onReloadKit
          ? () => {
              void onReloadKit().then((ok) => {
                if (ok) reorder.cancel();
              });
            }
          : undefined
      }
      onBackToEdit={
        !reorder.publish.state.withGit || reorder.publish.state.gitStatus === "error"
          ? () => reorder.publish.reset()
          : undefined
      }
      onDoneClose={() => reorder.cancel()}
      doneButtonLabel={t("common.done")}
    />
  );
}

/**
 * Stateless Skills List view (zero stateful hooks).
 * Supports 1-click enable/disable switches and inline multi-agent workflow diagram previews.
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
  fleetCatalog,
  reorder,
  remoteUpdateNotice,
  hiddenRestore,
  syncableTargetsCount = 0,
  compact,
  canvasWidth,
  colors,
  onOpenCreateSkill,
  onOpenEditSkill,
  onOpenEditRole,
  onConnectPrivateRepo,
  trialLocale,
  trialLocaleBusy = false,
  onSwitchTrialLocale,
  onRetryLoad,
  onApplyRemoteUpdate,
  onDismissRemoteUpdate,
  onReloadKit,
}: SkillsViewProps) {
  const { t, locale, upstreamLocale } = useFleetTranslation();
  const uiLocale: UpstreamLocale = /^zh\b/i.test(locale) ? "zh-CN" : "en";
  const effectiveTrialLocale: UpstreamLocale =
    trialLocale ?? kit?.upstream?.locale ?? upstreamLocale;
  const trialLocaleOptions: ReadonlyArray<{ id: UpstreamLocale; label: string }> = [
    { id: "en", label: t("onboarding.trialLocaleEn") },
    { id: "zh-CN", label: t("onboarding.trialLocaleZh") },
  ];
  const unifiedSkills = buildUnifiedSkills(skills, kit?.disabledSkills ?? []);
  const managedOnlineHosts = hostModels.filter(
    (m) => !m.excluded && m.online && m.host.hasRealServerId,
  );
  const managedOnlineCount = managedOnlineHosts.length;
  const inspectedOnlineCount = managedOnlineHosts.filter((m) => Boolean(m.live)).length;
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
  const workflowBusy = Boolean(
    loading ||
      reorder?.orderModeActive ||
      reorder?.publish.isActive ||
      hiddenRestore?.publish.isRunning ||
      hiddenRestore?.publish.isActive,
  );
  const toggleBusy = Boolean(workflowBusy || reorder?.active);

  return (
    <View style={{ gap: 14 }}>
      <View
        style={{
          flexDirection: compact ? "column" : "row",
          justifyContent: "space-between",
          alignItems: compact ? "stretch" : "center",
          gap: 10,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <Text style={{ fontSize: 20, lineHeight: 26, fontWeight: "600", color: colors.foreground }}>
            {t("skills.title")}
          </Text>
          {revalidating && !loading && (
            <StatusIndicator text={t("common.syncingLatest")} tone="accent" quietText colors={colors} />
          )}
          {!loading && kit && !writable && isCheckingWritable && (
            <StatusIndicator text={t("common.checkingWriteAccess")} tone="neutral" quietText colors={colors} />
          )}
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
              <ActionButton label={t("common.loadLatest")} variant="primary" size="sm" onPress={onApplyRemoteUpdate} colors={colors} />
              <ActionButton label={t("common.ignore")} variant="ghost" size="sm" onPress={onDismissRemoteUpdate} colors={colors} />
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
          actions={<ActionButton label={t("common.retry")} variant="primary" size="sm" onPress={onRetryLoad} colors={colors} />}
        />
      ) : (
        <>
          <SkillsMainList
            unifiedSkills={unifiedSkills}
            activeSkillCount={skills.length}
            kit={kit}
            hasUpstream={hasUpstream}
            writable={writable}
            toggleBusy={toggleBusy}
            workflowBusy={workflowBusy}
            managedOnlineCount={managedOnlineCount}
            inspectedOnlineCount={inspectedOnlineCount}
            syncedMountedCount={syncedMountedCount}
            syncableTargetsCount={syncableTargetsCount}
            hostModels={hostModels}
            fleetCatalog={fleetCatalog}
            reorder={reorder}
            hiddenRestore={hiddenRestore}
            uiLocale={uiLocale}
            compact={compact}
            canvasWidth={canvasWidth}
            colors={colors}
            t={t}
            onOpenEditSkill={onOpenEditSkill}
            onOpenEditRole={onOpenEditRole}
          />

          <SkillRoutePublishBanner
            reorder={reorder}
            compact={compact}
            colors={colors}
            t={t}
            onReloadKit={onReloadKit}
          />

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
                !hiddenRestore.publish.state.withGit || hiddenRestore.publish.state.gitStatus === "error"
                  ? () => hiddenRestore.dismiss()
                  : undefined
              }
              onDoneClose={() => hiddenRestore.dismiss()}
              doneButtonLabel={t("common.done")}
            />
          )}

          <HiddenUpstreamSkillsList
            hiddenSkills={hiddenSkills}
            kit={kit}
            writable={writable}
            toggleBusy={toggleBusy}
            workflowBusy={workflowBusy}
            syncableTargetsCount={syncableTargetsCount}
            hostModels={hostModels}
            fleetCatalog={fleetCatalog}
            reorder={reorder}
            hiddenRestore={hiddenRestore}
            uiLocale={uiLocale}
            compact={compact}
            canvasWidth={canvasWidth}
            colors={colors}
            t={t}
            onOpenEditSkill={onOpenEditSkill}
            onOpenEditRole={onOpenEditRole}
          />
        </>
      )}
    </View>
  );
}
