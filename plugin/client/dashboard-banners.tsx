import { Text, View } from "react-native";
import type { DashboardPageProps } from "./dashboard-layout.tsx";
import { ActionButton, InlineBanner } from "./ui-primitives.tsx";
import type { Destination } from "./dashboard-transition.ts";

export function PendingNavigationBanner(page: DashboardPageProps & { pendingNav: Destination }) {
  const { pendingNav } = page;
  const {
    t,
    colors,
    setPendingNav,
    publishBusy,
    policy,
    fleet,
    toast,
    roleEditor,
    setRoleEditor,
    setRoleDirty,
    skillEditor,
    setSkillEditor,
    setSkillDirty,
    setMcpDirty,
    setPolicySettingsDirty,
  } = page.workspace;
  const { roleReorder, setUpstreamDirty, promptEditor, setPromptEditor, setPromptDirty } =
    page.kitData;
  const { closeDeviceDetail, transition } = page.commands;
  const { flow } = page.kitData.hiddenRestore;
  const leavingFlow = page.workspace.activeNav === "skills" && flow.count > 0;
  const loadingLatest = typeof pendingNav !== "string" && pendingNav.kind === "latest";
  return (
    <InlineBanner
      tone="warning"
      message={leavingFlow
        ? t(loadingLatest ? "flow.overwrite" : "flow.leave", { count: flow.count })
        : t("nav.dirtySwitchBanner")}
      colors={colors}
      actions={
        <>
          <ActionButton
            label={t(leavingFlow ? "flow.goBack" : "nav.stayHere")}
            variant="secondary"
            size="sm"
            onPress={transition.back}
            colors={colors}
          />
          <ActionButton
            label={t(leavingFlow ? "flow.discardLeave" : "nav.discardAndSwitch")}
            testActionLabel={t(leavingFlow ? "flow.discardLeave" : "nav.dirtySwitchConfirmA11y")}
            variant="primary"
            size="sm"
            disabled={publishBusy || policy.saving || flow.running}
            onPress={() => {
              if (fleet.publishInFlightRef.current || policy.saving || flow.running) {
                toast.error(t("nav.busySwitchError"));
                return;
              }
              const next = pendingNav;
              setPendingNav(null);
              if (leavingFlow && loadingLatest && (flow.conflict || !page.kitData.kitStore.remoteUpdateNotice)) {
                void flow.reload(page.overview.reloadKitFresh);
                return;
              }
              if (roleEditor.open) setRoleEditor({ open: false });
              setRoleDirty(false);
              if (promptEditor.open) setPromptEditor({ open: false });
              setPromptDirty(false);
              if (leavingFlow) flow.clear();
              if (roleReorder.orderModeActive) roleReorder.cancel();
              if (skillEditor.open) setSkillEditor({ open: false, originalName: null });
              setSkillDirty(false);
              if (fleet.managedHost) {
                fleet.clearAllHostOverrides(fleet.managedHost.serverId);
                closeDeviceDetail();
              }
              if (fleet.addHostOpen) fleet.closeAddHostModal();
              setMcpDirty(false);
              setUpstreamDirty(false);
              setPolicySettingsDirty(false);
              transition.perform(next);
            }}
            colors={colors}
          />
        </>
      }
    />
  );
}

export function WelcomeSetupCard(page: DashboardPageProps) {
  const { compact, colors, t, policy, setHighlightRepo } = page.workspace;
  const { trialSaving } = page.kitData;
  const { requestNavSwitch, startReadOnlyTrial } = page.commands;
  return (
    <View
      style={{
        padding: compact ? 14 : 20,
        borderRadius: 12,
        backgroundColor: colors.surface1,
        borderWidth: 1,
        borderColor: colors.accent,
        gap: 14,
      }}
    >
      <View style={{ gap: 6 }}>
        <Text
          style={{
            fontSize: 18,
            lineHeight: 24,
            fontWeight: "700",
            color: colors.foreground,
          }}
        >
          {t("onboarding.welcomeTitle")}
        </Text>
        <Text style={{ fontSize: 13, lineHeight: 20, color: colors.foregroundMuted }}>
          {t("onboarding.welcomeSubtitle")}
        </Text>
      </View>

      <View
        style={{
          borderRadius: 8,
          backgroundColor: colors.surface0,
          borderWidth: 1,
          borderColor: colors.border,
          padding: 12,
          gap: 6,
        }}
      >
        <Text style={{ fontSize: 12, fontWeight: "600", color: colors.foreground }}>
          {t("onboarding.setupPrivateRepoTitle")}
        </Text>
        <Text style={{ fontSize: 12, lineHeight: 18, color: colors.foregroundMuted }}>
          {t("onboarding.setupPrivateRepoHint")}
        </Text>
      </View>

      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
        <ActionButton
          label={t("onboarding.connectPrivateRepo")}
          testActionLabel={t("onboarding.connectPrivateRepoA11y")}
          variant="primary"
          disabled={trialSaving || policy.saving}
          onPress={() => {
            setHighlightRepo(true);
            requestNavSwitch("settings");
          }}
          colors={colors}
        />
        <ActionButton
          label={trialSaving ? t("onboarding.tryUpstreamSaving") : t("onboarding.tryUpstreamAction")}
          testActionLabel={t("onboarding.tryUpstreamA11y")}
          variant="secondary"
          disabled={trialSaving || policy.saving}
          onPress={() => void startReadOnlyTrial()}
          colors={colors}
        />
      </View>
    </View>
  );
}
