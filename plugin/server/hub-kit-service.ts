import { sanitizeKitProfile } from "../shared/contracts.ts";
import { inspectHostViaRpc } from "../shared/remote-ops.ts";
import type * as c from "../shared/contracts.ts";
import { DEFAULT_SHARED_PROFILES } from "../shared/manifest.ts";
import { canonicalRepoId, DEFAULT_UPSTREAM_REPOSITORY, isRepositoryConfigured } from "../shared/settings.ts";
import type { EnrollmentPolicy } from "../shared/settings.ts";
import {
  clearHubWriteProbeCache,
  extractKitSkillsFromSnapshot,
  getWriteProbeCacheGeneration,
  HubRepoUninitializedError,
  UpstreamFetchError,
} from "./hub-sync.ts";
import type { GitWriteProbeResult, HubInitKind, HubSnapshot, StarterProfileSeed } from "./hub-sync.ts";

import type { PaseoApi } from "./hub-manager-types.ts";
import { sanitizeErrorMessage } from "./hub-host-overrides.ts";
import { HubManagerState } from "./hub-manager-state.ts";

export abstract class HubKitService extends HubManagerState {
  private resolveReadOnlyCode(
    repository: string,
    writable: boolean,
    extra?: {
      stale?: boolean;
      writableStatus?: c.KitWritableStatus;
      readOnlyCode?: c.KitReadOnlyCode | null;
    },
  ): c.KitReadOnlyCode | null {
    if (writable) return null;
    if (extra?.writableStatus === "checking" || extra?.writableStatus === "unknown") {
      return null;
    }
    if (extra?.stale) return "STALE_CACHE";
    if (
      isRepositoryConfigured(repository) &&
      canonicalRepoId(repository) === canonicalRepoId(DEFAULT_UPSTREAM_REPOSITORY)
    ) {
      return "TRIAL_UPSTREAM_ONLY";
    }
    return extra?.readOnlyCode ?? "UNKNOWN";
  }

  private buildKitPayload(
    snapshot: HubSnapshot,
    writable: boolean,
    readOnlyReason: string | null,
    extra?: {
      gitIdentityFallback?: boolean;
      stale?: boolean;
      error?: string | null;
      writableStatus?: c.KitWritableStatus;
      fromCache?: boolean;
      readOnlyCode?: c.KitReadOnlyCode | null;
      unmanagedProfiles?: c.HubKitGetOutput["profiles"];
    },
  ): c.HubKitGetOutput {
    const privateRevision = snapshot.privateRevision ?? snapshot.sourceRevision.split("+")[0];
    const readOnlyCode = this.resolveReadOnlyCode(snapshot.repository, writable, extra);
    return {
      repository: snapshot.repository,
      branch: snapshot.branch,
      baseRevision: privateRevision,
      effectiveRevision: snapshot.sourceRevision,
      fetchedAt: snapshot.fetchedAt,
      enablePaseoTools: snapshot.bundle.enable_paseo_tools,
      profiles: snapshot.bundle.profiles,
      ...(snapshot.roleRoutes
        ? { roleRoutes: snapshot.roleRoutes, roleRoutesOverridden: snapshot.roleRoutesOverridden }
        : {}),
      ...(snapshot.profileOrigins !== undefined ? { profileOrigins: snapshot.profileOrigins } : {}),
      skills: extractKitSkillsFromSnapshot(snapshot),
      ...(snapshot.extends !== undefined ? { extends: snapshot.extends } : {}),
      ...(snapshot.upstream !== undefined ? { upstream: snapshot.upstream } : {}),
      ...(snapshot.disabledProfiles && snapshot.disabledProfiles.length > 0
        ? { disabledProfiles: snapshot.disabledProfiles }
        : {}),
      ...(snapshot.disabledSkills && snapshot.disabledSkills.length > 0
        ? { disabledSkills: snapshot.disabledSkills }
        : {}),
      ...(snapshot.disabledUpstreamProfiles !== undefined
        ? { disabledUpstreamProfiles: snapshot.disabledUpstreamProfiles }
        : {}),
      ...(snapshot.disabledUpstreamSkills !== undefined
        ? { disabledUpstreamSkills: snapshot.disabledUpstreamSkills }
        : {}),
      ...(snapshot.skillWorkflows ? { skillWorkflows: snapshot.skillWorkflows } : {}),
      ...(snapshot.bundle.append_system_prompt !== undefined
        ? { appendSystemPrompt: snapshot.bundle.append_system_prompt }
        : {}),
      ...(snapshot.appendSystemPromptOrigin !== undefined
        ? { appendSystemPromptOrigin: snapshot.appendSystemPromptOrigin }
        : {}),
      ...(snapshot.upstreamAppendSystemPrompt !== undefined
        ? { upstreamAppendSystemPrompt: snapshot.upstreamAppendSystemPrompt }
        : {}),
      ...(snapshot.bundle.prompt_locale !== undefined
        ? { promptLocale: snapshot.bundle.prompt_locale }
        : {}),
      ...(extra?.unmanagedProfiles && extra.unmanagedProfiles.length > 0
        ? { unmanagedProfiles: extra.unmanagedProfiles }
        : {}),
      writable,
      ...(extra?.writableStatus !== undefined ? { writableStatus: extra.writableStatus } : {}),
      ...(extra?.fromCache !== undefined ? { fromCache: extra.fromCache } : {}),
      readOnlyReason,
      readOnlyCode,
      ...(extra?.gitIdentityFallback !== undefined ? { gitIdentityFallback: extra.gitIdentityFallback } : {}),
      ...(extra?.stale !== undefined ? { stale: extra.stale } : {}),
      ...(extra?.error !== undefined ? { error: extra.error } : {}),
    };
  }

  async getKit(
    paseo: PaseoApi,
    input: { forceRefresh?: boolean; checkWritable?: boolean; mode?: "cache_first" | "refresh" } = {},
  ): Promise<c.HubKitGetOutput> {
    this.bindRuntime(paseo);
    const policy = await this.readPolicy();
    if (!isRepositoryConfigured(policy.repository)) {
      return {
        repository: "",
        branch: policy.branch,
        baseRevision: null,
        fetchedAt: null,
        enablePaseoTools: true,
        profiles: [],
        skills: [],
        writable: false,
        writableStatus: "ready",
        fromCache: false,
        readOnlyReason: "尚未配置 Git 配置仓库，请先在「同步设置」填写你的配置仓库地址",
        stale: false,
        error: null,
      };
    }
    const mode = input.mode;
    const forceRefresh = mode === "refresh" ? true : (input.forceRefresh ?? true);
    const checkWritable = input.checkWritable ?? true;
    const hubSupported = Boolean(paseo?.hosts?.list);

    // Fast path: cache_first returns local memory/SSD mirror immediately with ZERO remote Git I/O.
    if (mode === "cache_first") {
      return await this.getCachedKit(policy, hubSupported, checkWritable);
    }

    // Refresh / legacy path: parallelize snapshot fetch & write probe when local mirror exists,
    // and reuse fresh 5-minute writable cache on mode="refresh".
    try {
      if (!hubSupported) {
        const snapshot = await this.ensureSnapshot(forceRefresh);
        return this.buildKitPayload(snapshot, false, "当前 Paseo 运行环境不支持主控中枢多机路由，仅支持只读预览", {
          writableStatus: "ready",
          fromCache: false,
          readOnlyCode: "UNKNOWN",
        });
      }
      if (!checkWritable) {
        const snapshot = await this.ensureSnapshot(forceRefresh);
        return this.buildKitPayload(snapshot, false, null, {
          writableStatus: "unknown",
          fromCache: false,
        });
      }

      const cachedProbe = this.peekWriteProbe(policy.repository, policy.branch);
      if (mode === "refresh" && cachedProbe?.fresh && cachedProbe.result.writable) {
        const snapshot = await this.ensureSnapshot(forceRefresh);
        const unmanagedProfiles = await this.discoverUnmanagedHubProfiles(paseo, snapshot);
        return this.buildKitPayload(snapshot, cachedProbe.result.writable, cachedProbe.result.reason, {
          gitIdentityFallback: cachedProbe.result.gitIdentityFallback,
          writableStatus: "ready",
          fromCache: false,
          readOnlyCode: cachedProbe.result.readOnlyCode,
          unmanagedProfiles,
        });
      }

      const probeForce = mode === "refresh" ? Boolean(cachedProbe && !cachedProbe.result.writable) : forceRefresh;
      const mirrorExists =
        this.sameSource(this.lastSnapshot, policy) || this.hasLocalMirrorFn(policy.repository, policy.branch);

      let snapshot: HubSnapshot;
      let probe: GitWriteProbeResult;
      if (mirrorExists) {
        const [snapRes, probeRes] = await Promise.all([
          this.ensureSnapshot(forceRefresh),
          this.runWriteProbe(policy, probeForce).catch(() => null),
        ]);
        snapshot = snapRes;
        if (probeRes && probeRes.reason !== "中枢本地配置源镜像尚未就绪，请先刷新后再编辑") {
          probe = probeRes;
        } else {
          probe = await this.runWriteProbe(policy, true);
        }
      } else {
        snapshot = await this.ensureSnapshot(forceRefresh);
        probe = await this.runWriteProbe(policy, probeForce);
      }

      const unmanagedProfiles = await this.discoverUnmanagedHubProfiles(paseo, snapshot);
      return this.buildKitPayload(snapshot, probe.writable, probe.reason, {
        gitIdentityFallback: probe.gitIdentityFallback,
        writableStatus: "ready",
        fromCache: false,
        readOnlyCode: probe.readOnlyCode,
        unmanagedProfiles,
      });
    } catch (error) {
      if (error instanceof HubRepoUninitializedError) {
        return this.buildUninitializedKitPayload(policy, error.initKind, hubSupported);
      }
      const errMsg = sanitizeErrorMessage(error, "主控中枢拉取共享 Git 仓库失败，请检查中枢机 Git 权限与网络");
      const cached =
        (this.sameSnapshotForPolicy(policy) ? this.lastSnapshot : null) ??
        (await this.readCachedSnapshotFn(policy.repository, policy.branch, this.buildCacheReadOpts(policy)).catch(
          () => null,
        ));
      if (cached) {
        return this.buildKitPayload(cached, false, `无法连接远端仓库（${errMsg}），当前仅支持只读预览本地缓存`, {
          stale: true,
          error: errMsg,
          writableStatus: "ready",
          fromCache: true,
          readOnlyCode: "STALE_CACHE",
        });
      }
      return {
        repository: policy.repository,
        branch: policy.branch,
        baseRevision: null,
        effectiveRevision: null,
        fetchedAt: null,
        enablePaseoTools: true,
        profiles: [...DEFAULT_SHARED_PROFILES],
        skills: [],
        writable: false,
        writableStatus: "ready",
        fromCache: false,
        readOnlyReason: `尚未拉取到共享配置源镜像（${errMsg}），暂不可编辑`,
        readOnlyCode: error instanceof UpstreamFetchError ? "NETWORK_UNREACHABLE" : "UNKNOWN",
        stale: true,
        error: errMsg,
      };
    }
  }

  async publishKit(paseo: PaseoApi, input: c.HubKitPublishInput): Promise<c.HubKitPublishOutput> {
    this.bindRuntime(paseo);
    if (!paseo?.hosts?.list) {
      return {
        ok: false,
        code: "READ_ONLY",
        message: "当前 Paseo 运行环境不支持主控中枢多机路由，不支持直接修改并提交远端共享套件",
      };
    }
    const policy = await this.readPolicy();
    if (!isRepositoryConfigured(policy.repository)) {
      return {
        ok: false,
        code: "READ_ONLY",
        message: "尚未配置 Git 配置仓库，请先在「同步设置」填写你的配置仓库地址",
      };
    }
    if (input.roleRoutes !== undefined) {
      const cached = this.peekWriteProbe(policy.repository, policy.branch);
      const probe = cached?.fresh ? cached.result : await this.runWriteProbe(policy, false).catch(() => null);
      if (!probe?.writable) {
        return { ok: false, code: "READ_ONLY", message: "当前共享套件不可写，请刷新后重试。" };
      }
    }
    const res = await this.publishKitFn({
      repository: policy.repository,
      branch: policy.branch,
      baseRevision: input.baseRevision,
      enablePaseoTools: input.enablePaseoTools,
      ...(input.profiles !== undefined ? { profiles: input.profiles } : {}),
      ...(input.upsertedProfiles !== undefined ? { upsertedProfiles: input.upsertedProfiles } : {}),
      ...(input.deletedProfiles !== undefined ? { deletedProfiles: input.deletedProfiles } : {}),
      ...(input.resetProfiles !== undefined ? { resetProfiles: input.resetProfiles } : {}),
      ...(input.profileOrder !== undefined ? { profileOrder: input.profileOrder } : {}),
      ...(input.roleRoutes !== undefined
        ? { roleRoutes: input.roleRoutes, roleRoutesBaseRevision: input.roleRoutesBaseRevision }
        : {}),
      upsertedSkills: input.upsertedSkills ?? [],
      deletedSkills: input.deletedSkills ?? [],
      ...(input.resetSkills !== undefined ? { resetSkills: input.resetSkills } : {}),
      ...(input.disabledSkills !== undefined ? { disabledSkills: input.disabledSkills } : {}),
      ...(input.disabledUpstreamProfiles !== undefined
        ? { disabledUpstreamProfiles: input.disabledUpstreamProfiles }
        : {}),
      ...(input.disabledUpstreamSkills !== undefined ? { disabledUpstreamSkills: input.disabledUpstreamSkills } : {}),
      ...(input.extends !== undefined ? { extends: input.extends } : {}),
      ...(input.appendSystemPrompt !== undefined ? { appendSystemPrompt: input.appendSystemPrompt } : {}),
      ...(input.materializeOnDisconnect !== undefined
        ? { materializeOnDisconnect: input.materializeOnDisconnect }
        : {}),
      commitMessage: input.commitMessage,
      ...(this.allowLocalExtendsForTesting ? { allowLocalForTesting: true } : {}),
    });
    if (!res.ok) {
      if (res.code === "AUTH_FAILED" || res.code === "PROTECTED_BRANCH" || res.code === "READ_ONLY") {
        clearHubWriteProbeCache();
        this.writeProbeMemory.clear();
      }
      return {
        ok: false,
        code: res.code,
        message: sanitizeErrorMessage(res.message, "保存共享套件失败"),
        ...(res.remoteRevision ? { remoteRevision: res.remoteRevision } : {}),
      };
    }
    this.lastSnapshot = res.snapshot;
    this.lastSnapshotLocale = policy.locale;
    this.lastSource = this.buildHubSourceFromSnapshot(policy, res.snapshot);
    this.lastSourceLocale = policy.locale;
    if (!res.unchanged) {
      this.recordWriteProbeMemory(
        policy.repository,
        policy.branch,
        { writable: true, reason: null, readOnlyCode: null, gitIdentityFallback: res.gitIdentityFallback },
        getWriteProbeCacheGeneration(),
      );
    }
    const unmanagedProfiles = await this.discoverUnmanagedHubProfiles(paseo, res.snapshot);
    return {
      ok: true,
      unchanged: res.unchanged,
      previousRevision: res.previousRevision,
      newRevision: res.newRevision,
      commitShortSha: res.newRevision.slice(0, 7),
      hubSource: this.lastSource,
      kit: this.buildKitPayload(res.snapshot, true, null, {
        gitIdentityFallback: res.gitIdentityFallback,
        writableStatus: "ready",
        fromCache: false,
        unmanagedProfiles,
      }),
    };
  }

  private buildUninitializedKitPayload(
    policy: EnrollmentPolicy,
    initKind: HubInitKind,
    hubSupported: boolean,
  ): c.HubKitGetOutput {
    return {
      repository: policy.repository,
      branch: policy.branch,
      baseRevision: null,
      fetchedAt: null,
      enablePaseoTools: true,
      profiles: [],
      skills: [],
      writable: hubSupported,
      writableStatus: "ready",
      fromCache: false,
      needsInit: true,
      initKind,
      readOnlyReason: hubSupported ? null : "当前 Paseo 运行环境不支持主控中枢多机路由，请在主控中枢机初始化该仓库",
      stale: false,
      error: null,
    };
  }

  private async discoverUnmanagedHubProfiles(
    paseo: PaseoApi,
    snapshot: HubSnapshot,
  ): Promise<c.HubKitGetOutput["profiles"]> {
    const managedIds = new Set<string>([
      ...snapshot.bundle.profiles.map((p) => p.id),
      ...(snapshot.disabledProfiles ?? []).map((p) => p.id),
      ...(snapshot.disabledUpstreamProfiles ?? []).map((p) => p.id),
    ]);
    const extractRawProfiles = (cfgRes: unknown): unknown[] | null => {
      if (!cfgRes || typeof cfgRes !== "object") return null;
      const root = cfgRes as Record<string, unknown>;
      const cfg = root.config && typeof root.config === "object" ? (root.config as Record<string, unknown>) : root;
      if (Array.isArray(cfg.agentProfiles)) return cfg.agentProfiles;
      const daemon = cfg.daemon && typeof cfg.daemon === "object" ? (cfg.daemon as Record<string, unknown>) : null;
      return daemon && Array.isArray(daemon.agentProfiles) ? daemon.agentProfiles : null;
    };
    try {
      let rawList: unknown[] | null = null;
      if (typeof paseo?.config?.get === "function") {
        rawList = extractRawProfiles(await paseo.config.get());
      }
      if (!rawList && typeof paseo?.hosts?.list === "function" && typeof paseo?.hosts?.client === "function") {
        const dir = await paseo.hosts.list();
        const selfId = dir?.self?.serverId;
        if (selfId) {
          rawList = await this.withHostClient(paseo, selfId, async (api) =>
            extractRawProfiles(await api.config.get()),
          );
        }
      }
      if (!Array.isArray(rawList)) return [];
      const out: c.HubKitGetOutput["profiles"] = [];
      for (const item of rawList) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        if (typeof rec.id !== "string" || managedIds.has(rec.id)) continue;
        try {
          const name = typeof rec.name === "string" && rec.name.trim() ? rec.name : rec.id;
          out.push(sanitizeKitProfile({ ...rec, name }));
          managedIds.add(rec.id);
        } catch {
          // Ignore malformed local unmanaged entries without failing kit fetch.
        }
      }
      return out;
    } catch {
      return [];
    }
  }

  private async discoverStarterProfileFromHub(paseo: PaseoApi): Promise<StarterProfileSeed | null> {
    if (!paseo?.hosts?.list || !paseo?.hosts?.client) return null;
    try {
      const dir = await paseo.hosts.list();
      const selfId = dir?.self?.serverId;
      if (!selfId) return null;
      return await this.withHostClient(paseo, selfId, async (api) => {
        const inspected = await inspectHostViaRpc(api, [], undefined);
        const readyProvider = (inspected.providers ?? []).find(
          (p) => p.available && (inspected.catalog?.[p.id]?.length ?? 0) > 0,
        );
        if (!readyProvider) return null;
        const models = inspected.catalog[readyProvider.id] ?? [];
        const chosen = models.find((m) => m.isDefault) ?? models[0];
        if (!chosen?.id) return null;
        const modeId = readyProvider.defaultModeId ?? readyProvider.modes?.[0]?.id ?? undefined;
        const thinkingOptionId = chosen.defaultThinkingOptionId ?? chosen.thinkingOptions?.[0]?.id ?? null;
        return {
          provider: readyProvider.id,
          model: chosen.id,
          ...(modeId ? { modeId } : {}),
          ...(thinkingOptionId ? { thinkingOptionId } : {}),
        };
      });
    } catch {
      return null;
    }
  }

  async initKit(paseo: PaseoApi, input?: Partial<c.HubKitInitInput>): Promise<c.HubKitInitOutput> {
    this.bindRuntime(paseo);
    if (!paseo?.hosts?.list) {
      return {
        ok: false,
        code: "READ_ONLY",
        message: "当前 Paseo 运行环境不支持主控中枢多机路由，请在主控中枢机初始化该配置仓库",
      };
    }
    const policy = await this.readPolicy();
    if (!isRepositoryConfigured(policy.repository)) {
      return {
        ok: false,
        code: "READ_ONLY",
        message: "尚未配置 Git 配置仓库，请先在「同步设置」填写你的配置仓库地址",
      };
    }
    const mode = input?.mode ?? "extends";
    const locale = input?.locale ?? "en";
    const starterProfile = mode === "minimal" ? await this.discoverStarterProfileFromHub(paseo) : null;
    const res = await this.initKitFn({
      repository: policy.repository,
      branch: policy.branch,
      mode,
      locale,
      ...(input?.upstreamRepository !== undefined ? { upstreamRepository: input.upstreamRepository } : {}),
      ...(input?.upstreamBranch !== undefined ? { upstreamBranch: input.upstreamBranch } : {}),
      starterProfile,
      ...(this.allowLocalExtendsForTesting ? { allowLocalForTesting: true } : {}),
    });
    if (!res.ok) {
      if (res.code === "AUTH_FAILED" || res.code === "PROTECTED_BRANCH" || res.code === "READ_ONLY") {
        clearHubWriteProbeCache();
        this.writeProbeMemory.clear();
      }
      return {
        ok: false,
        code: res.code,
        message: sanitizeErrorMessage(res.message, "初始化配置仓库失败"),
      };
    }
    this.lastSnapshot = res.snapshot;
    this.lastSnapshotLocale = policy.locale;
    this.lastSource = this.buildHubSourceFromSnapshot(policy, res.snapshot);
    this.lastSourceLocale = policy.locale;
    this.recordWriteProbeMemory(
      policy.repository,
      policy.branch,
      { writable: true, reason: null, readOnlyCode: null, gitIdentityFallback: res.gitIdentityFallback },
      getWriteProbeCacheGeneration(),
    );
    return {
      ok: true,
      newRevision: res.newRevision,
      commitShortSha: res.newRevision.slice(0, 7),
      hubSource: this.lastSource,
      kit: this.buildKitPayload(res.snapshot, true, null, {
        gitIdentityFallback: res.gitIdentityFallback,
        writableStatus: "ready",
        fromCache: false,
      }),
    };
  }

  private async getCachedKit(
    policy: EnrollmentPolicy,
    hubSupported: boolean,
    checkWritable: boolean,
  ): Promise<c.HubKitGetOutput> {
    try {
      let snapshot: HubSnapshot | null = this.sameSnapshotForPolicy(policy)
        ? this.lastSnapshot
        : await this.readCachedSnapshotFn(policy.repository, policy.branch, this.buildCacheReadOpts(policy)).catch(
            () => null,
          );
      let fromCache = true;
      if (!snapshot) {
        fromCache = false;
        snapshot = await this.ensureSnapshot(false);
      }
      if (!hubSupported) {
        return this.buildKitPayload(snapshot, false, "当前 Paseo 运行环境不支持主控中枢多机路由，仅支持只读预览", {
          writableStatus: "ready",
          fromCache,
          readOnlyCode: "UNKNOWN",
        });
      }
      if (!checkWritable) {
        return this.buildKitPayload(snapshot, false, null, {
          writableStatus: "unknown",
          fromCache,
        });
      }
      const cachedProbe = this.peekWriteProbe(policy.repository, policy.branch);
      if (cachedProbe?.fresh) {
        return this.buildKitPayload(snapshot, cachedProbe.result.writable, cachedProbe.result.reason, {
          gitIdentityFallback: cachedProbe.result.gitIdentityFallback,
          writableStatus: "ready",
          fromCache,
          readOnlyCode: cachedProbe.result.readOnlyCode,
        });
      }
      return this.buildKitPayload(snapshot, false, null, {
        writableStatus: "checking",
        fromCache,
      });
    } catch (error) {
      if (error instanceof HubRepoUninitializedError) {
        return this.buildUninitializedKitPayload(policy, error.initKind, hubSupported);
      }
      const errMsg = sanitizeErrorMessage(error, "主控中枢拉取共享 Git 仓库失败，请检查中枢机 Git 权限与网络");
      return {
        repository: policy.repository,
        branch: policy.branch,
        baseRevision: null,
        effectiveRevision: null,
        fetchedAt: null,
        enablePaseoTools: true,
        profiles: [...DEFAULT_SHARED_PROFILES],
        skills: [],
        writable: false,
        writableStatus: "ready",
        fromCache: false,
        readOnlyReason: `尚未拉取到共享配置源镜像（${errMsg}），暂不可编辑`,
        readOnlyCode: error instanceof UpstreamFetchError ? "NETWORK_UNREACHABLE" : "UNKNOWN",
        stale: true,
        error: errMsg,
      };
    }
  }
}
