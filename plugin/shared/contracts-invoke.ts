import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const contractIdSchema = z.string().regex(/^[\w.-]{1,128}$/);

export const MAX_SYSTEM_PROMPT_CHARS = 16384;
const LONE_SURROGATE_CHECK_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;

export function normalizeSystemPrompt(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value !== "string") throw Error("Profile systemPrompt must be a string");
  if (value.includes("\0")) throw Error("Profile systemPrompt contains NUL byte");
  if (LONE_SURROGATE_CHECK_RE.test(value)) throw Error("Profile systemPrompt contains invalid UTF-16 surrogate");
  const normalized = value.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return undefined;
  if (normalized.length > MAX_SYSTEM_PROMPT_CHARS) {
    throw Error(`Profile systemPrompt exceeds ${MAX_SYSTEM_PROMPT_CHARS} characters`);
  }
  return normalized;
}

export const PersonalAgentSummarySchema = z.strictObject({
  id: contractIdSchema,
  name: z.string().min(1).max(128),
  provider: z.string().min(1).max(128),
  model: z.string().min(1).max(128),
  modeId: z.string().min(1).max(128).optional(),
  thinkingOptionId: z.string().min(1).max(128).optional(),
  systemPrompt: z.string().min(1).max(16384),
});

export type PersonalAgentSummary = z.infer<typeof PersonalAgentSummarySchema>;

export const PersonalAgentInvokeModeSchema = z.enum(["delegate", "standalone"]);
export type PersonalAgentInvokeMode = z.infer<typeof PersonalAgentInvokeModeSchema>;

const PersonalAgentTargetSchema = z
  .string()
  .min(1)
  .max(128)
  .refine((s) => !/[\0\r\n]/.test(s), "Invalid target agent identifier");

const PersonalAgentTaskSchema = z
  .string()
  .transform((s) => s.replace(/\r\n?/g, "\n").trim())
  .refine((s) => s.length >= 1 && s.length <= 16384 && !s.includes("\0"), "Task must be 1..16384 chars");

export const PersonalAgentInvokeInputSchema = z.strictObject({
  workspaceId: contractIdSchema,
  parentAgentId: contractIdSchema.optional(),
  profileId: PersonalAgentTargetSchema,
  task: PersonalAgentTaskSchema,
  mode: PersonalAgentInvokeModeSchema.default("delegate"),
  includeRecentContext: z.boolean().default(true),
});

export type PersonalAgentInvokeInput = z.infer<typeof PersonalAgentInvokeInputSchema>;

const AvailableAgentRefSchema = z.strictObject({
  id: contractIdSchema,
  name: z.string().min(1).max(128),
});

export const PersonalAgentInvokeOutputSchema = z.discriminatedUnion("ok", [
  z.strictObject({
    ok: z.literal(true),
    childAgentId: contractIdSchema,
    profileId: contractIdSchema,
    profileName: z.string().min(1).max(128),
    mode: PersonalAgentInvokeModeSchema,
  }),
  z.strictObject({
    ok: z.literal(false),
    code: z.enum(["PROFILE_NOT_FOUND", "NO_PERSONAL_AGENTS", "LAUNCH_FAILED"]),
    message: z.string().min(1).max(1024),
    availableProfiles: z.array(AvailableAgentRefSchema).max(64).optional(),
  }),
]);

export type PersonalAgentInvokeOutput = z.infer<typeof PersonalAgentInvokeOutputSchema>;

export const personalAgentsListRpc = defineRpc({
  name: "paseoshared.personal.list",
  input: z.strictObject({}),
  output: z.strictObject({
    profiles: z.array(PersonalAgentSummarySchema).max(64),
  }),
});

export const personalAgentInvokeRpc = defineRpc({
  name: "paseoshared.personal.invoke",
  input: PersonalAgentInvokeInputSchema,
  output: PersonalAgentInvokeOutputSchema,
});

export type ParsedSlashAgentCommand =
  | {
      ok: true;
      target: string;
      task: string;
      mode: PersonalAgentInvokeMode;
      includeRecentContext: boolean;
    }
  | {
      ok: false;
      reason: "missing_target" | "missing_task";
      target?: string;
    };

function consumeLeadingToken(input: string): { token: string; rest: string } | null {
  const trimmed = input.trimStart();
  if (!trimmed) return null;
  const pairs: ReadonlyArray<readonly [string, string]> = [
    ['"', '"'],
    ["'", "'"],
    ["「", "」"],
  ];
  const first = trimmed[0];
  const quotedPrefix =
    (first === "&" || first === "@") && trimmed.length > 1 ? trimmed.slice(1) : trimmed;
  for (const [open, close] of pairs) {
    if (quotedPrefix.startsWith(open)) {
      const endIdx = quotedPrefix.indexOf(close, open.length);
      if (endIdx > open.length) {
        return {
          token: quotedPrefix.slice(open.length, endIdx).trim(),
          rest: quotedPrefix.slice(endIdx + close.length).trim(),
        };
      }
    }
  }
  const wsMatch = /\s/.exec(trimmed);
  if (!wsMatch) return { token: trimmed.replace(/^[&@]+/, "").trim(), rest: "" };
  return {
    token: trimmed.slice(0, wsMatch.index).replace(/^[&@]+/, "").trim(),
    rest: trimmed.slice(wsMatch.index).trim(),
  };
}

export interface AmpersandTriggerMatch {
  start: number;
  end: number;
  query: string;
}

const TRAILING_AMPERSAND_RE = /(?:^|\s)&(?!&)([^\s&]*)$/;

export function findActiveAmpersandTrigger(text: string): AmpersandTriggerMatch | null {
  if (!text) return null;
  const match = TRAILING_AMPERSAND_RE.exec(text);
  if (!match) return null;
  const query = match[1] ?? "";
  const ampOffset = text.length - query.length - 1;
  if (ampOffset < 0 || text[ampOffset] !== "&") return null;
  if (ampOffset > 0 && text[ampOffset - 1] === "&") return null;
  return {
    start: ampOffset,
    end: text.length,
    query,
  };
}

export function applyAmpersandMentionReplacement(
  text: string,
  agentName: string,
  trigger: AmpersandTriggerMatch | null,
): string {
  const formatted = /\s/.test(agentName) ? `&「${agentName}」 ` : `&${agentName} `;
  if (trigger) {
    return `${text.slice(0, trigger.start)}${formatted}`;
  }
  const trimmedEnd = text.replace(/\s+$/, "");
  return trimmedEnd ? `${trimmedEnd} ${formatted}` : formatted;
}

export function parseSlashAgentCommand(rawArgs: string): ParsedSlashAgentCommand {
  let cursor = rawArgs.replace(/\r\n?/g, "\n").trim();
  let mode: PersonalAgentInvokeMode = "delegate";
  let includeRecentContext = true;

  while (cursor.startsWith("--")) {
    const flagPart = consumeLeadingToken(cursor);
    if (!flagPart) break;
    if (flagPart.token === "--new") {
      mode = "standalone";
      cursor = flagPart.rest;
    } else if (flagPart.token === "--no-context") {
      includeRecentContext = false;
      cursor = flagPart.rest;
    } else {
      break;
    }
  }

  const targetPart = consumeLeadingToken(cursor);
  if (!targetPart || !targetPart.token) {
    return { ok: false, reason: "missing_target" };
  }
  if (!targetPart.rest) {
    return { ok: false, reason: "missing_task", target: targetPart.token };
  }
  return {
    ok: true,
    target: targetPart.token,
    task: targetPart.rest,
    mode,
    includeRecentContext,
  };
}

export function extractPersonalAgentSummary(rec: Record<string, unknown>): PersonalAgentSummary | null {
  if (rec.enabled === false) return null;
  const id = typeof rec.id === "string" ? rec.id.trim() : "";
  const provider = typeof rec.provider === "string" ? rec.provider.trim() : "";
  const model = typeof rec.model === "string" ? rec.model.trim() : "";
  const systemPrompt = normalizeSystemPrompt(rec.systemPrompt);
  if (!id || !provider || !model || !systemPrompt) return null;
  const rawName = typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : id;
  const modeId = typeof rec.modeId === "string" && rec.modeId.trim() ? rec.modeId.trim() : undefined;
  const thinkingOptionId =
    typeof rec.thinkingOptionId === "string" && rec.thinkingOptionId.trim()
      ? rec.thinkingOptionId.trim()
      : undefined;
  const parsed = PersonalAgentSummarySchema.safeParse({
    id,
    name: rawName.slice(0, 128),
    provider,
    model,
    ...(modeId ? { modeId } : {}),
    ...(thinkingOptionId ? { thinkingOptionId } : {}),
    systemPrompt,
  });
  return parsed.success ? parsed.data : null;
}
