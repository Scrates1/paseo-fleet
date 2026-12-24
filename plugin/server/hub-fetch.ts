import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtendsLocale } from "../shared/contracts.ts";
import { HubRepoUninitializedError, UpstreamFetchError, KitValidationError } from "./hub-types.ts";
import type {
  HubSnapshot,
  CachedMirrorSummary,
  FetchHubSnapshotOptions,
  RawLayerData,
  UpstreamMirrorResult,
} from "./hub-types.ts";
import {
  GIT_REV_RE,
  cacheGeneration,
  snapshotCache,
  inFlightFetches,
  inFlightForceFetches,
  fetchLocks,
  worktreeLocks,
  buildMirrorKey,
  buildSnapshotCacheKey,
  withMirrorReadLock,
  withKeyLock,
} from "./hub-cache.ts";
import { isOriginUrlExactMatch, runGit, gitStderrFromError, classifyGitPushError } from "./hub-git.ts";
import { assertDirNotSymlink } from "./hub-files.ts";
import { readRawLayerFromCheckout } from "./hub-layer.ts";
import { composeLayeredSnapshot } from "./hub-snapshot.ts";
import { atomicSwapMirrorDir, isMissingKitError, resetFetchedCheckout } from "./hub-mirror.ts";
import { ensureUpstreamMirror } from "./hub-upstream.ts";

async function cloneFreshMirrorAtomic(
  {
    key,
    gitBin,
    repository,
    branch,
    mirrorRoot,
    slug,
    checkoutDir,
  }: {
    key: string;
    gitBin: string;
    repository: string;
    branch: string;
    mirrorRoot: string;
    slug: string;
    checkoutDir: string;
  },
  opts?: {
    forceRefreshUpstream?: boolean;
    cacheTtlMs?: number;
    allowLocalForTesting?: boolean;
    locale?: ExtendsLocale;
  },
): Promise<HubSnapshot> {
  const stagingDir = join(mirrorRoot, `.${slug}.tmp-${randomUUID()}`);
  try {
    try {
      await runGit(gitBin, [
        "clone",
        "--depth",
        "1",
        "--single-branch",
        "--branch",
        branch,
        "--",
        repository,
        stagingDir,
      ]);
    } catch (cloneErr) {
      // Distinguish a reachable empty/unborn repo (or missing branch) from auth/network failures.
      let lsHeads: string | null = null;
      try {
        lsHeads = await runGit(gitBin, ["ls-remote", "--heads", "--", repository], 10_000);
      } catch {
        lsHeads = null;
      }
      if (lsHeads !== null) {
        const expectedRef = `refs/heads/${branch}`;
        const hasTargetBranch = lsHeads.split(/\r?\n/).some((line) => line.trim().split(/\s+/)[1] === expectedRef);
        if (!hasTargetBranch) {
          throw new HubRepoUninitializedError("empty_repo", `仓库已连通，但 ${branch} 分支为空，可一键初始化共享配置`);
        }
      }
      throw cloneErr;
    }
    const rev = (await runGit(gitBin, ["-C", stagingDir, "rev-parse", "HEAD"], 15000)).trim();
    let privateLayer: RawLayerData;
    try {
      privateLayer = readRawLayerFromCheckout(stagingDir, repository, branch, rev, {
        role: "private",
        ...(opts?.locale ? { locale: opts.locale } : {}),
        allowLocalForTesting: opts?.allowLocalForTesting,
      });
    } catch (readErr) {
      if (readErr instanceof KitValidationError) {
        throw readErr;
      }
      if (!existsSync(join(stagingDir, "profiles.json")) || isMissingKitError(readErr)) {
        throw new HubRepoUninitializedError(
          "missing_kit",
          "仓库已连通，但尚未包含 profiles.json 或 skills/ 目录，可一键初始化共享配置",
        );
      }
      throw readErr;
    }

    let upstreamResult: UpstreamMirrorResult | null = null;
    if (privateLayer.extends) {
      upstreamResult = await ensureUpstreamMirror(privateLayer.extends, {
        mirrorRoot,
        gitBin,
        forceRefresh: opts?.forceRefreshUpstream ?? false,
        cacheTtlMs: opts?.cacheTtlMs ?? 30_000,
        allowLocalForTesting: opts?.allowLocalForTesting,
      });
    }
    const snapshot = composeLayeredSnapshot(repository, branch, privateLayer, upstreamResult, { readingExisting: true });
    await atomicSwapMirrorDir(key, mirrorRoot, slug, stagingDir, checkoutDir);
    return snapshot;
  } finally {
    if (existsSync(stagingDir)) {
      try {
        rmSync(stagingDir, { recursive: true, force: true });
      } catch {
        // Best-effort staging cleanup.
      }
    }
  }
}

export async function fetchHubSnapshot(options: FetchHubSnapshotOptions): Promise<HubSnapshot> {
  const {
    repository,
    branch,
    locale,
    forceRefresh = false,
    cacheTtlMs = 30000,
    gitBin = "git",
    allowLocalForTesting = false,
  } = options;
  const mirrorRoot = options.mirrorRoot ?? join(homedir(), ".paseo-shared", "hub-mirror");
  const mirrorKey = buildMirrorKey(mirrorRoot, repository, branch);
  const cacheKey = buildSnapshotCacheKey(mirrorRoot, repository, branch, locale);

  if (!forceRefresh) {
    const cached = snapshotCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.snapshot;
    }
    const existing = inFlightFetches.get(cacheKey);
    if (existing && existing.generation === cacheGeneration) {
      return existing.promise;
    }
  } else {
    const existingForce = inFlightForceFetches.get(cacheKey);
    if (existingForce && existingForce.generation === cacheGeneration) {
      return existingForce.promise;
    }
    const existing = inFlightFetches.get(cacheKey);
    if (existing) {
      await existing.promise.catch(() => {});
      const joinedForce = inFlightForceFetches.get(cacheKey);
      if (joinedForce && joinedForce.generation === cacheGeneration) {
        return joinedForce.promise;
      }
    }
  }

  const capturedGen = cacheGeneration;
  const task = withKeyLock(fetchLocks, mirrorKey, async () => {
    return await loadMirrorSnapshot({
      mirrorRoot,
      repository,
      branch,
      gitBin,
      mirrorKey,
      locale,
      allowLocalForTesting,
      forceRefresh,
      cacheTtlMs,
      capturedGen,
      cacheKey,
    });
  });

  if (forceRefresh) {
    inFlightForceFetches.set(cacheKey, { promise: task, generation: capturedGen });
  }
  inFlightFetches.set(cacheKey, { promise: task, generation: capturedGen });
  try {
    return await task;
  } finally {
    if (inFlightFetches.get(cacheKey)?.promise === task) {
      inFlightFetches.delete(cacheKey);
    }
    if (forceRefresh && inFlightForceFetches.get(cacheKey)?.promise === task) {
      inFlightForceFetches.delete(cacheKey);
    }
  }
}

export function hasLocalMirrorCheckout(
  repository: string,
  branch: string,
  mirrorRoot = join(homedir(), ".paseo-shared", "hub-mirror"),
): boolean {
  const slug = createHash("sha256").update(`${repository}\0${branch}`).digest("hex").slice(0, 12);
  const checkoutDir = join(mirrorRoot, slug);
  try {
    return existsSync(join(checkoutDir, ".git"));
  } catch {
    return false;
  }
}

export async function readCachedMirrorSnapshot(
  repository: string,
  branch: string,
  mirrorRoot = join(homedir(), ".paseo-shared", "hub-mirror"),
  gitBin = "git",
  options?: { allowLocalForTesting?: boolean; locale?: ExtendsLocale },
): Promise<HubSnapshot | null> {
  const mirrorKey = buildMirrorKey(mirrorRoot, repository, branch);
  const cacheKey = buildSnapshotCacheKey(mirrorRoot, repository, branch, options?.locale);
  const cached = snapshotCache.get(cacheKey);
  if (cached) {
    return cached.snapshot;
  }
  const slug = createHash("sha256").update(`${repository}\0${branch}`).digest("hex").slice(0, 12);
  const checkoutDir = join(mirrorRoot, slug);
  const privateLayer = await withMirrorReadLock(mirrorKey, () =>
    withKeyLock(worktreeLocks, mirrorKey, async (): Promise<RawLayerData | null> => {
      if (!existsSync(join(checkoutDir, ".git"))) return null;
      try {
        const rev = (await runGit(gitBin, ["-C", checkoutDir, "rev-parse", "HEAD"], 5000)).trim();
        if (!GIT_REV_RE.test(rev)) return null;
        return readRawLayerFromCheckout(checkoutDir, repository, branch, rev, {
          role: "private",
          ...(options?.locale ? { locale: options.locale } : {}),
          allowLocalForTesting: options?.allowLocalForTesting,
        });
      } catch {
        return null;
      }
    }),
  );
  if (!privateLayer) return null;
  let upstreamResult: UpstreamMirrorResult | null = null;
  if (privateLayer.extends) {
    try {
      upstreamResult = await ensureUpstreamMirror(privateLayer.extends, {
        mirrorRoot,
        gitBin,
        offlineOnly: true,
        allowLocalForTesting: options?.allowLocalForTesting,
      });
    } catch {
      return null;
    }
    if (!upstreamResult) return null;
  }
  try {
    return composeLayeredSnapshot(repository, branch, privateLayer, upstreamResult, { readingExisting: true });
  } catch {
    return null;
  }
}

export async function readCachedMirrorSummary(
  repository: string,
  branch: string,
  mirrorRoot = join(homedir(), ".paseo-shared", "hub-mirror"),
  gitBin = "git",
  options?: { allowLocalForTesting?: boolean; locale?: ExtendsLocale },
): Promise<CachedMirrorSummary> {
  const mirrorKey = buildMirrorKey(mirrorRoot, repository, branch);
  const cacheKey = buildSnapshotCacheKey(mirrorRoot, repository, branch, options?.locale);
  const cached = snapshotCache.get(cacheKey);
  if (cached) {
    return {
      sourceRevision: cached.snapshot.sourceRevision,
      privateRevision: cached.snapshot.privateRevision ?? cached.snapshot.sourceRevision.split("+")[0],
      profiles: cached.snapshot.bundle.profiles,
      ...(cached.snapshot.roleRoutes ? { roleRoutes: cached.snapshot.roleRoutes } : {}),
      skills: cached.snapshot.skills,
      enablePaseoTools: cached.snapshot.bundle.enable_paseo_tools,
      extends: cached.snapshot.extends ?? null,
      upstream: cached.snapshot.upstream ?? null,
    };
  }
  const snap = await readCachedMirrorSnapshot(repository, branch, mirrorRoot, gitBin, options);
  if (snap) {
    return {
      sourceRevision: snap.sourceRevision,
      privateRevision: snap.privateRevision ?? snap.sourceRevision.split("+")[0],
      profiles: snap.bundle.profiles,
      ...(snap.roleRoutes ? { roleRoutes: snap.roleRoutes } : {}),
      skills: snap.skills,
      enablePaseoTools: snap.bundle.enable_paseo_tools,
      extends: snap.extends ?? null,
      upstream: snap.upstream ?? null,
    };
  }
  const slug = createHash("sha256").update(`${repository}\0${branch}`).digest("hex").slice(0, 12);
  const checkoutDir = join(mirrorRoot, slug);
  return withMirrorReadLock(mirrorKey, () =>
    withKeyLock(worktreeLocks, mirrorKey, async () => {
      if (!existsSync(join(checkoutDir, ".git"))) return { sourceRevision: null };
      try {
        const rev = (await runGit(gitBin, ["-C", checkoutDir, "rev-parse", "HEAD"], 5000)).trim();
        if (!GIT_REV_RE.test(rev)) return { sourceRevision: null };
        return { sourceRevision: rev, privateRevision: rev };
      } catch {
        return { sourceRevision: null };
      }
    }),
  );
}

async function loadMirrorSnapshot({
  mirrorRoot,
  repository,
  branch,
  gitBin,
  mirrorKey,
  locale,
  allowLocalForTesting,
  forceRefresh,
  cacheTtlMs,
  capturedGen,
  cacheKey,
}: {
  mirrorRoot: string;
  repository: string;
  branch: string;
  gitBin: string;
  mirrorKey: string;
  locale: ExtendsLocale | undefined;
  allowLocalForTesting: boolean;
  forceRefresh: boolean;
  cacheTtlMs: number;
  capturedGen: number;
  cacheKey: string;
}) {
  const slug = createHash("sha256").update(`${repository}\0${branch}`).digest("hex").slice(0, 12);
  const checkoutDir = join(mirrorRoot, slug);
  assertDirNotSymlink(mirrorRoot, "mirrorRoot");
  mkdirSync(mirrorRoot, { recursive: true, mode: 0o700 });
  assertDirNotSymlink(checkoutDir, "mirror checkout");
  const gitDir = join(checkoutDir, ".git");
  let snapshot: HubSnapshot;

  if (!existsSync(gitDir)) {
    snapshot = await cloneFreshMirrorAtomic(
      { key: mirrorKey, gitBin, repository, branch, mirrorRoot, slug, checkoutDir },
      { forceRefreshUpstream: forceRefresh, cacheTtlMs, allowLocalForTesting, locale },
    );
  } else {
    let incrementalOk = false;
    let privateLayer: RawLayerData | null = null;
    let incrementalErr: unknown = null;
    try {
      privateLayer = await withMirrorReadLock(mirrorKey, async () => {
        if (!isOriginUrlExactMatch(checkoutDir, repository)) {
          await runGit(gitBin, ["-C", checkoutDir, "remote", "set-url", "origin", repository]);
        }
        await runGit(gitBin, ["-C", checkoutDir, "fetch", "--depth", "1", "origin", branch]);
        return withKeyLock(worktreeLocks, mirrorKey, async () => {
          const rev = await resetFetchedCheckout(gitBin, checkoutDir);
          return readRawLayerFromCheckout(checkoutDir, repository, branch, rev, {
            role: "private",
            ...(locale ? { locale } : {}),
            allowLocalForTesting,
          });
        });
      });
      incrementalOk = true;
    } catch (err) {
      // Release L2 read lock BEFORE deciding whether to self-heal or propagate offline/auth failure.
      incrementalErr = err;
    }
    if (incrementalOk && privateLayer) {
      // Acquire upstream mirror strictly AFTER private mirror lock is released (deadlock-free).
      let upstreamResult: UpstreamMirrorResult | null = null;
      if (privateLayer.extends) {
        upstreamResult = await ensureUpstreamMirror(privateLayer.extends, {
          mirrorRoot,
          gitBin,
          forceRefresh,
          cacheTtlMs,
          allowLocalForTesting,
        });
      }
      snapshot = composeLayeredSnapshot(repository, branch, privateLayer, upstreamResult, { readingExisting: true });
    } else {
      if (
        incrementalErr instanceof UpstreamFetchError ||
        incrementalErr instanceof KitValidationError ||
        incrementalErr instanceof HubRepoUninitializedError
      ) {
        throw incrementalErr;
      }
      const { stderr, killed } = gitStderrFromError(incrementalErr);
      const classified = classifyGitPushError(stderr, killed);
      const healthyGitHead = existsSync(join(checkoutDir, ".git", "HEAD"));
      if (healthyGitHead && (classified.code === "NETWORK_ERROR" || classified.code === "AUTH_FAILED")) {
        throw incrementalErr;
      }
      // Recover from corrupted mirror via staging dir; existing healthy mirror stays untouched if offline.
      snapshot = await cloneFreshMirrorAtomic(
        { key: mirrorKey, gitBin, repository, branch, mirrorRoot, slug, checkoutDir },
        { forceRefreshUpstream: forceRefresh, cacheTtlMs, allowLocalForTesting, locale },
      );
    }
  }

  if (capturedGen === cacheGeneration) {
    snapshotCache.set(cacheKey, { expiresAt: Date.now() + cacheTtlMs, snapshot });
  }
  return snapshot;
}
