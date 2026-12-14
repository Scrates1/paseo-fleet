import type { PluginTheme } from "@getpaseo/plugin";
import type { Dispatch, SetStateAction } from "react";
import { Text, View } from "react-native";
import type { ModelRefreshSummary } from "./fleet-controller-model.ts";
import type { TranslateFn } from "./i18n.ts";
import type { FleetCatalogAggregate } from "./kit-model.ts";
import type { ModelProviderCatalog } from "./model-config-form.tsx";
import { ActionButton, QuietTag } from "./ui-primitives.tsx";

export interface CatalogRefreshState {
  serverId?: string;
  refreshing: boolean;
  summary: ModelRefreshSummary | null;
}

export interface HostCatalogProps {
  fleetCatalog?: FleetCatalogAggregate;
  onRefreshHostModels?: (serverId: string, provider: string) => Promise<ModelRefreshSummary>;
  refresh?: {
    state: Record<string, CatalogRefreshState>;
    setState: Dispatch<SetStateAction<Record<string, CatalogRefreshState>>>;
  };
}

function refreshKey(provider: string, serverId?: string) {
  return JSON.stringify([serverId, provider.trim()]);
}

export function clearCatalogRefresh(
  refresh: HostCatalogProps["refresh"],
  provider: string,
  serverId?: string,
) {
  const key = refreshKey(provider, serverId);
  refresh?.setState((prev) => {
    if (!prev[key]) return prev;
    const next = { ...prev };
    delete next[key];
    return next;
  });
}

interface HintProps {
  t: TranslateFn;
  colors: PluginTheme["colors"];
  catalog: ModelProviderCatalog;
  provider: string;
}

interface HeaderProps extends HintProps {
  serverId?: string;
  refresh?: HostCatalogProps["refresh"];
  onRefresh?: (provider: string) => Promise<ModelRefreshSummary>;
}

const row = { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 } as const;
const caption = { fontSize: 11, lineHeight: 16 };

function freshness(catalog: ModelProviderCatalog, provider: string, t: TranslateFn) {
  const entry = catalog.providers.find((p) => p.id === provider);
  const dates = [
    entry?.fetchedAt,
    catalog.fetchedAtByProvider?.get(provider),
    catalog.fetchedAt,
    entry?.inspectedAt,
    catalog.inspectedAt,
  ];
  const time = dates.map((date) => date ? Date.parse(date) : NaN).find(Number.isFinite);
  if (time === undefined) return null;
  const minutes = Math.floor((Date.now() - time) / 60000);
  if (minutes < 1) return t("modelForm.checkedNow");
  if (minutes < 60) return t("modelForm.checkedMinutes", { count: minutes });
  if (minutes < 1440) return t("modelForm.checkedHours", { count: Math.floor(minutes / 60) });
  return t("modelForm.checkedDays", { count: Math.floor(minutes / 1440) });
}

function refreshFeedback(summary: ModelRefreshSummary | null, t: TranslateFn) {
  if (!summary) return t("modelForm.refreshError");
  const { total, refreshed, failed, timedOut, snapshotOnly, offlineCount } = summary;
  if (!failed && !timedOut && !snapshotOnly && !offlineCount) return null;
  if (total === 0 && offlineCount > 0) {
    return t("modelForm.allDevicesOffline", { count: offlineCount });
  }
  const parts = [];
  if (refreshed) parts.push(t("modelForm.checkedDevices", { count: refreshed }));
  if (failed) parts.push(t("modelForm.refreshFailed", { count: failed }));
  if (timedOut) parts.push(t("modelForm.refreshTimeout", { count: timedOut }));
  if (snapshotOnly) parts.push(t("modelForm.snapshotOnly", { count: snapshotOnly }));
  if (offlineCount) parts.push(t("modelForm.offlineDevices", { count: offlineCount }));
  const details = parts.join(t("common.dotSeparator"));
  return failed || timedOut ? t("modelForm.previousResults", { details }) : details;
}

export function ModelCatalogHeaderBar(props: HeaderProps) {
  return renderCatalogHeader(props);
}

function renderCatalogHeader({
  t, colors, catalog, provider, serverId, refresh, onRefresh,
}: HeaderProps) {
  const id = provider.trim();
  if (!id) return null;
  const checked = freshness(catalog, id, t);
  const key = refreshKey(id, serverId);
  const current = refresh?.state[key];
  const feedback = current && !current.refreshing ? refreshFeedback(current.summary, t) : null;
  if (!checked && !onRefresh && !feedback) return null;

  async function checkModels() {
    if (!onRefresh || current?.refreshing) return;
    const pending = { serverId, refreshing: true, summary: null };
    const setState = refresh?.setState;
    setState?.((prev) => ({ ...prev, [key]: pending }));
    let summary: ModelRefreshSummary | null = null;
    try {
      summary = await onRefresh(id);
    } catch {
      // Rejected callbacks have no reliable device counts.
      summary = null;
    }
    // Discard late replies after changing provider or starting a newer check.
    setState?.((prev) => {
      if (prev[key] !== pending) return prev;
      return { ...prev, [key]: { serverId, refreshing: false, summary } };
    });
  }

  return (
    <View style={{ gap: 2 }}>
      <View style={row}>
        {checked && <Text style={{ ...caption, color: colors.foregroundMuted }}>{checked}</Text>}
        {onRefresh && (
          <ActionButton
            label={
              current?.refreshing
                ? t("modelForm.checkingModels")
                : serverId ? t("modelForm.refreshDevice") : t("modelForm.refreshModels")
            }
            variant="ghost"
            size="sm"
            disabled={current?.refreshing}
            onPress={checkModels}
            colors={colors}
          />
        )}
      </View>
      {feedback && <Text style={{ ...caption, color: colors.foregroundMuted }}>{feedback}</Text>}
    </View>
  );
}

export function SelectedModelCoverageHint({
  t, colors, catalog, provider, model,
}: HintProps & { model: string }) {
  if (!model.trim() || !provider.trim()) return null;
  const entry = catalog.providers.find((p) => p.id === provider.trim());
  const match = entry?.models.find((m) => m.id === model.trim());
  const count = match?.availableHostCount;
  const total = match?.observedHostCount;
  const style = { ...caption, color: colors.foregroundMuted };
  if (count != null && count > 0 && total != null && count < total) {
    return <Text style={style}>{t("modelForm.modelCoverage", { count, total })}</Text>;
  }
  if (match && count !== 0) return null;
  const inspected = entry?.available || entry?.inspectedAt || entry?.fetchedAt ||
    catalog.inspectedHostCount || catalog.inspectedAt || catalog.fetchedAt || total || entry?.models.length;
  if (!inspected) return null;
  return (
    <View style={row}>
      <QuietTag text={t("modelForm.unverified")} colors={colors} />
      <Text style={{ ...style, flexShrink: 1 }}>{t("modelForm.unverifiedHint")}</Text>
    </View>
  );
}

export function OtherDevicesModelsHint({
  t, colors, catalog, provider, serverId, fleetCatalog, onRefreshHostModels, refresh,
}: HintProps & HostCatalogProps & { serverId?: string }) {
  const id = provider.trim();
  const local = catalog.providers.find((p) => p.id === id);
  const listed = new Set(local?.models.map((m) => m.id));
  const others = [];
  for (const model of fleetCatalog?.modelsByProvider[id] ?? []) {
    if (listed.has(model.id)) continue;
    const count = model.availableHostIds
      ? model.availableHostIds.length - (serverId && model.availableHostIds.includes(serverId) ? 1 : 0)
      : model.availableHostCount;
    if (count === 0) continue;
    others.push({ id: model.id, count });
  }
  const header = renderCatalogHeader({
    t, colors, catalog, provider: id, serverId, refresh,
    onRefresh: onRefreshHostModels && serverId ? (pid) => onRefreshHostModels(serverId, pid) : undefined,
  });
  if (!header && !others.length) return null;
  return (
    <View style={{ paddingHorizontal: 12, gap: 4 }}>
      {header}
      {others.length > 0 && (
        <>
          <Text style={{ ...caption, color: colors.foregroundMuted }}>{t("modelForm.otherDevices")}</Text>
          <View style={row}>
            {others.slice(0, 4).map(({ id, count }) => (
              <QuietTag
                key={id}
                text={count ? [id, t("modelForm.deviceCount", { count })].join(t("common.dotSeparator")) : id}
                colors={colors}
              />
            ))}
            {others.length > 4 && <QuietTag text={`+${others.length - 4}`} colors={colors} />}
          </View>
          <Text style={{ ...caption, color: colors.foregroundMuted }}>{t("modelForm.otherDevicesHint")}</Text>
        </>
      )}
    </View>
  );
}
