import { copyText, type useToast } from "@getpaseo/plugin/client/ui";
import type React from "react";
import type { KitSkillItem } from "../shared/contracts.ts";
import {
  DEFAULT_UPSTREAM_BRANCH,
  DEFAULT_UPSTREAM_REPOSITORY,
  type EnrollmentPolicy,
} from "../shared/settings.ts";
import { generateDuplicateSkillSlug } from "./dashboard-model.ts";
import type { Destination } from "./dashboard-transition.ts";
import type { PromptEditorState, RoleEditorState, SkillEditorState } from "./dashboard.tsx";
import type { TranslateFn, UpstreamLocale } from "./i18n.ts";
import type { KitProfile } from "./kit-model.ts";
import type { KitStoreState } from "./kit-store.ts";
import { resolveSharedPromptCopyPayload } from "./shared-prompt-section.tsx";
import type { useFleetController, UseFleetControllerOptions } from "./use-fleet-controller.ts";
import type { useRoleReorderController } from "./use-role-reorder.ts";
import type { WorkspaceNav } from "./workspace-nav-rail.tsx";

export function handleSameTabRolesClick(roleReorder: ReturnType<typeof useRoleReorderController>) {
  if (roleReorder.publish.isRunning || roleReorder.dirty) return;
  if (roleReorder.priority?.inlineOpen) {
    roleReorder.priority.cancelInline();
    return;
  }
  const orderMode =
    roleReorder.orderModeActive ?? Boolean(roleReorder.active && !roleReorder.priority);
  if (orderMode) roleReorder.cancel();
}

interface EditorActionContext {
  setRoleEditor: React.Dispatch<React.SetStateAction<RoleEditorState>>;
  setRoleDirty: React.Dispatch<React.SetStateAction<boolean>>;
  setPromptEditor: React.Dispatch<React.SetStateAction<PromptEditorState>>;
  setPromptDirty: React.Dispatch<React.SetStateAction<boolean>>;
  setPromptCopied: React.Dispatch<React.SetStateAction<boolean>>;
  promptCopyTimerRef: React.RefObject<ReturnType<typeof setTimeout> | null>;
  setPendingNav: React.Dispatch<React.SetStateAction<Destination | null>>;
  setSkillEditor: React.Dispatch<React.SetStateAction<SkillEditorState>>;
  setSkillDirty: React.Dispatch<React.SetStateAction<boolean>>;
  fleet: ReturnType<typeof useFleetController>;
  kitStore: KitStoreState;
  kitProfiles: KitProfile[];
  toast: ReturnType<typeof useToast>;
  t: TranslateFn;
  nextCreateKeyRef: React.RefObject<number>;
  kitSkillsList: KitSkillItem[];
}

export function createEditorActions({
  setRoleEditor,
  setRoleDirty,
  setPromptEditor,
  setPromptDirty,
  setPromptCopied,
  promptCopyTimerRef,
  setPendingNav,
  setSkillEditor,
  setSkillDirty,
  fleet,
  kitStore,
  kitProfiles,
  toast,
  t,
  nextCreateKeyRef,
  kitSkillsList,
}: EditorActionContext) {
  function closeRoleDetail() {
    setRoleEditor({ open: false });
    setRoleDirty(false);
    setPendingNav(null);
  }

  function closePromptDetail() {
    setPromptEditor({ open: false });
    setPromptDirty(false);
    setPendingNav(null);
  }

  function openSharedPrompt() {
    if (!kitStore.kit) {
      toast.show(t("nav.loadingKitWait"));
      return;
    }
    setPromptDirty(false);
    setPromptEditor({ open: true });
  }

  function copySharedPromptFromCard() {
    if (!kitStore.kit) return;
    const { text, isPreview } = resolveSharedPromptCopyPayload(kitStore.kit, kitProfiles);
    void copyText(text)
      .then(() => {
        setPromptCopied(true);
        if (promptCopyTimerRef.current) clearTimeout(promptCopyTimerRef.current);
        promptCopyTimerRef.current = setTimeout(() => setPromptCopied(false), 2000);
        toast.show(
          isPreview ? t("sharedPrompt.copiedPreviewToast") : t("sharedPrompt.copiedPromptToast"),
        );
      })
      .catch(() => toast.error(t("common.copyFailed")));
  }

  function closeSkillDetail() {
    setSkillEditor({ open: false, originalName: null });
    setSkillDirty(false);
    setPendingNav(null);
  }

  function closeDeviceDetail() {
    const closingId = fleet.managedHost?.serverId;
    fleet.setManagedHost(null);
    setPendingNav(null);
    if (closingId && fleet.anchorPrompt?.serverId === closingId) {
      fleet.clearHostNote(closingId);
      fleet.setAnchorPrompt(null);
    }
  }

  function openDuplicateRole(role: KitProfile) {
    if (!kitStore.kit) {
      toast.show(t("nav.loadingKitWait"));
      return;
    }
    const key = `clone_${nextCreateKeyRef.current++}`;
    setRoleDirty(false);
    setRoleEditor({
      open: true,
      mode: "create",
      intent: role.systemPrompt?.trim() ? "personal" : "preset",
      instanceKey: key,
      initialDraft: {
        name: `${role.name || role.id} ${t("roles.copySuffix")}`,
        provider: role.provider,
        model: role.model,
        modeId: role.modeId ?? "",
        thinkingOptionId: role.thinkingOptionId ?? "",
        systemPrompt: role.systemPrompt ?? "",
      },
    });
  }

  function openDuplicateSkill(skill: KitSkillItem) {
    if (!kitStore.kit) {
      toast.show(t("nav.loadingKitWait"));
      return;
    }
    const existingNames = [
      ...kitSkillsList.map((s) => s.name),
      ...(kitStore.kit.disabledSkills ?? []).map((s) => s.name),
      ...(kitStore.disabledUpstreamSkills ?? []).map((s) => s.name),
    ];
    const nextSlug = generateDuplicateSkillSlug(skill.name, existingNames);
    const key = `skill_clone_${nextCreateKeyRef.current++}`;
    setSkillDirty(false);
    setSkillEditor({
      open: true,
      originalName: null,
      instanceKey: key,
      initialDraft: {
        name: nextSlug,
        skillMd: skill.skillMd,
      },
    });
  }
  return {
    closeRoleDetail,
    closePromptDetail,
    openSharedPrompt,
    copySharedPromptFromCard,
    closeSkillDetail,
    closeDeviceDetail,
    openDuplicateRole,
    openDuplicateSkill,
  };
}

export function createTrialActions({
  policy,
  trialSaving,
  setTrialSaving,
  upstreamLocale,
  setHighlightRepo,
  toast,
  t,
}: {
  policy: UseFleetControllerOptions["policy"];
  trialSaving: boolean;
  setTrialSaving: React.Dispatch<React.SetStateAction<boolean>>;
  upstreamLocale: UpstreamLocale;
  setHighlightRepo: React.Dispatch<React.SetStateAction<boolean>>;
  toast: ReturnType<typeof useToast>;
  t: TranslateFn;
}) {
  async function startReadOnlyTrial() {
    if (policy.status !== "ready" || policy.saving || trialSaving) return;
    setTrialSaving(true);
    try {
      const nextPolicy: EnrollmentPolicy = {
        ...policy.values,
        repository: DEFAULT_UPSTREAM_REPOSITORY,
        branch: DEFAULT_UPSTREAM_BRANCH,
        locale: upstreamLocale,
      };
      const ok = await policy.save(nextPolicy, policy.revision);
      if (ok) {
        setHighlightRepo(false);
        toast.show(t("onboarding.tryUpstreamSuccess"));
      } else {
        toast.error(t("onboarding.tryUpstreamFailed"));
      }
    } finally {
      setTrialSaving(false);
    }
  }

  async function switchTrialLocale(nextLocale: UpstreamLocale) {
    if (policy.status !== "ready" || policy.saving || trialSaving) return;
    if (policy.values.locale === nextLocale) return;
    setTrialSaving(true);
    try {
      const nextPolicy: EnrollmentPolicy = {
        ...policy.values,
        locale: nextLocale,
      };
      const ok = await policy.save(nextPolicy, policy.revision);
      if (ok) {
        toast.show(
          t("onboarding.trialLocaleSwitched", {
            locale: nextLocale === "zh-CN" ? t("upstream.localeZh") : t("upstream.localeEn"),
          }),
        );
      } else {
        toast.error(t("onboarding.tryUpstreamFailed"));
      }
    } finally {
      setTrialSaving(false);
    }
  }
  return { startReadOnlyTrial, switchTrialLocale };
}

interface NavSwitchContext {
  activeNav: WorkspaceNav;
  roleEditor: RoleEditorState;
  roleCloseHandlerRef: React.RefObject<(() => void) | null>;
  closeRoleDetail: () => void;
  promptEditor: PromptEditorState;
  promptCloseHandlerRef: React.RefObject<(() => void) | null>;
  closePromptDetail: () => void;
  roleReorder: ReturnType<typeof useRoleReorderController>;
  skillEditor: SkillEditorState;
  skillCloseHandlerRef: React.RefObject<(() => void) | null>;
  closeSkillDetail: () => void;
  fleet: ReturnType<typeof useFleetController>;
  hostManageCloseRef: React.RefObject<(() => void) | null>;
  closeDeviceDetail: () => void;
  policy: UseFleetControllerOptions["policy"];
  toast: ReturnType<typeof useToast>;
  t: TranslateFn;
  roleDirty: boolean;
  promptDirty: boolean;
  managedHostDirty: boolean;
  skillDirty: boolean;
  mcpDirty: boolean;
  upstreamDirty: boolean;
  policySettingsDirty: boolean;
  setPendingNav: React.Dispatch<React.SetStateAction<Destination | null>>;
  setRoleEditor: React.Dispatch<React.SetStateAction<RoleEditorState>>;
  setRoleDirty: React.Dispatch<React.SetStateAction<boolean>>;
  setPromptEditor: React.Dispatch<React.SetStateAction<PromptEditorState>>;
  setPromptDirty: React.Dispatch<React.SetStateAction<boolean>>;
  setSkillEditor: React.Dispatch<React.SetStateAction<SkillEditorState>>;
  setSkillDirty: React.Dispatch<React.SetStateAction<boolean>>;
  setActiveNav: React.Dispatch<React.SetStateAction<WorkspaceNav>>;
}

function handleSameTabSwitch(ctx: NavSwitchContext): void {
  if (ctx.roleEditor.open) {
    if (ctx.roleCloseHandlerRef.current) ctx.roleCloseHandlerRef.current();
    else ctx.closeRoleDetail();
    return;
  }
  if (ctx.activeNav === "roles" && ctx.promptEditor.open) {
    if (ctx.promptCloseHandlerRef.current) ctx.promptCloseHandlerRef.current();
    else ctx.closePromptDetail();
    return;
  }
  if (ctx.activeNav === "roles") {
    handleSameTabRolesClick(ctx.roleReorder);
    return;
  }
  if (ctx.activeNav === "skills" && ctx.skillEditor.open) {
    if (ctx.skillCloseHandlerRef.current) ctx.skillCloseHandlerRef.current();
    else ctx.closeSkillDetail();
    return;
  }
  if (ctx.activeNav === "devices" && ctx.fleet.managedHost) {
    if (ctx.hostManageCloseRef.current) ctx.hostManageCloseRef.current();
    else ctx.closeDeviceDetail();
  }
}

function hasBlockingNavSwitchDraft(ctx: NavSwitchContext): boolean {
  const reorderDirty = Boolean(ctx.roleReorder.orderModeActive && ctx.roleReorder.dirty);
  return Boolean(
    ctx.roleDirty ||
      ctx.promptDirty ||
      ctx.managedHostDirty ||
      ctx.skillDirty ||
      reorderDirty ||
      ctx.mcpDirty ||
      ctx.upstreamDirty ||
      ctx.policySettingsDirty,
  );
}

function closeOpenEditorsForTabSwitch(ctx: NavSwitchContext): void {
  if (ctx.roleEditor.open) {
    ctx.setRoleEditor({ open: false });
    ctx.setRoleDirty(false);
  }
  if (ctx.promptEditor.open) {
    ctx.setPromptEditor({ open: false });
    ctx.setPromptDirty(false);
  }
  if (ctx.roleReorder.active && !ctx.roleReorder.publish.isRunning && !ctx.roleReorder.dirty) {
    ctx.roleReorder.cancel();
  }
  if (ctx.skillEditor.open) {
    ctx.setSkillEditor({ open: false, originalName: null });
    ctx.setSkillDirty(false);
  }
  if (ctx.fleet.managedHost) ctx.closeDeviceDetail();
  if (ctx.fleet.addHostOpen) ctx.fleet.closeAddHostModal();
}

export function createNavSwitch(ctx: NavSwitchContext) {
  function requestNavSwitch(nextNav: WorkspaceNav) {
    if (nextNav === ctx.activeNav) {
      handleSameTabSwitch(ctx);
      return;
    }
    if (ctx.fleet.publishInFlightRef.current || ctx.policy.saving) {
      ctx.toast.error(ctx.t("nav.busySwitchError"));
      return;
    }
    if (hasBlockingNavSwitchDraft(ctx)) {
      ctx.setPendingNav(nextNav);
      return;
    }
    closeOpenEditorsForTabSwitch(ctx);
    ctx.setPendingNav(null);
    ctx.setActiveNav(nextNav);
  }
  return requestNavSwitch;
}
