import {
  pickWorkflowText, updateLocalizedWorkflowText,
  type SkillWorkflow,
} from "../shared/contracts.ts";
import type { TranslateFn, UpstreamLocale } from "./i18n-resources.ts";

export interface WorkflowLocation {
  skillName: string;
  modeId: string;
  stageId: string;
}

export interface NodeFields {
  name: string;
  summary: string;
  count: string;
  humanStop: boolean;
  writable: boolean;
}

export interface WorkflowNodeDraft extends WorkflowLocation, NodeFields {
  original: NodeFields;
  locale: UpstreamLocale;
  role: string;
}

export type NodeDrafts = Record<string, WorkflowNodeDraft>;

export function nodeKey({ skillName, modeId, stageId }: WorkflowLocation) {
  return JSON.stringify([skillName, modeId, stageId]);
}

export function validInstanceCount(input: string) {
  if (input.length > 24) return false;
  if (!input.trim()) return true;
  const match = /^([1-9]\d{0,2})(?:\.\.([1-9]\d{0,2}|N))?$/.exec(input.trim());
  return Boolean(match && (!match[2] || match[2] === "N" || Number(match[1]) <= Number(match[2])));
}

export function hasInvalidInstanceCount(draft: WorkflowNodeDraft) {
  return draft.count !== draft.original.count && !validInstanceCount(draft.count);
}

export function nodeError(drafts: readonly WorkflowNodeDraft[], t: TranslateFn) {
  for (const draft of drafts) {
    if (!draft.name.trim() || draft.name.trim().length > 400) return t("workflow.nodeNameLabel");
    if (draft.summary.trim().length > 400) return t("workflow.nodeSummaryLabel");
    if (hasInvalidInstanceCount(draft)) return t("flow.countFormat");
  }
  return "";
}

export function createNodeDraft(
  location: WorkflowLocation,
  workflow: SkillWorkflow,
  locale: UpstreamLocale,
): WorkflowNodeDraft {
  const mode = workflow.modes.find((item) => item.id === location.modeId)!;
  const stage = mode.stages.find((item) => item.id === location.stageId)!;
  const role = workflow.roles.find((item) => item.id === stage.role);
  const summary = stage.summary ?? role?.summary;
  const original = {
    name: pickWorkflowText(stage.name, locale),
    summary: summary ? pickWorkflowText(summary, locale) : "",
    count: stage.count ?? "",
    humanStop: Boolean(stage.humanStop),
    writable: Boolean(role?.writable),
  };
  return { ...location, role: stage.role, ...original, original, locale };
}

function storeDraft(drafts: NodeDrafts, draft: WorkflowNodeDraft) {
  const fields = Object.keys(draft.original) as (keyof NodeFields)[];
  if (fields.every((key) => draft[key] === draft.original[key])) delete drafts[nodeKey(draft)];
  else drafts[nodeKey(draft)] = draft;
}

export function patchNode(drafts: NodeDrafts, seed: WorkflowNodeDraft, patch: Partial<NodeFields>) {
  const next = { ...drafts };
  const current = drafts[nodeKey(seed)] ?? seed;
  // The schema stores write access on the shared role, not on individual stages.
  if (patch.writable !== undefined) {
    for (const item of Object.values(next)) {
      if (item.skillName === seed.skillName && item.role === seed.role) {
        storeDraft(next, { ...item, writable: item.original.writable });
      }
    }
  }
  storeDraft(next, { ...current, ...patch });
  return next;
}

export function applyNodeDrafts(workflow: SkillWorkflow, drafts: readonly WorkflowNodeDraft[]) {
  const changes = new Map(drafts.map((d) => [nodeKey(d), d]));
  const skillName = drafts[0]?.skillName;
  if (!skillName) return workflow;
  const permissions = new Map(drafts.filter((d) => d.writable !== d.original.writable).map((d) => [d.role, d.writable]));
  return {
    ...workflow,
    roles: workflow.roles.map((role) =>
      permissions.has(role.id) ? { ...role, writable: permissions.get(role.id)! } : role,
    ),
    modes: workflow.modes.map((mode) => ({
      ...mode,
      stages: mode.stages.map((stage) => {
        const draft = changes.get(nodeKey({ skillName, modeId: mode.id, stageId: stage.id }));
        if (!draft) return stage;
        const { original, locale, name, summary, count, humanStop } = draft;
        const next = { ...stage };
        if (name !== original.name) next.name = updateLocalizedWorkflowText(stage.name, locale, name);
        if (summary !== original.summary) {
          const fallback = workflow.roles.find((role) => role.id === stage.role)?.summary;
          const localizedFallback = typeof stage.summary === "object" && fallback
            ? pickWorkflowText(fallback, locale) : "";
          const value = summary.trim() || localizedFallback;
          next.summary = value ? updateLocalizedWorkflowText(stage.summary ?? fallback, locale, value) : undefined;
        }
        if (count !== original.count) next.count = count.trim() || undefined;
        if (humanStop !== original.humanStop) next.humanStop = humanStop || undefined;
        return next;
      }),
    })),
  };
}
