import { RoleRoutesSchema, validateRoleRoutes } from "../shared/role-routes.ts";
import type { RoleRoutes } from "../shared/role-routes.ts";
import { composeRevision, KitValidationError } from "./hub-types.ts";
import type { HubProfile, PublishHubKitOptions, PublishLayers } from "./hub-types.ts";
import { KitWriteError } from "./hub-write-error.ts";

export const ROLE_ROUTES_FILE = "paseo-engineering/role-routes.json";

export function parseRoleRoutes(raw: unknown): RoleRoutes {
  const parsed = RoleRoutesSchema.safeParse(raw);
  if (!parsed.success) throw new KitValidationError("候选配置无效，请检查版本、六个职责和各自的候选顺序。");
  return parsed.data;
}

// Previous clients only edit responsibilities. Omitting the map (even when resetting
// responsibilities) must never erase independent model choices made by a newer client.
export function publishRoleRoutes(edits: PublishHubKitOptions, layers: PublishLayers) {
  const previous = layers.prevPrivateLayer?.roleRoutes;
  const change = edits.roleRoutes;
  if (change === undefined) return previous;
  if (change?.modelCandidates !== undefined || !previous?.modelCandidates) return change;
  if (change) return { ...change, modelCandidates: previous.modelCandidates };
  if (!Object.keys(previous.modelCandidates).length) return null;
  const source = layers.prevPrivateLayer?.files[ROLE_ROUTES_FILE] ??
    layers.nextUpstreamResult?.layer.files[ROLE_ROUTES_FILE];
  if (!source) throw new KitValidationError("请先恢复支持候选模型的工程技能。");
  const defaults = parseRoleRoutes(JSON.parse(source));
  return { ...defaults, modelCandidates: previous.modelCandidates };
}

export function applyRoleRoutes(
  files: Record<string, string>,
  profiles: HubProfile[],
  override?: RoleRoutes,
) {
  const source = files[ROLE_ROUTES_FILE];
  if (source === undefined) {
    if (override === undefined) return {};
    throw new KitValidationError("当前工程技能不支持候选配置。请恢复该技能或先清除候选覆盖。");
  }
  let defaults: RoleRoutes;
  try {
    defaults = parseRoleRoutes(JSON.parse(source));
  } catch {
    throw new KitValidationError("工程技能的 role-routes.json 默认配置无效。");
  }
  let roleRoutes: RoleRoutes;
  try {
    if (defaults.modelCandidates === undefined && override?.modelCandidates !== undefined) {
      throw Error("请先升级工程技能，再保存角色候选模型。");
    }
    roleRoutes = validateRoleRoutes({ ...defaults, ...override }, profiles);
  } catch (err) {
    throw new KitValidationError(err instanceof Error ? err.message : "角色候选配置无效");
  }
  // Only mutate the composed file map. Inherited files remain byte-identical after a reset.
  if (override !== undefined) files[ROLE_ROUTES_FILE] = JSON.stringify(roleRoutes, null, 2) + "\n";
  const roleRoutesOverridden = override !== undefined &&
    (defaults.modelCandidates === undefined || JSON.stringify(roleRoutes.roles) !== JSON.stringify(defaults.roles));
  return { roleRoutes, roleRoutesOverridden };
}

export function verifyRouteRevision(edits: PublishHubKitOptions, layers: PublishLayers): void {
  if (edits.roleRoutes === undefined && edits.roleRoutesBaseRevision === undefined) return;
  if (edits.roleRoutes === undefined || edits.roleRoutesBaseRevision === undefined) {
    throw new KitWriteError({ ok: false, code: "VALIDATION_ERROR", message: "候选变更必须绑定当前生效版本。" });
  }
  const upstream = layers.nextUpstreamResult;
  if (upstream?.stale || (layers.nextExtends && !upstream)) {
    throw new KitWriteError({ ok: false, code: "UPSTREAM_UNREACHABLE", message: "无法确认上游最新版本，请刷新后重试。" });
  }
  const revision = composeRevision(edits.baseRevision, upstream?.layer.revision ?? null);
  if (edits.roleRoutesBaseRevision !== revision) {
    throw new KitWriteError({ ok: false, code: "CONFLICT", message: "候选配置的生效版本已变化，请刷新后重试。" });
  }
}
