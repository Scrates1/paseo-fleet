import React, { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { ExternalLink, Icon, copyText } from "@getpaseo/plugin/client/ui";
import * as c from "../shared/contracts.ts";
import type { Rpc } from "../shared/remote-ops.ts";
import {
  buildReleaseTagUrl,
  PLUGIN_RELEASES_BASE_URL,
  PLUGIN_VERSION,
} from "../shared/version.ts";
import { useFleetTranslation } from "./i18n.ts";
import { resolveObserverRpcIdentity } from "./observer-state.ts";
import { ActionButton, HairlineList, QuietTag } from "./ui-primitives.tsx";

const MONO_FONT_FAMILY = "monospace";

interface PluginUpdateStoreState {
  snapshot: c.HubPluginVersionOutput | null;
  checking: boolean;
  initialChecked: boolean;
}

let storeState: PluginUpdateStoreState = {
  snapshot: null,
  checking: false,
  initialChecked: false,
};
let storeEpoch = 0;
let activeRpcIdentity: unknown = null;
let sessionDismissedVersion: string | null = null;
let inFlightBackgroundCheck: Promise<c.HubPluginVersionOutput | null> | null = null;
const storeListeners = new Set<() => void>();

function notifyListeners(): void {
  for (const fn of [...storeListeners]) {
    try {
      fn();
    } catch {
      // Ignore subscriber render listener error.
    }
  }
}

export function clearPluginUpdateClientCache(): void {
  storeEpoch += 1;
  activeRpcIdentity = null;
  sessionDismissedVersion = null;
  storeState = {
    snapshot: null,
    checking: false,
    initialChecked: false,
  };
  inFlightBackgroundCheck = null;
  notifyListeners();
}

function ensureRpcBoundToStore(rpc: Rpc): void {
  const rpcIdentity = resolveObserverRpcIdentity(rpc);
  if (activeRpcIdentity === null) {
    activeRpcIdentity = rpcIdentity;
    return;
  }
  if (activeRpcIdentity !== rpcIdentity) {
    // Active Paseo daemon / host switched — reset singleton cache cleanly.
    storeEpoch += 1;
    activeRpcIdentity = rpcIdentity;
    sessionDismissedVersion = null;
    storeState = {
      snapshot: null,
      checking: false,
      initialChecked: false,
    };
    inFlightBackgroundCheck = null;
  }
}

function isValidPluginVersionOutput(value: unknown): value is c.HubPluginVersionOutput {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.currentVersion === "string" &&
    (v.latestStableVersion === null || typeof v.latestStableVersion === "string") &&
    typeof v.updateAvailable === "boolean" &&
    typeof v.shouldNotify === "boolean" &&
    typeof v.updateCommand === "string"
  );
}

export function resolveSafeReleaseUrl(
  rawUrl: string | null | undefined,
  version: string | null | undefined,
): string {
  if (
    typeof rawUrl === "string" &&
    (rawUrl === PLUGIN_RELEASES_BASE_URL || rawUrl.startsWith(`${PLUGIN_RELEASES_BASE_URL}/tag/v`))
  ) {
    return rawUrl;
  }
  return buildReleaseTagUrl(version);
}

function applySessionDismissalGuard(res: c.HubPluginVersionOutput): c.HubPluginVersionOutput {
  if (sessionDismissedVersion && res.latestStableVersion === sessionDismissedVersion) {
    return {
      ...res,
      dismissedVersion: sessionDismissedVersion,
      shouldNotify: false,
    };
  }
  return res;
}

async function requestPluginVersionCheck(
  rpc: Rpc,
  options?: { forceRefresh?: boolean },
): Promise<c.HubPluginVersionOutput | null> {
  ensureRpcBoundToStore(rpc);
  const forceRefresh = Boolean(options?.forceRefresh);
  if (!forceRefresh && inFlightBackgroundCheck) {
    return inFlightBackgroundCheck;
  }

  const reqEpoch = storeEpoch;
  storeState = {
    ...storeState,
    checking: true,
    initialChecked: true,
  };
  notifyListeners();

  let task: Promise<c.HubPluginVersionOutput | null> | null = null;
  task = (async () => {
    try {
      const res = await rpc(
        c.hubPluginVersionRpc,
        forceRefresh ? { forceRefresh: true } : {},
      );
      if (reqEpoch !== storeEpoch) return null;
      if (isValidPluginVersionOutput(res)) {
        const guarded = applySessionDismissalGuard(res);
        storeState = {
          snapshot: guarded,
          checking: false,
          initialChecked: true,
        };
        notifyListeners();
        return guarded;
      }
      storeState = {
        ...storeState,
        checking: false,
        initialChecked: true,
      };
      notifyListeners();
      return null;
    } catch {
      if (reqEpoch !== storeEpoch) return null;
      // 100% silent degradation for background checks on offline/intranet hosts.
      storeState = {
        ...storeState,
        checking: false,
        initialChecked: true,
      };
      notifyListeners();
      return null;
    } finally {
      if (!forceRefresh && inFlightBackgroundCheck === task) {
        inFlightBackgroundCheck = null;
      }
    }
  })();

  if (!forceRefresh) {
    inFlightBackgroundCheck = task;
  }
  return task;
}

async function dismissPluginVersion(rpc: Rpc, version: string): Promise<void> {
  ensureRpcBoundToStore(rpc);
  const reqEpoch = storeEpoch;
  sessionDismissedVersion = version;
  const prevSnapshot = storeState.snapshot;

  if (prevSnapshot) {
    storeState = {
      ...storeState,
      snapshot: {
        ...prevSnapshot,
        dismissedVersion: version,
        shouldNotify: false,
      },
    };
    notifyListeners();
  }
  try {
    const res = await rpc(c.hubPluginVersionRpc, { dismissVersion: version });
    if (reqEpoch !== storeEpoch) return;
    if (isValidPluginVersionOutput(res)) {
      // Preserve known latestStableVersion/updateCommand if server worker restarted cold with null cache.
      const merged: c.HubPluginVersionOutput =
        res.latestStableVersion === null && prevSnapshot?.latestStableVersion === version
          ? {
              ...prevSnapshot,
              dismissedVersion: version,
              shouldNotify: false,
            }
          : applySessionDismissalGuard(res);
      storeState = {
        ...storeState,
        snapshot: merged,
      };
      notifyListeners();
    }
  } catch {
    // Keep optimistic dismissal in memory for the current session even if write fails.
  }
}

function usePluginUpdateState(rpc: Rpc, autoBackgroundCheck = true) {
  ensureRpcBoundToStore(rpc);
  const [, setTick] = useState(0);
  const rpcRef = useRef(rpc);
  rpcRef.current = rpc;

  useEffect(() => {
    const listener = () => setTick((n) => n + 1);
    storeListeners.add(listener);
    if (autoBackgroundCheck && !storeState.initialChecked && !inFlightBackgroundCheck) {
      void requestPluginVersionCheck(rpcRef.current, { forceRefresh: false });
    }
    return () => {
      storeListeners.delete(listener);
    };
  }, [rpc, autoBackgroundCheck]);

  return storeState;
}

function ReleaseNotesLinkButton({
  href,
  label,
  accessibilityLabel,
  colors,
}: {
  href: string;
  label: string;
  accessibilityLabel: string;
  colors: PluginTheme["colors"];
}) {
  return (
    <ExternalLink href={href} accessibilityLabel={accessibilityLabel}>
      <View
        style={{
          minHeight: 30,
          paddingHorizontal: 10,
          paddingVertical: 5,
          borderRadius: 7,
          backgroundColor: colors.surface2,
          borderWidth: 1,
          borderColor: colors.border,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: "600", color: colors.foreground }}>
          {label}
        </Text>
      </View>
    </ExternalLink>
  );
}

/**
 * Quiet desktop left-rail footer pill (`● 有新版本 vX.Y.Z` / `● Update · vX.Y.Z`).
 * Renders nothing unless `shouldNotify === true`.
 */
export function PluginUpdateRailPill({
  rpc,
  colors,
  standalone = false,
  onOpenSettings,
}: {
  rpc: Rpc;
  colors: PluginTheme["colors"];
  standalone?: boolean;
  onOpenSettings: () => void;
}) {
  const { t } = useFleetTranslation();
  const { snapshot } = usePluginUpdateState(rpc, true);

  if (!snapshot?.shouldNotify || !snapshot.latestStableVersion) {
    return null;
  }

  const latest = snapshot.latestStableVersion;

  const pill = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("pluginUpdate.railPillA11y", { version: latest })}
      onPress={onOpenSettings}
      style={({ pressed, hovered }: any) => ({
        minHeight: 32,
        paddingHorizontal: 10,
        paddingVertical: 7,
        borderRadius: 8,
        backgroundColor: hovered ? colors.surface2 : colors.surface0,
        borderWidth: 1,
        borderColor: colors.border,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
        opacity: pressed ? 0.82 : 1,
      })}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flex: 1, minWidth: 0 }}>
        <View
          style={{
            width: 6,
            height: 6,
            borderRadius: 999,
            backgroundColor: colors.accent,
          }}
        />
        <Text
          numberOfLines={1}
          style={{
            fontSize: 12,
            lineHeight: 16,
            fontWeight: "600",
            color: colors.foreground,
            flex: 1,
          }}
        >
          {t("pluginUpdate.railPill", { version: latest })}
        </Text>
      </View>
      <Icon name="ChevronRight" size={13} color={colors.foregroundMuted} />
    </Pressable>
  );

  if (!standalone) return pill;

  return (
    <View style={{ paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.border }}>
      {pill}
    </View>
  );
}

/**
 * Quiet 6px warm accent dot beside the mobile `Settings` tab label.
 * Renders zero characters and zero extra height.
 */
export function PluginUpdateCompactDot({
  rpc,
  colors,
}: {
  rpc: Rpc;
  colors: PluginTheme["colors"];
}) {
  const { t } = useFleetTranslation();
  const { snapshot } = usePluginUpdateState(rpc, true);

  if (!snapshot?.shouldNotify || !snapshot.latestStableVersion) {
    return null;
  }

  return (
    <View
      accessibilityLabel={t("pluginUpdate.compactDotA11y")}
      style={{
        width: 6,
        height: 6,
        borderRadius: 999,
        backgroundColor: colors.accent,
      }}
    />
  );
}

/**
 * Actionable upgrade card in `SettingsView` when a newer stable release is available and un-dismissed.
 */
export function PluginUpdateSettingsCard({
  rpc,
  compact,
  colors,
  toast,
}: {
  rpc: Rpc;
  compact: boolean;
  colors: PluginTheme["colors"];
  toast: { show: (message: string) => void; error: (message: string) => void };
}) {
  const { t } = useFleetTranslation();
  const { snapshot } = usePluginUpdateState(rpc, true);
  const [copied, setCopied] = useState(false);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current) {
        clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
    };
  }, []);

  if (!snapshot?.shouldNotify || !snapshot.latestStableVersion) {
    return null;
  }

  const latest = snapshot.latestStableVersion;
  const rowPadH = compact ? 12 : 16;
  const releaseUrl = resolveSafeReleaseUrl(snapshot.releaseUrl, latest);

  function handleCopy() {
    if (!snapshot) return;
    const cmd = snapshot.updateCommand;
    void copyText(cmd)
      .then(() => {
        setCopied(true);
        if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
        const timer = setTimeout(() => {
          setCopied(false);
          copiedTimerRef.current = null;
        }, 2000);
        (timer as any)?.unref?.();
        copiedTimerRef.current = timer;
        toast.show(t("pluginUpdate.copiedToast", { command: cmd }));
      })
      .catch(() => {
        toast.error(t("common.copyFailed"));
      });
  }

  function handleDismiss() {
    toast.show(t("pluginUpdate.dismissedToast", { version: latest }));
    void dismissPluginVersion(rpc, latest);
  }

  return (
    <HairlineList title={t("pluginUpdate.sectionTitle")} colors={colors}>
      <View
        style={{
          paddingHorizontal: rowPadH,
          paddingVertical: 14,
          gap: 10,
          borderLeftWidth: 3,
          borderLeftColor: colors.accent,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
            <View
              style={{
                width: 7,
                height: 7,
                borderRadius: 999,
                backgroundColor: colors.accent,
              }}
            />
            <Text style={{ fontSize: 14, fontWeight: "700", color: colors.foreground }}>
              {t("pluginUpdate.cardTitle", { latest })}
            </Text>
            <QuietTag
              text={t("pluginUpdate.currentTag", { current: snapshot.currentVersion })}
              colors={colors}
            />
          </View>
        </View>

        <Text style={{ fontSize: 12, lineHeight: 18, color: colors.foregroundMuted }}>
          {t("pluginUpdate.cardHint")}
        </Text>

        <View
          style={{
            borderRadius: 8,
            backgroundColor: colors.surface0,
            borderWidth: 1,
            borderColor: colors.border,
            paddingHorizontal: 11,
            paddingVertical: 8,
          }}
        >
          <Text
            selectable
            style={{
              fontSize: 12,
              lineHeight: 18,
              fontFamily: MONO_FONT_FAMILY,
              color: colors.foreground,
            }}
          >
            {snapshot.updateCommand}
          </Text>
        </View>

        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <ActionButton
            label={copied ? t("pluginUpdate.copiedCommand") : t("pluginUpdate.copyCommand")}
            testActionLabel={t("pluginUpdate.copyCommandA11y")}
            variant="primary"
            size="sm"
            onPress={handleCopy}
            colors={colors}
          />
          <ReleaseNotesLinkButton
            href={releaseUrl}
            label={t("pluginUpdate.releaseNotes")}
            accessibilityLabel={t("pluginUpdate.releaseNotesA11y", { version: latest })}
            colors={colors}
          />
          <ActionButton
            label={t("pluginUpdate.dismissVersion")}
            testActionLabel={t("pluginUpdate.dismissVersionA11y", { version: latest })}
            variant="ghost"
            size="sm"
            onPress={handleDismiss}
            colors={colors}
          />
        </View>
      </View>
    </HairlineList>
  );
}

/**
 * Calm bottom Version / Check-for-Updates row in `SettingsView`.
 * If an update exists even after dismissal on a managed install, keeps the command & Release Notes accessible here.
 */
export function PluginVersionAboutCard({
  rpc,
  compact,
  colors,
  toast,
}: {
  rpc: Rpc;
  compact: boolean;
  colors: PluginTheme["colors"];
  toast: { show: (message: string) => void; error: (message: string) => void };
}) {
  const { t } = useFleetTranslation();
  const { snapshot } = usePluginUpdateState(rpc, true);
  const [manualChecking, setManualChecking] = useState(false);
  const [copied, setCopied] = useState(false);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current) {
        clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
    };
  }, []);

  const currentVersion = snapshot?.currentVersion ?? PLUGIN_VERSION;
  const isLocalDir = snapshot?.installKind === "local_dir";
  const rowPadH = compact ? 12 : 16;
  const showQuietUpgradeRow = Boolean(
    snapshot &&
      !isLocalDir &&
      snapshot.updateAvailable &&
      snapshot.latestStableVersion &&
      !snapshot.shouldNotify,
  );

  const subtitle = (() => {
    if (snapshot?.checkDisabled) {
      return t("pluginUpdate.checkDisabledToast");
    }
    if (snapshot?.updateAvailable && snapshot.latestStableVersion && snapshot.shouldNotify) {
      return t("pluginUpdate.aboutUpdateAvailableAboveHint", {
        latest: snapshot.latestStableVersion,
      });
    }
    if (showQuietUpgradeRow && snapshot?.latestStableVersion) {
      return t("pluginUpdate.aboutUpdateReadyHint", { latest: snapshot.latestStableVersion });
    }
    if (isLocalDir) {
      return t("pluginUpdate.aboutLocalDevHint");
    }
    if (snapshot?.checkedAt && !snapshot.error && !snapshot.updateAvailable) {
      return t("pluginUpdate.aboutUpToDateHint");
    }
    return t("pluginUpdate.aboutDefaultHint");
  })();

  async function handleManualCheck() {
    if (manualChecking) return;
    setManualChecking(true);
    try {
      const res = await requestPluginVersionCheck(rpc, { forceRefresh: true });
      if (!res || res.error) {
        toast.error(t("pluginUpdate.checkOfflineToast"));
        return;
      }
      if (res.checkDisabled || (!res.checkedAt && !res.latestStableVersion)) {
        toast.show(t("pluginUpdate.checkDisabledToast"));
        return;
      }
      if (res.updateAvailable && res.latestStableVersion) {
        if (!res.shouldNotify) {
          toast.show(
            t("pluginUpdate.updateFoundMutedToast", { latest: res.latestStableVersion }),
          );
        } else {
          toast.show(t("pluginUpdate.updateFoundToast", { latest: res.latestStableVersion }));
        }
      } else {
        toast.show(t("pluginUpdate.upToDateToast", { current: res.currentVersion }));
      }
    } finally {
      setManualChecking(false);
    }
  }

  function handleCopy() {
    if (!snapshot) return;
    const cmd = snapshot.updateCommand;
    void copyText(cmd)
      .then(() => {
        setCopied(true);
        if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
        const timer = setTimeout(() => {
          setCopied(false);
          copiedTimerRef.current = null;
        }, 2000);
        (timer as any)?.unref?.();
        copiedTimerRef.current = timer;
        toast.show(t("pluginUpdate.copiedToast", { command: cmd }));
      })
      .catch(() => {
        toast.error(t("common.copyFailed"));
      });
  }

  return (
    <HairlineList title={t("pluginUpdate.aboutSectionTitle")} colors={colors}>
      <View style={{ paddingHorizontal: rowPadH, paddingVertical: 12, gap: 10 }}>
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 12,
          }}
        >
          <View style={{ flex: 1, minWidth: 180, gap: 3 }}>
            <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
              <Text style={{ fontSize: 13, fontWeight: "600", color: colors.foreground }}>
                {t("pluginUpdate.aboutTitle", { current: currentVersion })}
              </Text>
              {isLocalDir && <QuietTag text={t("pluginUpdate.localDevTag")} colors={colors} />}
            </View>
            <Text style={{ fontSize: 12, lineHeight: 18, color: colors.foregroundMuted }}>
              {subtitle}
            </Text>
          </View>
          <ActionButton
            label={manualChecking ? t("pluginUpdate.checkingUpdates") : t("pluginUpdate.checkUpdates")}
            testActionLabel={t("pluginUpdate.checkUpdatesA11y")}
            variant="secondary"
            size="sm"
            disabled={manualChecking}
            onPress={() => void handleManualCheck()}
            colors={colors}
          />
        </View>

        {showQuietUpgradeRow && snapshot && snapshot.latestStableVersion && (
          <View style={{ gap: 8 }}>
            <View
              style={{
                borderRadius: 8,
                backgroundColor: colors.surface0,
                borderWidth: 1,
                borderColor: colors.border,
                paddingHorizontal: 11,
                paddingVertical: 8,
              }}
            >
              <Text
                selectable
                style={{
                  fontSize: 12,
                  lineHeight: 18,
                  fontFamily: MONO_FONT_FAMILY,
                  color: colors.foreground,
                }}
              >
                {snapshot.updateCommand}
              </Text>
            </View>
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
              <ActionButton
                label={copied ? t("pluginUpdate.copiedCommand") : t("pluginUpdate.copyCommand")}
                testActionLabel={t("pluginUpdate.copyCommandA11y")}
                variant="secondary"
                size="sm"
                onPress={handleCopy}
                colors={colors}
              />
              <ReleaseNotesLinkButton
                href={resolveSafeReleaseUrl(snapshot.releaseUrl, snapshot.latestStableVersion)}
                label={t("pluginUpdate.releaseNotes")}
                accessibilityLabel={t("pluginUpdate.releaseNotesA11y", {
                  version: snapshot.latestStableVersion,
                })}
                colors={colors}
              />
            </View>
          </View>
        )}
      </View>
    </HairlineList>
  );
}
