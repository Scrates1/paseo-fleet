import { z } from "zod";
import type { KitProfile } from "./kit-profile.ts";

export const ROUTE_ROLES = ["coordinator", "triage", "explorer", "redteam", "worker", "reviewer"] as const;
export type RouteRole = (typeof ROUTE_ROLES)[number];
export const ROUTE_PROFILE_ID_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

const orderedCandidates = z.array(z.string().regex(ROUTE_PROFILE_ID_RE)).min(1).max(50)
  .refine(ids => new Set(ids).size === ids.length, "A candidate may occur only once per role");
export const RoleRoutesSchema = z.strictObject({
  version: z.literal(1),
  roles: z.strictObject({
    coordinator: orderedCandidates,
    triage: orderedCandidates,
    explorer: orderedCandidates,
    redteam: orderedCandidates,
    worker: orderedCandidates,
    reviewer: orderedCandidates,
  }),
});
export type RoleRoutes = z.infer<typeof RoleRoutesSchema>;

// Match the engineering skill's provider/model allowlist without assigning quality scores.
export function isRouteCandidate(profile: Pick<KitProfile, "provider" | "model"> & Partial<KitProfile>): boolean {
  const { provider, model } = profile;
  if (typeof provider !== "string" || typeof model !== "string") return false;
  if (profile.disabled !== undefined && profile.disabled !== false) return false;
  if (profile.archivedAt != null || (profile.archived !== undefined && profile.archived !== false)) return false;
  if (profile.enabled !== undefined && profile.enabled !== true &&
      (typeof profile.enabled !== "string" || !["enabled", "true"].includes(profile.enabled.toLowerCase()))) return false;
  if (profile.status !== undefined && profile.status !== "available") return false;
  if (/claude|anthropic|opus|sonnet|haiku|fallback|orchestrator|auto/.test(model)) return false;
  if (["google", "gemini", "antigravity"].includes(provider) && /^gemini(-[a-z0-9._-]+)?$/.test(model)) {
    return !/gpt|codex/.test(model);
  }
  return ["codex", "openai", "antigravity"].includes(provider) &&
    /^(gpt|chatgpt|codex|o[0-9]+)(-[a-z0-9._-]+)?$/.test(model) && !model.includes("gemini");
}

export function validateRoleRoutes(value: unknown, profiles: readonly KitProfile[]): RoleRoutes {
  const parsed = RoleRoutesSchema.safeParse(value);
  if (!parsed.success) throw Error("角色候选格式无效。六个职责各需 1 到 50 个不同的配置 ID，版本应为 1。");
  const byId = new Map(profiles.map(profile => [profile.id, profile]));
  if (byId.size !== profiles.length) throw Error("同一配置 ID 不能指向多个候选模型。");
  for (const role of ROUTE_ROLES) {
    for (const id of parsed.data.roles[role]) {
      const profile = byId.get(id);
      if (!profile) throw Error('候选配置 ' + id + ' 仍被 ' + role + ' 引用。请先移除该引用，再删除或停用配置。');
      if (!isRouteCandidate(profile)) throw Error('配置 ' + id + ' 不能用于 ' + role + '。请检查服务商、模型和启用状态。');
    }
  }
  return parsed.data;
}
