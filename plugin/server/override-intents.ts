import type { HostOverrideRecord } from "../shared/contracts-overrides.ts";
import type { KitProfileOverride } from "../shared/kit-profile.ts";
import type { HostInspectionResult } from "../shared/remote-ops.ts";
import { isMirroredPinResolvingBlocker, validateHostOverrides } from "./hub-host-overrides.ts";
import type { HubSnapshot } from "./hub-sync.ts";

interface OverrideIntentsPayload {
  protocol: 2;
  explicit: Record<string, KitProfileOverride | null>;
  default_ok: Record<string, boolean>;
  current_ok: Record<string, boolean>;
  auto: Record<string, KitProfileOverride>;
  base: Record<string, KitProfileOverride>;
}

interface PushOverridePayloads {
  legacyProfileOverrides: Record<string, KitProfileOverride | null>;
  overrideIntents: OverrideIntentsPayload;
  appliedOverrides: Record<string, KitProfileOverride | null>;
}

function copyOverridesMap(source: Record<string, KitProfileOverride | null>): Record<string, KitProfileOverride> {
  const out: Record<string, KitProfileOverride> = {};
  for (const [roleId, entry] of Object.entries(source)) {
    if (entry && typeof entry === "object") {
      out[roleId] = { ...entry };
    }
  }
  return out;
}

function buildAutoOverrides(
  snapshot: HubSnapshot,
  inspection: HostInspectionResult,
  autoAdapt: boolean,
): Record<string, KitProfileOverride> {
  if (!autoAdapt) return {};
  const auto = copyOverridesMap(inspection.autoMatchedOverrides);
  const ordered = new Set(Object.keys(snapshot.roleRoutes?.modelCandidates ?? {}));
  for (const id of ordered) delete auto[id];
  for (const role of inspection.roleStatuses) {
    if (ordered.has(role.id)) continue;
    if (role.defaultAvailable === false && inspection.detectedOverrides[role.id] && !(role.id in auto)) {
      auto[role.id] = { ...inspection.detectedOverrides[role.id] };
    }
  }
  validateHostOverrides(snapshot, inspection, auto, {});
  return auto;
}

interface BuildExplicitOverridesInput {
  snapshot: HubSnapshot;
  inspection: HostInspectionResult;
  explicitOverrides: Record<string, KitProfileOverride | null>;
  autoMap: Record<string, KitProfileOverride>;
  baseMap: Record<string, KitProfileOverride>;
  mirroredHostRecord?: HostOverrideRecord | null;
}

function buildExplicitOverrides({
  snapshot,
  inspection,
  explicitOverrides,
  autoMap,
  baseMap,
  mirroredHostRecord,
}: BuildExplicitOverridesInput): Record<string, KitProfileOverride | null> {
  const explicitOut: Record<string, KitProfileOverride | null> = {};
  for (const [roleId, patch] of Object.entries(explicitOverrides)) {
    if (patch === null) {
      explicitOut[roleId] = null;
      continue;
    }
    if (!patch || typeof patch !== "object") continue;
    const isFullReplace =
      typeof patch.provider === "string" &&
      patch.provider.trim().length > 0 &&
      typeof patch.model === "string" &&
      patch.model.trim().length > 0;
    if (isFullReplace) {
      explicitOut[roleId] = { ...patch };
    } else {
      const mergeBase = mirroredHostRecord?.roles[roleId]?.override ?? autoMap[roleId] ?? baseMap[roleId];
      explicitOut[roleId] = mergeBase ? { ...mergeBase, ...patch } : { ...patch };
    }
  }
  validateHostOverrides(snapshot, inspection, explicitOut, explicitOverrides);
  return explicitOut;
}

export function buildPushOverridePayloads(
  snapshot: HubSnapshot,
  inspection: HostInspectionResult,
  explicitOverrides: Record<string, KitProfileOverride | null>,
  autoAdapt: boolean,
  mirroredHostRecord?: HostOverrideRecord | null,
): PushOverridePayloads {
  const default_ok: Record<string, boolean> = {};
  const current_ok: Record<string, boolean> = {};
  const legacyProfileOverrides: Record<string, KitProfileOverride | null> = {};

  for (const role of inspection.roleStatuses) {
    default_ok[role.id] = Boolean(role.defaultAvailable);
    const liveOk = role.state === "synced" || role.state === "adapted";
    const mirroredOk = !role.installed && isMirroredPinResolvingBlocker(role.id, inspection, mirroredHostRecord);
    current_ok[role.id] = liveOk || mirroredOk;
    if (role.state === "synced" || role.state === "drifted" || (role.state === "missing" && role.defaultAvailable)) {
      legacyProfileOverrides[role.id] = null;
    }
  }

  const base = copyOverridesMap(inspection.detectedOverrides);
  const auto = buildAutoOverrides(snapshot, inspection, autoAdapt);
  const explicit = buildExplicitOverrides({
    snapshot,
    inspection,
    explicitOverrides,
    autoMap: auto,
    baseMap: base,
    mirroredHostRecord,
  });

  for (const [roleId, entry] of Object.entries(auto)) {
    legacyProfileOverrides[roleId] = { ...entry };
  }
  for (const [roleId, entry] of Object.entries(explicit)) {
    legacyProfileOverrides[roleId] = entry === null ? null : { ...entry };
  }

  const appliedOverrides: Record<string, KitProfileOverride | null> = { ...auto, ...explicit };
  return {
    legacyProfileOverrides,
    overrideIntents: {
      protocol: 2,
      explicit,
      default_ok,
      current_ok,
      auto,
      base,
    },
    appliedOverrides,
  };
}

export function enrichInspectionWithOverrides(
  inspection: HostInspectionResult,
  overrideRecord: HostOverrideRecord | null,
): HostInspectionResult {
  const authoritative = Boolean(overrideRecord?.authoritative);
  const roleStatuses = inspection.roleStatuses.map((role) => {
    if (authoritative && overrideRecord) {
      const entry = overrideRecord.roles[role.id];
      if (entry) {
        return {
          ...role,
          overrideSource: entry.source,
          ...(entry.suspended ? { suspendedOverride: structuredClone(entry.suspended) } : {}),
        };
      }
      return { ...role, overrideSource: null };
    }
    return {
      ...role,
      overrideSource: role.state === "adapted" ? ("legacy" as const) : null,
    };
  });
  return { ...inspection, roleStatuses };
}
