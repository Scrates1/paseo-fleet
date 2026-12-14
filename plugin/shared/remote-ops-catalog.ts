import type { RemoteApi } from "./remote-api.ts";
import type { InspectHostOptions, ProviderCatalogEntry, ModelCandidate, ModelThinkingOption, ProviderModeOption } from "./remote-ops-types.ts";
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

async function querySingleProviderModelsAndModes(
  api: RemoteApi,
  providerId: string,
  timeoutMs: number,
  fallbackModes: ProviderModeOption[],
): Promise<{ ok: boolean; models: ModelCandidate[]; modes: ProviderModeOption[]; error: string | null }> {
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
      error: sanitizeProviderError(value?.error) ?? "Provider unavailable",
    };
  }
  return {
    ok: true,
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

type SnapshotDiscoveryLimits = Required<
  Pick<InspectHostOptions, "snapshotTimeoutMs" | "loadingWaitMs" | "perProviderTimeoutMs" | "concurrency">
>;

async function snapshotCatalog(
  api: RemoteApi,
  neededProviders: ReadonlySet<string>,
  { snapshotTimeoutMs, loadingWaitMs, perProviderTimeoutMs, concurrency }: SnapshotDiscoveryLimits,
) {
  const initialSnap = await withTimeout(
    Promise.resolve().then(() => api.providers.snapshot!()),
    snapshotTimeoutMs,
    "providers.snapshot",
  );
  let rawEntries = extractSnapshotEntries(initialSnap);
  if (!rawEntries) return null;
  const hasLoading = (list: ProviderFields[]) =>
    list.some((e) => e && e.enabled !== false && e.status === "loading");
  let usedWaitForReady = false;
  if (hasLoading(rawEntries) && typeof api.providers.waitForReady === "function") {
    usedWaitForReady = true;
    try {
      const readySnap = await withTimeout(
        Promise.resolve().then(() => api.providers.waitForReady!({ timeoutMs: loadingWaitMs })),
        loadingWaitMs + 500,
        "providers.waitForReady",
      );
      const readyEntries = extractSnapshotEntries(readySnap);
      if (readyEntries) rawEntries = readyEntries;
    } catch {
      // Harvest any providers that finished warming up during the wait window.
      const refreshed = await withTimeout(
        Promise.resolve().then(() => api.providers.snapshot!()),
        Math.min(3_000, snapshotTimeoutMs),
        "providers.snapshot(refresh)",
      ).catch(() => null);
      const refreshedEntries = extractSnapshotEntries(refreshed);
      if (refreshedEntries) rawEntries = refreshedEntries;
    }
  }
  return catalogFromEntries(api, rawEntries, neededProviders, usedWaitForReady, { concurrency, perProviderTimeoutMs });
}

async function catalogFromEntries(
  api: RemoteApi,
  rawEntries: ProviderFields[],
  neededProviders: ReadonlySet<string>,
  usedWaitForReady: boolean,
  { concurrency, perProviderTimeoutMs }: Pick<SnapshotDiscoveryLimits, "concurrency" | "perProviderTimeoutMs">,
) {
  const deduped = new Map<string, ProviderFields>();
  for (const entry of rawEntries) {
    const pid = typeof entry?.provider === "string" ? entry.provider.trim() : "";
    if (pid && !deduped.has(pid)) deduped.set(pid, entry);
  }

  const entriesToQuery: Array<{ pid: string; raw: ProviderFields }> = [];
  for (const [pid, raw] of deduped.entries()) {
    const enabled = raw.enabled !== false;
    if (!enabled) continue;
    const status = normalizeProviderStatus(raw.status, false, Boolean(raw.error));
    const missingModelsOnReady = status === "ready" && !Array.isArray(raw.models);
    const stillLoadingToProbe =
      status === "loading" && (!usedWaitForReady || neededProviders.has(pid));
    if (missingModelsOnReady || stillLoadingToProbe) {
      entriesToQuery.push({ pid, raw });
    }
  }

  const probedMap = new Map<
    string,
    { ok: boolean; models: ModelCandidate[]; modes: ProviderModeOption[]; error: string | null }
  >();
  if (entriesToQuery.length > 0) {
    const probedResults = await runWithConcurrency(entriesToQuery, concurrency, async ({ pid, raw }) => {
      const fallbackModes = normalizeModesList(raw.modes);
      const res = await querySingleProviderModelsAndModes(
        api,
        pid,
        Math.min(perProviderTimeoutMs, 6_000),
        fallbackModes,
      );
      return { pid, res };
    });
    for (const item of probedResults) {
      probedMap.set(item.pid, item.res);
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

export async function discoverProvidersAndCatalog(
  api: RemoteApi,
  neededProviders: ReadonlySet<string>,
  options?: InspectHostOptions,
): Promise<{ catalog: Record<string, ModelCandidate[]>; providers: ProviderCatalogEntry[] }> {
  if (options?.cachedCatalog) {
    return options.cachedCatalog;
  }
  const snapshotTimeoutMs = options?.snapshotTimeoutMs ?? 10_000;
  const loadingWaitMs = options?.loadingWaitMs ?? 4_000;
  const perProviderTimeoutMs = options?.perProviderTimeoutMs ?? 8_000;
  const concurrency = options?.concurrency ?? 4;

  if (api.providers.snapshot) {
    try {
      const snapshot = await snapshotCatalog(api, neededProviders, {
        snapshotTimeoutMs, loadingWaitMs, perProviderTimeoutMs, concurrency,
      });
      if (snapshot) return snapshot;
    } catch {
      // Older daemons may expose snapshot without implementing it.
    }
  }
  // Path B: Fallback to listAvailable() + concurrent listModels()/listModes() across ALL available providers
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
    const res = await querySingleProviderModelsAndModes(api, pid, perProviderTimeoutMs, fallbackModes);
    return { pid, raw, res };
  });

  for (const { pid, raw, res } of queried) {
    const label = formatProviderLabel(pid, raw.label ?? raw.displayName);
    const defaultModeId = normalizeOptionalModeId(raw.defaultModeId ?? raw.defaultMode);
    const source = raw.source === "builtin" || raw.source === "custom" ? raw.source : undefined;
    if (res.ok) {
      catalog[pid] = res.models;
      providers.push({
        id: pid,
        label,
        available: true,
        status: "ready",
        enabled: true,
        ...(source ? { source } : {}),
        defaultModeId,
        modes: res.modes,
        modelCount: res.models.length,
      });
    } else {
      providers.push({
        id: pid,
        label,
        available: false,
        status: "error",
        enabled: true,
        ...(source ? { source } : {}),
        defaultModeId,
        modes: res.modes,
        modelCount: 0,
        ...(res.error ? { error: res.error } : {}),
      });
    }
  }

  return { catalog, providers: sortProviders(providers) };
}
