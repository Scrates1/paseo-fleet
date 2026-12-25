import type { HostViewModel, HubSourceInfo } from "./fleet-model.ts";
import type { TranslateFn } from "./i18n.ts";
import type { KitStoreState } from "./kit-store.ts";
import type { useFleetController } from "./use-fleet-controller.ts";
import type { FleetHealthSummary, WorkspaceNav, WorkspaceNavItem } from "./workspace-nav-rail.tsx";
import { ROUTE_ROLES } from "../shared/role-routes.ts";

export function resolveInitialNav(raw?: string): WorkspaceNav {
  if (raw === "skills" || raw === "devices" || raw === "settings" || raw === "roles") {
    return raw;
  }
  return "roles";
}

export function generateDuplicateSkillSlug(baseName: string, existingNames: readonly string[]): string {
  const used = new Set(existingNames);
  const base = `${baseName.slice(0, 56)}-copy`;
  if (!used.has(base)) return base;
  for (let i = 2; i < 100; i++) {
    const candidate = `${baseName.slice(0, 52)}-copy-${i}`;
    if (!used.has(candidate)) return candidate;
  }
  return `skill-${Date.now().toString(36)}`;
}

export function describeFleetHealth({
  repoConfigured,
  t,
  kitStore,
  fleet,
  managedTotalCount,
  fleetObsSettled,
  backgroundSyncing,
  pushingDevicesCount,
  attentionCount,
  onlineActiveCount,
  syncedCount,
  offlineOrExcludedCount,
}: {
  repoConfigured: boolean;
  t: TranslateFn;
  kitStore: KitStoreState;
  fleet: ReturnType<typeof useFleetController>;
  managedTotalCount: number;
  fleetObsSettled: boolean;
  backgroundSyncing: boolean;
  pushingDevicesCount: number;
  attentionCount: number;
  onlineActiveCount: number;
  syncedCount: number;
  offlineOrExcludedCount: number;
}): FleetHealthSummary {
  if (!repoConfigured) {
    return { text: t("surface.sidebarUnconfigured"), tone: "warning", quiet: false };
  }
  if (kitStore.needsInit) {
    return { text: t("surface.fleetNeedsInit"), tone: "accent", quiet: false };
  }
  if (!fleet.hubDirectory.supported) {
    return {
      text: fleet.hubLoaded ? t("surface.fleetLocalPreviewOnly") : t("surface.sidebarConnecting"),
      tone: "neutral",
      quiet: true,
    };
  }
  if (managedTotalCount === 0) {
    return { text: t("surface.sidebarNoDevices"), tone: "neutral", quiet: true };
  }
  if (!fleetObsSettled) {
    return { text: t("surface.sidebarChecking"), tone: "neutral", quiet: true };
  }
  if (backgroundSyncing) {
    return {
      text:
        fleet.batchBusy && fleet.batchProgress
          ? fleet.batchProgress
          : t("surface.fleetSyncingBackground", { count: Math.max(1, pushingDevicesCount) }),
      tone: "accent",
      quiet: false,
      spinning: true,
    };
  }
  if (attentionCount > 0) {
    return {
      text: t("surface.sidebarAttention", { count: attentionCount }),
      tone: "danger",
      quiet: false,
    };
  }
  if (onlineActiveCount === 0) {
    return {
      text: t("surface.fleetZeroOnline", { total: managedTotalCount }),
      tone: "neutral",
      quiet: true,
    };
  }
  if (syncedCount >= onlineActiveCount) {
    return {
      text:
        offlineOrExcludedCount > 0
          ? t("surface.fleetOnlineSynced", {
              online: onlineActiveCount,
              total: managedTotalCount,
            })
          : t("surface.fleetSynced", { synced: syncedCount, total: managedTotalCount }),
      tone: "success",
      quiet: true,
    };
  }
  return {
    text: t("surface.fleetOnline", { online: onlineActiveCount, total: managedTotalCount }),
    tone: "accent",
    quiet: true,
  };
}

export function buildNavigationItems({
  kitStore,
  hubSource,
  fleet,
  hostModels,
  t,
  fleetObsSettled,
  attentionCount,
}: {
  kitStore: KitStoreState;
  hubSource: HubSourceInfo | null;
  fleet: ReturnType<typeof useFleetController>;
  hostModels: HostViewModel[];
  t: TranslateFn;
  fleetObsSettled: boolean;
  attentionCount: number;
}) {
  const rolesBadgeCount = kitStore.needsInit
    ? undefined
    : kitStore.kit
      ? kitStore.kit.roleRoutes
        ? ROUTE_ROLES.length
        : kitStore.kit.profiles.length
      : hubSource?.skills?.includes("paseo-engineering")
        ? undefined
        : hubSource?.profiles
          ? hubSource.profiles.length
          : undefined;
  const skillsBadgeCount = kitStore.needsInit
    ? undefined
    : kitStore.kit
      ? kitStore.kit.skills.length
      : hubSource?.skills
        ? hubSource.skills.length
        : undefined;
  const devicesBadgeCount = fleet.hubLoaded ? hostModels.length : undefined;

  const navItems: WorkspaceNavItem[] = [
    {
      id: "roles",
      label: t("nav.roles"),
      compactLabel: t("nav.rolesShort"),
      icon: "Users",
      group: "workspace",
      count: rolesBadgeCount,
    },
    {
      id: "skills",
      label: t("nav.skills"),
      compactLabel: t("nav.skillsShort"),
      icon: "FileText",
      group: "workspace",
      count: skillsBadgeCount,
    },
    {
      id: "devices",
      label: t("nav.devices"),
      compactLabel: t("nav.devicesShort"),
      icon: "Monitor",
      group: "workspace",
      count: devicesBadgeCount,
      alertDot: fleetObsSettled && attentionCount > 0,
    },
    {
      id: "settings",
      label: t("nav.settings"),
      compactLabel: t("nav.settingsShort"),
      icon: "Settings",
      group: "config",
    },
  ];
  return navItems;
}
