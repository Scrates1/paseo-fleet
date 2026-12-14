import type { KitProfileOverride } from "../shared/kit-profile.ts";
import type { RoleInspection } from "../shared/remote-ops.ts";
import type { HostViewModel } from "./fleet-model.ts";
import type { TranslateFn } from "./i18n.ts";
import {
  type FleetCatalogAggregate,
  type KitProfile,
  isModelConfigAvailableOnHost,
} from "./kit-model.ts";
import type { PushTargetSpec } from "./kit-publish-runner.ts";
import {
  type ModelConfigValue,
  buildFleetProviderCatalog,
  resolveProviderModeMetaFromCatalog,
} from "./model-config-form.tsx";
import type { RoleEditViewProps } from "./role-edit-view.tsx";
import type { HostOverrideDraft } from "./role-hosts-section.tsx";

export function pickDefaultCreateConfig(
  fleetCatalog: FleetCatalogAggregate,
  t?: TranslateFn,
): ModelConfigValue {
  const catalog = buildFleetProviderCatalog(fleetCatalog, t);
  const firstReady = catalog.providers.find((p) => p.available) ?? catalog.providers[0];
  const provider = firstReady?.id ?? "codex";
  const models = firstReady?.models ?? [];
  const defaultModel = models.find((m) => m.isDefault) ?? models[0] ?? null;
  const modeMeta = resolveProviderModeMetaFromCatalog(catalog, provider);
  const thinking =
    defaultModel && defaultModel.thinkingOptions.length === 0
      ? ""
      : (defaultModel?.defaultThinkingOptionId ??
        (defaultModel?.thinkingOptions.some((o) => o.id === "high")
          ? "high"
          : defaultModel
            ? ""
            : "high"));
  return {
    provider,
    model: defaultModel?.id ?? "",
    modeId: modeMeta.defaultModeId ?? "",
    thinkingOptionId: thinking,
  };
}

export function stripTransientOrigin(profile: KitProfile): KitProfile {
  if (!("origin" in profile)) return profile;
  const copy = { ...profile };
  delete copy.origin;
  return copy;
}

export function isRoleFollowingDefault(rs: RoleInspection | undefined): boolean {
  if (!rs) return true;
  const hasPinnedOverride =
    rs.overrideSource === "explicit" ||
    rs.overrideSource === "legacy" ||
    Boolean(rs.suspendedOverride);
  if (hasPinnedOverride) return false;
  return rs.state !== "adapted" || rs.overrideSource === "auto" || rs.overrideSource === null;
}

export function buildRolePushTargets({
  existingRole,
  needsGit,
  targetRole,
  withFleetPush,
  syncableHosts,
  dirtyHosts,
  hostModels,
  hostDrafts,
  buildHostOverridePatch,
}: {
  existingRole: KitProfile | null;
  needsGit: boolean;
  targetRole: KitProfile;
  withFleetPush: boolean;
  syncableHosts: HostViewModel[];
  dirtyHosts: string[];
  hostModels: RoleEditViewProps["hostModels"];
  hostDrafts: Record<string, HostOverrideDraft>;
  buildHostOverridePatch: (
    hostModel: HostViewModel,
    draft: HostOverrideDraft,
    targetRole: KitProfile,
  ) => Record<string, KitProfileOverride | null> | undefined;
}) {
  const defaultModelChanged =
    needsGit && existingRole &&
    (existingRole.provider !== targetRole.provider ||
      existingRole.model !== targetRole.model ||
      (existingRole.modeId ?? "") !== (targetRole.modeId ?? "") ||
      (existingRole.thinkingOptionId ?? "") !== (targetRole.thinkingOptionId ?? ""));

  const targetMap = new Map<string, PushTargetSpec>();
  if (withFleetPush) {
    if (needsGit) {
      for (const m of syncableHosts) {
        const sid = m.host.serverId;
        if (dirtyHosts.includes(sid)) continue;
        let overridePatch: Record<string, KitProfileOverride | null> | undefined;
        if (defaultModelChanged && existingRole) {
          const rs = m.live?.roleStatuses?.find((r) => r.id === existingRole.id);
          const wasFollowingDefault = isRoleFollowingDefault(rs);
          if (wasFollowingDefault && isModelConfigAvailableOnHost(targetRole, m.live)) {
            overridePatch = { [targetRole.id]: null };
          }
        }
        targetMap.set(sid, { serverId: sid, label: m.host.label, overridePatch });
      }
    }
    for (const sid of dirtyHosts) {
      const m = hostModels.find((x) => x.host.serverId === sid);
      const draft = hostDrafts[sid];
      if (!m || !draft) continue;
      targetMap.set(sid, {
        serverId: sid,
        label: m.host.label,
        overridePatch: buildHostOverridePatch(m, draft, targetRole),
      });
    }
  }
  return [...targetMap.values()];
}
