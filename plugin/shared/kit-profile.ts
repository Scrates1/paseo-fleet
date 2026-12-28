export interface KitProfileOverride {
  provider?: string;
  model?: string;
  modeId?: string | null;
  thinkingOptionId?: string | null;
}

export interface KitProfile extends KitProfileOverride {
  id: string;
  name?: string;
  provider: string;
  model: string;
  systemPrompt?: string;
  enabled?: boolean;
  [key: string]: unknown;
}

export function isPersonalAgentProfile(
  profile: Pick<KitProfile, "systemPrompt"> | null | undefined,
): boolean {
  return Boolean(typeof profile?.systemPrompt === "string" && profile.systemPrompt.trim());
}

export function collectRoutedProfileIds(
  roleRoutes?: { roles?: Record<string, readonly string[] | undefined> } | null,
): Set<string> {
  const out = new Set<string>();
  if (!roleRoutes?.roles || typeof roleRoutes.roles !== "object") return out;
  for (const list of Object.values(roleRoutes.roles)) {
    if (Array.isArray(list)) {
      for (const id of list) {
        if (typeof id === "string" && id) out.add(id);
      }
    }
  }
  return out;
}

export function collectOptionalPresetIds(
  profiles: readonly Pick<KitProfile, "id" | "systemPrompt">[],
  routedProfileIds?: ReadonlySet<string> | null,
): Set<string> {
  if (!profiles.some(isPersonalAgentProfile)) return new Set();
  const optional = new Set<string>();
  for (const p of profiles) {
    if (!isPersonalAgentProfile(p) && !routedProfileIds?.has(p.id)) {
      optional.add(p.id);
    }
  }
  return optional;
}
