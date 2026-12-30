import { useEffect, useMemo, useState } from "react";
import { useSettings } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import {
  DEFAULT_UPSTREAM_REPOSITORY,
  PolicySchema,
  canonicalRepoId,
  policySettings,
  type EnrollmentPolicy,
} from "../shared/settings.ts";
import { publishSharedPolicy } from "./observer-state.ts";
import { createStaticTranslator, type TranslateFn } from "./i18n-resources.ts";

const defaultZhTranslator = createStaticTranslator("zh-CN");

export interface DraftPolicy {
  repository: string;
  branch: string;
  hubAutoPush: boolean;
  intervalText: string;
}

export function toDraftPolicy(values: EnrollmentPolicy): DraftPolicy {
  return {
    repository: values.repository,
    branch: values.branch,
    hubAutoPush: values.hubAutoPush,
    intervalText: String(values.intervalMinutes),
  };
}

function arePolicyDraftsEquivalent(a: DraftPolicy, b: DraftPolicy): boolean {
  return (
    a.repository.trim() === b.repository.trim() &&
    a.branch.trim() === b.branch.trim() &&
    a.hubAutoPush === b.hubAutoPush &&
    a.intervalText.trim() === b.intervalText.trim()
  );
}

function validatePolicyDraft(
  readyValues: EnrollmentPolicy | null,
  currentDraft: DraftPolicy | null,
  tr: TranslateFn,
) {
  if (!readyValues || !currentDraft) {
    return {
      errors: {} as Partial<Record<"repository" | "branch" | "interval", string>>,
      parsed: null,
    };
  }
  const errors: Partial<Record<"repository" | "branch" | "interval", string>> = {};
  const rawInterval = currentDraft.intervalText.trim();
  const parsedNum = Number(rawInterval);
  const validInterval =
    rawInterval.length > 0 && Number.isInteger(parsedNum) && parsedNum >= 1 && parsedNum <= 1440;
  const intervalRequired = currentDraft.hubAutoPush;
  const effectiveInterval = intervalRequired
    ? parsedNum
    : validInterval
      ? parsedNum
      : readyValues.intervalMinutes;

  if (!PolicySchema.safeParse({ repository: currentDraft.repository.trim() }).success) {
    errors.repository = tr("validation.policy.repositoryInvalid");
  }
  if (!PolicySchema.safeParse({ branch: currentDraft.branch.trim() }).success) {
    errors.branch = tr("validation.policy.branchInvalid");
  }
  if (intervalRequired && !validInterval) {
    errors.interval = tr("validation.policy.intervalInvalid");
  }

  const trimmedRepo = currentDraft.repository.trim();
  const isTrialRepo =
    trimmedRepo.length > 0 &&
    canonicalRepoId(trimmedRepo) === canonicalRepoId(DEFAULT_UPSTREAM_REPOSITORY);
  const { locale: prevLocale, ...baseValues } = readyValues;
  const parsed = PolicySchema.safeParse({
    ...baseValues,
    repository: trimmedRepo,
    branch: currentDraft.branch.trim(),
    hubAutoPush: currentDraft.hubAutoPush,
    intervalMinutes: effectiveInterval,
    ...(isTrialRepo && prevLocale ? { locale: prevLocale } : {}),
  });
  return { errors, parsed };
}

export interface UsePolicyDraftOptions {
  onDirtyChange?: (dirty: boolean) => void;
  onSaved?: (saved: EnrollmentPolicy) => void;
  t?: TranslateFn;
}

/**
 * Shared policy draft, validation, CAS conflict protection, and save/reset/reload hook.
 * Hook slot order is intentionally preserved (`states[0] = draft`, `states[1] = syncedRevision`)
 * for SettingsScreen & SettingsView parity.
 */
export function usePolicyDraft(options?: UsePolicyDraftOptions) {
  const tr = options?.t ?? defaultZhTranslator;
  const state = useSettings(policySettings);
  const toast = useToast();
  // Preserve states[0] === draft, states[1] === syncedRevision for predictable state layout.
  const [draft, setDraft] = useState<DraftPolicy | null>(null);
  const [syncedRevision, setSyncedRevision] = useState<string>("");
  const [resetEpoch, setResetEpoch] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);

  const readyRevision = state.status === "ready" ? state.revision : "";
  const readyValues = state.status === "ready" ? state.values : null;

  useEffect(() => {
    if (state.status !== "ready") return;
    if (!draft || (!dirty && state.revision !== syncedRevision)) {
      setDraft(toDraftPolicy(state.values));
      setSyncedRevision(state.revision);
      setResetEpoch((n) => n + 1);
      setDirty(false);
      setLocalError(null);
      setSaveFailed(false);
    }
  }, [state.status, readyRevision, dirty, syncedRevision, draft === null]);

  useEffect(() => {
    options?.onDirtyChange?.(dirty);
    return () => {
      options?.onDirtyChange?.(false);
    };
  }, [dirty, options?.onDirtyChange]);

  const currentDraft = draft ?? (readyValues ? toDraftPolicy(readyValues) : null);

  const validation = useMemo(
    () => validatePolicyDraft(readyValues, currentDraft, tr),
    [currentDraft, readyValues, tr],
  );

  const baseRevision = state.status === "ready" ? syncedRevision || state.revision : "";
  const externalChanged = Boolean(
    state.status === "ready" && dirty && syncedRevision && state.revision !== syncedRevision,
  );
  const activeDraft = currentDraft ?? (readyValues ? toDraftPolicy(readyValues) : null);
  const inputKeyPrefix = `${baseRevision}:${resetEpoch}`;
  const displayedSaveError =
    localError ??
    (state.status === "ready" ? state.saveError : null) ??
    (saveFailed ? tr("settings.policyConflictError") : null);

  function patchDraft(patch: Partial<DraftPolicy>) {
    if (state.status !== "ready") return;
    if (!syncedRevision) {
      setSyncedRevision(state.revision);
    }
    const saved = toDraftPolicy(state.values);
    const nextDraft = { ...(draft ?? saved), ...patch };
    setDraft(nextDraft);
    const nextDirty = externalChanged || !arePolicyDraftsEquivalent(nextDraft, saved);
    setDirty(nextDirty);
    setLocalError(null);
    setSaveFailed(false);
  }

  async function saveChanges(): Promise<boolean> {
    if (state.status !== "ready") return false;
    if (!validation.parsed?.success) {
      setLocalError(tr("settings.fixValidationError"));
      return false;
    }
    const savedData = validation.parsed.data;
    const ok = await state.save(savedData, baseRevision);
    if (ok) {
      publishSharedPolicy(savedData);
      setSyncedRevision("");
      setDirty(false);
      setLocalError(null);
      setSaveFailed(false);
      toast.show(tr("settings.policySaved"));
      options?.onSaved?.(savedData);
      return true;
    }
    setLocalError(null);
    setSaveFailed(true);
    toast.error(tr("settings.policySaveFailed"));
    return false;
  }

  function resetToSaved() {
    if (state.status !== "ready") return;
    setDraft(toDraftPolicy(state.values));
    setSyncedRevision(state.revision);
    setResetEpoch((n) => n + 1);
    setDirty(false);
    setLocalError(null);
    setSaveFailed(false);
  }

  async function reloadLatest() {
    await state.reload();
    setDraft(null);
    setSyncedRevision("");
    setResetEpoch((n) => n + 1);
    setDirty(false);
    setLocalError(null);
    setSaveFailed(false);
  }

  return {
    state,
    activeDraft,
    validation,
    dirty,
    externalChanged,
    displayedSaveError,
    inputKeyPrefix,
    canSave: Boolean(
      state.status === "ready" &&
        dirty &&
        !externalChanged &&
        validation.parsed?.success &&
        !state.saving,
    ),
    patchDraft,
    saveChanges,
    resetToSaved,
    reloadLatest,
  };
}
