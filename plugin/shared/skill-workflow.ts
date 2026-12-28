import { z } from "zod";

const WORKFLOW_ID_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/;

const LocalizedStringSchema = z.union([
  z.string().trim().min(1).max(400),
  z.object({
    en: z.string().trim().min(1).max(400),
    "zh-CN": z.string().trim().min(1).max(400),
  }),
]);
export type LocalizedWorkflowText = z.infer<typeof LocalizedStringSchema>;

const SkillWorkflowRoleSchema = z.object({
  id: z.string().regex(WORKFLOW_ID_RE),
  tag: z.string().trim().min(1).max(48).optional(),
  writable: z.boolean().default(false),
  name: LocalizedStringSchema,
  summary: LocalizedStringSchema,
});
export type SkillWorkflowRole = z.infer<typeof SkillWorkflowRoleSchema>;

const SkillWorkflowEdgeKindSchema = z.enum(["normal", "feedback"]);
export type SkillWorkflowEdgeKind = z.infer<typeof SkillWorkflowEdgeKindSchema>;

const SkillWorkflowEdgeSchema = z.object({
  from: z.string().regex(WORKFLOW_ID_RE),
  to: z.string().regex(WORKFLOW_ID_RE),
  kind: SkillWorkflowEdgeKindSchema.default("normal"),
  label: LocalizedStringSchema.optional(),
});
export type SkillWorkflowEdge = z.infer<typeof SkillWorkflowEdgeSchema>;

const SkillWorkflowStageSchema = z.object({
  id: z.string().regex(WORKFLOW_ID_RE),
  name: LocalizedStringSchema,
  summary: LocalizedStringSchema.optional(),
  role: z.string().regex(WORKFLOW_ID_RE),
  count: z.string().trim().min(1).max(24).optional(),
  parallel: z.boolean().optional(),
  humanStop: z.boolean().optional(),
});
export type SkillWorkflowStage = z.infer<typeof SkillWorkflowStageSchema>;

const SkillWorkflowModeSchema = z.object({
  id: z.string().regex(WORKFLOW_ID_RE),
  name: LocalizedStringSchema,
  summary: LocalizedStringSchema.optional(),
  stages: z.array(SkillWorkflowStageSchema).min(1).max(24),
  edges: z.array(SkillWorkflowEdgeSchema).max(64).optional(),
});
export type SkillWorkflowMode = z.infer<typeof SkillWorkflowModeSchema>;

function hasNormalEdgeCycle(stageIds: readonly string[], edges: readonly SkillWorkflowEdge[]): boolean {
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const id of stageIds) {
    inDegree.set(id, 0);
    adj.set(id, []);
  }
  for (const edge of edges) {
    if (edge.kind !== "normal") continue;
    if (edge.from === edge.to) return true;
    adj.get(edge.from)?.push(edge.to);
    inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
  }
  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }
  let visited = 0;
  while (queue.length > 0) {
    const cur = queue.shift()!;
    visited += 1;
    for (const nxt of adj.get(cur) ?? []) {
      const nextDeg = (inDegree.get(nxt) ?? 0) - 1;
      inDegree.set(nxt, nextDeg);
      if (nextDeg === 0) queue.push(nxt);
    }
  }
  return visited !== stageIds.length;
}

function validateModeGraph(
  mode: SkillWorkflowMode,
  modeIdx: number,
  roleIds: ReadonlySet<string>,
  ctx: z.RefinementCtx,
): void {
  const stageIds = new Set<string>();
  for (let s = 0; s < mode.stages.length; s++) {
    const stage = mode.stages[s];
    if (stageIds.has(stage.id)) {
      ctx.addIssue({
        code: "custom",
        path: ["modes", modeIdx, "stages", s, "id"],
        message: `Duplicate workflow stage id: ${stage.id}`,
      });
    }
    stageIds.add(stage.id);
    if (!roleIds.has(stage.role)) {
      ctx.addIssue({
        code: "custom",
        path: ["modes", modeIdx, "stages", s, "role"],
        message: `Unknown workflow role reference: ${stage.role}`,
      });
    }
  }
  if (!mode.edges) return;
  let allRefsValid = true;
  for (let e = 0; e < mode.edges.length; e++) {
    const edge = mode.edges[e];
    if (!stageIds.has(edge.from)) {
      allRefsValid = false;
      ctx.addIssue({
        code: "custom",
        path: ["modes", modeIdx, "edges", e, "from"],
        message: `Unknown edge source stage: ${edge.from}`,
      });
    }
    if (!stageIds.has(edge.to)) {
      allRefsValid = false;
      ctx.addIssue({
        code: "custom",
        path: ["modes", modeIdx, "edges", e, "to"],
        message: `Unknown edge target stage: ${edge.to}`,
      });
    }
  }
  if (allRefsValid && stageIds.size === mode.stages.length) {
    if (hasNormalEdgeCycle(mode.stages.map((st) => st.id), mode.edges)) {
      ctx.addIssue({
        code: "custom",
        path: ["modes", modeIdx, "edges"],
        message: "Workflow normal edges must form an acyclic DAG (use kind: 'feedback' for back-edges)",
      });
    }
  }
}

export const SkillWorkflowSchema = z
  .object({
    version: z.literal(1),
    skill: z.string().trim().min(1).max(64).optional(),
    defaultMode: z.string().regex(WORKFLOW_ID_RE).optional(),
    roles: z.array(SkillWorkflowRoleSchema).min(1).max(24),
    modes: z.array(SkillWorkflowModeSchema).min(1).max(12),
  })
  .superRefine((wf, ctx) => {
    const roleIds = new Set<string>();
    for (let i = 0; i < wf.roles.length; i++) {
      const rid = wf.roles[i].id;
      if (roleIds.has(rid)) {
        ctx.addIssue({ code: "custom", path: ["roles", i, "id"], message: `Duplicate workflow role id: ${rid}` });
      }
      roleIds.add(rid);
    }
    const modeIds = new Set<string>();
    for (let m = 0; m < wf.modes.length; m++) {
      const mode = wf.modes[m];
      if (modeIds.has(mode.id)) {
        ctx.addIssue({ code: "custom", path: ["modes", m, "id"], message: `Duplicate workflow mode id: ${mode.id}` });
      }
      modeIds.add(mode.id);
      validateModeGraph(mode, m, roleIds, ctx);
    }
    if (wf.defaultMode && !modeIds.has(wf.defaultMode)) {
      ctx.addIssue({
        code: "custom",
        path: ["defaultMode"],
        message: `Unknown defaultMode: ${wf.defaultMode}`,
      });
    }
  });
export type SkillWorkflow = z.infer<typeof SkillWorkflowSchema>;

export function resolveWorkflowEdges(mode: SkillWorkflowMode): SkillWorkflowEdge[] {
  if (mode.edges && mode.edges.length > 0) return [...mode.edges];
  const sequential: SkillWorkflowEdge[] = [];
  for (let i = 0; i + 1 < mode.stages.length; i++) {
    sequential.push({
      from: mode.stages[i].id,
      to: mode.stages[i + 1].id,
      kind: "normal",
    });
  }
  return sequential;
}

export function parseSkillWorkflow(rawJson: string | undefined): SkillWorkflow | null {
  if (!rawJson) return null;
  try {
    const parsed = SkillWorkflowSchema.safeParse(JSON.parse(rawJson));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function pickWorkflowText(text: LocalizedWorkflowText, locale: "en" | "zh-CN"): string {
  if (typeof text === "string") return text;
  return locale === "zh-CN" ? text["zh-CN"] : text.en;
}

export function updateLocalizedWorkflowText(
  prev: LocalizedWorkflowText | undefined,
  locale: "en" | "zh-CN",
  nextValue: string,
): LocalizedWorkflowText {
  const trimmed = nextValue.trim();
  if (!prev) return trimmed;
  if (typeof prev === "string") return trimmed;
  return locale === "zh-CN" ? { en: prev.en, "zh-CN": trimmed } : { en: trimmed, "zh-CN": prev["zh-CN"] };
}
