import type { HubDirectoryState, LiveHostInspection } from "./fleet-model.ts";

export const SHARED_INSPECTION_TTL_MS = 15_000;
export const SHARED_INSPECTION_SWR_TTL_MS = 5 * 60_000;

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
let sharedObservations: Record<string, any> = {};
let sharedObservationsLoaded = false;
let sharedPolicyValues: any = null;

function compareObsIso(a?: string | null, b?: string | null): number {
  const ta = a ? Date.parse(a) : NaN;
  const tb = b ? Date.parse(b) : NaN;
  if (Number.isFinite(ta) && Number.isFinite(tb)) return ta - tb;
  return String(a ?? "").localeCompare(String(b ?? ""));
}

function mergeObsRecord(existing: any, incoming: any): any {
  if (!incoming) return existing;
  if (!existing) return incoming;
  if (
    typeof incoming.lastObservedAt === "string" &&
    incoming.lastObservedAt.length > 0 &&
    typeof existing.lastObservedAt === "string" &&
    existing.lastObservedAt.length > 0 &&
    compareObsIso(incoming.lastObservedAt, existing.lastObservedAt) < 0
  ) {
    return existing;
  }
  return { ...existing, ...incoming };
}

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

export function publishSharedPolicy(values: any): void {
  if (values && typeof values === "object") {
    sharedPolicyValues = values;
  }
}

export function getSharedPolicy(): any {
  return sharedPolicyValues;
}

export function publishObservationSnapshot(
  rows: readonly any[],
  validIds?: ReadonlySet<string>,
): void {
  if (!Array.isArray(rows)) return;
  const next: Record<string, any> = {};
  if (validIds && validIds.size > 0) {
    for (const [id, rec] of Object.entries(sharedObservations)) {
      if (validIds.has(id)) next[id] = rec;
    }
  } else {
    Object.assign(next, sharedObservations);
  }
  for (const row of rows) {
    if (!row || typeof row.serverId !== "string") continue;
    if (validIds && validIds.size > 0 && !validIds.has(row.serverId)) continue;
    next[row.serverId] = mergeObsRecord(next[row.serverId], row);
  }
  sharedObservations = next;
  sharedObservationsLoaded = true;
}

export function getSharedObservations(): { records: Record<string, any>; loaded: boolean } {
  return {
    records: { ...sharedObservations },
    loaded: sharedObservationsLoaded,
  };
}

export function publishObservationUpdate(record: Record<string, any>): void {
  if (!record || typeof record.serverId !== "string") return;
  sharedObservations = {
    ...sharedObservations,
    [record.serverId]: mergeObsRecord(sharedObservations[record.serverId], record),
  };
  sharedObservationsLoaded = true;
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
  if (serverId in sharedObservations) {
    const next = { ...sharedObservations };
    delete next[serverId];
    sharedObservations = next;
  }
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
      if (now - entry.cachedAt > SHARED_INSPECTION_SWR_TTL_MS) {
        sharedInspections.delete(serverId);
      }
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

export function clearSharedObserverState(): void {
  sharedHubDirectory = null;
  sharedInspections.clear();
  sharedObservations = {};
  sharedObservationsLoaded = false;
  sharedPolicyValues = null;
}

export function clearSharedInspections(serverId?: string): void {
  if (serverId) {
    sharedInspections.delete(serverId);
  } else {
    sharedInspections.clear();
  }
}
