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
