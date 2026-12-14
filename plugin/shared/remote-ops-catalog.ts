import type { RemoteApi } from "./remote-api.ts";
import type {
  CatalogRefreshOutcome,
  InspectHostOptions,
  ProviderCatalogEntry,
  ModelCandidate,
  ModelThinkingOption,
  ProviderModeOption,
} from "./remote-ops-types.ts";
import { formatProviderLabel, normalizeOptionalModeId } from "./remote-ops-models.ts";

type ProviderFields = Record<string, unknown>;

function isRecord(value: unknown): value is ProviderFields {
  return value !== null && typeof value === "object";
}

function sanitizeProviderError(raw: unknown): string | null {
  const text = (raw instanceof Error ? raw.message : typeof raw === "string" ? raw : "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return null;
  if (/password|token|secret|private.?key|authorization|cookie|paseo:\/\/|bearer\s+/i.test(text)) {
    return "Provider unavailable";
  }
  return text.slice(0, 160);
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  if (!Number.isFinite(ms) || ms <= 0) return promise;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Error(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const cap = Math.max(1, Math.min(limit, items.length));
  const results = new Array<R>(items.length);
  let cursor = 0;
  const runWorker = async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx], idx);
    }
  };
  await Promise.all(Array.from({ length: cap }, () => runWorker()));
  return results;
}

function normalizeModelCandidate(model: unknown): ModelCandidate | null {
  if (!isRecord(model)) return null;
  if (model.isSelectable === false) return null;
  const id = typeof model.id === "string" ? model.id.trim() : "";
  if (!id) return null;

  const options = new Map<string, ModelThinkingOption>();
  let inferredDefaultThinking: string | null = null;
  const rawThinkingOptions = [
    ...(Array.isArray(model.thinkingOptions) ? model.thinkingOptions : []),
    ...(Array.isArray(model.thinkingOptionIds) ? model.thinkingOptionIds : []),
  ];
  for (const option of rawThinkingOptions) {
    const optId =
      typeof option === "string"
        ? option.trim()
        : typeof option?.id === "string"
          ? option.id.trim()
          : "";
    if (!optId) continue;
    const isDefault = typeof option === "object" && option?.isDefault === true;
    if (isDefault && !inferredDefaultThinking) inferredDefaultThinking = optId;
    if (!options.has(optId)) {
      const label =
        typeof option === "object" && typeof option?.label === "string" && option.label.trim()
          ? option.label.trim()
          : optId;
      options.set(optId, isDefault ? { id: optId, label, isDefault: true } : { id: optId, label });
    }
  }

  const out: ModelCandidate = {
    id,
    thinkingOptions: [...options.values()],
  };
  const rawLabel =
    typeof model.label === "string" && model.label.trim()
      ? model.label.trim()
      : typeof model.name === "string" && model.name.trim()
        ? model.name.trim()
        : undefined;
  if (rawLabel) out.label = rawLabel;
  if (typeof model.description === "string" && model.description.trim()) {
    out.description = model.description.trim().slice(0, 240);
  }
  if (model.isDefault === true) out.isDefault = true;
  const defaultThinking =
    typeof model.defaultThinkingOptionId === "string" && model.defaultThinkingOptionId.trim()
      ? model.defaultThinkingOptionId.trim()
      : inferredDefaultThinking;
  if (defaultThinking) out.defaultThinkingOptionId = defaultThinking;
  return out;
}

function normalizeModelList(rawModels: unknown): ModelCandidate[] {
  if (!Array.isArray(rawModels)) return [];
  const seen = new Set<string>();
  const out: ModelCandidate[] = [];
  for (const raw of rawModels) {
    const candidate = normalizeModelCandidate(raw);
    if (!candidate || seen.has(candidate.id)) continue;
    seen.add(candidate.id);
    out.push(candidate);
  }
  return out;
}

function normalizeModesList(rawModes: unknown): ProviderModeOption[] {
  if (!Array.isArray(rawModes)) return [];
  const seen = new Set<string>();
  const out: ProviderModeOption[] = [];
  for (const mode of rawModes) {
    const id =
      typeof mode === "string"
        ? mode.trim()
        : typeof mode?.id === "string"
          ? mode.id.trim()
          : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const label =
      typeof mode === "object" && typeof mode?.label === "string" && mode.label.trim()
        ? mode.label.trim()
        : id;
    const desc =
      typeof mode === "object" && typeof mode?.description === "string" && mode.description.trim()
        ? mode.description.trim().slice(0, 200)
        : undefined;
    out.push(desc ? { id, label, description: desc } : { id, label });
  }
  return out;
}

function normalizeProviderStatus(rawStatus: unknown, fallbackAvailable: boolean, hasError: boolean): ProviderCatalogEntry["status"] {
  if (rawStatus === "ready" || rawStatus === "available") return "ready";
  if (rawStatus === "loading") return "loading";
  if (rawStatus === "error") return "error";
  if (rawStatus === "unavailable") return "unavailable";
  if (hasError) return "error";
  return fallbackAvailable ? "ready" : "unavailable";
}

function sortProviders(entries: ProviderCatalogEntry[]): ProviderCatalogEntry[] {
  const rank = (entry: ProviderCatalogEntry): number => {
    if (entry.available && entry.modelCount > 0) return 0;
    if (entry.available) return 1;
    if (entry.status === "loading" && entry.enabled) return 2;
    if (entry.enabled && entry.status === "error") return 3;
    if (entry.enabled) return 4;
    return 5;
  };
  return [...entries].sort((a, b) => {
    const diff = rank(a) - rank(b);
    if (diff !== 0) return diff;
    return a.id.localeCompare(b.id);
  });
}

function normalizeFetchedAt(value: unknown): string | null | undefined {
  if (value === null) return null;
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

function fetchedAtField(value: unknown, fallback?: unknown) {
  const primary = normalizeFetchedAt(value);
  const fetchedAt = primary === undefined ? normalizeFetchedAt(fallback) : primary;
  return fetchedAt === undefined ? {} : { fetchedAt };
}

interface ProviderProbe {
  ok: boolean;
  models: ModelCandidate[];
  modes: ProviderModeOption[];
  error: string | null;
  fetchedAt?: string | null;
}

async function querySingleProviderModelsAndModes(
  api: RemoteApi,
  providerId: string,
  timeoutMs: number,
  fallbackModes: ProviderModeOption[],
): Promise<ProviderProbe> {
  const modesPromise =
    typeof api.providers.listModes === "function"
      ? withTimeout(
          Promise.resolve().then(() => api.providers.listModes!(providerId)),
          timeoutMs,
          `listModes(${providerId})`,
        )
      : Promise.resolve(null);
  const modelsPromise = withTimeout(
    Promise.resolve().then(() => api.providers.listModels(providerId)),
    timeoutMs,
    `listModels(${providerId})`,
  );
  const [modelsRes, modesRes] = await Promise.allSettled([modelsPromise, modesPromise]);

  let modes = fallbackModes;
  if (modesRes.status === "fulfilled" && isRecord(modesRes.value) && !modesRes.value.error) {
    const parsedModes = normalizeModesList(modesRes.value.modes);
    if (parsedModes.length > 0) modes = parsedModes;
  }

  if (modelsRes.status === "rejected") {
    return {
      ok: false,
      models: [],
      modes,
      error: sanitizeProviderError(modelsRes.reason) ?? "Provider model query failed",
    };
  }
  const value = modelsRes.value;
  if (!value || value.error) {
    return {
      ok: false,
      models: [],
      modes,
      ...fetchedAtField(value?.fetchedAt),
      error: sanitizeProviderError(value?.error) ?? "Provider unavailable",
    };
  }
  return {
    ok: true,
    ...fetchedAtField(value.fetchedAt),
    models: normalizeModelList(value.models),
    modes,
    error: null,
  };
}

function extractSnapshotEntries(payload: unknown): ProviderFields[] | null {
  if (!isRecord(payload)) return null;
  if (Array.isArray(payload.entries)) return payload.entries.filter(isRecord);
  if (Array.isArray(payload.providers)) return payload.providers.filter(isRecord);
  return null;
}

type DiscoveryLimits = Required<
  Pick<InspectHostOptions, "snapshotTimeoutMs" | "loadingWaitMs" | "perProviderTimeoutMs" | "concurrency">
> & { deadline?: number; shortRead?: boolean };

// Recompute for every RPC, including each new batch of provider probes. A zero
// timeout disables withTimeout, so never start a request on an expired budget.
function boundedMs(ms: number, deadline?: number): number {
  if (deadline === undefined) return ms;
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw Error("Provider discovery timed out");
  return Math.min(remaining, Number.isFinite(ms) && ms > 0 ? ms : remaining);
}

async function snapshotCatalog(
  api: RemoteApi,
  neededProviders: ReadonlySet<string>,
  limits: DiscoveryLimits,
) {
  const { snapshotTimeoutMs, loadingWaitMs, deadline } = limits;
  const initialTimeout = boundedMs(snapshotTimeoutMs, deadline);
  const initialSnap = await withTimeout(
    Promise.resolve().then(() => api.providers.snapshot!()),
    initialTimeout,
    "providers.snapshot",
  );
  let rawEntries = extractSnapshotEntries(initialSnap);
  if (!rawEntries) return null;
  const hasLoading = (list: ProviderFields[]) =>
    list.some((e) => e && e.enabled !== false && e.status === "loading");
  let usedWaitForReady = false;
  if (!limits.shortRead && hasLoading(rawEntries) && typeof api.providers.waitForReady === "function") {
    usedWaitForReady = true;
    try {
      const waitMs = loadingWaitMs === 0 ? 0 : boundedMs(loadingWaitMs, deadline);
      const waitTimeout = boundedMs(waitMs + 500, deadline);
      const readySnap = await withTimeout(
        Promise.resolve().then(() => api.providers.waitForReady!({ timeoutMs: waitMs })),
        waitTimeout,
        "providers.waitForReady",
      );
      const readyEntries = extractSnapshotEntries(readySnap);
      if (readyEntries) rawEntries = readyEntries;
    } catch {
      // Harvest any providers that finished warming up during the wait window.
      const retryTimeout = boundedMs(Math.min(3_000, snapshotTimeoutMs), deadline);
      const refreshed = await withTimeout(
        Promise.resolve().then(() => api.providers.snapshot!()),
        retryTimeout,
        "providers.snapshot(refresh)",
      ).catch(() => null);
      const refreshedEntries = extractSnapshotEntries(refreshed);
      if (refreshedEntries) rawEntries = refreshedEntries;
    }
  }
  return catalogFromEntries(api, rawEntries, neededProviders, usedWaitForReady, limits);
}

function needsProbe(raw: ProviderFields, probeLoading: boolean, refreshing: boolean): boolean {
  if (raw.enabled === false) return false;
  const status = normalizeProviderStatus(raw.status, false, Boolean(raw.error));
  if (status === "loading") return probeLoading;
  if (refreshing && raw.error) return false;
  return status === "ready" && !Array.isArray(raw.models);
}

// A probe can resolve a warming provider, but an empty list or timed-out
// query during refresh does not establish that the provider is ready.
function stillWarming(raw: ProviderFields, probe: ProviderProbe): boolean {
  return raw.status === "loading" && (probe.ok ? probe.models.length === 0 : timedOut(probe.error));
}

async function catalogFromEntries(
  api: RemoteApi,
  rawEntries: ProviderFields[],
  neededProviders: ReadonlySet<string>,
  usedWaitForReady: boolean,
  { concurrency, perProviderTimeoutMs, deadline }: DiscoveryLimits,
) {
  const deduped = new Map<string, ProviderFields>();
  for (const entry of rawEntries) {
    const pid = typeof entry?.provider === "string" ? entry.provider.trim() : "";
    if (pid && !deduped.has(pid)) deduped.set(pid, entry);
  }

  const entriesToQuery: Array<{ pid: string; raw: ProviderFields }> = [];
  for (const [pid, raw] of deduped.entries()) {
    if (needsProbe(raw, !usedWaitForReady || neededProviders.has(pid), deadline !== undefined)) {
      entriesToQuery.push({ pid, raw });
    }
  }

  const probedMap = new Map<string, ProviderProbe>();
  if (entriesToQuery.length > 0) {
    const probedResults = await runWithConcurrency(entriesToQuery, concurrency, async ({ pid, raw }) => {
      const fallbackModes = normalizeModesList(raw.modes);
      const res = await querySingleProviderModelsAndModes(
        api,
        pid,
        boundedMs(Math.min(perProviderTimeoutMs, 6_000), deadline),
        fallbackModes,
      );
      if (deadline !== undefined && stillWarming(raw, res)) return { pid, res: undefined };
      return { pid, res };
    });
    for (const item of probedResults) {
      if (item.res) probedMap.set(item.pid, item.res);
    }
  }

  const catalog: Record<string, ModelCandidate[]> = {};
  const providers: ProviderCatalogEntry[] = [];
  for (const [pid, raw] of deduped.entries()) {
    const enabled = raw.enabled !== false;
    const baseModes = normalizeModesList(raw.modes);
    const defaultModeId = normalizeOptionalModeId(raw.defaultModeId ?? raw.defaultMode);
    const label = formatProviderLabel(pid, raw.label);
    const source =
      raw.source === "builtin" || raw.source === "custom" ? raw.source : undefined;
    const probed = probedMap.get(pid);

    let status = normalizeProviderStatus(raw.status, false, Boolean(raw.error));
    let modes = baseModes;
    let models: ModelCandidate[] = [];
    let error = sanitizeProviderError(raw.error);

    if (!enabled) {
      status = status === "error" ? "error" : "unavailable";
    } else if (probed) {
      modes = probed.modes;
      if (probed.ok) {
        status = "ready";
        models = probed.models;
        error = null;
      } else {
        status = "error";
        models = [];
        error = probed.error;
      }
    } else if (status === "ready") {
      models = normalizeModelList(raw.models);
    }

    const isAvailable = enabled && status === "ready";
    if (isAvailable) {
      catalog[pid] = models;
    }
    providers.push({
      id: pid,
      ...fetchedAtField(probed?.fetchedAt, raw.fetchedAt),
      label,
      available: isAvailable,
      status,
      enabled,
      ...(source ? { source } : {}),
      defaultModeId,
      modes,
      modelCount: isAvailable ? models.length : 0,
      ...(error ? { error } : {}),
    });
  }
  return { catalog, providers: sortProviders(providers) };
}

async function fallbackCatalog(api: RemoteApi, limits: DiscoveryLimits) {
  const { concurrency, perProviderTimeoutMs, deadline } = limits;
  const snapshotTimeoutMs = boundedMs(limits.snapshotTimeoutMs, deadline);
  const availability = await withTimeout(
    Promise.resolve().then(() => api.providers.listAvailable()),
    snapshotTimeoutMs,
    "providers.listAvailable",
  );
  if (availability?.error) throw Error("Provider discovery failed");

  const deduped = new Map<string, ProviderFields>();
  for (const p of availability?.providers ?? []) {
    if (!isRecord(p)) continue;
    const pid = typeof p?.provider === "string" ? p.provider.trim() : "";
    if (pid && !deduped.has(pid)) deduped.set(pid, p);
  }

  const catalog: Record<string, ModelCandidate[]> = {};
  const providers: ProviderCatalogEntry[] = [];
  const availableItems: Array<{ pid: string; raw: ProviderFields }> = [];

  for (const [pid, raw] of deduped.entries()) {
    const enabled = raw.enabled !== false && String(raw.enabled ?? "").toLowerCase() !== "disabled";
    if (raw.available && enabled) {
      availableItems.push({ pid, raw });
    } else {
      const error = sanitizeProviderError(raw.error ?? raw.reason);
      const status = normalizeProviderStatus(raw.status, false, Boolean(error));
      providers.push({
        id: pid,
        ...fetchedAtField(raw.fetchedAt),
        label: formatProviderLabel(pid, raw.label ?? raw.displayName),
        available: false,
        status,
        enabled,
        ...(raw.source === "builtin" || raw.source === "custom" ? { source: raw.source } : {}),
        defaultModeId: normalizeOptionalModeId(raw.defaultModeId ?? raw.defaultMode),
        modes: normalizeModesList(raw.modes),
        modelCount: 0,
        ...(error ? { error } : {}),
      });
    }
  }

  const queried = await runWithConcurrency(availableItems, concurrency, async ({ pid, raw }) => {
    const fallbackModes = normalizeModesList(raw.modes);
    const timeoutMs = boundedMs(perProviderTimeoutMs, deadline);
    const res = await querySingleProviderModelsAndModes(api, pid, timeoutMs, fallbackModes);
    return { pid, raw, res };
  });

  for (const { pid, raw, res } of queried) {
    const label = formatProviderLabel(pid, raw.label ?? raw.displayName);
    const defaultModeId = normalizeOptionalModeId(raw.defaultModeId ?? raw.defaultMode);
    const source = raw.source === "builtin" || raw.source === "custom" ? raw.source : undefined;
    if (res.ok) catalog[pid] = res.models;
    providers.push({
      id: pid,
      ...fetchedAtField(res.fetchedAt, raw.fetchedAt),
      label,
      available: res.ok,
      status: res.ok ? "ready" : "error",
      enabled: true,
      ...(source ? { source } : {}),
      defaultModeId,
      modes: res.modes,
      modelCount: res.models.length,
      ...(res.error ? { error: res.error } : {}),
    });
  }

  return { catalog, providers: sortProviders(providers) };
}

type CatalogResult = NonNullable<InspectHostOptions["cachedCatalog"]> & {
  refreshOutcome?: CatalogRefreshOutcome;
};

async function discoverCatalogWithLimits(
  api: RemoteApi,
  neededProviders: ReadonlySet<string>,
  limits: DiscoveryLimits,
): Promise<CatalogResult> {
  if (api.providers.snapshot) {
    try {
      const snapshot = await snapshotCatalog(api, neededProviders, limits);
      if (snapshot) return snapshot;
    } catch (error) {
      if (limits.shortRead) throw error;
      // Older daemons may expose snapshot without implementing it.
    }
    if (limits.shortRead) return { catalog: {}, providers: [] };
  }
  return fallbackCatalog(api, limits);
}

export function normalizeRefreshProviders(providers?: string[]): string[] {
  return [...new Set(providers?.map((id) => id.trim()).filter(Boolean))];
}

function errorMessage(error: unknown): string {
  return isRecord(error) && typeof error.message === "string" ? error.message : String(error);
}

function timedOut(error: unknown): boolean {
  return /timed out/i.test(errorMessage(error));
}

function unsupportedRefresh(error: unknown): boolean {
  const code = isRecord(error) ? error.code : undefined;
  if (code === -32601 || code === "METHOD_NOT_FOUND") return true;
  const message = errorMessage(error).trim();
  // Only a missing refresh method allows falling back to a snapshot. The
  // provider or its CLI can independently report an unsupported operation.
  return /\b(?:unknown|unsupported|not supported|not implemented)[:\s]+(?:rpc|method|providers\.refresh)\b/i.test(message) ||
    /(?:\brpc(?: method)?|\bproviders\.refresh|^method)\b["']?(?: is|:)?\s+(?:unsupported|not supported|not implemented)\b/i.test(message) ||
    /\b(?:rpc|method|providers\.refresh)\b.*(?:not found|unavailable|not available|not a function)/i.test(message);
}

async function invokeProviderRefresh(
  api: RemoteApi,
  providers: string[],
  timeoutMs: number,
): Promise<CatalogRefreshOutcome> {
  if (typeof api.providers.refresh !== "function") return "snapshot_only";
  try {
    const result = await withTimeout(
      Promise.resolve().then(() => api.providers.refresh!({ providers })),
      timeoutMs,
      "providers.refresh",
    );
    return isRecord(result) && result.acknowledged === false ? "snapshot_only" : "refreshed";
  } catch (error) {
    if (timedOut(error)) return "timeout";
    return unsupportedRefresh(error) ? "snapshot_only" : "provider_error";
  }
}

function classifyRefreshedOutcome(ids: string[], providers: ProviderCatalogEntry[]): CatalogRefreshOutcome {
  let outcome: CatalogRefreshOutcome = "refreshed";
  for (const id of ids) {
    const entry = providers.find((provider) => provider.id === id);
    if (!entry) {
      outcome = "provider_error";
      continue;
    }
    // Disabled providers may retain an error or a reason from the daemon.
    if (entry.enabled === false) continue;
    if (entry.status === "loading") return "timeout";
    if (entry.status === "error" || entry.error) outcome = "provider_error";
  }
  return outcome;
}

export async function discoverProvidersAndCatalog(
  api: RemoteApi,
  neededProviders: ReadonlySet<string>,
  options: InspectHostOptions = {},
): Promise<CatalogResult> {
  const ids = normalizeRefreshProviders(options.refreshProviders);
  const limits: DiscoveryLimits = {
    snapshotTimeoutMs: options.snapshotTimeoutMs ?? 10_000,
    loadingWaitMs: options.loadingWaitMs ?? 4_000,
    perProviderTimeoutMs: options.perProviderTimeoutMs ?? 8_000,
    concurrency: options.concurrency ?? 4,
  };
  if (!ids.length) {
    return options.cachedCatalog ?? discoverCatalogWithLimits(api, neededProviders, limits);
  }

  const totalBudgetMs = 22_000;
  const deadline = Date.now() + totalBudgetMs;
  const refreshTimeoutMs = Math.min(options.refreshTimeoutMs ?? 12_000, totalBudgetMs - 4_000);
  const outcome = await invokeProviderRefresh(api, ids, Math.max(1, refreshTimeoutMs) || 1);
  const shortRead = outcome === "timeout" || outcome === "provider_error";
  const remainingMs = Math.max(1_000, deadline - Date.now());
  const readLimit = shortRead ? Math.min(1_500, remainingMs) : remainingMs;
  const needed = new Set([...neededProviders, ...ids]);
  try {
    const result = await discoverCatalogWithLimits(api, needed, {
      ...limits,
      deadline,
      shortRead,
      snapshotTimeoutMs: Math.min(limits.snapshotTimeoutMs, readLimit),
      loadingWaitMs: shortRead ? 0 : Math.min(limits.loadingWaitMs, remainingMs),
      perProviderTimeoutMs: shortRead ? readLimit : Math.min(limits.perProviderTimeoutMs, remainingMs),
    });
    const refreshOutcome = outcome === "refreshed" ? classifyRefreshedOutcome(ids, result.providers) : outcome;
    return { ...result, refreshOutcome };
  } catch (error) {
    const refreshOutcome = shortRead ? outcome : timedOut(error) ? "timeout" : "provider_error";
    return { catalog: {}, providers: [], refreshOutcome };
  }
}
