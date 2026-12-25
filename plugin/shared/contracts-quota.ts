import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { contractIdSchema } from "./contracts-push-shared.ts";

const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const FORBIDDEN_SOURCES = new Set(["acp", "__proto__", "constructor", "prototype"]);
const sourceSchema = z.string().regex(PROVIDER_ID_RE).refine(source => !FORBIDDEN_SOURCES.has(source));
const poolIdSchema = z.string().regex(PROVIDER_ID_RE);

const utc = z.string().max(35).regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|\+00:00)$/)
  .refine(value => z.iso.datetime().safeParse(value.replace(/\+00:00$/, "Z")).success).nullable();
const poolSchema = z.strictObject({
  source: sourceSchema,
  pool: poolIdSchema,
  state: z.enum(["available", "exhausted", "unknown"]),
  fetchedAt: utc,
  expiresAt: utc,
}).refine(row => row.source === "antigravity"
  ? row.pool === "gemini" || row.pool === "3p"
  : row.pool === row.source);

export const quotaProjection = z.strictObject({
  version: z.literal(1),
  pools: z.array(poolSchema).max(64).refine(rows =>
    new Set(rows.map(row => row.source + "/" + row.pool)).size === rows.length),
});
export type QuotaPool = z.infer<typeof poolSchema>;

export function currentPools(rows: QuotaPool[], now = Date.now()): QuotaPool[] {
  return rows.map(row => row.fetchedAt && row.expiresAt &&
    Date.parse(row.fetchedAt) <= now && now < Date.parse(row.expiresAt)
    ? row : { ...row, state: "unknown" });
}

export const hubQuotaRpc = defineRpc({
  name: "paseoshared.hub.quota",
  input: z.strictObject({ targetServerId: contractIdSchema, refresh: z.boolean() }),
  output: z.strictObject({ serverId: contractIdSchema, projection: quotaProjection }),
});
