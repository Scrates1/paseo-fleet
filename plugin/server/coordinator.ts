import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { sanitizeObservationRecord, type ObservationRecord, type Operation } from "../shared/contracts.ts";
import {
  sanitizeHostOverrideRecord,
  sanitizeHostOverrideRoles,
  type HostOverrideRecord,
  type HostRoleOverrideEntry,
} from "../shared/contracts-overrides.ts";
import { writeTextFileAtomicSync } from "./atomic-fs.ts";

export type { HostOverrideRecord, HostRoleOverrideEntry };

export interface Claim {
  targetServerId: string;
  clientInstanceId: string;
  operation: Operation;
  ttlSeconds: number;
}

interface Lease {
  leaseId: string;
  requestId: string;
  holderClientId: string;
  expiresAt: number;
  operation: Claim["operation"];
}

export class EnrollmentLeaseCoordinator {
  private leases = new Map<string, Lease>();
  private now: () => number;
  private timer = setInterval(() => {
    for (const id of this.leases.keys()) this.get(id);
  }, 1000).unref();

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  private ttl(n: number) {
    if (!Number.isFinite(n) || n < 1 || n > 3600) throw Error("Invalid lease TTL");
    return n * 1000;
  }

  private get(id: string) {
    const l = this.leases.get(id);
    if (l && l.expiresAt <= this.now()) {
      this.leases.delete(id);
      return undefined;
    }
    return l;
  }

  claim(q: Claim) {
    const ttl = this.ttl(q.ttlSeconds);
    if (!q.targetServerId || !q.clientInstanceId) throw Error("Missing identity");
    const old = this.get(q.targetServerId);
    if (old) {
      return {
        granted: false,
        holderClientId: old.holderClientId,
        expiresAt: new Date(old.expiresAt).toISOString(),
      };
    }
    const l: Lease = {
      leaseId: randomUUID(),
      requestId: randomUUID(),
      holderClientId: q.clientInstanceId,
      operation: q.operation,
      expiresAt: this.now() + ttl,
    };
    this.leases.set(q.targetServerId, l);
    return { granted: true, ...l, expiresAt: new Date(l.expiresAt).toISOString() };
  }

  renew(q: { targetServerId: string; leaseId: string; ttlSeconds: number }) {
    const ttl = this.ttl(q.ttlSeconds);
    const l = this.get(q.targetServerId);
    if (!l || l.leaseId !== q.leaseId) return { renewed: false };
    l.expiresAt = this.now() + ttl;
    return { renewed: true, expiresAt: new Date(l.expiresAt).toISOString() };
  }

  release(q: { targetServerId: string; leaseId: string }) {
    const l = this.get(q.targetServerId);
    if (!l || l.leaseId !== q.leaseId) return { released: false };
    this.leases.delete(q.targetServerId);
    return { released: true };
  }

  clear() {
    this.leases.clear();
    clearInterval(this.timer);
  }
}

const SUCCEEDED_STATUSES = new Set(["applied", "unchanged", "recovered"]);

function assertNotSymlink(filePath: string): void {
  try {
    const st = lstatSync(filePath);
    if (st.isSymbolicLink()) {
      throw Error("Refusing symlink observation store path");
    }
  } catch (err: any) {
    if (err?.code === "ENOENT") return;
    throw err;
  }
}

function assertParentDirSafe(filePath: string): void {
  const parent = dirname(filePath);
  try {
    const st = lstatSync(parent);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw Error("Refusing symlink or non-directory observation store parent");
    }
  } catch (err: any) {
    if (err?.code === "ENOENT") return;
    throw err;
  }
}

export class ObservationStore {
  private records = new Map<string, ObservationRecord>();
  private path: string | null;

  constructor(path: string | null = join(homedir(), ".paseo-shared/manager-observations.json")) {
    this.path = path;
    if (!path) return;
    assertParentDirSafe(path);
    assertNotSymlink(path);
    let raw: string;
    try {
      raw = readFileSync(path, "utf8");
    } catch (e: any) {
      if (e?.code === "ENOENT") return;
      throw e;
    }
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) {
        throw Error("Observation store JSON must be an array");
      }
      for (const r of parsed) {
        const safe = sanitizeObservationRecord(r);
        this.records.set(safe.serverId, safe);
      }
    } catch (err) {
      this.records.clear();
      const backupPath = `${path}.corrupt.${Date.now()}`;
      try {
        renameSync(path, backupPath);
      } catch {
        // Best-effort backup; continue with clean in-memory state.
      }
      console.warn(
        `[paseo-shared] Corrupt observation store backed up to ${backupPath}; starting clean (${err instanceof Error ? err.message : String(err)})`,
      );
    }
  }

  private persist(next: Map<string, ObservationRecord>): void {
    if (!this.path) return;
    assertParentDirSafe(this.path);
    assertNotSymlink(this.path);
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    assertParentDirSafe(this.path);
    const tmp = `${this.path}.${randomUUID()}.tmp`;
    const payload = JSON.stringify([...next.values()]);
    let fd: number | null = null;
    try {
      fd = openSync(tmp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
      writeFileSync(fd, payload, "utf8");
      fsyncSync(fd);
      closeSync(fd);
      fd = null;
      renameSync(tmp, this.path);
    } finally {
      if (fd !== null) {
        try {
          closeSync(fd);
        } catch {
          // Ignore close error during cleanup.
        }
      }
      rmSync(tmp, { force: true });
    }
  }

  record(input: unknown): ObservationRecord {
    const incoming = sanitizeObservationRecord(input);
    const prev: Record<string, any> = this.records.get(incoming.serverId) ?? {};
    // Guard against stale pre-push RPC inspections arriving after a newer push/observation.
    if (
      incoming.observationKind === "rpc" &&
      typeof incoming.lastObservedAt === "string" &&
      typeof prev.lastObservedAt === "string"
    ) {
      const inTs = Date.parse(incoming.lastObservedAt);
      const prevTs = Date.parse(prev.lastObservedAt);
      if (!Number.isNaN(inTs) && !Number.isNaN(prevTs) && inTs < prevTs) {
        return structuredClone(prev as ObservationRecord);
      }
    }
    // Merge by domain: lightweight RPC scans must never wipe out remote push blockers.
    const combined: Record<string, any> = { ...prev, ...incoming };
    delete combined.observationKind;
    if (incoming.observationKind === "rpc") {
      const rpcBlockers = incoming.rpcBlockers ?? incoming.blockers ?? [];
      const probeBlockers = prev.probeBlockers ?? [];
      combined.rpcBlockers = rpcBlockers;
      if (prev.probeBlockers !== undefined) combined.probeBlockers = probeBlockers;
      combined.blockers = [...new Set([...probeBlockers, ...rpcBlockers])];
    } else if (incoming.observationKind === "remote") {
      const succeeded = SUCCEEDED_STATUSES.has(String(incoming.status ?? ""));
      const hasIncomingProbeBlockers = incoming.probeBlockers !== undefined || incoming.blockers !== undefined;
      const probeBlockers = hasIncomingProbeBlockers
        ? (incoming.probeBlockers ?? incoming.blockers ?? [])
        : succeeded
          ? []
          : (prev.probeBlockers ?? []);
      const rpcBlockers = succeeded
        ? (prev.rpcBlockers ?? []).filter((x: string) => x !== "MODEL_OVERRIDE_REQUIRED")
        : (prev.rpcBlockers ?? []);
      combined.probeBlockers = probeBlockers;
      if (prev.rpcBlockers !== undefined || succeeded) combined.rpcBlockers = rpcBlockers;
      combined.blockers = [...new Set([...probeBlockers, ...rpcBlockers])];
      if (succeeded && incoming.sourceRevision && incoming.targetRevision === undefined) {
        combined.targetRevision = incoming.sourceRevision;
      }
      if (succeeded && incoming.lastError === undefined) {
        combined.lastError = null;
      }
    }
    const safe = sanitizeObservationRecord(combined);
    const next = new Map(this.records);
    next.set(safe.serverId, safe);
    this.persist(next);
    this.records = next;
    return structuredClone(safe);
  }

  remove(serverId: string): boolean {
    if (!this.records.has(serverId)) return false;
    const next = new Map(this.records);
    next.delete(serverId);
    this.persist(next);
    this.records = next;
    return true;
  }

  list(): ObservationRecord[] {
    return structuredClone([...this.records.values()]);
  }
}

const OVERRIDE_SERVER_ID_RE = /^[\w.-]{1,128}$/;

function isEnoentError(err: unknown): boolean {
  return Boolean(err && typeof err === "object" && (err as { code?: unknown }).code === "ENOENT");
}

function assertOverrideStorePathSafe(filePath: string): void {
  const parent = dirname(filePath);
  try {
    const parentStat = lstatSync(parent);
    if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
      throw Error("Refusing symlink or non-directory host override store parent");
    }
  } catch (err: unknown) {
    if (!isEnoentError(err)) throw err;
  }
  try {
    const fileStat = lstatSync(filePath);
    if (fileStat.isSymbolicLink()) {
      throw Error("Refusing symlink host override store path");
    }
  } catch (err: unknown) {
    if (!isEnoentError(err)) throw err;
  }
}

export class HostOverrideStore {
  private records = new Map<string, HostOverrideRecord>();
  private readonly path: string | null;

  constructor(path: string | null = join(homedir(), ".paseo-shared/host-overrides.json")) {
    this.path = path;
    if (!path) return;
    assertOverrideStorePathSafe(path);
    let raw: string;
    try {
      raw = readFileSync(path, "utf8");
    } catch (err: unknown) {
      if (isEnoentError(err)) return;
      throw err;
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) {
        throw Error("Host override store JSON must be an array");
      }
      for (const item of parsed) {
        const safe = sanitizeHostOverrideRecord(item);
        this.records.set(safe.serverId, safe);
      }
    } catch (err: unknown) {
      this.records.clear();
      const backupPath = `${path}.corrupt.${Date.now()}`;
      try {
        renameSync(path, backupPath);
      } catch {
        // Best-effort backup; continue with clean in-memory state.
      }
      console.warn(
        `[paseo-shared] Corrupt host override store backed up to ${backupPath}; starting clean (${err instanceof Error ? err.message : String(err)})`,
      );
    }
  }

  private persist(next: Map<string, HostOverrideRecord>): void {
    if (!this.path) return;
    assertOverrideStorePathSafe(this.path);
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    assertOverrideStorePathSafe(this.path);
    const payload = JSON.stringify([...next.values()], null, 2) + "\n";
    writeTextFileAtomicSync(this.path, payload, 0o600);
  }

  get(serverId: string): HostOverrideRecord | null {
    const found = this.records.get(serverId);
    return found ? structuredClone(found) : null;
  }

  syncFromTarget(serverId: string, overrideMeta: Record<string, unknown>): HostOverrideRecord {
    if (typeof serverId !== "string" || !OVERRIDE_SERVER_ID_RE.test(serverId)) {
      throw Error("Invalid host override serverId");
    }
    const roles = sanitizeHostOverrideRoles(overrideMeta);
    const record: HostOverrideRecord = {
      serverId,
      authoritative: true,
      updatedAt: new Date().toISOString(),
      roles,
    };
    const next = new Map(this.records);
    next.set(serverId, record);
    this.persist(next);
    this.records = next;
    return structuredClone(record);
  }

  remove(serverId: string): boolean {
    if (!this.records.has(serverId)) return false;
    const next = new Map(this.records);
    next.delete(serverId);
    this.persist(next);
    this.records = next;
    return true;
  }

  list(): HostOverrideRecord[] {
    return structuredClone([...this.records.values()]);
  }
}
