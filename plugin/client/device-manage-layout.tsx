import type {
  createDeviceActions,
  useDeviceCatalog,
  useDeviceDraft,
} from "./device-manage-controller.ts";
import { DeviceActionBanner, DeviceFooter, DeviceTabBar } from "./device-manage-navigation.tsx";
import { DeviceProvidersCard, DeviceSkillsCard } from "./device-manage-sections.tsx";
import { ActionButton } from "./ui-primitives.tsx";

export function renderDeviceSections(
  {
    live,
    t,
    setShowUnavailableProviders,
    colors,
    showUnavailableProviders,
    compact,
    kitSkills,
    expectedMcpEnabled,
    online,
    excluded,
    inspecting,
    hostLocked,
    onInspect,
    hasUnsaved,
    busyThis,
    hasDeployment,
    unresolvedModelBlockers,
    onPush,
    tab,
    setTab,
    setConfirmRemove,
    confirmDiscardClose,
    inlineAnchor,
    pendingCount,
    setConfirmDiscardClose,
    onDiscardModelOverrides,
    onClose,
    onCancelAnchor,
    onConfirmAnchor,
    onApplyModelOverrides,
  }: ReturnType<typeof useDeviceDraft>,
  {
    hostCatalog,
    unavailableProviders,
    displayRoles,
    modelsAttention,
  }: ReturnType<typeof useDeviceCatalog>,
  { skillsUpToDate, hPad }: ReturnType<typeof createDeviceActions>,
) {
  const providersCard =
    live && (hostCatalog.providers.length > 0 || unavailableProviders.length > 0) ? (
      <DeviceProvidersCard
        {...{
          hostCatalog,
          t,
          unavailableProviders,
          setShowUnavailableProviders,
          colors,
          showUnavailableProviders,
          compact,
        }}
      />
    ) : null;

  const skillsToolsCard = live ? (
    <DeviceSkillsCard {...{ t, colors, compact, kitSkills, skillsUpToDate, live, expectedMcpEnabled }} />
  ) : null;

  const headerRight = (
    <>
      {online && !excluded && (
        <ActionButton
          label={inspecting ? t("common.checking") : t("deviceDetail.checkStatusBtn")}
          testActionLabel={t("deviceDetail.recheckDeviceA11y")}
          variant="ghost"
          size="sm"
          disabled={hostLocked || inspecting}
          onPress={onInspect}
          colors={colors}
        />
      )}
      {online && !excluded && !hasUnsaved && (
        <ActionButton
          label={
            busyThis
              ? t("deviceDetail.syncingBtn")
              : hasDeployment
                ? t("deviceDetail.syncNow")
                : t("devices.row.firstSyncAction")
          }
          testActionLabel={t("deviceDetail.syncDeviceA11y")}
          variant={unresolvedModelBlockers.length > 0 ? "secondary" : "primary"}
          size="sm"
          disabled={hostLocked}
          onPress={onPush}
          colors={colors}
        />
      )}
    </>
  );

  const headerExtra = (
    <DeviceTabBar
      {...{ compact, colors, displayRoles, t, modelsAttention, tab, setTab, setConfirmRemove }}
    />
  );

  const topBanner =
    confirmDiscardClose || inlineAnchor ? (
      <DeviceActionBanner
        {...{
          confirmDiscardClose,
          hPad,
          colors,
          compact,
          t,
          pendingCount,
          setConfirmDiscardClose,
          onDiscardModelOverrides,
          onClose,
          inlineAnchor,
          onCancelAnchor,
          hostLocked,
          onConfirmAnchor,
        }}
      />
    ) : undefined;

  const footer = hasUnsaved ? (
    <DeviceFooter
      {...{
        compact,
        t,
        pendingCount,
        colors,
        hostLocked,
        onDiscardModelOverrides,
        online,
        onApplyModelOverrides,
      }}
    />
  ) : undefined;
  return { headerRight, headerExtra, topBanner, footer, providersCard, skillsToolsCard };
}
