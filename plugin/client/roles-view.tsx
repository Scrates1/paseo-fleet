import type { PluginTheme } from "@getpaseo/plugin";
import { ActivityIndicator, Text, View } from "react-native";
import type { HubKitGetOutput, KitItemOrigin } from "../shared/contracts.ts";
import type { HostViewModel } from "./fleet-model.ts";
import { type UpstreamLocale } from "./i18n.ts";
import type { TranslateFn } from "./i18n-resources.ts";
import type { FleetCatalogAggregate, KitProfile } from "./kit-model.ts";
import type { RemoteKitUpdateNotice } from "./kit-store.ts";
import {
  ModelPresetsSection,
  PersonalAgentsSection,
} from "./personal-agents-section.tsx";
import { SharedPromptSection } from "./shared-prompt-section.tsx";
import { orderProgress, roleProgress } from "./workflow-viewport.ts";
import { PublishProgressPanel } from "./publish-progress-panel.tsx";
import {
  HiddenUpstreamRolesSection,
  ProfileOrderList,
  RolesAccessBanners,
} from "./role-pool-section.tsx";
import { ActionButton, InlineBanner, StatusIndicator } from "./ui-primitives.tsx";
import type { HiddenUpstreamController } from "./use-hidden-upstream.ts";
import type { RoleReorderController } from "./use-role-reorder.ts";

export interface RolesViewProps {
  t: TranslateFn;
  upstreamLocale: UpstreamLocale;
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
  onOpenCreatePreset: () => void;
  onOpenCreatePersonalAgent: () => void;
  onOpenEditRole: (roleId: string) => void;
  onDuplicateRole: (role: KitProfile) => void;
  promptCopied?: boolean;
  onOpenSharedPrompt?: () => void;
  onCopySharedPrompt?: () => void;
  onConnectPrivateRepo?: () => void;
  trialLocale?: UpstreamLocale;
  trialLocaleBusy?: boolean;
  onSwitchTrialLocale?: (nextLocale: UpstreamLocale) => void;
  onRetryLoad: () => void;
  onApplyRemoteUpdate: () => void;
  onDismissRemoteUpdate: () => void;
  onReloadKit: () => Promise<boolean>;
}

function RolePublishProgress(props: {
  hiddenRestore?: HiddenUpstreamController;
  t: TranslateFn;
  reorder: RoleReorderController;
  colors: PluginTheme["colors"];
  compact: boolean;
  writable: boolean;
  onReloadKit: () => Promise<boolean>;
}) {
  const { t, reorder, colors, compact, writable, onReloadKit } = props;
  const retryBlocked = reorder.priority?.draft && (reorder.priority.stale || !writable);
  return (
    <View ref={(view) => props.hiddenRestore?.flow.ui.viewport.bar(orderProgress, view)}
      style={{ width: "100%", maxWidth: 780 }}>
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

function RolesHeader(props: {
  t: TranslateFn;
  colors: PluginTheme["colors"];
  compact: boolean;
  kit: HubKitGetOutput | null;
  profiles: readonly KitProfile[];
  loading: boolean;
  revalidating: boolean;
  writable: boolean;
  isCheckingWritable: boolean;
  hubSupported: boolean;
  reorder: RoleReorderController;
  hiddenRestore?: HiddenUpstreamController;
  syncableTargetsCount: number;
  orderMode: boolean;
}) {
  const {
    t,
    colors,
    compact,
    kit,
    profiles,
    loading,
    revalidating,
    writable,
    isCheckingWritable,
    hubSupported,
    reorder,
    hiddenRestore,
    syncableTargetsCount,
    orderMode,
  } = props;
  const canReorder = Boolean(writable && !loading && kit && profiles.length > 1);
  const busy = Boolean(
    hiddenRestore?.confirmRoleId ||
      hiddenRestore?.publish.isActive ||
      reorder.priority?.hasDraftChanges ||
      reorder.priority?.inlineOpen,
  );
  return (
    <View
      style={{
        flexDirection: compact ? "column" : "row",
        justifyContent: "space-between",
        alignItems: compact ? "stretch" : orderMode ? "flex-start" : "center",
        gap: 10,
      }}
    >
      <View style={{ flex: compact ? undefined : 1, gap: 4 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <Text style={{ fontSize: 20, lineHeight: 26, fontWeight: "600", color: colors.foreground }}>
            {t("roles.title")}
          </Text>
          {revalidating && !loading && (
            <StatusIndicator text={t("common.syncingLatest")} tone="accent" quietText colors={colors} />
          )}
          {writable && isCheckingWritable && (
            <StatusIndicator text={t("common.checkingWriteAccess")} tone="neutral" quietText colors={colors} />
          )}
        </View>
        {orderMode && (
          <Text style={{ fontSize: 12, lineHeight: 18, color: colors.foregroundMuted }}>
            {t("roles.reorderHint")}
          </Text>
        )}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        {orderMode ? (
          !reorder.publish?.isActive && (
            <>
              <ActionButton
                label={t("common.cancel")}
                testActionLabel={t("roles.cancelReorderA11y")}
                variant="secondary"
                onPress={() => reorder.cancel()}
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
          <>
            {canReorder && (
              <ActionButton
                label={t("roles.reorderRoles")}
                testActionLabel={t("roles.reorderA11y")}
                variant="secondary"
                disabled={busy}
                onPress={reorder.enter}
                colors={colors}
              />
            )}
          </>
        )}
      </View>
    </View>
  );
}

function HiddenRolePublishProgress(props: {
  t: TranslateFn;
  hiddenRestore?: HiddenUpstreamController;
  colors: PluginTheme["colors"];
  compact: boolean;
  onReloadKit: () => Promise<boolean>;
}) {
  const { t, hiddenRestore, colors, compact, onReloadKit } = props;
  if (!hiddenRestore?.publish.isActive || hiddenRestore.activeKind !== "role") return null;
  return (
    <View ref={(view) => hiddenRestore.flow.ui.viewport.bar(roleProgress, view)}>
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
    </View>
  );
}

function RolesInitialPlaceholder(props: {
  t: TranslateFn;
  loading: boolean;
  loadError: string | null;
  colors: PluginTheme["colors"];
  onRetryLoad: () => void;
}) {
  const { t, loading, loadError, colors, onRetryLoad } = props;
  if (loading) {
    return (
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
    );
  }
  return (
    <InlineBanner
      tone="danger"
      title={t("roles.loadFailedTitle")}
      message={loadError ?? ""}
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
  );
}

/**
 * Stateless pure two-tier Agent Roles view (zero stateful hooks):
 * 1. Personal Agents
 * 2. Model Presets (shared base model configurations + 1-click toggle)
 */
export function RolesView({
  t,
  upstreamLocale,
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
  onOpenCreatePreset,
  onOpenCreatePersonalAgent,
  onOpenEditRole,
  onDuplicateRole,
  promptCopied = false,
  onOpenSharedPrompt,
  onCopySharedPrompt,
  onConnectPrivateRepo,
  trialLocale,
  trialLocaleBusy = false,
  onSwitchTrialLocale,
  onRetryLoad,
  onApplyRemoteUpdate,
  onDismissRemoteUpdate,
  onReloadKit,
}: RolesViewProps) {
  const orderMode = reorder.orderModeActive ?? Boolean(reorder.active && !reorder.priority);
  const publishActive = Boolean(reorder.publish?.isActive);
  const hiddenProfiles = kit?.disabledUpstreamProfiles ?? [];
  const toggleBusy = Boolean(
    loading ||
      hiddenRestore?.confirmRoleId ||
      reorder.active ||
      hiddenRestore?.publish.isRunning ||
      hiddenRestore?.publish.isActive,
  );
  const toggleProfileFn = hiddenRestore?.toggleProfile
    ? (prof: KitProfile, origin: KitItemOrigin | undefined, next: boolean) =>
        void hiddenRestore.toggleProfile(prof, origin, next)
    : undefined;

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
        <RolePublishProgress
          hiddenRestore={hiddenRestore}
          t={t}
          reorder={reorder}
          colors={colors}
          compact={compact}
          writable={writable}
          onReloadKit={onReloadKit}
        />
      ) : !kit && (loading || loadError) ? (
        <RolesInitialPlaceholder
          t={t}
          loading={loading}
          loadError={loadError}
          colors={colors}
          onRetryLoad={onRetryLoad}
        />
      ) : (
        <>
          <RolesHeader
            t={t}
            colors={colors}
            compact={compact}
            kit={kit}
            profiles={profiles}
            loading={loading}
            revalidating={revalidating}
            writable={writable}
            isCheckingWritable={isCheckingWritable}
            hubSupported={hubSupported}
            reorder={reorder}
            hiddenRestore={hiddenRestore}
            syncableTargetsCount={syncableTargetsCount}
            orderMode={orderMode}
          />

          {orderMode ? (
            <ProfileOrderList
              t={t}
              colors={colors}
              compact={compact}
              orderedProfiles={reorder.orderedProfiles}
              kit={kit}
              fleetCatalog={fleetCatalog}
              reorder={reorder}
            />
          ) : (
            <>
              <SharedPromptSection
                kit={kit}
                activeProfiles={profiles}
                writable={writable}
                busy={toggleBusy}
                copied={promptCopied}
                compact={compact}
                colors={colors}
                t={t}
                onOpenSharedPrompt={() => onOpenSharedPrompt?.()}
                onCopySharedPrompt={() => onCopySharedPrompt?.()}
              />

              <PersonalAgentsSection
                kit={kit}
                activeProfiles={profiles}
                hostModels={hostModels}
                writable={writable}
                busy={toggleBusy}
                compact={compact}
                colors={colors}
                t={t}
                onOpenCreatePersonalAgent={onOpenCreatePersonalAgent}
                onOpenEditRole={onOpenEditRole}
                onDuplicateRole={onDuplicateRole}
                onToggleProfile={toggleProfileFn}
                onImportProfile={
                  hiddenRestore?.importProfile
                    ? (prof) => void hiddenRestore.importProfile(prof)
                    : undefined
                }
              />

              <ModelPresetsSection
                onOpenCreatePreset={onOpenCreatePreset}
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
                onToggleProfile={toggleProfileFn}
              />

              <HiddenUpstreamRolesSection
                t={t}
                colors={colors}
                compact={compact}
                writable={writable}
                syncableTargetsCount={syncableTargetsCount}
                hiddenRestore={hiddenRestore}
                hiddenProfiles={hiddenProfiles}
                locked={toggleBusy}
              />
            </>
          )}
        </>
      )}

      <HiddenRolePublishProgress
        t={t}
        hiddenRestore={hiddenRestore}
        colors={colors}
        compact={compact}
        onReloadKit={onReloadKit}
      />
    </View>
  );
}
