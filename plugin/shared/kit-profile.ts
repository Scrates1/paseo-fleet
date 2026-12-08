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
  notes?: string;
  [key: string]: unknown;
}
