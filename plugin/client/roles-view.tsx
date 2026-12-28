import React from "react";
import { ActivityIndicator, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import type { HubKitGetOutput, KitItemOrigin } from "../shared/contracts.ts";
import type { HostViewModel } from "./fleet-model.ts";
import { useFleetTranslation, type UpstreamLocale } from "./i18n.ts";
import type { TranslateFn } from "./i18n-resources.ts";
import type { FleetCatalogAggregate, KitProfile } from "./kit-model.ts";
import type { RemoteKitUpdateNotice } from "./kit-store.ts";
import {
  ModelPresetsSection,
  PersonalAgentsSection,
  collectUnifiedProfiles,
} from "./personal-agents-section.tsx";
import { PublishProgressPanel } from "./publish-progress-panel.tsx";
import {
  ClassicRoleList,
  HiddenUpstreamRolesSection,
  RolesAccessBanners,
} from "./role-pool-section.tsx";
import { RolePriorities } from "./role-priorities.tsx";
import { SkillWorkflowCard, buildWorkflowStudioBindings } from "./skill-workflow-card.tsx";
import { ActionButton, InlineBanner, StatusIndicator } from "./ui-primitives.tsx";
import type { HiddenUpstreamController } from "./use-hidden-upstream.ts";
import type { RoleReorderController } from "./use-role-reorder.ts";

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
  canvasWidth?: number;
  colors: PluginTheme["colors"];
  onOpenCreateRole: () => void;
  onOpenCreatePersonalAgent?: () => void;
  onOpenEditRole: (roleId: string) => void;
  onOpenEditSkill?: (skillName: string) => void;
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

function RoleListActions({
  t, colors, reorder, kit, profiles, loading, writable, hubSupported, isCheckingWritable, hiddenRestore, onOpenCreateRole,
}: Pick<RolesViewProps,
  "colors" | "reorder" | "kit" | "profiles" | "loading" | "writable" | "hubSupported" | "isCheckingWritable" |
  "hiddenRestore" | "onOpenCreateRole"
> & { t: TranslateFn }) {
  const showCreateBtn = writable || (hubSupported && isCheckingWritable);
  const canReorder = Boolean(writable && !loading && kit && profiles.length > 1);
  const busyRestore = Boolean(hiddenRestore?.confirmRoleId || hiddenRestore?.publish.isActive);
  return (
    <>
      {canReorder && (
        <ActionButton
          label={t("roles.reorderRoles")}
          testActionLabel={t("roles.reorderA11y")}
          variant="secondary"
          disabled={busyRestore}
          onPress={reorder.enter}
          colors={colors}
        />
      )}
      {showCreateBtn && (
        <ActionButton
          label={t("roles.addRoleBtn")}
          testActionLabel={t("roles.addRoleA11y")}
          variant="primary"
          disabled={!writable || loading || busyRestore}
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
        onCopyBackup={reorder.priority?.draft ? () => void reorder.copyPriorityBackup() : undefined}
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

function ClassicRolesHeader({
  t, colors, compact, kit, profiles, loading, writable, isCheckingWritable, hubSupported,
  reorder, hiddenRestore, syncableTargetsCount, orderMode, onOpenCreateRole,
}: Pick<RolesViewProps,
  "colors" | "compact" | "kit" | "profiles" | "loading" | "writable" | "isCheckingWritable" |
  "hubSupported" | "reorder" | "hiddenRestore" | "syncableTargetsCount" | "onOpenCreateRole"
> & { t: TranslateFn; orderMode: boolean }) {
  return (
    <View style={{ flexDirection: compact ? "column" : "row", justifyContent: "space-between", alignItems: compact ? "stretch" : orderMode ? "flex-start" : "center", gap: 10 }}>
      <View style={{ flex: compact ? undefined : 1, gap: 4 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <Text style={{ fontSize: 20, lineHeight: 26, fontWeight: "600", color: colors.foreground }}>{t("roles.title")}</Text>
          {writable && isCheckingWritable && (
            <StatusIndicator text={t("common.checkingWriteAccess")} tone="neutral" quietText colors={colors} />
          )}
        </View>
        {orderMode && (
          <Text style={{ fontSize: 12, lineHeight: 18, color: colors.foregroundMuted }}>{t("roles.reorderHint")}</Text>
        )}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        {orderMode ? (
          !reorder.publish?.isActive && (
            <>
              <ActionButton label={t("common.cancel")} testActionLabel={t("roles.cancelReorderA11y")} variant="secondary" onPress={() => reorder.cancel()} colors={colors} />
              {syncableTargetsCount > 0 && (
                <ActionButton label={t("roleEdit.saveOnly")} variant="secondary" disabled={!reorder.dirty} onPress={() => void reorder.save(false)} colors={colors} />
              )}
              <ActionButton
                label={syncableTargetsCount > 0 ? t("roles.saveOrderAndSyncCount", { count: syncableTargetsCount }) : t("roles.saveOrder")}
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
            loading={loading} writable={writable} hubSupported={hubSupported}
            isCheckingWritable={isCheckingWritable} hiddenRestore={hiddenRestore}
            onOpenCreateRole={onOpenCreateRole}
          />
        )}
      </View>
    </View>
  );
}

function SkillWorkflowsSection(props: {
  kit: HubKitGetOutput | null;
  writable: boolean;
  busy: boolean;
  syncableTargetsCount: number;
  fleetCatalog: FleetCatalogAggregate;
  hostModels: readonly HostViewModel[];
  hiddenRestore?: HiddenUpstreamController;
  reorder: RoleReorderController;
  onOpenEditRole: (roleId: string) => void;
  onOpenEditSkill?: (skillName: string) => void;
  canvasWidth?: number;
  locale: UpstreamLocale;
  compact: boolean;
  colors: PluginTheme["colors"];
  t: TranslateFn;
}) {
  const {
    kit,
    writable,
    busy,
    syncableTargetsCount,
    fleetCatalog,
    hostModels,
    hiddenRestore,
    reorder,
    onOpenEditRole,
    onOpenEditSkill,
    canvasWidth,
    locale,
    compact,
    colors,
    t,
  } = props;
  const workflows = kit?.skillWorkflows;
  if (!workflows) return null;
  const entries = Object.entries(workflows);
  if (entries.length === 0) return null;

  const activeSkills = new Map((kit?.skills ?? []).map((s) => [s.name, s.origin]));
  const disabledLocalSkills = new Map((kit?.disabledSkills ?? []).map((s) => [s.name, s.origin]));

  return (
    <View style={{ gap: 10 }}>
      <View style={{ gap: 2 }}>
        <Text style={{ fontSize: 16, fontWeight: "600", color: colors.foreground }}>
          {t("workflow.sectionTitle")}
        </Text>
        <Text style={{ fontSize: 12, lineHeight: 17, color: colors.foregroundMuted }}>
          {t("workflow.sectionSubtitle")}
        </Text>
      </View>
      {entries.map(([skillName, wf]) => {
        const isEnabled = activeSkills.has(skillName);
        const origin: KitItemOrigin | undefined =
          activeSkills.get(skillName) ?? disabledLocalSkills.get(skillName) ?? "upstream";
        const disableTurnOff = isEnabled && (kit?.skills.length ?? 0) <= 1;
        return (
          <SkillWorkflowCard
            key={skillName}
            skillName={skillName}
            workflow={wf}
            skillEnabled={isEnabled}
            skillOrigin={origin}
            kit={kit}
            reorder={reorder}
            fleetCatalog={fleetCatalog}
            hostModels={hostModels}
            writable={writable}
            busy={busy}
            syncableTargetsCount={syncableTargetsCount}
            {...buildWorkflowStudioBindings({
              skillName,
              workflow: wf,
              skillEnabled: isEnabled,
              locale,
              hiddenRestore,
              reorder,
              onOpenEditSkill,
            })}
            onOpenEditRole={onOpenEditRole}
            onToggleSkill={
              hiddenRestore?.toggleSkill
                ? (next) => void hiddenRestore.toggleSkill(skillName, origin, next)
                : undefined
            }
            toggleDisabled={!writable || busy || disableTurnOff}
            canvasWidth={canvasWidth}
            locale={locale}
            compact={compact}
            colors={colors}
            t={t}
          />
        );
      })}
    </View>
  );
}

/**
 * Stateless Agent Roles view (zero stateful hooks).
 * Separates Personal Agents ("我的角色"), Model Presets, and Skill Agent Workflow Diagrams cleanly.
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
  canvasWidth,
  colors,
  onOpenCreateRole,
  onOpenCreatePersonalAgent,
  onOpenEditRole,
  onOpenEditSkill,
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
  const { t, locale, upstreamLocale } = useFleetTranslation();
  const uiLocale: UpstreamLocale = /^zh\b/i.test(locale) ? "zh-CN" : "en";
  const priority = reorder.priority;
  const orderMode = reorder.orderModeActive ?? Boolean(reorder.active && !reorder.priority);
  const publishActive = Boolean(reorder.publish?.isActive);
  const workbench = Boolean(kit?.roleRoutes && priority) && !orderMode;
  const hiddenProfiles = kit?.disabledUpstreamProfiles ?? [];
  const toggleBusy = Boolean(
    loading ||
      reorder.active ||
      hiddenRestore?.publish.isRunning ||
      hiddenRestore?.publish.isActive,
  );
  const { personal } = collectUnifiedProfiles(kit, profiles);
  const showTwoTierSections = Boolean(
    hiddenRestore?.toggleProfile ||
      personal.length > 0 ||
      (kit?.disabledProfiles?.length ?? 0) > 0 ||
      (kit?.unmanagedProfiles?.length ?? 0) > 0,
  );

  return (
    <View style={{ gap: 14 }}>
      <RolesAccessBanners
        t={t}
        colors={colors}
        kit={kit}
        loading={loading}
        writable={writable}
        isCheckingWritable={isCheckingWritable}
        upstreamLocale={upstreamLocale}
        trialLocale={trialLocale}
        trialLocaleBusy={trialLocaleBusy}
        onSwitchTrialLocale={onSwitchTrialLocale}
        onConnectPrivateRepo={onConnectPrivateRepo}
        reorder={reorder}
        remoteUpdateNotice={remoteUpdateNotice}
        onCopyBackup={() => void reorder.copyPriorityBackup()}
        onReloadKit={onReloadKit}
        onApplyRemoteUpdate={onApplyRemoteUpdate}
        onDismissRemoteUpdate={onDismissRemoteUpdate}
      />
      {publishActive ? (
        <RolePublishProgress t={t} reorder={reorder} colors={colors} compact={compact} writable={writable} onReloadKit={onReloadKit} />
      ) : loading && !kit ? (
        <View style={{ paddingVertical: 36, borderRadius: 10, backgroundColor: colors.surface1, borderWidth: 1, borderColor: colors.border, alignItems: "center", gap: 10 }}>
          <ActivityIndicator size="small" color={colors.accent} />
          <Text style={{ fontSize: 13, fontWeight: "600", color: colors.foreground }}>{t("roles.loadingFirstSyncTitle")}</Text>
          <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>{t("roles.loadingFirstSyncHint")}</Text>
        </View>
      ) : loadError && !kit ? (
        <InlineBanner
          tone="danger"
          title={t("roles.loadFailedTitle")}
          message={loadError}
          colors={colors}
          actions={<ActionButton label={t("common.retry")} variant="primary" size="sm" onPress={onRetryLoad} colors={colors} />}
        />
      ) : workbench && kit && priority ? (
        <>
          {showTwoTierSections && (
            <PersonalAgentsSection
              kit={kit}
              activeProfiles={profiles}
              hostModels={hostModels}
              writable={writable}
              busy={toggleBusy}
              compact={compact}
              colors={colors}
              t={t}
              onOpenCreatePersonalAgent={onOpenCreatePersonalAgent ?? onOpenCreateRole}
              onOpenEditRole={onOpenEditRole}
              onDuplicateRole={onDuplicateRole}
              onToggleProfile={
                hiddenRestore?.toggleProfile
                  ? (prof, origin, next) => void hiddenRestore.toggleProfile(prof, origin, next)
                  : undefined
              }
              onImportProfile={
                hiddenRestore?.importProfile
                  ? (prof) => void hiddenRestore.importProfile(prof)
                  : undefined
              }
            />
          )}
          <RolePriorities
            t={t}
            colors={colors}
            compact={compact}
            canvasWidth={canvasWidth}
            kit={kit}
            reorder={reorder}
            profiles={profiles}
            fleetCatalog={fleetCatalog}
            hostModels={hostModels}
            hiddenRestore={hiddenRestore}
            writable={writable}
            syncableTargetsCount={syncableTargetsCount}
            onOpenEditRole={onOpenEditRole}
            onOpenCreateRole={onOpenCreateRole}
          />
          <SkillWorkflowsSection
            kit={kit}
            writable={writable}
            busy={toggleBusy}
            syncableTargetsCount={syncableTargetsCount}
            fleetCatalog={fleetCatalog}
            hostModels={hostModels}
            hiddenRestore={hiddenRestore}
            reorder={reorder}
            onOpenEditRole={onOpenEditRole}
            onOpenEditSkill={onOpenEditSkill}
            canvasWidth={canvasWidth}
            locale={uiLocale}
            compact={compact}
            colors={colors}
            t={t}
          />
        </>
      ) : (
        <>
          <ClassicRolesHeader
            t={t} colors={colors} compact={compact} kit={kit} profiles={profiles} loading={loading}
            writable={writable} isCheckingWritable={isCheckingWritable} hubSupported={hubSupported}
            reorder={reorder} hiddenRestore={hiddenRestore} syncableTargetsCount={syncableTargetsCount}
            orderMode={orderMode} onOpenCreateRole={onOpenCreateRole}
          />
          {revalidating && !loading && (
            <StatusIndicator text={t("common.syncingLatest")} tone="accent" quietText colors={colors} />
          )}
          {!orderMode && showTwoTierSections ? (
            <>
              <PersonalAgentsSection
                kit={kit}
                activeProfiles={profiles}
                hostModels={hostModels}
                writable={writable}
                busy={toggleBusy}
                compact={compact}
                colors={colors}
                t={t}
                onOpenCreatePersonalAgent={onOpenCreatePersonalAgent ?? onOpenCreateRole}
                onOpenEditRole={onOpenEditRole}
                onDuplicateRole={onDuplicateRole}
                onToggleProfile={
                  hiddenRestore?.toggleProfile
                    ? (prof, origin, next) => void hiddenRestore.toggleProfile(prof, origin, next)
                    : undefined
                }
                onImportProfile={
                  hiddenRestore?.importProfile
                    ? (prof) => void hiddenRestore.importProfile(prof)
                    : undefined
                }
              />
              <ModelPresetsSection
                kit={kit}
                activeProfiles={profiles}
                hostModels={hostModels}
                writable={writable}
                busy={toggleBusy}
                compact={compact}
                colors={colors}
                t={t}
                onOpenEditRole={onOpenEditRole}
                onDuplicateRole={onDuplicateRole}
                onToggleProfile={
                  hiddenRestore?.toggleProfile
                    ? (prof, origin, next) => void hiddenRestore.toggleProfile(prof, origin, next)
                    : undefined
                }
              />
            </>
          ) : (
            <ClassicRoleList
              t={t} colors={colors} compact={compact} orderMode={orderMode}
              orderedProfiles={reorder.orderedProfiles} profiles={profiles} kit={kit}
              hostModels={hostModels} fleetCatalog={fleetCatalog} writable={writable}
              reorder={reorder} onOpenEditRole={onOpenEditRole} onDuplicateRole={onDuplicateRole}
            />
          )}
          {!orderMode && (
            <>
              <SkillWorkflowsSection
                kit={kit}
                writable={writable}
                busy={toggleBusy}
                syncableTargetsCount={syncableTargetsCount}
                fleetCatalog={fleetCatalog}
                hostModels={hostModels}
                hiddenRestore={hiddenRestore}
                reorder={reorder}
                onOpenEditRole={onOpenEditRole}
                onOpenEditSkill={onOpenEditSkill}
                canvasWidth={canvasWidth}
                locale={uiLocale}
                compact={compact}
                colors={colors}
                t={t}
              />
              <HiddenUpstreamRolesSection
                t={t}
                colors={colors}
                compact={compact}
                writable={writable}
                syncableTargetsCount={syncableTargetsCount}
                hiddenRestore={hiddenRestore}
                hiddenProfiles={hiddenProfiles}
              />
            </>
          )}
        </>
      )}
      {hiddenRestore?.publish.isActive && (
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
            !hiddenRestore.publish.state.withGit || hiddenRestore.publish.state.gitStatus === "error"
              ? () => hiddenRestore.dismiss()
              : undefined
          }
          onDoneClose={() => hiddenRestore.dismiss()}
          doneButtonLabel={t("common.done")}
        />
      )}
    </View>
  );
}
