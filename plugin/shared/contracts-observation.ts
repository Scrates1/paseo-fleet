import { z } from "zod";

export const ObservationRecordSchema = z
  .object({
    serverId: z.string().regex(/^[\w.-]{1,128}$/),
    label: z.string().nullable().optional(),
    lastObservedAt: z.string().nullable().optional(),
    online: z.boolean().nullable().optional(),
    installedDigest: z.string().nullable().optional(),
    sourceRevision: z.string().nullable().optional(),
    targetRevision: z.string().nullable().optional(),
    lastSyncAt: z.string().nullable().optional(),
    lastSyncStatus: z.string().nullable().optional(),
    blockers: z.array(z.string()).optional(),
    probeBlockers: z.array(z.string()).optional(),
    rpcBlockers: z.array(z.string()).optional(),
    observationKind: z.enum(["rpc", "remote"]).optional(),
    lastError: z.string().nullable().optional(),
    status: z.string().nullable().optional(),
    syncMode: z.enum(["hub_push"]).nullable().optional(),
  })
  .passthrough();
export type ObservationRecord = z.infer<typeof ObservationRecordSchema>;

const allowedObservationKeys = new Set([
  "serverId",
  "label",
  "lastObservedAt",
  "online",
  "installedDigest",
  "sourceRevision",
  "targetRevision",
  "lastSyncAt",
  "lastSyncStatus",
  "blockers",
  "probeBlockers",
  "rpcBlockers",
  "observationKind",
  "lastError",
  "status",
  "syncMode",
]);
const blockerKeys = new Set(["blockers", "probeBlockers", "rpcBlockers"]);
const RETIRED_LEGACY_BLOCKERS = new Set([
  "GIT_MISSING",
  "CHEZMOI_MISSING",
  "REPO_UNAUTHORIZED",
  "CONFLICTING_INSTALL",
  "PROBE_FAILED",
  "REMOTE_OPERATION_FAILED",
]);
const stringNullableKeys = new Set([
  "label",
  "lastObservedAt",
  "installedDigest",
  "sourceRevision",
  "targetRevision",
  "lastSyncAt",
  "lastSyncStatus",
  "lastError",
  "status",
]);
const boolNullableKeys = new Set(["online"]);

export function sanitizeObservationRecord(input: unknown): ObservationRecord {
  const scan = (v: unknown, depth = 0): void => {
    if (depth > 10) throw Error("Observation too deep");
    if (typeof v === "string" && v.length > 2048) throw Error("Oversized observation");
    if (v && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) {
        if (/password|token|secret|private.?key|authorization|cookie|env/i.test(k)) {
          throw Error("Sensitive observation key");
        }
        scan(x, depth + 1);
      }
    }
  };
  scan(input);
  if (!input || typeof input !== "object" || Array.isArray(input) || JSON.stringify(input).length > 16384) {
    throw Error("Invalid observation");
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (!allowedObservationKeys.has(k) || v === undefined) continue;
    if (k === "serverId") {
      if (typeof v !== "string" || !/^[\w.-]{1,128}$/.test(v)) throw Error("Invalid serverId");
    } else if (blockerKeys.has(k)) {
      if (!Array.isArray(v) || v.some((x) => typeof x !== "string" || !/^[A-Z_]{1,80}$/.test(x))) {
        throw Error("Invalid blockers");
      }
      out[k] = [...new Set(v.filter((x) => !RETIRED_LEGACY_BLOCKERS.has(x)))];
      continue;
    } else if (k === "observationKind") {
      if (v !== "rpc" && v !== "remote") throw Error("Invalid observationKind");
    } else if (k === "syncMode") {
      // Strip legacy git_pull syncMode seamlessly on live upgrade from dual-track builds.
      if (v === "git_pull") continue;
      if (v !== null && v !== "hub_push") throw Error("Invalid syncMode");
    } else if (stringNullableKeys.has(k)) {
      if (v !== null && typeof v !== "string") throw Error(`Invalid ${k}`);
    } else if (boolNullableKeys.has(k)) {
      if (v !== null && typeof v !== "boolean") throw Error(`Invalid ${k}`);
    } else {
      throw Error("Invalid summary field");
    }
    out[k] = v;
  }
  if (typeof out.serverId !== "string" || !/^[\w.-]{1,128}$/.test(out.serverId)) {
    throw Error("Invalid serverId");
  }
  return structuredClone(out) as ObservationRecord;
}
