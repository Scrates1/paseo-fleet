import type { PluginTheme } from "@getpaseo/plugin";
import { Text, View } from "react-native";
import type { HubKitGetOutput, KitPublishErrorCode } from "../shared/contracts.ts";
import type { Rpc } from "../shared/remote-ops.ts";
import type { EnrollmentPolicy } from "../shared/settings.ts";
import type { HostViewModel, HubSourceInfo } from "./fleet-model.ts";
import type { KitInitDraftState } from "./kit-init-card.tsx";
import type { HostPushExecutor } from "./kit-publish-runner.ts";
import type { InitKitRepoOptions } from "./kit-store.ts";
import { PluginUpdateSettingsCard, PluginVersionAboutCard } from "./plugin-update-banner.tsx";
import {
  createSettingsRepositoryActions,
  createUpstreamActions,
  useSettingsCardModel,
  useSettingsDirtyState,
  useSettingsDraftState,
} from "./settings-controller.ts";
import { renderSettingsCards } from "./settings-layout.tsx";
import { ActionButton, HairlineList, InlineBanner } from "./ui-primitives.tsx";

export interface SettingsViewProps {
  kit: HubKitGetOutput | null;
  loading: boolean;
  loadError: string | null;
  writable: boolean;
  isCheckingWritable: boolean;
  revalidating: boolean;
  needsInit?: boolean;
  initKind?: "empty_repo" | "missing_kit" | null;
  initBusy?: boolean;
  initError?: string | null;
  initErrorCode?: KitPublishErrorCode | null;
  initDraft?: KitInitDraftState;
  highlightRepo?: boolean;
  hostModels: readonly HostViewModel[];
  sourceEpoch: number;
  rpc: Rpc;
  compact: boolean;
  colors: PluginTheme["colors"];
  onMcpDirtyChange: (dirty: boolean) => void;
  onUpstreamDirtyChange?: (dirty: boolean) => void;
  onPolicyDirtyChange: (dirty: boolean) => void;
  onPublishBusyChange: (busy: boolean) => void;
  onGitPublished: (kit: HubKitGetOutput, hubSource: HubSourceInfo) => void;
  onPushHost: HostPushExecutor;
  onTestAndRefreshGit: () => void;
  onInitRepo?: (options?: InitKitRepoOptions) => void | Promise<unknown>;
  onReloadKit: () => Promise<boolean>;
  onPolicySaved: (saved: EnrollmentPolicy) => void;
  onNavigateTab?: (tab: "roles" | "skills" | "devices") => void;
  onOpenSharedPrompt?: () => void;
  toast: { show: (message: string) => void; error: (message: string) => void };
}

/**
 * Unified Sync Settings workspace view.
 * Uses cohesive HairlineList cards across MCP tools, auto-sync policy, Git source,
 * Stage A/B onboarding (Quick-Try + KitInitCard), and Upstream Inheritance management.
 */
export function SettingsView(props: SettingsViewProps) {
  const { compact, colors, needsInit = false, onNavigateTab, kit, rpc, toast } = props;
  const draft = useSettingsDraftState(props);
  const { t, postConnectBanner, setPostConnectBanner, policy } = draft;

  const dirty = useSettingsDirtyState(draft, props);

  const repoActions = createSettingsRepositoryActions(draft, props, dirty);

  const upstreamActions = createUpstreamActions(props, draft, dirty);

  const model = useSettingsCardModel(draft, props);
  const { savedRepoConfigured, policyReady, prioritizeRepoSection, rowPadH, activeDraft } = model;

  const cards = renderSettingsCards({ draft, props, model, dirty, repoActions, upstreamActions });
  const { mcpCard, repoCard, policySaveBanner, upstreamCard, autoSyncCard } = cards;

  return (
    <View style={{ gap: 16, width: "100%", maxWidth: compact ? undefined : 920 }}>
      <Text
        style={{
          fontSize: 20,
          lineHeight: 26,
          fontWeight: "600",
          color: colors.foreground,
        }}
      >
        {t("settings.title")}
      </Text>

      {postConnectBanner && savedRepoConfigured && !needsInit && (
        <InlineBanner
          tone="success"
          title={
            postConnectBanner === "trial"
              ? t("onboarding.postTrialTitle")
              : t("onboarding.postInitTitle")
          }
          message={
            postConnectBanner === "trial" ? t("onboarding.postTrialBody") : t("onboarding.postInitBody")
          }
          colors={colors}
          actions={
            <>
              {onNavigateTab && (
                <>
                  <ActionButton
                    label={
                      kit?.profiles && kit.profiles.length > 0
                        ? t("onboarding.viewRolesCount", { count: kit.profiles.length })
                        : t("onboarding.viewRoles")
                    }
                    variant="primary"
                    size="sm"
                    onPress={() => {
                      setPostConnectBanner(null);
                      onNavigateTab("roles");
                    }}
                    colors={colors}
                  />
                  <ActionButton
                    label={t("onboarding.syncDevicesAction")}
                    variant="secondary"
                    size="sm"
                    onPress={() => {
                      setPostConnectBanner(null);
                      onNavigateTab("devices");
                    }}
                    colors={colors}
                  />
                </>
              )}
              <ActionButton
                label={t("common.ignore")}
                variant="ghost"
                size="sm"
                onPress={() => setPostConnectBanner(null)}
                colors={colors}
              />
            </>
          }
        />
      )}

      {policyReady && !prioritizeRepoSection && (
        <PluginUpdateSettingsCard rpc={rpc} compact={compact} colors={colors} toast={toast} />
      )}

      {policyReady && !prioritizeRepoSection && mcpCard}

      {/* Policy loading / error / invalid fallbacks */}
      {policy.state.status === "loading" ? (
        <HairlineList title={t("settings.loadingSectionTitle")} colors={colors}>
          <View style={{ paddingHorizontal: rowPadH, paddingVertical: 14 }}>
            <Text style={{ fontSize: 13, color: colors.foregroundMuted }}>
              {t("settings.loadingPolicy")}
            </Text>
          </View>
        </HairlineList>
      ) : policy.state.status === "error" ? (
        <InlineBanner
          tone="danger"
          title={t("settings.loadPolicyFailed")}
          message={policy.state.error}
          colors={colors}
          actions={
            <ActionButton
              label={t("common.reload")}
              variant="primary"
              size="sm"
              onPress={() => void policy.state.reload()}
              colors={colors}
            />
          }
        />
      ) : policy.state.status === "invalid" ? (
        <InlineBanner
          tone="warning"
          title={t("settings.invalidPolicyTitle")}
          message={policy.state.error}
          colors={colors}
          actions={
            <>
              <ActionButton
                label={t("settings.resetToDefault")}
                variant="primary"
                size="sm"
                disabled={policy.state.saving}
                onPress={() => void policy.state.reset()}
                colors={colors}
              />
              <ActionButton
                label={t("common.reload")}
                variant="secondary"
                size="sm"
                disabled={policy.state.saving}
                onPress={() => void policy.state.reload()}
                colors={colors}
              />
            </>
          }
        />
      ) : activeDraft ? (
        prioritizeRepoSection ? (
          <>
            {repoCard}
            {policySaveBanner}
            {upstreamCard}
            {autoSyncCard}
            {mcpCard}
            <PluginUpdateSettingsCard rpc={rpc} compact={compact} colors={colors} toast={toast} />
          </>
        ) : (
          <>
            {autoSyncCard}
            {repoCard}
            {policySaveBanner}
            {upstreamCard}
          </>
        )
      ) : null}

      <PluginVersionAboutCard rpc={rpc} compact={compact} colors={colors} toast={toast} />
    </View>
  );
}
