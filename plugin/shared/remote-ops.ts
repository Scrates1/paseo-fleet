import type { RemoteApi } from "./remote-api.ts";
import type { KitProfile, KitProfileOverride } from "./kit-profile.ts";
import type {
  ModelBlocker,
  RoleInspection,
  AutoModelMatch,
  SuggestedModelMatch,
  ModelCandidate,
  InspectHostOptions,
  HostInspectionResult,
} from "./remote-ops-types.ts";
import { isPendingModel, pickAutoModel, pickSuggestedModel, normalizeOptionalModeId } from "./remote-ops-models.ts";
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

// A live model can be usable for a manual pin without being eligible for automatic reuse.
function pendingWithoutPin(
  current: KitProfileOverride & { provider: string },
  profile: KitProfile,
  catalog: HostInspectionResult["catalog"],
  record: InspectHostOptions["overrideRecord"],
  defaultOk: boolean,
): boolean {
  if (!current.model || (defaultOk && current.provider === profile.provider && current.model === profile.model)) return false;
  const label = catalog[current.provider]?.find(m => m.id === current.model)?.label;
  if (!isPendingModel(current.provider, current.model, label)) return false;
  const entry = record?.authoritative ? record.roles[profile.id] : undefined;
  const pin = entry && entry.source !== "auto" ? entry.override : undefined;
  return !pin || (pin.provider ?? profile.provider) !== current.provider || (pin.model ?? profile.model) !== current.model;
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
    const currentAvailable = Boolean(current && available(current));
    const currentOk = Boolean(current && currentAvailable &&
      !pendingWithoutPin(current, p, catalog, options?.overrideRecord, defaultOk));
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
    } else if (current?.model !== undefined && currentOk && !exactMatch) {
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
      currentAvailable,
      autoMatch,
      suggestedMatch,
    });
  }
  const mcp = config.mcp;
  return {
    ...inspectMountedSkills(String(config.appendSystemPrompt ?? ""), expectedSkills),
    mcpEnabled: Boolean(mcp?.enabled && mcp?.injectIntoAgents),
    roleStatuses,
    detectedOverrides,
    autoMatchedOverrides,
    blockers,
    catalog,
    providers,
    ...(refreshOutcome ? { refreshOutcome } : {}),
  };
}
