import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtendsLocale } from "../shared/contracts.ts";
import type { HubSnapshot, GitWriteProbeResult } from "./hub-types.ts";

export const WRITE_PROBE_OK_TTL_MS = 5 * 60_000;
export const WRITE_PROBE_FAIL_TTL_MS = 10_000;
export const GIT_REV_RE = /^[a-f0-9]{40,64}$/;

export let cacheGeneration = 0;
export let writeProbeGeneration = 0;
export const snapshotCache = new Map<string, { expiresAt: number; snapshot: HubSnapshot }>();
export const upstreamFreshCache = new Map<string, { expiresAt: number; fetchedAt: string; revision: string }>();
export const upstreamLastFetchedAt = new Map<string, string>();
export const writeProbeCache = new Map<string, { expiresAt: number; result: GitWriteProbeResult }>();
export const inFlightFetches = new Map<string, { promise: Promise<HubSnapshot>; generation: number }>();
export const inFlightForceFetches = new Map<string, { promise: Promise<HubSnapshot>; generation: number }>();
export const inFlightWriteProbes = new Map<string, { promise: Promise<GitWriteProbeResult>; generation: number }>();
export const fetchLocks = new Map<string, Promise<unknown>>();
export const writeProbeLocks = new Map<string, Promise<unknown>>();
export const worktreeLocks = new Map<string, Promise<unknown>>();

export function buildMirrorKey(mirrorRoot: string, repository: string, branch: string): string {
  return `${mirrorRoot}\0${repository}\0${branch}`;
}

export function buildSnapshotCacheKey(
  mirrorRoot: string,
  repository: string,
  branch: string,
  locale?: ExtendsLocale,
): string {
  const base = buildMirrorKey(mirrorRoot, repository, branch);
  return locale ? `${base}\0${locale}` : base;
}

export function invalidateSnapshotCacheForMirror(mirrorKey: string): void {
  snapshotCache.delete(mirrorKey);
  const prefix = `${mirrorKey}\0`;
  for (const key of [...snapshotCache.keys()]) {
    if (key.startsWith(prefix)) {
      snapshotCache.delete(key);
    }
  }
}

interface KeyedRwLockState {
  activeReaders: number;
  writerActive: boolean;
  waitingReaders: Array<() => void>;
  waitingWriters: Array<() => void>;
}
const mirrorDirLocks = new Map<string, KeyedRwLockState>();

function getRwState(key: string): KeyedRwLockState {
  let state = mirrorDirLocks.get(key);
  if (!state) {
    state = { activeReaders: 0, writerActive: false, waitingReaders: [], waitingWriters: [] };
    mirrorDirLocks.set(key, state);
  }
  return state;
}

function drainRwWaiters(key: string, state: KeyedRwLockState): void {
  if (!state.writerActive && state.activeReaders === 0) {
    if (state.waitingWriters.length > 0) {
      state.writerActive = true;
      const wakeWriter = state.waitingWriters.shift()!;
      wakeWriter();
      return;
    }
    while (state.waitingReaders.length > 0) {
      state.activeReaders++;
      const wakeReader = state.waitingReaders.shift()!;
      wakeReader();
    }
    if (
      state.activeReaders === 0 &&
      !state.writerActive &&
      state.waitingReaders.length === 0 &&
      state.waitingWriters.length === 0
    ) {
      mirrorDirLocks.delete(key);
    }
  }
}

export async function withMirrorReadLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const state = getRwState(key);
  if (state.writerActive || state.waitingWriters.length > 0) {
    await new Promise<void>((resolve) => {
      state.waitingReaders.push(resolve);
    });
  } else {
    state.activeReaders++;
  }
  try {
    return await fn();
  } finally {
    state.activeReaders--;
    drainRwWaiters(key, state);
  }
}

export async function withMirrorWriteLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const state = getRwState(key);
  if (state.writerActive || state.activeReaders > 0) {
    await new Promise<void>((resolve) => {
      state.waitingWriters.push(resolve);
    });
  } else {
    state.writerActive = true;
  }
  try {
    return await fn();
  } finally {
    state.writerActive = false;
    drainRwWaiters(key, state);
  }
}

export async function withKeyLock<T>(
  map: Map<string, Promise<unknown>>,
  key: string,
  fn: () => Promise<T>,
): Promise<T> {
  const prev = map.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => gate);
  map.set(key, chained);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (map.get(key) === chained) map.delete(key);
  }
}

export function clearHubSnapshotCache(): void {
  cacheGeneration++;
  writeProbeGeneration++;
  snapshotCache.clear();
  upstreamFreshCache.clear();
  upstreamLastFetchedAt.clear();
  writeProbeCache.clear();
}

export function clearHubWriteProbeCache(): void {
  writeProbeGeneration++;
  writeProbeCache.clear();
}

export function getWriteProbeCacheGeneration(): number {
  return writeProbeGeneration;
}

export function peekCachedWriteProbe(
  repository: string,
  branch: string,
  mirrorRoot = join(homedir(), ".paseo-shared", "hub-mirror"),
): { result: GitWriteProbeResult; fresh: boolean } | null {
  const key = `${mirrorRoot}\0${repository}\0${branch}`;
  const entry = writeProbeCache.get(key);
  if (!entry) return null;
  return {
    result: entry.result,
    fresh: entry.expiresAt > Date.now(),
  };
}
