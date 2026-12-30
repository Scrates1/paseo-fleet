import type { KitProfileOverride } from "../shared/kit-profile.ts";
import { caughtMessage } from "./kit-error.ts";
import {
  hubKitPublishRpc,
  type HubKitGetOutput,
  type HubKitPublishInput,
  type HubKitPublishOutput,
  type KitPublishErrorCode,
} from "../shared/contracts.ts";
import type { Rpc } from "../shared/remote-ops.ts";
import type { HubSourceInfo } from "./fleet-model.ts";
import {
  createStaticTranslator,
  localizeServerMessage,
  resolvePublishErrorMessage,
  type TranslateFn,
} from "./i18n-resources.ts";

const defaultZhTranslator = createStaticTranslator("zh-CN");
export const HOST_PUSH_CONCURRENCY = 4;

export type KitPublishInputDraft = Omit<
  HubKitPublishInput,
  "upsertedSkills" | "deletedSkills" | "extends"
> & {
  upsertedSkills?: HubKitPublishInput["upsertedSkills"];
  deletedSkills?: HubKitPublishInput["deletedSkills"];
  extends?:
    | {
        repository: string;
        branch?: string;
        locale?: "en" | "zh-CN";
      }
    | null;
};

export function normalizeKitPublishInput(input: KitPublishInputDraft): HubKitPublishInput {
  const out: Record<string, unknown> = {
    baseRevision: input.baseRevision,
    enablePaseoTools: input.enablePaseoTools,
    upsertedSkills: input.upsertedSkills ?? [],
    deletedSkills: input.deletedSkills ?? [],
  };
  if (input.profiles !== undefined) out.profiles = input.profiles;
  if (input.upsertedProfiles !== undefined) out.upsertedProfiles = input.upsertedProfiles;
  if (input.deletedProfiles !== undefined) out.deletedProfiles = input.deletedProfiles;
  if (input.resetProfiles !== undefined) out.resetProfiles = input.resetProfiles;
  if (input.profileOrder !== undefined) out.profileOrder = input.profileOrder;
  if (input.roleRoutes !== undefined) out.roleRoutes = input.roleRoutes;
  if (input.roleRoutesBaseRevision !== undefined) out.roleRoutesBaseRevision = input.roleRoutesBaseRevision;
  if (input.resetSkills !== undefined) out.resetSkills = input.resetSkills;
  if (input.disabledSkills !== undefined) out.disabledSkills = input.disabledSkills;
  if (input.disabledUpstreamProfiles !== undefined) {
    out.disabledUpstreamProfiles = input.disabledUpstreamProfiles;
  }
  if (input.disabledUpstreamSkills !== undefined) {
    out.disabledUpstreamSkills = input.disabledUpstreamSkills;
  }
  if (input.extends !== undefined) {
    out.extends =
      input.extends === null
        ? null
        : {
            repository: input.extends.repository,
            branch: input.extends.branch ?? "main",
            locale: input.extends.locale ?? "en",
          };
  }
  if (input.appendSystemPrompt !== undefined) {
    out.appendSystemPrompt = input.appendSystemPrompt;
  }
  if (input.materializeOnDisconnect !== undefined) {
    out.materializeOnDisconnect = input.materializeOnDisconnect;
  }
  if (input.commitMessage !== undefined) out.commitMessage = input.commitMessage;
  return out as HubKitPublishInput;
}

export interface PushTargetSpec {
  serverId: string;
  label: string;
  overridePatch?: Record<string, KitProfileOverride | null>;
}

export interface HostPushResult {
  ok: boolean;
  message: string;
  needsAnchor?: boolean;
}

export type HostPushExecutor = (
  serverId: string,
  options?: {
    allowHomeAnchor?: boolean;
    overridePatch?: Record<string, KitProfileOverride | null>;
  },
) => Promise<HostPushResult>;

export interface HostPushProgressItem {
  serverId: string;
  label: string;
  status: "pending" | "running" | "ok" | "failed";
  message?: string;
  needsAnchor?: boolean;
  overridePatch?: Record<string, KitProfileOverride | null>;
}

export interface PublishRunState {
  phase: "idle" | "running" | "done" | "error";
  withGit: boolean;
  withFleetPush: boolean;
  gitStatus: "idle" | "running" | "ok" | "unchanged" | "error";
  commitShortSha?: string;
  newRevision?: string;
  gitError?: {
    code: KitPublishErrorCode;
    message: string;
    remoteRevision?: string;
  };
  hostResults: HostPushProgressItem[];
}

export const IDLE_PUBLISH_STATE: PublishRunState = {
  phase: "idle",
  withGit: false,
  withFleetPush: false,
  gitStatus: "idle",
  hostResults: [],
};

export interface RunKitPublishFlowArgs {
  rpc: Rpc;
  publishInput?: KitPublishInputDraft | null;
  targets: readonly PushTargetSpec[];
  onPushHost: HostPushExecutor;
  onStateChange: (next: PublishRunState) => void;
  onGitPublished?: (kit: HubKitGetOutput, hubSource: HubSourceInfo) => void;
  onHostSucceeded?: (serverId: string) => void;
  t?: TranslateFn;
}

export async function executeHostPushQueue(args: {
  targets: readonly PushTargetSpec[];
  previousResults?: readonly HostPushProgressItem[];
  baseState: PublishRunState;
  onPushHost: HostPushExecutor;
  onStateChange: (next: PublishRunState) => void;
  onHostSucceeded?: (serverId: string) => void;
  allowHomeAnchorServerId?: string;
  concurrency?: number;
  t?: TranslateFn;
}): Promise<PublishRunState> {
  const {
    targets,
    previousResults,
    baseState,
    onPushHost,
    onStateChange,
    onHostSucceeded,
    allowHomeAnchorServerId,
    concurrency = HOST_PUSH_CONCURRENCY,
    t,
  } = args;
  const tr = t ?? defaultZhTranslator;

  const targetIds = new Set(targets.map((t) => t.serverId));
  let results: HostPushProgressItem[] = previousResults
    ? previousResults.map((item) =>
        targetIds.has(item.serverId)
          ? {
              ...item,
              status: "pending" as const,
              message: undefined,
              needsAnchor: false,
            }
          : item,
      )
    : targets.map((t) => ({
        serverId: t.serverId,
        label: t.label,
        status: "pending" as const,
        overridePatch: t.overridePatch,
      }));

  let curState: PublishRunState = {
    ...baseState,
    phase: "running",
    withFleetPush: results.length > 0,
    hostResults: results,
  };
  onStateChange(curState);

  const updateItem = (serverId: string, patch: Partial<HostPushProgressItem>) => {
    results = results.map((item) =>
      item.serverId === serverId ? { ...item, ...patch } : item,
    );
    curState = { ...curState, hostResults: results };
    onStateChange(curState);
  };

  if (targets.length > 0) {
    const workerCount = Math.max(1, Math.min(concurrency, targets.length));
    let cursor = 0;
    const workers = Array.from({ length: workerCount }, async () => {
      while (cursor < targets.length) {
        const target = targets[cursor++];
        updateItem(target.serverId, { status: "running" });
        try {
          const res = await onPushHost(target.serverId, {
            allowHomeAnchor: allowHomeAnchorServerId === target.serverId,
            overridePatch: target.overridePatch,
          });
          updateItem(target.serverId, {
            status: res.ok ? "ok" : "failed",
            message: res.message,
            needsAnchor: Boolean(res.needsAnchor),
          });
          if (res.ok) {
            onHostSucceeded?.(target.serverId);
          }
        } catch (err) {
          updateItem(target.serverId, {
            status: "failed",
            message: localizeServerMessage(caughtMessage(err), "publish.hostSyncFailedDefault", tr),
            needsAnchor: false,
          });
        }
      }
    });
    await Promise.all(workers);
  }

  const finalState: PublishRunState = {
    ...curState,
    phase: "done",
    hostResults: results,
  };
  onStateChange(finalState);
  return finalState;
}

export async function runKitPublishFlow(args: RunKitPublishFlowArgs): Promise<PublishRunState> {
  const { rpc, publishInput, targets, onPushHost, onStateChange, onGitPublished, onHostSucceeded, t } =
    args;
  const tr = t ?? defaultZhTranslator;

  // Host-only push mode (no Git commit needed, works even when Git is read-only).
  if (!publishInput) {
    const baseState: PublishRunState = {
      phase: "running",
      withGit: false,
      withFleetPush: targets.length > 0,
      gitStatus: "idle",
      hostResults: [],
    };
    return executeHostPushQueue({
      targets,
      baseState,
      onPushHost,
      onStateChange,
      onHostSucceeded,
      t: tr,
    });
  }

  const runningGitState: PublishRunState = {
    phase: "running",
    withGit: true,
    withFleetPush: targets.length > 0,
    gitStatus: "running",
    hostResults: targets.map((t) => ({
      serverId: t.serverId,
      label: t.label,
      status: "pending",
      overridePatch: t.overridePatch,
    })),
  };
  onStateChange(runningGitState);

  let res: HubKitPublishOutput;
  try {
    res = await rpc(hubKitPublishRpc, normalizeKitPublishInput(publishInput));
  } catch (err) {
    const failedState: PublishRunState = {
      phase: "error",
      withGit: true,
      withFleetPush: targets.length > 0,
      gitStatus: "error",
      gitError: {
        code: "PUSH_FAILED",
        message: localizeServerMessage(caughtMessage(err), "publish.gitPublishFailedDefault", tr),
      },
      hostResults: [],
    };
    onStateChange(failedState);
    return failedState;
  }

  if (!res.ok) {
    const failedState: PublishRunState = {
      phase: "error",
      withGit: true,
      withFleetPush: targets.length > 0,
      gitStatus: "error",
      gitError: {
        code: res.code,
        message: resolvePublishErrorMessage(res.code, res.message, tr, "publish"),
        remoteRevision: res.remoteRevision,
      },
      hostResults: [],
    };
    onStateChange(failedState);
    return failedState;
  }

  onGitPublished?.(res.kit, res.hubSource);

  const afterGitState: PublishRunState = {
    phase: targets.length > 0 ? "running" : "done",
    withGit: true,
    withFleetPush: targets.length > 0,
    gitStatus: res.unchanged ? "unchanged" : "ok",
    commitShortSha: res.commitShortSha,
    newRevision: res.newRevision,
    hostResults: runningGitState.hostResults,
  };
  onStateChange(afterGitState);

  if (targets.length === 0) {
    return afterGitState;
  }

  return executeHostPushQueue({
    targets,
    baseState: afterGitState,
    onPushHost,
    onStateChange,
    onHostSucceeded,
    t: tr,
  });
}

export async function retryFailedHostPushes(args: {
  currentState: PublishRunState;
  targetServerId?: string;
  allowHomeAnchor?: boolean;
  onPushHost: HostPushExecutor;
  onStateChange: (next: PublishRunState) => void;
  onHostSucceeded?: (serverId: string) => void;
  t?: TranslateFn;
}): Promise<PublishRunState> {
  const {
    currentState,
    targetServerId,
    allowHomeAnchor,
    onPushHost,
    onStateChange,
    onHostSucceeded,
    t,
  } = args;

  const failedItems = currentState.hostResults.filter((item) =>
    targetServerId ? item.serverId === targetServerId : item.status === "failed",
  );
  if (failedItems.length === 0) return currentState;

  return executeHostPushQueue({
    targets: failedItems.map((item) => ({
      serverId: item.serverId,
      label: item.label,
      overridePatch: item.overridePatch,
    })),
    previousResults: currentState.hostResults,
    baseState: currentState,
    onPushHost,
    onStateChange,
    onHostSucceeded,
    allowHomeAnchorServerId: allowHomeAnchor ? targetServerId : undefined,
    t,
  });
}
