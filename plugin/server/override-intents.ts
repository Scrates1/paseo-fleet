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

function ownEntry<T>(record: Record<string, T> | undefined, key: string): T | undefined {
  return record && Object.hasOwn(record, key) ? record[key] : undefined;
}

function setSafeEntry<T>(record: Record<string, T>, key: string, value: T): void {
  if (key !== "__proto__") record[key] = value;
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
    if (roleId === "__proto__") continue;
    if (patch === null) {
      setSafeEntry(explicitOut, roleId, null);
      continue;
    }
    if (!patch || typeof patch !== "object") continue;
    const isFullReplace =
      typeof patch.provider === "string" &&
      patch.provider.trim().length > 0 &&
      typeof patch.model === "string" &&
      patch.model.trim().length > 0;
    if (isFullReplace) {
      setSafeEntry(explicitOut, roleId, { ...patch });
    } else {
      const stored = ownEntry(mirroredHostRecord?.roles, roleId);
      const prior = stored?.override;
      const mergeBase = prior ?? ownEntry(autoMap, roleId) ?? ownEntry(baseMap, roleId);
      setSafeEntry(explicitOut, roleId, mergeBase ? { ...mergeBase, ...patch } : { ...patch });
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
    const detectedRaw = ownEntry(inspection.detectedOverrides, role.id);
    const detected = detectedRaw ? { ...detectedRaw } : undefined;
    if (detected) setSafeEntry(base, role.id, detected);
    if (autoAdapt && role.defaultAvailable === false) {
      const autoRaw = ownEntry(inspection.autoMatchedOverrides, role.id);
      const match = (autoRaw ? { ...autoRaw } : undefined) ?? detected;
      if (match) setSafeEntry(auto, role.id, { ...match });
    }
    setSafeEntry(default_ok, role.id, Boolean(role.defaultAvailable));
    const liveOk = role.currentAvailable ?? (role.state === "synced" || role.state === "adapted");
    const mirroredOk = !role.installed && isMirroredPinResolvingBlocker(role.id, inspection, mirroredHostRecord);
    setSafeEntry(current_ok, role.id, liveOk || mirroredOk);
    if (role.state === "synced" || role.state === "drifted" || (role.state === "missing" && role.defaultAvailable)) {
      setSafeEntry(legacyProfileOverrides, role.id, null);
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
    setSafeEntry(legacyProfileOverrides, roleId, { ...entry });
  }
  for (const [roleId, entry] of Object.entries(explicit)) {
    setSafeEntry(legacyProfileOverrides, roleId, entry === null ? null : { ...entry });
  }

  const auto_exclusions: OverrideIntentsPayload["auto_exclusions"] = [];

  const appliedOverrides: Record<string, KitProfileOverride | null> = {};
  for (const [roleId, entry] of Object.entries(auto)) {
    setSafeEntry(appliedOverrides, roleId, entry);
  }
  for (const [roleId, entry] of Object.entries(explicit)) {
    setSafeEntry(appliedOverrides, roleId, entry);
  }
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
      const entry = ownEntry(overrideRecord.roles, role.id);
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
