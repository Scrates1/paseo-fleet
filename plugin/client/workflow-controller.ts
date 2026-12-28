import { sanitizeCommitMessage, type HubKitGetOutput, type HubKitPublishInput, type SkillWorkflow } from "../shared/contracts.ts";
import { buildPriorityPublishInput, type PriorityDraft } from "./role-candidate-model.ts";
import { ROUTE_ROLES } from "../shared/role-routes.ts";
import type { TranslateFn } from "./i18n-resources.ts";
import type { PushTargetSpec } from "./kit-publish-runner.ts";
import type { RolePriorityController } from "./role-priority.ts";
import type { KitPublishController } from "./use-kit-publish.ts";
import {
  nodeKey, nodeError, patchNode, applyNodeDrafts,
  type NodeDrafts, type NodeFields, type WorkflowLocation, type WorkflowNodeDraft,
} from "./workflow-node-draft.ts";
import { WorkflowViewport } from "./workflow-viewport.ts";

type PrioritySnapshot = Pick<RolePriorityController, "draft" | "inlineEditor" | "selectedRole">;
interface Discarded {
  skillName: string;
  nodes: WorkflowNodeDraft[];
  priority?: PrioritySnapshot;
  origin?: WorkflowLocation;
}

export interface WorkflowUiState {
  modes: Record<string, string>;
  stages: Record<string, string>;
  expanded: Record<string, boolean>;
  nodeDrafts: NodeDrafts;
  priorityOrigin?: WorkflowLocation;
  source?: WorkflowLocation;
  reloading?: boolean;
  details?: boolean;
  offscreen?: boolean;
  blocked?: { key: string; skillName: string };
  saved?: { key: string };
  success?: { skillName: string; message: string };
  undo?: Discarded;
  viewport: WorkflowViewport;
}

export function initialWorkflowUi(): WorkflowUiState {
  return { modes: {}, stages: {}, expanded: {}, nodeDrafts: {}, viewport: new WorkflowViewport() };
}

type Update = (update: (prev: WorkflowUiState) => WorkflowUiState) => void;
interface Options {
  kit: HubKitGetOutput | null;
  writable: boolean;
  remoteChanged?: boolean;
  publish: KitPublishController;
  priority?: RolePriorityController;
  targets: PushTargetSpec[];
  t: TranslateFn;
  requestLatest: () => void;
  finish: () => void;
  begin: () => void;
  expandHidden: () => void;
}

function withoutSkill(drafts: NodeDrafts, name: string) {
  return Object.fromEntries(Object.entries(drafts).filter(([, draft]) => draft.skillName !== name));
}

function workflowPublishInput(
  kit: HubKitGetOutput,
  skill: { skillName: string; workflow: SkillWorkflow; skillEnabled: boolean },
  drafts: readonly WorkflowNodeDraft[],
  priority?: PriorityDraft | null,
): HubKitPublishInput {
  const { skillName, workflow, skillEnabled } = skill;
  return {
    baseRevision: kit.baseRevision ?? "",
    enablePaseoTools: kit.enablePaseoTools,
    deletedSkills: [],
    ...(priority ? buildPriorityPublishInput(kit, priority) : {}),
    upsertedSkills: drafts.length ? [{
      name: skillName,
      workflow: applyNodeDrafts(workflow, drafts),
      preserveDisabled: !skillEnabled,
    }] : [],
    commitMessage: sanitizeCommitMessage(`chore(workflow): update ${skillName}`),
  };
}

function priorityChanged(priority?: RolePriorityController) {
  return Boolean(priority?.hasDraftChanges || priority?.inlineDirty);
}

function priorityNodes(workflow: SkillWorkflow | undefined, priority?: RolePriorityController) {
  const affected = new Set<string>();
  const draft = priority?.draft;
  if (draft) {
    for (const role of ROUTE_ROLES) {
      const ids = draft.routes.roles[role];
      const original = draft.original.roles[role];
      if (draft.reset || ids.length !== original.length ||
          ids.some((id, i) => original[i] !== id || Object.hasOwn(draft.stagedProfiles, id))) {
        affected.add(role);
      }
    }
  }
  if (priority?.inlineDirty && priority.inlineEditor) affected.add(priority.inlineEditor.role);
  return workflow?.modes.flatMap((mode) => mode.stages.filter((s) => affected.has(s.role))
    .map((stage) => ({ modeId: mode.id, stageId: stage.id }))) ?? [];
}

// A node-only write advances the repository revision even when another skill owns
// the pending priority change. Only advance that draft if its inputs stayed intact.
function keepPriorityBase(kit: HubKitGetOutput, next: HubKitGetOutput, priority?: RolePriorityController) {
  const draft = priority?.draft;
  if (!draft || draft.baseRevision !== kit.baseRevision || draft.effectiveRevision !== kit.effectiveRevision ||
      next.repository !== kit.repository || next.branch !== kit.branch || !next.effectiveRevision ||
      JSON.stringify(next.roleRoutes) !== JSON.stringify(kit.roleRoutes) ||
      JSON.stringify(next.profiles) !== JSON.stringify(kit.profiles)) return;
  priority.restore({
    draft: { ...draft, baseRevision: next.baseRevision, effectiveRevision: next.effectiveRevision },
    inlineEditor: priority.inlineEditor,
    selectedRole: priority.selectedRole,
  });
}

function priorityAt(
  priority: RolePriorityController,
  location: WorkflowLocation,
  update: Update,
): RolePriorityController {
  const remember = () => update((prev) => ({
    ...prev, priorityOrigin: location, undo: undefined, blocked: undefined, success: undefined,
  }));
  return {
    ...priority,
    change: (action) => { remember(); priority.change(action); },
    setInlineForm: (form) => { remember(); priority.setInlineForm(form); },
    confirmInline: () => { remember(); return priority.confirmInline(); },
  };
}

export function candidateKey(location: WorkflowLocation, id: string) {
  return JSON.stringify([nodeKey(location), id]);
}

function navigation(ui: WorkflowUiState, update: Update, options: Options) {
  function reveal(location: WorkflowLocation, scroll = true) {
    const { skillName, modeId, stageId } = location;
    if (options.kit?.disabledUpstreamSkills?.some((s) => s.name === skillName)) options.expandHidden();
    update((prev) => ({
      ...prev,
      modes: { ...prev.modes, [skillName]: modeId },
      stages: { ...prev.stages, [skillName]: stageId },
      expanded: { ...prev.expanded, [skillName]: true },
      details: prev.source?.skillName === skillName || prev.details,
    }));
    if (scroll) ui.viewport.goTo(skillName, ui.source?.skillName === skillName);
  }

  function returnFromRole(location: WorkflowLocation, savedId?: string) {
    reveal(location, false);
    if (!savedId) return;
    const saved = { key: candidateKey(location, savedId) };
    update((prev) => ({ ...prev, saved }));
    setTimeout(() => update((prev) => prev.saved === saved ? { ...prev, saved: undefined } : prev), 2000);
  }

  return {
    reveal,
    returnFromRole,
    setMode: (skill: string, modeId: string) => update((prev) => {
      const stages = { ...prev.stages };
      delete stages[skill];
      return { ...prev, modes: { ...prev.modes, [skill]: modeId }, stages, blocked: undefined };
    }),
    setStage: (skill: string, stageId: string) => update((prev) => ({
      ...prev, stages: { ...prev.stages, [skill]: stageId }, blocked: undefined,
    })),
    toggle: (skill: string) => update((prev) => ({
      ...prev, expanded: { ...prev.expanded, [skill]: !prev.expanded[skill] },
    })),
    block: (location: WorkflowLocation, id: string) => {
      const blocked = { key: candidateKey(location, id), skillName: location.skillName };
      update((prev) => ({ ...prev, blocked }));
      setTimeout(() => update((prev) => prev.blocked === blocked ? { ...prev, blocked: undefined } : prev), 3000);
    },
    atNode: (priority: RolePriorityController, location: WorkflowLocation) =>
      priorityAt(priority, location, update),
  };
}

function resetProgress(prev: WorkflowUiState): WorkflowUiState {
  return { ...prev, source: undefined, details: false, offscreen: false, reloading: false };
}

function discardActions(ui: WorkflowUiState, update: Update, options: Options) {
  const { priority, finish } = options;
  function discard(skillName: string) {
    const nodes = Object.values(ui.nodeDrafts).filter((d) => d.skillName === skillName);
    const origin = ui.priorityOrigin?.skillName === skillName ? ui.priorityOrigin : undefined;
    const undo: Discarded = { skillName, nodes, origin };
    if (origin && priority && priorityChanged(priority)) {
      const { draft, selectedRole, inlineEditor } = priority;
      undo.priority = { draft, selectedRole, inlineEditor };
      priority.close();
    }
    update((prev) => ({
      ...prev, undo, blocked: undefined, nodeDrafts: withoutSkill(prev.nodeDrafts, skillName),
      priorityOrigin: undo.priority ? undefined : prev.priorityOrigin,
    }));
    setTimeout(() => update((prev) => prev.undo === undo ? { ...prev, undo: undefined } : prev), 5000);
  }
  function restore() {
    const undo = ui.undo;
    if (!undo) return;
    if (undo.priority) priority?.restore(undo.priority);
    update((prev) => ({
      ...prev, undo: undefined, priorityOrigin: undo.origin ?? prev.priorityOrigin,
      nodeDrafts: { ...prev.nodeDrafts, ...Object.fromEntries(undo.nodes.map((d) => [nodeKey(d), d])) },
    }));
  }
  function clear() {
    priority?.close();
    if (ui.source) finish();
    update((prev) => ({
      ...resetProgress(prev), nodeDrafts: {}, undo: undefined, blocked: undefined, priorityOrigin: undefined,
      success: undefined, saved: undefined,
    }));
  }
  async function reload(fetchLatest: () => Promise<boolean>) {
    if (ui.reloading) return;
    update((prev) => ({ ...prev, reloading: true }));
    try {
      if (await fetchLatest()) clear();
    } finally {
      update((prev) => prev.reloading ? { ...prev, reloading: false } : prev);
    }
  }
  return { discard, restore, clear, reload };
}

export type WorkflowController = ReturnType<typeof createWorkflowController>;

export function createWorkflowController(ui: WorkflowUiState, update: Update, options: Options) {
  const { kit, publish, priority, targets, t } = options;
  const nodes = Object.values(ui.nodeDrafts);
  const priorityDirty = priorityChanged(priority);
  const count = nodes.length + Number(priorityDirty);
  const running = Boolean(ui.reloading || (ui.source && publish.isRunning));
  const canEdit = options.writable && !ui.reloading && !publish.isActive;
  const conflict = Boolean(ui.source && publish.state.gitError?.code === "CONFLICT");
  const failed = Boolean(ui.source && (publish.state.phase === "error" ||
    publish.state.hostResults.some((item) => item.status === "failed")) && !running);

  function summary(skillName: string) {
    const drafts = nodes.filter((d) => d.skillName === skillName);
    const hasPriority = ui.priorityOrigin?.skillName === skillName && priorityDirty;
    const total = drafts.length + Number(hasPriority);
    const missing = nodeError(drafts, t);
    let error = missing ? t("flow.missing", { fields: missing }) : "";
    if (!error && hasPriority && !priority?.canSave) {
      error = priority?.inlineOpen ? t("flow.confirmCandidate") : t("flow.priority");
    }
    if (options.remoteChanged || priority?.stale) error = t("flow.stale");
    const affected = hasPriority ? priorityNodes(kit?.skillWorkflows?.[skillName], priority) : [];
    return { drafts, hasPriority, affected, count: total, error };
  }

  async function save(location: WorkflowLocation, workflow: SkillWorkflow, skillEnabled: boolean) {
    const { skillName } = location;
    const report = summary(skillName);
    if (!kit?.baseRevision || !canEdit || !report.count || report.error) return;
    const { drafts, hasPriority } = report;
    const devices = skillEnabled ? targets : [];
    const message = devices.length ? t("flow.synced", { count: devices.length }) : t("flow.saved");
    options.begin();
    update((prev) => ({ ...prev, source: location, details: false, offscreen: false, success: undefined, blocked: undefined }));
    await publish.run({
      publishInput: workflowPublishInput(kit, { skillName, workflow, skillEnabled }, drafts,
        hasPriority ? priority?.draft : null),
      targets: devices,
      successToast: `${skillName} · ${message}`,
      onlyNotifyOffscreen: true,
      onKitWritten: (next) => {
        if (hasPriority) priority?.close();
        else keepPriorityBase(kit, next, priority);
        update((prev) => ({
          ...prev, nodeDrafts: withoutSkill(prev.nodeDrafts, skillName),
          priorityOrigin: hasPriority ? undefined : prev.priorityOrigin,
        }));
      },
      onAllSucceeded: () => {
        const success = { skillName, message };
        options.finish();
        update((prev) => ({ ...resetProgress(prev), success }));
        setTimeout(() => update((prev) => prev.success === success ? { ...prev, success: undefined } : prev), 3000);
      },
    });
  }

  return {
    ui, publish, count, running, failed, conflict, summary, save, priorityDirty,
    requestLatest: options.requestLatest,
    first: nodes[0] ?? ui.priorityOrigin,
    deviceCount: targets.length,
    ...navigation(ui, update, options),
    ...discardActions(ui, update, options),
    patch: (seed: WorkflowNodeDraft, patch: Partial<NodeFields>) => {
      if (!canEdit) return;
      update((prev) => ({
        ...prev, nodeDrafts: patchNode(prev.nodeDrafts, seed, patch), undo: undefined, success: undefined,
      }));
    },
    closeProgress: () => {
      if (running) return;
      options.finish();
      update(resetProgress);
    },
    reportVisibility: (visible: boolean) => {
      if (failed && Boolean(ui.offscreen) === visible) {
        update((prev) => prev.source === ui.source ? { ...prev, offscreen: !visible } : prev);
      }
    },
    toggleDetails: () => update((prev) => ({ ...prev, details: !prev.details })),
  };
}
