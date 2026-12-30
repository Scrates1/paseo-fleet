import { View } from "react-native";
import { PendingNavigationBanner, WelcomeSetupCard } from "./dashboard-banners.tsx";
import type {
  createWorkspaceCommands,
  getWorkspaceOverview,
  useWorkspaceKit,
  useWorkspaceState,
} from "./dashboard-controller.ts";
import {
  DashboardDeviceDetail,
  DashboardRoleDetail,
  DashboardSkillDetail,
} from "./dashboard-details.tsx";
import {
  DashboardDevices,
  DashboardRoles,
  DashboardSettings,
  DashboardSkills,
} from "./dashboard-tabs.tsx";
import { KitInitCard } from "./kit-init-card.tsx";
import { ActionButton, InlineBanner } from "./ui-primitives.tsx";

export interface DashboardPageProps {
  workspace: ReturnType<typeof useWorkspaceState>;
  kitData: ReturnType<typeof useWorkspaceKit>;
  commands: ReturnType<typeof createWorkspaceCommands>;
  overview: ReturnType<typeof getWorkspaceOverview>;
}

function renderDashboardDetail(page: DashboardPageProps) {
  const { roleEditor } = page.workspace;
  const { isSkillDetailOpen, isDeviceDetailOpen, managedModel } = page.overview;
  return roleEditor.open ? (
    <DashboardRoleDetail {...page} roleEditor={roleEditor} />
  ) : isSkillDetailOpen ? (
    <DashboardSkillDetail {...page} />
  ) : isDeviceDetailOpen && managedModel ? (
    <DashboardDeviceDetail {...page} managedModel={managedModel} />
  ) : null;
}

export function renderWorkspacePages(page: DashboardPageProps) {
  const { t, colors, publishBusy, compact, setHighlightRepo, activeNav } = page.workspace;
  const { repoConfigured, kitStore, kitInitDraft } = page.kitData;
  const { requestNavSwitch, fleetObsSettled, attentionCount } = page.commands;
  const { isRoleDetailOpen, isSkillDetailOpen, isDeviceDetailOpen } = page.overview;
  const pendingNavBanner = renderPendingBanner(page);

  // Stage A suppresses empty Roles/Skills list below the Welcome Setup Card when no kit data exists.
  // Stage B suppresses empty Roles/Skills list below the Initialize Repository Card.
  const suppressEmptyRolesSkills =
    (!repoConfigured && !kitStore.kit) || (repoConfigured && kitStore.needsInit);

  const welcomeSetupCard = <WelcomeSetupCard {...page} />;

  const mainContent = (
    <View style={{ gap: 14 }}>

      {/* Stage A: Welcome Setup Card on roles / skills / devices tabs */}
      {!repoConfigured && activeNav !== "settings" && welcomeSetupCard}

      {/* Stage B: Unified Initialize Repository Card on roles / skills; compact banner on devices */}
      {repoConfigured && kitStore.needsInit && (activeNav === "roles" || activeNav === "skills") && (
        <KitInitCard
          t={t}
          initKind={kitStore.initKind}
          initBusy={kitStore.initBusy}
          initError={kitStore.initError}
          initErrorCode={kitStore.initErrorCode}
          disabled={publishBusy}
          draft={kitInitDraft}
          compact={compact}
          colors={colors}
          onInitRepo={(opts) => kitStore.initKitRepo(opts)}
        />
      )}

      {repoConfigured && kitStore.needsInit && activeNav === "devices" && (
        <InlineBanner
          tone="accent"
          title={
            kitStore.initKind === "empty_repo"
              ? t("onboarding.emptyRepoReadyTitle")
              : t("onboarding.missingKitReadyTitle")
          }
          message={t("onboarding.initCompactBanner")}
          colors={colors}
          actions={
            <ActionButton
              label={t("onboarding.initOpenSettingsAction")}
              variant="primary"
              size="sm"
              onPress={() => {
                setHighlightRepo(true);
                requestNavSwitch("settings");
              }}
              colors={colors}
            />
          }
        />
      )}

      {repoConfigured && activeNav !== "devices" && fleetObsSettled && attentionCount > 0 && (
        <InlineBanner
          tone="warning"
          message={t("surface.attentionBanner", { count: attentionCount })}
          colors={colors}
          actions={
            <ActionButton
              label={t("surface.handleAttentionAction")}
              testActionLabel={t("surface.handleAttentionA11y")}
              variant="secondary"
              size="sm"
              onPress={() => requestNavSwitch("devices")}
              colors={colors}
            />
          }
        />
      )}

      {activeNav === "roles" && !isRoleDetailOpen && !suppressEmptyRolesSkills && (
        <DashboardRoles {...page} />
      )}

      {activeNav === "skills" && !isSkillDetailOpen && !suppressEmptyRolesSkills && (
        <DashboardSkills {...page} />
      )}

      {activeNav === "devices" && !isDeviceDetailOpen && <DashboardDevices {...page} />}

      {activeNav === "settings" && <DashboardSettings {...page} />}
    </View>
  );

  const fullHeightDetailView = renderDashboardDetail(page);
  return { pendingNavBanner, fullHeightDetailView, mainContent };
}

function renderPendingBanner(page: DashboardPageProps) {
  const { activeNav, t, colors, pendingNav } = page.workspace;
  const { kitStore } = page.kitData;
  const { isRoleDetailOpen, isSkillDetailOpen } = page.overview;
  const { flow } = page.kitData.hiddenRestore;
  const source = flow.ui.source;
  const inFlow = source && activeNav === "skills" && !isRoleDetailOpen && !isSkillDetailOpen &&
    flow.ui.expanded[source.skillName] && (
      !kitStore.kit?.disabledUpstreamSkills?.some((item) => item.name === source.skillName) ||
      page.kitData.hiddenRestore.skillsExpanded
    );
  return pendingNav ? (
    <PendingNavigationBanner {...page} pendingNav={pendingNav} />
  ) : source && flow.failed && (!inFlow || flow.ui.offscreen) ? (
    <InlineBanner
      tone="danger" colors={colors} message={t("flow.offscreen", { skill: source.skillName })}
      actions={<ActionButton colors={colors} label={t("flow.review")} size="sm"
        onPress={() => page.commands.transition.request({ kind: "review" })} />}
    />
  ) : null;
}
