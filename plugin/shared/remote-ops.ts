import type { RemoteApi } from "./remote-api.ts";
import { collectOptionalPresetIds, type KitProfile, type KitProfileOverride } from "./kit-profile.ts";
import type {
  ModelBlocker,
  RoleInspection,
  AutoModelMatch,
  SuggestedModelMatch,
  ModelCandidate,
  ProviderCatalogEntry,
  InspectHostOptions,
  HostInspectionResult,
} from "./remote-ops-types.ts";
import { pickAutoModel, pickSuggestedModel, normalizeOptionalModeId } from "./remote-ops-models.ts";
import { discoverProvidersAndCatalog } from "./remote-ops-catalog.ts";
import { DEFAULT_SHARED_PROFILES } from "./manifest.ts";

export type { RemoteApi, Rpc } from "./remote-api.ts";
export type {
  AutoModelMatch,
  SuggestedModelMatch,
  RoleInspection,
  ModelThinkingOption,
  ModelCandidate,
  ProviderModeOption,
  ProviderCatalogEntry,
  CatalogRefreshOutcome,
  ModelBlocker,
  HostInspectionResult,
  InspectHostOptions,
} from "./remote-ops-types.ts";
export {
  inferModelFamily,
  KNOWN_PROVIDER_LABELS,
  formatProviderLabel,
  resolveModeIdForProvider,
} from "./remote-ops-models.ts";
export { executeHubSnapshotPush, shouldRefreshTerminal } from "./remote-ops-snapshot-push.ts";
export type { PushOperationInput } from "./remote-ops-snapshot-push.ts";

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

export function inspectMountedSkills(prompt: string, expectedSkills?: readonly string[]) {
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
  return { paseoHome: release?.[1]?.trim(), installedDigest, skillMounted };
}

function ownCatalogModels(
  catalog: HostInspectionResult["catalog"],
  provider: string,
): ModelCandidate[] | undefined {
  return Object.hasOwn(catalog, provider) ? catalog[provider] : undefined;
}

interface ProfileInspectEnv {
  activeProfiles: readonly (KitProfileOverride & { id: string; provider: string })[];
  catalog: HostInspectionResult["catalog"];
  providers: ProviderCatalogEntry[];
  providerMetaById: Map<string, ProviderCatalogEntry>;
  available: (p: KitProfileOverride & { provider: string }) => boolean;
  optionalPresetIds: ReadonlySet<string>;
}

function inspectExpectedProfile(
  p: KitProfile,
  env: ProfileInspectEnv,
  acc: {
    blockers: ModelBlocker[];
    roleStatuses: RoleInspection[];
    detectedOverrides: Record<string, AutoModelMatch>;
    autoMatchedOverrides: Record<string, AutoModelMatch>;
  },
): void {
  const { activeProfiles, catalog, providers, providerMetaById, available, optionalPresetIds } = env;
  const isOptionalPreset = optionalPresetIds.has(p.id);
  const current = activeProfiles.find((x) => x.id === p.id);
  const expThink = p.thinkingOptionId ?? null;
  const actThink = current?.thinkingOptionId ?? null;
  const expMode = normalizeOptionalModeId(p.modeId);
  const actMode = normalizeOptionalModeId(current?.modeId);
  const defaultOk = available(p);
  const currentAvailable = Boolean(current && available(current));
  const currentOk = currentAvailable;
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
  const providerCandidates: ModelCandidate[] = (ownCatalogModels(catalog, p.provider) ?? []).map((m) => ({
    ...m,
    thinkingOptions: m.thinkingOptions ?? [],
  }));
  let autoMatch: AutoModelMatch | null = null;
  let suggestedMatch: SuggestedModelMatch | null = null;
  if (!defaultOk && !currentOk && !isOptionalPreset) {
    autoMatch = pickAutoModel(p, providerCandidates, expectedProviderMeta);
    if (autoMatch) {
      if (p.id !== "__proto__") acc.autoMatchedOverrides[p.id] = autoMatch;
    } else {
      suggestedMatch = pickSuggestedModel(p, catalog, providers, providerMetaById);
    }
    acc.blockers.push({
      code: "MODEL_OVERRIDE_REQUIRED",
      profileId: p.id,
      profileName: p.name ?? p.id,
      provider: p.provider,
      candidates: providerCandidates,
      autoMatch,
      suggestedMatch,
    });
  } else if (current?.model !== undefined && currentOk && !exactMatch) {
    const preserveModeOverride = !providerSame || expModeIncompatible;
    if (p.id !== "__proto__") {
      acc.detectedOverrides[p.id] = {
        provider: current.provider,
        model: current.model,
        thinkingOptionId: actThink,
        ...(preserveModeOverride && actMode !== expMode ? { modeId: actMode } : {}),
      };
    }
  }
  acc.roleStatuses.push({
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
        ? isOptionalPreset
          ? "skipped"
          : "blocked"
        : !current
          ? "missing"
          : !currentOk
            ? "drifted"
            : exactMatch
              ? "synced"
              : "adapted",
    ...(isOptionalPreset ? { optionalPreset: true } : {}),
    defaultAvailable: defaultOk,
    currentAvailable,
    autoMatch,
    suggestedMatch,
  });
}

export async function inspectHostViaRpc(
  api: RemoteApi,
  expectedProfiles: readonly KitProfile[] = DEFAULT_SHARED_PROFILES,
  expectedSkills?: readonly string[],
  options?: InspectHostOptions,
): Promise<HostInspectionResult> {
  const { config } = await api.config.get();
  const expectedIds = new Set(expectedProfiles.map((p) => p.id));
  const activeProfiles = config.agentProfiles ?? [];
  const needed = new Set<string>(
    [
      ...expectedProfiles.map((p) => p.provider),
      ...activeProfiles.filter((x) => expectedIds.has(x.id)).map((x) => x.provider),
    ].filter((x): x is string => typeof x === "string" && x.length > 0),
  );

  const { catalog, providers, refreshOutcome } = await discoverProvidersAndCatalog(api, needed, options);
  const providerMetaById = new Map(providers.map((entry) => [entry.id, entry]));

  const available = (p: KitProfileOverride & { provider: string }) => {
    const models = ownCatalogModels(catalog, p.provider);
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

  const optionalPresetIds = collectOptionalPresetIds(expectedProfiles, options?.routedProfileIds);
  const acc = {
    blockers: [] as ModelBlocker[],
    roleStatuses: [] as RoleInspection[],
    detectedOverrides: {} as Record<string, AutoModelMatch>,
    autoMatchedOverrides: {} as Record<string, AutoModelMatch>,
  };
  const env: ProfileInspectEnv = {
    activeProfiles,
    catalog,
    providers,
    providerMetaById,
    available,
    optionalPresetIds,
  };
  for (const p of expectedProfiles) {
    inspectExpectedProfile(p, env, acc);
  }
  const mcp = config.mcp;
  return {
    ...inspectMountedSkills(String(config.appendSystemPrompt ?? ""), expectedSkills),
    mcpEnabled: Boolean(mcp?.enabled && mcp?.injectIntoAgents),
    ...acc,
    catalog,
    providers,
    ...(refreshOutcome ? { refreshOutcome } : {}),
  };
}
