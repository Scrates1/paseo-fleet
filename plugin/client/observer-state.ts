import type { HubDirectoryState, LiveHostInspection } from './fleet-model.ts';

export const SHARED_INSPECTION_TTL_MS = 15_000;

interface CachedInspectionEntry {
  inspection: LiveHostInspection;
  cachedAt: number;
  sourceRevision: string | null;
}

export interface ObserverSnapshot {
  active: boolean;
  scanning: boolean;
  lastScan: string | null;
}

type Listener = () => void;
type RecordListener = (record: Record<string, any>) => void;
type RemovalListener = (serverId: string) => void;
type HubDirectoryListener = (directory: HubDirectoryState) => void;

const statusListeners = new Set<Listener>();
const recordListeners = new Set<RecordListener>();
const removalListeners = new Set<RemovalListener>();
const hubDirectoryListeners = new Set<HubDirectoryListener>();

let sharedHubDirectory: HubDirectoryState | null = null;
const sharedInspections = new Map<string, CachedInspectionEntry>();

export const observerStatus: ObserverSnapshot = {
  active: false,
  scanning: false,
  lastScan: null,
};

export function updateObserverStatus(patch: Partial<ObserverSnapshot>): void {
  Object.assign(observerStatus, patch);
  for (const listener of statusListeners) listener();
}

export function subscribeObserverStatus(listener: Listener): () => void {
  statusListeners.add(listener);
  return () => {
    statusListeners.delete(listener);
  };
}

export function publishObservationUpdate(record: Record<string, any>): void {
  if (!record || typeof record.serverId !== 'string') return;
  for (const listener of recordListeners) listener(record);
}

export function subscribeObservationUpdates(listener: RecordListener): () => void {
  recordListeners.add(listener);
  return () => {
    recordListeners.delete(listener);
  };
}

export function publishObservationRemoval(serverId: string): void {
  if (!serverId) return;
  sharedInspections.delete(serverId);
  for (const listener of removalListeners) listener(serverId);
}

export function subscribeObservationRemovals(listener: RemovalListener): () => void {
  removalListeners.add(listener);
  return () => {
    removalListeners.delete(listener);
  };
}

export function getSharedHubDirectory(): HubDirectoryState | null {
  return sharedHubDirectory;
}

export function publishHubDirectoryUpdate(directory: HubDirectoryState): void {
  if (!directory || !directory.supported) return;
  const prevRev = sharedHubDirectory?.hubSource?.sourceRevision ?? null;
  const nextRev = directory.hubSource?.sourceRevision ?? null;
  if (prevRev !== nextRev) {
    sharedInspections.clear();
  }
  sharedHubDirectory = directory;
  for (const listener of hubDirectoryListeners) listener(directory);
}

export function subscribeHubDirectoryUpdates(listener: HubDirectoryListener): () => void {
  hubDirectoryListeners.add(listener);
  return () => {
    hubDirectoryListeners.delete(listener);
  };
}

export function publishSharedInspection(
  serverId: string,
  inspection: LiveHostInspection,
  sourceRevision?: string | null,
): void {
  if (!serverId || !inspection) return;
  sharedInspections.set(serverId, {
    inspection,
    cachedAt: Date.now(),
    sourceRevision: sourceRevision ?? null,
  });
}

export function getFreshSharedInspections(
  maxAgeMs = SHARED_INSPECTION_TTL_MS,
  expectedSourceRevision?: string | null,
): Record<string, LiveHostInspection> {
  const now = Date.now();
  const out: Record<string, LiveHostInspection> = {};
  for (const [serverId, entry] of sharedInspections.entries()) {
    if (now - entry.cachedAt > maxAgeMs) {
      sharedInspections.delete(serverId);
      continue;
    }
    if (
      expectedSourceRevision &&
      entry.sourceRevision &&
      entry.sourceRevision !== expectedSourceRevision
    ) {
      continue;
    }
    out[serverId] = entry.inspection;
  }
  return out;
}

export function clearSharedInspections(serverId?: string): void {
  if (serverId) sharedInspections.delete(serverId);
  else sharedInspections.clear();
}
