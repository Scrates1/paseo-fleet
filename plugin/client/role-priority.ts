import { useSettings } from "@getpaseo/plugin/client";
import { workerTargetSettings } from "../shared/settings.ts";
import { useState } from "react";
import type { HubKitGetOutput } from "../shared/contracts.ts";
import type { KitProfile } from "../shared/kit-profile.ts";
import {
  ROUTE_PROFILE_ID_RE, ROUTE_ROLES, isRouteCandidate, validateRoleRoutes, type RoleRoutes, type RouteRole,
} from "../shared/role-routes.ts";

export interface PriorityDraft {
  role: RouteRole;
  picker: boolean;
  discarding: boolean;
  reset: boolean;
  overridden: boolean;
  original: RoleRoutes;
  routes: RoleRoutes;
  repository: string;
  branch: string;
  baseRevision: string | null;
  effectiveRevision: string;
}

type PriorityAction =
  | { type: "select"; role: RouteRole }
  | { type: "discard" | "reset" | "picker" }
  | { type: "move"; id: string; delta: -1 | 1 }
  | { type: "add" | "remove"; id: string };

export function isSelectableCandidate(profile: KitProfile) {
  return ROUTE_PROFILE_ID_RE.test(profile.id) && isRouteCandidate(profile);
}

function editCandidates(
  draft: PriorityDraft,
  action: Extract<PriorityAction, { id: string }>,
  kit: HubKitGetOutput,
): PriorityDraft {
  const { role, routes } = draft;
  const ids = [...routes.roles[role]];
  const index = ids.indexOf(action.id);
  if (action.type === "add") {
    const profile = kit.profiles.find((p) => p.id === action.id);
    if (index >= 0 || ids.length >= 50 || !profile || !isSelectableCandidate(profile)) return draft;
    ids.push(action.id);
  } else if (action.type === "move") {
    const to = index + action.delta;
    if (index < 0 || to < 0 || to >= ids.length) return draft;
    [ids[to], ids[index]] = [ids[index], ids[to]];
  } else {
    if (index < 0 || ids.length <= 1) return draft;
    ids.splice(index, 1);
  }
  return { ...draft, picker: false, routes: { ...routes, roles: { ...routes.roles, [role]: ids } } };
}

function changed(draft: PriorityDraft) {
  return draft.reset || ROUTE_ROLES.some((role) => {
    const ids = draft.routes.roles[role];
    const original = draft.original.roles[role];
    return ids.length !== original.length || ids.some((id, i) => id !== original[i]);
  });
}

function isStale(draft: PriorityDraft, kit: HubKitGetOutput | null) {
  return !kit?.roleRoutes || !draft.effectiveRevision || kit.stale || kit.upstream?.stale ||
    kit.repository !== draft.repository || kit.branch !== draft.branch ||
    kit.baseRevision !== draft.baseRevision || kit.effectiveRevision !== draft.effectiveRevision;
}

function isInvalid(draft: PriorityDraft, kit: HubKitGetOutput) {
  try {
    validateRoleRoutes(draft.routes, kit.profiles);
    return false;
  } catch {
    return true;
  }
}

/** Captures the effective (including upstream) revision when editing begins. */
export function useRolePriority(
  kit: HubKitGetOutput | null,
  writable: boolean,
  busy: boolean,
  remoteChanged: boolean,
) {
  const [draft, setDraft] = useState<PriorityDraft | null>(null);
  const workerTarget = useSettings(workerTargetSettings);
  const stale = Boolean(draft && (remoteChanged || isStale(draft, kit)));
  const canEdit = Boolean(writable && kit?.writable && kit.baseRevision &&
    kit.writableStatus !== "checking" && !stale && !busy);
  const invalid = Boolean(draft && kit && !draft.reset && isInvalid(draft, kit));
  const dirty = Boolean(draft && changed(draft));
  const canSave = canEdit && dirty && !invalid && !draft?.discarding;

  function open() {
    if (busy || draft || !kit?.roleRoutes) return;
    setDraft({
      role: "worker", picker: false, discarding: false, reset: false,
      original: kit.roleRoutes, routes: kit.roleRoutes, overridden: Boolean(kit.roleRoutesOverridden),
      repository: kit.repository, branch: kit.branch, baseRevision: kit.baseRevision,
      effectiveRevision: kit.effectiveRevision ?? "",
    });
  }

  function change(action: PriorityAction) {
    setDraft((prev) => {
      if (!prev || busy) return prev;
      if (action.type === "discard") return { ...prev, discarding: !prev.discarding, picker: false };
      if (prev.discarding) return prev;
      if (action.type === "select") return { ...prev, role: action.role, picker: false };
      if (!kit || !canEdit) return prev;
      if (action.type === "reset" && prev.overridden) return { ...prev, reset: !prev.reset, picker: false };
      if (prev.reset) return prev;
      if (action.type === "picker") return { ...prev, picker: !prev.picker };
      return "id" in action ? editCandidates(prev, action, kit) : prev;
    });
  }

  return { draft, workerTarget, canEdit, canSave, dirty, stale, invalid, open, change, close: () => setDraft(null) };
}
