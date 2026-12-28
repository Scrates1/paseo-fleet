import type { SuggestedModelMatch } from "../shared/contracts.ts";
import type { KitProfileOverride } from "../shared/kit-profile.ts";
import {
  formatProviderLabel,
  type ProviderCatalogEntry,
  resolveModeIdForProvider,
  type RoleInspection,
} from "../shared/remote-ops.ts";
import type { HostViewModel } from "./fleet-model.ts";
import type { TranslateFn } from "./i18n.ts";
import type { ModelProviderCatalog } from "./model-config-form.tsx";

export function resolveRoleSuggestedMatch(
  role: RoleInspection,
  blockers: NonNullable<HostViewModel["live"]>["blockers"] | undefined,
): SuggestedModelMatch | null {
  const candidate =
    role.suggestedMatch ?? blockers?.find((blocker) => blocker.profileId === role.id)?.suggestedMatch;
  if (candidate && candidate.provider?.trim() && candidate.model?.trim()) {
    return candidate;
  }
  return null;
}

export function computeAutoExpandedRoles(live: HostViewModel["live"]): Record<string, boolean> {
  const map: Record<string, boolean> = {};
  const roles = live?.roleStatuses ?? [];
  const suggestedBlockedCount = roles.filter(
    (role) => role.state === "blocked" && Boolean(resolveRoleSuggestedMatch(role, live?.blockers)),
  ).length;
  const collapseSuggestedBlocked = suggestedBlockedCount > 2;
  for (const role of roles) {
    if (role.state === "drifted") {
      map[role.id] = true;
    } else if (role.state === "blocked") {
      const hasSug = Boolean(resolveRoleSuggestedMatch(role, live?.blockers));
      if (!collapseSuggestedBlocked || !hasSug) {
        map[role.id] = true;
      }
    }
  }
  return map;
}

export function resolveDeviceRoleConfig({
  pending,
  role,
  readyProviderIds,
  hostCatalog,
}: {
  pending: KitProfileOverride | null | undefined;
  role: RoleInspection;
  readyProviderIds: Set<string>;
  hostCatalog: ModelProviderCatalog;
}) {
  const effectiveProvider =
    pending === null
      ? role.expectedProvider
      : pending?.provider && readyProviderIds.has(pending.provider)
        ? pending.provider
        : role.actualProvider && readyProviderIds.has(role.actualProvider)
          ? role.actualProvider
          : readyProviderIds.has(role.expectedProvider)
            ? role.expectedProvider
            : (hostCatalog.providers[0]?.id ?? role.expectedProvider);

  const effectiveModel =
    pending === null
      ? role.expectedModel
      : pending?.model !== undefined
        ? pending.model
        : effectiveProvider === role.actualProvider && role.actualModel
          ? role.actualModel
          : effectiveProvider === role.expectedProvider && role.defaultAvailable
            ? role.expectedModel
            : "";

  const effectiveThinking =
    pending === null
      ? (role.expectedThinking ?? "")
      : pending
        ? (pending.thinkingOptionId ?? "")
        : effectiveProvider === role.actualProvider
          ? (role.actualThinking ?? "")
          : effectiveProvider === role.expectedProvider && role.defaultAvailable
            ? (role.expectedThinking ?? "")
            : "";
  return { effectiveProvider, effectiveModel, effectiveThinking };
}

function describeRoleState(
  state: RoleInspection["state"],
  hasPending: boolean,
  isBlocker: boolean,
  t: TranslateFn,
) {
  const stateTone: "accent" | "danger" | "warning" | "success" | "neutral" = hasPending
    ? "accent"
    : isBlocker
      ? "danger"
      : state === "skipped"
        ? "neutral"
        : state === "adapted" || state === "drifted" || state === "missing"
          ? "warning"
          : "success";
  const stateLabel = hasPending
    ? t("common.pendingApply")
    : isBlocker
      ? t("deviceDetail.stateBlocked")
      : state === "adapted"
        ? t("deviceDetail.stateAdapted")
        : state === "drifted"
          ? t("deviceDetail.stateDrifted")
          : state === "missing" || state === "skipped"
            ? t("deviceDetail.stateMissing")
            : t("deviceDetail.stateSynced");
  return { stateTone, stateLabel };
}

export function describeDeviceRole({
  providerMetaById,
  effectiveProvider,
  pending,
  role,
  hostCatalog,
  effectiveModel,
  t,
  hasPending,
  isBlocker,
  live,
  online,
}: {
  providerMetaById: Map<string, ProviderCatalogEntry>;
  effectiveProvider: string;
  pending: KitProfileOverride | null | undefined;
  role: RoleInspection;
  hostCatalog: ModelProviderCatalog;
  effectiveModel: string;
  t: TranslateFn;
  hasPending: boolean;
  isBlocker: boolean;
  live: NonNullable<HostViewModel["live"]>;
  online: boolean;
}) {
  const provMeta = providerMetaById.get(effectiveProvider);
  const effectiveModeId =
    pending === null
      ? (role.expectedModeId ?? "")
      : pending
        ? "modeId" in pending
          ? (pending.modeId ?? "")
          : (resolveModeIdForProvider(role.expectedModeId, provMeta) ?? "")
        : effectiveProvider === role.actualProvider && role.actualModeId
          ? role.actualModeId
          : (resolveModeIdForProvider(role.expectedModeId, provMeta) ?? "");

  const activeProvEntry = hostCatalog.providers.find((p) => p.id === effectiveProvider);
  const activeModelObj = activeProvEntry?.models.find((m) => m.id === effectiveModel);
  const modelDisplay = activeModelObj?.label?.trim() || effectiveModel || t("common.pendingSelect");
  const provDisplay = formatProviderLabel(effectiveProvider, provMeta?.label);

  const { stateTone, stateLabel } = describeRoleState(role.state, hasPending, isBlocker, t);

  const expectedProvMeta = providerMetaById.get(role.expectedProvider);
  const expectedModeIncompatible = Boolean(
    role.expectedModeId &&
      expectedProvMeta &&
      expectedProvMeta.modes.length > 0 &&
      !expectedProvMeta.modes.some((m) => m.id === role.expectedModeId),
  );
  const showHostModeField = effectiveProvider !== role.expectedProvider || expectedModeIncompatible;
  const expectedModelObj = hostCatalog.providers
    .find((p) => p.id === role.expectedProvider)
    ?.models.find((m) => m.id === role.expectedModel);
  const expectedModelDisplay = expectedModelObj?.label?.trim() || role.expectedModel;
  const roleSuggested =
    !hasPending && isBlocker ? resolveRoleSuggestedMatch(role, live?.blockers) : null;
  const sugProvMeta = roleSuggested ? providerMetaById.get(roleSuggested.provider.trim()) : undefined;
  const sugModelObj = roleSuggested
    ? hostCatalog.providers
        .find((p) => p.id === roleSuggested.provider.trim())
        ?.models.find((m) => m.id === roleSuggested.model.trim())
    : undefined;
  const rowSummaryLine = roleSuggested
    ? `${formatProviderLabel(role.expectedProvider, expectedProvMeta?.label)} · ${expectedModelDisplay} → ${t(
        "deviceDetail.suggestedShortPrefix",
        {
          provider: formatProviderLabel(roleSuggested.provider.trim(), sugProvMeta?.label),
          model: sugModelObj?.label?.trim() || roleSuggested.model.trim(),
        },
      )}`
    : `${provDisplay} · ${modelDisplay}`;

  const hasStoredPin =
    role.overrideSource === "explicit" ||
    role.overrideSource === "legacy" ||
    Boolean(role.suspendedOverride);
  const canRestoreDefault =
    online &&
    (role.state === "adapted" || role.state === "drifted" || hasStoredPin) &&
    role.defaultAvailable &&
    pending !== null;
  return {
    effectiveModeId,
    stateTone,
    stateLabel,
    showHostModeField,
    expectedModelDisplay,
    rowSummaryLine,
    canRestoreDefault,
  };
}
