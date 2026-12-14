import { randomUUID } from "node:crypto";
import type { HubPushOutput } from "../shared/contracts-push-shared.ts";
import type {
  HubPushStartInput,
  HubPushStartOutput,
  HubPushStatusInput,
  HubPushStatusOutput,
  PushJobStatus,
} from "../shared/contracts-push.ts";
import { sanitizeErrorMessage } from "./hub-host-overrides.ts";

const FINISHED_JOB_TTL_MS = 10 * 60_000;
const MAX_STORED_JOBS = 200;
const MAX_WAIT_MS = 8_000;

interface PushJobRecord {
  jobId: string;
  targetServerId: string;
  clientInstanceId: string;
  idempotencyKey?: string;
  gen: number;
  status: PushJobStatus;
  startedAt: string;
  updatedAt: string;
  finishedAt?: number;
  result?: HubPushOutput;
  error?: string;
  settled: boolean;
  pendingWaiters: number;
  waiters: Set<() => void>;
}

function toStatusOutput(job: PushJobRecord): HubPushStatusOutput {
  return {
    found: true,
    jobId: job.jobId,
    targetServerId: job.targetServerId,
    status: job.status,
    ...(job.status === "succeeded" && job.result ? { result: job.result } : {}),
    ...(job.error ? { error: job.error } : {}),
    updatedAt: job.updatedAt,
  };
}

function makeIdemKey(targetServerId: string, clientInstanceId: string, idempotencyKey: string): string {
  return `${targetServerId}\0${clientInstanceId}\0${idempotencyKey}`;
}

function wakeJobWaiters(job: PushJobRecord): void {
  if (job.waiters.size === 0) return;
  const callbacks = [...job.waiters];
  job.waiters.clear();
  for (const cb of callbacks) {
    cb();
  }
}

export class PushJobManager {
  private disposed = false;
  private readonly jobsById = new Map<string, PushJobRecord>();
  private readonly activeByServer = new Map<string, PushJobRecord>();
  private readonly jobsByIdemKey = new Map<string, PushJobRecord>();
  private readonly activeTimerCleanups = new Set<() => void>();
  private readonly inFlightPromises = new Set<Promise<void>>();

  start(
    input: Pick<HubPushStartInput, "targetServerId" | "clientInstanceId" | "idempotencyKey">,
    runPush: (expectedGen: number) => Promise<HubPushOutput>,
    getHostGen: (serverId: string) => number,
  ): HubPushStartOutput {
    if (this.disposed) {
      throw Error("Hub push job manager disposed");
    }
    this.pruneTtlExpired();

    const { targetServerId, clientInstanceId, idempotencyKey } = input;
    const deduped = idempotencyKey
      ? this.jobsByIdemKey.get(makeIdemKey(targetServerId, clientInstanceId, idempotencyKey))
      : undefined;
    this.pruneCapacity(deduped?.jobId);
    if (deduped && this.jobsById.has(deduped.jobId)) {
      return {
        jobId: deduped.jobId,
        targetServerId: deduped.targetServerId,
        status: deduped.status,
        startedAt: deduped.startedAt,
      };
    }

    const active = this.activeByServer.get(targetServerId);
    if (active) {
      throw Error("Host lease busy");
    }

    const nowIso = new Date().toISOString();
    const job: PushJobRecord = {
      jobId: `pushjob_${randomUUID().replace(/-/g, "")}`,
      targetServerId,
      clientInstanceId,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      gen: getHostGen(targetServerId),
      status: "running",
      startedAt: nowIso,
      updatedAt: nowIso,
      settled: false,
      pendingWaiters: 0,
      waiters: new Set(),
    };

    this.jobsById.set(job.jobId, job);
    this.activeByServer.set(targetServerId, job);
    if (idempotencyKey) {
      this.jobsByIdemKey.set(makeIdemKey(targetServerId, clientInstanceId, idempotencyKey), job);
    }

    const task = this.executeJob(job, runPush, getHostGen);
    this.inFlightPromises.add(task);
    void task.finally(() => {
      this.inFlightPromises.delete(task);
    });

    return {
      jobId: job.jobId,
      targetServerId: job.targetServerId,
      status: job.status,
      startedAt: job.startedAt,
    };
  }

  async getStatus(input: HubPushStatusInput): Promise<HubPushStatusOutput> {
    if (this.disposed) {
      return { found: false, targetServerId: input.targetServerId };
    }
    this.pruneTtlExpired();

    const job = this.lookupJob(input);
    this.pruneCapacity(job?.jobId);
    if (!job || !this.jobsById.has(job.jobId)) {
      return { found: false, targetServerId: input.targetServerId };
    }

    const waitMs = Math.max(0, Math.min(MAX_WAIT_MS, Math.trunc(input.waitMs ?? 0)));
    if (job.status === "running" && waitMs > 0) {
      job.pendingWaiters += 1;
      try {
        await this.waitForJobChange(job, waitMs);
        if (this.disposed) {
          return { found: false, targetServerId: input.targetServerId };
        }
        return toStatusOutput(job);
      } finally {
        job.pendingWaiters = Math.max(0, job.pendingWaiters - 1);
      }
    }

    return toStatusOutput(job);
  }

  cancelForHost(targetServerId: string): void {
    const nowIso = new Date().toISOString();
    const active = this.activeByServer.get(targetServerId);
    if (active && active.status === "running") {
      active.status = "cancelled";
      active.error = "Host removed while push was running";
      active.updatedAt = nowIso;
      wakeJobWaiters(active);
    }
    for (const job of this.jobsById.values()) {
      if (job.targetServerId === targetServerId && job.status === "running") {
        job.status = "cancelled";
        job.error = "Host removed while push was running";
        job.updatedAt = nowIso;
        wakeJobWaiters(job);
      }
    }
  }

  async flush(): Promise<void> {
    while (this.inFlightPromises.size > 0) {
      await Promise.allSettled([...this.inFlightPromises]);
    }
  }

  dispose(): void {
    this.disposed = true;
    const cleanups = [...this.activeTimerCleanups];
    this.activeTimerCleanups.clear();
    for (const stop of cleanups) {
      stop();
    }
    for (const job of this.jobsById.values()) {
      wakeJobWaiters(job);
    }
    this.jobsById.clear();
    this.activeByServer.clear();
    this.jobsByIdemKey.clear();
  }

  private async executeJob(
    job: PushJobRecord,
    runPush: (expectedGen: number) => Promise<HubPushOutput>,
    getHostGen: (serverId: string) => number,
  ): Promise<void> {
    try {
      await Promise.resolve();
      if (this.disposed || job.status !== "running" || getHostGen(job.targetServerId) !== job.gen) {
        if (!this.disposed && job.status === "running") {
          job.status = "cancelled";
          job.error = "Host removed while push was running";
        }
        return;
      }
      const result = await runPush(job.gen);
      if (!this.disposed && job.status === "running") {
        if (getHostGen(job.targetServerId) !== job.gen) {
          job.status = "cancelled";
          job.error = "Host removed while push was running";
        } else {
          job.status = "succeeded";
          job.result = result;
        }
      }
    } catch (error) {
      if (!this.disposed && job.status === "running") {
        if (getHostGen(job.targetServerId) !== job.gen) {
          job.status = "cancelled";
          job.error = "Host removed while push was running";
        } else {
          job.status = "failed";
          job.error = sanitizeErrorMessage(error, "Push failed");
        }
      }
    } finally {
      job.settled = true;
      if (this.activeByServer.get(job.targetServerId) === job) {
        this.activeByServer.delete(job.targetServerId);
      }
      job.updatedAt = new Date().toISOString();
      job.finishedAt = Date.now();
      wakeJobWaiters(job);
    }
  }

  private lookupJob(input: HubPushStatusInput): PushJobRecord | null {
    const { targetServerId, clientInstanceId, jobId, idempotencyKey } = input;
    if (!jobId && !idempotencyKey) {
      return null;
    }
    if (jobId) {
      const byId = this.jobsById.get(jobId);
      if (
        !byId ||
        byId.targetServerId !== targetServerId ||
        byId.clientInstanceId !== clientInstanceId
      ) {
        return null;
      }
      if (idempotencyKey && byId.idempotencyKey !== idempotencyKey) {
        return null;
      }
      return byId;
    }
    return this.jobsByIdemKey.get(makeIdemKey(targetServerId, clientInstanceId, idempotencyKey!)) ?? null;
  }

  private waitForJobChange(job: PushJobRecord, waitMs: number): Promise<void> {
    if (job.status !== "running" || this.disposed) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      let done = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const finish = () => {
        if (done) return;
        done = true;
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        job.waiters.delete(finish);
        this.activeTimerCleanups.delete(finish);
        resolve();
      };
      job.waiters.add(finish);
      this.activeTimerCleanups.add(finish);
      timer = setTimeout(finish, waitMs);
      timer.unref?.();
    });
  }

  private pruneTtlExpired(): void {
    const now = Date.now();
    for (const [id, job] of this.jobsById.entries()) {
      if (job.settled && job.finishedAt !== undefined && now - job.finishedAt > FINISHED_JOB_TTL_MS) {
        this.deleteJobIndexEntries(id, job);
      }
    }
  }

  private pruneCapacity(protectedJobId?: string): void {
    if (this.jobsById.size <= MAX_STORED_JOBS) return;
    for (const [id, job] of this.jobsById.entries()) {
      if (this.jobsById.size <= MAX_STORED_JOBS) break;
      if (id === protectedJobId || job.pendingWaiters > 0) continue;
      if (job.settled) {
        this.deleteJobIndexEntries(id, job);
      }
    }
  }

  private deleteJobIndexEntries(jobId: string, job: PushJobRecord): void {
    this.jobsById.delete(jobId);
    if (job.idempotencyKey) {
      const idemKey = makeIdemKey(job.targetServerId, job.clientInstanceId, job.idempotencyKey);
      if (this.jobsByIdemKey.get(idemKey) === job) {
        this.jobsByIdemKey.delete(idemKey);
      }
    }
  }
}
