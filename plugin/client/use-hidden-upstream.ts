import { useMemo, useState } from "react";
import {
  sanitizeCommitMessage,
  type HubKitGetOutput,
} from "../shared/contracts.ts";
import type { Rpc } from "../shared/remote-ops.ts";
import type { HostViewModel, HubSourceInfo } from "./fleet-model.ts";
import { createStaticTranslator, type TranslateFn } from "./i18n-resources.ts";
import type { HostPushExecutor, KitPublishInputDraft, PushTargetSpec } from "./kit-publish-runner.ts";
import { useKitPublishController, type KitPublishController } from "./use-kit-publish.ts";

const defaultZhTranslator = createStaticTranslator("zh-CN");

export interface UseHiddenUpstreamOptions {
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

export interface HiddenUpstreamController {
  rolesExpanded: boolean;
  toggleRolesExpanded: () => void;
  confirmRoleId: string | null;
  setConfirmRoleId: (id: string | null) => void;
  skillsExpanded: boolean;
  toggleSkillsExpanded: () => void;
  confirmSkillName: string | null;
  setConfirmSkillName: (name: string | null) => void;
  activeKind: "role" | "skill" | null;
  publish: KitPublishController;
  restoreRole: (roleId: string, roleName: string, withFleetPush: boolean) => Promise<void>;
  restoreSkill: (skillName: string, withFleetPush: boolean) => Promise<void>;
  dismiss: () => void;
  reset: () => void;
}

/**
 * Manages collapsible Hidden Upstream Roles / Skills sections and delta-first restore publishes.
 * Owned by Dashboard so RolesView & SkillsView remain strictly stateless (0 hooks).
 */
export function useHiddenUpstreamController({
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
}: UseHiddenUpstreamOptions): HiddenUpstreamController {
  const tr = t ?? defaultZhTranslator;
  const [rolesExpanded, setRolesExpanded] = useState(false);
  const [confirmRoleId, setConfirmRoleId] = useState<string | null>(null);
  const [skillsExpanded, setSkillsExpanded] = useState(false);
  const [confirmSkillName, setConfirmSkillName] = useState<string | null>(null);
  const [activeKind, setActiveKind] = useState<"role" | "skill" | null>(null);

  const publish = useKitPublishController({
    rpc,
    onPublishBusyChange,
    onGitPublished,
    onPushHost,
    isProgressVisible,
    toast,
    t: tr,
  });

  const syncableHosts = useMemo(
    () =>
      hostModels.filter(
        (m) => !m.excluded && m.online && m.host.hasRealServerId && !m.hubPushPaused,
      ),
    [hostModels],
  );

  async function restoreRole(roleId: string, roleName: string, withFleetPush: boolean) {
    if (!kit || !writable || !kit.baseRevision || publish.isRunning) return;
    setConfirmRoleId(null);
    setActiveKind("role");
    const remaining = (kit.disabledUpstreamProfiles ?? [])
      .map((p) => p.id)
      .filter((id) => id !== roleId);
    const publishInput: KitPublishInputDraft = {
      baseRevision: kit.baseRevision,
      enablePaseoTools: kit.enablePaseoTools,
      disabledUpstreamProfiles: remaining,
      upsertedSkills: [],
      deletedSkills: [],
      commitMessage: sanitizeCommitMessage(`chore(kit): restore upstream role ${roleId}`),
    };
    const targets: PushTargetSpec[] = withFleetPush
      ? syncableHosts.map((m) => ({ serverId: m.host.serverId, label: m.host.label }))
      : [];
    await publish.run({
      publishInput,
      targets,
      successToast:
        targets.length > 0
          ? tr("provenance.restoredRoleAndSynced", { name: roleName, count: targets.length })
          : tr("provenance.restoredRoleOnly", { name: roleName }),
      retrySuccessToast: tr("provenance.restoreSuccessRetry"),
      onAllSucceeded: () => {
        setActiveKind(null);
        publish.reset();
      },
    });
  }

  async function restoreSkill(skillName: string, withFleetPush: boolean) {
    if (!kit || !writable || !kit.baseRevision || publish.isRunning) return;
    setConfirmSkillName(null);
    setActiveKind("skill");
    const remaining = (kit.disabledUpstreamSkills ?? [])
      .map((s) => s.name)
      .filter((name) => name !== skillName);
    const publishInput: KitPublishInputDraft = {
      baseRevision: kit.baseRevision,
      enablePaseoTools: kit.enablePaseoTools,
      disabledUpstreamSkills: remaining,
      upsertedSkills: [],
      deletedSkills: [],
      commitMessage: sanitizeCommitMessage(`chore(kit): restore upstream skill ${skillName}`),
    };
    const targets: PushTargetSpec[] = withFleetPush
      ? syncableHosts.map((m) => ({ serverId: m.host.serverId, label: m.host.label }))
      : [];
    await publish.run({
      publishInput,
      targets,
      successToast:
        targets.length > 0
          ? tr("provenance.restoredSkillAndSynced", { name: skillName, count: targets.length })
          : tr("provenance.restoredSkillOnly", { name: skillName }),
      retrySuccessToast: tr("provenance.restoreSuccessRetry"),
      onAllSucceeded: () => {
        setActiveKind(null);
        publish.reset();
      },
    });
  }

  function dismiss() {
    setActiveKind(null);
    publish.reset();
  }

  function reset() {
    setConfirmRoleId(null);
    setConfirmSkillName(null);
    setActiveKind(null);
    publish.reset();
  }

  return {
    rolesExpanded,
    toggleRolesExpanded: () => setRolesExpanded((v) => !v),
    confirmRoleId,
    setConfirmRoleId,
    skillsExpanded,
    toggleSkillsExpanded: () => setSkillsExpanded((v) => !v),
    confirmSkillName,
    setConfirmSkillName,
    activeKind,
    publish,
    restoreRole,
    restoreSkill,
    dismiss,
    reset,
  };
}
