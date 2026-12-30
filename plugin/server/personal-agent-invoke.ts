import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import {
  extractPersonalAgentSummary,
  type PersonalAgentInvokeInput,
  type PersonalAgentInvokeOutput,
  type PersonalAgentSummary,
} from "../shared/contracts-invoke.ts";

type PaseoApi = PluginHandlerContext["paseo"];

interface HostPersonalAgentEntry extends PersonalAgentSummary {
  options?: Record<string, unknown>;
}

function extractRawProfilesFromConfig(cfgRes: unknown): unknown[] {
  if (!cfgRes || typeof cfgRes !== "object") return [];
  const root = cfgRes as Record<string, unknown>;
  const cfg =
    root.config && typeof root.config === "object"
      ? (root.config as Record<string, unknown>)
      : root;
  if (Array.isArray(cfg.agentProfiles)) return cfg.agentProfiles;
  const daemon =
    cfg.daemon && typeof cfg.daemon === "object"
      ? (cfg.daemon as Record<string, unknown>)
      : null;
  return daemon && Array.isArray(daemon.agentProfiles) ? daemon.agentProfiles : [];
}

async function readHostPersonalAgents(paseo: PaseoApi): Promise<HostPersonalAgentEntry[]> {
  if (typeof paseo?.config?.get !== "function") return [];
  const rawList = extractRawProfilesFromConfig(await paseo.config.get());
  const out: HostPersonalAgentEntry[] = [];
  const seen = new Set<string>();
  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const summary = extractPersonalAgentSummary(rec);
    if (!summary || seen.has(summary.id)) continue;
    seen.add(summary.id);
    const rawOptions =
      rec.options && typeof rec.options === "object" && !Array.isArray(rec.options)
        ? (rec.options as Record<string, unknown>)
        : rec.featureValues && typeof rec.featureValues === "object" && !Array.isArray(rec.featureValues)
          ? (rec.featureValues as Record<string, unknown>)
          : undefined;
    out.push({
      ...summary,
      ...(rawOptions && Object.keys(rawOptions).length > 0 ? { options: rawOptions } : {}),
    });
    if (out.length >= 64) break;
  }
  return out;
}

export function resolveTargetPersonalAgent<T extends Pick<PersonalAgentSummary, "id" | "name">>(
  profiles: readonly T[],
  rawTarget: string,
): T | null {
  const target = rawTarget.replace(/^[&@]+/, "").trim();
  if (!target) return null;
  const lower = target.toLowerCase();

  const exactId = profiles.find((p) => p.id === target);
  if (exactId) return exactId;
  const ciId = profiles.find((p) => p.id.toLowerCase() === lower);
  if (ciId) return ciId;
  const exactName = profiles.find((p) => p.name === target);
  if (exactName) return exactName;
  const ciName = profiles.find((p) => p.name.toLowerCase() === lower);
  if (ciName) return ciName;

  const prefixMatches = profiles.filter(
    (p) => p.id.toLowerCase().startsWith(lower) || p.name.toLowerCase().startsWith(lower),
  );
  return prefixMatches.length === 1 ? prefixMatches[0] : null;
}

function formatProviderSpec(provider: string, model: string): string {
  if (!model || provider.includes("/")) return provider;
  return `${provider}/${model}`;
}

function summarizeTaskTitle(profileName: string, task: string): string {
  const firstLine = task.split("\n")[0]?.trim().replace(/\s+/g, " ") ?? "";
  const clipped = firstLine.length > 36 ? `${firstLine.slice(0, 35)}…` : firstLine;
  const raw = clipped ? `[&${profileName}] ${clipped}` : `[&${profileName}]`;
  return raw.slice(0, 60);
}

export class PersonalAgentInvoker {
  async list(paseo: PaseoApi): Promise<{ profiles: PersonalAgentSummary[] }> {
    const entries = await readHostPersonalAgents(paseo);
    return {
      profiles: entries.map(({ options: _opts, ...summary }) => summary),
    };
  }

  async invoke(paseo: PaseoApi, input: PersonalAgentInvokeInput): Promise<PersonalAgentInvokeOutput> {
    let entries: HostPersonalAgentEntry[];
    try {
      entries = await readHostPersonalAgents(paseo);
    } catch (err) {
      return {
        ok: false,
        code: "LAUNCH_FAILED",
        message: err instanceof Error ? err.message : "Failed to read host agent profiles.",
      };
    }

    if (entries.length === 0) {
      return {
        ok: false,
        code: "NO_PERSONAL_AGENTS",
        message: "No active personal agents are configured on this host.",
        availableProfiles: [],
      };
    }

    const matched = resolveTargetPersonalAgent(entries, input.profileId);
    if (!matched) {
      const availableProfiles = entries.map(({ id, name }) => ({ id, name }));
      return {
        ok: false,
        code: "PROFILE_NOT_FOUND",
        message: `Personal agent "${input.profileId}" was not found.`,
        availableProfiles,
      };
    }

    try {
      const child = await paseo.workspaces.ref(input.workspaceId).agents.create({
        title: summarizeTaskTitle(matched.name, input.task ?? ""),
        config: {
          provider: formatProviderSpec(matched.provider, matched.model),
          ...(matched.modeId ? { modeId: matched.modeId } : {}),
          ...(matched.thinkingOptionId ? { thinkingOptionId: matched.thinkingOptionId } : {}),
          systemPrompt: matched.systemPrompt,
          ...(matched.options ? { options: matched.options } : {}),
        },
        ...(input.task ? { prompt: input.task } : {}),
      });

      return {
        ok: true,
        childAgentId: child.id,
        profileId: matched.id,
        profileName: matched.name,
      };
    } catch (err) {
      return {
        ok: false,
        code: "LAUNCH_FAILED",
        message: err instanceof Error ? err.message : "Failed to launch personal agent.",
      };
    }
  }
}
