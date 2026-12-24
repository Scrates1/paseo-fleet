import type { KitProfile } from "./kit-profile.ts";
import type { AutoModelMatch, SuggestedModelMatch, ModelCandidate, ProviderCatalogEntry, ProviderModeOption } from "./remote-ops-types.ts";
import { ROLE_FALLBACK_MODELS } from "./manifest.ts";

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

export function formatProviderLabel(providerId: string, explicitLabel?: unknown): string {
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

export function normalizeOptionalModeId(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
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

export function isPendingModel(provider: string, model: string, label = "") {
  return /deep[ _-]?seek/i.test([provider, model, label].join("/"));
}

function automaticCandidates(provider: string, models: ModelCandidate[] = []) {
  return models.filter(m => !isPendingModel(provider, m.id, m.label));
}

export function pickAutoModel(
  profile: KitProfile,
  candidates: ModelCandidate[],
  providerMeta?: ProviderCatalogEntry,
): AutoModelMatch | null {
  candidates = automaticCandidates(profile.provider, candidates);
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

export function pickSuggestedModel(
  profile: KitProfile,
  catalog: Record<string, ModelCandidate[]>,
  providers: readonly ProviderCatalogEntry[],
  providerMetaById: ReadonlyMap<string, ProviderCatalogEntry>,
): SuggestedModelMatch | null {
  const otherProviders: Array<{ id: string; models: ModelCandidate[] }> = [];
  const seen = new Set<string>();
  for (const p of providers) {
    if (p.id === profile.provider || seen.has(p.id)) continue;
    const models = automaticCandidates(p.id, catalog[p.id]);
    if (models && models.length > 0) {
      seen.add(p.id);
      otherProviders.push({ id: p.id, models });
    }
  }
  for (const pid of Object.keys(catalog).sort()) {
    if (pid === profile.provider || seen.has(pid)) continue;
    const models = automaticCandidates(pid, catalog[pid]);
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
