import { atomicSwapMirrorDir } from "./hub-mirror.ts";
import type { HubSnapshot } from "./hub-types.ts";
import {
  cacheGeneration,
  invalidateSnapshotCacheForMirror,
  snapshotCache,
  writeProbeGeneration,
  writeProbeCache,
  WRITE_PROBE_OK_TTL_MS,
} from "./hub-cache.ts";

export interface WriteCheckout {
  gitBin: string;
  repository: string;
  branch: string;
  key: string;
  mirrorRoot: string;
  slug: string;
  stagingDir: string;
  checkoutDir: string;
  allowLocalForTesting: boolean;
  cacheTtlMs: number;
  capturedGen: number;
  capturedProbeGen: number;
}

export async function promoteWriteCheckout(
  checkout: WriteCheckout,
  snapshot: HubSnapshot,
  gitIdentityFallback?: boolean,
) {
  const { key, mirrorRoot, slug, stagingDir, checkoutDir, cacheTtlMs } = checkout;
  await atomicSwapMirrorDir(key, mirrorRoot, slug, stagingDir, checkoutDir);
  if (checkout.capturedGen === cacheGeneration) {
    invalidateSnapshotCacheForMirror(key);
    snapshotCache.set(key, { expiresAt: Date.now() + cacheTtlMs, snapshot });
  }
  if (gitIdentityFallback !== undefined && checkout.capturedProbeGen === writeProbeGeneration) {
    writeProbeCache.set(key, {
      expiresAt: Date.now() + WRITE_PROBE_OK_TTL_MS,
      result: { writable: true, reason: null, readOnlyCode: null, gitIdentityFallback },
    });
  }
}
