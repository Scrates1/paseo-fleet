import { isRepositoryConfigured } from "../shared/settings.ts";
import type { EnrollmentPolicy } from "../shared/settings.ts";
import { formatShortRevision } from "./hub-sync.ts";
import type { HubSnapshot } from "./hub-sync.ts";

import type { PaseoApi, HubHostItem } from "./hub-manager-types.ts";
import {
  sanitizeErrorMessage,
  ModelOverrideRequiredError,
  formatAutoPushError,
} from "./hub-host-overrides.ts";
import { HubHostService } from "./hub-host-service.ts";

const AUTO_PUSH_CONCURRENCY = 4;

type AutoPushResult = { pushed: string[]; skipped: string[]; failed: string[] };
type PushCandidate = { host: HubHostItem & { serverId: string }; gen: number };

export class HubManager extends HubHostService {
  bindRuntime(paseo?: PaseoApi | null): void {
    if (!paseo || this.disposed) return;
    const firstBind = !this.capturedPaseo;
    this.capturedPaseo = paseo;
    if (!this.autoPushTimer && this.autoPushPollMs > 0) {
      this.autoPushTimer = setInterval(() => {
        void this.maybeRunScheduledAutoPush().catch((err) => {
          console.error(
            `[paseo-fleet] scheduled auto-push tick error: ${sanitizeErrorMessage(err, "auto-push tick failed")}`,
          );
        });
      }, this.autoPushPollMs);
      this.autoPushTimer.unref?.();
    }
    if (firstBind && !this.initialAutoPushTimer && this.autoPushPollMs > 0) {
      this.initialAutoPushTimer = setTimeout(
        () => {
          this.initialAutoPushTimer = null;
          void this.maybeRunScheduledAutoPush().catch((err) => {
            console.error(
              `[paseo-fleet] initial auto-push tick error: ${sanitizeErrorMessage(err, "auto-push tick failed")}`,
            );
          });
        },
        Math.min(3_000, this.autoPushPollMs),
      );
      this.initialAutoPushTimer.unref?.();
    }
  }

  protected stopPendingAutoAlignWatcher(): void {
    if (this.pendingAutoAlignTimer) {
      clearInterval(this.pendingAutoAlignTimer);
      this.pendingAutoAlignTimer = null;
    }
  }

  protected pruneExpiredPendingRegs(): void {
    const now = Date.now();
    for (const [regId, exp] of this.pendingAutoAlignRegs.entries()) {
      if (exp <= now) this.pendingAutoAlignRegs.delete(regId);
    }
    if (this.pendingAutoAlignRegs.size === 0) {
      this.stopPendingAutoAlignWatcher();
    }
  }

  protected ensurePendingAutoAlignWatcher(): void {
    if (this.disposed || this.pendingAutoAlignRegs.size === 0 || this.pendingAutoAlignPollMs <= 0) {
      return;
    }
    if (this.pendingAutoAlignTimer) return;
    this.pendingAutoAlignTimer = setInterval(() => {
      this.pruneExpiredPendingRegs();
      if (this.disposed || this.pendingAutoAlignRegs.size === 0 || !this.capturedPaseo) {
        this.stopPendingAutoAlignWatcher();
        return;
      }
      if (this.pendingAutoAlignPolling) return;
      this.pendingAutoAlignPolling = true;
      void this.listHosts(this.capturedPaseo, { refreshSnapshot: false })
        .catch(() => {
          // Transient poll error; retry on next tick until TTL expires.
        })
        .finally(() => {
          this.pendingAutoAlignPolling = false;
          this.pruneExpiredPendingRegs();
        });
    }, this.pendingAutoAlignPollMs);
    this.pendingAutoAlignTimer.unref?.();
  }

  async flushPendingAutoAlign(): Promise<void> {
    if (this.autoAlignPromises.size === 0) return;
    await Promise.allSettled([...this.autoAlignPromises]);
  }

  protected scheduleAutoAlignHost(paseo: PaseoApi, serverId: string, label: string): void {
    if (this.disposed || this.autoAlignInFlight.has(serverId)) return;
    const gen = this.hostGen(serverId);
    this.autoAlignInFlight.add(serverId);
    const task = (async () => {
      try {
        const policy = await this.readPolicy();
        if (
          this.disposed ||
          this.hostGen(serverId) !== gen ||
          !policy.hubAutoPush ||
          !isRepositoryConfigured(policy.repository) ||
          policy.excludedServerIds.includes(serverId) ||
          policy.hubAutoPushPausedServerIds.includes(serverId)
        ) {
          return;
        }
        let snapshot: HubSnapshot;
        try {
          snapshot = await this.ensureSnapshot(false);
        } catch (snapErr) {
          if (this.disposed || this.hostGen(serverId) !== gen) return;
          if (this.sameSnapshotForPolicy(policy)) {
            snapshot = this.lastSnapshot!;
          } else {
            const msg = sanitizeErrorMessage(snapErr, "新设备自动首推拉取配置源失败");
            console.error(`[paseo-fleet] auto-align snapshot fetch failed for ${label} (${serverId}): ${msg}`);
            try {
              this.store.record({
                serverId,
                label,
                online: true,
                observationKind: "remote",
                syncMode: "hub_push",
                status: "failed",
                probeBlockers: [],
                lastObservedAt: new Date().toISOString(),
                lastError: msg,
              });
            } catch {
              // Non-fatal observation write error.
            }
            return;
          }
        }
        if (this.disposed || this.hostGen(serverId) !== gen || !this.sameSource(snapshot, policy)) return;
        const existing = this.store.list().find((r) => r.serverId === serverId);
        if (
          existing?.sourceRevision === snapshot.sourceRevision &&
          !existing?.lastError &&
          existing?.status !== "failed" &&
          !existing?.blockers?.length
        ) {
          return;
        }
        try {
          const pushed = await this.pushHost(paseo, {
            targetServerId: serverId,
            clientInstanceId: "hub_autoalign",
            label,
            forceRefresh: false,
            autoAdaptModels: true,
            snapshotOverride: snapshot,
          });
          if (pushed.observation?.status !== "failed" && !pushed.observation?.lastError) {
            console.log(
              `[paseo-fleet] auto-aligned new host ${label} (${serverId}) -> ${formatShortRevision(snapshot.sourceRevision)}`,
            );
          }
        } catch (err) {
          if (this.disposed) return;
          const rawMsg = err instanceof Error ? err.message : String(err ?? "");
          if (/Host lease busy|Another configuration update is running/i.test(rawMsg)) {
            return;
          }
          const msg = formatAutoPushError(err, "新设备自动首推失败");
          console.error(`[paseo-fleet] auto-align failed for ${label} (${serverId}): ${msg}`);
          this.recordPushFailure({ serverId, label }, gen, snapshot.sourceRevision, err, msg);
        }
      } finally {
        this.autoAlignInFlight.delete(serverId);
      }
    })();
    this.autoAlignPromises.add(task);
    void task.finally(() => {
      this.autoAlignPromises.delete(task);
    });
  }

  async maybeRunScheduledAutoPush(force = false): Promise<{ pushed: string[]; skipped: string[]; failed: string[] }> {
    const result = { pushed: [] as string[], skipped: [] as string[], failed: [] as string[] };
    if (this.disposed || this.autoPushRunning || !this.capturedPaseo) return result;
    // Acquire re-entrancy lock synchronously before any await.
    this.autoPushRunning = true;
    try {
      const policy = await this.readPolicy();
      if (this.disposed || !policy.hubAutoPush || !isRepositoryConfigured(policy.repository)) return result;
      const intervalMs = Math.max(1, policy.intervalMinutes) * 60_000;
      const now = Date.now();
      if (!force && now - this.lastAutoPushRunAt < intervalMs) return result;

      const paseo = this.capturedPaseo;
      if (!paseo) return result;

      // Fetch directly so transient Git outages never advance watermark or push stale/old-repo snapshots.
      let snapshot: HubSnapshot;
      try {
        snapshot = await this.ensureSnapshot(true);
      } catch {
        return result;
      }
      if (this.disposed || !this.sameSource(snapshot, policy)) return result;

      this.lastAutoPushRunAt = Date.now();
      const listing = await this.listHosts(paseo, { refreshSnapshot: false });
      if (this.disposed) return result;

      const candidates = this.selectCandidates(listing, policy, result, snapshot);

      if (candidates.length > 0 && !this.disposed) {
        await this.pushCandidates(candidates, paseo, snapshot, result);
      }
      return result;
    } finally {
      this.autoPushRunning = false;
    }
  }

  private selectCandidates(
    listing: { hosts: HubHostItem[] },
    policy: EnrollmentPolicy,
    result: AutoPushResult,
    snapshot: HubSnapshot,
  ) {
    const obsById = new Map(this.store.list().map((r) => [r.serverId, r]));
    const genById = new Map(
      listing.hosts
        .filter((h): h is HubHostItem & { serverId: string } => Boolean(h.serverId))
        .map((h) => [h.serverId, this.hostGen(h.serverId)]),
    );

    const candidates: Array<{ host: HubHostItem & { serverId: string }; gen: number }> = [];
    for (const h of listing.hosts) {
      if (this.disposed) break;
      if (!h.serverId || h.status !== "online" || !h.enabled) continue;
      const gen = genById.get(h.serverId) ?? this.hostGen(h.serverId);
      if (this.hostGen(h.serverId) !== gen) continue;
      if (
        this.autoAlignInFlight.has(h.serverId) ||
        policy.excludedServerIds.includes(h.serverId) ||
        policy.hubAutoPushPausedServerIds.includes(h.serverId)
      ) {
        result.skipped.push(h.serverId);
        continue;
      }
      const obs = obsById.get(h.serverId);
      const needsAutoHeal = this.convergeableRevisions.has(h.serverId);
      if (
        !needsAutoHeal &&
        obs?.sourceRevision === snapshot.sourceRevision &&
        !obs?.lastError &&
        obs?.status !== "failed" &&
        !obs?.blockers?.length
      ) {
        result.skipped.push(h.serverId);
        continue;
      }
      if (this.shouldSkipModelBlockedAutoPush(h.serverId, obs, snapshot.sourceRevision)) {
        result.skipped.push(h.serverId);
        continue;
      }
      candidates.push({ host: h as HubHostItem & { serverId: string }, gen });
    }
    return candidates;
  }

  private recordPushFailure(
    host: { serverId: string; label: string },
    gen: number,
    sourceRevision: string,
    err: unknown,
    msg: string,
  ): void {
    const { serverId, label } = host;
    if (this.disposed || this.hostGen(serverId) !== gen) return;
    try {
      const nowIso = new Date().toISOString();
      if (err instanceof ModelOverrideRequiredError) {
        this.modelBlockedRevisions.set(serverId, {
          targetRevision: sourceRevision,
          providerFingerprint: err.providerFingerprint,
        });
        this.store.record({
          serverId,
          label,
          online: true,
          observationKind: "rpc",
          lastObservedAt: nowIso,
          rpcBlockers: ["MODEL_OVERRIDE_REQUIRED"],
          blockers: ["MODEL_OVERRIDE_REQUIRED"],
        });
      }
      this.store.record({
        serverId,
        label,
        online: true,
        observationKind: "remote",
        syncMode: "hub_push",
        status: "failed",
        probeBlockers: [],
        targetRevision: sourceRevision,
        lastObservedAt: nowIso,
        lastError: msg,
      });
    } catch {
      // Non-fatal observation write error.
    }
  }

  private async pushCandidates(
    candidates: PushCandidate[],
    paseo: PaseoApi,
    snapshot: HubSnapshot,
    result: AutoPushResult,
  ) {
    type AutoPushOutcome = { serverId: string; kind: "pushed" | "skipped" | "failed" } | null;
    const outcomes: AutoPushOutcome[] = new Array(candidates.length).fill(null);
    let nextIdx = 0;
    const workerCount = Math.min(AUTO_PUSH_CONCURRENCY, candidates.length);
    const workers = Array.from({ length: workerCount }, async () => {
      while (!this.disposed) {
        const idx = nextIdx++;
        if (idx >= candidates.length) break;
        const { host: h, gen } = candidates[idx];
        if (this.hostGen(h.serverId) !== gen) continue;
        try {
          const pushed = await this.pushHost(paseo, {
            targetServerId: h.serverId,
            clientInstanceId: "hub_autopush",
            label: h.label,
            forceRefresh: false,
            autoAdaptModels: true,
            snapshotOverride: snapshot,
          });
          if (pushed.observation?.status === "failed" || pushed.observation?.lastError) {
            outcomes[idx] = { serverId: h.serverId, kind: "failed" };
          } else {
            outcomes[idx] = { serverId: h.serverId, kind: "pushed" };
            console.log(
              `[paseo-fleet] auto-pushed ${h.label} (${h.serverId}) -> ${formatShortRevision(snapshot.sourceRevision)}`,
            );
          }
        } catch (err) {
          if (this.disposed) break;
          const rawMsg = err instanceof Error ? err.message : String(err ?? "");
          if (/Host lease busy|Another configuration update is running/i.test(rawMsg)) {
            outcomes[idx] = { serverId: h.serverId, kind: "skipped" };
            continue;
          }
          const msg = formatAutoPushError(err, "自动推送失败");
          console.error(`[paseo-fleet] auto-push failed for ${h.label} (${h.serverId}): ${msg}`);
          this.recordPushFailure(h, gen, snapshot.sourceRevision, err, msg);
          outcomes[idx] = { serverId: h.serverId, kind: "failed" };
        }
      }
    });
    await Promise.all(workers);
    for (const outcome of outcomes) {
      if (!outcome) continue;
      if (outcome.kind === "pushed") result.pushed.push(outcome.serverId);
      else if (outcome.kind === "skipped") result.skipped.push(outcome.serverId);
      else result.failed.push(outcome.serverId);
    }
  }
}
