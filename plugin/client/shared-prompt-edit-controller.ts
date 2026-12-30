import { copyText } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import {
  buildSharedPromptPreview,
  resolveBundlePromptLocale,
  sanitizeCommitMessage,
  utf8ByteLength,
  validatePromptDraftClient,
  type HubKitGetOutput,
  type PromptDraftIssue,
} from "../shared/contracts.ts";
import type { Rpc } from "../shared/remote-ops.ts";
import { shortRepo, type HostViewModel, type HubSourceInfo } from "./fleet-model.ts";
import { resolveReadOnlyMessage, useFleetTranslation, type UpstreamLocale } from "./i18n.ts";
import type { TranslateFn } from "./i18n-resources.ts";
import type { KitProfile } from "./kit-model.ts";
import type {
  HostPushExecutor,
  KitPublishInputDraft,
  PushTargetSpec,
} from "./kit-publish-runner.ts";
import type { RemoteKitUpdateNotice } from "./kit-store.ts";
import {
  deriveSharedPromptCardModel,
  findDroppedUpstreamPromptSkills,
  formatSharedPromptMetaSummary,
} from "./shared-prompt-section.tsx";
import { useKitPublishController } from "./use-kit-publish.ts";

export interface SharedPromptEditBodyProps {
  kit: HubKitGetOutput | null;
  profiles: readonly KitProfile[];
  writable: boolean;
  isCheckingWritable?: boolean;
  hostModels: readonly HostViewModel[];
  remoteUpdateNotice: RemoteKitUpdateNotice | null;
  rpc: Rpc;
  compact: boolean;
  colors: import("@getpaseo/plugin").PluginTheme["colors"];
  closeHandlerRef: { current: (() => void) | null };
  onClose: () => void;
  onNavigateToSkills?: () => void;
  onConnectPrivateRepo?: () => void;
  trialLocale?: UpstreamLocale;
  trialLocaleBusy?: boolean;
  onSwitchTrialLocale?: (nextLocale: UpstreamLocale) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onPublishBusyChange: (busy: boolean) => void;
  onGitPublished: (kit: HubKitGetOutput, hubSource: HubSourceInfo) => void;
  onPushHost: HostPushExecutor;
  onReloadKit: () => Promise<boolean>;
  onApplyRemoteUpdate: () => void;
  onDismissRemoteUpdate: () => void;
  toast: { show: (message: string) => void; error: (message: string) => void };
}

export function normalizePromptDraftForCompare(value: string | undefined | null): string {
  return typeof value === "string" ? value.replace(/\r\n?/g, "\n").trim() : "";
}

export function formatPromptDraftIssue(
  issue: PromptDraftIssue | null,
  t: TranslateFn,
): string | null {
  if (!issue) return null;
  switch (issue.code) {
    case "RESERVED_MARKER":
      return t("sharedPrompt.validationReservedMarker");
    case "TOO_LONG":
      return t("sharedPrompt.validationTooLong", {
        actual: issue.actualChars,
        max: issue.maxChars,
      });
    case "NUL_OR_SURROGATE":
      return t("sharedPrompt.validationInvalidChars");
    case "MALFORMED_PLACEHOLDER":
      return t("sharedPrompt.validationMalformedPlaceholder", {
        placeholder: issue.placeholder,
        expectedExample: "{{SKILL_PATH:<skill-name>}}",
      });
    case "DISABLED_SKILL":
      return t("sharedPrompt.validationDisabledSkill", {
        skills: issue.skills.join(", "),
      });
    case "UNKNOWN_SKILL":
      return t("sharedPrompt.validationUnknownSkill", {
        skills: issue.skills.join(", "),
      });
    case "DEFAULT_SKILL_WITHOUT_SKILLS":
      return t("sharedPrompt.validationDefaultWithoutSkills", {
        defaultVar: "{{SKILL_PATH}}",
      });
  }
}

export function insertVariableAtSelection(
  current: string,
  selection: { start: number; end: number } | null,
  token: string,
): { nextText: string; nextSelection: { start: number; end: number } } {
  const len = current.length;
  const start = selection ? Math.max(0, Math.min(len, selection.start)) : len;
  const end = selection ? Math.max(start, Math.min(len, selection.end)) : len;
  const before = current.slice(0, start);
  const after = current.slice(end);
  const needsLeadSpace = before.length > 0 && !/\s$/.test(before);
  const needsTrailSpace = after.length > 0 && !/^[\s.,;:!?，。；：！？)）\]}]/.test(after);
  const inserted = `${needsLeadSpace ? " " : ""}${token}${needsTrailSpace ? " " : ""}`;
  const nextText = `${before}${inserted}${after}`;
  const caret = before.length + inserted.length;
  return { nextText, nextSelection: { start: caret, end: caret } };
}

export function useSharedPromptEditState(props: SharedPromptEditBodyProps) {
  const { kit, rpc, onPublishBusyChange, onGitPublished, onPushHost, toast } = props;
  const { t, upstreamLocale } = useFleetTranslation();
  const publish = useKitPublishController({
    rpc,
    onPublishBusyChange,
    onGitPublished,
    onPushHost,
    toast,
    t,
  });

  const baselineText = kit?.appendSystemPrompt ?? "";
  const [draftText, setDraftText] = useState<string>(baselineText);
  const [userEdited, setUserEdited] = useState(false);
  const [selection, setSelection] = useState<{ start: number; end: number } | null>(null);
  const [isFocused, setIsFocused] = useState(false);
  const [showAllSkillVars, setShowAllSkillVars] = useState(false);
  const [showUpstreamRaw, setShowUpstreamRaw] = useState(false);
  const [confirmResetUpstream, setConfirmResetUpstream] = useState(false);
  const [confirmDiscardBack, setConfirmDiscardBack] = useState(false);
  const [copiedRaw, setCopiedRaw] = useState(false);
  const [copiedPreview, setCopiedPreview] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const rawTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previewTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevBaselineRef = useRef<string>(baselineText);

  useEffect(() => {
    if (prevBaselineRef.current !== baselineText) {
      prevBaselineRef.current = baselineText;
      if (!userEdited) {
        setDraftText(baselineText);
      }
    }
  }, [baselineText, userEdited]);

  useEffect(() => {
    return () => {
      if (rawTimerRef.current) clearTimeout(rawTimerRef.current);
      if (previewTimerRef.current) clearTimeout(previewTimerRef.current);
    };
  }, []);

  return {
    t,
    upstreamLocale,
    publish,
    baselineText,
    draftText,
    setDraftText,
    userEdited,
    setUserEdited,
    selection,
    setSelection,
    isFocused,
    setIsFocused,
    showAllSkillVars,
    setShowAllSkillVars,
    showUpstreamRaw,
    setShowUpstreamRaw,
    confirmResetUpstream,
    setConfirmResetUpstream,
    confirmDiscardBack,
    setConfirmDiscardBack,
    copiedRaw,
    setCopiedRaw,
    copiedPreview,
    setCopiedPreview,
    formError,
    setFormError,
    rawTimerRef,
    previewTimerRef,
  };
}

export function deriveSharedPromptEditModel(
  props: SharedPromptEditBodyProps,
  state: ReturnType<typeof useSharedPromptEditState>,
) {
  const { kit, profiles, writable, hostModels, trialLocale } = props;
  const { t, upstreamLocale, baselineText, draftText } = state;

  const activeSkillNames = (kit?.skills ?? []).map((s) => s.name);
  const disabledSkillNames = [
    ...(kit?.disabledSkills ?? []).map((s) => s.name),
    ...(kit?.disabledUpstreamSkills ?? []).map((s) => s.name),
  ];

  const normalizedBaseline = normalizePromptDraftForCompare(baselineText);
  const normalizedDraft = normalizePromptDraftForCompare(draftText);
  const isDirty = Boolean(writable && normalizedDraft !== normalizedBaseline);

  const validationIssue = writable
    ? validatePromptDraftClient({
        draft: draftText,
        activeSkillNames,
        disabledSkillNames,
      })
    : null;
  const validationMessage = formatPromptDraftIssue(validationIssue, t);

  const effectiveSourceText = writable ? draftText : baselineText;
  const previewLocale = resolveBundlePromptLocale({
    extendsLocale: kit?.extends?.locale,
    requestedLocale: kit?.promptLocale,
    customPrompt: effectiveSourceText,
    profiles,
  });
  const preview = buildSharedPromptPreview({
    customPrompt: effectiveSourceText,
    activeSkillNames,
    disabledSkillNames,
    profiles,
    enablePaseoTools: kit?.enablePaseoTools ?? true,
    promptLocale: previewLocale,
  });

  const syncableHosts = hostModels.filter(
    (m) => !m.excluded && m.online && m.host.hasRealServerId && !m.hubPushPaused,
  );
  const cardModel = deriveSharedPromptCardModel(kit, profiles, writable, false, t);
  const droppedSkills = findDroppedUpstreamPromptSkills(kit);
  const isDroppedWarning =
    !normalizedBaseline && kit?.upstream?.warningCode === "UPSTREAM_PROMPT_DROPPED_SKILL_DISABLED";

  const isTrialMode = kit?.readOnlyCode === "TRIAL_UPSTREAM_ONLY";
  const resolvedReadOnlyMsg = kit
    ? resolveReadOnlyMessage(kit.readOnlyCode, kit.readOnlyReason, t)
    : null;
  const effectiveTrialLocale: UpstreamLocale =
    trialLocale ?? kit?.upstream?.locale ?? upstreamLocale;
  const trialLocaleOptions: ReadonlyArray<{ id: UpstreamLocale; label: string }> = [
    { id: "en", label: t("onboarding.trialLocaleEn") },
    { id: "zh-CN", label: t("onboarding.trialLocaleZh") },
  ];
  const upstreamLabel = kit?.extends?.repository
    ? shortRepo(kit.extends.repository)
    : kit?.upstream?.repository
      ? shortRepo(kit.upstream.repository)
      : t("surface.companionName");

  const displaySource = effectiveSourceText.replace(/\r\n?/g, "\n");
  const lineCount = displaySource ? displaySource.split("\n").length : 0;
  const utf8Bytes = utf8ByteLength(displaySource);
  const previewMetaText = formatSharedPromptMetaSummary(
    activeSkillNames.length,
    preview.activePersonalAgentCount,
    kit?.enablePaseoTools ?? true,
    t,
  );
  const canSave = Boolean(
    writable && kit?.baseRevision && isDirty && !validationIssue && !state.publish.isRunning,
  );

  return {
    activeSkillNames,
    disabledSkillNames,
    normalizedBaseline,
    normalizedDraft,
    isDirty,
    validationIssue,
    validationMessage,
    preview,
    syncableHosts,
    headerTags: cardModel.tags,
    droppedSkills,
    isDroppedWarning,
    isTrialMode,
    resolvedReadOnlyMsg,
    effectiveTrialLocale,
    trialLocaleOptions,
    upstreamLabel,
    lineCount,
    utf8Bytes,
    previewMetaText,
    canSave,
  };
}

export function useSharedPromptLifecycleEffects(
  props: SharedPromptEditBodyProps,
  state: ReturnType<typeof useSharedPromptEditState>,
  isDirty: boolean,
) {
  const { onDirtyChange, closeHandlerRef, onClose, toast } = props;
  const { publish, t, setConfirmDiscardBack } = state;

  useEffect(() => {
    onDirtyChange?.(isDirty);
    return () => {
      onDirtyChange?.(false);
    };
  }, [isDirty, onDirtyChange]);

  const requestClose = () => {
    if (publish.isGitSaving) {
      toast.show(t("nav.busySwitchError"));
      return;
    }
    if (isDirty) {
      setConfirmDiscardBack(true);
      return;
    }
    setConfirmDiscardBack(false);
    onClose();
  };

  useEffect(() => {
    closeHandlerRef.current = requestClose;
    return () => {
      closeHandlerRef.current = null;
    };
  }, [publish.isGitSaving, isDirty, onClose, toast]);

  return requestClose;
}

function createSharedPromptDraftActions(
  props: SharedPromptEditBodyProps,
  state: ReturnType<typeof useSharedPromptEditState>,
  model: ReturnType<typeof deriveSharedPromptEditModel>,
) {
  const { kit, writable, toast } = props;
  const {
    t,
    baselineText,
    draftText,
    setDraftText,
    setUserEdited,
    selection,
    setSelection,
    setFormError,
    setConfirmDiscardBack,
    setCopiedRaw,
    setCopiedPreview,
    rawTimerRef,
    previewTimerRef,
  } = state;
  const { preview } = model;

  const updateDraft = (next: string) => {
    setDraftText(next);
    setUserEdited(true);
    setFormError(null);
  };

  const resetDraft = () => {
    setDraftText(baselineText);
    setUserEdited(false);
    setFormError(null);
    setConfirmDiscardBack(false);
  };

  const clearDraft = () => {
    setDraftText("");
    setUserEdited(true);
    setSelection({ start: 0, end: 0 });
    setFormError(null);
  };

  const insertVariable = (token: string) => {
    const { nextText, nextSelection } = insertVariableAtSelection(draftText, selection, token);
    setDraftText(nextText);
    setUserEdited(true);
    setSelection(nextSelection);
    setFormError(null);
  };

  const adoptUpstreamIntoEditor = () => {
    if (!kit?.upstreamAppendSystemPrompt) return;
    setDraftText(kit.upstreamAppendSystemPrompt);
    setUserEdited(true);
    setFormError(null);
    toast.show(t("sharedPrompt.filledFromUpstreamToast"));
  };

  const copyRawPrompt = () => {
    const source = (writable ? draftText : baselineText) || preview.managedBlock;
    void copyText(source)
      .then(() => {
        setCopiedRaw(true);
        if (rawTimerRef.current) clearTimeout(rawTimerRef.current);
        rawTimerRef.current = setTimeout(() => setCopiedRaw(false), 2000);
        toast.show(t("sharedPrompt.copiedPromptToast"));
      })
      .catch(() => toast.error(t("common.copyFailed")));
  };

  const copyFullPreview = () => {
    void copyText(preview.managedBlock)
      .then(() => {
        setCopiedPreview(true);
        if (previewTimerRef.current) clearTimeout(previewTimerRef.current);
        previewTimerRef.current = setTimeout(() => setCopiedPreview(false), 2000);
        toast.show(t("sharedPrompt.copiedPreviewToast"));
      })
      .catch(() => toast.error(t("common.copyFailed")));
  };

  return {
    updateDraft,
    resetDraft,
    clearDraft,
    insertVariable,
    adoptUpstreamIntoEditor,
    copyRawPrompt,
    copyFullPreview,
  };
}

function createSharedPromptPublishActions(
  props: SharedPromptEditBodyProps,
  state: ReturnType<typeof useSharedPromptEditState>,
  model: ReturnType<typeof deriveSharedPromptEditModel>,
) {
  const { kit, writable } = props;
  const {
    t,
    publish,
    setDraftText,
    setUserEdited,
    setFormError,
    setConfirmDiscardBack,
    setConfirmResetUpstream,
  } = state;
  const { normalizedDraft, validationMessage, syncableHosts, resolvedReadOnlyMsg } = model;

  const executeSave = async (withFleetPush: boolean) => {
    if (publish.isRunning || !kit) return;
    if (!writable || !kit.baseRevision) {
      setFormError(resolvedReadOnlyMsg ?? t("errors.publish.READ_ONLY"));
      return;
    }
    if (validationMessage) {
      setFormError(validationMessage);
      return;
    }
    const nextValue: string | null = normalizedDraft ? normalizedDraft : null;
    const publishInput: KitPublishInputDraft = {
      baseRevision: kit.baseRevision,
      enablePaseoTools: kit.enablePaseoTools,
      appendSystemPrompt: nextValue,
      commitMessage: sanitizeCommitMessage(
        nextValue === null
          ? "chore(kit): clear private append_system_prompt"
          : "chore(kit): update shared append_system_prompt",
      ),
    };
    const targets: PushTargetSpec[] = withFleetPush
      ? syncableHosts.map((m) => ({ serverId: m.host.serverId, label: m.host.label }))
      : [];
    setFormError(null);
    setConfirmDiscardBack(false);
    setConfirmResetUpstream(false);

    await publish.run({
      publishInput,
      targets,
      onKitWritten: (nextKit) => {
        setDraftText(nextKit.appendSystemPrompt ?? "");
        setUserEdited(false);
      },
      successToast:
        nextValue === null
          ? targets.length > 0
            ? t("sharedPrompt.clearedAndSyncedToast", { count: targets.length })
            : t("sharedPrompt.clearedOnlyToast")
          : targets.length > 0
            ? t("sharedPrompt.savedAndSyncedToast", { count: targets.length })
            : t("sharedPrompt.savedOnlyToast"),
      retrySuccessToast: t("sharedPrompt.retrySuccessToast"),
    });
  };

  const executeResetToUpstream = async (withFleetPush: boolean) => {
    if (publish.isRunning || !kit || !writable || !kit.baseRevision) return;
    const publishInput: KitPublishInputDraft = {
      baseRevision: kit.baseRevision,
      enablePaseoTools: kit.enablePaseoTools,
      appendSystemPrompt: null,
      commitMessage: sanitizeCommitMessage("chore(kit): reset append_system_prompt to upstream"),
    };
    const targets: PushTargetSpec[] = withFleetPush
      ? syncableHosts.map((m) => ({ serverId: m.host.serverId, label: m.host.label }))
      : [];
    setFormError(null);
    setConfirmDiscardBack(false);
    setConfirmResetUpstream(false);

    await publish.run({
      publishInput,
      targets,
      onKitWritten: (nextKit) => {
        setDraftText(nextKit.appendSystemPrompt ?? "");
        setUserEdited(false);
      },
      successToast:
        targets.length > 0
          ? t("sharedPrompt.resetAndSyncedToast", { count: targets.length })
          : t("sharedPrompt.resetOnlyToast"),
      retrySuccessToast: t("sharedPrompt.retrySuccessToast"),
    });
  };

  return { executeSave, executeResetToUpstream };
}

export function createSharedPromptEditActions(
  props: SharedPromptEditBodyProps,
  state: ReturnType<typeof useSharedPromptEditState>,
  model: ReturnType<typeof deriveSharedPromptEditModel>,
) {
  return {
    ...createSharedPromptDraftActions(props, state, model),
    ...createSharedPromptPublishActions(props, state, model),
  };
}
