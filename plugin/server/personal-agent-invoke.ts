import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import {
  extractPersonalAgentSummary,
  type PersonalAgentInvokeInput,
  type PersonalAgentInvokeOutput,
  type PersonalAgentSummary,
} from "../shared/contracts-invoke.ts";

type PaseoApi = PluginHandlerContext["paseo"];
type PaseoAgentHandle = Awaited<
  ReturnType<ReturnType<PaseoApi["workspaces"]["ref"]>["agents"]["create"]>
>;

interface HostPersonalAgentEntry extends PersonalAgentSummary {
  options?: Record<string, unknown>;
}

const MAX_CONTEXT_MESSAGES = 6;
const MAX_SINGLE_MSG_CHARS = 1200;
const MAX_TOTAL_CONTEXT_CHARS = 4800;
const WAIT_SLICE_MS = 60_000;
const MAX_WAIT_SLICES = 60;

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

function clipMiddle(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars - 1)}…`;
}

async function verifiedParent(paseo: PaseoApi, input: PersonalAgentInvokeInput) {
  if (!input.parentAgentId) return undefined;
  try {
    const snapshot = await paseo.agents.ref(input.parentAgentId).refresh();
    const agent = snapshot?.agent;
    if (agent?.workspaceId === input.workspaceId && agent.id === input.parentAgentId) return agent.id;
  } catch {
    return undefined;
  }
  return undefined;
}

async function collectParentContextDigest(paseo: PaseoApi, parentAgentId: string): Promise<string> {
  try {
    const timeline = paseo?.agents?.ref(parentAgentId)?.timeline;
    if (!timeline || typeof timeline.refetch !== "function") return "";
    const page = await timeline.refetch({ direction: "tail", limit: 16 });
    const entries = Array.isArray(page?.entries) ? page.entries : [];
    const lines: string[] = [];
    for (const entry of entries) {
      const item = entry?.item;
      if (!item || (item.type !== "user_message" && item.type !== "assistant_message")) continue;
      const body = typeof item.text === "string" ? clipMiddle(item.text, MAX_SINGLE_MSG_CHARS) : "";
      if (!body) continue;
      const speaker = item.type === "user_message" ? "User" : "Main Agent";
      lines.push(`[${speaker}]:\n${body}`);
    }
    const recent = lines.slice(-MAX_CONTEXT_MESSAGES);
    if (recent.length === 0) return "";
    const joined = recent.join("\n\n");
    return joined.length <= MAX_TOTAL_CONTEXT_CHARS
      ? joined
      : `…${joined.slice(joined.length - MAX_TOTAL_CONTEXT_CHARS + 1)}`;
  } catch {
    // Non-fatal: proceed without parent digest when timeline is unavailable.
    return "";
  }
}

export function buildPersonalAgentPrompt(task: string, contextDigest: string): string {
  if (!contextDigest) return task;
  return [
    "<parent_conversation_context>",
    contextDigest,
    "</parent_conversation_context>",
    "",
    "<delegated_task>",
    task,
    "</delegated_task>",
  ].join("\n");
}

async function extractFallbackAssistantReply(child: PaseoAgentHandle): Promise<string> {
  try {
    const page = await child.timeline.refetch({ direction: "tail", limit: 8 });
    const entries = Array.isArray(page?.entries) ? page.entries : [];
    for (let idx = entries.length - 1; idx >= 0; idx -= 1) {
      const item = entries[idx]?.item;
      if (item?.type === "assistant_message" && typeof item.text === "string" && item.text.trim()) {
        return item.text.trim();
      }
    }
  } catch {
    // Ignore fallback timeline lookup errors.
  }
  return "";
}

export class PersonalAgentInvoker {
  private disposed = false;
  private readonly inflightRelays = new Set<Promise<void>>();

  dispose(): void {
    this.disposed = true;
  }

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
      const listLabel = availableProfiles.map((p) => `&${p.name} (${p.id})`).join(", ");
      return {
        ok: false,
        code: "PROFILE_NOT_FOUND",
        message: `Personal agent "${input.profileId}" was not found. Active agents: ${listLabel}`,
        availableProfiles,
      };
    }

    const parentAgentId = await verifiedParent(paseo, input);
    if (input.mode === "delegate" && input.parentAgentId && !parentAgentId) {
      return {
        ok: false,
        code: "LAUNCH_FAILED",
        message: "Parent conversation is unavailable in this workspace.",
      };
    }
    const shouldDelegate = input.mode === "delegate" && Boolean(parentAgentId);
    const contextDigest =
      input.includeRecentContext !== false && parentAgentId
        ? await collectParentContextDigest(paseo, parentAgentId)
        : "";
    const prompt = buildPersonalAgentPrompt(input.task, contextDigest);

    try {
      const child = await paseo.workspaces.ref(input.workspaceId).agents.create({
        ...(shouldDelegate && parentAgentId ? { parent: parentAgentId } : {}),
        title: summarizeTaskTitle(matched.name, input.task),
        config: {
          provider: formatProviderSpec(matched.provider, matched.model),
          ...(matched.modeId ? { modeId: matched.modeId } : {}),
          ...(matched.thinkingOptionId ? { thinkingOptionId: matched.thinkingOptionId } : {}),
          systemPrompt: matched.systemPrompt,
          ...(matched.options ? { options: matched.options } : {}),
        },
        prompt,
      });

      if (shouldDelegate && parentAgentId) {
        this.startCompletionRelay(paseo, child, parentAgentId, matched.name);
      }

      return {
        ok: true,
        childAgentId: child.id,
        profileId: matched.id,
        profileName: matched.name,
        mode: shouldDelegate ? "delegate" : "standalone",
      };
    } catch (err) {
      return {
        ok: false,
        code: "LAUNCH_FAILED",
        message: err instanceof Error ? err.message : "Failed to launch personal agent.",
      };
    }
  }

  private startCompletionRelay(
    paseo: PaseoApi,
    child: PaseoAgentHandle,
    parentAgentId: string,
    profileName: string,
  ): void {
    const job = this.relayChildOutcome(paseo, child, parentAgentId, profileName).finally(() => {
      this.inflightRelays.delete(job);
    });
    this.inflightRelays.add(job);
  }

  private async relayChildOutcome(
    paseo: PaseoApi,
    child: PaseoAgentHandle,
    parentAgentId: string,
    profileName: string,
  ): Promise<void> {
    for (let slice = 0; slice < MAX_WAIT_SLICES && !this.disposed; slice += 1) {
      let outcome;
      try {
        outcome = await child.waitForFinish(WAIT_SLICE_MS);
      } catch {
        return;
      }
      if (this.disposed) return;

      if (outcome.status === "idle") {
        const reply =
          (typeof outcome.lastMessage === "string" && outcome.lastMessage.trim()) ||
          (await extractFallbackAssistantReply(child));
        if (!reply) return;
        await this.deliverToParent(
          paseo,
          parentAgentId,
          child.id,
          `[&${profileName}]\n\n${reply}`,
          `fleet-personal-${child.id}`,
        );
        return;
      }

      if (outcome.status === "error") {
        const reason = outcome.error?.trim() || "Personal agent run failed.";
        await this.deliverToParent(
          paseo,
          parentAgentId,
          child.id,
          `[&${profileName} · Error]\n\n${reason}`,
          `fleet-personal-err-${child.id}`,
        );
        return;
      }

      if (outcome.status === "permission") {
        await this.pauseBeforeRecheck();
      }
    }
  }

  private async deliverToParent(
    paseo: PaseoApi,
    parentAgentId: string,
    childAgentId: string,
    body: string,
    messageId: string,
  ): Promise<void> {
    try {
      await paseo.agents.ref(parentAgentId).send(body, {
        sourceAgentId: childAgentId,
        activeTurnBehavior: "steer",
        messageId,
      });
    } catch {
      // Parent session may have been archived before child finished.
    }
  }

  private pauseBeforeRecheck(): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, 1500);
      if (typeof timer === "object" && "unref" in timer && typeof timer.unref === "function") {
        timer.unref();
      }
    });
  }
}
