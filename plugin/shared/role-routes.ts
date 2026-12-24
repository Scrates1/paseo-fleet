import { z } from "zod";
import type { KitProfile, KitProfileOverride } from "./kit-profile.ts";

export const ROUTE_ROLES = ["coordinator", "triage", "explorer", "redteam", "worker", "reviewer"] as const;
export type RouteRole = (typeof ROUTE_ROLES)[number];
export const ROUTE_PROFILE_ID_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

const allowedKey = (value: string) => !["constructor", "prototype", "__proto__"].includes(value);
const routeId = z.string().regex(ROUTE_PROFILE_ID_RE).refine(allowedKey);

// Strict object parsers may silently discard __proto__ before reporting unexpected keys.
const safeObject = z.unknown().refine(raw =>
  !!raw && typeof raw === "object" && !Array.isArray(raw) &&
  [null, Object.prototype].includes(Object.getPrototypeOf(raw)) && Object.keys(raw).every(allowedKey),
  { abort: true },
);

export const ModelCandidateEntrySchema = safeObject.pipe(z.strictObject({
  provider: z.string(),
  model: z.string(),
  thinkingOptionId: routeId.optional(),
})).refine(isRouteCandidate, "Unknown or prohibited model");
export type ModelCandidateEntry = z.infer<typeof ModelCandidateEntrySchema>;

export function modelCandidateKey(entry: KitProfileOverride) {
  return JSON.stringify([entry.provider, entry.model, entry.thinkingOptionId ?? null]);
}

// The live device head replaces slot one. The permission mode belongs to the role.
export function modelCandidateSequence(
  head: KitProfileOverride & { provider: string },
  ordered: readonly ModelCandidateEntry[],
) {
  const key = modelCandidateKey(head);
  const tail = ordered.slice(1).filter(entry => modelCandidateKey(entry) !== key);
  return [head, ...tail.map(entry => ({ ...entry, modeId: head.modeId }))];
}

export const ModelCandidatesSchema = z.array(ModelCandidateEntrySchema).min(1).max(50)
  .refine(entries => new Set(entries.map(modelCandidateKey)).size === entries.length, "Duplicate model candidate");

const candidateMap = safeObject.pipe(z.record(routeId, ModelCandidatesSchema));

const orderedCandidates = z.array(routeId).min(1).max(50)
  .refine(ids => new Set(ids).size === ids.length, "A candidate may occur only once per role");
export const RoleRoutesSchema = safeObject.pipe(z.strictObject({
  version: z.literal(1),
  roles: safeObject.pipe(z.strictObject({
    coordinator: orderedCandidates,
    triage: orderedCandidates,
    explorer: orderedCandidates,
    redteam: orderedCandidates,
    worker: orderedCandidates,
    reviewer: orderedCandidates,
  })),
  modelCandidates: candidateMap.optional(),
}));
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
  for (const [id, entries] of Object.entries(parsed.data.modelCandidates ?? {})) {
    const profile = byId.get(id);
    if (!profile || !isRouteCandidate(profile)) throw Error("模型候选引用了不存在或未启用的角色 " + id + "。");
    if (modelCandidateKey(profile) !== modelCandidateKey(entries[0])) {
      throw Error("请同时更新角色 " + id + " 的默认模型、推理选项与首个候选。");
    }
  }
  return parsed.data;
}
