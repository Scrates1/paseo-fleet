import { createStaticTranslator, type TranslateFn } from './i18n-resources.ts';
import {
  formatProviderLabel,
  type ModelCandidate,
  type ProviderModeOption,
} from '../shared/remote-ops.ts';
import type { HostViewModel, LiveHostInspection } from './fleet-model.ts';
import type { KitProfile } from './kit-model.ts';

const defaultZhTranslator = createStaticTranslator('zh-CN');

export interface FleetCatalogModel {
  id: string;
  label?: string;
  description?: string;
  isDefault?: boolean;
  defaultThinkingOptionId?: string | null;
  thinkingOptions: Array<{ id: string; label: string }>;
}

export interface FleetProviderMeta {
  id: string;
  label: string;
  availableHostCount: number;
  totalHostCount: number;
  defaultModeId: string | null;
  modes: ProviderModeOption[];
  modelCount: number;
}

export interface FleetCatalogAggregate {
  providers: string[];
  providerDetails?: Record<string, FleetProviderMeta>;
  inspectedHostCount?: number;
  modelsByProvider: Record<string, FleetCatalogModel[]>;
}

type ModelAcc = {
  label?: string;
  description?: string;
  isDefault?: boolean;
  defaultThinkingOptionId?: string | null;
  thinkMap: Map<string, { id: string; label: string }>;
};
type ProviderAcc = {
  id: string;
  label: string;
  availableHostCount: number;
  totalHostCount: number;
  defaultModeId: string | null;
  defaultModeFromAvailable: boolean;
  modeMap: Map<string, ProviderModeOption>;
  hasCatalogEntry: boolean;
};

function mergeModel(modelMap: Map<string, ModelAcc>, m: ModelCandidate) {
  let acc = modelMap.get(m.id);
  if (!acc) {
    acc = { thinkMap: new Map() };
    modelMap.set(m.id, acc);
  }
  if (!acc.label && typeof m.label === 'string' && m.label.trim()) {
    acc.label = m.label.trim();
  }
  if (!acc.description && typeof m.description === 'string' && m.description.trim()) {
    acc.description = m.description.trim();
  }
  if (m.isDefault === true) {
    acc.isDefault = true;
  }
  if (
    !acc.defaultThinkingOptionId &&
    typeof m.defaultThinkingOptionId === 'string' &&
    m.defaultThinkingOptionId.trim()
  ) {
    acc.defaultThinkingOptionId = m.defaultThinkingOptionId.trim();
  }
  for (const opt of m.thinkingOptions ?? []) {
    if (opt?.id && !acc.thinkMap.has(opt.id)) {
      acc.thinkMap.set(opt.id, { id: opt.id, label: opt.label || opt.id });
    }
  }
}

export function aggregateFleetCatalog(
  inspections: Record<string, LiveHostInspection | undefined>,
): FleetCatalogAggregate {
  const providerModelMap = new Map<string, Map<string, ModelAcc>>();
  const providerMetaMap = new Map<string, ProviderAcc>();
  let inspectedHostCount = 0;

  const ensureProviderMeta = (providerId: string, explicitLabel?: string): ProviderAcc => {
    let acc = providerMetaMap.get(providerId);
    if (!acc) {
      acc = {
        id: providerId,
        label: formatProviderLabel(providerId, explicitLabel),
        availableHostCount: 0,
        totalHostCount: 0,
        defaultModeId: null,
        defaultModeFromAvailable: false,
        modeMap: new Map(),
        hasCatalogEntry: false,
      };
      providerMetaMap.set(providerId, acc);
    } else if (
      explicitLabel &&
      explicitLabel.trim() &&
      explicitLabel.trim() !== providerId &&
      acc.label === providerId
    ) {
      acc.label = explicitLabel.trim();
    }
    return acc;
  };

  for (const live of Object.values(inspections)) {
    if (!live) continue;
    inspectedHostCount++;
    const hostSeenProviders = new Set<string>();

    for (const p of live.providers ?? []) {
      if (!p?.id) continue;
      hostSeenProviders.add(p.id);
      const acc = ensureProviderMeta(p.id, p.label);
      acc.totalHostCount++;
      if (p.available) {
        acc.availableHostCount++;
      }
      if (p.defaultModeId) {
        if (!acc.defaultModeId || (p.available && !acc.defaultModeFromAvailable)) {
          acc.defaultModeId = p.defaultModeId;
          acc.defaultModeFromAvailable = Boolean(p.available);
        }
      }
      for (const mode of p.modes ?? []) {
        if (mode?.id && !acc.modeMap.has(mode.id)) {
          acc.modeMap.set(mode.id, {
            id: mode.id,
            label: mode.label || mode.id,
            ...(mode.description ? { description: mode.description } : {}),
          });
        }
      }
    }

    if (live.catalog) {
      for (const [provider, models] of Object.entries(live.catalog)) {
        if (!provider || !Array.isArray(models)) continue;
        const meta = ensureProviderMeta(provider);
        meta.hasCatalogEntry = true;
        if (!hostSeenProviders.has(provider)) {
          meta.totalHostCount++;
          meta.availableHostCount++;
        }
        let modelMap = providerModelMap.get(provider);
        if (!modelMap) {
          modelMap = new Map();
          providerModelMap.set(provider, modelMap);
        }
        for (const m of models) {
          if (m?.id) mergeModel(modelMap, m);
        }
      }
    }
  }

  const providers = [...providerMetaMap.values()]
    .filter((p) => p.availableHostCount > 0 || p.hasCatalogEntry)
    .map((p) => p.id)
    .sort();

  const modelsByProvider: Record<string, FleetCatalogModel[]> = {};
  for (const provider of providers) {
    const modelMap = providerModelMap.get(provider);
    modelsByProvider[provider] = modelMap
      ? [...modelMap.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([id, acc]) => ({
            id,
            ...(acc.label ? { label: acc.label } : {}),
            ...(acc.description ? { description: acc.description } : {}),
            ...(acc.isDefault ? { isDefault: true } : {}),
            ...(acc.defaultThinkingOptionId
              ? { defaultThinkingOptionId: acc.defaultThinkingOptionId }
              : {}),
            thinkingOptions: [...acc.thinkMap.values()],
          }))
      : [];
  }

  const providerDetails: Record<string, FleetProviderMeta> = {};
  for (const [pid, acc] of providerMetaMap.entries()) {
    providerDetails[pid] = {
      id: pid,
      label: acc.label,
      availableHostCount: acc.availableHostCount,
      totalHostCount: acc.totalHostCount,
      defaultModeId: acc.defaultModeId,
      modes: [...acc.modeMap.values()],
      modelCount: modelsByProvider[pid]?.length ?? 0,
    };
  }

  return { providers, providerDetails, inspectedHostCount, modelsByProvider };
}

export function isModelConfigAvailableOnHost(
  config: {
    provider: string;
    model: string;
    thinkingOptionId?: string | null;
    modeId?: string | null;
  },
  live: LiveHostInspection | undefined,
): boolean {
  if (!live || !config.provider || !config.model) return false;
  const prov = (live.providers ?? []).find((p) => p.id === config.provider);
  if (prov && !prov.available) return false;
  const models = live.catalog?.[config.provider] ?? [];
  const matched = models.find((m) => m?.id === config.model);
  if (!matched) return false;
  const thinkId = typeof config.thinkingOptionId === 'string' ? config.thinkingOptionId.trim() : '';
  if (thinkId) {
    const opts = matched.thinkingOptions ?? [];
    if (!opts.some((t) => (t?.id ?? t) === thinkId)) {
      return false;
    }
  }
  const modeId = typeof config.modeId === 'string' ? config.modeId.trim() : '';
  if (modeId && prov?.modes && prov.modes.length > 0) {
    if (!prov.modes.some((m) => m.id === modeId)) {
      return false;
    }
  }
  return true;
}

export interface RoleHostDot {
  serverId: string;
  label: string;
  state: 'default' | 'adapted' | 'attention' | 'pending' | 'offline';
  detail: string;
}

export interface RoleFleetSummary {
  tone: 'success' | 'warning' | 'danger' | 'accent' | 'neutral';
  summaryText: string;
  attentionHosts: string[];
  adaptedCount: number;
  defaultCount: number;
  pendingCount: number;
  offlineCount: number;
  dots: RoleHostDot[];
}

export function computeRoleFleetSummary(
  role: KitProfile,
  hostModels: readonly HostViewModel[],
  t?: TranslateFn,
): RoleFleetSummary {
  const tr = t ?? defaultZhTranslator;
  const managed = hostModels.filter((m) => !m.excluded);
  if (managed.length === 0) {
    return {
      tone: 'neutral',
      summaryText: tr('roles.fleetSummary.noDevices'),
      attentionHosts: [],
      adaptedCount: 0,
      defaultCount: 0,
      pendingCount: 0,
      offlineCount: 0,
      dots: [],
    };
  }

  const dots: RoleHostDot[] = [];
  const attentionHosts: string[] = [];
  let adaptedCount = 0;
  let defaultCount = 0;
  let pendingCount = 0;
  let offlineCount = 0;
  let inspectedOnline = 0;

  for (const m of managed) {
    if (!m.online || !m.host.hasRealServerId) {
      offlineCount++;
      dots.push({
        serverId: m.host.serverId,
        label: m.host.label,
        state: 'offline',
        detail: tr('roles.fleetSummary.offline'),
      });
      continue;
    }
    const rs = m.live?.roleStatuses?.find((r) => r.id === role.id);
    if (!rs) {
      dots.push({
        serverId: m.host.serverId,
        label: m.host.label,
        state: 'offline',
        detail: tr('roles.fleetSummary.pendingCheck'),
      });
      continue;
    }
    inspectedOnline++;
    if (rs.state === 'blocked' || rs.state === 'drifted') {
      attentionHosts.push(m.host.label);
      dots.push({
        serverId: m.host.serverId,
        label: m.host.label,
        state: 'attention',
        detail:
          rs.state === 'drifted'
            ? tr('roles.fleetSummary.modelInvalid')
            : tr('roles.fleetSummary.needsModel'),
      });
    } else if (rs.state === 'missing') {
      pendingCount++;
      dots.push({
        serverId: m.host.serverId,
        label: m.host.label,
        state: 'pending',
        detail: tr('roles.fleetSummary.pendingSync'),
      });
    } else if (rs.state === 'adapted') {
      adaptedCount++;
      dots.push({
        serverId: m.host.serverId,
        label: m.host.label,
        state: 'adapted',
        detail: rs.actualModel || tr('roles.fleetSummary.customConfig'),
      });
    } else {
      defaultCount++;
      dots.push({
        serverId: m.host.serverId,
        label: m.host.label,
        state: 'default',
        detail: tr('roles.fleetSummary.followDefault'),
      });
    }
  }

  return summarizeCounts(
    { attentionHosts, adaptedCount, defaultCount, pendingCount, offlineCount, dots },
    inspectedOnline,
    managed.length,
    tr,
  );
}

function summarizeCounts(
  counts: Omit<RoleFleetSummary, 'tone' | 'summaryText'>,
  inspectedOnline: number,
  managedCount: number,
  tr: TranslateFn,
): RoleFleetSummary {
  const { attentionHosts, adaptedCount, defaultCount, pendingCount, offlineCount } = counts;
  if (attentionHosts.length > 0) {
    return {
      tone: 'danger',
      summaryText:
        defaultCount + adaptedCount > 0
          ? tr('roles.fleetSummary.attentionWithOk', {
              ok: defaultCount + adaptedCount,
              count: attentionHosts.length,
            })
          : tr('roles.fleetSummary.attentionOnly', { count: attentionHosts.length }),
      ...counts,
    };
  }

  if (inspectedOnline === 0) {
    return {
      tone: 'neutral',
      summaryText:
        offlineCount === managedCount
          ? tr('roles.fleetSummary.allOffline', { count: offlineCount })
          : tr('roles.fleetSummary.checkingStatus'),
      ...counts,
    };
  }

  if (pendingCount > 0) {
    const syncedNow = defaultCount + adaptedCount;
    return {
      tone: 'accent',
      summaryText:
        syncedNow > 0
          ? tr('roles.fleetSummary.pendingWithSynced', {
              synced: syncedNow,
              count: pendingCount,
            })
          : tr('roles.fleetSummary.pendingOnly', { count: pendingCount }),
      ...counts,
    };
  }

  if (adaptedCount > 0) {
    const parts: string[] = [];
    if (defaultCount > 0) {
      parts.push(tr('roles.fleetSummary.defaultPart', { count: defaultCount }));
    }
    parts.push(tr('roles.fleetSummary.adaptedPart', { count: adaptedCount }));
    return {
      tone: 'warning',
      summaryText: parts.join(tr('common.dotSeparator')),
      ...counts,
    };
  }

  return {
    tone: 'success',
    summaryText:
      offlineCount > 0
        ? tr('roles.fleetSummary.onlineConsistent', { count: defaultCount })
        : tr('roles.fleetSummary.allConsistent', { count: defaultCount }),
    ...counts,
  };
}
