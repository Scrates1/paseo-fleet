import { useMemo, useState } from "react";
import {
  sanitizeCommitMessage,
  type HubKitGetOutput,
  type HubKitPublishInput,
} from "../shared/contracts.ts";
import type { Rpc } from "../shared/remote-ops.ts";
import type { HostViewModel, HubSourceInfo } from "./fleet-model.ts";
import { createStaticTranslator, type TranslateFn } from "./i18n-resources.ts";
import type { KitProfile } from "./kit-model.ts";
import type { HostPushExecutor, PushTargetSpec } from "./kit-publish-runner.ts";
import { useKitPublishController, type KitPublishController } from "./use-kit-publish.ts";

const defaultZhTranslator = createStaticTranslator("zh-CN");

export interface UseRoleReorderOptions {
  kit: HubKitGetOutput | null;
  writable: boolean;
  hostModels: readonly HostViewModel[];
  rpc: Rpc;
  onPublishBusyChange: (busy: boolean) => void;
  onGitPublished: (kit: HubKitGetOutput, hubSource: HubSourceInfo) => void;
  onPushHost: HostPushExecutor;
  isProgressVisible?: () => boolean;
  toast: { show: (message: string) => void; error: (message: string) => void };
  t?: TranslateFn;
}

export interface RoleReorderController {
  active: boolean;
  dirty: boolean;
  orderedProfiles: readonly KitProfile[];
  publish: KitPublishController;
  enter: () => void;
  move: (index: number, delta: -1 | 1) => void;
  cancel: (force?: boolean) => void;
  save: (withFleetPush: boolean) => Promise<void>;
}

/**
 * Manages Agent Role display-order editing & publishing via `useKitPublishController`.
 * Called in Dashboard AFTER `useKitStore` so hook slot invariants remain intact.
 */
export function useRoleReorderController({
  kit,
  writable,
  hostModels,
  rpc,
  onPublishBusyChange,
  onGitPublished,
  onPushHost,
  isProgressVisible,
  toast,
  t,
}: UseRoleReorderOptions): RoleReorderController {
  const tr = t ?? defaultZhTranslator;
  const [active, setActive] = useState(false);
  const [orderedIds, setOrderedIds] = useState<string[]>([]);

  const publish = useKitPublishController({
    rpc,
    onPublishBusyChange,
    onGitPublished,
    onPushHost,
    isProgressVisible,
    toast,
    t: tr,
  });

  const baseProfiles: KitProfile[] = (kit?.profiles ?? []) as KitProfile[];

  const orderedProfiles = useMemo(() => {
    if (!active || orderedIds.length === 0) return baseProfiles;
    const byId = new Map(baseProfiles.map((p) => [p.id, p]));
    const out: KitProfile[] = [];
    const seen = new Set<string>();
    for (const id of orderedIds) {
      const found = byId.get(id);
      if (found && !seen.has(id)) {
        out.push(found);
        seen.add(id);
      }
    }
    for (const p of baseProfiles) {
      if (!seen.has(p.id)) out.push(p);
    }
    return out;
  }, [active, orderedIds, baseProfiles]);

  const dirty = useMemo(() => {
    if (!active || orderedProfiles.length !== baseProfiles.length) return false;
    return orderedProfiles.some((p, idx) => p.id !== baseProfiles[idx]?.id);
  }, [active, orderedProfiles, baseProfiles]);

  const syncableHosts = useMemo(
    () =>
      hostModels.filter(
        (m) => !m.excluded && m.online && m.host.hasRealServerId && !m.hubPushPaused,
      ),
    [hostModels],
  );

  function enter() {
    if (!writable || !kit || baseProfiles.length < 2) return;
    setOrderedIds(baseProfiles.map((p) => p.id));
    publish.reset();
    setActive(true);
  }

  function move(index: number, delta: -1 | 1) {
    if (!active || publish.isRunning) return;
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= orderedProfiles.length) return;
    const next = orderedProfiles.map((p) => p.id);
    const [moved] = next.splice(index, 1);
    next.splice(nextIdx, 0, moved);
    setOrderedIds(next);
  }

  function cancel(force = false) {
    if (publish.isRunning && !force) {
      toast.error(tr("roles.reorderBusyError"));
      return;
    }
    setActive(false);
    setOrderedIds([]);
    publish.reset();
  }

  async function save(withFleetPush: boolean) {
    if (!active || !dirty || !kit || !writable || !kit.baseRevision) return;
    // Delta-first profileOrder publish: NEVER materializes untouched upstream roles into private overrides.
    const publishInput: HubKitPublishInput = {
      baseRevision: kit.baseRevision,
      enablePaseoTools: kit.enablePaseoTools,
      profileOrder: orderedProfiles.map((p) => p.id),
      upsertedSkills: [],
      deletedSkills: [],
      commitMessage: sanitizeCommitMessage("chore(kit): reorder roles"),
    };
    const targets: PushTargetSpec[] = withFleetPush
      ? syncableHosts.map((m) => ({ serverId: m.host.serverId, label: m.host.label }))
      : [];

    await publish.run({
      publishInput,
      targets,
      successToast:
        targets.length > 0
          ? tr("roles.reorderSavedAndSynced", { count: targets.length })
          : tr("roles.reorderSavedOnly"),
      retrySuccessToast: tr("roles.reorderRetrySuccess"),
      onAllSucceeded: () => {
        setActive(false);
        setOrderedIds([]);
        publish.reset();
      },
    });
  }

  return {
    active,
    dirty: dirty && (publish.state.phase === "idle" || publish.state.phase === "error"),
    orderedProfiles,
    publish,
    enter,
    move,
    cancel,
    save,
  };
}
