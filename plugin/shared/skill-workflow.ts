import { z } from "zod";

const LocalizedStringSchema = z.union([
  z.string().trim().min(1).max(400),
  z.object({
    en: z.string().trim().min(1).max(400),
    "zh-CN": z.string().trim().min(1).max(400),
  }),
]);
export type LocalizedWorkflowText = z.infer<typeof LocalizedStringSchema>;

export const SkillWorkflowRoleSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/),
  tag: z.string().trim().min(1).max(48).optional(),
  writable: z.boolean().default(false),
  name: LocalizedStringSchema,
  summary: LocalizedStringSchema,
});
export type SkillWorkflowRole = z.infer<typeof SkillWorkflowRoleSchema>;

export const SkillWorkflowStageSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/),
  name: LocalizedStringSchema,
  role: z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/),
  count: z.string().trim().min(1).max(24).optional(),
  parallel: z.boolean().optional(),
  humanStop: z.boolean().optional(),
});
export type SkillWorkflowStage = z.infer<typeof SkillWorkflowStageSchema>;

export const SkillWorkflowModeSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/),
  name: LocalizedStringSchema,
  summary: LocalizedStringSchema.optional(),
  stages: z.array(SkillWorkflowStageSchema).min(1).max(24),
});
export type SkillWorkflowMode = z.infer<typeof SkillWorkflowModeSchema>;

export const SkillWorkflowSchema = z
  .object({
    version: z.literal(1),
    skill: z.string().trim().min(1).max(64).optional(),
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
    for (let m = 0; m < wf.modes.length; m++) {
      const stages = wf.modes[m].stages;
      for (let s = 0; s < stages.length; s++) {
        if (!roleIds.has(stages[s].role)) {
          ctx.addIssue({
            code: "custom",
            path: ["modes", m, "stages", s, "role"],
            message: `Unknown workflow role reference: ${stages[s].role}`,
          });
        }
      }
    }
  });
export type SkillWorkflow = z.infer<typeof SkillWorkflowSchema>;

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
