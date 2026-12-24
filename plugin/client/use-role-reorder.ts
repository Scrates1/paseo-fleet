import { useMemo, useState } from "react";
import {
  sanitizeCommitMessage,
  type HubKitGetOutput,
  type HubKitPublishInput,
} from "../shared/contracts.ts";
import type { Rpc } from "../shared/remote-ops.ts";
import type { HostViewModel, HubSourceInfo } from "./fleet-model.ts";
import { createStaticTranslator, type TranslateFn } from "./i18n-resources.ts";
import { useRolePriority } from "./role-priority.ts";
import type { KitProfile } from "./kit-model.ts";
import type { HostPushExecutor, PushTargetSpec } from "./kit-publish-runner.ts";
import { useKitPublishController, type KitPublishController } from "./use-kit-publish.ts";

const defaultZhTranslator = createStaticTranslator("zh-CN");

export interface UseRoleReorderOptions {
  kit: HubKitGetOutput | null;
  writable: boolean;
  remoteChanged?: boolean;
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
  priority: ReturnType<typeof useRolePriority>;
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
 * Manages separate display-order and dispatch-priority drafts and publishes via `useKitPublishController`.
 * Called in Dashboard AFTER `useKitStore` so hook slot invariants remain intact.
 */
export function useRoleReorderController({
  kit,
  writable,
  remoteChanged = false,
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

  const priority = useRolePriority(kit, writable, active || publish.isActive, remoteChanged);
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
    if (!writable || !kit || baseProfiles.length < 2 || priority.draft) return;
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
    priority.close();
    setActive(false);
    setOrderedIds([]);
    publish.reset();
  }

  async function save(withFleetPush: boolean) {
    const draft = priority.draft;
    if (!kit?.baseRevision || !writable || publish.isActive) return;
    if (draft ? !priority.canSave : !active || !dirty) return;
    // Send only the changed field. Neither action materializes inherited profiles.
    const publishInput: HubKitPublishInput = {
      baseRevision: kit.baseRevision,
      enablePaseoTools: kit.enablePaseoTools,
      ...(draft
        ? { roleRoutes: draft.reset ? null : draft.routes, roleRoutesBaseRevision: draft.effectiveRevision }
        : { profileOrder: orderedProfiles.map((p) => p.id) }),
      upsertedSkills: [],
      deletedSkills: [],
      commitMessage: sanitizeCommitMessage(draft ? "chore(kit): update dispatch priorities" : "chore(kit): reorder roles"),
    };
    const targets: PushTargetSpec[] = withFleetPush
      ? syncableHosts.map((m) => ({ serverId: m.host.serverId, label: m.host.label }))
      : [];

    await publish.run({
      publishInput,
      targets,
      successToast:
        targets.length > 0
          ? tr(draft ? "routing.synced" : "roles.reorderSavedAndSynced", { count: targets.length })
          : tr(draft ? "routing.saved" : "roles.reorderSavedOnly"),
      retrySuccessToast: tr(draft ? "routing.retried" : "roles.reorderRetrySuccess"),
      onAllSucceeded: () => cancel(true),
    });
  }

  return {
    priority,
    active: active || Boolean(priority.draft),
    dirty: (dirty || priority.dirty) && (publish.state.phase === "idle" || publish.state.phase === "error"),
    orderedProfiles,
    publish,
    enter,
    move,
    cancel,
    save,
  };
}
