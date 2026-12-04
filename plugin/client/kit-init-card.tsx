import React, { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { TextInput } from "@getpaseo/plugin/client/ui";
import type { KitPublishErrorCode } from "../shared/contracts.ts";
import {
  DEFAULT_UPSTREAM_BRANCH,
  GIT_BRANCH_INVALID_RE,
  validateExtendsRepositoryUrl,
} from "../shared/settings.ts";
import type { InitKitRepoOptions } from "./kit-store.ts";
import { useFleetTranslation, type TranslateFn, type UpstreamLocale } from "./i18n.ts";
import { ActionButton, InlineBanner, QuietTag } from "./ui-primitives.tsx";

export type KitInitPreset = "paseo_engineering" | "minimal" | "custom";

export interface KitInitDraftState {
  preset: KitInitPreset;
  setPreset: (next: KitInitPreset) => void;
  locale: UpstreamLocale;
  setLocale: (next: UpstreamLocale) => void;
  localeManual: boolean;
  customRepo: string;
  setCustomRepo: (next: string) => void;
  customBranch: string;
  setCustomBranch: (next: string) => void;
  getValidationError: (t: TranslateFn) => string | null;
  buildInitOptions: () => InitKitRepoOptions;
}

/**
 * Stateful draft hook for the unified Stage B Initialize Repository Card.
 * Called inside stateful boundaries (Dashboard / SettingsView) so KitInitCard itself remains stateless.
 */
export function useKitInitDraft(defaultLocale: UpstreamLocale): KitInitDraftState {
  const [preset, setPreset] = useState<KitInitPreset>("paseo_engineering");
  const [localeOverride, setLocaleOverride] = useState<UpstreamLocale | null>(null);
  const [customRepo, setCustomRepo] = useState("");
  const [customBranch, setCustomBranch] = useState(DEFAULT_UPSTREAM_BRANCH);

  const locale = localeOverride ?? defaultLocale;

  function setLocale(next: UpstreamLocale) {
    setLocaleOverride(next);
  }

  function getValidationError(t: TranslateFn): string | null {
    if (preset !== "custom") return null;
    const repoTrim = customRepo.trim();
    if (!repoTrim || validateExtendsRepositoryUrl(repoTrim) !== null) {
      return t("onboarding.initCustomRepoInvalid");
    }
    const branchTrim = customBranch.trim() || DEFAULT_UPSTREAM_BRANCH;
    if (!branchTrim || GIT_BRANCH_INVALID_RE.test(branchTrim)) {
      return t("onboarding.initCustomBranchInvalid");
    }
    return null;
  }

  function buildInitOptions(): InitKitRepoOptions {
    if (preset === "minimal") {
      return { mode: "minimal", locale };
    }
    if (preset === "custom") {
      return {
        mode: "extends",
        locale,
        upstreamRepository: customRepo.trim(),
        upstreamBranch: customBranch.trim() || DEFAULT_UPSTREAM_BRANCH,
      };
    }
    return { mode: "extends", locale };
  }

  return {
    preset,
    setPreset,
    locale,
    setLocale,
    localeManual: localeOverride !== null,
    customRepo,
    setCustomRepo,
    customBranch,
    setCustomBranch,
    getValidationError,
    buildInitOptions,
  };
}

export interface KitInitCardProps {
  initKind: "empty_repo" | "missing_kit" | null;
  initBusy: boolean;
  initError: string | null;
  initErrorCode?: KitPublishErrorCode | null;
  disabled?: boolean;
  draft: KitInitDraftState;
  compact: boolean;
  colors: PluginTheme["colors"];
  onInitRepo: (options?: InitKitRepoOptions) => void | Promise<unknown>;
}

/**
 * Stateless Stage B Initialize Repository Card shared by SettingsView and Dashboard.
 * Supports 3 presets (Paseo Engineering / Minimal Standalone / Custom Upstream) + offline/unreachable fallback.
 */
export function KitInitCard({
  initKind,
  initBusy,
  initError,
  initErrorCode = null,
  disabled = false,
  draft,
  compact,
  colors,
  onInitRepo,
}: KitInitCardProps) {
  const { t } = useFleetTranslation();
  const validationError = draft.getValidationError(t);
  const canSubmit = !initBusy && !disabled && !validationError;

  const submitCurrent = () => {
    if (!canSubmit) return;
    void onInitRepo(draft.buildInitOptions());
  };

  const title =
    initKind === "empty_repo"
      ? t("onboarding.emptyRepoReadyTitle")
      : t("onboarding.missingKitReadyTitle");

  const localeOptions: ReadonlyArray<{ id: UpstreamLocale; label: string }> = [
    { id: "en", label: t("onboarding.initLocaleEn") },
    { id: "zh-CN", label: t("onboarding.initLocaleZh") },
  ];

  const renderLocaleSelector = () => (
    <View style={{ gap: 6, paddingTop: 6 }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 6,
        }}
      >
        <Text style={{ fontSize: 12, fontWeight: "600", color: colors.foregroundMuted }}>
          {t("onboarding.initLocaleLabel")}
        </Text>
        {!draft.localeManual && (
          <Text style={{ fontSize: 11, color: colors.foregroundMuted }}>
            {t("onboarding.initLocaleAutoHint", {
              locale:
                draft.locale === "zh-CN"
                  ? t("onboarding.initLocaleZh")
                  : t("onboarding.initLocaleEn"),
            })}
          </Text>
        )}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {localeOptions.map((opt) => {
          const selected = draft.locale === opt.id;
          return (
            <Pressable
              key={opt.id}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              disabled={initBusy || disabled}
              onPress={() => draft.setLocale(opt.id)}
              style={{
                paddingHorizontal: 10,
                paddingVertical: 5,
                borderRadius: 7,
                backgroundColor: selected ? colors.surface2 : colors.surface0,
                borderWidth: 1,
                borderColor: selected ? colors.accent : colors.border,
              }}
            >
              <Text
                style={{
                  fontSize: 12,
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
    </View>
  );

  const presets: ReadonlyArray<{
    id: KitInitPreset;
    title: string;
    hint: string;
    recommended?: boolean;
  }> = [
    {
      id: "paseo_engineering",
      title: t("onboarding.initExtendsTitle"),
      hint: t("onboarding.initExtendsHint"),
      recommended: true,
    },
    {
      id: "minimal",
      title: t("onboarding.initPresetMinimalTitle"),
      hint: t("onboarding.initPresetMinimalHint"),
    },
    {
      id: "custom",
      title: t("onboarding.initPresetCustomTitle"),
      hint: t("onboarding.initPresetCustomHint"),
    },
  ];

  const isUpstreamFailure = Boolean(initError && initErrorCode === "UPSTREAM_UNREACHABLE");

  return (
    <View
      style={{
        padding: compact ? 12 : 16,
        borderRadius: 10,
        backgroundColor: colors.surface1,
        borderWidth: 1,
        borderColor: initError ? colors.statusWarning : colors.accent,
        gap: 12,
      }}
    >
      <View style={{ gap: 4 }}>
        <Text style={{ fontSize: 15, lineHeight: 21, fontWeight: "700", color: colors.foreground }}>
          {title}
        </Text>
        <Text style={{ fontSize: 12, lineHeight: 18, color: colors.foregroundMuted }}>
          {t("onboarding.initCardSubtitle")}
        </Text>
      </View>

      {/* 3 Radio-Card Presets */}
      <View style={{ gap: 8 }}>
        {presets.map((item) => {
          const selected = draft.preset === item.id;
          return (
            <View
              key={item.id}
              style={{
                borderRadius: 8,
                borderWidth: 1,
                borderColor: selected ? colors.accent : colors.border,
                backgroundColor: selected ? colors.surface0 : colors.surface1,
                overflow: "hidden",
              }}
            >
              <Pressable
                accessibilityRole="radio"
                accessibilityLabel={item.title}
                accessibilityState={{ selected, disabled: initBusy || disabled }}
                disabled={initBusy || disabled}
                onPress={() => draft.setPreset(item.id)}
                style={{
                  paddingHorizontal: 12,
                  paddingVertical: 10,
                  flexDirection: "row",
                  alignItems: "flex-start",
                  gap: 10,
                }}
              >
                <View
                  style={{
                    width: 16,
                    height: 16,
                    marginTop: 2,
                    borderRadius: 999,
                    borderWidth: 2,
                    borderColor: selected ? colors.accent : colors.border,
                    alignItems: "center",
                    justifyContent: "center",
                    flexShrink: 0,
                  }}
                >
                  {selected && (
                    <View
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: 999,
                        backgroundColor: colors.accent,
                      }}
                    />
                  )}
                </View>
                <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                    <Text
                      style={{
                        fontSize: 13,
                        lineHeight: 18,
                        fontWeight: "600",
                        color: colors.foreground,
                      }}
                    >
                      {item.title}
                    </Text>
                    {item.recommended && (
                      <QuietTag
                        text={t("surface.companionName")}
                        tone="accent"
                        colors={colors}
                      />
                    )}
                  </View>
                  <Text style={{ fontSize: 12, lineHeight: 17, color: colors.foregroundMuted }}>
                    {item.hint}
                  </Text>
                </View>
              </Pressable>

              {selected && item.id === "paseo_engineering" && (
                <View
                  style={{
                    borderTopWidth: 1,
                    borderTopColor: colors.border,
                    paddingHorizontal: 12,
                    paddingBottom: 10,
                  }}
                >
                  {renderLocaleSelector()}
                </View>
              )}

              {selected && item.id === "custom" && (
                <View
                  style={{
                    borderTopWidth: 1,
                    borderTopColor: colors.border,
                    paddingHorizontal: 12,
                    paddingVertical: 10,
                    gap: 8,
                  }}
                >
                  <View style={{ gap: 4 }}>
                    <Text style={{ fontSize: 12, fontWeight: "600", color: colors.foregroundMuted }}>
                      {t("onboarding.initCustomRepoLabel")}
                    </Text>
                    <TextInput
                      value={draft.customRepo}
                      editable={!initBusy && !disabled}
                      onChangeText={draft.setCustomRepo}
                      placeholder={t("onboarding.initCustomRepoPlaceholder")}
                      placeholderTextColor={colors.foregroundMuted}
                      autoCapitalize="none"
                      autoCorrect={false}
                      accessibilityLabel={t("onboarding.initCustomRepoLabel")}
                      style={{
                        fontSize: 13,
                        color: colors.foreground,
                        backgroundColor: colors.surface1,
                        borderWidth: 1,
                        borderColor:
                          draft.customRepo.trim() && validationError
                            ? colors.statusDanger
                            : colors.border,
                        borderRadius: 7,
                        paddingHorizontal: 10,
                        paddingVertical: 7,
                      }}
                    />
                  </View>
                  <View style={{ gap: 4 }}>
                    <Text style={{ fontSize: 12, fontWeight: "600", color: colors.foregroundMuted }}>
                      {t("onboarding.initCustomBranchLabel")}
                    </Text>
                    <TextInput
                      value={draft.customBranch}
                      editable={!initBusy && !disabled}
                      onChangeText={draft.setCustomBranch}
                      placeholder={DEFAULT_UPSTREAM_BRANCH}
                      placeholderTextColor={colors.foregroundMuted}
                      autoCapitalize="none"
                      autoCorrect={false}
                      accessibilityLabel={t("onboarding.initCustomBranchLabel")}
                      style={{
                        fontSize: 13,
                        color: colors.foreground,
                        backgroundColor: colors.surface1,
                        borderWidth: 1,
                        borderColor: colors.border,
                        borderRadius: 7,
                        paddingHorizontal: 10,
                        paddingVertical: 7,
                      }}
                    />
                  </View>
                  {renderLocaleSelector()}
                  {draft.customRepo.trim().length > 0 && validationError && (
                    <Text style={{ fontSize: 12, color: colors.statusDanger }}>
                      {validationError}
                    </Text>
                  )}
                </View>
              )}
            </View>
          );
        })}
      </View>

      {/* Actionable Offline/Unreachable Fallback Banner */}
      {isUpstreamFailure && initError && (
        <InlineBanner
          tone="warning"
          title={t("onboarding.initUnreachableTitle")}
          message={initError}
          colors={colors}
          actions={
            <>
              <ActionButton
                label={t("onboarding.initFallbackMinimal")}
                variant="primary"
                size="sm"
                disabled={initBusy || disabled}
                onPress={() => {
                  draft.setPreset("minimal");
                  void onInitRepo({ mode: "minimal", locale: draft.locale });
                }}
                colors={colors}
              />
              <ActionButton
                label={t("onboarding.initFallbackMirror")}
                variant="secondary"
                size="sm"
                disabled={initBusy || disabled}
                onPress={() => draft.setPreset("custom")}
                colors={colors}
              />
              <ActionButton
                label={t("common.retry")}
                variant="ghost"
                size="sm"
                disabled={!canSubmit}
                onPress={submitCurrent}
                colors={colors}
              />
            </>
          }
        />
      )}

      {!isUpstreamFailure && initError && (
        <InlineBanner
          tone="danger"
          message={initError}
          colors={colors}
          actions={
            <ActionButton
              label={t("common.retry")}
              variant="primary"
              size="sm"
              disabled={!canSubmit}
              onPress={submitCurrent}
              colors={colors}
            />
          }
        />
      )}

      {/* Primary Initialize CTA */}
      <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
        <ActionButton
          label={initBusy ? t("onboarding.initializing") : t("onboarding.initPrimaryAction")}
          testActionLabel={t("onboarding.initPrimaryA11y")}
          variant="primary"
          disabled={!canSubmit}
          onPress={submitCurrent}
          colors={colors}
        />
      </View>
    </View>
  );
}
