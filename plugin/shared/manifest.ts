/**
 * Neutral fallback defaults used only before a Git configuration repository is configured
 * or synced. Shared profiles and per-role fallback models are driven by the user's own
 * Git repository (`profiles.json`).
 */
export const DEFAULT_SHARED_PROFILES: readonly any[] = [];

export const ROLE_FALLBACK_MODELS: Record<string, readonly string[]> = {};
