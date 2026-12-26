import { copyText } from "@getpaseo/plugin/client/ui";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { type KitItemOrigin, sanitizeCommitMessage, utf8ByteLength } from "../shared/contracts.ts";
import { shortRepo } from "./fleet-model.ts";
import { resolveReadOnlyMessage, type UpstreamLocale, useFleetTranslation } from "./i18n.ts";
import {
  countLines,
  createNewSkillTemplate,
  normalizeSkillMarkdown,
  parseSkillFrontmatter,
  validateSkillDraft,
} from "./kit-model.ts";
import type { KitPublishInputDraft, PushTargetSpec } from "./kit-publish-runner.ts";
import type { SkillConfirmAction, SkillEditorBodyProps, SkillEditorMode } from "./skill-editor-view.tsx";
import { provenanceTagForOrigin } from "./ui-primitives.tsx";
import { useKitPublishController } from "./use-kit-publish.ts";

const useDeferredValueSafe: <T>(value: T) => T =
  typeof React.useDeferredValue === "function" ? React.useDeferredValue : (value) => value;

export function useSkillDraft({
  trialLocale,
  kit,
  originalName,
  skills,
  compact,
  writable,
  canvasWidth,
  initialDraft,
  rpc,
  onPublishBusyChange,
  onGitPublished,
  onPushHost,
  toast,
}: SkillEditorBodyProps) {
  const { t, upstreamLocale } = useFleetTranslation();
  const effectiveTrialLocale: UpstreamLocale = trialLocale ?? kit?.upstream?.locale ?? upstreamLocale;
  const trialLocaleOptions: ReadonlyArray<{ id: UpstreamLocale; label: string }> = [
    { id: "en", label: t("onboarding.trialLocaleEn") },
    { id: "zh-CN", label: t("onboarding.trialLocaleZh") },
  ];
  const isCreate = originalName === null;
  const existingSkill = useMemo(() => {
    if (!originalName) return null;
    const active = skills.find((s) => s.name === originalName);
    if (active) return active;
    const disabledLocal = kit?.disabledSkills?.find((s) => s.name === originalName);
    if (disabledLocal) {
      return {
        name: disabledLocal.name,
        skillMd: disabledLocal.skillMd,
        companionFiles: disabledLocal.companionFiles,
        sizeBytes: disabledLocal.sizeBytes,
        origin: disabledLocal.origin,
      };
    }
    const disabledUp = kit?.disabledUpstreamSkills?.find((s) => s.name === originalName);
    if (disabledUp && disabledUp.skillMd) {
      return {
        name: disabledUp.name,
        skillMd: disabledUp.skillMd,
        companionFiles: disabledUp.companionFiles,
        sizeBytes: utf8ByteLength(disabledUp.skillMd),
        origin: "upstream" as const,
      };
    }
    return null;
  }, [originalName, skills, kit?.disabledSkills, kit?.disabledUpstreamSkills]);
  const hydratedNameRef = useRef<string | null>(existingSkill?.name ?? null);

  const hasUpstream = Boolean(kit?.extends || kit?.upstream);
  const skillOrigin: KitItemOrigin | undefined =
    !isCreate && existingSkill ? existingSkill.origin : undefined;
  const isUpstreamSkill = hasUpstream && skillOrigin === "upstream";
  const isOverrideSkill = hasUpstream && skillOrigin === "override";
  const isPrivateSkill = !isCreate && !isUpstreamSkill && !isOverrideSkill;

  const canSplit =
    !compact && writable && (canvasWidth === undefined || canvasWidth === 0 || canvasWidth >= 900);

  const [skillName, setSkillName] = useState(() => originalName ?? initialDraft?.name ?? "");
  const [skillMd, setSkillMd] = useState(() =>
    originalName
      ? (existingSkill?.skillMd ?? "")
      : (initialDraft?.skillMd ?? createNewSkillTemplate("new-skill", t)),
  );
  const [editorMode, setEditorMode] = useState<SkillEditorMode>(() =>
    !writable || isUpstreamSkill ? "preview" : canSplit ? "split" : "edit",
  );
  const userSelectedModeRef = useRef(false);
  const prevWritableRef = useRef(writable);
  const [templateDirty, setTemplateDirty] = useState(() =>
    Boolean(originalName || initialDraft?.skillMd),
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<SkillConfirmAction>(null);
  const [confirmDiscardBack, setConfirmDiscardBack] = useState(false);

  const publish = useKitPublishController({
    rpc,
    onPublishBusyChange,
    onGitPublished,
    onPushHost,
    toast,
    t,
  });
  return {
    isCreate,
    existingSkill,
    hydratedNameRef,
    setSkillName,
    setSkillMd,
    setTemplateDirty,
    hasUpstream,
    userSelectedModeRef,
    setEditorMode,
    prevWritableRef,
    isUpstreamSkill,
    canSplit,
    skillMd,
    skillName,
    templateDirty,
    publish,
    confirmDiscardBack,
    setConfirmDiscardBack,
    t,
    skillOrigin,
    setFormError,
    setConfirmAction,
    editorMode,
    isOverrideSkill,
    confirmAction,
    formError,
    isPrivateSkill,
    trialLocaleOptions,
    effectiveTrialLocale,
  };
}

export function useSkillEditing(
  {
    isCreate,
    existingSkill,
    hydratedNameRef,
    setSkillName,
    setSkillMd,
    setTemplateDirty,
    hasUpstream,
    userSelectedModeRef,
    setEditorMode,
    prevWritableRef,
    isUpstreamSkill,
    canSplit,
    skillMd,
    skillName,
    templateDirty,
    publish,
    confirmDiscardBack,
    setConfirmDiscardBack,
    t,
    skillOrigin,
  }: ReturnType<typeof useSkillDraft>,
  { writable, onDirtyChange, toast, onClose, closeHandlerRef, hostModels, kit }: SkillEditorBodyProps,
) {
  // Hydrate if skill arrives after cold mount.
  useEffect(() => {
    if (isCreate || !existingSkill) return;
    if (hydratedNameRef.current === existingSkill.name) return;
    hydratedNameRef.current = existingSkill.name;
    setSkillName(existingSkill.name);
    setSkillMd(existingSkill.skillMd);
    setTemplateDirty(true);
    if (hasUpstream && existingSkill.origin === "upstream" && !userSelectedModeRef.current) {
      setEditorMode("preview");
    }
  }, [isCreate, existingSkill, hasUpstream]);

  // Upgrade out of read-only preview once background write-probe confirms writable (for non-upstream skills).
  useEffect(() => {
    const wasWritable = prevWritableRef.current;
    prevWritableRef.current = writable;
    if (!wasWritable && writable && !userSelectedModeRef.current && !isUpstreamSkill) {
      setEditorMode(canSplit ? "split" : "edit");
    }
  }, [writable, canSplit, isUpstreamSkill]);

  const deferredSkillMd = useDeferredValueSafe(skillMd);
  const normalizedSkillMd = useMemo(() => normalizeSkillMarkdown(skillMd), [skillMd]);
  const skillStats = useMemo(
    () => ({
      bytes: utf8ByteLength(skillMd),
      lines: countLines(skillMd),
    }),
    [skillMd],
  );
  const parsedPreview = useMemo(() => parseSkillFrontmatter(deferredSkillMd), [deferredSkillMd]);

  const isDirty = useMemo(() => {
    if (isCreate) return Boolean(skillName.trim() || templateDirty);
    if (!existingSkill) return false;
    return normalizeSkillMarkdown(existingSkill.skillMd) !== normalizedSkillMd;
  }, [isCreate, skillName, templateDirty, existingSkill, normalizedSkillMd]);

  const activeDirty = isDirty && (publish.state.phase === "idle" || publish.state.phase === "error");

  useEffect(() => {
    onDirtyChange?.(activeDirty);
    return () => {
      onDirtyChange?.(false);
    };
  }, [activeDirty, onDirtyChange]);

  useEffect(() => {
    if (confirmDiscardBack && !activeDirty) {
      setConfirmDiscardBack(false);
    }
  }, [confirmDiscardBack, activeDirty]);

  const requestClose = () => {
    if (publish.isGitSaving) {
      toast.error(t("skillEdit.busyWaitError"));
      return;
    }
    if (activeDirty) {
      setConfirmDiscardBack(true);
      return;
    }
    onClose();
  };

  useEffect(() => {
    closeHandlerRef.current = requestClose;
    return () => {
      closeHandlerRef.current = null;
    };
  }, [publish.isGitSaving, activeDirty, onClose, toast]);

  const syncableHosts = useMemo(
    () =>
      hostModels.filter((m) => !m.excluded && m.online && m.host.hasRealServerId && !m.hubPushPaused),
    [hostModels],
  );

  const provenanceTag = provenanceTagForOrigin(skillOrigin, hasUpstream, t);
  const isTrialMode = kit?.readOnlyCode === "TRIAL_UPSTREAM_ONLY";
  const resolvedReadOnlyMsg = kit
    ? resolveReadOnlyMessage(kit.readOnlyCode, kit.readOnlyReason, t)
    : null;
  const upstreamLabel = kit?.extends?.repository
    ? shortRepo(kit.extends.repository)
    : kit?.upstream?.repository
      ? shortRepo(kit.upstream.repository)
      : t("surface.companionName");
  return {
    resolvedReadOnlyMsg,
    syncableHosts,
    skillStats,
    isDirty,
    activeDirty,
    parsedPreview,
    upstreamLabel,
    requestClose,
    isTrialMode,
    provenanceTag,
  };
}

export function createSkillSaveAction(
  {
    publish,
    setFormError,
    t,
    skillName,
    skillMd,
    setConfirmAction,
    setConfirmDiscardBack,
  }: ReturnType<typeof useSkillDraft>,
  { kit, writable, originalName, skills, onClose }: SkillEditorBodyProps,
  { resolvedReadOnlyMsg, syncableHosts }: ReturnType<typeof useSkillEditing>,
) {
  async function executeSave(withFleetPush: boolean, forceFreezeOverride = false) {
    if (publish.isRunning || !kit) return;
    if (!writable || !kit.baseRevision) {
      setFormError(resolvedReadOnlyMsg ?? t("skillEdit.readOnlyCannotSave"));
      return;
    }
    const trimmedName = skillName.trim();
    const hiddenSkillNames = (kit.disabledUpstreamSkills ?? []).map((s) => s.name);
    if (trimmedName !== originalName && hiddenSkillNames.includes(trimmedName)) {
      setFormError(t("validation.skill.nameHiddenDuplicate", { name: trimmedName }));
      return;
    }
    const disabledLocalNames = (kit.disabledSkills ?? []).map((s) => s.name);
    const err = validateSkillDraft(
      trimmedName,
      skillMd,
      [...skills.map((s) => s.name), ...disabledLocalNames, ...hiddenSkillNames],
      originalName ?? undefined,
      t,
    );
    if (err) {
      setFormError(err);
      return;
    }
    const normalizedMd = normalizeSkillMarkdown(skillMd);
    const wasDisabledLocal = Boolean(originalName && disabledLocalNames.includes(originalName));
    // Delta-first CoW skill publish: OMIT `profiles`!
    const publishInput: KitPublishInputDraft = {
      baseRevision: kit.baseRevision,
      enablePaseoTools: kit.enablePaseoTools,
      ...(wasDisabledLocal ? { disabledSkills: disabledLocalNames } : {}),
      upsertedSkills: [{ name: trimmedName, skillMd: normalizedMd }],
      deletedSkills: [],
      commitMessage: sanitizeCommitMessage(
        originalName
          ? forceFreezeOverride
            ? `chore(kit): override skill ${trimmedName}`
            : `chore(kit): update skill ${trimmedName}`
          : `chore(kit): add skill ${trimmedName}`,
      ),
    };
    const targets: PushTargetSpec[] = withFleetPush
      ? syncableHosts.map((m) => ({ serverId: m.host.serverId, label: m.host.label }))
      : [];
    setFormError(null);
    setConfirmAction(null);
    setConfirmDiscardBack(false);

    await publish.run({
      publishInput,
      targets,
      successToast: forceFreezeOverride
        ? targets.length > 0
          ? t("provenance.convertedOverrideAndSynced", {
              name: trimmedName,
              count: targets.length,
            })
          : t("provenance.convertedOverrideOnly", { name: trimmedName })
        : targets.length > 0
          ? t("skillEdit.savedNamedAndSynced", { name: trimmedName, count: targets.length })
          : t("skillEdit.savedNamedOnly", { name: trimmedName }),
      retrySuccessToast: t("skillEdit.saveRetrySuccess"),
      onAllSucceeded: onClose,
    });
  }
  return { executeSave };
}

export function createSkillFileActions(
  { publish, setConfirmAction, setConfirmDiscardBack, t, skillMd }: ReturnType<typeof useSkillDraft>,
  { kit, originalName, skills, onClose, writable, toast }: SkillEditorBodyProps,
  { syncableHosts }: ReturnType<typeof useSkillEditing>,
) {
  async function executeDelete(withFleetPush: boolean) {
    const isDisabledLocal = Boolean(
      originalName && (kit?.disabledSkills ?? []).some((s) => s.name === originalName),
    );
    if (
      publish.isRunning ||
      !kit ||
      !kit.baseRevision ||
      !originalName ||
      (!isDisabledLocal && skills.length <= 1)
    ) {
      return;
    }
    const delName = originalName;
    // Delta-first CoW skill delete: OMIT `profiles`!
    const publishInput: KitPublishInputDraft = {
      baseRevision: kit.baseRevision,
      enablePaseoTools: kit.enablePaseoTools,
      upsertedSkills: [],
      deletedSkills: [delName],
      commitMessage: sanitizeCommitMessage(`chore(kit): remove skill ${delName}`),
    };
    const targets: PushTargetSpec[] = withFleetPush
      ? syncableHosts.map((m) => ({ serverId: m.host.serverId, label: m.host.label }))
      : [];
    setConfirmAction(null);
    setConfirmDiscardBack(false);

    await publish.run({
      publishInput,
      targets,
      successToast:
        targets.length > 0
          ? t("skillEdit.deletedNamedAndSynced", { name: delName, count: targets.length })
          : t("skillEdit.deletedNamedOnly", { name: delName }),
      retrySuccessToast: t("skillEdit.deleteRetrySuccess"),
      onAllSucceeded: onClose,
    });
  }

  async function executeResetToUpstream(withFleetPush: boolean) {
    if (publish.isRunning || !kit || !kit.baseRevision || !originalName || !writable) return;
    const targetName = originalName;
    const publishInput: KitPublishInputDraft = {
      baseRevision: kit.baseRevision,
      enablePaseoTools: kit.enablePaseoTools,
      upsertedSkills: [],
      deletedSkills: [],
      resetSkills: [targetName],
      commitMessage: sanitizeCommitMessage(`chore(kit): reset skill ${targetName} to upstream`),
    };
    const targets: PushTargetSpec[] = withFleetPush
      ? syncableHosts.map((m) => ({ serverId: m.host.serverId, label: m.host.label }))
      : [];
    setConfirmAction(null);
    setConfirmDiscardBack(false);

    await publish.run({
      publishInput,
      targets,
      successToast:
        targets.length > 0
          ? t("skillEdit.resetNamedAndSynced", { name: targetName, count: targets.length })
          : t("skillEdit.resetNamedOnly", { name: targetName }),
      retrySuccessToast: t("skillEdit.resetRetrySuccess"),
      onAllSucceeded: onClose,
    });
  }

  async function executeHideUpstream(withFleetPush: boolean) {
    if (
      publish.isRunning ||
      !kit ||
      !kit.baseRevision ||
      !originalName ||
      !writable ||
      skills.length <= 1
    ) {
      return;
    }
    const hideName = originalName;
    const nextDisabled = [
      ...new Set([...(kit.disabledUpstreamSkills ?? []).map((s) => s.name), hideName]),
    ];
    const publishInput: KitPublishInputDraft = {
      baseRevision: kit.baseRevision,
      enablePaseoTools: kit.enablePaseoTools,
      upsertedSkills: [],
      deletedSkills: [],
      disabledUpstreamSkills: nextDisabled,
      commitMessage: sanitizeCommitMessage(`chore(kit): hide upstream skill ${hideName}`),
    };
    const targets: PushTargetSpec[] = withFleetPush
      ? syncableHosts.map((m) => ({ serverId: m.host.serverId, label: m.host.label }))
      : [];
    setConfirmAction(null);
    setConfirmDiscardBack(false);

    await publish.run({
      publishInput,
      targets,
      successToast:
        targets.length > 0
          ? t("skillEdit.hiddenNamedAndSynced", { name: hideName, count: targets.length })
          : t("skillEdit.hiddenNamedOnly", { name: hideName }),
      retrySuccessToast: t("skillEdit.hideRetrySuccess"),
      onAllSucceeded: onClose,
    });
  }

  function handleCopySkill() {
    void copyText(skillMd)
      .then(() => toast.show(t("skillEdit.copiedMarkdown")))
      .catch(() => toast.error(t("common.copyFailed")));
  }
  return { handleCopySkill, executeResetToUpstream, executeHideUpstream, executeDelete };
}

export function getSkillEditorOptions(
  { writable, skills, compact }: SkillEditorBodyProps,
  {
    editorMode,
    canSplit,
    publish,
    existingSkill,
    isCreate,
    skillName,
    skillMd,
    isUpstreamSkill,
  }: ReturnType<typeof useSkillDraft>,
  { skillStats, isDirty }: ReturnType<typeof useSkillEditing>,
) {
  const effectiveMode: SkillEditorMode = !writable
    ? "preview"
    : editorMode === "split" && !canSplit
      ? "edit"
      : editorMode;
  const isSplitActive = effectiveMode === "split" && !publish.isActive;
  const bytes = skillStats.bytes;
  const overLimit = bytes > 256 * 1024;
  const companionFiles = existingSkill?.companionFiles ?? [];
  const canRemoveOrHide = Boolean(writable && !isCreate && skills.length > 1);
  const canSave = !overLimit && (isCreate ? Boolean(skillName.trim() && skillMd.trim()) : isDirty);
  const isSavingAsOverride = isUpstreamSkill && isDirty;
  const modeChoices: readonly SkillEditorMode[] = canSplit
    ? (["edit", "split", "preview"] as const)
    : (["edit", "preview"] as const);
  const hPad = compact ? 14 : 28;
  return {
    effectiveMode,
    modeChoices,
    hPad,
    bytes,
    overLimit,
    companionFiles,
    canRemoveOrHide,
    isSavingAsOverride,
    canSave,
    isSplitActive,
  };
}
