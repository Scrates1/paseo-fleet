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

const PersonalAgentTargetSchema = z
  .string()
  .min(1)
  .max(128)
  .refine((s) => !/[\0\r\n]/.test(s), "Invalid target agent identifier");

const OptionalPersonalAgentTaskSchema = z
  .string()
  .transform((s) => s.replace(/\r\n?/g, "\n").trim() || undefined)
  .pipe(z.string().min(1).max(16384).refine((s) => !s.includes("\0"), "Task contains NUL").optional())
  .optional();

export const PersonalAgentInvokeInputSchema = z.strictObject({
  workspaceId: contractIdSchema,
  profileId: PersonalAgentTargetSchema,
  task: OptionalPersonalAgentTaskSchema,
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

export interface AmpersandTriggerMatch {
  start: number;
  end: number;
  query: string;
}

export function findActiveAmpersandTrigger(text: string): AmpersandTriggerMatch | null {
  const match = /^\s*[&＆]([^\s&＆]*)$/.exec(text);
  return match ? { start: text.search(/[&＆]/), end: text.length, query: match[1] } : null;
}

export function formatSummonName(name: string): string {
  return /\s/.test(name) ? `&「${name}」` : `&${name}`;
}

export function extractStandaloneTask(text: string): string | undefined {
  if (findActiveAmpersandTrigger(text)) return undefined;
  const prefix = /^\s*[&＆](?:「[^」]+」|"[^"]+"|'[^']+'|(?![&＆])\S+)(?:\s+|$)/;
  return text.replace(prefix, "").trim() || undefined;
}

export function composePersonalAgentMention(text: string, name: string): string {
  return formatSummonName(name) + " " + (extractStandaloneTask(text) ?? "");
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
