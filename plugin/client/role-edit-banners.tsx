import type React from "react";
import { Pressable, Text, View } from "react-native";
import type { HubKitGetOutput } from "../shared/contracts.ts";
import { shortRepo, type HostViewModel } from "./fleet-model.ts";
import type { TranslateFn, UpstreamLocale } from "./i18n.ts";
import type { RoleConfirmAction, RoleEditViewProps } from "./role-edit-view.tsx";
import { ActionButton, InlineBanner } from "./ui-primitives.tsx";

interface RoleReadOnlyBannerProps {
  t: TranslateFn;
  hasHostsSection: boolean;
  kit: HubKitGetOutput;
  colors: RoleEditViewProps["colors"];
  onSwitchTrialLocale: RoleEditViewProps["onSwitchTrialLocale"];
  onConnectPrivateRepo: RoleEditViewProps["onConnectPrivateRepo"];
  trialLocaleOptions: ReadonlyArray<{ id: UpstreamLocale; label: string }>;
  effectiveTrialLocale: UpstreamLocale;
  trialLocaleBusy: NonNullable<RoleEditViewProps["trialLocaleBusy"]>;
}

export function RoleReadOnlyBanner({
  t,
  hasHostsSection,
  kit,
  colors,
  onSwitchTrialLocale,
  onConnectPrivateRepo,
  trialLocaleOptions,
  effectiveTrialLocale,
  trialLocaleBusy,
}: RoleReadOnlyBannerProps) {
  return (
    <InlineBanner
      tone="accent"
      title={t("onboarding.trialBadge")}
      message={
        hasHostsSection
          ? t("roleEdit.readOnlyHostsStillEditable", {
              reason: t("onboarding.trialBanner", { repo: shortRepo(kit.repository) }),
            })
          : t("onboarding.trialBanner", { repo: shortRepo(kit.repository) })
      }
      colors={colors}
      actions={
        onSwitchTrialLocale || onConnectPrivateRepo ? (
          <>
            {onSwitchTrialLocale && (
              <View
                style={{
                  flexDirection: "row",
                  padding: 2,
                  borderRadius: 7,
                  backgroundColor: colors.surface0,
                  borderWidth: 1,
                  borderColor: colors.border,
                  gap: 2,
                }}
              >
                {trialLocaleOptions.map((opt) => {
                  const selected = effectiveTrialLocale === opt.id;
                  return (
                    <Pressable
                      key={opt.id}
                      accessibilityRole="button"
                      accessibilityLabel={t("onboarding.trialLocaleSwitchA11y", {
                        locale: opt.label,
                      })}
                      accessibilityState={{ selected, disabled: trialLocaleBusy }}
                      disabled={trialLocaleBusy}
                      onPress={() => onSwitchTrialLocale(opt.id)}
                      style={{
                        paddingHorizontal: 8,
                        paddingVertical: 4,
                        borderRadius: 5,
                        backgroundColor: selected ? colors.surface2 : "transparent",
                        opacity: trialLocaleBusy ? 0.5 : 1,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 11,
                          fontWeight: selected ? "600" : "400",
                          color: selected ? colors.foreground : colors.foregroundMuted,
                        }}
                      >
                        {opt.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            )}
            {onConnectPrivateRepo && (
              <ActionButton
                label={t("onboarding.trialBannerConnect")}
                testActionLabel={t("onboarding.connectPrivateRepoA11y")}
                variant="primary"
                size="sm"
                onPress={onConnectPrivateRepo}
                colors={colors}
              />
            )}
          </>
        ) : undefined
      }
    />
  );
}

interface RoleResetBannerProps {
  t: TranslateFn;
  upstreamLabel: string;
  colors: RoleEditViewProps["colors"];
  handleCopyRoleBackup: () => void;
  setConfirmAction: React.Dispatch<React.SetStateAction<RoleConfirmAction>>;
  syncableHosts: HostViewModel[];
  executeResetToUpstream: (withFleetPush: boolean) => Promise<void>;
}

export function RoleResetBanner({
  t,
  upstreamLabel,
  colors,
  handleCopyRoleBackup,
  setConfirmAction,
  syncableHosts,
  executeResetToUpstream,
}: RoleResetBannerProps) {
  return (
    <InlineBanner
      tone="warning"
      title={t("provenance.resetConfirmTitle")}
      message={t("provenance.resetConfirmBody", { upstream: upstreamLabel })}
      colors={colors}
      actions={
        <>
          <ActionButton
            label={t("common.copyBackup")}
            variant="secondary"
            size="sm"
            onPress={handleCopyRoleBackup}
            colors={colors}
          />
          <ActionButton
            label={t("common.cancel")}
            variant="ghost"
            size="sm"
            onPress={() => setConfirmAction(null)}
            colors={colors}
          />
          {syncableHosts.length > 0 && (
            <ActionButton
              label={t("provenance.resetInRepoOnly")}
              variant="secondary"
              size="sm"
              onPress={() => void executeResetToUpstream(false)}
              colors={colors}
            />
          )}
          <ActionButton
            label={
              syncableHosts.length > 0
                ? t("provenance.resetAndSync", { count: syncableHosts.length })
                : t("provenance.resetToUpstream")
            }
            variant="primary"
            size="sm"
            onPress={() => void executeResetToUpstream(syncableHosts.length > 0)}
            colors={colors}
          />
        </>
      }
    />
  );
}
