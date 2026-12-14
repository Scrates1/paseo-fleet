import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import {
  contractIdSchema,
  HubPushInputSchema,
  HubPushOutputSchema,
} from "./contracts-push-shared.ts";

export const PushJobStatusSchema = z.enum(["running", "succeeded", "failed", "cancelled"]);
export type PushJobStatus = z.infer<typeof PushJobStatusSchema>;

export const HubPushStartInputSchema = HubPushInputSchema.extend({
  idempotencyKey: contractIdSchema.optional(),
});
export type HubPushStartInput = z.infer<typeof HubPushStartInputSchema>;

export const HubPushStartOutputSchema = z
  .object({
    jobId: contractIdSchema,
    targetServerId: contractIdSchema,
    status: PushJobStatusSchema,
    startedAt: z.string(),
  })
  .passthrough();
export type HubPushStartOutput = z.infer<typeof HubPushStartOutputSchema>;

export const HubPushStatusInputSchema = z
  .object({
    targetServerId: contractIdSchema,
    clientInstanceId: contractIdSchema,
    jobId: contractIdSchema.optional(),
    idempotencyKey: contractIdSchema.optional(),
    waitMs: z.number().int().min(0).max(8000).optional(),
  })
  .refine((value) => Boolean(value.jobId || value.idempotencyKey), {
    message: "Either jobId or idempotencyKey is required",
  });
export type HubPushStatusInput = z.infer<typeof HubPushStatusInputSchema>;

export const HubPushStatusOutputSchema = z.discriminatedUnion("found", [
  z
    .object({
      found: z.literal(false),
      targetServerId: contractIdSchema,
    })
    .passthrough(),
  z
    .object({
      found: z.literal(true),
      jobId: contractIdSchema,
      targetServerId: contractIdSchema,
      status: PushJobStatusSchema,
      result: HubPushOutputSchema.optional(),
      error: z.string().optional(),
      updatedAt: z.string().optional(),
    })
    .passthrough(),
]);
export type HubPushStatusOutput = z.infer<typeof HubPushStatusOutputSchema>;

export const hubPushStartRpc = defineRpc({
  name: "paseoshared.hub.push.start",
  input: HubPushStartInputSchema,
  output: HubPushStartOutputSchema,
});

export const hubPushStatusRpc = defineRpc({
  name: "paseoshared.hub.push.status",
  input: HubPushStatusInputSchema,
  output: HubPushStatusOutputSchema,
});
