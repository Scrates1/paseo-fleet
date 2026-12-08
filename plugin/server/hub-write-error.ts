import type { PublishHubKitResult } from "./hub-types.ts";

export class KitWriteError extends Error {
  readonly result: Extract<PublishHubKitResult, { ok: false }>;
  constructor(result: Extract<PublishHubKitResult, { ok: false }>) {
    super(result.message);
    this.result = result;
  }
}
