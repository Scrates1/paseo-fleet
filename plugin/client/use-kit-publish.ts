import { useEffect, useRef, useState } from "react";
import type { HubKitGetOutput } from "../shared/contracts.ts";
import type { Rpc } from "../shared/remote-ops.ts";
import type { HubSourceInfo } from "./fleet-model.ts";
import { createStaticTranslator, type TranslateFn } from "./i18n-resources.ts";
import {
  IDLE_PUBLISH_STATE,
  retryFailedHostPushes,
  runKitPublishFlow,
  type HostPushExecutor,
  type KitPublishInputDraft,
  type PublishRunState,
  type PushTargetSpec,
} from "./kit-publish-runner.ts";

const defaultZhTranslator = createStaticTranslator("zh-CN");
const VISIBILITY_CALLBACKS = new WeakMap<object, (() => boolean) | undefined>();

export interface UseKitPublishOptions {
  rpc: Rpc;
  onPublishBusyChange: (busy: boolean) => void;
  onGitPublished: (kit: HubKitGetOutput, hubSource: HubSourceInfo) => void;
  onPushHost: HostPushExecutor;
  isProgressVisible?: () => boolean;
  toast: { show: (message: string) => void; error: (message: string) => void };
  t?: TranslateFn;
}

export interface KitPublishInvocation {
  publishInput: KitPublishInputDraft | null;
  targets: PushTargetSpec[];
  onHostSucceeded?: (serverId: string) => void;
  onAllSucceeded?: (finalState: PublishRunState) => void;
  successToast?: string | ((finalState: PublishRunState) => string);
  retrySuccessToast?: string;
}

export interface KitPublishController {
  state: PublishRunState;
  isRunning: boolean;
  isGitSaving: boolean;
  isActive: boolean;
  run: (invocation: KitPublishInvocation) => Promise<PublishRunState | null>;
  retryFailed: (targetServerId?: string, allowHomeAnchor?: boolean) => Promise<PublishRunState | null>;
  retryGit: () => Promise<PublishRunState | null>;
  reset: () => void;
}

/**
 * Shared publish/sync/retry controller used by RoleEditBody, SkillEditorBody, SettingsView, and Role Reorder.
 * Uses synchronous stateRef + monotonic runGenRef + mountedRef to prevent stale retry closures,
 * while allowing Stage-2 host pushes to finish cleanly in the background if the user switches tabs.
 */
export function useKitPublishController({
  rpc,
  onPublishBusyChange,
  onGitPublished,
  onPushHost,
  isProgressVisible,
  toast,
  t,
}: UseKitPublishOptions): KitPublishController {
  const tr = t ?? defaultZhTranslator;
  const [state, setState] = useState<PublishRunState>(IDLE_PUBLISH_STATE);
  const stateRef = useRef<PublishRunState>(IDLE_PUBLISH_STATE);
  const busyRef = useRef(false);
  const runGenRef = useRef(0);
  const mountedRef = useRef(true);
  const lastInvocationRef = useRef<KitPublishInvocation | null>(null);
  const onPushHostRef = useRef<HostPushExecutor>(onPushHost);

  VISIBILITY_CALLBACKS.set(mountedRef, isProgressVisible);
  stateRef.current = state;
  onPushHostRef.current = onPushHost;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const isActiveRun = (gen: number) => runGenRef.current === gen;
  const isMountedCurrentRun = (gen: number) => mountedRef.current && runGenRef.current === gen;

  const commitStateForRun = (gen: number) => (next: PublishRunState) => {
    if (!isMountedCurrentRun(gen)) return;
    stateRef.current = next;
    setState(next);
  };

  const handleSuccessIfClean = (
    gen: number,
    finalState: PublishRunState,
    invocation: KitPublishInvocation | null,
    overrideToast?: string,
  ) => {
    if (!isActiveRun(gen)) return;
    const failedCount = finalState.hostResults.filter((h) => h.status === "failed").length;
    const okCount = finalState.hostResults.filter((h) => h.status === "ok").length;
    if (finalState.phase === "done" && failedCount === 0) {
      const msg =
        overrideToast ??
        (typeof invocation?.successToast === "function"
          ? invocation.successToast(finalState)
          : invocation?.successToast);
      if (msg) toast.show(msg);
      if (mountedRef.current) {
        invocation?.onAllSucceeded?.(finalState);
      }
    } else if (finalState.phase === "done" && failedCount > 0) {
      const checkVisible = VISIBILITY_CALLBACKS.get(mountedRef);
      const panelVisible = mountedRef.current && (checkVisible ? checkVisible() : true);
      if (!panelVisible) {
        toast.error(
          tr("devices.batchPartialFailed", {
            succeeded: okCount,
            failed: failedCount,
          }),
        );
      }
    }
  };

  async function run(invocation: KitPublishInvocation): Promise<PublishRunState | null> {
    if (busyRef.current) return null;
    const gen = ++runGenRef.current;
    lastInvocationRef.current = invocation;
    busyRef.current = true;
    let gitBusyHeld = Boolean(invocation.publishInput);
    if (gitBusyHeld) {
      onPublishBusyChange(true);
    }
    const releaseGitBusy = () => {
      if (gitBusyHeld) {
        gitBusyHeld = false;
        onPublishBusyChange(false);
      }
    };
    try {
      const finalState = await runKitPublishFlow({
        rpc,
        publishInput: invocation.publishInput,
        targets: invocation.targets,
        onPushHost: (serverId, opts) => onPushHostRef.current(serverId, opts),
        onStateChange: commitStateForRun(gen),
        onGitPublished: (kit, hubSource) => {
          releaseGitBusy();
          if (isActiveRun(gen)) onGitPublished(kit, hubSource);
        },
        onHostSucceeded: (sid) => {
          if (isActiveRun(gen)) invocation.onHostSucceeded?.(sid);
        },
        t: tr,
      });
      releaseGitBusy();
      handleSuccessIfClean(gen, finalState, invocation);
      return finalState;
    } finally {
      releaseGitBusy();
      busyRef.current = false;
    }
  }

  async function retryFailed(
    targetServerId?: string,
    allowHomeAnchor = false,
  ): Promise<PublishRunState | null> {
    if (busyRef.current) return null;
    const gen = ++runGenRef.current;
    const inv = lastInvocationRef.current;
    busyRef.current = true;
    try {
      const finalState = await retryFailedHostPushes({
        currentState: stateRef.current,
        targetServerId,
        allowHomeAnchor,
        onPushHost: (serverId, opts) => onPushHostRef.current(serverId, opts),
        onStateChange: commitStateForRun(gen),
        onHostSucceeded: (sid) => {
          if (isActiveRun(gen)) inv?.onHostSucceeded?.(sid);
        },
        t: tr,
      });
      handleSuccessIfClean(
        gen,
        finalState,
        inv,
        inv?.retrySuccessToast ?? tr("publish.retryHostSuccessToast"),
      );
      return finalState;
    } finally {
      busyRef.current = false;
    }
  }

  async function retryGit(): Promise<PublishRunState | null> {
    const inv = lastInvocationRef.current;
    if (!inv || busyRef.current) return null;
    const gen = ++runGenRef.current;
    busyRef.current = true;
    let gitBusyHeld = Boolean(inv.publishInput);
    if (gitBusyHeld) {
      onPublishBusyChange(true);
    }
    const releaseGitBusy = () => {
      if (gitBusyHeld) {
        gitBusyHeld = false;
        onPublishBusyChange(false);
      }
    };
    try {
      const finalState = await runKitPublishFlow({
        rpc,
        publishInput: inv.publishInput,
        targets: inv.targets,
        onPushHost: (serverId, opts) => onPushHostRef.current(serverId, opts),
        onStateChange: commitStateForRun(gen),
        onGitPublished: (kit, hubSource) => {
          releaseGitBusy();
          if (isActiveRun(gen)) onGitPublished(kit, hubSource);
        },
        onHostSucceeded: (sid) => {
          if (isActiveRun(gen)) inv.onHostSucceeded?.(sid);
        },
        t: tr,
      });
      releaseGitBusy();
      handleSuccessIfClean(
        gen,
        finalState,
        inv,
        inv.retrySuccessToast ?? tr("publish.retryGitSuccessToast"),
      );
      return finalState;
    } finally {
      releaseGitBusy();
      busyRef.current = false;
    }
  }

  function reset() {
    runGenRef.current++;
    lastInvocationRef.current = null;
    stateRef.current = IDLE_PUBLISH_STATE;
    setState(IDLE_PUBLISH_STATE);
  }

  return {
    state,
    isRunning: state.phase === "running",
    isGitSaving: state.phase === "running" && state.withGit && state.gitStatus === "running",
    isActive: state.phase !== "idle",
    run,
    retryFailed,
    retryGit,
    reset,
  };
}
