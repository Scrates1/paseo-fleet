import type { PluginTheme } from "@getpaseo/plugin";
import { ActivityIndicator, Text, View } from "react-native";
import type { HubKitGetOutput } from "../shared/contracts.ts";
import type { Rpc } from "../shared/remote-ops.ts";
import type { FlowReturn } from "./dashboard.tsx";
import { DetailPageLayout } from "./detail-page-layout.tsx";
import type { HostViewModel, HubSourceInfo } from "./fleet-model.ts";
import type { UpstreamLocale } from "./i18n.ts";
import type { HostCatalogProps } from "./model-catalog-hints.tsx";
import type { ModelRefreshSummary } from "./fleet-controller-model.ts";
import type { KitProfile } from "./kit-model.ts";
import type { HostPushExecutor } from "./kit-publish-runner.ts";
import { PublishProgressPanel } from "./publish-progress-panel.tsx";
import { RoleReadOnlyBanner, RoleResetBanner } from "./role-edit-banners.tsx";
import {
  createRoleCommands,
  getRoleSaveOptions,
  useRoleDetails,
  useRoleDraft,
  useRoleHostDrafts,
  useRoleNavigation,
} from "./role-edit-controller.ts";
import { renderRoleSections } from "./role-edit-layout.tsx";
import { ActionButton, InlineBanner } from "./ui-primitives.tsx";

export interface RoleEditViewProps extends Pick<HostCatalogProps, "fleetCatalog" | "onRefreshHostModels"> {
  open?: boolean;
  intent?: "personal" | "preset";
  returnTo?: FlowReturn;
  stageName?: string;
  usageCount?: number;
  onSaved?: () => void;
  roleId: string | null; // null = create new role
  initialDraft?: Partial<KitProfile> | null;
  kit: HubKitGetOutput | null;
  writable: boolean;
  isCheckingWritable: boolean;
  hubAutoPush?: boolean;
  hostModels: readonly HostViewModel[];
  onRefreshFleetModels?: (provider: string) => Promise<ModelRefreshSummary>;
  rpc: Rpc;
  compact: boolean;
  canvasWidth?: number;
  colors: PluginTheme["colors"];
  closeHandlerRef: { current: (() => void) | null };
  onClose: () => void;
  onSwitchRole?: (nextRoleId: string) => void;
  onDuplicateRole?: (role: KitProfile) => void;
  onConnectPrivateRepo?: () => void;
  onOpenDeviceManage?: (serverId: string) => void;
  trialLocale?: UpstreamLocale;
  trialLocaleBusy?: boolean;
  onSwitchTrialLocale?: (nextLocale: UpstreamLocale) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onPublishBusyChange: (busy: boolean) => void;
  onGitPublished: (kit: HubKitGetOutput, hubSource: HubSourceInfo) => void;
  onPushHost: HostPushExecutor;
  onClearHostRoleOverride: (serverId: string, roleId: string) => void;
  onReloadKit: () => Promise<boolean>;
  toast: { show: (message: string) => void; error: (message: string) => void };
}

export type PendingLeaveAction =
  | { kind: "close" }
  | { kind: "switch"; roleId: string; roleName: string }
  | { kind: "duplicate"; role: KitProfile }
  | { kind: "device"; serverId: string };

export type RoleConfirmAction = null | "delete" | "hide" | "reset";

/**
 * Full-canvas Role Editor built on DetailPageLayout + useKitPublishController + RoleHostsSection.
 * Uses delta-first Copy-on-Write payloads (upsertedProfiles/deletedProfiles/resetProfiles/disabledUpstreamProfiles)
 * so editing or overriding one role NEVER materializes untouched upstream roles.
 */
export function RoleEditBody(props: RoleEditViewProps) {
  const {
    kit,
    colors,
    onClose,
    compact,
    onReloadKit,
    writable,
    isCheckingWritable,
    onSwitchTrialLocale,
    onConnectPrivateRepo,
    trialLocaleBusy = false,
  } = props;
  const draft = useRoleDraft(props);
  const {
    publish,
    isCreate,
    t,
    existingRole,
    trialLocaleOptions,
    effectiveTrialLocale,
    confirmAction,
    setConfirmAction,
    formError,
  } = draft;

  const hosts = useRoleHostDrafts(draft, props);

  const navigation = useRoleNavigation(props, draft, hosts);
  const { requestClose } = navigation;

  const details = useRoleDetails(draft, props);
  const { isTrialMode, resolvedReadOnlyMsg, upstreamLabel, syncableHosts } = details;

  const commands = createRoleCommands({ props, draft, navigation, details, hosts });
  const { handleCopyRoleBackup, executeResetToUpstream } = commands;

  // P0-1 & P0-2: Never destroy active PublishProgressPanel mid-delete, and show loading if kit hasn't arrived yet.
  if (!publish.isActive && !isCreate && (!kit || !existingRole)) {
    return renderUnavailableRole(props, draft);
  }

  const options = getRoleSaveOptions(draft, navigation, props, details);
  const { pageTitle, contentMaxWidth, hasHostsSection, useTwoCol } = options;

  const sections = renderRoleSections({ draft, props, details, navigation, options, hosts, commands });
  const {
    titleAccessory,
    headerRight,
    topBanner,
    footer,
    provenanceBanner,
    nameAndDefaultFields,
    descriptionAndAdvancedFields,
    hostsSection,
  } = sections;

  return (
    <DetailPageLayout
      backLabel={t(props.returnTo ? "flow.back" : "roleEdit.backLabelArrow")}
      backTestLabel={t(props.returnTo ? "flow.back" : "roleEdit.backLabelA11y")}
      backDisabled={publish.isGitSaving}
      onBack={requestClose}
      title={pageTitle}
      titleAccessory={titleAccessory}
      headerRight={headerRight}
      headerExtra={props.returnTo && (
        <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>
          {t("flow.trail", { skill: props.returnTo.skillName, node: props.stageName ?? props.returnTo.stageId })}
        </Text>
      )}
      topBanner={topBanner}
      footer={footer}
      maxWidth={contentMaxWidth}
      compact={compact}
      colors={colors}
    >
      {publish.isActive ? (
        <View style={{ width: "100%", maxWidth: 780 }}>
          <PublishProgressPanel
            state={publish.state}
            colors={colors}
            compact={compact}
            onRetryAllFailed={() => void publish.retryFailed()}
            onRetryHostWithAnchor={(sid) => void publish.retryFailed(sid, true)}
            onRetryGit={() => void publish.retryGit()}
            onCopyBackup={handleCopyRoleBackup}
            onReloadRemote={() => {
              void onReloadKit().then((ok) => {
                if (ok) {
                  publish.reset();
                  onClose();
                }
              });
            }}
            onBackToEdit={
              !publish.state.withGit || publish.state.gitStatus === "error"
                ? () => publish.reset()
                : undefined
            }
            onDoneClose={onClose}
            doneButtonLabel={t(props.returnTo ? "flow.back" : "roles.backToRolesDone")}
          />
        </View>
      ) : (
        <>
          {/* Direct Read-Only Trial Banner */}
          {!writable && !isCheckingWritable && isTrialMode && kit && (
            <RoleReadOnlyBanner
              {...{
                t,
                hasHostsSection,
                kit,
                colors,
                onSwitchTrialLocale,
                onConnectPrivateRepo,
                trialLocaleOptions,
                effectiveTrialLocale,
                trialLocaleBusy,
              }}
            />
          )}

          {!writable && !isCheckingWritable && !isTrialMode && resolvedReadOnlyMsg && (
            <InlineBanner
              tone="warning"
              message={
                hasHostsSection
                  ? t("roleEdit.readOnlyHostsStillEditable", { reason: resolvedReadOnlyMsg })
                  : resolvedReadOnlyMsg
              }
              colors={colors}
            />
          )}

          {props.returnTo && existingRole && (
            <InlineBanner
              tone="accent"
              message={t("flow.impact", { name: existingRole.name, count: props.usageCount ?? 0 })}
              colors={colors}
            />
          )}
          {provenanceBanner}

          {confirmAction === "reset" && existingRole && (
            <RoleResetBanner
              {...{
                t,
                upstreamLabel,
                colors,
                handleCopyRoleBackup,
                setConfirmAction,
                syncableHosts,
                executeResetToUpstream,
              }}
            />
          )}

          {useTwoCol ? (
            <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 24 }}>
              <View style={{ flex: 11, minWidth: 0, gap: 16 }}>
                {nameAndDefaultFields}
                {descriptionAndAdvancedFields}
              </View>
              <View style={{ flex: 9, minWidth: 0, gap: 14 }}>{hostsSection}</View>
            </View>
          ) : (
            <View style={{ gap: 16 }}>
              {nameAndDefaultFields}
              {hostsSection}
              {descriptionAndAdvancedFields}
            </View>
          )}

          {formError && (
            <Text style={{ fontSize: 12, lineHeight: 18, color: colors.statusDanger }}>{formError}</Text>
          )}
        </>
      )}
    </DetailPageLayout>
  );
}

function renderUnavailableRole(props: RoleEditViewProps, draft: ReturnType<typeof useRoleDraft>) {
  const { kit, colors, onClose, compact } = props;
  const { t, existingRole } = draft;
  if (!kit) {
    return (
      <View
        style={{
          flex: 1,
          backgroundColor: colors.surface0,
          padding: 28,
          alignItems: "center",
          justifyContent: "center",
          gap: 10,
        }}
      >
        <ActivityIndicator size="small" color={colors.accent} />
        <Text style={{ fontSize: 13, color: colors.foregroundMuted }}>
          {t("roleEdit.loadingRoleConfig")}
        </Text>
      </View>
    );
  }

  if (!existingRole) {
    return (
      <DetailPageLayout
        backLabel={t(props.returnTo ? "flow.back" : "roleEdit.backLabelArrow")}
        backTestLabel={t(props.returnTo ? "flow.back" : "roleEdit.backLabelA11y")}
        onBack={onClose}
        title={t("roles.title")}
        compact={compact}
        colors={colors}
      >
        <InlineBanner
          tone="neutral"
          title={t("roleEdit.missingRoleTitle")}
          message={t("roleEdit.missingRoleBody")}
          colors={colors}
          actions={
            <ActionButton
              label={t("roles.backToRolesDone")}
              variant="primary"
              size="sm"
              onPress={onClose}
              colors={colors}
            />
          }
        />
      </DetailPageLayout>
    );
  }
  return null;
}
