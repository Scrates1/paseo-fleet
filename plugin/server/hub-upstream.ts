import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { ExtendsConfig, ExtendsLocale } from "../shared/contracts.ts";
import { UpstreamFetchError, KitValidationError } from "./hub-types.ts";
import type { RawLayerData, UpstreamMirrorResult } from "./hub-types.ts";
import {
  GIT_REV_RE,
  cacheGeneration,
  upstreamFreshCache,
  upstreamLastFetchedAt,
  fetchLocks,
  worktreeLocks,
  withMirrorReadLock,
  withKeyLock,
} from "./hub-cache.ts";
import { isOriginUrlExactMatch, runGit } from "./hub-git.ts";
import { assertDirNotSymlink } from "./hub-files.ts";
import { readRawLayerFromCheckout } from "./hub-layer.ts";
import { atomicSwapMirrorDir, resetFetchedCheckout } from "./hub-mirror.ts";

export async function ensureUpstreamMirror(
  extendsCfg: ExtendsConfig,
  opts: {
    mirrorRoot: string;
    gitBin: string;
    forceRefresh?: boolean;
    cacheTtlMs?: number;
    offlineOnly?: boolean;
    allowLocalForTesting?: boolean;
  },
): Promise<UpstreamMirrorResult | null> {
  const { repository: upRepo, branch: upBranch, locale } = extendsCfg;
  const {
    mirrorRoot,
    gitBin,
    forceRefresh = false,
    cacheTtlMs = 30_000,
    offlineOnly = false,
    allowLocalForTesting = false,
  } = opts;

  const upSlug = `up-${createHash("sha256").update(`${upRepo}\0${upBranch}`).digest("hex").slice(0, 12)}`;
  const upKey = `${mirrorRoot}\0upstream\0${upRepo}\0${upBranch}`;
  const checkoutDir = join(mirrorRoot, upSlug);

  const checkout = { upRepo, upBranch, upSlug, upKey, checkoutDir, gitBin, mirrorRoot, locale, allowLocalForTesting };
  const readDiskUpstream = () => readUpstreamCheckout(checkout);

  if (offlineOnly) {
    let diskLayer: RawLayerData | null = null;
    try {
      diskLayer = await readDiskUpstream();
    } catch (err) {
      if (err instanceof KitValidationError) throw err;
      diskLayer = null;
    }
    if (!diskLayer) return null;
    return {
      layer: diskLayer,
      fetchedAt: upstreamLastFetchedAt.get(upKey) ?? null,
      stale: false,
      warning: null,
      warningCode: null,
    };
  }

  const entry = !forceRefresh && upstreamFreshCache.get(upKey);
  if (entry && entry.expiresAt > Date.now()) {
    const fresh = await readFreshUpstream(checkout, entry.fetchedAt);
    if (fresh) return fresh;
  }

  const capturedGen = cacheGeneration;
  return withKeyLock(fetchLocks, upKey, async (): Promise<UpstreamMirrorResult> => {
    const entry = !forceRefresh && upstreamFreshCache.get(upKey);
    if (entry && entry.expiresAt > Date.now()) {
      const fresh = await readFreshUpstream(checkout, entry.fetchedAt);
      if (fresh) return fresh;
    }

    assertDirNotSymlink(mirrorRoot, "mirrorRoot");
    mkdirSync(mirrorRoot, { recursive: true, mode: 0o700 });
    assertDirNotSymlink(checkoutDir, "upstream mirror checkout");

    const cloneFreshUpstream = () => cloneUpstreamCheckout(checkout);

    const recordFresh = (layer: RawLayerData): UpstreamMirrorResult => {
      const fetchedAt = new Date().toISOString();
      if (capturedGen === cacheGeneration) {
        upstreamLastFetchedAt.set(upKey, fetchedAt);
        upstreamFreshCache.set(upKey, {
          expiresAt: Date.now() + cacheTtlMs,
          fetchedAt,
          revision: layer.revision,
        });
      }
      return {
        layer,
        fetchedAt,
        stale: false,
        warning: null,
        warningCode: null,
      };
    };

    if (!existsSync(join(checkoutDir, ".git"))) {
      try {
        const layer = await cloneFreshUpstream();
        return recordFresh(layer);
      } catch (err) {
        if (err instanceof KitValidationError) throw err;
        throw new UpstreamFetchError(
          upRepo,
          upBranch,
          `拉取上游共享套件失败（${upRepo} @ ${upBranch}）：${String((err as Error | null)?.message ?? "无法连接上游仓库").slice(0, 180)}`,
        );
      }
    }

    return refreshExistingUpstream(checkout, recordFresh);
  });
}

interface UpstreamCheckout {
  upKey: string;
  checkoutDir: string;
  gitBin: string;
  upRepo: string;
  upBranch: string;
  locale?: ExtendsLocale;
  allowLocalForTesting: boolean;
  mirrorRoot: string;
  upSlug: string;
}

async function readUpstreamCheckout(checkout: UpstreamCheckout) {
  const { upKey, checkoutDir, gitBin, upRepo, upBranch, locale, allowLocalForTesting } = checkout;
  return withMirrorReadLock(upKey, () =>
    withKeyLock(worktreeLocks, upKey, async () => {
      if (!existsSync(join(checkoutDir, ".git"))) return null;
      let rev: string;
      try {
        rev = (await runGit(gitBin, ["-C", checkoutDir, "rev-parse", "HEAD"], 5_000)).trim();
      } catch {
        return null;
      }
      if (!GIT_REV_RE.test(rev)) return null;
      return readRawLayerFromCheckout(checkoutDir, upRepo, upBranch, rev, {
        role: "upstream",
        locale,
        allowLocalForTesting,
      });
    }),
  );
}

async function cloneUpstreamCheckout(checkout: UpstreamCheckout) {
  const { gitBin, upRepo, upBranch, locale, allowLocalForTesting, mirrorRoot, upSlug, upKey, checkoutDir } = checkout;
  const stagingDir = join(mirrorRoot, `.${upSlug}.tmp-${randomUUID()}`);
  try {
    await runGit(gitBin, ["clone", "--depth", "1", "--single-branch", "--branch", upBranch, "--", upRepo, stagingDir]);
    const rev = (await runGit(gitBin, ["-C", stagingDir, "rev-parse", "HEAD"], 15_000)).trim();
    const layer = readRawLayerFromCheckout(stagingDir, upRepo, upBranch, rev, {
      role: "upstream",
      locale,
      allowLocalForTesting,
    });
    await atomicSwapMirrorDir(upKey, mirrorRoot, upSlug, stagingDir, checkoutDir);
    return layer;
  } finally {
    if (existsSync(stagingDir)) {
      try {
        rmSync(stagingDir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup.
      }
    }
  }
}

async function refreshExistingUpstream(
  checkout: UpstreamCheckout,
  recordFresh: (layer: RawLayerData) => UpstreamMirrorResult,
): Promise<UpstreamMirrorResult> {
  const { upKey, checkoutDir, upRepo, gitBin, upBranch, locale, allowLocalForTesting } = checkout;
  let incLayer: RawLayerData | null = null;
  let incErr: unknown = null;
  try {
    incLayer = await withMirrorReadLock(upKey, async () => {
      if (!isOriginUrlExactMatch(checkoutDir, upRepo)) {
        await runGit(gitBin, ["-C", checkoutDir, "remote", "set-url", "origin", upRepo], 10_000);
      }
      await runGit(gitBin, ["-C", checkoutDir, "fetch", "--depth", "1", "origin", upBranch], 15_000);
      return withKeyLock(worktreeLocks, upKey, async () => {
        const rev = await resetFetchedCheckout(gitBin, checkoutDir);
        return readRawLayerFromCheckout(checkoutDir, upRepo, upBranch, rev, {
          role: "upstream",
          locale,
          allowLocalForTesting,
        });
      });
    });
  } catch (err) {
    incErr = err;
  }

  if (incLayer) {
    return recordFresh(incLayer);
  }
  if (incErr instanceof KitValidationError) {
    throw incErr;
  }

  // Remote fetch failed — fall back to healthy cached upstream mirror if readable on disk.
  let cachedLayer: RawLayerData | null = null;
  try {
    cachedLayer = await readUpstreamCheckout(checkout);
  } catch (diskErr) {
    if (diskErr instanceof KitValidationError) throw diskErr;
    cachedLayer = null;
  }
  if (cachedLayer) {
    return {
      layer: cachedLayer,
      fetchedAt: upstreamLastFetchedAt.get(upKey) ?? null,
      stale: true,
      warning: "无法拉取上游仓库更新，当前已回退使用本地上游缓存",
      warningCode: "UPSTREAM_FETCH_FAILED_USING_CACHE",
    };
  }

  // Local upstream mirror appears corrupt — try fresh clone to self-heal.
  try {
    const healed = await cloneUpstreamCheckout(checkout);
    return recordFresh(healed);
  } catch (healErr) {
    if (healErr instanceof KitValidationError) throw healErr;
    throw new UpstreamFetchError(
      upRepo,
      upBranch,
      `拉取上游共享套件失败（${upRepo} @ ${upBranch}）：${String((healErr as Error | null)?.message ?? "无法连接上游仓库").slice(0, 180)}`,
    );
  }
}

async function readFreshUpstream(checkout: UpstreamCheckout, fetchedAt: string): Promise<UpstreamMirrorResult | null> {
  try {
    const layer = await readUpstreamCheckout(checkout);
    if (layer) return { layer, fetchedAt, stale: false, warning: null, warningCode: null };
  } catch (err) {
    if (err instanceof KitValidationError) throw err;
  }
  return null;
}
