import { useMemo, useState } from "react";
import {
  sanitizeCommitMessage,
  type HubKitGetOutput,
  type KitItemOrigin,
} from "../shared/contracts.ts";
import { ROUTE_ROLES } from "../shared/role-routes.ts";
import type { Rpc } from "../shared/remote-ops.ts";
import type { HostViewModel, HubSourceInfo } from "./fleet-model.ts";
import { createStaticTranslator, type TranslateFn } from "./i18n-resources.ts";
import { normalizeRoleForSave, type KitProfile } from "./kit-model.ts";
import type { HostPushExecutor, KitPublishInputDraft, PushTargetSpec } from "./kit-publish-runner.ts";
import { useKitPublishController, type KitPublishController } from "./use-kit-publish.ts";

const defaultZhTranslator = createStaticTranslator("zh-CN");

export interface UseHiddenUpstreamOptions {
  kit: HubKitGetOutput | null;
  writable: boolean;
  hostModels: readonly HostViewModel[];
  rpc: Rpc;
  onPublishBusyChange: (busy: boolean) => void;
  onGitPublished: (kit: HubKitGetOutput, hubSource: HubSourceInfo) => void;
  onPushHost: HostPushExecutor;
  isProgressVisible?: () => boolean;
  toast: { show: (message: string) => void; error: (message: string) => void };
  t?: TranslateFn;
}

export interface HiddenUpstreamController {
  rolesExpanded: boolean;
  toggleRolesExpanded: () => void;
  confirmRoleId: string | null;
  setConfirmRoleId: (id: string | null) => void;
  skillsExpanded: boolean;
  toggleSkillsExpanded: () => void;
  confirmSkillName: string | null;
  setConfirmSkillName: (name: string | null) => void;
  activeKind: "role" | "skill" | null;
  publish: KitPublishController;
  restoreRole: (roleId: string, roleName: string, withFleetPush: boolean) => Promise<void>;
  restoreSkill: (skillName: string, withFleetPush: boolean) => Promise<void>;
  toggleProfile: (profile: KitProfile, origin: KitItemOrigin | undefined, nextEnabled: boolean) => Promise<void>;
  importProfile: (profile: KitProfile) => Promise<void>;
  toggleSkill: (skillName: string, origin: KitItemOrigin | undefined, nextEnabled: boolean) => Promise<void>;
  workflowModes: Readonly<Record<string, string>>;
  setWorkflowMode: (skillName: string, modeId: string) => void;
  expandedWorkflows: Readonly<Record<string, boolean>>;
  toggleWorkflowExpanded: (skillName: string) => void;
  dismiss: () => void;
  reset: () => void;
}

interface ToggleActionContext {
  kit: HubKitGetOutput | null;
  writable: boolean;
  publish: KitPublishController;
  syncableHosts: readonly HostViewModel[];
  tr: TranslateFn;
  toast: UseHiddenUpstreamOptions["toast"];
  setActiveKind: (kind: "role" | "skill" | null) => void;
  setConfirmRoleId: (id: string | null) => void;
  setConfirmSkillName: (name: string | null) => void;
  finishReset: () => void;
}

function findReferencingRoles(kit: HubKitGetOutput, profileId: string, tr: TranslateFn): string[] {
  if (!kit.roleRoutes) return [];
  const used: string[] = [];
  for (const role of ROUTE_ROLES) {
    if (kit.roleRoutes.roles[role].includes(profileId)) {
      used.push(tr(`routing.${role}`));
    }
  }
  return used;
}

function buildTargets(hosts: readonly HostViewModel[], withPush: boolean): PushTargetSpec[] {
  return withPush ? hosts.map((m) => ({ serverId: m.host.serverId, label: m.host.label })) : [];
}

function createProfilePublishActions(ctx: ToggleActionContext) {
  const { kit, writable, publish, syncableHosts, tr, toast, setActiveKind, setConfirmRoleId, finishReset } = ctx;

  async function restoreRole(roleId: string, roleName: string, withFleetPush: boolean) {
    if (!kit || !writable || !kit.baseRevision || publish.isRunning) return;
    setConfirmRoleId(null);
    setActiveKind("role");
    const remaining = (kit.disabledUpstreamProfiles ?? []).map((p) => p.id).filter((id) => id !== roleId);
    const targets = buildTargets(syncableHosts, withFleetPush);
    await publish.run({
      publishInput: {
        baseRevision: kit.baseRevision,
        enablePaseoTools: kit.enablePaseoTools,
        disabledUpstreamProfiles: remaining,
        upsertedSkills: [],
        deletedSkills: [],
        commitMessage: sanitizeCommitMessage(`chore(kit): restore upstream role ${roleId}`),
      },
      targets,
      successToast:
        targets.length > 0
          ? tr("provenance.restoredRoleAndSynced", { name: roleName, count: targets.length })
          : tr("provenance.restoredRoleOnly", { name: roleName }),
      retrySuccessToast: tr("provenance.restoreSuccessRetry"),
      onAllSucceeded: finishReset,
    });
  }

  async function toggleProfile(profile: KitProfile, origin: KitItemOrigin | undefined, nextEnabled: boolean) {
    if (!kit || !writable || !kit.baseRevision || publish.isRunning) return;
    const displayName = profile.name || profile.id;
    if (!nextEnabled) {
      if (kit.profiles.length <= 1) {
        toast.error(tr("personalAgents.cannotDisableLast"));
        return;
      }
      const refs = findReferencingRoles(kit, profile.id, tr);
      if (refs.length > 0) {
        toast.error(
          tr("personalAgents.referencedCannotDisable", {
            name: displayName,
            roles: refs.join(tr("common.listSeparator")),
          }),
        );
        return;
      }
    }
    setConfirmRoleId(null);
    setActiveKind("role");
    const hasUpstream = Boolean(kit.extends || kit.upstream);
    const isPureUpstream =
      hasUpstream &&
      (origin === "upstream" || (kit.disabledUpstreamProfiles ?? []).some((item) => item.id === profile.id));
    const commitMessage = sanitizeCommitMessage(
      `chore(kit): ${nextEnabled ? "enable" : "disable"} role ${profile.id}`,
    );
    const publishInput: KitPublishInputDraft = isPureUpstream
      ? {
          baseRevision: kit.baseRevision,
          enablePaseoTools: kit.enablePaseoTools,
          disabledUpstreamProfiles: nextEnabled
            ? (kit.disabledUpstreamProfiles ?? []).map((p) => p.id).filter((id) => id !== profile.id)
            : [...new Set([...(kit.disabledUpstreamProfiles ?? []).map((p) => p.id), profile.id])],
          upsertedSkills: [],
          deletedSkills: [],
          commitMessage,
        }
      : {
          baseRevision: kit.baseRevision,
          enablePaseoTools: kit.enablePaseoTools,
          upsertedProfiles: [normalizeRoleForSave({ ...profile, name: displayName, enabled: nextEnabled })],
          upsertedSkills: [],
          deletedSkills: [],
          commitMessage,
        };
    const targets = buildTargets(syncableHosts, syncableHosts.length > 0);
    const successToast = nextEnabled
      ? targets.length > 0
        ? tr("personalAgents.toggledOnAndSynced", { name: displayName, count: targets.length })
        : tr("personalAgents.toggledOnOnly", { name: displayName })
      : targets.length > 0
        ? tr("personalAgents.toggledOffAndSynced", { name: displayName, count: targets.length })
        : tr("personalAgents.toggledOffOnly", { name: displayName });
    await publish.run({
      publishInput,
      targets,
      successToast,
      retrySuccessToast: successToast,
      onAllSucceeded: finishReset,
    });
  }

  async function importProfile(profile: KitProfile) {
    if (!kit || !writable || !kit.baseRevision || publish.isRunning) return;
    if (kit.profiles.length + (kit.disabledProfiles?.length ?? 0) >= 50) {
      toast.error(tr("validation.kit.maxRoles"));
      return;
    }
    setActiveKind("role");
    const displayName = profile.name || profile.id;
    const normalized = normalizeRoleForSave({ ...profile, name: displayName, enabled: true });
    const targets = buildTargets(syncableHosts, syncableHosts.length > 0);
    const successToast =
      targets.length > 0
        ? tr("personalAgents.importedAndSynced", { name: displayName, count: targets.length })
        : tr("personalAgents.importedOnly", { name: displayName });
    await publish.run({
      publishInput: {
        baseRevision: kit.baseRevision,
        enablePaseoTools: kit.enablePaseoTools,
        upsertedProfiles: [normalized],
        upsertedSkills: [],
        deletedSkills: [],
        commitMessage: sanitizeCommitMessage(`chore(kit): import local profile ${normalized.id}`),
      },
      targets,
      successToast,
      retrySuccessToast: successToast,
      onAllSucceeded: finishReset,
    });
  }

  return { restoreRole, toggleProfile, importProfile };
}

function createSkillPublishActions(ctx: ToggleActionContext) {
  const { kit, writable, publish, syncableHosts, tr, toast, setActiveKind, setConfirmSkillName, finishReset } = ctx;

  async function restoreSkill(skillName: string, withFleetPush: boolean) {
    if (!kit || !writable || !kit.baseRevision || publish.isRunning) return;
    setConfirmSkillName(null);
    setActiveKind("skill");
    const remaining = (kit.disabledUpstreamSkills ?? []).map((s) => s.name).filter((name) => name !== skillName);
    const targets = buildTargets(syncableHosts, withFleetPush);
    await publish.run({
      publishInput: {
        baseRevision: kit.baseRevision,
        enablePaseoTools: kit.enablePaseoTools,
        disabledUpstreamSkills: remaining,
        upsertedSkills: [],
        deletedSkills: [],
        commitMessage: sanitizeCommitMessage(`chore(kit): restore upstream skill ${skillName}`),
      },
      targets,
      successToast:
        targets.length > 0
          ? tr("provenance.restoredSkillAndSynced", { name: skillName, count: targets.length })
          : tr("provenance.restoredSkillOnly", { name: skillName }),
      retrySuccessToast: tr("provenance.restoreSuccessRetry"),
      onAllSucceeded: finishReset,
    });
  }

  async function toggleSkill(skillName: string, origin: KitItemOrigin | undefined, nextEnabled: boolean) {
    if (!kit || !writable || !kit.baseRevision || publish.isRunning) return;
    if (!nextEnabled && kit.skills.length <= 1) {
      toast.error(tr("personalAgents.cannotDisableLastSkill"));
      return;
    }
    setConfirmSkillName(null);
    setActiveKind("skill");
    const hasUpstream = Boolean(kit.extends || kit.upstream);
    const isPureUpstream =
      hasUpstream &&
      (origin === "upstream" || (kit.disabledUpstreamSkills ?? []).some((item) => item.name === skillName));
    const clearRoutes = !nextEnabled && skillName === "paseo-engineering" && Boolean(kit.roleRoutesOverridden);
    const routeClearPatch = clearRoutes
      ? { roleRoutes: null, roleRoutesBaseRevision: kit.effectiveRevision ?? kit.baseRevision }
      : {};
    const commitMessage = sanitizeCommitMessage(
      `chore(kit): ${nextEnabled ? "enable" : "disable"} skill ${skillName}`,
    );
    const publishInput: KitPublishInputDraft = isPureUpstream
      ? {
          baseRevision: kit.baseRevision,
          enablePaseoTools: kit.enablePaseoTools,
          disabledUpstreamSkills: nextEnabled
            ? (kit.disabledUpstreamSkills ?? []).map((s) => s.name).filter((n) => n !== skillName)
            : [...new Set([...(kit.disabledUpstreamSkills ?? []).map((s) => s.name), skillName])],
          ...routeClearPatch,
          upsertedSkills: [],
          deletedSkills: [],
          commitMessage,
        }
      : {
          baseRevision: kit.baseRevision,
          enablePaseoTools: kit.enablePaseoTools,
          disabledSkills: nextEnabled
            ? (kit.disabledSkills ?? []).map((s) => s.name).filter((n) => n !== skillName)
            : [...new Set([...(kit.disabledSkills ?? []).map((s) => s.name), skillName])],
          ...routeClearPatch,
          upsertedSkills: [],
          deletedSkills: [],
          commitMessage,
        };
    const targets = buildTargets(syncableHosts, syncableHosts.length > 0);
    const successToast = nextEnabled
      ? targets.length > 0
        ? tr("personalAgents.skillToggledOnAndSynced", { name: skillName, count: targets.length })
        : tr("personalAgents.skillToggledOnOnly", { name: skillName })
      : targets.length > 0
        ? tr("personalAgents.skillToggledOffAndSynced", { name: skillName, count: targets.length })
        : tr("personalAgents.skillToggledOffOnly", { name: skillName });
    await publish.run({
      publishInput,
      targets,
      successToast,
      retrySuccessToast: successToast,
      onAllSucceeded: finishReset,
    });
  }

  return { restoreSkill, toggleSkill };
}

export function useHiddenUpstreamController(options: UseHiddenUpstreamOptions): HiddenUpstreamController {
  const { kit, writable, hostModels, rpc, onPublishBusyChange, onGitPublished, onPushHost, isProgressVisible, toast, t } =
    options;
  const tr = t ?? defaultZhTranslator;
  const [rolesExpanded, setRolesExpanded] = useState(false);
  const [confirmRoleId, setConfirmRoleId] = useState<string | null>(null);
  const [skillsExpanded, setSkillsExpanded] = useState(false);
  const [confirmSkillName, setConfirmSkillName] = useState<string | null>(null);
  const [activeKind, setActiveKind] = useState<"role" | "skill" | null>(null);
  const [workflowUi, setWorkflowUi] = useState<{
    modes: Record<string, string>;
    expanded: Record<string, boolean>;
  }>({ modes: {}, expanded: {} });

  const publish = useKitPublishController({
    rpc,
    onPublishBusyChange,
    onGitPublished,
    onPushHost,
    isProgressVisible,
    toast,
    t: tr,
  });

  const syncableHosts = useMemo(
    () => hostModels.filter((m) => !m.excluded && m.online && m.host.hasRealServerId && !m.hubPushPaused),
    [hostModels],
  );

  const finishReset = () => {
    setActiveKind(null);
    publish.reset();
  };

  const ctx: ToggleActionContext = {
    kit,
    writable,
    publish,
    syncableHosts,
    tr,
    toast,
    setActiveKind,
    setConfirmRoleId,
    setConfirmSkillName,
    finishReset,
  };
  const profileActions = createProfilePublishActions(ctx);
  const skillActions = createSkillPublishActions(ctx);

  return {
    rolesExpanded,
    toggleRolesExpanded: () => setRolesExpanded((v) => !v),
    confirmRoleId,
    setConfirmRoleId,
    skillsExpanded,
    toggleSkillsExpanded: () => setSkillsExpanded((v) => !v),
    confirmSkillName,
    setConfirmSkillName,
    activeKind,
    publish,
    ...profileActions,
    ...skillActions,
    workflowModes: workflowUi.modes,
    setWorkflowMode: (skillName, modeId) =>
      setWorkflowUi((prev) => ({ ...prev, modes: { ...prev.modes, [skillName]: modeId } })),
    expandedWorkflows: workflowUi.expanded,
    toggleWorkflowExpanded: (skillName) =>
      setWorkflowUi((prev) => ({
        ...prev,
        expanded: { ...prev.expanded, [skillName]: !prev.expanded[skillName] },
      })),
    dismiss: finishReset,
    reset: () => {
      setConfirmRoleId(null);
      setConfirmSkillName(null);
      finishReset();
    },
  };
}
