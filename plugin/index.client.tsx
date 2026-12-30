import type { PluginClientContext, PluginSurfaceProps } from "@getpaseo/plugin/client";
import { registerPersonalAgentComposer } from "./client/composer-personal-agent.tsx";
import { Dashboard } from "./client/dashboard.tsx";
import { messages } from "./client/i18n.ts";
import { SettingsScreen } from "./client/settings-screen.tsx";
import { SidebarObserver } from "./client/sidebar-observer.tsx";

export default function contribute(client: PluginClientContext) {
  const openStudio =
    typeof client.openScreen === "function"
      ? () => client.openScreen({ screenId: "manager" })
      : undefined;
  const BoundSettingsScreen = (props: PluginSurfaceProps) => (
    <SettingsScreen {...props} onOpenStudio={openStudio} />
  );

  const cleanups = [
    ...registerPersonalAgentComposer(client),
    client.addScreen({
      id: "manager",
      title: messages.message("surface.screenTitle"),
      Component: Dashboard,
    }),
    client.addSettingsScreen({
      id: "policy",
      title: messages.message("surface.settingsTitle"),
      icon: "Settings",
      Component: BoundSettingsScreen,
    }),
    client.addSidebarFooterItem({
      id: "observer",
      title: messages.message("surface.sidebarTitle"),
      Component: SidebarObserver,
    }),
    client.addCommandCenterItem({
      id: "open-manager",
      title: messages.message("command.openManager"),
      icon: "RefreshCw",
      keywords: [
        "fleet",
        "shared",
        "sync",
        "config",
        "profile",
        "roles",
        "skills",
        "devices",
        "upstream",
        "同步",
        "共享配置",
        "角色",
        "技能",
        "设备",
      ],
      context: "global",
      onSelect: (ctx) => ctx.openScreen({ screenId: "manager" }),
    }),
    client.addCommandCenterItem({
      id: "open-policy-settings",
      title: messages.message("command.openSettings"),
      icon: "Settings",
      keywords: [
        "fleet",
        "shared",
        "sync",
        "policy",
        "settings",
        "upstream",
        "extends",
        "同步策略",
        "同步设置",
        "上游继承",
      ],
      context: "global",
      onSelect: (ctx) => ctx.openScreen({ screenId: "manager", params: { tab: "settings" } }),
    }),
  ];
  let cleaned = false;
  return () => {
    if (cleaned) return;
    cleaned = true;
    for (const cleanup of cleanups.reverse()) cleanup();
  };
}
