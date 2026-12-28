import { resolveModeIdForProvider } from "../shared/remote-ops.ts";
import type { inspectHostViaRpc } from "../shared/remote-ops.ts";
import type { HostOverrideRecord } from "../shared/contracts-overrides.ts";
import type { HubSnapshot } from "./hub-sync.ts";

import type { KitProfile, KitProfileOverride } from "../shared/kit-profile.ts";

export function sanitizeErrorMessage(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  const cleaned = raw.replace(/\s+/g, " ").trim();
  if (!cleaned) return fallback;
  if (/password|token|secret|private.?key|authorization|cookie|paseo:\/\//i.test(cleaned)) {
    return fallback;
  }
  return cleaned.slice(0, 240);
}

const ANCHOR_CONFIRMATION_HINT = "空设备首次推送需点「初始化目录」确认以 ~ 初始化工作区";

export class ModelOverrideRequiredError extends Error {
  readonly code = "MODEL_OVERRIDE_REQUIRED" as const;
  readonly providerFingerprint: string;
  constructor(message: string, providerFingerprint: string) {
    super(message);
    this.name = "ModelOverrideRequiredError";
    this.providerFingerprint = providerFingerprint;
  }
}

export function computeProviderCatalogFingerprint(inspection: {
  catalog?: Record<string, Array<{ id: string; thinkingOptions?: Array<{ id: string }> }>>;
  providers?: Array<{ id: string; available: boolean; status?: string; enabled?: boolean; modelCount?: number }>;
}): string {
  const provParts = [...(inspection.providers ?? [])]
    .map((p) => `${p.id}:${p.available ? 1 : 0}:${p.status ?? ""}:${p.enabled === false ? 0 : 1}:${p.modelCount ?? 0}`)
    .sort();
  const catParts = Object.keys(inspection.catalog ?? {})
    .sort()
    .map((pid) => {
      const models = (inspection.catalog?.[pid] ?? [])
        .map((m) => {
          const th = (m.thinkingOptions ?? [])
            .map((t) => t.id)
            .sort()
            .join(",");
          return `${m.id}(${th})`;
        })
        .sort()
        .join("|");
      return `${pid}=[${models}]`;
    });
  return `${provParts.join(";")}##${catParts.join(";")}`;
}

export function isModelOverrideErrorMessage(msg: string | null | undefined): boolean {
  if (!msg) return false;
  return /默认\s*Provider\s*不可用|缺少可用模型|MODEL_OVERRIDE_REQUIRED/.test(msg);
}

export function formatAutoPushError(error: unknown, fallback: string): string {
  const rawMsg = error instanceof Error ? error.message : String(error ?? "");
  if (/ANCHOR_CONFIRMATION_REQUIRED/.test(rawMsg)) {
    return ANCHOR_CONFIRMATION_HINT;
  }
  return sanitizeErrorMessage(error, fallback);
}

function isOverrideValidInInspection(
  override: KitProfileOverride,
  expectedRole: {
    provider: string;
    model: string;
    thinkingOptionId?: string | null;
    modeId?: string | null;
  } | undefined,
  inspection: Awaited<ReturnType<typeof inspectHostViaRpc>>,
): boolean {
  const targetProvider =
    typeof override.provider === "string" && override.provider.trim()
      ? override.provider.trim()
      : (expectedRole?.provider ?? "");
  const targetModel =
    typeof override.model === "string" && override.model.trim()
      ? override.model.trim()
      : (expectedRole?.model ?? "");
  if (!targetProvider || !targetModel) return false;
  const models = Object.hasOwn(inspection.catalog, targetProvider)
    ? inspection.catalog[targetProvider]
    : undefined;
  if (!models) return false;
  const matched = models.find((m) => m.id === targetModel);
  if (!matched) return false;
  const effectiveThinking =
    override.thinkingOptionId !== undefined ? override.thinkingOptionId : (expectedRole?.thinkingOptionId ?? null);
  if (effectiveThinking && !(matched.thinkingOptions ?? []).some((t) => t.id === effectiveThinking)) {
    return false;
  }
  const providerMeta = (inspection.providers ?? []).find((p) => p.id === targetProvider);
  const providerModes = providerMeta?.modes ?? [];
  const effectiveMode = override.modeId !== undefined ? override.modeId : (expectedRole?.modeId ?? null);
  if (effectiveMode && providerModes.length > 0 && !providerModes.some((m) => m.id === effectiveMode)) {
    return false;
  }
  return true;
}

export function isMirroredPinResolvingBlocker(
  profileId: string,
  inspection: Awaited<ReturnType<typeof inspectHostViaRpc>>,
  mirroredHostRecord?: HostOverrideRecord | null,
): boolean {
  if (!mirroredHostRecord?.authoritative) return false;
  const entry = Object.hasOwn(mirroredHostRecord.roles, profileId)
    ? mirroredHostRecord.roles[profileId]
    : undefined;
  if (!entry || (entry.source !== "explicit" && entry.source !== "legacy") || !entry.override) {
    return false;
  }
  const role = inspection.roleStatuses.find((r) => r.id === profileId);
  const expectedRole = role
    ? {
        provider: role.expectedProvider,
        model: role.expectedModel,
        thinkingOptionId: role.expectedThinking,
        modeId: role.expectedModeId,
      }
    : undefined;
  return isOverrideValidInInspection(entry.override, expectedRole, inspection);
}

export function validateRoleAvailability(
  inspection: Awaited<ReturnType<typeof inspectHostViaRpc>>,
  explicitOverrides: Record<string, KitProfileOverride | null>,
  autoAdapt: boolean,
  mirroredHostRecord?: HostOverrideRecord | null,
) {
  // Guard explicit null reset when default model is unavailable on this host.
  for (const role of inspection.roleStatuses) {
    const explicitForRole = Object.hasOwn(explicitOverrides, role.id) ? explicitOverrides[role.id] : undefined;
    if (explicitForRole === null && role.defaultAvailable === false && !role.optionalPreset) {
      throw Error(`默认模型 ${role.expectedModel} 在该设备上暂不可用，无法为「${role.name}」恢复默认`);
    }
  }

  // Reject only if a role has NO available model at all and no explicit/mirrored override resolves it.
  const unresolvable = inspection.blockers.filter((b) => {
    const explicitForBlocker = Object.hasOwn(explicitOverrides, b.profileId)
      ? explicitOverrides[b.profileId]
      : undefined;
    if (explicitForBlocker?.model) return false;
    if (autoAdapt && b.autoMatch?.model) return false;
    if (
      explicitForBlocker !== null &&
      isMirroredPinResolvingBlocker(b.profileId, inspection, mirroredHostRecord)
    ) {
      return false;
    }
    return true;
  });
  if (unresolvable.length > 0) {
    const providerFingerprint = computeProviderCatalogFingerprint(inspection);
    const names = unresolvable.map((b) => b.profileName ?? b.profileId).join("、");
    const otherProviders = (inspection.providers ?? []).filter((p) => p.available && p.modelCount > 0);
    if (otherProviders.length > 0) {
      const otherLabels = otherProviders.map((p) => p.label).join("、");
      throw new ModelOverrideRequiredError(
        `默认 Provider 不可用（${names}），本机存在其他可用 Provider（${otherLabels}），请在「同步设备」中手动选择替代模型`,
        providerFingerprint,
      );
    }
    throw new ModelOverrideRequiredError(
      `目标设备缺少可用模型（${names}），请先检查该设备的 Provider 登录状态`,
      providerFingerprint,
    );
  }
}

export function validateHostOverrides(
  snapshot: HubSnapshot,
  inspection: Awaited<ReturnType<typeof inspectHostViaRpc>>,
  effectiveOverrides: Record<string, KitProfileOverride | null>,
  explicitOverrides: Record<string, KitProfileOverride | null>,
) {
  const expectedById = new Map<string, KitProfile>((snapshot.bundle.profiles ?? []).map((p) => [p.id, p]));
  const providerMetaById = new Map((inspection.providers ?? []).map((p) => [p.id, p]));
  for (const [roleId, ov] of Object.entries(effectiveOverrides)) {
    if (roleId === "__proto__" || !ov || typeof ov !== "object") continue;
    const expected = expectedById.get(roleId);
    if (!expected) continue;
    const targetProvider =
      typeof ov.provider === "string" && ov.provider.trim() ? ov.provider.trim() : expected.provider;
    const targetModel = typeof ov.model === "string" && ov.model.trim() ? ov.model.trim() : expected.model;
    const models = Object.hasOwn(inspection.catalog, targetProvider)
      ? inspection.catalog[targetProvider]
      : undefined;
    if (!models) {
      throw Error(`目标设备暂未启用 Provider「${targetProvider}」，无法为「${expected.name ?? roleId}」应用此配置`);
    }
    const matchedModel = models.find((m) => m.id === targetModel);
    if (!matchedModel) {
      throw Error(`目标设备的 ${targetProvider} 不支持模型 ${targetModel}，请刷新模型列表后重新选择`);
    }
    const nextOv: KitProfileOverride = { ...ov };
    const providerChanged = targetProvider !== expected.provider;
    const effectiveThinking =
      nextOv.thinkingOptionId !== undefined ? nextOv.thinkingOptionId : (expected.thinkingOptionId ?? null);
    const thinkingSupported =
      !effectiveThinking || (matchedModel.thinkingOptions ?? []).some((t) => t.id === effectiveThinking);
    if (!thinkingSupported) {
      const explicitEntry = Object.hasOwn(explicitOverrides, roleId) ? explicitOverrides[roleId] : undefined;
      if (
        typeof explicitEntry?.thinkingOptionId === "string" &&
        explicitEntry.thinkingOptionId.trim()
      ) {
        throw Error(`模型 ${targetProvider}/${targetModel} 不支持思考强度 ${effectiveThinking}`);
      }
      nextOv.thinkingOptionId = null;
    }
    const targetProviderMeta = providerMetaById.get(targetProvider);
    const targetModes = targetProviderMeta?.modes ?? [];
    const expectedMode = typeof expected.modeId === "string" && expected.modeId.trim() ? expected.modeId.trim() : null;
    if (typeof nextOv.modeId === "string" && nextOv.modeId.trim()) {
      const requestedMode = nextOv.modeId.trim();
      if (targetModes.length > 0 && !targetModes.some((m) => m.id === requestedMode)) {
        const validList = targetModes.map((m) => m.id).join(" / ");
        throw Error(`Provider ${targetProvider} 不支持权限模式 ${requestedMode}（可用：${validList}）`);
      }
      nextOv.modeId = requestedMode;
    } else if (nextOv.modeId === undefined) {
      const needsModeReconcile =
        providerChanged ||
        Boolean(expectedMode && targetModes.length > 0 && !targetModes.some((m) => m.id === expectedMode));
      if (needsModeReconcile) {
        const resolved = resolveModeIdForProvider(expectedMode, targetProviderMeta);
        if (resolved !== expectedMode) {
          nextOv.modeId = resolved;
        }
      }
    }
    effectiveOverrides[roleId] = nextOv;
  }
}
