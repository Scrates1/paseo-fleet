import React, { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { TextInput } from "@getpaseo/plugin/client/ui";
import {
  sanitizeCommitMessage,
  type HubKitGetOutput,
  type KitPublishErrorCode,
} from "../shared/contracts.ts";
import {
  DEFAULT_UPSTREAM_BRANCH,
  DEFAULT_UPSTREAM_REPOSITORY,
  GIT_BRANCH_INVALID_RE,
  isRepositoryConfigured,
  validateExtendsRepositoryUrl,
  type EnrollmentPolicy,
} from "../shared/settings.ts";
import type { Rpc } from "../shared/remote-ops.ts";
import {
  formatLocalTime,
  shortRepo,
  shortSha,
  type HostViewModel,
  type HubSourceInfo,
} from "./fleet-model.ts";
import {
  resolveReadOnlyMessage,
  resolveUpstreamWarningMessage,
  useFleetTranslation,
  type UpstreamLocale,
} from "./i18n.ts";
import { KitInitCard, useKitInitDraft, type KitInitDraftState } from "./kit-init-card.tsx";
import type {
  HostPushExecutor,
  KitPublishInputDraft,
  PushTargetSpec,
} from "./kit-publish-runner.ts";
import type { InitKitRepoOptions } from "./kit-store.ts";
import { PublishProgressPanel } from "./publish-progress-panel.tsx";
import { PluginUpdateSettingsCard, PluginVersionAboutCard } from "./plugin-update-banner.tsx";
import { useKitPublishController } from "./use-kit-publish.ts";
import { usePolicyDraft } from "./use-policy-draft.ts";
import {
  ActionButton,
  CompactSwitch,
  HairlineList,
  InlineBanner,
  QuietTag,
  StatusIndicator,
} from "./ui-primitives.tsx";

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
  toast: { show: (message: string) => void; error: (message: string) => void };
}

/**
 * Unified Sync Settings workspace view.
 * Uses cohesive HairlineList cards across MCP tools, auto-sync policy, Git source,
 * Stage A/B onboarding (Quick-Try + KitInitCard), and Upstream Inheritance management.
 */
export function SettingsView({
  kit,
  loading,
  loadError,
  writable,
  isCheckingWritable,
  revalidating,
  needsInit = false,
  initKind = null,
  initBusy = false,
  initError = null,
  initErrorCode = null,
  initDraft: propInitDraft,
  highlightRepo = false,
  hostModels,
  sourceEpoch,
  rpc,
  compact,
  colors,
  onMcpDirtyChange,
  onUpstreamDirtyChange,
  onPolicyDirtyChange,
  onPublishBusyChange,
  onGitPublished,
  onPushHost,
  onTestAndRefreshGit,
  onInitRepo,
  onReloadKit,
  onPolicySaved,
  onNavigateTab,
  toast,
}: SettingsViewProps) {
  const { t, locale, upstreamLocale } = useFleetTranslation();
  const baselineMcp = kit?.enablePaseoTools ?? true;
  const [mcpDraft, setMcpDraft] = useState<boolean | null>(null);
  const [trialSaving, setTrialSaving] = useState(false);
  const [postConnectBanner, setPostConnectBanner] = useState<"init" | "trial" | null>(null);

  // Upstream Inheritance editing state
  const [upstreamLocaleDraft, setUpstreamLocaleDraft] = useState<UpstreamLocale | null>(null);
  const [switchFormOpen, setSwitchFormOpen] = useState(false);
  const [switchRepoInput, setSwitchRepoInput] = useState("");
  const [switchBranchInput, setSwitchBranchInput] = useState(DEFAULT_UPSTREAM_BRANCH);
  const [switchLocaleInput, setSwitchLocaleInput] = useState<UpstreamLocale>(upstreamLocale);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);

  const prevSourceEpochRef = useRef(sourceEpoch);

  const mcpPublish = useKitPublishController({
    rpc,
    onPublishBusyChange,
    onGitPublished,
    onPushHost,
    toast,
    t,
  });

  const upstreamPublish = useKitPublishController({
    rpc,
    onPublishBusyChange,
    onGitPublished,
    onPushHost,
    toast,
    t,
  });

  const policy = usePolicyDraft({
    onDirtyChange: onPolicyDirtyChange,
    onSaved: onPolicySaved,
    t,
  });

  const localInitDraft = useKitInitDraft(upstreamLocale);
  const initDraft = propInitDraft ?? localInitDraft;

  useEffect(() => {
    if (prevSourceEpochRef.current === sourceEpoch) return;
    prevSourceEpochRef.current = sourceEpoch;
    setMcpDraft(null);
    mcpPublish.reset();
    setUpstreamLocaleDraft(null);
    setSwitchFormOpen(false);
    setConfirmDisconnect(false);
    setSwitchError(null);
    upstreamPublish.reset();
  }, [sourceEpoch]);

  const effectiveMcp = mcpDraft !== null ? mcpDraft : baselineMcp;
  const mcpDirty = Boolean(kit && mcpDraft !== null && mcpDraft !== baselineMcp);
  const activeMcpDirty =
    mcpDirty && (mcpPublish.state.phase === "idle" || mcpPublish.state.phase === "error");

  const activeExtends = kit?.extends ?? null;
  const baselineUpstreamLocale: UpstreamLocale =
    activeExtends?.locale ?? kit?.upstream?.locale ?? "en";
  const effectiveUpstreamLocale = upstreamLocaleDraft ?? baselineUpstreamLocale;
  const upstreamLocaleDirty = Boolean(
    kit &&
      activeExtends &&
      upstreamLocaleDraft !== null &&
      upstreamLocaleDraft !== baselineUpstreamLocale,
  );
  const switchFormDirty = Boolean(
    switchFormOpen &&
      (switchRepoInput.trim() !== (activeExtends?.repository ?? "").trim() ||
        (switchBranchInput.trim() || DEFAULT_UPSTREAM_BRANCH) !==
          (activeExtends?.branch ?? DEFAULT_UPSTREAM_BRANCH) ||
        switchLocaleInput !== (activeExtends?.locale ?? upstreamLocale)),
  );
  const activeUpstreamDirty =
    (upstreamLocaleDirty || switchFormDirty) &&
    (upstreamPublish.state.phase === "idle" || upstreamPublish.state.phase === "error");

  useEffect(() => {
    onMcpDirtyChange(activeMcpDirty);
    return () => {
      onMcpDirtyChange(false);
    };
  }, [activeMcpDirty, onMcpDirtyChange]);

  useEffect(() => {
    onUpstreamDirtyChange?.(activeUpstreamDirty);
    return () => {
      onUpstreamDirtyChange?.(false);
    };
  }, [activeUpstreamDirty, onUpstreamDirtyChange]);

  const syncableHosts = useMemo(
    () =>
      hostModels.filter(
        (m) => !m.excluded && m.online && m.host.hasRealServerId && !m.hubPushPaused,
      ),
    [hostModels],
  );

  async function handleQuickTryUpstream() {
    if (policy.state.status !== "ready" || policy.state.saving || trialSaving) return;
    setTrialSaving(true);
    try {
      const nextPolicy: EnrollmentPolicy = {
        ...policy.state.values,
        repository: DEFAULT_UPSTREAM_REPOSITORY,
        branch: DEFAULT_UPSTREAM_BRANCH,
        locale: upstreamLocale,
      };
      const ok = await policy.state.save(nextPolicy, policy.state.revision);
      if (ok) {
        setPostConnectBanner("trial");
        toast.show(t("onboarding.tryUpstreamSuccess"));
        onPolicySaved(nextPolicy);
      } else {
        toast.error(t("onboarding.tryUpstreamFailed"));
      }
    } finally {
      setTrialSaving(false);
    }
  }

  async function handleInitRepoFromCard(opts?: InitKitRepoOptions) {
    if (!onInitRepo) return false;
    const res = await onInitRepo(opts);
    if (res !== false) {
      setPostConnectBanner("init");
    }
    return res;
  }

  async function saveMcpChange(withFleetPush: boolean) {
    if (!kit || !writable || !kit.baseRevision || !mcpDirty) return;
    const nextVal = effectiveMcp;
    // Delta-first publish: OMIT `profiles`!
    const publishInput: KitPublishInputDraft = {
      baseRevision: kit.baseRevision,
      enablePaseoTools: nextVal,
      upsertedSkills: [],
      deletedSkills: [],
      commitMessage: sanitizeCommitMessage(
        `chore(kit): ${nextVal ? "enable" : "disable"} paseo mcp tools`,
      ),
    };
    const targets: PushTargetSpec[] = withFleetPush
      ? syncableHosts.map((m) => ({ serverId: m.host.serverId, label: m.host.label }))
      : [];
    const stateLabel = nextVal ? t("common.enabled") : t("common.disabled");

    await mcpPublish.run({
      publishInput,
      targets,
      successToast:
        targets.length > 0
          ? t("settings.mcpSavedAndSynced", { state: stateLabel, count: targets.length })
          : t("settings.mcpSavedOnly"),
      retrySuccessToast: t("settings.mcpRetrySuccess"),
      onAllSucceeded: () => {
        setMcpDraft(null);
        mcpPublish.reset();
      },
    });
  }

  async function publishUpstreamExtends(
    nextExtends: { repository: string; branch: string; locale: UpstreamLocale } | null,
    withFleetPush: boolean,
    opts?: { materializeOnDisconnect?: boolean; commitMessage?: string; successToast?: string },
  ) {
    if (!kit || !writable || !kit.baseRevision || mcpPublish.isRunning || upstreamPublish.isRunning) {
      return;
    }
    // Delta-first publish: OMIT `profiles`!
    const publishInput: KitPublishInputDraft = {
      baseRevision: kit.baseRevision,
      enablePaseoTools: kit.enablePaseoTools,
      extends: nextExtends,
      ...(opts?.materializeOnDisconnect !== undefined
        ? { materializeOnDisconnect: opts.materializeOnDisconnect }
        : {}),
      upsertedSkills: [],
      deletedSkills: [],
      commitMessage: sanitizeCommitMessage(
        opts?.commitMessage ??
          (nextExtends === null
            ? "chore(kit): disconnect upstream inheritance"
            : `chore(kit): update upstream inheritance (${nextExtends.locale})`),
      ),
    };
    const targets: PushTargetSpec[] = withFleetPush
      ? syncableHosts.map((m) => ({ serverId: m.host.serverId, label: m.host.label }))
      : [];

    await upstreamPublish.run({
      publishInput,
      targets,
      successToast:
        opts?.successToast ??
        (nextExtends === null
          ? t("upstream.disconnectedToast")
          : targets.length > 0
            ? t("upstream.upstreamSavedAndSynced", { count: targets.length })
            : t("upstream.upstreamSavedOnly")),
      retrySuccessToast: t("upstream.upstreamRetrySuccess"),
      onAllSucceeded: () => {
        setUpstreamLocaleDraft(null);
        setSwitchFormOpen(false);
        setConfirmDisconnect(false);
        setSwitchError(null);
        upstreamPublish.reset();
      },
    });
  }

  function openSwitchUpstreamForm() {
    setSwitchRepoInput(activeExtends?.repository ?? "");
    setSwitchBranchInput(activeExtends?.branch ?? DEFAULT_UPSTREAM_BRANCH);
    setSwitchLocaleInput(activeExtends?.locale ?? upstreamLocale);
    setSwitchError(null);
    setConfirmDisconnect(false);
    setSwitchFormOpen(true);
  }

  function submitSwitchUpstreamForm(withFleetPush: boolean) {
    const repoTrim = switchRepoInput.trim();
    if (!repoTrim || validateExtendsRepositoryUrl(repoTrim) !== null) {
      setSwitchError(t("onboarding.initCustomRepoInvalid"));
      return;
    }
    const branchTrim = switchBranchInput.trim() || DEFAULT_UPSTREAM_BRANCH;
    if (!branchTrim || GIT_BRANCH_INVALID_RE.test(branchTrim)) {
      setSwitchError(t("onboarding.initCustomBranchInvalid"));
      return;
    }
    setSwitchError(null);
    void publishUpstreamExtends(
      {
        repository: repoTrim,
        branch: branchTrim,
        locale: switchLocaleInput,
      },
      withFleetPush,
      {
        commitMessage: `chore(kit): connect upstream ${shortRepo(repoTrim)}`,
      },
    );
  }

  const isRunning = mcpPublish.isRunning || upstreamPublish.isRunning;
  const rowPadH = compact ? 12 : 16;
  const policyReady = policy.state.status === "ready";
  const policySaving = policyReady && policy.state.saving;
  const savedRepoConfigured =
    policy.state.status === "ready" && isRepositoryConfigured(policy.state.values.repository);
  const activeDraft = policy.activeDraft;
  const showPolicySaveBar =
    policyReady &&
    (policy.dirty || policy.externalChanged || Boolean(policy.displayedSaveError));

  const resolvedReadOnlyMsg = kit
    ? resolveReadOnlyMessage(kit.readOnlyCode, kit.readOnlyReason, t)
    : null;

  const fieldInputStyle = (hasError: boolean, disabled: boolean, emphasized = false) => ({
    fontSize: 13,
    color: colors.foreground,
    backgroundColor: colors.surface0,
    borderWidth: emphasized && !hasError ? 2 : 1,
    borderColor: hasError
      ? colors.statusDanger
      : emphasized
        ? colors.accent
        : colors.border,
    borderRadius: 8,
    paddingHorizontal: 11,
    paddingVertical: 8,
    opacity: disabled ? 0.55 : 1,
  });

  const isTrialMode = kit?.readOnlyCode === "TRIAL_UPSTREAM_ONLY";
  const prioritizeRepoSection = Boolean(
    policyReady && (!savedRepoConfigured || needsInit || highlightRepo || isTrialMode),
  );
  const emphasizeRepoCard = Boolean(
    policyReady && (!savedRepoConfigured || highlightRepo || needsInit || isTrialMode),
  );

  // Provenance counts for Upstream Inheritance card
  const hasUpstream = Boolean(kit?.extends || kit?.upstream);
  const showUpstreamCard = Boolean(
    savedRepoConfigured &&
      !needsInit &&
      kit &&
      kit.readOnlyCode !== "TRIAL_UPSTREAM_ONLY",
  );

  const provenanceCounts = useMemo(() => {
    if (!kit) {
      return {
        inherited: 0,
        override: 0,
        hidden: 0,
        privateOrOverrideRoles: 0,
        privateOrOverrideSkills: 0,
      };
    }
    let inherited = 0;
    let override = 0;
    let privateOrOverrideRoles = 0;
    let privateOrOverrideSkills = 0;

    for (const p of kit.profiles) {
      const o = kit.profileOrigins?.[p.id];
      if (o === "upstream") inherited++;
      else if (o === "override") {
        override++;
        privateOrOverrideRoles++;
      } else if (o === "private") {
        privateOrOverrideRoles++;
      }
    }
    for (const s of kit.skills) {
      if (s.origin === "upstream") inherited++;
      else if (s.origin === "override") {
        override++;
        privateOrOverrideSkills++;
      } else if (s.origin === "private") {
        privateOrOverrideSkills++;
      }
    }
    const hidden =
      (kit.disabledUpstreamProfiles?.length ?? 0) + (kit.disabledUpstreamSkills?.length ?? 0);
    return {
      inherited,
      override,
      hidden,
      privateOrOverrideRoles,
      privateOrOverrideSkills,
    };
  }, [kit]);

  const canDisconnectDrop =
    provenanceCounts.privateOrOverrideRoles >= 1 &&
    provenanceCounts.privateOrOverrideSkills >= 1;

  const upstreamWarningMsg = kit?.upstream
    ? resolveUpstreamWarningMessage(kit.upstream.warningCode, kit.upstream.warning, t) ??
      (kit.upstream.stale ? t("upstream.staleNotice") : null)
    : null;

  const localeOptions: ReadonlyArray<{ id: UpstreamLocale; label: string }> = [
    { id: "en", label: t("upstream.localeEn") },
    { id: "zh-CN", label: t("upstream.localeZh") },
  ];

  const mcpCard = (
    <HairlineList title={t("settings.sharedToolsTitle")} colors={colors}>
      <View style={{ paddingHorizontal: rowPadH, paddingVertical: 12, gap: 10 }}>
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 12,
          }}
        >
          <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
            <Text style={{ fontSize: 14, fontWeight: "600", color: colors.foreground }}>
              {t("settings.mcpFullLabel")}
            </Text>
            <Text style={{ fontSize: 12, lineHeight: 18, color: colors.foregroundMuted }}>
              {t("settings.mcpFullHint")}
            </Text>
          </View>
          <CompactSwitch
            value={effectiveMcp}
            caption={effectiveMcp ? t("common.enabled") : t("common.disabled")}
            disabled={!writable || isRunning}
            accessibilityLabel={t("settings.mcpToggleA11y")}
            onValueChange={(next) => {
              setMcpDraft(next === baselineMcp ? null : next);
              mcpPublish.reset();
            }}
            colors={colors}
          />
        </View>

        {!writable && !isCheckingWritable && !needsInit && resolvedReadOnlyMsg && (
          <Text style={{ fontSize: 12, lineHeight: 18, color: colors.statusWarning }}>
            {resolvedReadOnlyMsg}
          </Text>
        )}

        {mcpDirty && !mcpPublish.isActive && (
          <InlineBanner
            tone="accent"
            message={t("settings.mcpDirtyBanner", {
              state: effectiveMcp ? t("common.enabled") : t("common.disabled"),
            })}
            colors={colors}
            actions={
              <>
                <ActionButton
                  label={t("common.discard")}
                  variant="secondary"
                  size="sm"
                  onPress={() => setMcpDraft(null)}
                  colors={colors}
                />
                {syncableHosts.length > 0 && (
                  <ActionButton
                    label={t("roleEdit.saveOnly")}
                    variant="secondary"
                    size="sm"
                    onPress={() => void saveMcpChange(false)}
                    colors={colors}
                  />
                )}
                <ActionButton
                  label={
                    syncableHosts.length > 0
                      ? t("roleEdit.saveAndSync", { count: syncableHosts.length })
                      : t("roleEdit.saveOnly")
                  }
                  testActionLabel={t("settings.saveMcpA11y")}
                  variant="primary"
                  size="sm"
                  onPress={() => void saveMcpChange(syncableHosts.length > 0)}
                  colors={colors}
                />
              </>
            }
          />
        )}

        {mcpPublish.isActive && (
          <PublishProgressPanel
            state={mcpPublish.state}
            colors={colors}
            compact={compact}
            onRetryAllFailed={() => void mcpPublish.retryFailed()}
            onRetryHostWithAnchor={(sid) => void mcpPublish.retryFailed(sid, true)}
            onRetryGit={() => void mcpPublish.retryGit()}
            onReloadRemote={() => {
              void onReloadKit().then((ok) => {
                if (ok) {
                  setMcpDraft(null);
                  mcpPublish.reset();
                }
              });
            }}
            onBackToEdit={
              !mcpPublish.state.withGit || mcpPublish.state.gitStatus === "error"
                ? () => mcpPublish.reset()
                : undefined
            }
            onDoneClose={() => {
              setMcpDraft(null);
              mcpPublish.reset();
            }}
            doneButtonLabel={t("common.done")}
          />
        )}
      </View>
    </HairlineList>
  );

  const policySaveBanner = showPolicySaveBar ? (
    <InlineBanner
      tone={
        policy.displayedSaveError
          ? "danger"
          : policy.externalChanged
            ? "warning"
            : "accent"
      }
      title={
        policy.externalChanged
          ? t("settings.externalChangedTitle")
          : policy.displayedSaveError
            ? t("settings.policySaveFailedTitle")
            : t("settings.dirtyTitle")
      }
      message={
        policy.displayedSaveError ??
        (policy.externalChanged
          ? t("settings.externalChangedInlineHint")
          : t("settings.dirtyInlineHint"))
      }
      colors={colors}
      actions={
        <>
          {policy.dirty && !policy.externalChanged && (
            <ActionButton
              label={t("common.discard")}
              testActionLabel={t("settings.revertPolicyA11y")}
              variant="secondary"
              size="sm"
              disabled={policySaving}
              onPress={policy.resetToSaved}
              colors={colors}
            />
          )}
          {(policy.externalChanged || Boolean(policy.displayedSaveError)) && (
            <ActionButton
              label={t("settings.reloadLatestAction")}
              testActionLabel={t("settings.reloadPolicyA11y")}
              variant="secondary"
              size="sm"
              disabled={policySaving}
              onPress={() => void policy.reloadLatest()}
              colors={colors}
            />
          )}
          <ActionButton
            label={policySaving ? t("common.saving") : t("settings.saveSettingsBtn")}
            testActionLabel={t("settings.savePolicyA11y")}
            variant="primary"
            size="sm"
            disabled={!policy.canSave}
            onPress={() => void policy.saveChanges()}
            colors={colors}
          />
        </>
      }
    />
  ) : null;

  const autoSyncCard = activeDraft ? (
    <HairlineList title={t("settings.autoSyncSectionTitle")} colors={colors}>
      <View
        style={{
          paddingHorizontal: rowPadH,
          paddingVertical: 12,
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 12,
        }}
      >
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text style={{ fontSize: 14, fontWeight: "600", color: colors.foreground }}>
            {t("settings.autoSyncLabel")}
          </Text>
          <Text style={{ fontSize: 12, lineHeight: 18, color: colors.foregroundMuted }}>
            {t("settings.autoSyncHint")}
          </Text>
        </View>
        <CompactSwitch
          value={activeDraft.hubAutoPush}
          caption={activeDraft.hubAutoPush ? t("common.enabled") : t("common.disabled")}
          disabled={policySaving}
          accessibilityLabel={t("settings.autoSyncToggleA11y")}
          onValueChange={(hubAutoPush) => policy.patchDraft({ hubAutoPush })}
          colors={colors}
        />
      </View>

      <View
        style={{
          borderTopWidth: 1,
          borderTopColor: colors.border,
          paddingHorizontal: rowPadH,
          paddingVertical: 12,
          flexDirection: compact ? "column" : "row",
          alignItems: compact ? "stretch" : "center",
          justifyContent: "space-between",
          gap: compact ? 8 : 16,
        }}
      >
        <View style={{ flex: compact ? undefined : 1, minWidth: 0, gap: 3 }}>
          <Text style={{ fontSize: 13, fontWeight: "600", color: colors.foreground }}>
            {t("settings.intervalLabel")}
          </Text>
          <Text style={{ fontSize: 12, lineHeight: 17, color: colors.foregroundMuted }}>
            {t("settings.intervalHint")}
          </Text>
          {policy.validation.errors.interval && (
            <Text style={{ fontSize: 12, color: colors.statusDanger }}>
              {policy.validation.errors.interval}
            </Text>
          )}
        </View>
        <View style={{ width: compact ? undefined : 132 }}>
          <TextInput
            key={`${policy.inputKeyPrefix}:interval`}
            value={activeDraft.intervalText}
            editable={activeDraft.hubAutoPush && !policySaving}
            onChangeText={(intervalText: string) => policy.patchDraft({ intervalText })}
            placeholder="15"
            placeholderTextColor={colors.foregroundMuted}
            keyboardType="numeric"
            accessibilityLabel={t("settings.intervalLabel")}
            style={fieldInputStyle(
              Boolean(policy.validation.errors.interval),
              !activeDraft.hubAutoPush || policySaving,
            )}
          />
        </View>
      </View>
    </HairlineList>
  ) : null;

  const repoCard = activeDraft ? (
    <View
      style={
        emphasizeRepoCard
          ? {
              borderWidth: 2,
              borderColor: colors.accent,
              borderRadius: 12,
              padding: compact ? 10 : 14,
              backgroundColor: colors.surface1,
              gap: 10,
            }
          : undefined
      }
    >
      {emphasizeRepoCard && (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 8,
          }}
        >
          <Text style={{ fontSize: 13, fontWeight: "700", color: colors.accent }}>
            {!savedRepoConfigured
              ? t("onboarding.step1Header")
              : needsInit
                ? t("onboarding.step2Header")
                : t("settings.repoSectionTitle")}
          </Text>
          <StatusIndicator
            text={
              !savedRepoConfigured
                ? t("onboarding.stepRequiredBadge")
                : needsInit
                  ? t("onboarding.stepInitReadyBadge")
                  : t("onboarding.stepCurrentBadge")
            }
            tone="accent"
            colors={colors}
          />
        </View>
      )}

      {!savedRepoConfigured && (
        <View
          style={{
            borderRadius: 8,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.surface0,
            paddingHorizontal: 12,
            paddingVertical: 10,
            gap: 5,
          }}
        >
          <Text style={{ fontSize: 12, fontWeight: "600", color: colors.foreground }}>
            {t("onboarding.firstRunGuideTitle")}
          </Text>
          <Text style={{ fontSize: 12, lineHeight: 18, color: colors.foregroundMuted }}>
            {t("onboarding.firstRunGuideStep1")}
          </Text>
          <Text style={{ fontSize: 12, lineHeight: 18, color: colors.foregroundMuted }}>
            {t("onboarding.firstRunGuideStep2")}
          </Text>
        </View>
      )}

      <HairlineList
        title={emphasizeRepoCard ? undefined : t("settings.repoSectionTitle")}
        colors={colors}
      >
        <View
          style={{
            paddingHorizontal: rowPadH,
            paddingVertical: 12,
            gap: 6,
          }}
        >
          <Text style={{ fontSize: 13, fontWeight: "600", color: colors.foreground }}>
            {t("settings.repoLabel")}
          </Text>
          <Text style={{ fontSize: 12, lineHeight: 17, color: colors.foregroundMuted }}>
            {t("settings.repoShortHint")}
          </Text>
          <TextInput
            key={`${policy.inputKeyPrefix}:repo`}
            value={activeDraft.repository}
            editable={!policySaving}
            onChangeText={(repository: string) => {
              setPostConnectBanner(null);
              policy.patchDraft({ repository });
            }}
            placeholder={t("settings.repoPlaceholder")}
            placeholderTextColor={colors.foregroundMuted}
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel={t("settings.repoLabel")}
            style={fieldInputStyle(
              Boolean(policy.validation.errors.repository),
              policySaving,
              !savedRepoConfigured && !activeDraft.repository.trim(),
            )}
          />
          {policy.validation.errors.repository && (
            <Text style={{ fontSize: 12, color: colors.statusDanger }}>
              {policy.validation.errors.repository}
            </Text>
          )}
        </View>

        <View
          style={{
            borderTopWidth: 1,
            borderTopColor: colors.border,
            paddingHorizontal: rowPadH,
            paddingVertical: 12,
            flexDirection: compact ? "column" : "row",
            alignItems: compact ? "stretch" : "center",
            justifyContent: "space-between",
            gap: compact ? 8 : 16,
          }}
        >
          <View style={{ flex: compact ? undefined : 1, minWidth: 0, gap: 3 }}>
            <Text style={{ fontSize: 13, fontWeight: "600", color: colors.foreground }}>
              {t("settings.branchLabel")}
            </Text>
            <Text style={{ fontSize: 12, lineHeight: 17, color: colors.foregroundMuted }}>
              {t("settings.branchHint")}
            </Text>
            {policy.validation.errors.branch && (
              <Text style={{ fontSize: 12, color: colors.statusDanger }}>
                {policy.validation.errors.branch}
              </Text>
            )}
          </View>
          <View style={{ width: compact ? undefined : 200 }}>
            <TextInput
              key={`${policy.inputKeyPrefix}:branch`}
              value={activeDraft.branch}
              editable={!policySaving}
              onChangeText={(branch: string) => policy.patchDraft({ branch })}
              placeholder="main"
              placeholderTextColor={colors.foregroundMuted}
              autoCapitalize="none"
              autoCorrect={false}
              accessibilityLabel={t("settings.branchLabel")}
              style={fieldInputStyle(Boolean(policy.validation.errors.branch), policySaving)}
            />
          </View>
        </View>

        {/* Integrated Git connectivity status footer */}
        <View
          style={{
            borderTopWidth: 1,
            borderTopColor: colors.border,
            paddingHorizontal: rowPadH,
            paddingVertical: 11,
            backgroundColor: colors.surface0,
            gap: 10,
          }}
        >
          <View
            style={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 8,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 8,
                flex: compact ? undefined : 1,
                minWidth: 0,
              }}
            >
              <StatusIndicator
                text={
                  !savedRepoConfigured
                    ? t("settings.repoStatusUnconfigured")
                    : needsInit
                      ? t("settings.repoStatusNeedsInit")
                      : !kit
                        ? loadError && !loading
                          ? t("settings.repoStatusFailed")
                          : t("settings.repoStatusChecking")
                        : writable
                          ? t("settings.repoStatusWritable")
                          : isCheckingWritable
                            ? t("settings.repoStatusCheckingWrite")
                            : kit.stale
                              ? t("settings.repoStatusStale")
                              : kit.readOnlyCode === "TRIAL_UPSTREAM_ONLY"
                                ? t("onboarding.trialBadge")
                                : t("settings.repoStatusReadOnly")
                }
                tone={
                  !savedRepoConfigured
                    ? "warning"
                    : needsInit
                      ? "accent"
                      : !kit && loadError && !loading
                        ? "danger"
                        : writable
                          ? "success"
                          : isCheckingWritable || kit?.readOnlyCode === "TRIAL_UPSTREAM_ONLY"
                            ? "accent"
                            : kit
                              ? "warning"
                              : "neutral"
                }
                quietText={savedRepoConfigured && writable}
                colors={colors}
              />
              {savedRepoConfigured && kit?.baseRevision && (
                <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>
                  {`${shortRepo(kit.repository)} · #${shortSha(kit.baseRevision)}${
                    kit.fetchedAt ? ` · ${formatLocalTime(kit.fetchedAt, t, locale)}` : ""
                  }`}
                </Text>
              )}
            </View>
            <ActionButton
              label={revalidating || loading ? t("common.checking") : t("settings.testAndRefreshBtn")}
              testActionLabel={t("settings.testAndRefreshA11y")}
              variant="secondary"
              size="sm"
              disabled={!savedRepoConfigured || revalidating || loading || isRunning || initBusy}
              onPress={onTestAndRefreshGit}
              colors={colors}
            />
          </View>

          {savedRepoConfigured && needsInit && onInitRepo && (
            <KitInitCard
              initKind={initKind}
              initBusy={initBusy}
              initError={initError}
              initErrorCode={initErrorCode}
              disabled={policySaving || policy.dirty}
              draft={initDraft}
              compact={compact}
              colors={colors}
              onInitRepo={handleInitRepoFromCard}
            />
          )}

          {!savedRepoConfigured && (
            <View style={{ gap: 8 }}>
              <Text style={{ fontSize: 12, lineHeight: 17, color: colors.foregroundMuted }}>
                {t("settings.unconfiguredFooterHint")}
              </Text>
              {/* Quick-Try Footer Strip */}
              <View
                style={{
                  borderTopWidth: 1,
                  borderTopColor: colors.border,
                  paddingTop: 8,
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 8,
                }}
              >
                <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>
                  {t("onboarding.noPrivateRepoYet")}
                </Text>
                <ActionButton
                  label={
                    trialSaving
                      ? t("onboarding.tryUpstreamSaving")
                      : t("onboarding.tryUpstreamAction")
                  }
                  testActionLabel={t("onboarding.tryUpstreamA11y")}
                  variant="secondary"
                  size="sm"
                  disabled={policySaving || trialSaving}
                  onPress={() => void handleQuickTryUpstream()}
                  colors={colors}
                />
              </View>
            </View>
          )}

          {savedRepoConfigured &&
            !needsInit &&
            ((!kit && !loading && loadError) ||
              (kit && !writable && !isCheckingWritable && resolvedReadOnlyMsg)) && (
              <Text
                style={{
                  fontSize: 12,
                  lineHeight: 17,
                  color: !kit && loadError ? colors.statusDanger : colors.statusWarning,
                }}
              >
                {!kit && loadError ? loadError : resolvedReadOnlyMsg}
              </Text>
            )}
        </View>
      </HairlineList>
    </View>
  ) : null;

  const renderUpstreamSwitchForm = (isConnectingNew: boolean) => (
    <View
      style={{
        borderRadius: 8,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface0,
        padding: 12,
        gap: 10,
      }}
    >
      <View
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 8,
        }}
      >
        <Text style={{ fontSize: 13, fontWeight: "600", color: colors.foreground }}>
          {isConnectingNew ? t("upstream.connectFormTitle") : t("upstream.switchFormTitle")}
        </Text>
        <ActionButton
          label={t("upstream.paseoEngineeringChip")}
          variant="secondary"
          size="sm"
          disabled={isRunning}
          onPress={() => {
            setSwitchRepoInput(DEFAULT_UPSTREAM_REPOSITORY);
            setSwitchBranchInput(DEFAULT_UPSTREAM_BRANCH);
            setSwitchError(null);
          }}
          colors={colors}
        />
      </View>

      <View style={{ gap: 4 }}>
        <Text style={{ fontSize: 12, fontWeight: "600", color: colors.foregroundMuted }}>
          {t("upstream.sourceLabel")}
        </Text>
        <TextInput
          value={switchRepoInput}
          editable={!isRunning}
          onChangeText={(txt: string) => {
            setSwitchRepoInput(txt);
            setSwitchError(null);
          }}
          placeholder={t("onboarding.initCustomRepoPlaceholder")}
          placeholderTextColor={colors.foregroundMuted}
          autoCapitalize="none"
          autoCorrect={false}
          accessibilityLabel={t("upstream.sourceLabel")}
          style={fieldInputStyle(Boolean(switchError), isRunning)}
        />
      </View>

      <View style={{ gap: 4 }}>
        <Text style={{ fontSize: 12, fontWeight: "600", color: colors.foregroundMuted }}>
          {t("upstream.branchLabel")}
        </Text>
        <TextInput
          value={switchBranchInput}
          editable={!isRunning}
          onChangeText={(txt: string) => {
            setSwitchBranchInput(txt);
            setSwitchError(null);
          }}
          placeholder={DEFAULT_UPSTREAM_BRANCH}
          placeholderTextColor={colors.foregroundMuted}
          autoCapitalize="none"
          autoCorrect={false}
          accessibilityLabel={t("upstream.branchLabel")}
          style={fieldInputStyle(false, isRunning)}
        />
      </View>

      <View style={{ gap: 5 }}>
        <Text style={{ fontSize: 12, fontWeight: "600", color: colors.foregroundMuted }}>
          {t("upstream.localeLabel")}
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {localeOptions.map((opt) => {
            const selected = switchLocaleInput === opt.id;
            return (
              <Pressable
                key={opt.id}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                disabled={isRunning}
                onPress={() => setSwitchLocaleInput(opt.id)}
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderRadius: 7,
                  backgroundColor: selected ? colors.surface2 : colors.surface1,
                  borderWidth: 1,
                  borderColor: selected ? colors.accent : colors.border,
                }}
              >
                <Text
                  style={{
                    fontSize: 12,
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
      </View>

      {switchError && (
        <Text style={{ fontSize: 12, color: colors.statusDanger }}>{switchError}</Text>
      )}

      <View style={{ flexDirection: "row", justifyContent: "flex-end", flexWrap: "wrap", gap: 8 }}>
        <ActionButton
          label={t("common.cancel")}
          variant="secondary"
          size="sm"
          disabled={isRunning}
          onPress={() => {
            setSwitchFormOpen(false);
            setSwitchError(null);
          }}
          colors={colors}
        />
        {syncableHosts.length > 0 && (
          <ActionButton
            label={t("upstream.saveUpstreamOnly")}
            variant="secondary"
            size="sm"
            disabled={isRunning}
            onPress={() => submitSwitchUpstreamForm(false)}
            colors={colors}
          />
        )}
        <ActionButton
          label={
            syncableHosts.length > 0
              ? t("upstream.saveUpstreamAndSync", { count: syncableHosts.length })
              : t("upstream.applySwitchBtn")
          }
          variant="primary"
          size="sm"
          disabled={isRunning}
          onPress={() => submitSwitchUpstreamForm(syncableHosts.length > 0)}
          colors={colors}
        />
      </View>
    </View>
  );

  const upstreamCard =
    showUpstreamCard && kit ? (
      <HairlineList
        title={t("upstream.sectionTitle")}
        headerRight={
          hasUpstream ? (
            <StatusIndicator
              text={
                kit.upstream?.stale
                  ? t("upstream.statusCachedOffline")
                  : kit.upstream?.revision
                    ? t("devices.statusSynced")
                    : t("upstream.statusUnreachable")
              }
              tone={
                kit.upstream?.stale
                  ? "warning"
                  : kit.upstream?.revision
                    ? "success"
                    : "danger"
              }
              quietText={Boolean(!kit.upstream?.stale && kit.upstream?.revision)}
              colors={colors}
            />
          ) : (
            <QuietTag text={t("upstream.disconnectedBadge")} colors={colors} />
          )
        }
        colors={colors}
      >
        <View style={{ paddingHorizontal: rowPadH, paddingVertical: 12, gap: 12 }}>
          {upstreamPublish.isActive ? (
            <PublishProgressPanel
              state={upstreamPublish.state}
              colors={colors}
              compact={compact}
              onRetryAllFailed={() => void upstreamPublish.retryFailed()}
              onRetryHostWithAnchor={(sid) => void upstreamPublish.retryFailed(sid, true)}
              onRetryGit={() => void upstreamPublish.retryGit()}
              onReloadRemote={() => {
                void onReloadKit().then((ok) => {
                  if (ok) {
                    setUpstreamLocaleDraft(null);
                    setSwitchFormOpen(false);
                    setConfirmDisconnect(false);
                    upstreamPublish.reset();
                  }
                });
              }}
              onBackToEdit={
                !upstreamPublish.state.withGit || upstreamPublish.state.gitStatus === "error"
                  ? () => upstreamPublish.reset()
                  : undefined
              }
              onDoneClose={() => {
                setUpstreamLocaleDraft(null);
                setSwitchFormOpen(false);
                setConfirmDisconnect(false);
                upstreamPublish.reset();
              }}
              doneButtonLabel={t("common.done")}
            />
          ) : hasUpstream ? (
            <>
              {/* Offline-cache / upstream warning banner */}
              {upstreamWarningMsg && (
                <InlineBanner
                  tone="warning"
                  message={upstreamWarningMsg}
                  colors={colors}
                  actions={
                    <ActionButton
                      label={t("upstream.retryFetchBtn")}
                      variant="secondary"
                      size="sm"
                      disabled={revalidating || loading || isRunning}
                      onPress={onTestAndRefreshGit}
                      colors={colors}
                    />
                  }
                />
              )}

              {/* Source info row */}
              <View
                style={{
                  flexDirection: compact ? "column" : "row",
                  justifyContent: "space-between",
                  alignItems: compact ? "stretch" : "center",
                  gap: 10,
                }}
              >
                <View style={{ flex: compact ? undefined : 1, minWidth: 0, gap: 6 }}>
                  <Text style={{ fontSize: 13, fontWeight: "600", color: colors.foreground }}>
                    {`${shortRepo(activeExtends?.repository ?? kit.upstream?.repository ?? "")} · ${
                      activeExtends?.branch ?? kit.upstream?.branch ?? DEFAULT_UPSTREAM_BRANCH
                    }${
                      kit.upstream?.revision
                        ? ` · #${shortSha(kit.upstream.revision)}`
                        : ""
                    }`}
                  </Text>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                    <QuietTag
                      text={t("provenance.countInherited", { count: provenanceCounts.inherited })}
                      tone="neutral"
                      colors={colors}
                    />
                    {provenanceCounts.override > 0 && (
                      <QuietTag
                        text={t("provenance.countOverride", { count: provenanceCounts.override })}
                        tone="accent"
                        colors={colors}
                      />
                    )}
                    {provenanceCounts.hidden > 0 && (
                      <QuietTag
                        text={t("provenance.countHidden", { count: provenanceCounts.hidden })}
                        tone="outlined"
                        colors={colors}
                      />
                    )}
                  </View>
                </View>
                <ActionButton
                  label={revalidating ? t("common.checking") : t("upstream.checkUpstreamBtn")}
                  variant="secondary"
                  size="sm"
                  disabled={revalidating || loading || isRunning}
                  onPress={onTestAndRefreshGit}
                  colors={colors}
                />
              </View>

              {/* Upstream Language Selector */}
              <View
                style={{
                  borderTopWidth: 1,
                  borderTopColor: colors.border,
                  paddingTop: 10,
                  flexDirection: compact ? "column" : "row",
                  justifyContent: "space-between",
                  alignItems: compact ? "stretch" : "center",
                  gap: 8,
                }}
              >
                <View style={{ gap: 2 }}>
                  <Text style={{ fontSize: 13, fontWeight: "600", color: colors.foreground }}>
                    {t("upstream.localeLabel")}
                  </Text>
                  <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>
                    {t("onboarding.initLocaleHint")}
                  </Text>
                </View>
                <View style={{ flexDirection: "row", gap: 6 }}>
                  {localeOptions.map((opt) => {
                    const selected = effectiveUpstreamLocale === opt.id;
                    return (
                      <Pressable
                        key={opt.id}
                        accessibilityRole="button"
                        accessibilityState={{ selected, disabled: !writable || isRunning }}
                        disabled={!writable || isRunning}
                        onPress={() => {
                          setUpstreamLocaleDraft(
                            opt.id === baselineUpstreamLocale ? null : opt.id,
                          );
                          upstreamPublish.reset();
                        }}
                        style={{
                          paddingHorizontal: 10,
                          paddingVertical: 5,
                          borderRadius: 7,
                          backgroundColor: selected ? colors.surface2 : colors.surface0,
                          borderWidth: 1,
                          borderColor: selected ? colors.accent : colors.border,
                          opacity: !writable || isRunning ? 0.5 : 1,
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 12,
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
              </View>

              {upstreamLocaleDirty && activeExtends && (
                <InlineBanner
                  tone="accent"
                  message={t("upstream.localeDirtyBanner", {
                    locale:
                      effectiveUpstreamLocale === "zh-CN"
                        ? t("upstream.localeZh")
                        : t("upstream.localeEn"),
                  })}
                  colors={colors}
                  actions={
                    <>
                      <ActionButton
                        label={t("common.discard")}
                        variant="secondary"
                        size="sm"
                        onPress={() => setUpstreamLocaleDraft(null)}
                        colors={colors}
                      />
                      {syncableHosts.length > 0 && (
                        <ActionButton
                          label={t("upstream.saveUpstreamOnly")}
                          variant="secondary"
                          size="sm"
                          onPress={() =>
                            void publishUpstreamExtends(
                              {
                                repository: activeExtends.repository,
                                branch: activeExtends.branch,
                                locale: effectiveUpstreamLocale,
                              },
                              false,
                            )
                          }
                          colors={colors}
                        />
                      )}
                      <ActionButton
                        label={
                          syncableHosts.length > 0
                            ? t("upstream.saveUpstreamAndSync", { count: syncableHosts.length })
                            : t("upstream.saveUpstreamOnly")
                        }
                        variant="primary"
                        size="sm"
                        onPress={() =>
                          void publishUpstreamExtends(
                            {
                              repository: activeExtends.repository,
                              branch: activeExtends.branch,
                              locale: effectiveUpstreamLocale,
                            },
                            syncableHosts.length > 0,
                          )
                        }
                        colors={colors}
                      />
                    </>
                  }
                />
              )}

              {switchFormOpen && renderUpstreamSwitchForm(false)}

              {confirmDisconnect && (
                <InlineBanner
                  tone="warning"
                  title={t("upstream.disconnectModalTitle")}
                  message={
                    canDisconnectDrop
                      ? t("upstream.disconnectModalBody")
                      : `${t("upstream.disconnectModalBody")} ${t("upstream.disconnectDropDisabledHint")}`
                  }
                  colors={colors}
                  actions={
                    <>
                      <ActionButton
                        label={t("upstream.disconnectKeepBtn")}
                        variant="primary"
                        size="sm"
                        disabled={isRunning}
                        onPress={() =>
                          void publishUpstreamExtends(null, syncableHosts.length > 0, {
                            materializeOnDisconnect: true,
                            commitMessage:
                              "chore(kit): materialize inherited config and disconnect upstream",
                          })
                        }
                        colors={colors}
                      />
                      {syncableHosts.length > 0 && (
                        <ActionButton
                          label={t("upstream.disconnectKeepRepoOnly")}
                          variant="secondary"
                          size="sm"
                          disabled={isRunning}
                          onPress={() =>
                            void publishUpstreamExtends(null, false, {
                              materializeOnDisconnect: true,
                              commitMessage:
                                "chore(kit): materialize inherited config and disconnect upstream",
                            })
                          }
                          colors={colors}
                        />
                      )}
                      <ActionButton
                        label={t("upstream.disconnectDropBtn")}
                        variant="secondary"
                        tone="danger"
                        size="sm"
                        disabled={!canDisconnectDrop || isRunning}
                        onPress={() =>
                          void publishUpstreamExtends(null, syncableHosts.length > 0, {
                            materializeOnDisconnect: false,
                            commitMessage:
                              "chore(kit): disconnect upstream and drop inherited items",
                          })
                        }
                        colors={colors}
                      />
                      {syncableHosts.length > 0 && canDisconnectDrop && (
                        <ActionButton
                          label={t("upstream.disconnectDropRepoOnly")}
                          variant="secondary"
                          tone="danger"
                          size="sm"
                          disabled={isRunning}
                          onPress={() =>
                            void publishUpstreamExtends(null, false, {
                              materializeOnDisconnect: false,
                              commitMessage:
                                "chore(kit): disconnect upstream and drop inherited items",
                            })
                          }
                          colors={colors}
                        />
                      )}
                      <ActionButton
                        label={t("common.cancel")}
                        variant="ghost"
                        size="sm"
                        disabled={isRunning}
                        onPress={() => setConfirmDisconnect(false)}
                        colors={colors}
                      />
                    </>
                  }
                />
              )}

              {writable && !switchFormOpen && !confirmDisconnect && (
                <View
                  style={{
                    borderTopWidth: 1,
                    borderTopColor: colors.border,
                    paddingTop: 10,
                    flexDirection: "row",
                    justifyContent: "space-between",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: 8,
                  }}
                >
                  <ActionButton
                    label={t("upstream.switchUpstreamBtn")}
                    variant="secondary"
                    size="sm"
                    disabled={isRunning}
                    onPress={openSwitchUpstreamForm}
                    colors={colors}
                  />
                  <ActionButton
                    label={t("upstream.disconnectAction")}
                    variant="ghost"
                    tone="danger"
                    size="sm"
                    disabled={isRunning}
                    onPress={() => {
                      setSwitchFormOpen(false);
                      setConfirmDisconnect(true);
                    }}
                    colors={colors}
                  />
                </View>
              )}
            </>
          ) : (
            <>
              <Text style={{ fontSize: 12, lineHeight: 18, color: colors.foregroundMuted }}>
                {t("upstream.standaloneHint")}
              </Text>
              {switchFormOpen ? (
                renderUpstreamSwitchForm(true)
              ) : writable ? (
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  <ActionButton
                    label={t("upstream.connectPaseoEngineeringBtn")}
                    variant="primary"
                    size="sm"
                    disabled={isRunning}
                    onPress={() =>
                      void publishUpstreamExtends(
                        {
                          repository: DEFAULT_UPSTREAM_REPOSITORY,
                          branch: DEFAULT_UPSTREAM_BRANCH,
                          locale: upstreamLocale,
                        },
                        syncableHosts.length > 0,
                        { commitMessage: "chore(kit): connect paseo-engineering upstream" },
                      )
                    }
                    colors={colors}
                  />
                  <ActionButton
                    label={t("upstream.customUpstreamBtn")}
                    variant="secondary"
                    size="sm"
                    disabled={isRunning}
                    onPress={openSwitchUpstreamForm}
                    colors={colors}
                  />
                </View>
              ) : null}
            </>
          )}
        </View>
      </HairlineList>
    ) : null;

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
            postConnectBanner === "trial"
              ? t("onboarding.postTrialBody")
              : t("onboarding.postInitBody")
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
