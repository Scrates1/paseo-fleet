import {
  sanitizeCommitMessage,
  sanitizeKitProfile,
  type HubKitGetOutput,
  type HubKitPublishInput,
} from "../shared/contracts.ts";
import {
  ROUTE_PROFILE_ID_RE,
  ROUTE_ROLES,
  isRouteCandidate,
  type RoleRoutes,
  type RouteRole,
} from "../shared/role-routes.ts";
import { formatProviderLabel, type ProviderModeOption } from "../shared/remote-ops.ts";
import type { HostViewModel } from "./fleet-model.ts";
import {
  KNOWN_PROVIDER_FALLBACK_MODES,
  areRolesEqual,
  formatModeOption,
  formatThinkingLabel,
  type FleetCatalogAggregate,
  type KitProfile,
} from "./kit-model.ts";
import type { TranslateFn } from "./i18n-resources.ts";
import { caughtMessage } from "./kit-error.ts";
import { isRoleFollowingDefault, stripTransientOrigin } from "./role-edit-model.ts";

export const MAX_ROLE_CANDIDATES = 50;
export const MAX_PROFILE_POOL = 50;

const RESERVED_PROFILE_IDS = new Set(["__proto__", "constructor", "prototype"]);

export interface CandidateFormValue {
  provider: string;
  model: string;
  modeId: string;
  thinkingOptionId: string;
}

export const EMPTY_CANDIDATE_FORM: CandidateFormValue = {
  provider: "",
  model: "",
  modeId: "",
  thinkingOptionId: "",
};

export interface PriorityDraft {
  discarding: boolean;
  reset: boolean;
  overridden: boolean;
  original: RoleRoutes;
  routes: RoleRoutes;
  stagedProfiles: Record<string, KitProfile>;
  repository: string;
  branch: string;
  baseRevision: string | null;
  effectiveRevision: string;
}

export interface InlineEditorState {
  role: RouteRole;
  mode: "add" | "edit";
  targetIndex: number | null;
  targetId: string | null;
  initialForm: CandidateFormValue;
  form: CandidateFormValue;
  reuseOpen: boolean;
  error: string | null;
}

export type CandidateGateResult =
  | { ok: true; value: CandidateFormValue; fingerprint: string }
  | { ok: false; errorKey: string; errorParams?: Record<string, string> };

export type ConfirmCandidateResult =
  | { ok: true; draft: PriorityDraft | null }
  | { ok: false; errorKey: string; errorParams?: Record<string, string> };

export interface PriorityBackup {
  version: 1;
  baseRevision: string | null;
  effectiveRevision: string;
  roleRoutes: RoleRoutes;
  upsertedProfiles: KitProfile[];
}

function assignOwn<T>(target: Record<string, T>, key: string, value: T) {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

export function withOwnKey<T>(obj: Record<string, T>, key: string, value: T): Record<string, T> {
  const out: Record<string, T> = {};
  for (const k of Object.keys(obj)) {
    if (Object.hasOwn(obj, k)) assignOwn(out, k, obj[k]);
  }
  assignOwn(out, key, value);
  return out;
}

export function omitOwnKey<T>(obj: Record<string, T>, key: string): Record<string, T> {
  const out: Record<string, T> = {};
  for (const k of Object.keys(obj)) {
    if (k !== key && Object.hasOwn(obj, k)) assignOwn(out, k, obj[k]);
  }
  return out;
}

export function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

export function cloneRoleRoutes(routes: RoleRoutes): RoleRoutes {
  return {
    version: 1,
    roles: {
      coordinator: [...routes.roles.coordinator],
      triage: [...routes.roles.triage],
      explorer: [...routes.roles.explorer],
      redteam: [...routes.roles.redteam],
      worker: [...routes.roles.worker],
      reviewer: [...routes.roles.reviewer],
    },
  };
}

export function withRoleIds(routes: RoleRoutes, role: RouteRole, ids: readonly string[]): RoleRoutes {
  return { version: 1, roles: { ...routes.roles, [role]: [...ids] } };
}

export function routesChanged(draft: PriorityDraft): boolean {
  return ROUTE_ROLES.some((role) => !arraysEqual(draft.routes.roles[role], draft.original.roles[role]));
}

export function kitBaseProfiles(kit: HubKitGetOutput | null): KitProfile[] {
  return (kit?.profiles ?? []) as KitProfile[];
}

export function isSelectableCandidate(profile: KitProfile): boolean {
  return ROUTE_PROFILE_ID_RE.test(profile.id) && isRouteCandidate(profile);
}

export function createPriorityDraft(kit: HubKitGetOutput): PriorityDraft | null {
  if (!kit.roleRoutes) return null;
  return {
    discarding: false,
    reset: false,
    overridden: Boolean(kit.roleRoutesOverridden),
    original: cloneRoleRoutes(kit.roleRoutes),
    routes: cloneRoleRoutes(kit.roleRoutes),
    stagedProfiles: {},
    repository: kit.repository,
    branch: kit.branch,
    baseRevision: kit.baseRevision,
    effectiveRevision: kit.effectiveRevision ?? "",
  };
}

export function candidateFingerprint(profile: {
  provider: string;
  model: string;
  modeId?: string | null;
  thinkingOptionId?: string | null;
}): string {
  const provider = (profile.provider ?? "").trim().toLowerCase();
  const model = (profile.model ?? "").trim();
  const mode = (profile.modeId ?? "").trim();
  const thinking = (profile.thinkingOptionId ?? "").trim();
  return `${provider}\u0000${model}\u0000${mode}\u0000${thinking}`;
}

export function normalizeCandidateForm(
  raw: CandidateFormValue,
  catalog?: FleetCatalogAggregate,
): CandidateFormValue {
  const provider = raw.provider.trim().toLowerCase();
  const model = raw.model.trim();
  const modeId = raw.modeId.trim();
  const known = catalogModelsFor(catalog, provider).find((entry) => entry.id === model);
  const thinkingOptionId =
    known && known.thinkingOptions.length === 0 ? "" : raw.thinkingOptionId.trim();
  return { provider, model, modeId, thinkingOptionId };
}

export function formFingerprint(raw: CandidateFormValue, catalog?: FleetCatalogAggregate): string {
  return candidateFingerprint(normalizeCandidateForm(raw, catalog));
}

export function areCandidateFormsEqual(a: CandidateFormValue, b: CandidateFormValue): boolean {
  return (
    a.provider === b.provider &&
    a.model === b.model &&
    a.modeId === b.modeId &&
    a.thinkingOptionId === b.thinkingOptionId
  );
}

function catalogModelsFor(catalog: FleetCatalogAggregate | undefined, provider: string) {
  if (!catalog?.modelsByProvider || !Object.hasOwn(catalog.modelsByProvider, provider)) return [];
  const list = catalog.modelsByProvider[provider];
  return Array.isArray(list) ? list : [];
}

function catalogProviderMeta(catalog: FleetCatalogAggregate | undefined, provider: string) {
  if (!catalog?.providerDetails || !Object.hasOwn(catalog.providerDetails, provider)) return undefined;
  return catalog.providerDetails[provider];
}

export function providerModesFor(
  catalog: FleetCatalogAggregate | undefined,
  provider: string,
): readonly ProviderModeOption[] {
  const meta = catalogProviderMeta(catalog, provider);
  if (meta && meta.modes.length > 0) return meta.modes;
  if (!Object.hasOwn(KNOWN_PROVIDER_FALLBACK_MODES, provider)) return [];
  return KNOWN_PROVIDER_FALLBACK_MODES[provider]?.modes ?? [];
}

export function validateCandidateForm(
  raw: CandidateFormValue,
  catalog?: FleetCatalogAggregate,
): CandidateGateResult {
  const value = normalizeCandidateForm(raw, catalog);
  if (!isRouteCandidate({ provider: value.provider, model: value.model })) {
    return { ok: false, errorKey: "routing.ineligibleModel" };
  }
  const modes = providerModesFor(catalog, value.provider);
  if (value.modeId !== "" && modes.length > 0 && !modes.some((mode) => mode.id === value.modeId)) {
    return {
      ok: false,
      errorKey: "roleEdit.unsupportedProviderMode",
      errorParams: {
        provider: formatProviderLabel(value.provider, catalogProviderMeta(catalog, value.provider)?.label),
        mode: value.modeId,
        valid: modes.map((mode) => mode.id).join(", "),
      },
    };
  }
  return { ok: true, value, fingerprint: candidateFingerprint(value) };
}

export function fnv1aHex6(input: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index++) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0").slice(0, 6);
}

export function slugifyRouteSegment(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

export function buildRouteProfileId(
  value: CandidateFormValue,
  usedIds: ReadonlySet<string>,
): string {
  const provSlug = slugifyRouteSegment(value.provider).slice(0, 14).replace(/_+$/g, "");
  const modelSlug = slugifyRouteSegment(value.model).slice(0, 24).replace(/_+$/g, "");
  const modeSlug = slugifyRouteSegment(value.modeId).slice(0, 10).replace(/_+$/g, "");
  const thinkSlug = slugifyRouteSegment(value.thinkingOptionId).slice(0, 8).replace(/_+$/g, "");
  const needsHash = !provSlug || !modelSlug || /[^a-z0-9._/-]/i.test(value.model);
  const hashPart = needsHash ? fnv1aHex6(`${value.provider}/${value.model}`) : "";
  const joined = ["route", provSlug, modelSlug, hashPart, modeSlug, thinkSlug]
    .filter(Boolean)
    .join("_");
  const base = joined.slice(0, 60).replace(/_+$/g, "") || "route";
  let candidate = base;
  let suffix = 2;
  while (
    usedIds.has(candidate) ||
    RESERVED_PROFILE_IDS.has(candidate) ||
    !ROUTE_PROFILE_ID_RE.test(candidate)
  ) {
    const tail = `_${suffix}`;
    suffix += 1;
    if (suffix > 1000) return `route_${fnv1aHex6(`${usedIds.size}:${value.provider}/${value.model}`)}`;
    candidate = `${base.slice(0, 60 - tail.length).replace(/_+$/g, "")}${tail}`;
  }
  return candidate;
}

export function buildRouteProfileName(
  value: CandidateFormValue,
  catalog?: FleetCatalogAggregate,
  t?: TranslateFn,
): string {
  const meta = catalogProviderMeta(catalog, value.provider);
  const model = catalogModelsFor(catalog, value.provider).find((entry) => entry.id === value.model);
  const providerLabel = formatProviderLabel(value.provider, meta?.label);
  const modelLabel = model?.label?.trim() || value.model;
  const modeMeta = meta?.modes?.find((mode) => mode.id === value.modeId);
  const suffix: string[] = [];
  if (value.modeId) suffix.push(formatModeOption(value.modeId, modeMeta?.label, undefined, t).label);
  if (value.thinkingOptionId) {
    suffix.push(formatThinkingLabel(value.thinkingOptionId, undefined, t));
  }
  const base = `${providerLabel} · ${modelLabel}`;
  const full = suffix.length > 0 ? `${base} (${suffix.join(" · ")})` : base;
  return full.slice(0, 128);
}

export function mergeProfilesWithStaged(
  baseProfiles: readonly KitProfile[],
  staged: Record<string, KitProfile> | undefined,
): KitProfile[] {
  if (!staged) return [...baseProfiles];
  const out: KitProfile[] = [];
  const baseIds = new Set<string>();
  for (const profile of baseProfiles) {
    baseIds.add(profile.id);
    const replacement = Object.hasOwn(staged, profile.id) ? staged[profile.id] : undefined;
    out.push(replacement ?? profile);
  }
  for (const id of Object.keys(staged)) {
    if (!baseIds.has(id) && Object.hasOwn(staged, id)) out.push(staged[id]);
  }
  return out;
}

export function pruneStagedProfiles(
  staged: Record<string, KitProfile>,
  routes: RoleRoutes,
  baseProfiles: readonly KitProfile[],
): Record<string, KitProfile> {
  const referenced = new Set<string>();
  for (const role of ROUTE_ROLES) {
    for (const id of routes.roles[role]) referenced.add(id);
  }
  const baseById = new Map(baseProfiles.map((profile) => [profile.id, profile]));
  const out: Record<string, KitProfile> = {};
  for (const id of Object.keys(staged)) {
    if (!Object.hasOwn(staged, id) || !referenced.has(id)) continue;
    const base = baseById.get(id);
    if (base && areRolesEqual(staged[id], stripTransientOrigin(base))) continue;
    assignOwn(out, id, staged[id]);
  }
  return out;
}

export function collectReferencedUpsertedProfiles(
  draft: PriorityDraft,
  baseProfiles: readonly KitProfile[],
): KitProfile[] {
  const baseById = new Map(baseProfiles.map((profile) => [profile.id, profile]));
  const seen = new Set<string>();
  const out: KitProfile[] = [];
  for (const role of ROUTE_ROLES) {
    for (const id of draft.routes.roles[role]) {
      if (seen.has(id) || !Object.hasOwn(draft.stagedProfiles, id)) continue;
      seen.add(id);
      const staged = draft.stagedProfiles[id];
      const base = baseById.get(id);
      if (base && areRolesEqual(staged, stripTransientOrigin(base))) continue;
      out.push(staged);
    }
  }
  return out;
}

export function draftHasChanges(
  draft: PriorityDraft | null,
  baseProfiles: readonly KitProfile[],
): boolean {
  if (!draft) return false;
  if (draft.reset || routesChanged(draft)) return true;
  return collectReferencedUpsertedProfiles(draft, baseProfiles).length > 0;
}

export function finalizeDraft(
  draft: PriorityDraft | null,
  baseProfiles: readonly KitProfile[],
): PriorityDraft | null {
  if (!draft) return null;
  const pruned = pruneStagedProfiles(draft.stagedProfiles, draft.routes, baseProfiles);
  const cleaned: PriorityDraft = { ...draft, stagedProfiles: pruned };
  const emptyStaged = Object.keys(cleaned.stagedProfiles).length === 0;
  if (!cleaned.reset && !cleaned.discarding && !routesChanged(cleaned) && emptyStaged) return null;
  return cleaned;
}

export function profileRoleReferences(routes: RoleRoutes): Map<string, RouteRole[]> {
  const out = new Map<string, RouteRole[]>();
  for (const role of ROUTE_ROLES) {
    for (const id of routes.roles[role]) {
      const existing = out.get(id);
      if (existing) existing.push(role);
      else out.set(id, [role]);
    }
  }
  return out;
}

export function countHostOverrides(
  profileId: string,
  hostModels: readonly HostViewModel[] | undefined,
): number {
  if (!hostModels) return 0;
  let count = 0;
  for (const host of hostModels) {
    const statuses = host.live?.roleStatuses ?? [];
    const status = statuses.find((entry) => entry.id === profileId);
    if (status && !isRoleFollowingDefault(status)) count += 1;
  }
  return count;
}

export function hasHostOverrides(
  profileId: string,
  hostModels: readonly HostViewModel[] | undefined,
): boolean {
  return countHostOverrides(profileId, hostModels) > 0;
}

export interface CandidatePoolContext {
  baseProfiles: readonly KitProfile[];
  stagedProfiles: Record<string, KitProfile>;
  disabledUpstreamProfiles?: readonly { id: string }[];
  catalog?: FleetCatalogAggregate;
  t?: TranslateFn;
}

export interface ResolveCandidateOptions {
  role: RouteRole;
  target: CandidateFormValue;
  fingerprint: string;
  currentRoleIds: readonly string[];
  originalRoleIds: readonly string[];
  excludeIds?: readonly string[];
}

export type ResolveCandidateResult =
  | { ok: true; id: string; minted: KitProfile | null }
  | { ok: false; errorKey: string; errorParams?: Record<string, string> };

function selectReusableMatch(
  matches: readonly KitProfile[],
  originalRoleIds: ReadonlySet<string>,
): KitProfile {
  const fromOriginal = matches.find((profile) => originalRoleIds.has(profile.id));
  if (fromOriginal) return fromOriginal;
  const neutral = matches.find((profile) => profile.id.startsWith("route_"));
  return neutral ?? matches[0];
}

export function resolveOrMintCandidateProfile(
  pool: CandidatePoolContext,
  options: ResolveCandidateOptions,
): ResolveCandidateResult {
  const exclude = new Set(options.excludeIds ?? []);
  const current = new Set(options.currentRoleIds);
  const original = new Set(options.originalRoleIds);
  const effective = mergeProfilesWithStaged(pool.baseProfiles, pool.stagedProfiles).filter(
    (profile) => isSelectableCandidate(profile) && !exclude.has(profile.id),
  );
  const matches = effective.filter(
    (profile) => !current.has(profile.id) && candidateFingerprint(profile) === options.fingerprint,
  );
  if (matches.length > 0) {
    return { ok: true, id: selectReusableMatch(matches, original).id, minted: null };
  }
  const usedIds = new Set<string>([
    ...pool.baseProfiles.map((profile) => profile.id),
    ...(pool.disabledUpstreamProfiles ?? []).map((profile) => profile.id),
    ...Object.keys(pool.stagedProfiles).filter((id) => !exclude.has(id)),
  ]);
  const id = buildRouteProfileId(options.target, usedIds);
  const candidate: KitProfile = {
    id,
    name: buildRouteProfileName(options.target, pool.catalog, pool.t),
    provider: options.target.provider,
    model: options.target.model,
    ...(options.target.modeId ? { modeId: options.target.modeId } : {}),
    ...(options.target.thinkingOptionId ? { thinkingOptionId: options.target.thinkingOptionId } : {}),
  };
  try {
    const sanitized = sanitizeKitProfile(candidate) as KitProfile;
    return { ok: true, id, minted: sanitized };
  } catch (err) {
    return {
      ok: false,
      errorKey: "routing.ineligibleModel",
      errorParams: { detail: String(caughtMessage(err) ?? "") },
    };
  }
}

export function buildInPlaceProfile(
  oldProfile: KitProfile,
  target: CandidateFormValue,
  catalog?: FleetCatalogAggregate,
  t?: TranslateFn,
): KitProfile {
  const base: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(oldProfile)) {
    if (key !== "origin") base[key] = value;
  }
  const previousName = oldProfile.name || oldProfile.id;
  const previousAutoName = buildRouteProfileName(
    {
      provider: oldProfile.provider.trim().toLowerCase(),
      model: oldProfile.model.trim(),
      modeId: (oldProfile.modeId ?? "").trim(),
      thinkingOptionId: (oldProfile.thinkingOptionId ?? "").trim(),
    },
    catalog,
    t,
  );
  base.name =
    oldProfile.id.startsWith("route_") && previousName === previousAutoName
      ? buildRouteProfileName(target, catalog, t)
      : previousName;
  base.provider = oldProfile.provider;
  base.model = oldProfile.model;
  if (target.modeId) base.modeId = target.modeId;
  else delete base.modeId;
  if (target.thinkingOptionId) base.thinkingOptionId = target.thinkingOptionId;
  else delete base.thinkingOptionId;
  return sanitizeKitProfile(base) as KitProfile;
}

function duplicateSlotIndex(
  ids: readonly string[],
  effectiveById: ReadonlyMap<string, KitProfile>,
  fingerprint: string,
  excludeIndex: number,
): number {
  for (let index = 0; index < ids.length; index++) {
    if (index === excludeIndex) continue;
    const profile = effectiveById.get(ids[index]);
    if (profile && candidateFingerprint(profile) === fingerprint) return index;
  }
  return -1;
}

function hasUnusedMatchingProfile(
  effective: readonly KitProfile[],
  currentRoleIds: readonly string[],
  fingerprint: string,
  oldId: string,
): boolean {
  return effective.some(
    (profile) =>
      profile.id !== oldId &&
      !currentRoleIds.includes(profile.id) &&
      isSelectableCandidate(profile) &&
      candidateFingerprint(profile) === fingerprint,
  );
}

export interface ConfirmInlineOptions {
  kit: HubKitGetOutput;
  draft: PriorityDraft | null;
  editor: InlineEditorState;
  catalog?: FleetCatalogAggregate;
  hostModels?: readonly HostViewModel[];
  t?: TranslateFn;
}

interface CommitContext {
  kit: HubKitGetOutput;
  catalog?: FleetCatalogAggregate;
  t?: TranslateFn;
  working: PriorityDraft;
  routes: RoleRoutes;
  effective: readonly KitProfile[];
  baseProfiles: readonly KitProfile[];
  role: RouteRole;
  gate: { value: CandidateFormValue; fingerprint: string };
}

function poolWouldExceedLimit(context: CommitContext, releasableFresh: number): boolean {
  if (context.effective.length - releasableFresh >= MAX_PROFILE_POOL) return true;
  const upserted = collectReferencedUpsertedProfiles(context.working, context.baseProfiles).length;
  return upserted - releasableFresh >= MAX_PROFILE_POOL;
}

function finishStaged(
  context: CommitContext,
  options: {
    id: string;
    minted: KitProfile | null;
    removedId?: string;
    replaceIndex?: number;
    stagedProfile?: KitProfile;
    keepRoutes?: boolean;
  },
): ConfirmCandidateResult {
  let staged = context.working.stagedProfiles;
  if (options.minted) staged = withOwnKey(staged, options.minted.id, options.minted);
  if (options.stagedProfile) staged = withOwnKey(staged, options.id, options.stagedProfile);
  if (options.removedId && options.removedId !== options.id) staged = omitOwnKey(staged, options.removedId);
  let routes = context.routes;
  if (options.keepRoutes) {
    routes = context.routes;
  } else if (options.replaceIndex !== undefined) {
    const ids = [...routes.roles[context.role]];
    ids[options.replaceIndex] = options.id;
    routes = withRoleIds(routes, context.role, ids);
  } else {
    routes = withRoleIds(routes, context.role, [...routes.roles[context.role], options.id]);
  }
  const next = finalizeDraft({ ...context.working, routes, stagedProfiles: staged }, context.baseProfiles);
  return { ok: true, draft: next };
}

function resolveForRole(context: CommitContext, excludeIds: readonly string[] = []): ResolveCandidateResult {
  const pool: CandidatePoolContext = {
    baseProfiles: context.baseProfiles,
    stagedProfiles: context.working.stagedProfiles,
    disabledUpstreamProfiles: context.kit.disabledUpstreamProfiles,
    catalog: context.catalog,
    t: context.t,
  };
  return resolveOrMintCandidateProfile(pool, {
    role: context.role,
    target: context.gate.value,
    fingerprint: context.gate.fingerprint,
    currentRoleIds: context.routes.roles[context.role],
    originalRoleIds: context.working.original.roles[context.role],
    excludeIds,
  });
}

export function confirmInlineCandidate(options: ConfirmInlineOptions): ConfirmCandidateResult {
  const { kit, catalog, editor } = options;
  const gate = validateCandidateForm(editor.form, catalog);
  if (!gate.ok) return gate;
  const working = options.draft ?? createPriorityDraft(kit);
  if (!working) return { ok: false, errorKey: "routing.ineligibleModel" };
  const routes = cloneRoleRoutes(working.routes);
  const baseProfiles = kitBaseProfiles(kit);
  const effective = mergeProfilesWithStaged(baseProfiles, working.stagedProfiles);
  const role = editor.role;
  const ids = routes.roles[role];
  const isEdit = editor.mode === "edit";
  if (!isEdit && ids.length >= MAX_ROLE_CANDIDATES) {
    return { ok: false, errorKey: "routing.limit" };
  }
  const targetIndex = isEdit ? (editor.targetIndex ?? -1) : ids.length;
  if (isEdit && (targetIndex < 0 || targetIndex >= ids.length)) {
    return { ok: false, errorKey: "routing.ineligibleModel" };
  }
  const effectiveById = new Map(effective.map((profile) => [profile.id, profile]));
  const duplicateIndex = duplicateSlotIndex(ids, effectiveById, gate.fingerprint, isEdit ? targetIndex : -1);
  if (duplicateIndex >= 0) {
    return { ok: false, errorKey: "routing.duplicateInRole", errorParams: { rank: String(duplicateIndex + 1) } };
  }
  const context: CommitContext = {
    kit,
    catalog,
    t: options.t,
    working,
    routes,
    effective,
    baseProfiles,
    role,
    gate,
  };
  if (!isEdit) return addCandidate(context);
  return editCandidate(context, options, targetIndex, effectiveById);
}

function addCandidate(context: CommitContext): ConfirmCandidateResult {
  const resolution = resolveForRole(context);
  if (!resolution.ok) return resolution;
  if (resolution.minted && poolWouldExceedLimit(context, 0)) {
    return { ok: false, errorKey: "routing.poolLimitReached" };
  }
  return finishStaged(context, { id: resolution.id, minted: resolution.minted });
}

function editCandidate(
  context: CommitContext,
  options: ConfirmInlineOptions,
  targetIndex: number,
  effectiveById: ReadonlyMap<string, KitProfile>,
): ConfirmCandidateResult {
  const ids = context.routes.roles[context.role];
  const oldId = ids[targetIndex];
  const oldProfile = effectiveById.get(oldId);
  const refRoles = ROUTE_ROLES.filter((role) => context.routes.roles[role].includes(oldId));
  if (!oldProfile || !isSelectableCandidate(oldProfile)) {
    return rebindSlot(context, targetIndex);
  }
  if (candidateFingerprint(oldProfile) === context.gate.fingerprint) {
    const next = finalizeDraft(context.working, context.baseProfiles);
    return { ok: true, draft: next };
  }
  const baseById = new Map(context.baseProfiles.map((profile) => [profile.id, profile]));
  const freshUnsaved = Object.hasOwn(context.working.stagedProfiles, oldId) && !baseById.has(oldId);
  if (freshUnsaved && refRoles.length === 1) {
    return reEditFreshUnsaved(context, targetIndex, oldId);
  }
  if (canUpdateInPlace(context, options, oldProfile, refRoles.length)) {
    return updateInPlace(context, options, oldId, oldProfile);
  }
  return rebindSlot(context, targetIndex);
}

function reEditFreshUnsaved(
  context: CommitContext,
  targetIndex: number,
  oldId: string,
): ConfirmCandidateResult {
  const resolution = resolveForRole(context, [oldId]);
  if (!resolution.ok) return resolution;
  if (resolution.minted && poolWouldExceedLimit(context, 1)) {
    return { ok: false, errorKey: "routing.poolLimitReached" };
  }
  return finishStaged(context, {
    id: resolution.id,
    minted: resolution.minted,
    removedId: oldId,
    replaceIndex: targetIndex,
  });
}

function canUpdateInPlace(
  context: CommitContext,
  options: ConfirmInlineOptions,
  oldProfile: KitProfile,
  refCount: number,
): boolean {
  const sameProviderModel =
    context.gate.value.provider === oldProfile.provider.trim().toLowerCase() &&
    context.gate.value.model === oldProfile.model.trim();
  if (!sameProviderModel || refCount !== 1) return false;
  const hasUpstream = Boolean(context.kit.extends || context.kit.upstream);
  const untouchedUpstream = hasUpstream && context.kit.profileOrigins?.[oldProfile.id] === "upstream";
  if (untouchedUpstream) return false;
  if (hasHostOverrides(oldProfile.id, options.hostModels)) return true;
  return !hasUnusedMatchingProfile(
    context.effective,
    context.routes.roles[context.role],
    context.gate.fingerprint,
    oldProfile.id,
  );
}

function updateInPlace(
  context: CommitContext,
  options: ConfirmInlineOptions,
  oldId: string,
  oldProfile: KitProfile,
): ConfirmCandidateResult {
  let candidate: KitProfile;
  try {
    candidate = buildInPlaceProfile(oldProfile, context.gate.value, options.catalog, options.t);
  } catch (err) {
    return { ok: false, errorKey: "routing.ineligibleModel", errorParams: { detail: String(caughtMessage(err) ?? "") } };
  }
  return finishStaged(context, { id: oldId, minted: null, stagedProfile: candidate, keepRoutes: true });
}

function rebindSlot(
  context: CommitContext,
  replaceIndex: number,
): ConfirmCandidateResult {
  const resolution = resolveForRole(context);
  if (!resolution.ok) return resolution;
  if (resolution.minted && poolWouldExceedLimit(context, 0)) {
    return { ok: false, errorKey: "routing.poolLimitReached" };
  }
  return finishStaged(context, { id: resolution.id, minted: resolution.minted, replaceIndex });
}

export function buildPriorityPublishInput(
  kit: HubKitGetOutput,
  draft: PriorityDraft,
): HubKitPublishInput {
  const base = { baseRevision: kit.baseRevision ?? "", enablePaseoTools: kit.enablePaseoTools };
  if (draft.reset) {
    return {
      ...base,
      roleRoutes: null,
      roleRoutesBaseRevision: draft.effectiveRevision,
      upsertedSkills: [],
      deletedSkills: [],
      commitMessage: sanitizeCommitMessage("chore(kit): restore default dispatch priorities"),
    };
  }
  const upserted = collectReferencedUpsertedProfiles(draft, kitBaseProfiles(kit));
  if (routesChanged(draft)) {
    return {
      ...base,
      ...(upserted.length > 0 ? { upsertedProfiles: upserted } : {}),
      roleRoutes: draft.routes,
      roleRoutesBaseRevision: draft.effectiveRevision,
      upsertedSkills: [],
      deletedSkills: [],
      commitMessage: sanitizeCommitMessage(
        upserted.length > 0
          ? "chore(kit): update role model candidates"
          : "chore(kit): update dispatch priorities",
      ),
    };
  }
  return {
    ...base,
    upsertedProfiles: upserted,
    upsertedSkills: [],
    deletedSkills: [],
    commitMessage: sanitizeCommitMessage("chore(kit): update role model candidates"),
  };
}

export function serializePriorityBackup(kit: HubKitGetOutput, draft: PriorityDraft): PriorityBackup {
  return {
    version: 1,
    baseRevision: draft.baseRevision,
    effectiveRevision: draft.effectiveRevision,
    roleRoutes: draft.routes,
    upsertedProfiles: collectReferencedUpsertedProfiles(draft, kitBaseProfiles(kit)),
  };
}
