import type { ValidatedPublishOptions, PublishLayers } from "./hub-types.ts";
import type { ExtendsConfig } from "../shared/contracts.ts";
import type { HubProfile } from "./hub-types.ts";
import { profilesCanonicallyEqual } from "./hub-files.ts";
import { composeLayeredSnapshot } from "./hub-snapshot.ts";

function minimizeProfileOrder({
  nextExtends,
  candidateOrder,
  nextPrivateProfilesArray,
  upstreamProfiles,
  workingDisabledProfiles,
  upstreamProfileMap,
}: {
  nextExtends: ExtendsConfig | null;
  candidateOrder: string[] | undefined;
  nextPrivateProfilesArray: HubProfile[];
  upstreamProfiles: HubProfile[];
  workingDisabledProfiles: Set<string>;
  upstreamProfileMap: Map<string, HubProfile>;
}) {
  // Minimize profile_order: omit if standalone or identical to default merge order.
  let finalProfileOrder: string[] | undefined;
  if (nextExtends !== null && candidateOrder && candidateOrder.length > 0) {
    const privateById = new Map(nextPrivateProfilesArray.map((p) => [p.id, p]));
    const defaultMergeIds: string[] = [];
    for (const up of upstreamProfiles) {
      const override = privateById.get(up.id);
      if (override) {
        if (override.enabled !== false) defaultMergeIds.push(up.id);
      } else if (!workingDisabledProfiles.has(up.id)) {
        defaultMergeIds.push(up.id);
      }
    }
    for (const pr of nextPrivateProfilesArray) {
      if (!upstreamProfileMap.has(pr.id) && pr.enabled !== false) {
        defaultMergeIds.push(pr.id);
      }
    }
    const activeIdSet = new Set(defaultMergeIds);
    const filteredOrder: string[] = [];
    const seenOrder = new Set<string>();
    for (const id of candidateOrder) {
      if (activeIdSet.has(id) && !seenOrder.has(id)) {
        seenOrder.add(id);
        filteredOrder.push(id);
      }
    }
    const effectiveOrderIds = [...filteredOrder, ...defaultMergeIds.filter((id) => !seenOrder.has(id))];
    const sameAsDefault =
      effectiveOrderIds.length === defaultMergeIds.length &&
      effectiveOrderIds.every((id, idx) => id === defaultMergeIds[idx]);
    if (!sameAsDefault) {
      finalProfileOrder = effectiveOrderIds;
    }
  }
  return finalProfileOrder;
}

function applyProfileDelta(
  edits: ValidatedPublishOptions,
  layers: PublishLayers,
  workingDisabledProfiles: Set<string>,
) {
  const { prevExtends, nextExtends, prevUpstreamResult, prevPrivateLayer } = layers;
  const {
    materializeOnDisconnect,
    repository,
    branch,
    upsertedProfiles,
    resetProfiles,
    deletedProfiles,
    profileOrder,
  } = edits;
  const prevPrivateProfiles = prevPrivateLayer?.profiles ?? [];
  const prevProfileOrder = prevPrivateLayer?.profileOrder;
  let nextPrivateProfilesArray: HubProfile[];
  let candidateOrder: string[] | undefined;
  const workingPrivateMap = new Map<string, HubProfile>();
  if (prevExtends !== null && nextExtends === null && materializeOnDisconnect && prevUpstreamResult) {
    const prevComposed = composeLayeredSnapshot(repository, branch, prevPrivateLayer!, prevUpstreamResult);
    for (const p of prevComposed.bundle.profiles) {
      workingPrivateMap.set(p.id, structuredClone(p));
    }
  } else {
    for (const p of prevPrivateProfiles) {
      workingPrivateMap.set(p.id, structuredClone(p));
    }
  }

  const upsertedIdSet = new Set((upsertedProfiles ?? []).map((p) => p.id));

  for (const id of resetProfiles ?? []) {
    workingPrivateMap.delete(id);
  }
  for (const id of deletedProfiles ?? []) {
    workingPrivateMap.delete(id);
  }
  for (const id of workingDisabledProfiles) {
    if (!upsertedIdSet.has(id) && workingPrivateMap.has(id)) {
      workingPrivateMap.delete(id);
    }
  }
  for (const p of upsertedProfiles ?? []) {
    workingDisabledProfiles.delete(p.id);
    // In delta mode, every entry in upsertedProfiles is an explicit user upsert
    // (new role, edited role, or explicit "Convert to Private Override" pin).
    // Always materialize it into private profiles.json; reverting to upstream uses resetProfiles.
    workingPrivateMap.set(p.id, p);
  }

  nextPrivateProfilesArray = [...workingPrivateMap.values()];

  if (nextExtends === null) {
    workingDisabledProfiles.clear();
    if (profileOrder && profileOrder.length > 0) {
      const byId = new Map(nextPrivateProfilesArray.map((p) => [p.id, p]));
      const placed = new Set<string>();
      const reordered: HubProfile[] = [];
      for (const id of profileOrder) {
        const hit = byId.get(id);
        if (hit && !placed.has(id)) {
          placed.add(id);
          reordered.push(hit);
        }
      }
      for (const p of nextPrivateProfilesArray) {
        if (!placed.has(p.id)) {
          placed.add(p.id);
          reordered.push(p);
        }
      }
      nextPrivateProfilesArray = reordered;
    }
    candidateOrder = undefined;
  } else {
    candidateOrder = profileOrder === null ? undefined : profileOrder !== undefined ? profileOrder : prevProfileOrder;
  }
  return { nextPrivateProfilesArray, candidateOrder };
}

export function buildProfileOverlay(edits: ValidatedPublishOptions, layers: PublishLayers) {
  const { nextUpstreamResult, nextExtends, prevPrivateLayer } = layers;
  const { disabledUpstreamProfiles, profiles, profileOrder } = edits;
  const prevPrivateProfiles = prevPrivateLayer?.profiles ?? [];
  const prevDisabledProfiles = prevPrivateLayer?.disabledUpstreamProfiles ?? [];
  // Step 3a: Compute next private profiles, disabled upstream profiles, and minimized profile_order.
  const upstreamProfiles = nextUpstreamResult?.layer.profiles ?? [];
  const upstreamProfileMap = new Map(upstreamProfiles.map((p) => [p.id, p]));
  let nextPrivateProfilesArray: HubProfile[] = [];
  const workingDisabledProfiles = new Set<string>(
    nextExtends ? (disabledUpstreamProfiles ?? prevDisabledProfiles) : [],
  );
  let candidateOrder: string[] | undefined;

  if (profiles !== undefined) {
    // Backward-compatible full profiles mode (still CoW-aware when extends is active!).
    if (nextExtends === null) {
      nextPrivateProfilesArray = profiles;
      workingDisabledProfiles.clear();
      candidateOrder = undefined;
    } else {
      const prevPrivateIdSet = new Set(prevPrivateProfiles.map((p) => p.id));
      const submittedById = new Map(profiles.map((p) => [p.id, p]));
      for (const p of profiles) {
        const up = upstreamProfileMap.get(p.id);
        if (!prevPrivateIdSet.has(p.id) && up && profilesCanonicallyEqual(p, up)) {
          // Untouched upstream profile: never materialize into private profiles.json!
          continue;
        }
        nextPrivateProfilesArray.push(p);
      }
      if (disabledUpstreamProfiles === undefined) {
        for (const up of upstreamProfiles) {
          if (!submittedById.has(up.id)) {
            workingDisabledProfiles.add(up.id);
          } else {
            workingDisabledProfiles.delete(up.id);
          }
        }
      }
      candidateOrder =
        profileOrder === null ? undefined : profileOrder !== undefined ? profileOrder : profiles.map((p) => p.id);
    }
  } else {
    // Delta-first Copy-on-Write mode.
    ({ nextPrivateProfilesArray, candidateOrder } = applyProfileDelta(edits, layers, workingDisabledProfiles));
  }

  const finalProfileOrder = minimizeProfileOrder({
    nextExtends,
    candidateOrder,
    nextPrivateProfilesArray,
    upstreamProfiles,
    workingDisabledProfiles,
    upstreamProfileMap,
  });
  return { nextPrivateProfilesArray, workingDisabledProfiles, finalProfileOrder };
}
