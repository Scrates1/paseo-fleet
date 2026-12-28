import { useMemo, useState } from "react";
import {
  pickWorkflowText,
  sanitizeCommitMessage,
  updateLocalizedWorkflowText,
  type HubKitGetOutput,
  type KitItemOrigin,
  type SkillWorkflow,
} from "../shared/contracts.ts";
import { ROUTE_ROLES } from "../shared/role-routes.ts";
import type { Rpc } from "../shared/remote-ops.ts";
import type { HostViewModel, HubSourceInfo } from "./fleet-model.ts";
import { createStaticTranslator, type TranslateFn, type UpstreamLocale } from "./i18n-resources.ts";
import { normalizeRoleForSave, type KitProfile } from "./kit-model.ts";
import type { HostPushExecutor, KitPublishInputDraft, PushTargetSpec } from "./kit-publish-runner.ts";
import { useKitPublishController, type KitPublishController } from "./use-kit-publish.ts";

const defaultZhTranslator = createStaticTranslator("zh-CN");

export interface WorkflowNodeDraft {
  modeId: string;
  stageId: string;
  name: string;
  summary: string;
  count: string;
  humanStop: boolean;
  writable: boolean;
}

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
  workflowStages: Readonly<Record<string, string>>;
  setWorkflowStage: (skillName: string, stageId: string) => void;
  workflowNodeDrafts: Readonly<Record<string, WorkflowNodeDraft>>;
  openWorkflowNodeDraft: (
    skillName: string,
    workflow: SkillWorkflow,
    modeId: string,
    stageId: string,
    locale: UpstreamLocale,
  ) => void;
  patchWorkflowNodeDraft: (skillName: string, patch: Partial<WorkflowNodeDraft>) => void;
  closeWorkflowNodeDraft: (skillName: string) => void;
  saveWorkflowNodeDraft: (
    skillName: string,
    workflow: SkillWorkflow,
    skillEnabled: boolean,
    locale: UpstreamLocale,
  ) => Promise<void>;
  resetWorkflowOverride: (skillName: string, skillEnabled: boolean) => Promise<void>;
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

function buildUpdatedWorkflowFromDraft(
  workflow: SkillWorkflow,
  draft: WorkflowNodeDraft,
  locale: UpstreamLocale,
): SkillWorkflow {
  const nextName = draft.name.trim();
  const nextSummary = draft.summary.trim();
  const nextCount = draft.count.trim();
  let targetRoleId = "";
  const nextModes = workflow.modes.map((mode) => {
    if (mode.id !== draft.modeId) return mode;
    return {
      ...mode,
      stages: mode.stages.map((st) => {
        if (st.id !== draft.stageId) return st;
        targetRoleId = st.role;
        return {
          ...st,
          ...(nextName ? { name: updateLocalizedWorkflowText(st.name, locale, nextName) } : {}),
          ...(nextSummary
            ? { summary: updateLocalizedWorkflowText(st.summary, locale, nextSummary) }
            : {}),
          ...(nextCount ? { count: nextCount } : { count: undefined }),
          humanStop: draft.humanStop ? true : undefined,
        };
      }),
    };
  });
  const nextRoles = workflow.roles.map((r) =>
    r.id === targetRoleId ? { ...r, writable: draft.writable } : r,
  );
  return {
    ...workflow,
    roles: nextRoles,
    modes: nextModes,
  };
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

function createWorkflowPublishActions(
  ctx: ToggleActionContext,
  nodeDrafts: Readonly<Record<string, WorkflowNodeDraft>>,
  clearNodeDraft: (skillName: string) => void,
) {
  const { kit, writable, publish, syncableHosts, tr, setActiveKind, finishReset } = ctx;

  async function saveWorkflowNodeDraft(
    skillName: string,
    workflow: SkillWorkflow,
    skillEnabled: boolean,
    locale: UpstreamLocale,
  ) {
    const draft = nodeDrafts[skillName];
    if (!draft || !kit || !writable || !kit.baseRevision || publish.isRunning || !draft.name.trim()) return;
    setActiveKind("skill");
    const nextWorkflow = buildUpdatedWorkflowFromDraft(workflow, draft, locale);
    const targets = skillEnabled ? buildTargets(syncableHosts, syncableHosts.length > 0) : [];
    const successToast = tr("workflow.savedNodeToast", { name: skillName });
    await publish.run({
      publishInput: {
        baseRevision: kit.baseRevision,
        enablePaseoTools: kit.enablePaseoTools,
        upsertedSkills: [{ name: skillName, workflow: nextWorkflow, preserveDisabled: !skillEnabled }],
        deletedSkills: [],
        commitMessage: sanitizeCommitMessage(`chore(workflow): update ${skillName} node ${draft.stageId}`),
      },
      targets,
      successToast,
      retrySuccessToast: successToast,
      onAllSucceeded: () => {
        clearNodeDraft(skillName);
        finishReset();
      },
    });
  }

  async function resetWorkflowOverride(skillName: string, skillEnabled: boolean) {
    if (!kit || !writable || !kit.baseRevision || publish.isRunning) return;
    setActiveKind("skill");
    const nextDisabledUpstream = !skillEnabled
      ? [...new Set([...(kit.disabledUpstreamSkills ?? []).map((s) => s.name), skillName])]
      : undefined;
    const targets = skillEnabled ? buildTargets(syncableHosts, syncableHosts.length > 0) : [];
    const successToast = tr("workflow.resetFlowToast", { name: skillName });
    await publish.run({
      publishInput: {
        baseRevision: kit.baseRevision,
        enablePaseoTools: kit.enablePaseoTools,
        resetSkills: [skillName],
        ...(nextDisabledUpstream ? { disabledUpstreamSkills: nextDisabledUpstream } : {}),
        upsertedSkills: [],
        deletedSkills: [],
        commitMessage: sanitizeCommitMessage(`chore(workflow): reset ${skillName} to upstream`),
      },
      targets,
      successToast,
      retrySuccessToast: successToast,
      onAllSucceeded: () => {
        clearNodeDraft(skillName);
        finishReset();
      },
    });
  }

  return { saveWorkflowNodeDraft, resetWorkflowOverride };
}

interface WorkflowUiState {
  modes: Record<string, string>;
  stages: Record<string, string>;
  expanded: Record<string, boolean>;
  nodeDrafts: Record<string, WorkflowNodeDraft>;
}

function createWorkflowUiHandlers(
  workflowUi: WorkflowUiState,
  setWorkflowUi: (updater: (prev: WorkflowUiState) => WorkflowUiState) => void,
  clearNodeDraft: (skillName: string) => void,
) {
  return {
    workflowModes: workflowUi.modes,
    setWorkflowMode: (skillName: string, modeId: string) =>
      setWorkflowUi((prev) => {
        const nextStages = { ...prev.stages };
        delete nextStages[skillName];
        const nextDrafts = { ...prev.nodeDrafts };
        delete nextDrafts[skillName];
        return { ...prev, modes: { ...prev.modes, [skillName]: modeId }, stages: nextStages, nodeDrafts: nextDrafts };
      }),
    workflowStages: workflowUi.stages,
    setWorkflowStage: (skillName: string, stageId: string) =>
      setWorkflowUi((prev) => {
        const nextDrafts = { ...prev.nodeDrafts };
        if (nextDrafts[skillName] && nextDrafts[skillName].stageId !== stageId) {
          delete nextDrafts[skillName];
        }
        return { ...prev, stages: { ...prev.stages, [skillName]: stageId }, nodeDrafts: nextDrafts };
      }),
    workflowNodeDrafts: workflowUi.nodeDrafts,
    openWorkflowNodeDraft: (
      skillName: string,
      workflow: SkillWorkflow,
      modeId: string,
      stageId: string,
      locale: UpstreamLocale,
    ) => {
      const mode = workflow.modes.find((m) => m.id === modeId) ?? workflow.modes[0];
      const stage = mode?.stages.find((s) => s.id === stageId) ?? mode?.stages[0];
      if (!mode || !stage) return;
      const role = workflow.roles.find((r) => r.id === stage.role);
      setWorkflowUi((prev) => ({
        ...prev,
        stages: { ...prev.stages, [skillName]: stage.id },
        nodeDrafts: {
          ...prev.nodeDrafts,
          [skillName]: {
            modeId: mode.id,
            stageId: stage.id,
            name: pickWorkflowText(stage.name, locale),
            summary: stage.summary
              ? pickWorkflowText(stage.summary, locale)
              : role
                ? pickWorkflowText(role.summary, locale)
                : "",
            count: stage.count ?? "",
            humanStop: Boolean(stage.humanStop),
            writable: Boolean(role?.writable),
          },
        },
      }));
    },
    patchWorkflowNodeDraft: (skillName: string, patch: Partial<WorkflowNodeDraft>) =>
      setWorkflowUi((prev) => {
        const cur = prev.nodeDrafts[skillName];
        return cur ? { ...prev, nodeDrafts: { ...prev.nodeDrafts, [skillName]: { ...cur, ...patch } } } : prev;
      }),
    closeWorkflowNodeDraft: clearNodeDraft,
    expandedWorkflows: workflowUi.expanded,
    toggleWorkflowExpanded: (skillName: string) =>
      setWorkflowUi((prev) => ({
        ...prev,
        expanded: { ...prev.expanded, [skillName]: !prev.expanded[skillName] },
      })),
  };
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
  const [workflowUi, setWorkflowUi] = useState<WorkflowUiState>({
    modes: {},
    stages: {},
    expanded: {},
    nodeDrafts: {},
  });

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

  const clearNodeDraft = (skillName: string) => {
    setWorkflowUi((prev) => {
      if (!(skillName in prev.nodeDrafts)) return prev;
      const next = { ...prev.nodeDrafts };
      delete next[skillName];
      return { ...prev, nodeDrafts: next };
    });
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
  const workflowPublishActions = createWorkflowPublishActions(ctx, workflowUi.nodeDrafts, clearNodeDraft);
  const workflowUiHandlers = createWorkflowUiHandlers(workflowUi, setWorkflowUi, clearNodeDraft);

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
    ...workflowPublishActions,
    ...workflowUiHandlers,
    dismiss: finishReset,
    reset: () => {
      setConfirmRoleId(null);
      setConfirmSkillName(null);
      finishReset();
    },
  };
}
