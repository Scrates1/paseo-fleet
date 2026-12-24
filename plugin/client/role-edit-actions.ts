import type React from "react";
import { type HubKitGetOutput, sanitizeCommitMessage } from "../shared/contracts.ts";
import type { KitProfileOverride } from "../shared/kit-profile.ts";
import { formatProviderLabel, resolveModeIdForProvider } from "../shared/remote-ops.ts";
import type { HostViewModel } from "./fleet-model.ts";
import type { TranslateFn } from "./i18n.ts";
import { type KitProfile, normalizeRoleForSave, validateRoleDraft } from "./kit-model.ts";
import type { KitPublishInputDraft, PushTargetSpec } from "./kit-publish-runner.ts";
import type { ModelProviderCatalog } from "./model-config-form.tsx";
import { buildHostProviderCatalog, resolveProviderModeMetaFromCatalog } from "./model-config-form.tsx";
import { buildRolePushTargets, stripTransientOrigin } from "./role-edit-model.ts";
import type { PendingLeaveAction, RoleConfirmAction, RoleEditViewProps } from "./role-edit-view.tsx";
import {
  type HostOverrideDraft,
  type OtherBlockedRoleInfo,
  initialHostDraftForRole,
} from "./role-hosts-section.tsx";
import type { RoleModels } from "./role-models.ts";
import type { KitPublishController } from "./use-kit-publish.ts";

export function createRoleValidation({
  preserveReasoning,
  kit,
  roleForm,
  effectiveRoleId,
  existingRole,
  setFormError,
  t,
  fleetProviderCatalog,
}: {
  kit: HubKitGetOutput | null;
  roleForm: KitProfile;
  preserveReasoning: boolean;
  effectiveRoleId: string;
  existingRole: KitProfile | null;
  setFormError: React.Dispatch<React.SetStateAction<string | null>>;
  t: TranslateFn;
  fleetProviderCatalog: ModelProviderCatalog;
}) {
  function buildValidatedNormalizedRole(): KitProfile | null {
    if (!kit) return null;
    const candidate: Partial<KitProfile> = { ...roleForm, id: effectiveRoleId };
    delete candidate.origin;
    const hiddenIds = (kit.disabledUpstreamProfiles ?? []).map((p) => p.id);
    if (effectiveRoleId !== existingRole?.id && hiddenIds.includes(effectiveRoleId)) {
      setFormError(t("validation.role.idHiddenDuplicate", { id: effectiveRoleId }));
      return null;
    }
    const existingIds = [...kit.profiles.map((p) => p.id), ...hiddenIds];
    const err = validateRoleDraft(candidate, existingIds, existingRole?.id, t);
    if (err) {
      setFormError(err);
      return null;
    }
    const normalized = stripTransientOrigin(normalizeRoleForSave(candidate));
    const provEntry = fleetProviderCatalog.providers.find((p) => p.id === normalized.provider);
    const savedModelObj = provEntry?.models.find((m) => m.id === normalized.model);
    // Preserve a role's chosen level when its cached device catalog lacks options.
    if (!preserveReasoning && savedModelObj && savedModelObj.thinkingOptions.length === 0) {
      delete normalized.thinkingOptionId;
    }
    const modeMeta = resolveProviderModeMetaFromCatalog(fleetProviderCatalog, normalized.provider);
    if (
      normalized.modeId &&
      modeMeta.modes.length > 0 &&
      !modeMeta.modes.some((m) => m.id === normalized.modeId)
    ) {
      const provLabel = formatProviderLabel(normalized.provider, provEntry?.label);
      const validList = modeMeta.modes.map((m) => m.label || m.id).join(" / ");
      setFormError(
        t("roleEdit.unsupportedProviderMode", {
          provider: provLabel,
          mode: normalized.modeId,
          valid: validList,
        }),
      );
      return null;
    }
    return normalized;
  }
  return buildValidatedNormalizedRole;
}

export function createOverridePatchBuilder({ t }: { t: TranslateFn }) {
  function buildHostOverridePatch(
    hostModel: HostViewModel,
    draft: HostOverrideDraft,
    targetRole: KitProfile,
  ): Record<string, KitProfileOverride | null> | undefined {
    const targetId = targetRole.id;
    if (draft.mode === "default") {
      return { [targetId]: null };
    }
    const cfg = draft.config;
    if (!cfg.provider.trim() || !cfg.model.trim()) return undefined;
    const hostCatalog = buildHostProviderCatalog(hostModel.live, t);
    const provEntry = hostCatalog.providers.find((p) => p.id === cfg.provider.trim());
    const modelObj = provEntry?.models.find((m) => m.id === cfg.model.trim());
    const nextThinking =
      modelObj && modelObj.thinkingOptions.length === 0 ? null : cfg.thinkingOptionId.trim() || null;
    const nextMode = cfg.modeId.trim() || null;
    const modeChanged =
      cfg.provider.trim() !== targetRole.provider || nextMode !== (targetRole.modeId ?? null);
    return {
      [targetId]: {
        provider: cfg.provider.trim(),
        model: cfg.model.trim(),
        thinkingOptionId: nextThinking,
        ...(modeChanged ? { modeId: nextMode } : {}),
      },
    };
  }
  return buildHostOverridePatch;
}

interface RoleSaveActionInputs {
  models: RoleModels;
  publish: KitPublishController;
  kit: HubKitGetOutput | null;
  setFormError: React.Dispatch<React.SetStateAction<string | null>>;
  setConfirmAction: React.Dispatch<React.SetStateAction<RoleConfirmAction>>;
  setPendingLeave: React.Dispatch<React.SetStateAction<PendingLeaveAction | null>>;
  isCreate: boolean;
  sharedDirty: boolean;
  dirtyHostServerIds: string[];
  onClose: RoleEditViewProps["onClose"];
  writable: RoleEditViewProps["writable"];
  resolvedReadOnlyMsg: string | null;
  t: TranslateFn;
  hostDrafts: Record<string, HostOverrideDraft>;
  hostModels: RoleEditViewProps["hostModels"];
  buildValidatedNormalizedRole: () => KitProfile | null;
  existingRole: KitProfile | null;
  syncableHosts: HostViewModel[];
  buildHostOverridePatch: (
    hostModel: HostViewModel,
    draft: HostOverrideDraft,
    targetRole: KitProfile,
  ) => Record<string, KitProfileOverride | null> | undefined;
  onClearHostRoleOverride: RoleEditViewProps["onClearHostRoleOverride"];
}

export function createRoleSaveAction({
  models,
  publish,
  kit,
  setFormError,
  setConfirmAction,
  setPendingLeave,
  isCreate,
  sharedDirty,
  dirtyHostServerIds,
  onClose,
  writable,
  resolvedReadOnlyMsg,
  t,
  hostDrafts,
  hostModels,
  buildValidatedNormalizedRole,
  existingRole,
  syncableHosts,
  buildHostOverridePatch,
  onClearHostRoleOverride,
}: RoleSaveActionInputs) {
  async function executeSave(withFleetPush: boolean, forceOverrideSnapshot = false) {
    if (publish.isRunning || !kit) return;
    setFormError(null);
    setConfirmAction(null);
    setPendingLeave(null);

    const needsGit = isCreate || sharedDirty || forceOverrideSnapshot;
    const dirtyHosts = dirtyHostServerIds;

    if (!needsGit && dirtyHosts.length === 0) {
      onClose();
      return;
    }

    if (needsGit && models.blocked) {
      setFormError(t(models.stale ? "models.stale" : models.editor ? "models.pending" : "roleEdit.readOnlyCannotEdit"));
      return;
    }
    if (needsGit && !writable) {
      setFormError(resolvedReadOnlyMsg ?? t("roleEdit.readOnlyCannotEdit"));
      return;
    }

    for (const sid of dirtyHosts) {
      const hd = hostDrafts[sid];
      const hm = hostModels.find((m) => m.host.serverId === sid);
      if (hd?.mode === "custom" && (!hd.config.provider.trim() || !hd.config.model.trim())) {
        setFormError(t("roleEdit.hostIncompleteModel", { host: hm?.host.label ?? sid }));
        return;
      }
    }

    let publishInput: KitPublishInputDraft | null = null;
    let targetRole: KitProfile;

    if (needsGit) {
      const normalized = buildValidatedNormalizedRole();
      if (!normalized) return;
      targetRole = normalized;
      if (!kit.baseRevision) {
        setFormError(t("roleEdit.repoNotSyncedYet"));
        return;
      }
      // Delta-first CoW publish: NEVER send full `profiles` array!
      publishInput = {
        baseRevision: kit.baseRevision,
        enablePaseoTools: kit.enablePaseoTools,
        ...models.fields(normalized.id),
        upsertedProfiles: [normalized],
        upsertedSkills: [],
        deletedSkills: [],
        commitMessage: sanitizeCommitMessage(
          isCreate
            ? `chore(kit): add role ${normalized.id}`
            : forceOverrideSnapshot
              ? `chore(kit): override role ${normalized.id}`
              : `chore(kit): update role ${normalized.id}`,
        ),
      };
    } else {
      if (!existingRole) return;
      targetRole = existingRole;
    }

    const targets = buildRolePushTargets({
      existingRole,
      needsGit,
      targetRole,
      withFleetPush,
      syncableHosts,
      dirtyHosts,
      hostModels,
      hostDrafts,
      buildHostOverridePatch,
    });

    const roleIdToClear = targetRole.id;
    const successToast = !needsGit
      ? t("roleEdit.hostOnlyApplied", { name: targetRole.name, count: targets.length })
      : forceOverrideSnapshot
        ? targets.length > 0
          ? t("provenance.convertedOverrideAndSynced", {
              name: targetRole.name,
              count: targets.length,
            })
          : t("provenance.convertedOverrideOnly", { name: targetRole.name })
        : targets.length > 0
          ? t("roleEdit.roleSavedAndSyncedNamed", { name: targetRole.name, count: targets.length })
          : t("roleEdit.roleSavedOnlyNamed", { name: targetRole.name });

    await publish.run({
      publishInput,
      targets,
      onHostSucceeded: (sid) => onClearHostRoleOverride(sid, roleIdToClear),
      successToast,
      retrySuccessToast: forceOverrideSnapshot
        ? t("provenance.convertSuccessRetry")
        : t("publish.retryHostSuccessToast"),
      onAllSucceeded: onClose,
    });
  }
  return executeSave;
}

export function createAutoFillAction({
  publish,
  kit,
  existingRole,
  hostModels,
  setFormError,
  setConfirmAction,
  setPendingLeave,
  t,
  hostDrafts,
  buildHostOverridePatch,
  onClearHostRoleOverride,
  onClose,
}: {
  publish: KitPublishController;
  kit: HubKitGetOutput | null;
  existingRole: KitProfile | null;
  hostModels: RoleEditViewProps["hostModels"];
  setFormError: React.Dispatch<React.SetStateAction<string | null>>;
  setConfirmAction: React.Dispatch<React.SetStateAction<RoleConfirmAction>>;
  setPendingLeave: React.Dispatch<React.SetStateAction<PendingLeaveAction | null>>;
  t: TranslateFn;
  hostDrafts: Record<string, HostOverrideDraft>;
  buildHostOverridePatch: (
    hostModel: HostViewModel,
    draft: HostOverrideDraft,
    targetRole: KitProfile,
  ) => Record<string, KitProfileOverride | null> | undefined;
  onClearHostRoleOverride: RoleEditViewProps["onClearHostRoleOverride"];
  onClose: RoleEditViewProps["onClose"];
}) {
  async function executeAutoFillOthersAndApply(
    serverId: string,
    otherBlockedRoles: readonly OtherBlockedRoleInfo[],
  ) {
    if (publish.isRunning || !kit || !existingRole) return;
    const hostModel = hostModels.find((m) => m.host.serverId === serverId);
    if (!hostModel || !hostModel.live) return;
    setFormError(null);
    setConfirmAction(null);
    setPendingLeave(null);

    const hostCatalog = buildHostProviderCatalog(hostModel.live, t);
    const draft = hostDrafts[serverId] ?? initialHostDraftForRole(hostModel, existingRole);
    if (draft.mode === "custom" && (!draft.config.provider.trim() || !draft.config.model.trim())) {
      setFormError(t("roleEdit.hostIncompleteModel", { host: hostModel.host.label }));
      return;
    }

    const currentPatch = buildHostOverridePatch(hostModel, draft, existingRole) ?? {};
    const mergedPatch: Record<string, KitProfileOverride | null> = { ...currentPatch };
    const roleIdsToClear = new Set<string>([existingRole.id]);
    for (const item of otherBlockedRoles) {
      const sug = item.suggestedMatch;
      if (!sug || !sug.provider.trim() || !sug.model.trim()) continue;
      const nextProv = sug.provider.trim();
      const nextModel = sug.model.trim();
      const modeMeta = resolveProviderModeMetaFromCatalog(hostCatalog, nextProv);
      const nextMode =
        sug.modeId?.trim() || resolveModeIdForProvider(item.role.expectedModeId, modeMeta) || null;
      const modeChanged =
        nextProv !== item.role.expectedProvider || nextMode !== (item.role.expectedModeId ?? null);
      mergedPatch[item.role.id] = {
        provider: nextProv,
        model: nextModel,
        thinkingOptionId: sug.thinkingOptionId ?? null,
        ...(modeChanged ? { modeId: nextMode } : {}),
      };
      roleIdsToClear.add(item.role.id);
    }

    await publish.run({
      publishInput: null,
      targets: [
        {
          serverId,
          label: hostModel.host.label,
          overridePatch: mergedPatch,
        },
      ],
      onHostSucceeded: (sid) => {
        for (const rid of roleIdsToClear) {
          onClearHostRoleOverride(sid, rid);
        }
      },
      successToast: t("roleEdit.hostOnlyApplied", { name: existingRole.name, count: 1 }),
      retrySuccessToast: t("publish.retryHostSuccessToast"),
      onAllSucceeded: onClose,
    });
  }
  return executeAutoFillOthersAndApply;
}

export function createRoleRemovalActions({
  models,
  publish,
  kit,
  existingRole,
  canRemoveOrHide,
  setConfirmAction,
  setPendingLeave,
  syncableHosts,
  onClearHostRoleOverride,
  t,
  onClose,
  writable,
}: {
  publish: KitPublishController;
  kit: HubKitGetOutput | null;
  existingRole: KitProfile | null;
  models: RoleModels;
  canRemoveOrHide: boolean;
  setConfirmAction: React.Dispatch<React.SetStateAction<RoleConfirmAction>>;
  setPendingLeave: React.Dispatch<React.SetStateAction<PendingLeaveAction | null>>;
  syncableHosts: HostViewModel[];
  onClearHostRoleOverride: RoleEditViewProps["onClearHostRoleOverride"];
  t: TranslateFn;
  onClose: RoleEditViewProps["onClose"];
  writable: RoleEditViewProps["writable"];
}) {
  async function executeDelete(withFleetPush: boolean) {
    if (models.blocked || publish.isRunning || !kit || !existingRole || !kit.baseRevision || !canRemoveOrHide) return;
    setConfirmAction(null);
    setPendingLeave(null);
    const delId = existingRole.id;
    const delName = existingRole.name;
    // Delta-first CoW delete: omit `profiles`!
    const publishInput: KitPublishInputDraft = {
      baseRevision: kit.baseRevision,
      enablePaseoTools: kit.enablePaseoTools,
      ...models.fields(delId, true),
      deletedProfiles: [delId],
      upsertedSkills: [],
      deletedSkills: [],
      commitMessage: sanitizeCommitMessage(`chore(kit): remove role ${delId}`),
    };
    const targets: PushTargetSpec[] = withFleetPush
      ? syncableHosts.map((m) => ({ serverId: m.host.serverId, label: m.host.label }))
      : [];
    await publish.run({
      publishInput,
      targets,
      onHostSucceeded: (sid) => onClearHostRoleOverride(sid, delId),
      successToast:
        targets.length > 0
          ? t("roleEdit.roleDeletedAndSyncedNamed", { name: delName, count: targets.length })
          : t("roleEdit.roleDeletedOnlyNamed", { name: delName }),
      retrySuccessToast: t("roleEdit.roleDeleteRetrySuccess"),
      onAllSucceeded: onClose,
    });
  }

  async function executeResetToUpstream(withFleetPush: boolean) {
    if (models.blocked || publish.isRunning || !kit || !existingRole || !kit.baseRevision || !writable) return;
    setConfirmAction(null);
    setPendingLeave(null);
    const targetId = existingRole.id;
    const publishInput: KitPublishInputDraft = {
      baseRevision: kit.baseRevision,
      enablePaseoTools: kit.enablePaseoTools,
      ...models.fields(targetId, true),
      resetProfiles: [targetId],
      upsertedSkills: [],
      deletedSkills: [],
      commitMessage: sanitizeCommitMessage(`chore(kit): reset role ${targetId} to upstream`),
    };
    const targets: PushTargetSpec[] = withFleetPush
      ? syncableHosts.map((m) => ({ serverId: m.host.serverId, label: m.host.label }))
      : [];
    await publish.run({
      publishInput,
      targets,
      onHostSucceeded: (sid) => onClearHostRoleOverride(sid, targetId),
      successToast:
        targets.length > 0
          ? t("roleEdit.resetAndSynced", { count: targets.length })
          : t("roleEdit.resetOnly"),
      retrySuccessToast: t("roleEdit.roleResetRetrySuccess"),
      onAllSucceeded: onClose,
    });
  }

  async function executeHideUpstream(withFleetPush: boolean) {
    if (models.blocked || publish.isRunning || !kit || !existingRole || !kit.baseRevision || !canRemoveOrHide) return;
    setConfirmAction(null);
    setPendingLeave(null);
    const hideId = existingRole.id;
    const nextDisabled = [
      ...new Set([...(kit.disabledUpstreamProfiles ?? []).map((p) => p.id), hideId]),
    ];
    const publishInput: KitPublishInputDraft = {
      baseRevision: kit.baseRevision,
      enablePaseoTools: kit.enablePaseoTools,
      ...models.fields(hideId, true),
      disabledUpstreamProfiles: nextDisabled,
      upsertedSkills: [],
      deletedSkills: [],
      commitMessage: sanitizeCommitMessage(`chore(kit): hide upstream role ${hideId}`),
    };
    const targets: PushTargetSpec[] = withFleetPush
      ? syncableHosts.map((m) => ({ serverId: m.host.serverId, label: m.host.label }))
      : [];
    await publish.run({
      publishInput,
      targets,
      onHostSucceeded: (sid) => onClearHostRoleOverride(sid, hideId),
      successToast:
        targets.length > 0
          ? t("roleEdit.hiddenAndSynced", { count: targets.length })
          : t("roleEdit.hiddenOnly"),
      retrySuccessToast: t("roleEdit.roleHideRetrySuccess"),
      onAllSucceeded: onClose,
    });
  }
  return { executeDelete, executeResetToUpstream, executeHideUpstream };
}
