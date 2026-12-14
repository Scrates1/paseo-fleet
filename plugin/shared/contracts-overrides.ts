import { z } from "zod";
import type { KitProfileOverride } from "./kit-profile.ts";

export const OverrideSourceSchema = z.enum(["explicit", "auto", "legacy"]);
export type OverrideSource = z.infer<typeof OverrideSourceSchema>;

export const ProfileOverrideValueSchema = z
  .object({
    provider: z.string().min(1).max(128).optional(),
    model: z.string().min(1).max(256).optional(),
    modeId: z.string().min(1).max(128).nullable().optional(),
    thinkingOptionId: z.string().min(1).max(128).nullable().optional(),
  })
  .strict();

const HostRoleOverrideEntrySchema = z
  .object({
    source: OverrideSourceSchema,
    override: ProfileOverrideValueSchema.optional(),
    suspended: ProfileOverrideValueSchema.optional(),
  })
  .strict();
export type HostRoleOverrideEntry = z.infer<typeof HostRoleOverrideEntrySchema>;

const HostOverrideRecordSchema = z
  .object({
    serverId: z.string().regex(/^[\w.-]{1,128}$/),
    authoritative: z.boolean(),
    updatedAt: z.string(),
    roles: z.record(z.string(), HostRoleOverrideEntrySchema),
  })
  .strict();
export type HostOverrideRecord = z.infer<typeof HostOverrideRecordSchema>;

const SERVER_ID_RE = /^[\w.-]{1,128}$/;
const ROLE_ID_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
const SENSITIVE_KEY_RE = /password|token|secret|private.?key|authorization|cookie|env|api.?key|pairing/i;
const SENSITIVE_VALUE_RE = /paseo:\/\//i;
const ALLOWED_OVERRIDE_KEYS = new Set(["provider", "model", "modeId", "thinkingOptionId"]);
const ALLOWED_ENTRY_KEYS = new Set(["source", "override", "suspended"]);

function scanOverrideSafety(value: unknown, depth = 0): void {
  if (depth > 8) throw Error("Override metadata too deep");
  if (typeof value === "string") {
    if (value.length > 512) throw Error("Oversized override metadata string");
    if (SENSITIVE_VALUE_RE.test(value)) throw Error("Sensitive override value rejected");
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(key)) {
        throw Error(`Sensitive override key rejected: ${key}`);
      }
      scanOverrideSafety(nested, depth + 1);
    }
  }
}

function sanitizeOverrideValue(raw: unknown): KitProfileOverride {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw Error("Override value must be an object");
  }
  const out: KitProfileOverride = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!ALLOWED_OVERRIDE_KEYS.has(key)) {
      throw Error(`Unsupported override field: ${key}`);
    }
    if (val === undefined) continue;
    if (key === "provider" || key === "model") {
      if (typeof val !== "string" || !val.trim() || val.length > 256) {
        throw Error(`Invalid override ${key}`);
      }
      out[key] = val.trim();
    } else if (key === "modeId" || key === "thinkingOptionId") {
      if (val !== null && (typeof val !== "string" || !val.trim() || val.length > 128)) {
        throw Error(`Invalid override ${key}`);
      }
      out[key] = val === null ? null : val.trim();
    }
  }
  return out;
}

function sanitizeHostRoleEntry(raw: unknown): HostRoleOverrideEntry {
  scanOverrideSafety(raw);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw Error("Host override role entry must be an object");
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!ALLOWED_ENTRY_KEYS.has(key)) {
      throw Error(`Unsupported host override entry field: ${key}`);
    }
  }
  const source = obj.source;
  if (source !== "explicit" && source !== "auto" && source !== "legacy") {
    throw Error("Invalid host override source");
  }
  const out: HostRoleOverrideEntry = { source };
  if (obj.override !== undefined) {
    out.override = sanitizeOverrideValue(obj.override);
  }
  if (obj.suspended !== undefined) {
    out.suspended = sanitizeOverrideValue(obj.suspended);
  }
  return out;
}

export function sanitizeHostOverrideRoles(raw: unknown): Record<string, HostRoleOverrideEntry> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw Error("Host override roles must be an object");
  }
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > 128) throw Error("Too many host override roles");
  const roles: Record<string, HostRoleOverrideEntry> = {};
  for (const [roleId, entry] of entries) {
    if (!ROLE_ID_RE.test(roleId)) throw Error(`Invalid override roleId: ${roleId}`);
    roles[roleId] = sanitizeHostRoleEntry(entry);
  }
  return roles;
}

export function sanitizeHostOverrideRecord(raw: unknown): HostOverrideRecord {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw Error("Host override record must be an object");
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (SENSITIVE_KEY_RE.test(key)) {
      throw Error(`Sensitive override key rejected: ${key}`);
    }
    if (key !== "serverId" && key !== "authoritative" && key !== "updatedAt" && key !== "roles") {
      throw Error(`Unsupported host override record field: ${key}`);
    }
  }
  if (typeof obj.serverId !== "string" || !SERVER_ID_RE.test(obj.serverId)) {
    throw Error("Invalid host override serverId");
  }
  if (typeof obj.authoritative !== "boolean") {
    throw Error("Invalid host override authoritative flag");
  }
  if (typeof obj.updatedAt !== "string" || !obj.updatedAt.trim()) {
    throw Error("Invalid host override updatedAt");
  }
  scanOverrideSafety(obj.updatedAt);
  return {
    serverId: obj.serverId,
    authoritative: obj.authoritative,
    updatedAt: obj.updatedAt,
    roles: sanitizeHostOverrideRoles(obj.roles),
  };
}
