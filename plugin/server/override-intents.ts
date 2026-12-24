import { isPendingModel } from "../shared/remote-ops-models.ts";
import type { HostOverrideRecord } from "../shared/contracts-overrides.ts";
import type { KitProfileOverride } from "../shared/kit-profile.ts";
import type { HostInspectionResult } from "../shared/remote-ops.ts";
import { isMirroredPinResolvingBlocker, validateHostOverrides } from "./hub-host-overrides.ts";
import type { HubSnapshot } from "./hub-sync.ts";

interface OverrideIntentsPayload {
  protocol: 2;
  auto_exclusions: [provider: string, model: string][];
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

function automaticOverride(inspection: HostInspectionResult, roleId: string, entry?: KitProfileOverride) {
  if (!entry) return undefined;
  const role = inspection.roleStatuses.find(r => r.id === roleId);
  const provider = entry.provider ?? role?.expectedProvider ?? "";
  const model = entry.model ?? role?.expectedModel ?? "";
  const label = inspection.catalog[provider]?.find(m => m.id === model)?.label;
  return isPendingModel(provider, model, label) ? undefined : { ...entry };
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
      const stored = mirroredHostRecord?.roles[roleId];
      const prior = stored?.source === "auto"
        ? automaticOverride(inspection, roleId, stored.override)
        : stored?.override;
      const mergeBase = prior ?? autoMap[roleId] ?? baseMap[roleId];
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
  const base: Record<string, KitProfileOverride> = {};
  const auto: Record<string, KitProfileOverride> = {};

  for (const role of inspection.roleStatuses) {
    const detected = automaticOverride(inspection, role.id, inspection.detectedOverrides[role.id]);
    if (detected) base[role.id] = detected;
    if (autoAdapt && role.defaultAvailable === false) {
      const match = automaticOverride(inspection, role.id, inspection.autoMatchedOverrides[role.id]) ?? detected;
      if (match) auto[role.id] = { ...match };
    }
    default_ok[role.id] = Boolean(role.defaultAvailable);
    const liveOk = role.currentAvailable ?? (role.state === "synced" || role.state === "adapted");
    const mirroredOk = !role.installed && isMirroredPinResolvingBlocker(role.id, inspection, mirroredHostRecord);
    current_ok[role.id] = liveOk || mirroredOk;
    if (role.state === "synced" || role.state === "drifted" || (role.state === "missing" && role.defaultAvailable)) {
      legacyProfileOverrides[role.id] = null;
    }
  }

  validateHostOverrides(snapshot, inspection, auto, {});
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

  // The target may have an older automatic selection unknown to this Hub.
  // Send exact excluded pairs from this inspection, never the labels or entire catalog.
  const auto_exclusions: OverrideIntentsPayload["auto_exclusions"] = [];
  for (const [provider, models] of Object.entries(inspection.catalog)) {
    for (const model of models) {
      if (isPendingModel(provider, model.id, model.label)) auto_exclusions.push([provider, model.id]);
    }
  }

  const appliedOverrides: Record<string, KitProfileOverride | null> = { ...auto, ...explicit };
  return {
    legacyProfileOverrides,
    overrideIntents: {
      protocol: 2,
      auto_exclusions,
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
