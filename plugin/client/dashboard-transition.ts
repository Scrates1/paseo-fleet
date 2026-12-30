import type { useWorkspaceState, useWorkspaceKit } from "./dashboard-controller.ts";
import type { WorkspaceNav } from "./workspace-nav-rail.tsx";
import { nodeKey, type WorkflowLocation } from "./workflow-node-draft.ts";
import { pickWorkflowText } from "../shared/contracts.ts";

export type Destination = WorkspaceNav
  | { kind: "skill"; name?: string }
  | { kind: "sharedPrompt" }
  | { kind: "latest" | "personal" | "review" }
  | { kind: "device"; serverId: string };

type Workspace = ReturnType<typeof useWorkspaceState>;
type Kit = ReturnType<typeof useWorkspaceKit>;

export function flowRoleInfo(location: WorkflowLocation, id: string, data: Kit, workspace: Workspace) {
  const kit = data.kitStore.kit;
  const workflows = kit?.skillWorkflows ?? {};
  const draft = data.hiddenRestore.flow.ui.nodeDrafts[nodeKey(location)];
  const stage = workflows[location.skillName]?.modes.find((m) => m.id === location.modeId)
    ?.stages.find((item) => item.id === location.stageId);
  const stageName = draft?.name || (stage && pickWorkflowText(stage.name, workspace.upstreamLocale));
  const roles = new Set(Object.entries(kit?.roleRoutes?.roles ?? {})
    .filter(([, ids]) => ids.includes(id)).map(([role]) => role));
  const usageCount = Object.values(workflows).flatMap((flow) => flow.modes)
    .flatMap((mode) => mode.stages).filter((item) => roles.has(item.role)).length;
  return { usageCount, stageName };
}

function hasBlockingTransitionDraft(
  workspace: Workspace,
  data: Kit,
  leavingFlow: boolean,
): boolean {
  const reorderDirty = Boolean(data.roleReorder.orderModeActive && data.roleReorder.dirty);
  return Boolean(
    leavingFlow ||
      workspace.roleDirty ||
      data.promptDirty ||
      workspace.skillDirty ||
      data.managedHostDirty ||
      workspace.policySettingsDirty ||
      workspace.mcpDirty ||
      data.upstreamDirty ||
      reorderDirty,
  );
}

function closeOpenEditorsBeforeTransition(workspace: Workspace, data: Kit): void {
  if (workspace.roleEditor.open) workspace.setRoleEditor({ open: false });
  if (data.promptEditor.open) data.setPromptEditor({ open: false });
  if (workspace.skillEditor.open) workspace.setSkillEditor({ open: false, originalName: null });
  if (data.roleReorder.orderModeActive) data.roleReorder.cancel();
}

export function createTransition(workspace: Workspace, data: Kit, switchTab: (nav: WorkspaceNav) => void) {
  const { hiddenRestore: { flow }, roleReorder, kitStore } = data;
  const { activeNav, roleEditor, fleet, setPendingNav, setActiveNav, setRoleEditor, setSkillEditor } = workspace;

  function perform(destination: Destination) {
    setPendingNav(null);
    if (typeof destination === "string") return setActiveNav(destination);
    switch (destination.kind) {
      case "latest":
        return kitStore.applyRemoteUpdate();
      case "skill":
        return setSkillEditor(destination.name
          ? { open: true, originalName: destination.name }
          : { open: true, originalName: null, instanceKey: `skill_${workspace.nextCreateKeyRef.current++}` });
      case "sharedPrompt":
        setActiveNav("roles");
        return data.setPromptEditor({ open: true });
      case "device":
        setActiveNav("devices");
        return fleet.setManagedHost({ serverId: destination.serverId, initialTab: "models" });
      case "review":
        setActiveNav("skills");
        if (flow.ui.source) flow.reveal(flow.ui.source);
        return;
      case "personal":
        setActiveNav("roles");
        return setRoleEditor({
          open: true, mode: "create", intent: "personal", instanceKey: `personal_${workspace.nextCreateKeyRef.current++}`,
        });
    }
  }

  function canLeaveDuringSync() {
    return !workspace.policy.saving && !roleEditor.open && !data.promptEditor.open &&
      !workspace.skillEditor.open && !fleet.managedHost && !fleet.addHostOpen &&
      !workspace.mcpDirty && !workspace.policySettingsDirty && !data.upstreamDirty &&
      !roleReorder.orderModeActive;
  }

  function request(destination: Destination) {
    if (destination === activeNav) return switchTab(destination);
    if (flow.running && typeof destination === "string" && canLeaveDuringSync()) {
      setPendingNav(null);
      setActiveNav(destination);
      return;
    }
    if (fleet.publishInFlightRef.current || workspace.policy.saving || flow.running) {
      workspace.toast.error(workspace.t("nav.busySwitchError"));
      return;
    }
    if (typeof destination === "string" && (!flow.count || activeNav !== "skills")) {
      return switchTab(destination);
    }
    const leavingFlow = Boolean(
      flow.count && activeNav === "skills" && (typeof destination === "string" || destination.kind !== "review"),
    );
    if (hasBlockingTransitionDraft(workspace, data, leavingFlow)) {
      setPendingNav(destination);
      return;
    }
    closeOpenEditorsBeforeTransition(workspace, data);
    perform(destination);
  }

  function back() {
    setPendingNav(null);
    if (roleEditor.open && workspace.roleDirty) return;
    if (data.promptEditor.open && data.promptDirty) return;
    if (flow.first && activeNav === "skills") {
      setRoleEditor({ open: false });
      flow.reveal(flow.first);
    }
  }

  return { request, perform, back };
}
