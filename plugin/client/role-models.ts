import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import type { HubKitGetOutput } from "../shared/contracts.ts";
import {
  ModelCandidateEntrySchema, modelCandidateKey, type ModelCandidateEntry, type RoleRoutes,
} from "../shared/role-routes.ts";
import type { KitProfile } from "./kit-model.ts";
import type { ModelConfigValue } from "./model-config-form.tsx";
import type { RoleEditViewProps } from "./role-edit-view.tsx";

type Entry = ModelCandidateEntry;
type Editor = { index: number; value: ModelConfigValue };
type Inputs = Pick<RoleEditViewProps, "kit" | "roleId" | "writable" | "remoteChanged"> & {
  roleForm: KitProfile;
  setRoleForm: Dispatch<SetStateAction<KitProfile>>;
  setFormError: Dispatch<SetStateAction<string | null>>;
  busy: boolean;
};

function snapshot(kit: HubKitGetOutput | null, id: string | null) {
  if (!kit) return null;
  const { baseRevision, effectiveRevision, repository, branch, roleRoutes } = kit;
  const map = roleRoutes?.modelCandidates;
  const original = id && map && Object.hasOwn(map, id) ? map[id] : undefined;
  return { baseRevision, effectiveRevision, repository, branch, roleRoutes, original };
}

type Snapshot = ReturnType<typeof snapshot>;

function staleSnapshot(source: Snapshot, { kit, remoteChanged }: Inputs) {
  if (!source?.roleRoutes?.modelCandidates && !kit?.roleRoutes?.modelCandidates) return false;
  return !source?.roleRoutes?.modelCandidates || !kit?.roleRoutes?.modelCandidates ||
    !source.baseRevision || !source.effectiveRevision || Boolean(remoteChanged || kit.stale || kit.upstream?.stale) ||
    source.repository !== kit.repository || source.branch !== kit.branch ||
    source.baseRevision !== kit.baseRevision || source.effectiveRevision !== kit.effectiveRevision;
}

function entryFor(value: Pick<KitProfile, "provider" | "model" | "thinkingOptionId">): Entry {
  const thinkingOptionId = value.thinkingOptionId?.trim();
  return { provider: value.provider.trim(), model: value.model.trim(), ...(thinkingOptionId ? { thinkingOptionId } : {}) };
}

function sameList(original: Entry[] | undefined, draft: Entry[] | undefined) {
  if (!original || !draft) return original === draft;
  return original.length === draft.length && original.every((entry, i) =>
    modelCandidateKey(entry) === modelCandidateKey(draft[i]));
}

type EditorIssue = "models.incomplete" | "models.invalid" | "models.duplicate";
function editorIssue(editor: Editor | null, rows: Entry[], restricted: boolean): EditorIssue | null {
  if (!editor) return null;
  const entry = entryFor(editor.value);
  if (!entry.model || !entry.provider) return "models.incomplete";
  if (restricted && !ModelCandidateEntrySchema.safeParse(entry).success) return "models.invalid";
  if (rows.some((row, i) => editor.index !== i && modelCandidateKey(row) === modelCandidateKey(entry))) {
    return "models.duplicate";
  }
  return null;
}

type ModelFields = { roleRoutes?: RoleRoutes; roleRoutesBaseRevision?: string };

// The role editor is keyed by profile ID. Never rebase an open draft on a background refresh.
export function useRoleModels(inputs: Inputs) {
  const { kit, roleId, roleForm, setRoleForm, setFormError, busy } = inputs;
  const [source, setSource] = useState(() => snapshot(kit, roleId));
  const [initialDefault] = useState(() => modelCandidateKey(entryFor(roleForm)));
  const [list, setList] = useState(source?.original);
  const [beforeReset, setBeforeReset] = useState<Entry[] | undefined>(undefined);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [modeOpen, setModeOpen] = useState(false);
  useEffect(() => {
    if (!kit || source) return;
    const loaded = snapshot(kit, roleId);
    setSource(loaded);
    setList(loaded?.original);
  }, [source, kit, roleId]);

  const supported = Boolean(source?.roleRoutes?.modelCandidates);
  const stale = staleSnapshot(source, inputs);
  const readOnly = Boolean(supported && (!kit?.writable || kit.writableStatus === "checking"));
  const locked = busy || stale || readOnly || !inputs.writable;
  const rows = list ?? [entryFor(roleForm)];
  const mapped = Boolean(roleId && source?.roleRoutes &&
    Object.values(source.roleRoutes.roles).some(ids => ids.includes(roleId)));
  const issue = editorIssue(editor, rows, mapped || Boolean(list) || editor?.index === rows.length);
  const defaultChanged = supported && initialDefault !== modelCandidateKey(entryFor(roleForm));
  const dirty = !sameList(source?.original, list);
  const editing = Boolean(editor);
  const blocked = stale || readOnly || editing;
  const canPin = supported && ModelCandidateEntrySchema.safeParse(rows[0]).success;

  function apply(next: Entry[] | undefined) {
    if (locked) return;
    if (next) {
      const { provider, model, thinkingOptionId } = next[0];
      setRoleForm((old) => ({ ...old, provider, model, thinkingOptionId }));
    }
    // Keep the last locally edited order for recovery, even after switching to role mapping.
    if (!next && list) setBeforeReset(list);
    setList(next);
    setEditor(null);
    setFormError(null);
  }

  function start(index: number) {
    if (locked || editor || index < 0 || index > rows.length || index >= 50) return;
    const value = rows[index] ?? { provider: rows[0].provider, model: "" };
    setModeOpen(false);
    setEditor({ index, value: { ...value, modeId: roleForm.modeId ?? "", thinkingOptionId: value.thinkingOptionId ?? "" } });
  }

  function update(next: ModelConfigValue) {
    if (locked || !editor) return;
    // Provider selection may suggest a new model and mode. Require a deliberate model choice.
    const value = next.provider === editor.value.provider ? next : { ...next, model: "", thinkingOptionId: "" };
    setEditor({ ...editor, value: { ...value, modeId: editor.value.modeId } });
  }

  function confirm() {
    if (locked || !editor || issue) return;
    const next = [...rows];
    next[editor.index] = entryFor(editor.value);
    if (list || next.length > 1) apply(next);
    else {
      setRoleForm((old) => ({ ...old, ...next[0], thinkingOptionId: next[0].thinkingOptionId }));
      apply(undefined);
    }
  }

  function reorder(index: number, action: -1 | 1 | "remove") {
    if (locked || editor || !list || list.length < 2 || !list[index]) return;
    const next = [...list];
    const [item] = next.splice(index, 1);
    if (action !== "remove") {
      if (!list[index + action]) return;
      next.splice(index + action, 0, item);
    }
    apply(next);
  }

  function fields(id: string, removing = false): ModelFields {
    const routes = source?.roleRoutes;
    if (!routes?.modelCandidates || stale || !source?.effectiveRevision) return {};
    // Don't pin inherited mappings when a user edits only the name, notes or role mode.
    if (removing ? !source.original : !dirty && !defaultChanged) return {};
    const modelCandidates = { ...routes.modelCandidates };
    if (removing || !list) delete modelCandidates[id];
    else modelCandidates[id] = list;
    return { roleRoutes: { ...routes, modelCandidates }, roleRoutesBaseRevision: source.effectiveRevision };
  }

  function discard() {
    setList(source?.original);
    setBeforeReset(undefined);
    setEditor(null);
    setModeOpen(false);
  }

  return {
    supported, stale, blocked, locked, mapped, rows, dirty, list, defaultChanged, editor, issue, canPin, modeOpen, setModeOpen,
    previousModelCandidates: !list && dirty ? beforeReset : undefined,
    start, update, confirm, reorder, discard, fields, cancel: () => setEditor(null),
    toggle: () => {
      if (!editor && (list || canPin)) apply(list ? undefined : rows);
    },
  };
}

export type RoleModels = ReturnType<typeof useRoleModels>;
