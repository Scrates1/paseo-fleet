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
  availableHostCount?: number;
  observedHostCount?: number;
  availableHostIds?: readonly string[];
  id: string;
  label?: string;
  description?: string;
  isDefault?: boolean;
  defaultThinkingOptionId?: string | null;
  thinkingOptions: Array<{ id: string; label: string }>;
}

export interface FleetProviderMeta {
  latestFetchedAt?: string | null;
  latestInspectedAt?: string | null;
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
  hostIds: Set<string>;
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
  models?: Map<string, ModelAcc>;
  latestFetchedAt: string | null;
  latestInspectedAt: string | null;
};

function mergeModel(modelMap: Map<string, ModelAcc>, m: ModelCandidate, serverId: string) {
  let acc = modelMap.get(m.id);
  if (!acc) {
    acc = { thinkMap: new Map(), hostIds: new Set() };
    modelMap.set(m.id, acc);
  }
  acc.hostIds.add(serverId);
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

function latestTime(current: string | null, candidate?: string | null): string | null {
  if (!candidate) return current;
  const time = Date.parse(candidate);
  return time > (current ? Date.parse(current) : -Infinity) ? candidate : current;
}

function ensureProviderMeta(
  providers: Map<string, ProviderAcc>,
  id: string,
  inspectedAt: string,
  label?: string,
): ProviderAcc {
  let acc = providers.get(id);
  if (!acc) {
    acc = {
      id,
      label: formatProviderLabel(id, label),
      availableHostCount: 0,
      totalHostCount: 0,
      defaultModeId: null,
      defaultModeFromAvailable: false,
      modeMap: new Map(),
      latestFetchedAt: null,
      latestInspectedAt: null,
    };
    providers.set(id, acc);
  } else if (label?.trim() && acc.label === id) {
    acc.label = label.trim();
  }
  acc.latestInspectedAt = latestTime(acc.latestInspectedAt, inspectedAt);
  return acc;
}

function ingestHostProviders(providers: Map<string, ProviderAcc>, live: LiveHostInspection) {
  const seen = new Set<string>();
  for (const p of live.providers ?? []) {
    if (!p?.id) continue;
    const acc = ensureProviderMeta(providers, p.id, live.inspectedAt, p.label);
    acc.latestFetchedAt = latestTime(acc.latestFetchedAt, p.fetchedAt);
    if (!seen.has(p.id)) {
      seen.add(p.id);
      acc.totalHostCount++;
      if (p.available) acc.availableHostCount++;
    }
    if (p.defaultModeId && (!acc.defaultModeId || (p.available && !acc.defaultModeFromAvailable))) {
      acc.defaultModeId = p.defaultModeId;
      acc.defaultModeFromAvailable = Boolean(p.available);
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
  return seen;
}

function ingestHostCatalog(
  providers: Map<string, ProviderAcc>,
  live: LiveHostInspection,
  serverId: string,
  seen: ReadonlySet<string>,
) {
  for (const [provider, models] of Object.entries(live.catalog ?? {})) {
    if (!provider || !Array.isArray(models)) continue;
    const meta = ensureProviderMeta(providers, provider, live.inspectedAt);
    if (!seen.has(provider)) {
      meta.totalHostCount++;
      meta.availableHostCount++;
    }
    meta.models ??= new Map();
    for (const m of models) {
      if (m?.id) mergeModel(meta.models, m, serverId);
    }
  }
}

function buildAggregatedCatalog(
  providerMap: Map<string, ProviderAcc>,
  inspectedHostCount: number,
): FleetCatalogAggregate {
  const providers = [...providerMap.values()]
    .filter((p) => p.availableHostCount > 0 || p.models)
    .map((p) => p.id)
    .sort();
  const modelsByProvider: Record<string, FleetCatalogModel[]> = {};
  for (const provider of providers) {
    const meta = providerMap.get(provider)!;
    modelsByProvider[provider] = [...(meta.models ?? [])]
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
        availableHostCount: acc.hostIds.size,
        observedHostCount: Math.max(meta.availableHostCount, acc.hostIds.size),
        availableHostIds: [...acc.hostIds],
      }));
  }

  const providerDetails: Record<string, FleetProviderMeta> = {};
  for (const [pid, acc] of providerMap) {
    providerDetails[pid] = {
      id: pid,
      label: acc.label,
      availableHostCount: acc.availableHostCount,
      totalHostCount: acc.totalHostCount,
      defaultModeId: acc.defaultModeId,
      modes: [...acc.modeMap.values()],
      modelCount: acc.models?.size ?? 0,
      latestFetchedAt: acc.latestFetchedAt,
      latestInspectedAt: acc.latestInspectedAt,
    };
  }
  return { providers, providerDetails, inspectedHostCount, modelsByProvider };
}

export function aggregateFleetCatalog(
  inspections: Record<string, LiveHostInspection | undefined>,
  options?: { eligibleServerIds?: ReadonlySet<string> },
): FleetCatalogAggregate {
  const providers = new Map<string, ProviderAcc>();
  let inspectedHostCount = 0;
  for (const [serverId, live] of Object.entries(inspections)) {
    if (!live || (options?.eligibleServerIds && !options.eligibleServerIds.has(serverId))) continue;
    inspectedHostCount++;
    const seen = ingestHostProviders(providers, live);
    ingestHostCatalog(providers, live, serverId, seen);
  }
  return buildAggregatedCatalog(providers, inspectedHostCount);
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
  let skippedOnline = 0;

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
    if (rs.state === 'skipped') {
      skippedOnline++;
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

  const counts = { attentionHosts, adaptedCount, defaultCount, pendingCount, offlineCount, dots };
  if (inspectedOnline === 0 && skippedOnline > 0 && offlineCount === 0) {
    return {
      tone: 'neutral',
      summaryText: tr('roles.fleetSummary.noDevices'),
      ...counts,
    };
  }

  return summarizeCounts(
    counts,
    inspectedOnline,
    managed.length - skippedOnline,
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
