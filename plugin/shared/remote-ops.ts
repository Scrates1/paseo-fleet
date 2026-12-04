import type { z } from "zod";
import {
  assertSafeAnchor,
  buildRemotePushLauncher,
  decodeFramedJson,
  encodePushFrames,
} from "./frame-codec.ts";
import { DEFAULT_SHARED_PROFILES, ROLE_FALLBACK_MODELS } from "./manifest.ts";
import * as c from "./contracts.ts";

export interface RemoteApi {
  config: { get(): Promise<{ config: any }> };
  providers: {
    snapshot?: (options?: { cwd?: string; requestId?: string }) => Promise<any>;
    waitForReady?: (options?: { cwd?: string; timeoutMs?: number; requestId?: string }) => Promise<any>;
    listAvailable(options?: any): Promise<any>;
    listModels(provider: any, options?: any): Promise<any>;
    listModes?: (provider: any, options?: any) => Promise<any>;
  };
  workspaces: {
    list(): Promise<{ entries: any[] }>;
    create(input: any): Promise<any>;
    open(path: string): Promise<any>;
  };
  projects: { list(): Promise<{ projects: any[] }> };
  terminals: { create(input: any): Promise<any> };
}

export type Rpc = <I extends z.ZodTypeAny = z.ZodTypeAny, O extends z.ZodTypeAny = z.ZodTypeAny>(
  contract: { name: string; input?: I; output?: O },
  input: any,
) => Promise<any>;

export interface AutoModelMatch {
  provider: string;
  model: string;
  thinkingOptionId: string | null;
  modeId?: string | null;
  [key: string]: unknown;
}

export interface SuggestedModelMatch {
  provider: string;
  model: string;
  modeId?: string;
  thinkingOptionId?: string | null;
  [key: string]: unknown;
}

export interface RoleInspection {
  id: string;
  name: string;
  expectedProvider: string;
  expectedModel: string;
  expectedThinking: string | null;
  expectedModeId?: string | null;
  installed: boolean;
  actualProvider: string | null;
  actualModel: string | null;
  actualThinking: string | null;
  actualModeId?: string | null;
  state: "synced" | "adapted" | "drifted" | "missing" | "blocked";
  defaultAvailable: boolean;
  autoMatch?: AutoModelMatch | null;
  suggestedMatch?: SuggestedModelMatch | null;
  [key: string]: unknown;
}

export interface ModelThinkingOption {
  id: string;
  label: string;
  isDefault?: boolean;
  [key: string]: unknown;
}

export interface ModelCandidate {
  id: string;
  label?: string;
  description?: string;
  isDefault?: boolean;
  defaultThinkingOptionId?: string | null;
  thinkingOptions: ModelThinkingOption[];
  [key: string]: unknown;
}

export interface ProviderModeOption {
  id: string;
  label: string;
  description?: string;
  [key: string]: unknown;
}

export interface ProviderCatalogEntry {
  id: string;
  label: string;
  available: boolean;
  status: "ready" | "loading" | "error" | "unavailable";
  enabled: boolean;
  source?: "builtin" | "custom";
  defaultModeId: string | null;
  modes: ProviderModeOption[];
  modelCount: number;
  error?: string | null;
  [key: string]: unknown;
}

export interface ModelBlocker {
  code: "MODEL_OVERRIDE_REQUIRED";
  profileId: string;
  profileName: string;
  provider: string;
  candidates: ModelCandidate[];
  autoMatch: AutoModelMatch | null;
  suggestedMatch?: SuggestedModelMatch | null;
  [key: string]: unknown;
}

export interface HostInspectionResult {
  paseoHome?: string;
  installedDigest?: string;
  skillMounted: boolean;
  mcpEnabled: boolean;
  roleStatuses: RoleInspection[];
  detectedOverrides: Record<string, AutoModelMatch>;
  autoMatchedOverrides: Record<string, AutoModelMatch>;
  blockers: ModelBlocker[];
  catalog: Record<string, ModelCandidate[]>;
  providers: ProviderCatalogEntry[];
}

export interface InspectHostOptions {
  snapshotTimeoutMs?: number;
  loadingWaitMs?: number;
  perProviderTimeoutMs?: number;
  concurrency?: number;
}

export const KNOWN_PROVIDER_LABELS: Readonly<Record<string, string>> = {
  claude: "Claude",
  codex: "Codex",
  antigravity: "Antigravity",
  copilot: "Copilot",
  opencode: "OpenCode",
  pi: "Pi",
  omp: "Oh My Pi",
  muse: "Muse Code",
};

export function formatProviderLabel(providerId: string, explicitLabel?: string | null): string {
  const clean = typeof explicitLabel === "string" ? explicitLabel.trim() : "";
  if (clean && clean !== providerId) return clean;
  return KNOWN_PROVIDER_LABELS[providerId] ?? (clean || providerId);
}

export function resolveModeIdForProvider(
  preferredModeId: string | null | undefined,
  providerMeta:
    | { defaultModeId?: string | null; modes?: readonly ProviderModeOption[] }
    | undefined,
): string | null {
  const preferred =
    typeof preferredModeId === "string" && preferredModeId.trim() ? preferredModeId.trim() : null;
  const modes = providerMeta?.modes ?? [];
  if (modes.length > 0) {
    if (preferred && modes.some((m) => m.id === preferred)) return preferred;
    if (providerMeta?.defaultModeId && modes.some((m) => m.id === providerMeta.defaultModeId)) {
      return providerMeta.defaultModeId;
    }
    return modes[0].id;
  }
  const fallbackDefault =
    typeof providerMeta?.defaultModeId === "string" && providerMeta.defaultModeId.trim()
      ? providerMeta.defaultModeId.trim()
      : null;
  return fallbackDefault;
}

function normalizeOptionalModeId(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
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

function normalizeModelCandidate(model: any): ModelCandidate | null {
  if (!model || typeof model !== "object") return null;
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

export function inferModelFamily(modelId: string): string {
  const hay = String(modelId ?? "").toLowerCase();
  if (/(?:^|[^a-z0-9])claude(?:$|[^a-z0-9])|claude[-_]|opus|sonnet|haiku/.test(hay)) return "claude";
  if (/(?:^|[^a-z0-9])gemini(?:$|[^a-z0-9])|gemini[-_]/.test(hay)) return "gemini";
  if (/(?:^|[^a-z0-9])gpt(?:$|[^a-z0-9])|gpt[-_]|codex|(?:^|[^a-z0-9])o[134](?=$|[^a-z0-9])/.test(hay)) return "gpt";
  if (/deepseek/.test(hay)) return "deepseek";
  if (/qwen/.test(hay)) return "qwen";
  return "other";
}

function inferModelTier(modelId: string): string | null {
  const hay = String(modelId ?? "").toLowerCase();
  if (/opus/.test(hay)) return "opus";
  if (/sonnet/.test(hay)) return "sonnet";
  if (/haiku/.test(hay)) return "haiku";
  if (/flash/.test(hay)) return "flash";
  if (/(?:^|[^a-z0-9])pro(?:$|[^a-z0-9])/.test(hay)) return "pro";
  if (/(?:^|[^a-z0-9])mini(?:$|[^a-z0-9])/.test(hay)) return "mini";
  return null;
}

function pickAutoModel(
  profile: any,
  candidates: ModelCandidate[],
  providerMeta?: ProviderCatalogEntry,
): AutoModelMatch | null {
  if (!candidates.length) return null;
  const wantThinking = profile.thinkingOptionId ?? null;
  const supportsThinking = (m: ModelCandidate) =>
    Boolean(wantThinking && (m.thinkingOptions ?? []).some((t) => t.id === wantThinking));

  // 1. Exact profile.model
  let chosen: ModelCandidate | null = candidates.find((m) => m.id === profile.model) ?? null;

  // 2. Explicit profile.fallbackModels + ROLE_FALLBACK_MODELS[profile.id]
  if (!chosen) {
    const fallbackList: readonly string[] = [
      ...(Array.isArray(profile.fallbackModels) ? profile.fallbackModels : []),
      ...(ROLE_FALLBACK_MODELS[profile.id] ?? []),
    ];
    const seen = new Set<string>();
    const fallbacks: ModelCandidate[] = [];
    for (const preferredId of fallbackList) {
      const hit = candidates.find((m) => m.id === preferredId);
      if (hit && !seen.has(hit.id)) {
        seen.add(hit.id);
        fallbacks.push(hit);
      }
    }
    if (fallbacks.length > 0) {
      chosen = (wantThinking ? fallbacks.find(supportsThinking) : null) ?? fallbacks[0];
    }
  }

  // 3. Same model family (prefer tier match + isDefault + thinking support)
  if (!chosen) {
    const targetFamily = inferModelFamily(profile.model);
    if (targetFamily !== "other") {
      const targetTier = inferModelTier(profile.model);
      let bestScore = -1;
      for (const m of candidates) {
        if (inferModelFamily(m.id) !== targetFamily) continue;
        const score =
          (inferModelTier(m.id) === targetTier ? 4 : 0) +
          (m.isDefault ? 2 : 0) +
          (supportsThinking(m) ? 1 : 0);
        if (score > bestScore) {
          bestScore = score;
          chosen = m;
        }
      }
    }
  }

  // 4. Provider's isDefault model
  if (!chosen) {
    const defaults = candidates.filter((m) => m.isDefault);
    if (defaults.length > 0) {
      chosen = (wantThinking ? defaults.find(supportsThinking) : null) ?? defaults[0];
    }
  }

  // 5. Remaining candidates in catalog order
  if (!chosen) {
    chosen = (wantThinking ? candidates.find(supportsThinking) : null) ?? candidates[0] ?? null;
  }

  if (!chosen) return null;
  const supportsWanted = supportsThinking(chosen);
  const expMode = normalizeOptionalModeId(profile.modeId);
  const providerModes = providerMeta?.modes ?? [];
  const modeIncompatible = Boolean(
    expMode && providerModes.length > 0 && !providerModes.some((m) => m.id === expMode),
  );
  return {
    provider: profile.provider,
    model: chosen.id,
    thinkingOptionId: supportsWanted ? wantThinking : null,
    ...(modeIncompatible ? { modeId: resolveModeIdForProvider(expMode, providerMeta) } : {}),
  };
}

function pickSuggestedModel(
  profile: any,
  catalog: Record<string, ModelCandidate[]>,
  providers: readonly ProviderCatalogEntry[],
  providerMetaById: ReadonlyMap<string, ProviderCatalogEntry>,
): SuggestedModelMatch | null {
  const otherProviders: Array<{ id: string; models: ModelCandidate[] }> = [];
  const seen = new Set<string>();
  for (const p of providers) {
    if (p.id === profile.provider || seen.has(p.id)) continue;
    const models = catalog[p.id];
    if (models && models.length > 0) {
      seen.add(p.id);
      otherProviders.push({ id: p.id, models });
    }
  }
  for (const pid of Object.keys(catalog).sort()) {
    if (pid === profile.provider || seen.has(pid)) continue;
    const models = catalog[pid];
    if (models && models.length > 0) {
      seen.add(pid);
      otherProviders.push({ id: pid, models });
    }
  }
  if (otherProviders.length === 0) return null;

  const targetFamily = inferModelFamily(profile.model);
  const targetTier = inferModelTier(profile.model);
  const wantThinking = profile.thinkingOptionId ?? null;
  const supportsThinking = (m: ModelCandidate) =>
    Boolean(wantThinking && (m.thinkingOptions ?? []).some((t) => t.id === wantThinking));

  let chosenProvider: string | null = null;
  let chosenModel: ModelCandidate | null = null;

  if (targetFamily !== "other") {
    let bestScore = -1;
    for (const entry of otherProviders) {
      for (const m of entry.models) {
        if (inferModelFamily(m.id) !== targetFamily) continue;
        const score =
          (inferModelTier(m.id) === targetTier ? 4 : 0) +
          (m.isDefault ? 2 : 0) +
          (supportsThinking(m) ? 1 : 0);
        if (score > bestScore) {
          bestScore = score;
          chosenProvider = entry.id;
          chosenModel = m;
        }
      }
    }
  }

  if (!chosenProvider || !chosenModel) {
    const first = otherProviders[0];
    chosenProvider = first.id;
    const defaults = first.models.filter((m) => m.isDefault);
    chosenModel =
      (defaults.length > 0
        ? (wantThinking ? defaults.find(supportsThinking) : null) ?? defaults[0]
        : null) ??
      (wantThinking ? first.models.find(supportsThinking) : null) ??
      first.models[0];
  }

  const resolvedMode = resolveModeIdForProvider(
    normalizeOptionalModeId(profile.modeId),
    providerMetaById.get(chosenProvider),
  );
  const resolvedThinking = supportsThinking(chosenModel)
    ? wantThinking
    : (chosenModel.defaultThinkingOptionId ?? null);

  return {
    provider: chosenProvider,
    model: chosenModel.id,
    ...(resolvedMode ? { modeId: resolvedMode } : {}),
    thinkingOptionId: resolvedThinking,
  };
}

const PROMPT_START = "<!-- paseo-shared:start -->";
const PROMPT_END = "<!-- paseo-shared:end -->";

function extractManagedPromptBlock(prompt: string): string | null {
  const firstStart = prompt.indexOf(PROMPT_START);
  const firstEnd = prompt.indexOf(PROMPT_END);
  if (firstStart < 0 || firstEnd < 0 || firstStart >= firstEnd) return null;
  if (prompt.indexOf(PROMPT_START, firstStart + PROMPT_START.length) >= 0) return null;
  if (prompt.indexOf(PROMPT_END, firstEnd + PROMPT_END.length) >= 0) return null;
  return prompt.slice(firstStart + PROMPT_START.length, firstEnd);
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
          Promise.resolve().then(() => api.providers.listModes!(providerId as any)),
          timeoutMs,
          `listModes(${providerId})`,
        )
      : Promise.resolve(null);
  const modelsPromise = withTimeout(
    Promise.resolve().then(() => api.providers.listModels(providerId as any)),
    timeoutMs,
    `listModels(${providerId})`,
  );
  const [modelsRes, modesRes] = await Promise.allSettled([modelsPromise, modesPromise]);

  let modes = fallbackModes;
  if (modesRes.status === "fulfilled" && modesRes.value && !modesRes.value.error) {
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

function extractSnapshotEntries(payload: any): any[] | null {
  if (!payload || typeof payload !== "object") return null;
  if (Array.isArray(payload.entries)) return payload.entries;
  if (Array.isArray(payload.providers)) return payload.providers;
  return null;
}

async function discoverProvidersAndCatalog(
  api: RemoteApi,
  neededProviders: ReadonlySet<string>,
  options?: InspectHostOptions,
): Promise<{ catalog: Record<string, ModelCandidate[]>; providers: ProviderCatalogEntry[] }> {
  const snapshotTimeoutMs = options?.snapshotTimeoutMs ?? 10_000;
  const loadingWaitMs = options?.loadingWaitMs ?? 4_000;
  const perProviderTimeoutMs = options?.perProviderTimeoutMs ?? 8_000;
  const concurrency = options?.concurrency ?? 4;

  // Path A: Prefer single-RPC providers.snapshot() when supported
  if (typeof api.providers.snapshot === "function") {
    try {
      const initialSnap = await withTimeout(
        Promise.resolve().then(() => api.providers.snapshot!()),
        snapshotTimeoutMs,
        "providers.snapshot",
      );
      let rawEntries = extractSnapshotEntries(initialSnap);
      if (rawEntries) {
        const hasLoading = (list: any[]) =>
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

        const deduped = new Map<string, any>();
        for (const entry of rawEntries) {
          const pid = typeof entry?.provider === "string" ? entry.provider.trim() : "";
          if (pid && !deduped.has(pid)) deduped.set(pid, entry);
        }

        const entriesToQuery: Array<{ pid: string; raw: any }> = [];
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
    } catch {
      // Fall back to Path B (listAvailable + listModels + listModes) on snapshot failure.
    }
  }

  // Path B: Fallback to listAvailable() + concurrent listModels()/listModes() across ALL available providers
  const availability = await withTimeout(
    Promise.resolve().then(() => api.providers.listAvailable()),
    snapshotTimeoutMs,
    "providers.listAvailable",
  );
  if (availability?.error) throw Error("Provider discovery failed");

  const deduped = new Map<string, any>();
  for (const p of availability?.providers ?? []) {
    const pid = typeof p?.provider === "string" ? p.provider.trim() : "";
    if (pid && !deduped.has(pid)) deduped.set(pid, p);
  }

  const catalog: Record<string, ModelCandidate[]> = {};
  const providers: ProviderCatalogEntry[] = [];
  const availableItems: Array<{ pid: string; raw: any }> = [];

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

export async function inspectHostViaRpc(
  api: RemoteApi,
  expectedProfiles: readonly any[] = DEFAULT_SHARED_PROFILES,
  expectedSkills?: readonly string[],
  options?: InspectHostOptions,
): Promise<HostInspectionResult> {
  const { config } = await api.config.get();
  const expectedIds = new Set(expectedProfiles.map((p: any) => p.id));
  const activeProfiles = (config.agentProfiles as any[] | undefined) ?? [];
  const needed = new Set<string>(
    [
      ...expectedProfiles.map((p: any) => p.provider),
      ...activeProfiles.filter((x: any) => expectedIds.has(x.id)).map((x: any) => x.provider),
    ].filter((x): x is string => typeof x === "string" && x.length > 0),
  );

  const { catalog, providers } = await discoverProvidersAndCatalog(api, needed, options);
  const providerMetaById = new Map(providers.map((entry) => [entry.id, entry]));

  const available = (p: any) => {
    const models = catalog[p.provider];
    if (!models) return false;
    const modelOk = models.some(
      (m) =>
        m.id === p.model &&
        (!p.thinkingOptionId || m.thinkingOptions.some((t) => t.id === p.thinkingOptionId)),
    );
    if (!modelOk) return false;
    const pModes = providerMetaById.get(p.provider)?.modes ?? [];
    const pMode = normalizeOptionalModeId(p.modeId);
    if (pMode && pModes.length > 0 && !pModes.some((m) => m.id === pMode)) return false;
    return true;
  };

  const blockers: ModelBlocker[] = [];
  const roleStatuses: RoleInspection[] = [];
  const detectedOverrides: Record<string, AutoModelMatch> = {};
  const autoMatchedOverrides: Record<string, AutoModelMatch> = {};
  for (const p of expectedProfiles) {
    const current = activeProfiles.find((x) => x.id === p.id);
    const expThink = p.thinkingOptionId ?? null;
    const actThink = current?.thinkingOptionId ?? null;
    const expMode = normalizeOptionalModeId(p.modeId);
    const actMode = normalizeOptionalModeId(current?.modeId);
    const defaultOk = available(p);
    const currentOk = Boolean(current && available(current));
    const providerSame = Boolean(current && current.provider === p.provider);
    const expectedProviderMeta = providerMetaById.get(p.provider);
    const expectedProviderModes = expectedProviderMeta?.modes ?? [];
    const expModeIncompatible = Boolean(
      expMode &&
        expectedProviderModes.length > 0 &&
        !expectedProviderModes.some((m) => m.id === expMode),
    );
    const exactMatch = Boolean(
      current &&
        providerSame &&
        current.model === p.model &&
        actThink === expThink &&
        (actMode === expMode || !expModeIncompatible),
    );
    const providerCandidates: ModelCandidate[] = (catalog[p.provider] ?? []).map((m) => ({
      ...m,
      thinkingOptions: m.thinkingOptions ?? [],
    }));
    let autoMatch: AutoModelMatch | null = null;
    let suggestedMatch: SuggestedModelMatch | null = null;
    if (!defaultOk && !currentOk) {
      autoMatch = pickAutoModel(p, providerCandidates, expectedProviderMeta);
      if (autoMatch) {
        autoMatchedOverrides[p.id] = autoMatch;
      } else {
        suggestedMatch = pickSuggestedModel(p, catalog, providers, providerMetaById);
      }
      blockers.push({
        code: "MODEL_OVERRIDE_REQUIRED",
        profileId: p.id,
        profileName: p.name ?? p.id,
        provider: p.provider,
        candidates: providerCandidates,
        autoMatch,
        suggestedMatch,
      });
    } else if (current && currentOk && !exactMatch) {
      const preserveModeOverride = !providerSame || expModeIncompatible;
      detectedOverrides[p.id] = {
        provider: current.provider,
        model: current.model,
        thinkingOptionId: actThink,
        ...(preserveModeOverride && actMode !== expMode ? { modeId: actMode } : {}),
      };
    }
    roleStatuses.push({
      id: p.id,
      name: p.name ?? p.id,
      expectedProvider: p.provider,
      expectedModel: p.model,
      expectedThinking: expThink,
      expectedModeId: expMode,
      installed: Boolean(current),
      actualProvider: current?.provider ?? null,
      actualModel: current?.model ?? null,
      actualThinking: actThink,
      actualModeId: actMode,
      state:
        !defaultOk && !currentOk
          ? "blocked"
          : !current
            ? "missing"
            : !currentOk
              ? "drifted"
              : exactMatch
                ? "synced"
                : "adapted",
      defaultAvailable: defaultOk,
      autoMatch,
      suggestedMatch,
    });
  }
  const prompt = String(config.appendSystemPrompt ?? "");
  const managedBlock = extractManagedPromptBlock(prompt);
  const release = managedBlock
    ? /读取\s+([^\r\n<>"'`]+?)[\\/]shared-config[\\/]releases[\\/]([a-f0-9]{64})[\\/]skills[\\/]/.exec(
        managedBlock,
      ) ??
      /\bread\s+((?:[A-Za-z]:[\\/]|\/)[^\r\n<>"'`;；]+?)[\\/]shared-config[\\/]releases[\\/]([a-f0-9]{64})[\\/]skills[\\/]/i.exec(
        managedBlock,
      ) ??
      /(?:^|[\s：:"'`(\[<])((?:[A-Za-z]:[\\/]|\/)[^\r\n<>"'`;；]*?)[\\/]shared-config[\\/]releases[\\/]([a-f0-9]{64})[\\/]skills[\\/]/.exec(
        managedBlock,
      )
    : null;
  const installedDigest = release?.[2];
  const mountedSkills = new Set<string>();
  if (managedBlock && installedDigest) {
    const skillPattern = new RegExp(
      `[\\\\/]shared-config[\\\\/]releases[\\\\/]${installedDigest}[\\\\/]skills[\\\\/]([A-Za-z0-9][A-Za-z0-9._-]{0,63})[\\\\/]SKILL\\.md(?=$|[\\s；;。，,)）)：:"'\`\\]>]|\\.(?=$|[\\s"'\`\\)>\\]]))`,
      "g",
    );
    for (const match of managedBlock.matchAll(skillPattern)) {
      if (match[1]) mountedSkills.add(match[1]);
    }
  }
  const skillMounted = Boolean(
    installedDigest &&
      (expectedSkills && expectedSkills.length > 0
        ? expectedSkills.every((skill) => mountedSkills.has(skill))
        : mountedSkills.size > 0),
  );
  const mcp = (config as any).mcp;
  return {
    paseoHome: release?.[1]?.trim(),
    installedDigest,
    skillMounted,
    mcpEnabled: Boolean(mcp?.enabled && mcp?.injectIntoAgents),
    roleStatuses,
    detectedOverrides,
    autoMatchedOverrides,
    blockers,
    catalog,
    providers,
  };
}

interface LeasedTerminalContext {
  requestId: string;
  terminal: {
    capture: (opts?: { stripAnsi?: boolean; start?: number }) => Promise<{ lines: string[] }>;
    refresh: () => Promise<boolean>;
    write: (data: string) => Promise<unknown>;
    kill: () => Promise<unknown>;
  };
  platform: "win32" | "posix";
  leased: <T>(call: () => Promise<T>) => Promise<T>;
  assertLeaseActive: () => void;
}

async function withLeasedAnchorTerminal<T>(
  api: RemoteApi,
  rpc: Rpc,
  params: {
    targetServerId: string;
    clientInstanceId: string;
    operation: c.Operation;
    ttlSeconds: number;
    renewEveryMs: number;
    fallbackAnchorPath?: string;
    buildLauncher: (
      directory: string,
      requestId: string,
    ) => { platform: "win32" | "posix"; command: string; args: string[] };
  },
  body: (ctx: LeasedTerminalContext) => Promise<T>,
): Promise<T> {
  const claimStartedAt = Date.now();
  const lease = await rpc(c.leaseClaimRpc, {
    targetServerId: params.targetServerId,
    clientInstanceId: params.clientInstanceId,
    operation: params.operation,
    ttlSeconds: params.ttlSeconds,
  });
  if (!lease.granted) throw Error("Host lease busy; another client is operating this Host");
  let temporary: any;
  let leaseLost = false;
  let leaseExpiresAt = claimStartedAt + params.ttlSeconds * 1000;
  let renewInFlight = false;
  const renewal = setInterval(() => {
    if (renewInFlight || leaseLost) return;
    renewInFlight = true;
    const renewStartedAt = Date.now();
    rpc(c.leaseRenewRpc, {
      targetServerId: params.targetServerId,
      leaseId: lease.leaseId,
      ttlSeconds: params.ttlSeconds,
    })
      .then(
        (r) => {
          if (r?.renewed) {
            leaseExpiresAt = renewStartedAt + params.ttlSeconds * 1000;
          } else {
            leaseLost = true;
          }
        },
        () => {
          leaseLost = true;
        },
      )
      .finally(() => {
        renewInFlight = false;
      });
  }, params.renewEveryMs);
  (renewal as any).unref?.();
  const assertLeaseActive = () => {
    if (leaseLost || Date.now() >= leaseExpiresAt) {
      leaseLost = true;
      throw Error("Host lease lost; inspect remote state before retrying");
    }
  };
  const leased = async <R>(call: () => Promise<R>): Promise<R> => {
    assertLeaseActive();
    const result = await call();
    assertLeaseActive();
    return result;
  };
  let hasPrimaryError = false;
  try {
    const workspaces = await leased(() => api.workspaces.list());
    let anchor: any;
    const active = workspaces.entries.find(
      (w: any) =>
        !w.archivingAt &&
        w.workspaceDirectory &&
        (() => {
          try {
            assertSafeAnchor(w.workspaceDirectory);
            return true;
          } catch {
            return false;
          }
        })(),
    );
    if (active) {
      anchor = { id: active.id, directory: active.workspaceDirectory };
    } else {
      const { projects } = await leased(() => api.projects.list());
      const project = projects.find((p: any) => {
        try {
          assertSafeAnchor(p.projectRootPath);
          return true;
        } catch {
          return false;
        }
      });
      if (project) {
        assertLeaseActive();
        temporary = await api.workspaces.create({
          source: { kind: "directory", path: project.projectRootPath, projectId: project.projectId },
          background: true,
        });
        assertLeaseActive();
        anchor = temporary;
      } else if (params.fallbackAnchorPath) {
        assertSafeAnchor(params.fallbackAnchorPath);
        anchor = await leased(() => api.workspaces.open(params.fallbackAnchorPath!));
      } else {
        throw Error("ANCHOR_CONFIRMATION_REQUIRED: confirm ~ for the first workspace");
      }
    }
    if (!anchor.directory) throw Error("Workspace has no directory");
    const launcher = params.buildLauncher(anchor.directory, lease.requestId);
    assertLeaseActive();
    const terminal = await api.terminals.create({
      workspaceId: anchor.id,
      command: launcher.command,
      args: launcher.args,
      size: { cols: 240, rows: 30 },
      name: "Paseo Shared " + params.operation,
    });
    const ackLine = launcher.platform === "win32" ? "ACK\r\n" : "ACK\n";
    try {
      return await body({
        requestId: lease.requestId,
        terminal,
        platform: launcher.platform,
        leased,
        assertLeaseActive,
      });
    } catch (err) {
      hasPrimaryError = true;
      throw err;
    } finally {
      let ackError: unknown = null;
      try {
        await terminal.write(ackLine);
      } catch (err) {
        ackError = err;
      }
      try {
        await terminal.kill();
      } catch {
        // Best-effort cleanup; never mask primaryError or ackError.
      }
      if (!hasPrimaryError && ackError) {
        hasPrimaryError = true;
        throw ackError;
      }
    }
  } catch (err) {
    hasPrimaryError = true;
    throw err;
  } finally {
    clearInterval(renewal);
    let archiveError: unknown = null;
    if (temporary) {
      try {
        const result = await temporary.archive();
        if (result?.error) archiveError = Error("Temporary workspace archive failed");
      } catch (err) {
        archiveError = err;
      }
    }
    try {
      await rpc(c.leaseReleaseRpc, {
        targetServerId: params.targetServerId,
        leaseId: lease.leaseId,
      });
    } catch {
      // Best-effort lease release; server TTL guarantees expiry without masking primaryError.
    }
    if (!hasPrimaryError && archiveError) {
      throw archiveError;
    }
  }
}

export interface PushOperationInput {
  targetServerId: string;
  clientInstanceId: string;
  label?: string;
  compressedPayload: Uint8Array;
  sourceRevision: string;
  fallbackAnchorPath?: string;
  stateDir?: string;
  paseoCli?: string;
  paseoHome?: string;
  readyAttempts?: number;
  pollAttempts?: number;
  sleep?: (ms: number) => Promise<void>;
}

export async function executeHubSnapshotPush(api: RemoteApi, rpc: Rpc, input: PushOperationInput) {
  const wait = (ms: number) =>
    (input.sleep ?? ((t: number) => new Promise((r) => setTimeout(r, t))))(ms);
  return withLeasedAnchorTerminal(
    api,
    rpc,
    {
      targetServerId: input.targetServerId,
      clientInstanceId: input.clientInstanceId,
      operation: "hub_push",
      ttlSeconds: 90,
      renewEveryMs: 25000,
      fallbackAnchorPath: input.fallbackAnchorPath,
      buildLauncher: (directory, requestId) =>
        buildRemotePushLauncher(directory, {
          requestId,
          expectedServerId: input.targetServerId,
          stateDir: input.stateDir,
          paseoCli: input.paseoCli,
          paseoHome: input.paseoHome,
        }),
    },
    async ({ requestId, terminal, platform, leased, assertLeaseActive }) => {
      let payload: any;
      const readyMarker = `@@PASEO_PUSH_READY:${requestId}@@`;
      let ready = false;
      for (let i = 0; i < (input.readyAttempts ?? 300); i++) {
        assertLeaseActive();
        const captured = await leased(() => terminal.capture({ stripAnsi: true, start: 0 }));
        if (captured.lines.some((l: string) => l.trim() === readyMarker)) {
          ready = true;
          break;
        }
        if (captured.lines.some((l: string) => l.trim() === `@@PASEO_SHARED_END:${requestId}@@`)) {
          payload = decodeFramedJson(captured.lines, requestId);
          break;
        }
        const alive = await leased(() => terminal.refresh());
        if (!alive) {
          const finalCaptured = await leased(() => terminal.capture({ stripAnsi: true, start: 0 })).catch(() => null);
          if (finalCaptured?.lines?.some((l: string) => l.trim() === `@@PASEO_SHARED_END:${requestId}@@`)) {
            payload = decodeFramedJson(finalCaptured.lines, requestId);
            break;
          }
          if (finalCaptured?.lines?.some((l: string) => l.trim() === "PYTHON_MISSING")) {
            throw Error("目标设备未检测到可用的 Python 3.10+ 环境");
          }
          throw Error("Remote terminal exited before push ready");
        }
        await leased(() => wait(100));
      }
      if (!payload) {
        if (!ready) throw Error("Remote push handshake timeout");
        const isWin = platform === "win32";
        const frames = encodePushFrames(requestId, input.compressedPayload, isWin ? 120 : 200);
        const step = isWin ? 2 : 4;
        const eol = isWin ? "\r\n" : "\n";
        for (let i = 0; i < frames.length; i += step) {
          assertLeaseActive();
          await leased(() => terminal.write(frames.slice(i, i + step).join(eol) + eol));
          if (i + step < frames.length) await leased(() => wait(isWin ? 20 : 10));
        }
        for (let i = 0; i < (input.pollAttempts ?? 3000); i++) {
          assertLeaseActive();
          const captured = await leased(() => terminal.capture({ stripAnsi: true, start: 0 }));
          if (captured.lines.some((l: string) => l.trim() === `@@PASEO_SHARED_END:${requestId}@@`)) {
            payload = decodeFramedJson(captured.lines, requestId);
            break;
          }
          const alive = await leased(() => terminal.refresh());
          if (!alive) {
            const finalCaptured = await leased(() => terminal.capture({ stripAnsi: true, start: 0 })).catch(() => null);
            if (finalCaptured?.lines?.some((l: string) => l.trim() === `@@PASEO_SHARED_END:${requestId}@@`)) {
              payload = decodeFramedJson(finalCaptured.lines, requestId);
              break;
            }
            throw Error("Remote terminal exited before returning push result");
          }
          await leased(() => wait(200));
        }
      }
      if (!payload) throw Error("Remote push result timeout");
      if (
        payload.error_code === "LOCK_BUSY" ||
        (typeof payload.error === "string" && /Another configuration update is running/i.test(payload.error))
      ) {
        throw Error("Another configuration update is running");
      }
      const actualId = payload.server_id ?? payload.runtime?.serverId;
      if (actualId && actualId !== input.targetServerId) throw Error("Remote Host identity mismatch");
      const status = typeof payload.status === "string" ? payload.status : undefined;
      const probeBlockers = (payload.blockers ?? []).map((b: any) => (typeof b === "string" ? b : b.code));
      const lastError =
        status === "failed"
          ? typeof payload.error === "string" && payload.error.trim()
            ? payload.error.trim()
            : "中枢快照推送失败"
          : null;
      const fields: Record<string, unknown> = {
        serverId: input.targetServerId,
        ...(input.label ? { label: input.label } : {}),
        online: true,
        lastObservedAt: new Date().toISOString(),
        observationKind: "remote",
        syncMode: "hub_push",
        probeBlockers,
        blockers: probeBlockers,
        lastError,
      };
      const optional = {
        status,
        installedDigest: payload.installed_digest ?? payload.digest,
        sourceRevision: payload.source_revision ?? (status !== "failed" ? input.sourceRevision : undefined),
        targetRevision: payload.target_revision ?? input.sourceRevision,
        lastSyncAt: payload.last_sync_at,
        lastSyncStatus: payload.last_sync_status ?? (status !== "failed" ? status : undefined),
      };
      for (const [key, value] of Object.entries(optional)) if (value !== undefined) fields[key] = value;
      const summary = c.sanitizeObservationRecord(fields);
      return leased(() => rpc(c.observationRecordRpc, summary));
    },
  );
}
