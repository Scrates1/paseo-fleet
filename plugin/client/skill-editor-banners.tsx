import { Pressable, Text, View } from "react-native";
import type { HubKitGetOutput } from "../shared/contracts.ts";
import { shortRepo } from "./fleet-model.ts";
import type { SkillEditorInputs } from "./skill-editor-layout.tsx";
import type { SkillEditorBodyProps } from "./skill-editor-view.tsx";
import { ActionButton, InlineBanner } from "./ui-primitives.tsx";

interface SkillEditAlertsProps extends Pick<SkillEditorInputs, "draft" | "editing" | "props" | "files"> {
  originalName: SkillEditorBodyProps["originalName"];
}

export function SkillEditAlerts(inputs: SkillEditAlertsProps) {
  const { confirmAction, t, setConfirmAction, formError } = inputs.draft;
  const { upstreamLabel, syncableHosts } = inputs.editing;
  const { colors } = inputs.props;
  const { handleCopySkill, executeResetToUpstream } = inputs.files;
  const { originalName } = inputs;
  return (
    <>
      {confirmAction === "reset" && originalName && (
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
                onPress={handleCopySkill}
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
      )}
      {formError && (
        <Text style={{ fontSize: 12, lineHeight: 18, color: colors.statusDanger }}>{formError}</Text>
      )}
    </>
  );
}

interface SkillReadOnlyBannerProps extends Pick<SkillEditorInputs, "draft" | "props"> {
  kit: HubKitGetOutput;
}

export function SkillReadOnlyBanner(inputs: SkillReadOnlyBannerProps) {
  const { t, trialLocaleOptions, effectiveTrialLocale } = inputs.draft;
  const { colors, onSwitchTrialLocale, onConnectPrivateRepo, trialLocaleBusy = false } = inputs.props;
  const { kit } = inputs;
  return (
    <InlineBanner
      tone="accent"
      title={t("onboarding.trialBadge")}
      message={t("onboarding.trialBanner", { repo: shortRepo(kit.repository) })}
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
