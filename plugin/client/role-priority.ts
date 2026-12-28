import { useState } from "react";
import type { HubKitGetOutput } from "../shared/contracts.ts";
import { validateRoleRoutes, type RoleRoutes, type RouteRole } from "../shared/role-routes.ts";
import type { HostViewModel } from "./fleet-model.ts";
import { createStaticTranslator, type TranslateFn } from "./i18n-resources.ts";
import type { FleetCatalogAggregate, KitProfile } from "./kit-model.ts";
import {
  EMPTY_CANDIDATE_FORM,
  MAX_ROLE_CANDIDATES,
  areCandidateFormsEqual,
  confirmInlineCandidate,
  createPriorityDraft,
  draftHasChanges,
  finalizeDraft,
  isSelectableCandidate,
  kitBaseProfiles,
  mergeProfilesWithStaged,
  withRoleIds,
  type CandidateFormValue,
  type InlineEditorState,
  type PriorityDraft,
} from "./role-candidate-model.ts";

export { isSelectableCandidate } from "./role-candidate-model.ts";
export type { CandidateFormValue, InlineEditorState, PriorityDraft } from "./role-candidate-model.ts";

const defaultZhTranslator = createStaticTranslator("zh-CN");

export interface UseRolePriorityOptions {
  kit: HubKitGetOutput | null;
  writable: boolean;
  busy: boolean;
  remoteChanged: boolean;
  fleetCatalog?: FleetCatalogAggregate;
  hostModels?: readonly HostViewModel[];
  t?: TranslateFn;
}

export type PriorityAction =
  | { type: "select"; role: RouteRole }
  | { type: "move"; id: string; delta: -1 | 1; role?: RouteRole }
  | { type: "remove"; id: string; role?: RouteRole }
  | { type: "add"; id: string; role?: RouteRole }
  | { type: "setPrimary"; id: string; role?: RouteRole }
  | { type: "reset" }
  | { type: "discard" };

export interface RolePriorityController {
  draft: PriorityDraft | null;
  selectedRole: RouteRole;
  inlineEditor: InlineEditorState | null;
  inlineOpen: boolean;
  inlineDirty: boolean;
  hasDraftChanges: boolean;
  canEdit: boolean;
  canSave: boolean;
  stale: boolean;
  invalid: boolean;
  effectiveProfiles: readonly KitProfile[];
  activeRoutes: RoleRoutes | null;
  selectRole: (role: RouteRole) => void;
  startAdd: (role?: RouteRole) => void;
  startEdit: (index: number, role?: RouteRole) => void;
  setInlineForm: (form: CandidateFormValue) => void;
  toggleInlineReuse: () => void;
  cancelInline: () => void;
  confirmInline: () => boolean;
  change: (action: PriorityAction) => void;
  restore: (snapshot: Pick<RolePriorityController, "draft" | "inlineEditor" | "selectedRole">) => void;
  close: () => void;
}

function isDraftStale(draft: PriorityDraft, kit: HubKitGetOutput | null): boolean {
  return (
    !kit?.roleRoutes ||
    !draft.effectiveRevision ||
    Boolean(kit.stale) ||
    Boolean(kit.upstream?.stale) ||
    kit.repository !== draft.repository ||
    kit.branch !== draft.branch ||
    kit.baseRevision !== draft.baseRevision ||
    kit.effectiveRevision !== draft.effectiveRevision
  );
}

function isInvalidRoutes(routes: RoleRoutes, profiles: readonly KitProfile[]): boolean {
  try {
    validateRoleRoutes(routes, profiles);
    return false;
  } catch {
    return true;
  }
}

function translateDynamic(t: TranslateFn, key: string, params?: Record<string, string>): string {
  return (t as unknown as (k: string, p?: Record<string, string>) => string)(key, params);
}

interface DeriveOptions {
  kit: HubKitGetOutput | null;
  draft: PriorityDraft | null;
  inlineEditor: InlineEditorState | null;
  writable: boolean;
  busy: boolean;
  remoteChanged: boolean;
  baseProfiles: readonly KitProfile[];
}

function derivePriorityState(options: DeriveOptions) {
  const { kit, draft, inlineEditor, writable, busy, remoteChanged, baseProfiles } = options;
  const effectiveProfiles = mergeProfilesWithStaged(baseProfiles, draft?.stagedProfiles);
  const stale = Boolean(draft && (remoteChanged || isDraftStale(draft, kit)));
  const canEdit = Boolean(
    writable && kit?.writable && kit.baseRevision && kit.writableStatus !== "checking" && !stale && !busy,
  );
  const activeRoutes = draft?.routes ?? kit?.roleRoutes ?? null;
  const invalid = Boolean(
    kit?.roleRoutes && !draft?.reset && activeRoutes && isInvalidRoutes(activeRoutes, effectiveProfiles),
  );
  const hasDraftChanges = draftHasChanges(draft, baseProfiles);
  const inlineOpen = inlineEditor !== null;
  const inlineDirty =
    inlineEditor !== null && !areCandidateFormsEqual(inlineEditor.form, inlineEditor.initialForm);
  const canSave = canEdit && hasDraftChanges && !invalid && !draft?.discarding && !inlineOpen;
  return {
    effectiveProfiles,
    stale,
    canEdit,
    activeRoutes,
    invalid,
    hasDraftChanges,
    inlineOpen,
    inlineDirty,
    canSave,
  };
}

function initialFormFor(profile: KitProfile | undefined): CandidateFormValue {
  if (!profile) return { ...EMPTY_CANDIDATE_FORM };
  return {
    provider: profile.provider,
    model: profile.model,
    modeId: profile.modeId ?? "",
    thinkingOptionId: profile.thinkingOptionId ?? "",
  };
}

function createInlineAdd(role: RouteRole): InlineEditorState {
  return {
    role,
    mode: "add",
    targetIndex: null,
    targetId: null,
    initialForm: { ...EMPTY_CANDIDATE_FORM },
    form: { ...EMPTY_CANDIDATE_FORM },
    reuseOpen: false,
    error: null,
  };
}

function createInlineEdit(role: RouteRole, index: number, id: string, profile?: KitProfile): InlineEditorState {
  const initial = initialFormFor(profile);
  return {
    role,
    mode: "edit",
    targetIndex: index,
    targetId: id,
    initialForm: { ...initial },
    form: { ...initial },
    reuseOpen: false,
    error: null,
  };
}

interface ApplyActionOptions {
  kit: HubKitGetOutput | null;
  prev: PriorityDraft | null;
  action: PriorityAction;
  selectedRole: RouteRole;
  baseProfiles: readonly KitProfile[];
  effectiveProfiles: readonly KitProfile[];
  canEdit: boolean;
}

function applyPriorityAction(options: ApplyActionOptions): PriorityDraft | null {
  const { kit, prev, action, selectedRole, baseProfiles, effectiveProfiles, canEdit } = options;
  if (action.type === "select" || !kit?.roleRoutes) return prev;
  const current = prev ?? createPriorityDraft(kit);
  if (!current) return prev;
  if (action.type === "discard") {
    return prev ? finalizeDraft({ ...current, discarding: !current.discarding }, baseProfiles) : prev;
  }
  if (current.discarding || !canEdit) return prev;
  if (action.type === "reset") {
    if (!current.overridden) return prev;
    return finalizeDraft({ ...current, reset: !current.reset }, baseProfiles);
  }
  const targetRole = "role" in action && action.role ? action.role : selectedRole;
  const ids = [...current.routes.roles[targetRole]];
  const index = ids.indexOf(action.id);
  if (action.type === "setPrimary") {
    const profile = effectiveProfiles.find((entry) => entry.id === action.id);
    if (!profile || !isSelectableCandidate(profile)) return prev;
    if (index === 0) return prev;
    const without = ids.filter((entryId) => entryId !== action.id);
    if (index < 0 && without.length >= MAX_ROLE_CANDIDATES) return prev;
    const reordered = [action.id, ...without];
    return finalizeDraft({ ...current, routes: withRoleIds(current.routes, targetRole, reordered) }, baseProfiles);
  }
  if (action.type === "add") {
    if (index >= 0 || ids.length >= MAX_ROLE_CANDIDATES) return prev;
    const profile = effectiveProfiles.find((entry) => entry.id === action.id);
    if (!profile || !isSelectableCandidate(profile)) return prev;
    ids.push(action.id);
  } else if (action.type === "move") {
    const to = index + action.delta;
    if (index < 0 || to < 0 || to >= ids.length) return prev;
    [ids[to], ids[index]] = [ids[index], ids[to]];
  } else {
    if (index < 0 || ids.length <= 1) return prev;
    ids.splice(index, 1);
  }
  return finalizeDraft({ ...current, routes: withRoleIds(current.routes, targetRole, ids) }, baseProfiles);
}

/** Clean-live-first priority controller; a draft is only created by an actual mutation. */
export function useRolePriority(options: UseRolePriorityOptions): RolePriorityController {
  const { kit, writable, busy, remoteChanged, fleetCatalog, hostModels, t } = options;
  const tr = t ?? defaultZhTranslator;
  const [draft, setDraft] = useState<PriorityDraft | null>(null);
  const [selectedRole, setSelectedRole] = useState<RouteRole>("worker");
  const [inlineEditor, setInlineEditor] = useState<InlineEditorState | null>(null);
  const baseProfiles = kitBaseProfiles(kit);
  const derived = derivePriorityState({ kit, draft, inlineEditor, writable, busy, remoteChanged, baseProfiles });

  function selectRole(role: RouteRole) {
    setInlineEditor(null);
    setSelectedRole(role);
  }

  function startAdd(roleOverride?: RouteRole) {
    if (!derived.canEdit || busy) return;
    const targetRole = roleOverride ?? selectedRole;
    if (roleOverride && roleOverride !== selectedRole) setSelectedRole(roleOverride);
    const ids = derived.activeRoutes?.roles[targetRole] ?? [];
    if (ids.length >= MAX_ROLE_CANDIDATES) return;
    setInlineEditor(createInlineAdd(targetRole));
  }

  function startEdit(index: number, roleOverride?: RouteRole) {
    if (!derived.canEdit || busy || !kit?.roleRoutes) return;
    const targetRole = roleOverride ?? selectedRole;
    if (roleOverride && roleOverride !== selectedRole) setSelectedRole(roleOverride);
    const routes = draft?.routes ?? kit.roleRoutes;
    const id = routes.roles[targetRole][index];
    if (!id) return;
    const profile = derived.effectiveProfiles.find((entry) => entry.id === id);
    setInlineEditor(createInlineEdit(targetRole, index, id, profile));
  }

  function confirmInline(): boolean {
    if (!kit || !inlineEditor || busy || !derived.canEdit || draft?.discarding) return false;
    const result = confirmInlineCandidate({
      kit,
      draft,
      editor: inlineEditor,
      catalog: fleetCatalog,
      hostModels,
      t: tr,
    });
    if (!result.ok) {
      const message = translateDynamic(tr, result.errorKey, result.errorParams);
      setInlineEditor({ ...inlineEditor, error: message, reuseOpen: false });
      return false;
    }
    setDraft(result.draft);
    setInlineEditor(null);
    return true;
  }

  function change(action: PriorityAction) {
    if (action.type === "select") {
      selectRole(action.role);
      return;
    }
    if ("role" in action && action.role && action.role !== selectedRole) {
      setSelectedRole(action.role);
    }
    setInlineEditor(null);
    setDraft((prev) =>
      busy
        ? prev
        : applyPriorityAction({
            kit,
            prev,
            action,
            selectedRole,
            baseProfiles,
            effectiveProfiles: derived.effectiveProfiles,
            canEdit: derived.canEdit,
          }),
    );
  }

  return {
    draft,
    selectedRole,
    inlineEditor,
    inlineOpen: derived.inlineOpen,
    inlineDirty: derived.inlineDirty,
    hasDraftChanges: derived.hasDraftChanges,
    canEdit: derived.canEdit,
    canSave: derived.canSave,
    stale: derived.stale,
    invalid: derived.invalid,
    effectiveProfiles: derived.effectiveProfiles,
    activeRoutes: derived.activeRoutes,
    selectRole,
    startAdd,
    startEdit,
    setInlineForm: (form: CandidateFormValue) =>
      setInlineEditor((prev) => (prev ? { ...prev, form, error: null } : prev)),
    toggleInlineReuse: () =>
      setInlineEditor((prev) => (prev ? { ...prev, reuseOpen: !prev.reuseOpen } : prev)),
    cancelInline: () => setInlineEditor(null),
    confirmInline,
    change,
    restore: (snapshot) => {
      setDraft(snapshot.draft);
      setInlineEditor(snapshot.inlineEditor);
      setSelectedRole(snapshot.selectedRole);
    },
    close: () => {
      setDraft(null);
      setInlineEditor(null);
    },
  };
}
