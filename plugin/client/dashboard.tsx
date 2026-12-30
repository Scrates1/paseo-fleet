import type { PluginScreenProps } from "@getpaseo/plugin/client";
import {
  ScrollView,
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSection,
} from "@getpaseo/plugin/client/ui";
import { View } from "react-native";
import {
  createWorkspaceCommands,
  getWorkspaceOverview,
  useWorkspaceKit,
  useWorkspaceNavigationEffects,
  useWorkspacePolling,
  useWorkspaceState,
} from "./dashboard-controller.ts";
import { renderWorkspacePages } from "./dashboard-layout.tsx";
import { AnchorPromptModal } from "./host-modals.tsx";
import type { KitProfile } from "./kit-model.ts";
import { WorkspaceCompactBar, type WorkspaceNav, WorkspaceNavRail } from "./workspace-nav-rail.tsx";

export type { WorkspaceNav };

export interface FlowReturn {
  nav: "skills";
  skillName: string;
  modeId: string;
  stageId: string;
  sourceEpoch: number;
}

export type RoleEditorState =
  | { open: false }
  | { open: true; mode: "edit"; roleId: string; returnTo?: FlowReturn }
  | { open: true; mode: "create"; intent: "personal" | "preset"; instanceKey: string; initialDraft?: Partial<KitProfile> };

export type SkillEditorState =
  | { open: false; originalName: null }
  | { open: true; originalName: string }
  | {
      open: true;
      originalName: null;
      instanceKey: string;
      initialDraft?: { name: string; skillMd: string };
    };

export interface PromptEditorState {
  open: boolean;
}

export function Dashboard(props?: Partial<PluginScreenProps>) {
  const workspace = useWorkspaceState(props);
  const { policy, colors, t, fleet, compact, activeNav, rpc, canvasWidth, setCanvasWidth } = workspace;

  const kitData = useWorkspaceKit(workspace);
  const { readyValues, kitStore } = kitData;

  useWorkspaceNavigationEffects(props, workspace, kitData);

  useWorkspacePolling(workspace, kitData);

  if (policy.status === "loading" && !readyValues) {
    return (
      <ScrollView
        style={{ flex: 1, backgroundColor: colors.surface0 }}
        contentContainerStyle={{ padding: 24 }}
      >
        <SettingsSection title={t("surface.workspaceName")}>
          <SettingsCard>
            <SettingsRow label={t("surface.loadingWorkspace")} />
          </SettingsCard>
        </SettingsSection>
      </ScrollView>
    );
  }

  if (policy.status !== "ready" && !readyValues) {
    return (
      <ScrollView
        style={{ flex: 1, backgroundColor: colors.surface0 }}
        contentContainerStyle={{ padding: 24 }}
      >
        <SettingsSection title={t("surface.workspaceName")}>
          <SettingsCard>
            <SettingsAction
              label={t("surface.policyUnavailable")}
              error={"error" in policy ? policy.error : undefined}
              actionLabel={t("common.reload")}
              onPress={() => void policy.reload()}
            />
          </SettingsCard>
        </SettingsSection>
      </ScrollView>
    );
  }

  const commands = createWorkspaceCommands(kitData, workspace);
  const { anyBusy, requestNavSwitch, syncableTargets, batchPushUrgent, backgroundSyncing } = commands;

  const overview = getWorkspaceOverview(workspace, kitData, commands);
  const { navItems, fleetHealthSummary, isFullHeightDetail, standaloneAnchorPrompt } = overview;

  const pages = renderWorkspacePages({ workspace, kitData, commands, overview });
  const { pendingNavBanner, fullHeightDetailView, mainContent } = pages;

  const triggerRefreshAll = () =>
    void fleet.refreshAllNow(() =>
      kitStore.refreshKit({ manual: false, forceRefresh: true, forceOverwrite: false }),
    );

  return (
    <View style={{ flex: 1, backgroundColor: colors.surface0 }}>
      {compact ? (
        <View style={{ flex: 1 }}>
          <WorkspaceCompactBar
            t={t}
            activeNav={activeNav}
            navItems={navItems}
            fleetHealthSummary={fleetHealthSummary}
            anyBusy={anyBusy}
            refreshing={fleet.refreshing}
            rpc={rpc}
            colors={colors}
            onSelectNav={requestNavSwitch}
            onRefreshAll={triggerRefreshAll}
          />
          {pendingNavBanner && <View style={{ padding: 14 }}>{pendingNavBanner}</View>}
          {isFullHeightDetail ? fullHeightDetailView : (
            <ScrollView
              key={activeNav}
              {...kitData.hiddenRestore.flow.ui.viewport.bind(activeNav)}
              style={{ flex: 1, backgroundColor: colors.surface0 }}
              contentContainerStyle={{ padding: 14, gap: 14 }}
            >
              {mainContent}
            </ScrollView>
          )}
        </View>
      ) : (
        <View style={{ flex: 1, flexDirection: "row" }}>
          <WorkspaceNavRail
            t={t}
            activeNav={activeNav}
            navItems={navItems}
            fleetHealthSummary={fleetHealthSummary}
            syncableTargetsCount={syncableTargets.length}
            batchPushUrgent={batchPushUrgent}
            backgroundSyncing={backgroundSyncing}
            anyBusy={anyBusy}
            refreshing={fleet.refreshing}
            rpc={rpc}
            colors={colors}
            onSelectNav={requestNavSwitch}
            onRefreshAll={triggerRefreshAll}
            onBatchPush={() => void fleet.runBatchPush(syncableTargets)}
          />
          <View
            style={{ flex: 1, minWidth: 0, backgroundColor: colors.surface0 }}
            onLayout={(e) => {
              const w = Math.round(e?.nativeEvent?.layout?.width ?? 0);
              if (w > 0 && Math.abs(w - canvasWidth) >= 8) {
                setCanvasWidth(w);
              }
            }}
          >
            {pendingNavBanner && <View style={{ paddingHorizontal: 28, paddingTop: 12 }}>{pendingNavBanner}</View>}
            {isFullHeightDetail ? fullHeightDetailView : (
              <ScrollView
                key={activeNav}
                {...kitData.hiddenRestore.flow.ui.viewport.bind(activeNav)}
                style={{ flex: 1, backgroundColor: colors.surface0 }}
                contentContainerStyle={{
                  paddingHorizontal: 28,
                  paddingVertical: 22,
                  maxWidth: 1280,
                  width: "100%",
                  gap: 14,
                }}
              >
                {mainContent}
              </ScrollView>
            )}
          </View>
        </View>
      )}

      <AnchorPromptModal
        t={t}
        anchorPrompt={standaloneAnchorPrompt}
        busy={
          Boolean(standaloneAnchorPrompt && fleet.busyMap[standaloneAnchorPrompt.serverId]) ||
          fleet.batchBusy
        }
        onConfirm={fleet.confirmAnchorTarget}
        onCancel={fleet.cancelAnchorTarget}
      />
    </View>
  );
}
