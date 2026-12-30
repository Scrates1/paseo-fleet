import { caughtMessage } from "./kit-error.ts";
import { useEffect, useRef, useState } from "react";
import {
  hubKitGetRpc,
  hubKitInitRpc,
  type DisabledUpstreamProfile,
  type DisabledUpstreamSkill,
  type ExtendsConfig,
  type HubKitGetOutput,
  type HubKitInitInput,
  type KitItemOrigin,
  type KitPublishErrorCode,
  type KitReadOnlyCode,
  type UpstreamLayerInfo,
} from "../shared/contracts.ts";
import type { Rpc } from "../shared/remote-ops.ts";
import type { HubSourceInfo } from "./fleet-model.ts";
import {
  clearSharedObserverState,
  ensureObserverRpcBound,
  registerObserverResetCallback,
  resolveObserverRpcIdentity,
} from "./observer-state.ts";
import {
  createStaticTranslator,
  localizeServerMessage,
  resolvePublishErrorMessage,
  type TranslateFn,
} from "./i18n-resources.ts";

const defaultZhTranslator = createStaticTranslator("zh-CN");

export function effectiveKitRevision(kit: HubKitGetOutput | null | undefined): string | null {
  return kit?.effectiveRevision ?? kit?.baseRevision ?? null;
}

const MAX_CLIENT_KIT_CACHE = 4;
const kitClientCache = new Map<string, { data: HubKitGetOutput; cachedAt: number }>();

export function readKitClientCache(sourceKey?: string): HubKitGetOutput | null {
  if (!sourceKey) return null;
  const hit = kitClientCache.get(sourceKey);
  if (!hit) return null;
  kitClientCache.delete(sourceKey);
  kitClientCache.set(sourceKey, hit);
  return hit.data;
}

export function writeKitClientCache(sourceKey: string | undefined, data: HubKitGetOutput): void {
  if (!sourceKey || !effectiveKitRevision(data) || data.stale) return;
  kitClientCache.delete(sourceKey);
  kitClientCache.set(sourceKey, { data, cachedAt: Date.now() });
  while (kitClientCache.size > MAX_CLIENT_KIT_CACHE) {
    const oldest = kitClientCache.keys().next().value;
    if (oldest !== undefined) kitClientCache.delete(oldest);
    else break;
  }
}

export function clearKitMemoryOnly(): void {
  kitClientCache.clear();
}

registerObserverResetCallback(clearKitMemoryOnly);

export function clearKitClientCache(): void {
  clearKitMemoryOnly();
  clearSharedObserverState();
}

export interface RemoteKitUpdateNotice {
  revision: string;
  data: HubKitGetOutput;
}

export interface KitStoreRefreshOptions {
  manual?: boolean;
  forceRefresh?: boolean;
  forceOverwrite?: boolean;
}

// A confirmed reload must leave the editor and its draft intact if there is
// no fresh revision to replace the current one.
function requireFreshReplacement(
  opts: KitStoreRefreshOptions,
  current: HubKitGetOutput | null,
  next: HubKitGetOutput,
  t: TranslateFn,
) {
  if (!opts.manual || !opts.forceOverwrite || !current?.baseRevision) return;
  if (next.stale || next.fromCache || next.upstream?.stale) {
    throw new Error(next.error || t("errors.kit.offlineUsingCache"));
  }
  if (!next.baseRevision) throw new Error(t("onboarding.missingKitTitle"));
}

export interface InitKitRepoOptions {
  mode?: "extends" | "minimal";
  locale?: "en" | "zh-CN";
  upstreamRepository?: string;
  upstreamBranch?: string;
}

export interface UseKitStoreOptions {
  rpc: Rpc;
  enabled: boolean;
  sourceKey: string;
  isDraftActiveRef: { current: boolean };
  publishInFlightRef: { current: boolean };
  onHubSourceUpdated?: (hubSource: HubSourceInfo) => void;
  toast?: { show: (message: string) => void; error: (message: string) => void };
  t?: TranslateFn;
}

export interface KitStoreState {
  kit: HubKitGetOutput | null;
  effectiveRevision: string | null;
  profileOrigins: Record<string, KitItemOrigin>;
  extends: ExtendsConfig | null;
  upstream: UpstreamLayerInfo | null;
  disabledUpstreamProfiles: DisabledUpstreamProfile[];
  disabledUpstreamSkills: DisabledUpstreamSkill[];
  readOnlyCode: KitReadOnlyCode | null;
  loading: boolean;
  revalidating: boolean;
  loadError: string | null;
  remoteUpdateNotice: RemoteKitUpdateNotice | null;
  writable: boolean;
  isCheckingWritable: boolean;
  needsInit: boolean;
  initKind: "empty_repo" | "missing_kit" | null;
  initBusy: boolean;
  initError: string | null;
  initErrorCode: KitPublishErrorCode | null;
  refreshKit: (opts?: KitStoreRefreshOptions) => Promise<HubKitGetOutput | null>;
  initKitRepo: (options?: InitKitRepoOptions) => Promise<boolean>;
  applyPublishedKit: (nextKit: HubKitGetOutput, hubSource?: HubSourceInfo) => void;
  applyRemoteUpdate: () => void;
  dismissRemoteUpdate: () => void;
  resetForSourceChange: () => void;
}

function toHubSource(data: HubKitGetOutput): HubSourceInfo {
  return {
    repository: data.repository,
    branch: data.branch,
    sourceRevision: effectiveKitRevision(data),
    ...(data.baseRevision !== undefined ? { privateRevision: data.baseRevision } : {}),
    fetchedAt: data.fetchedAt,
    error: null,
    profiles: data.profiles,
    skills: data.skills.map((s) => s.name),
    enablePaseoTools: data.enablePaseoTools,
    ...(data.extends !== undefined ? { extends: data.extends } : {}),
    ...(data.upstream !== undefined ? { upstream: data.upstream } : {}),
  };
}

export function useKitStore(options: UseKitStoreOptions): KitStoreState {
  const {
    rpc,
    enabled,
    sourceKey,
    isDraftActiveRef,
    publishInFlightRef,
    onHubSourceUpdated,
    toast,
    t,
  } = options;

  ensureObserverRpcBound(rpc);
  const rpcIdentity = resolveObserverRpcIdentity(rpc);
  const initialHit = enabled ? readKitClientCache(sourceKey) : null;
  const [kit, setKit] = useState<HubKitGetOutput | null>(initialHit);
  const [loading, setLoading] = useState<boolean>(enabled && !initialHit);
  const [revalidating, setRevalidating] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [remoteUpdateNotice, setRemoteUpdateNotice] = useState<RemoteKitUpdateNotice | null>(null);
  const [initBusy, setInitBusy] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);
  const [initErrorCode, setInitErrorCode] = useState<KitPublishErrorCode | null>(null);

  const mountedRef = useRef(true);
  const fetchSeqRef = useRef(0);
  const kitRef = useRef<HubKitGetOutput | null>(kit);
  const enabledRef = useRef(enabled);
  const sourceKeyRef = useRef(sourceKey);
  const lastLoadedKeyRef = useRef<string>("");
  const onHubSourceRef = useRef(onHubSourceUpdated);
  const uiRef = useRef({ toast, t });
  const prevRpcIdentityRef = useRef<unknown>(rpcIdentity);

  kitRef.current = kit;
  enabledRef.current = enabled;
  sourceKeyRef.current = sourceKey;
  onHubSourceRef.current = onHubSourceUpdated;
  uiRef.current = { toast, t };

  const tr = (): TranslateFn => uiRef.current.t ?? defaultZhTranslator;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  function commitCleanSnapshot(data: HubKitGetOutput, notifyHub: boolean) {
    kitRef.current = data;
    setKit(data);
    setLoadError(null);
    setRemoteUpdateNotice(null);
    writeKitClientCache(sourceKeyRef.current, data);
    if (notifyHub && effectiveKitRevision(data) && !data.stale) {
      onHubSourceRef.current?.(toHubSource(data));
    }
  }

  async function revalidate(opts: {
    manual: boolean;
    forceRefresh: boolean;
    forceOverwrite: boolean;
    seq?: number;
  }): Promise<HubKitGetOutput | null> {
    const seq = opts.seq ?? ++fetchSeqRef.current;
    if (opts.manual) {
      setRevalidating(true);
    }
    try {
      const data: HubKitGetOutput = await rpc(hubKitGetRpc, {
        ...(opts.forceRefresh ? { mode: "refresh" as const } : {}),
        forceRefresh: opts.forceRefresh,
        checkWritable: true,
      });
      if (
        !mountedRef.current ||
        fetchSeqRef.current !== seq ||
        publishInFlightRef.current
      ) {
        return null;
      }

      const prevKit = kitRef.current;
      requireFreshReplacement(opts, prevKit, data, tr());
      const prevRev = effectiveKitRevision(prevKit);
      const nextRev = effectiveKitRevision(data);
      if (data.stale && prevKit) {
        const merged: HubKitGetOutput = {
          ...prevKit,
          writable: false,
          writableStatus: "ready",
          stale: true,
          readOnlyReason: data.readOnlyReason,
          readOnlyCode: data.readOnlyCode ?? "STALE_CACHE",
          ...(data.upstream !== undefined ? { upstream: data.upstream } : {}),
          error: data.error,
        };
        kitRef.current = merged;
        setKit(merged);
        if (opts.manual) {
          const translate = tr();
          uiRef.current.toast?.error(
            data.error
              ? translate("errors.kit.refreshFailed", {
                  reason: localizeServerMessage(data.error, "errors.kit.refreshGenericFailed", translate),
                })
              : translate("errors.kit.offlineUsingCache"),
          );
        }
        return merged;
      }

      if (!opts.forceOverwrite && isDraftActiveRef.current && prevKit) {
        const nextWritable = Boolean(data.writable && prevKit.baseRevision);
        const merged: HubKitGetOutput = {
          ...prevKit,
          writable: nextWritable,
          writableStatus: data.writableStatus ?? "ready",
          readOnlyReason: data.readOnlyReason,
          ...(data.readOnlyCode !== undefined ? { readOnlyCode: data.readOnlyCode } : {}),
          ...(data.gitIdentityFallback !== undefined
            ? { gitIdentityFallback: data.gitIdentityFallback }
            : {}),
          stale: data.stale,
          error: data.error,
        };
        kitRef.current = merged;
        setKit(merged);
        if (nextRev && prevRev && nextRev !== prevRev && !data.stale) {
          setRemoteUpdateNotice({ revision: nextRev, data });
        } else if (nextRev && !data.stale) {
          writeKitClientCache(sourceKeyRef.current, data);
        }
        return merged;
      }

      const revChanged = Boolean(prevRev && nextRev && nextRev !== prevRev);
      commitCleanSnapshot(data, opts.manual || revChanged);
      if (opts.manual && !data.stale && nextRev) {
        const translate = tr();
        uiRef.current.toast?.show(
          revChanged ? translate("errors.kit.syncedLatest") : translate("errors.kit.alreadyLatest"),
        );
      }
      return data;
    } catch (e) {
      if (!mountedRef.current || fetchSeqRef.current !== seq) return null;
      const translate = tr();
      const errMsg = localizeServerMessage(caughtMessage(e), "errors.kit.refreshGenericFailed", translate);
      if (kitRef.current) {
        if (kitRef.current.writableStatus === "checking") {
          const merged: HubKitGetOutput = {
            ...kitRef.current,
            writable: false,
            writableStatus: "ready",
            stale: true,
            readOnlyCode: "NETWORK_UNREACHABLE",
            readOnlyReason: translate("errors.kit.readOnlyVerifyFailed", { reason: errMsg }),
          };
          kitRef.current = merged;
          setKit(merged);
        }
        if (opts.manual) {
          uiRef.current.toast?.error(translate("errors.kit.refreshFailed", { reason: errMsg }));
        }
      } else {
        setLoadError(errMsg);
      }
      return null;
    } finally {
      if (mountedRef.current && fetchSeqRef.current === seq) {
        setRevalidating(false);
      }
    }
  }

  async function bootstrapKey(targetKey: string) {
    const seq = ++fetchSeqRef.current;
    const cached = readKitClientCache(targetKey);
    if (cached) {
      kitRef.current = cached;
      setKit(cached);
      setLoading(false);
      setLoadError(null);
      await revalidate({ manual: false, forceRefresh: true, forceOverwrite: false, seq });
      return;
    }

    setLoading(true);
    setLoadError(null);
    let phase1: HubKitGetOutput | null = null;
    try {
      const data: HubKitGetOutput = await rpc(hubKitGetRpc, {
        mode: "cache_first",
        forceRefresh: false,
        checkWritable: true,
      });
      if (!mountedRef.current || fetchSeqRef.current !== seq) return;
      phase1 = data;
      commitCleanSnapshot(data, false);
    } catch (e) {
      if (!mountedRef.current || fetchSeqRef.current !== seq) return;
      setLoadError(localizeServerMessage(caughtMessage(e), "errors.kit.loadFailed", tr()));
    } finally {
      if (mountedRef.current && fetchSeqRef.current === seq) {
        setLoading(false);
      }
    }

    if (!phase1 || !mountedRef.current || fetchSeqRef.current !== seq) return;
    if (phase1.fromCache === true) {
      await revalidate({ manual: false, forceRefresh: true, forceOverwrite: false, seq });
    } else if (phase1.writableStatus === "checking") {
      await revalidate({ manual: false, forceRefresh: false, forceOverwrite: false, seq });
    }
  }

  useEffect(() => {
    const rpcSwitched = prevRpcIdentityRef.current !== rpcIdentity;
    if (rpcSwitched) {
      prevRpcIdentityRef.current = rpcIdentity;
      fetchSeqRef.current++;
      lastLoadedKeyRef.current = "";
      kitRef.current = null;
      setKit(null);
      setLoadError(null);
      setRemoteUpdateNotice(null);
      setInitError(null);
      setInitErrorCode(null);
      setRevalidating(false);
    }
    if (!enabled || !sourceKey) {
      if (!enabled) {
        kitRef.current = null;
        setKit(null);
        setLoadError(null);
        setRemoteUpdateNotice(null);
        setInitError(null);
        setInitErrorCode(null);
      }
      return;
    }
    const prevKey = lastLoadedKeyRef.current;
    if (!rpcSwitched && prevKey === sourceKey && kitRef.current) return;
    lastLoadedKeyRef.current = sourceKey;
    setInitError(null);
    setInitErrorCode(null);
    if (prevKey && prevKey !== sourceKey) {
      // Source (repo/branch/hub) changed: bypass stale cache and force-refresh cleanly in a single request.
      const seq = ++fetchSeqRef.current;
      kitRef.current = null;
      setKit(null);
      setRemoteUpdateNotice(null);
      setLoadError(null);
      setLoading(true);
      void revalidate({
        manual: false,
        forceRefresh: true,
        forceOverwrite: true,
        seq,
      }).finally(() => {
        if (mountedRef.current && fetchSeqRef.current === seq) {
          setLoading(false);
        }
      });
      return;
    }
    void bootstrapKey(sourceKey);
  }, [enabled, sourceKey, rpc]);

  async function refreshKit(opts: KitStoreRefreshOptions = {}): Promise<HubKitGetOutput | null> {
    if (!enabledRef.current || !sourceKeyRef.current) return null;
    lastLoadedKeyRef.current = sourceKeyRef.current;
    if (!kitRef.current) {
      if (opts.forceRefresh) {
        const seq = ++fetchSeqRef.current;
        setLoading(true);
        setLoadError(null);
        try {
          return await revalidate({
            manual: Boolean(opts.manual),
            forceRefresh: true,
            forceOverwrite: Boolean(opts.forceOverwrite),
            seq,
          });
        } finally {
          if (mountedRef.current && fetchSeqRef.current === seq) {
            setLoading(false);
          }
        }
      }
      await bootstrapKey(sourceKeyRef.current);
      return kitRef.current;
    }
    return revalidate({
      manual: Boolean(opts.manual),
      forceRefresh: opts.forceRefresh ?? true,
      forceOverwrite: Boolean(opts.forceOverwrite),
    });
  }

  function applyPublishedKit(nextKit: HubKitGetOutput, hubSource?: HubSourceInfo) {
    fetchSeqRef.current++;
    setRevalidating(false);
    setLoading(false);
    setInitError(null);
    setInitErrorCode(null);
    kitRef.current = nextKit;
    setKit(nextKit);
    setLoadError(null);
    setRemoteUpdateNotice(null);
    writeKitClientCache(sourceKeyRef.current, nextKit);
    onHubSourceRef.current?.(hubSource ?? toHubSource(nextKit));
  }

  async function initKitRepo(initOptions?: InitKitRepoOptions): Promise<boolean> {
    if (!enabledRef.current || !sourceKeyRef.current || initBusy) return false;
    setInitBusy(true);
    setInitError(null);
    setInitErrorCode(null);
    const payload: Partial<HubKitInitInput> = {};
    if (initOptions?.mode) payload.mode = initOptions.mode;
    if (initOptions?.locale) payload.locale = initOptions.locale;
    if (initOptions?.upstreamRepository) payload.upstreamRepository = initOptions.upstreamRepository;
    if (initOptions?.upstreamBranch) payload.upstreamBranch = initOptions.upstreamBranch;
    try {
      const res = await rpc(hubKitInitRpc, payload);
      if (!mountedRef.current) return false;
      const translate = tr();
      if (res?.ok) {
        applyPublishedKit(res.kit, res.hubSource);
        uiRef.current.toast?.show(translate("onboarding.initSuccess"));
        return true;
      }
      const msg = resolvePublishErrorMessage(res?.code, res?.message, translate, "init");
      setInitErrorCode(res?.code ?? null);
      setInitError(msg);
      uiRef.current.toast?.error(msg);
      return false;
    } catch (err) {
      if (!mountedRef.current) return false;
      const msg = localizeServerMessage(caughtMessage(err), "onboarding.initFailed", tr());
      setInitErrorCode(null);
      setInitError(msg);
      uiRef.current.toast?.error(msg);
      return false;
    } finally {
      if (mountedRef.current) setInitBusy(false);
    }
  }

  function applyRemoteUpdate() {
    if (!remoteUpdateNotice) return;
    commitCleanSnapshot(remoteUpdateNotice.data, true);
  }

  function dismissRemoteUpdate() {
    setRemoteUpdateNotice(null);
  }

  function resetForSourceChange() {
    fetchSeqRef.current++;
    lastLoadedKeyRef.current = "";
    kitRef.current = null;
    setKit(null);
    setLoadError(null);
    setRemoteUpdateNotice(null);
    setInitError(null);
    setInitErrorCode(null);
    setRevalidating(false);
  }

  const needsInit = Boolean(kit?.needsInit);
  const initKind = kit?.initKind ?? null;
  const writable = Boolean(kit?.writable && kit?.baseRevision && !needsInit);
  const isCheckingWritable = Boolean(kit && !writable && !needsInit && kit.writableStatus === "checking");

  return {
    kit,
    effectiveRevision: effectiveKitRevision(kit),
    profileOrigins: kit?.profileOrigins ?? {},
    extends: kit?.extends ?? null,
    upstream: kit?.upstream ?? null,
    disabledUpstreamProfiles: kit?.disabledUpstreamProfiles ?? [],
    disabledUpstreamSkills: kit?.disabledUpstreamSkills ?? [],
    readOnlyCode: kit?.readOnlyCode ?? null,
    loading,
    revalidating,
    loadError,
    remoteUpdateNotice,
    writable,
    isCheckingWritable,
    needsInit,
    initKind,
    initBusy,
    initError,
    initErrorCode,
    refreshKit,
    initKitRepo,
    applyPublishedKit,
    applyRemoteUpdate,
    dismissRemoteUpdate,
    resetForSourceChange,
  };
}
