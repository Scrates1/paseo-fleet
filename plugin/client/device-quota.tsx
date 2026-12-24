import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { currentPools, hubQuotaRpc, type QuotaPool } from "../shared/contracts-quota.ts";
import type { DeviceManageViewProps } from "./device-manage-view.tsx";
import type { TranslateFn } from "./i18n.ts";
import { resolveObserverRpcIdentity } from "./observer-state.ts";
import { ActionButton, HairlineList, QuietTag } from "./ui-primitives.tsx";

interface QuotaRequest {
  host: unknown;
  target: string;
  pending: boolean;
  pools: QuotaPool[];
}

// Only the inspected device's exact catalog entry can establish readiness.
// Refresh failures may leave an older catalog in memory for manual editing.
function deepSeekProviderStatus(model: DeviceManageViewProps["model"]) {
  const { live, inspectState } = model;
  if (inspectState?.state !== "ready" || !live?.providers ||
      live.refreshOutcome === "timeout" || live.refreshOutcome === "provider_error") return "unknown";
  const provider = live.providers.find(p => p.id === "deepseek");
  if (provider?.status === "loading") return "unknown";
  const ready = provider?.enabled && provider.available && provider.status === "ready" && !provider.error &&
    live.catalog.deepseek?.some(m => m.id === "deepseek-flash" && m.thinkingOptions.some(o => o.id === "high"));
  return ready ? "providerReady" : "providerNotReady";
}

export function useDeviceQuota({ rpc, model }: Pick<DeviceManageViewProps, "rpc" | "model">) {
  const { serverId, registrationId, hasRealServerId } = model.host;
  const target = JSON.stringify([serverId, registrationId]);
  const host = resolveObserverRpcIdentity(rpc);
  const enabled = Boolean(hasRealServerId && model.online && !model.excluded);
  const [request, setRequest] = useState<QuotaRequest | null>(null);
  const active = enabled && request?.host === host && request?.target === target ? request : null;
  useEffect(() => {
    setRequest(null);
  }, [host, target, enabled]);

  // Expire the visible snapshot locally. Never schedule another RPC.
  useEffect(() => {
    if (!active) return;
    const expiry = Math.min(...active.pools.filter(p => p.state !== "unknown" && p.expiresAt)
      .map(p => Date.parse(p.expiresAt!)));
    if (!Number.isFinite(expiry)) return;
    const timer = setTimeout(() => {
      setRequest(prev => prev === active ? { ...prev, pools: currentPools(prev.pools) } : prev);
    }, Math.min(2147483647, Math.max(0, expiry - Date.now())));
    return () => clearTimeout(timer);
  }, [active]);

  async function read(refresh: boolean) {
    if (!enabled || active?.pending) return;
    const next = { host, target, pending: true, pools: [] };
    setRequest(next);
    let pools: QuotaPool[] = [];
    try {
      const raw = await rpc(hubQuotaRpc, { targetServerId: serverId, refresh });
      const result = hubQuotaRpc.output.parse(raw);
      if (result.serverId === serverId) pools = currentPools(result.projection.pools);
    } catch {
      // A failed read must not leave a previous result visible.
    }
    setRequest(prev => prev === next ? { ...next, pending: false, pools } : prev);
  }
  const providerStatus = enabled ? deepSeekProviderStatus(model) : "unknown";
  return { enabled, active, read, providerStatus } as const;
}

export function DeviceQuota({ quota, colors, t, locked }: {
  quota: ReturnType<typeof useDeviceQuota>;
  colors: DeviceManageViewProps["colors"];
  t: TranslateFn;
  locked: boolean;
}) {
  const { active, enabled, read } = quota;
  const disabled = locked || !enabled || active?.pending;
  const rows = currentPools(active?.pools ?? []);
  const balance = rows.find(row => row.source === "deepseek");
  const displayRows: QuotaPool[] = [
    balance ?? { source: "deepseek", pool: "deepseek", state: "unknown", fetchedAt: null, expiresAt: null },
    ...rows.filter(row => row.source !== "deepseek"),
  ];
  const unknown = t("deviceDetail.unknown");
  return (
    <HairlineList colors={colors} title={t("deviceDetail.quotaTitle")}>
      <View style={{ padding: 12, gap: 8 }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{t("deviceDetail.quotaHint")}</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <ActionButton colors={colors} size="sm" label={t("deviceDetail.quotaRead")}
            disabled={disabled} onPress={() => void read(false)} />
          <ActionButton colors={colors} size="sm" label={t("deviceDetail.quotaRefresh")}
            disabled={disabled} onPress={() => void read(true)} />
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          <Text style={{ color: colors.foreground }}>{t("deviceDetail.deepSeekProvider")}</Text>
          <QuietTag colors={colors} text={t(`deviceDetail.${quota.providerStatus}`)} />
        </View>
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{t("deviceDetail.deepSeekHint")}</Text>
        {displayRows.map(row => (
          <View key={row.source + "/" + row.pool} style={{ gap: 4 }}>
            <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
              <Text style={{ color: colors.foreground }}>
                {row.source === "deepseek" ? t("deviceDetail.deepSeekBalance") : row.source + " / " + row.pool}
              </Text>
              <QuietTag colors={colors} text={active?.pending ? t("common.checking") : t(`deviceDetail.${row.state}`)}
                tone={row.state === "exhausted" ? "warning" : row.state === "available" ? "success" : "neutral"} />
            </View>
            {(row.fetchedAt || row.expiresAt) && (
              <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                {t("deviceDetail.quotaTimes", {
                  fetched: row.fetchedAt ? new Date(row.fetchedAt).toLocaleString() : unknown,
                  expires: row.expiresAt ? new Date(row.expiresAt).toLocaleString() : unknown,
                })}
              </Text>
            )}
          </View>
        ))}
      </View>
    </HairlineList>
  );
}
