import type { useToast } from "@getpaseo/plugin/client/ui";
import type React from "react";
import type { KitSkillItem } from "../shared/contracts.ts";
import {
  DEFAULT_UPSTREAM_BRANCH,
  DEFAULT_UPSTREAM_REPOSITORY,
  type EnrollmentPolicy,
} from "../shared/settings.ts";
import { generateDuplicateSkillSlug } from "./dashboard-model.ts";
import type { Destination } from "./dashboard-transition.ts";
import type { RoleEditorState, SkillEditorState } from "./dashboard.tsx";
import type { TranslateFn, UpstreamLocale } from "./i18n.ts";
import type { KitProfile } from "./kit-model.ts";
import type { KitStoreState } from "./kit-store.ts";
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

export function createEditorActions({
  setRoleEditor,
  setRoleDirty,
  setPendingNav,
  setSkillEditor,
  setSkillDirty,
  fleet,
  kitStore,
  toast,
  t,
  nextCreateKeyRef,
  kitSkillsList,
}: {
  setRoleEditor: React.Dispatch<React.SetStateAction<RoleEditorState>>;
  setRoleDirty: React.Dispatch<React.SetStateAction<boolean>>;
  setPendingNav: React.Dispatch<React.SetStateAction<Destination | null>>;
  setSkillEditor: React.Dispatch<React.SetStateAction<SkillEditorState>>;
  setSkillDirty: React.Dispatch<React.SetStateAction<boolean>>;
  fleet: ReturnType<typeof useFleetController>;
  kitStore: KitStoreState;
  toast: ReturnType<typeof useToast>;
  t: TranslateFn;
  nextCreateKeyRef: React.RefObject<number>;
  kitSkillsList: KitSkillItem[];
}) {
  function closeRoleDetail() {
    setRoleEditor({ open: false });
    setRoleDirty(false);
    setPendingNav(null);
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
  return { closeRoleDetail, closeSkillDetail, closeDeviceDetail, openDuplicateRole, openDuplicateSkill };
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

export function createNavSwitch({
  activeNav,
  roleEditor,
  roleCloseHandlerRef,
  closeRoleDetail,
  roleReorder,
  skillEditor,
  skillCloseHandlerRef,
  closeSkillDetail,
  fleet,
  hostManageCloseRef,
  closeDeviceDetail,
  policy,
  toast,
  t,
  roleDirty,
  managedHostDirty,
  skillDirty,
  mcpDirty,
  upstreamDirty,
  policySettingsDirty,
  setPendingNav,
  setRoleEditor,
  setRoleDirty,
  setSkillEditor,
  setSkillDirty,
  setActiveNav,
}: {
  activeNav: WorkspaceNav;
  roleEditor: RoleEditorState;
  roleCloseHandlerRef: React.RefObject<(() => void) | null>;
  closeRoleDetail: () => void;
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
  managedHostDirty: boolean;
  skillDirty: boolean;
  mcpDirty: boolean;
  upstreamDirty: boolean;
  policySettingsDirty: boolean;
  setPendingNav: React.Dispatch<React.SetStateAction<Destination | null>>;
  setRoleEditor: React.Dispatch<React.SetStateAction<RoleEditorState>>;
  setRoleDirty: React.Dispatch<React.SetStateAction<boolean>>;
  setSkillEditor: React.Dispatch<React.SetStateAction<SkillEditorState>>;
  setSkillDirty: React.Dispatch<React.SetStateAction<boolean>>;
  setActiveNav: React.Dispatch<React.SetStateAction<WorkspaceNav>>;
}) {
  function requestNavSwitch(nextNav: WorkspaceNav) {
    if (nextNav === activeNav) {
      if (roleEditor.open) {
        if (roleCloseHandlerRef.current) roleCloseHandlerRef.current();
        else closeRoleDetail();
      } else if (activeNav === "roles") {
        handleSameTabRolesClick(roleReorder);
      } else if (activeNav === "skills" && skillEditor.open) {
        if (skillCloseHandlerRef.current) skillCloseHandlerRef.current();
        else closeSkillDetail();
      } else if (activeNav === "devices" && fleet.managedHost) {
        if (hostManageCloseRef.current) hostManageCloseRef.current();
        else closeDeviceDetail();
      }
      return;
    }
    if (fleet.publishInFlightRef.current || policy.saving) {
      toast.error(t("nav.busySwitchError"));
      return;
    }
    if (
      roleDirty ||
      managedHostDirty ||
      skillDirty ||
      roleReorder.orderModeActive && roleReorder.dirty ||
      mcpDirty ||
      upstreamDirty ||
      policySettingsDirty
    ) {
      setPendingNav(nextNav);
      return;
    }
    if (roleEditor.open) {
      setRoleEditor({ open: false });
      setRoleDirty(false);
    }
    if (roleReorder.active && !roleReorder.publish.isRunning && !roleReorder.dirty) roleReorder.cancel();
    if (skillEditor.open) {
      setSkillEditor({ open: false, originalName: null });
      setSkillDirty(false);
    }
    if (fleet.managedHost) closeDeviceDetail();
    if (fleet.addHostOpen) fleet.closeAddHostModal();
    setPendingNav(null);
    setActiveNav(nextNav);
  }
  return requestNavSwitch;
}
