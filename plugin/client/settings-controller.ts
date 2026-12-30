import { useEffect, useMemo, useRef, useState } from "react";
import { sanitizeCommitMessage } from "../shared/contracts.ts";
import {
  type EnrollmentPolicy,
  DEFAULT_UPSTREAM_BRANCH,
  DEFAULT_UPSTREAM_REPOSITORY,
  GIT_BRANCH_INVALID_RE,
  isRepositoryConfigured,
  validateExtendsRepositoryUrl,
} from "../shared/settings.ts";
import { shortRepo } from "./fleet-model.ts";
import {
  type UpstreamLocale,
  resolveReadOnlyMessage,
  resolveUpstreamWarningMessage,
  useFleetTranslation,
} from "./i18n.ts";
import { useKitInitDraft } from "./kit-init-card.tsx";
import type { KitPublishInputDraft, PushTargetSpec } from "./kit-publish-runner.ts";
import type { InitKitRepoOptions } from "./kit-store.ts";
import { countKitOrigins } from "./settings-view-model.ts";
import type { SettingsViewProps } from "./settings-view.tsx";
import { NO_FOCUS_RING_STYLE } from "./ui-primitives.tsx";
import { useKitPublishController } from "./use-kit-publish.ts";
import { usePolicyDraft } from "./use-policy-draft.ts";

export function useSettingsDraftState({
  kit,
  sourceEpoch,
  rpc,
  onPublishBusyChange,
  onGitPublished,
  onPushHost,
  toast,
  onPolicyDirtyChange,
  onPolicySaved,
  initDraft: propInitDraft,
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
  return {
    mcpDraft,
    baselineMcp,
    mcpPublish,
    upstreamLocaleDraft,
    switchFormOpen,
    switchRepoInput,
    switchBranchInput,
    switchLocaleInput,
    upstreamLocale,
    upstreamPublish,
    policy,
    trialSaving,
    setTrialSaving,
    setPostConnectBanner,
    t,
    setMcpDraft,
    setUpstreamLocaleDraft,
    setSwitchFormOpen,
    setConfirmDisconnect,
    setSwitchError,
    setSwitchRepoInput,
    setSwitchBranchInput,
    setSwitchLocaleInput,
    locale,
    initDraft,
    switchError,
    confirmDisconnect,
    postConnectBanner,
  };
}

export function useSettingsDirtyState(
  {
    mcpDraft,
    baselineMcp,
    mcpPublish,
    upstreamLocaleDraft,
    switchFormOpen,
    switchRepoInput,
    switchBranchInput,
    switchLocaleInput,
    upstreamLocale,
    upstreamPublish,
  }: ReturnType<typeof useSettingsDraftState>,
  { kit, onMcpDirtyChange, onUpstreamDirtyChange, hostModels }: SettingsViewProps,
) {
  const effectiveMcp = mcpDraft !== null ? mcpDraft : baselineMcp;
  const mcpDirty = Boolean(kit && mcpDraft !== null && mcpDraft !== baselineMcp);
  const activeMcpDirty =
    mcpDirty && (mcpPublish.state.phase === "idle" || mcpPublish.state.phase === "error");

  const activeExtends = kit?.extends ?? null;
  const baselineUpstreamLocale: UpstreamLocale = activeExtends?.locale ?? kit?.upstream?.locale ?? "en";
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
      hostModels.filter((m) => !m.excluded && m.online && m.host.hasRealServerId && !m.hubPushPaused),
    [hostModels],
  );
  return {
    mcpDirty,
    effectiveMcp,
    syncableHosts,
    activeExtends,
    effectiveUpstreamLocale,
    baselineUpstreamLocale,
    upstreamLocaleDirty,
  };
}

export function createSettingsRepositoryActions(
  {
    policy,
    trialSaving,
    setTrialSaving,
    upstreamLocale,
    setPostConnectBanner,
    t,
    mcpPublish,
    setMcpDraft,
  }: ReturnType<typeof useSettingsDraftState>,
  { toast, onPolicySaved, onInitRepo, kit, writable }: SettingsViewProps,
  { mcpDirty, effectiveMcp, syncableHosts }: ReturnType<typeof useSettingsDirtyState>,
) {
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
  return { saveMcpChange, handleInitRepoFromCard, handleQuickTryUpstream };
}

export function createUpstreamActions(
  { kit, writable }: SettingsViewProps,
  {
    mcpPublish,
    upstreamPublish,
    t,
    setUpstreamLocaleDraft,
    setSwitchFormOpen,
    setConfirmDisconnect,
    setSwitchError,
    setSwitchRepoInput,
    setSwitchBranchInput,
    setSwitchLocaleInput,
    upstreamLocale,
    switchRepoInput,
    switchBranchInput,
    switchLocaleInput,
  }: ReturnType<typeof useSettingsDraftState>,
  { syncableHosts, activeExtends }: ReturnType<typeof useSettingsDirtyState>,
) {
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
  return { submitSwitchUpstreamForm, publishUpstreamExtends, openSwitchUpstreamForm };
}

export function useSettingsCardModel(
  { mcpPublish, upstreamPublish, policy, t }: ReturnType<typeof useSettingsDraftState>,
  { compact, kit, colors, needsInit = false, highlightRepo = false }: SettingsViewProps,
) {
  const isRunning = mcpPublish.isRunning || upstreamPublish.isRunning;
  const rowPadH = compact ? 12 : 16;
  const policyReady = policy.state.status === "ready";
  const policySaving = policyReady && policy.state.saving;
  const savedRepoConfigured =
    policy.state.status === "ready" && isRepositoryConfigured(policy.state.values.repository);
  const activeDraft = policy.activeDraft;
  const showPolicySaveBar =
    policyReady && (policy.dirty || policy.externalChanged || Boolean(policy.displayedSaveError));

  const resolvedReadOnlyMsg = kit
    ? resolveReadOnlyMessage(kit.readOnlyCode, kit.readOnlyReason, t)
    : null;

  const fieldInputStyle = (hasError: boolean, disabled: boolean, emphasized = false) => ({
    fontSize: 13,
    color: colors.foreground,
    backgroundColor: colors.surface0,
    borderWidth: emphasized && !hasError ? 2 : 1,
    borderColor: hasError ? colors.statusDanger : emphasized ? colors.accent : colors.border,
    borderRadius: 8,
    paddingHorizontal: 11,
    paddingVertical: 8,
    opacity: disabled ? 0.55 : 1,
    ...NO_FOCUS_RING_STYLE,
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
    savedRepoConfigured && !needsInit && kit && kit.readOnlyCode !== "TRIAL_UPSTREAM_ONLY",
  );

  const provenanceCounts = useMemo(() => countKitOrigins(kit), [kit]);

  const canDisconnectDrop =
    provenanceCounts.privateOrOverrideRoles >= 1 && provenanceCounts.privateOrOverrideSkills >= 1;

  const upstreamWarningMsg = kit?.upstream
    ? (resolveUpstreamWarningMessage(kit.upstream.warningCode, kit.upstream.warning, t) ??
      (kit.upstream.stale ? t("upstream.staleNotice") : null))
    : null;

  const localeOptions: ReadonlyArray<{ id: UpstreamLocale; label: string }> = [
    { id: "en", label: t("upstream.localeEn") },
    { id: "zh-CN", label: t("upstream.localeZh") },
  ];
  return {
    rowPadH,
    isRunning,
    resolvedReadOnlyMsg,
    showPolicySaveBar,
    policySaving,
    activeDraft,
    fieldInputStyle,
    emphasizeRepoCard,
    savedRepoConfigured,
    localeOptions,
    showUpstreamCard,
    hasUpstream,
    upstreamWarningMsg,
    provenanceCounts,
    canDisconnectDrop,
    policyReady,
    prioritizeRepoSection,
  };
}
