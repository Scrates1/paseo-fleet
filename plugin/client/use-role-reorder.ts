import { useMemo, useState } from "react";
import { copyText } from "@getpaseo/plugin/client/ui";
import {
  sanitizeCommitMessage,
  type HubKitGetOutput,
  type HubKitPublishInput,
} from "../shared/contracts.ts";
import type { Rpc } from "../shared/remote-ops.ts";
import type { HostViewModel, HubSourceInfo } from "./fleet-model.ts";
import { createStaticTranslator, type TranslateFn } from "./i18n-resources.ts";
import type { FleetCatalogAggregate, KitProfile } from "./kit-model.ts";
import type { HostPushExecutor, PushTargetSpec } from "./kit-publish-runner.ts";
import {
  buildPriorityPublishInput,
  serializePriorityBackup,
  type PriorityDraft,
} from "./role-candidate-model.ts";
import { useRolePriority, type RolePriorityController } from "./role-priority.ts";
import { useKitPublishController, type KitPublishController } from "./use-kit-publish.ts";

const defaultZhTranslator = createStaticTranslator("zh-CN");

function applyProfileOrder(baseProfiles: readonly KitProfile[], orderedIds: readonly string[]) {
  const byId = new Map(baseProfiles.map((profile) => [profile.id, profile]));
  const out: KitProfile[] = [];
  const seen = new Set<string>();
  for (const id of orderedIds) {
    const found = byId.get(id);
    if (found && !seen.has(id)) {
      out.push(found);
      seen.add(id);
    }
  }
  for (const profile of baseProfiles) {
    if (!seen.has(profile.id)) out.push(profile);
  }
  return out;
}

function isOrderModeDirty(
  orderModeActive: boolean,
  orderedProfiles: readonly KitProfile[],
  baseProfiles: readonly KitProfile[],
) {
  if (!orderModeActive || orderedProfiles.length !== baseProfiles.length) return false;
  return orderedProfiles.some((profile, index) => profile.id !== baseProfiles[index]?.id);
}

function selectSyncableHosts(hostModels: readonly HostViewModel[]) {
  return hostModels.filter(
    (model) => !model.excluded && model.online && model.host.hasRealServerId && !model.hubPushPaused,
  );
}

function buildOrderPublishInput(kit: HubKitGetOutput, orderedProfiles: readonly KitProfile[]) {
  return {
    baseRevision: kit.baseRevision ?? "",
    enablePaseoTools: kit.enablePaseoTools,
    profileOrder: orderedProfiles.map((profile) => profile.id),
    upsertedSkills: [],
    deletedSkills: [],
    commitMessage: sanitizeCommitMessage("chore(kit): reorder roles"),
  } satisfies HubKitPublishInput;
}

function backupToClipboard(
  kit: HubKitGetOutput,
  draft: PriorityDraft,
  toast: UseRoleReorderOptions["toast"],
  t: TranslateFn,
) {
  const payload = serializePriorityBackup(kit, draft);
  void copyText(JSON.stringify(payload, null, 2))
    .then(() => toast.show(t("routing.copiedDraftBackup")))
    .catch(() => toast.error(t("common.copyFailed")));
}

interface RunReorderSaveOptions {
  kit: HubKitGetOutput;
  draft: PriorityDraft | null;
  priority: RoleReorderController["priority"];
  publish: KitPublishController;
  orderModeActive: boolean;
  orderModeDirty: boolean;
  orderedProfiles: readonly KitProfile[];
  writable: boolean;
  withFleetPush: boolean;
  syncableHosts: readonly HostViewModel[];
  tr: TranslateFn;
  onAllSucceeded: () => void;
}

async function runReorderSave(options: RunReorderSaveOptions) {
  const { kit, draft, priority, publish, orderModeActive, orderModeDirty, writable } = options;
  if (!kit.baseRevision || !writable || publish.isActive) return;
  if (draft ? !priority.canSave : !orderModeActive || !orderModeDirty) return;
  const publishInput: HubKitPublishInput = draft
    ? buildPriorityPublishInput(kit, draft)
    : buildOrderPublishInput(kit, options.orderedProfiles);
  const targets: PushTargetSpec[] = options.withFleetPush
    ? options.syncableHosts.map((model) => ({ serverId: model.host.serverId, label: model.host.label }))
    : [];
  await publish.run({
    publishInput,
    targets,
    successToast:
      targets.length > 0
        ? options.tr(draft ? "routing.synced" : "roles.reorderSavedAndSynced", { count: targets.length })
        : options.tr(draft ? "routing.saved" : "roles.reorderSavedOnly"),
    retrySuccessToast: options.tr(draft ? "routing.retried" : "roles.reorderRetrySuccess"),
    onAllSucceeded: options.onAllSucceeded,
  });
}

function reorderIsDirty(
  orderModeDirty: boolean,
  priority: RolePriorityController,
  publish: KitPublishController,
) {
  const changed = orderModeDirty || priority.hasDraftChanges || priority.inlineDirty;
  return changed && (publish.state.phase === "idle" || publish.state.phase === "error");
}

function reorderIsActive(
  orderModeActive: boolean,
  priority: RolePriorityController,
  publish: KitPublishController,
) {
  return orderModeActive || Boolean(priority.draft) || priority.inlineOpen || publish.isActive;
}

export interface UseRoleReorderOptions {
  kit: HubKitGetOutput | null;
  writable: boolean;
  remoteChanged?: boolean;
  hostModels: readonly HostViewModel[];
  fleetCatalog?: FleetCatalogAggregate;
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
  orderModeActive: boolean;
  active: boolean;
  dirty: boolean;
  orderedProfiles: readonly KitProfile[];
  publish: KitPublishController;
  enter: () => void;
  move: (index: number, delta: -1 | 1) => void;
  cancel: (force?: boolean) => void;
  save: (withFleetPush: boolean) => Promise<void>;
  copyPriorityBackup: () => void;
}

/**
 * Owns the display-order draft, the dispatch-priority draft, and their atomic publishes.
 * Called in Dashboard AFTER `useKitStore` so hook slot invariants remain intact.
 */
export function useRoleReorderController({
  kit,
  writable,
  remoteChanged = false,
  hostModels,
  fleetCatalog,
  rpc,
  onPublishBusyChange,
  onGitPublished,
  onPushHost,
  isProgressVisible,
  toast,
  t,
}: UseRoleReorderOptions): RoleReorderController {
  const tr = t ?? defaultZhTranslator;
  const [orderModeActive, setOrderModeActive] = useState(false);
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

  const priority = useRolePriority({
    kit,
    writable,
    busy: orderModeActive || publish.isActive,
    remoteChanged,
    fleetCatalog,
    hostModels,
    t: tr,
  });
  const baseProfiles: KitProfile[] = (kit?.profiles ?? []) as KitProfile[];

  const orderedProfiles = useMemo(() => {
    if (!orderModeActive || orderedIds.length === 0) return baseProfiles;
    return applyProfileOrder(baseProfiles, orderedIds);
  }, [orderModeActive, orderedIds, baseProfiles]);

  const orderModeDirty = useMemo(() => {
    return isOrderModeDirty(orderModeActive, orderedProfiles, baseProfiles);
  }, [orderModeActive, orderedProfiles, baseProfiles]);

  const syncableHosts = useMemo(() => selectSyncableHosts(hostModels), [hostModels]);

  function enter() {
    if (!writable || !kit || baseProfiles.length < 2) return;
    if (priority.hasDraftChanges || priority.inlineOpen) return;
    setOrderedIds(baseProfiles.map((p) => p.id));
    publish.reset();
    setOrderModeActive(true);
  }

  function move(index: number, delta: -1 | 1) {
    if (!orderModeActive || publish.isRunning) return;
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
    setOrderModeActive(false);
    setOrderedIds([]);
    publish.reset();
  }

  function copyPriorityBackup() {
    const draft = priority.draft;
    if (!draft || !kit) return;
    backupToClipboard(kit, draft, toast, tr);
  }

  async function save(withFleetPush: boolean) {
    if (!kit) return;
    await runReorderSave({
      kit,
      draft: priority.draft,
      priority,
      publish,
      orderModeActive,
      orderModeDirty,
      orderedProfiles,
      writable,
      withFleetPush,
      syncableHosts,
      tr,
      onAllSucceeded: () => cancel(true),
    });
  }

  const dirty = reorderIsDirty(orderModeDirty, priority, publish);
  const active = reorderIsActive(orderModeActive, priority, publish);

  return {
    priority,
    orderModeActive,
    active,
    dirty,
    orderedProfiles,
    publish,
    enter,
    move,
    cancel,
    save,
    copyPriorityBackup,
  };
}
