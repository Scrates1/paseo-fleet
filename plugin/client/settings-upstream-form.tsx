import { TextInput } from "@getpaseo/plugin/client/ui";
import type React from "react";
import { Pressable, Text, type TextStyle, View } from "react-native";
import { DEFAULT_UPSTREAM_BRANCH, DEFAULT_UPSTREAM_REPOSITORY } from "../shared/settings.ts";
import type { HostViewModel } from "./fleet-model.ts";
import type { TranslateFn, UpstreamLocale } from "./i18n.ts";
import type { SettingsViewProps } from "./settings-view.tsx";
import { ActionButton } from "./ui-primitives.tsx";

interface UpstreamSwitchFormProps {
  colors: SettingsViewProps["colors"];
  isConnectingNew: boolean;
  t: TranslateFn;
  isRunning: boolean;
  setSwitchRepoInput: React.Dispatch<React.SetStateAction<string>>;
  setSwitchBranchInput: React.Dispatch<React.SetStateAction<string>>;
  setSwitchError: React.Dispatch<React.SetStateAction<string | null>>;
  switchRepoInput: string;
  fieldInputStyle: (hasError: boolean, disabled: boolean, emphasized?: boolean) => TextStyle;
  switchError: string | null;
  switchBranchInput: string;
  localeOptions: ReadonlyArray<{ id: UpstreamLocale; label: string }>;
  switchLocaleInput: UpstreamLocale;
  setSwitchLocaleInput: React.Dispatch<React.SetStateAction<UpstreamLocale>>;
  setSwitchFormOpen: React.Dispatch<React.SetStateAction<boolean>>;
  syncableHosts: HostViewModel[];
  submitSwitchUpstreamForm: (withFleetPush: boolean) => void;
}

export function UpstreamSwitchForm({
  colors,
  isConnectingNew,
  t,
  isRunning,
  setSwitchRepoInput,
  setSwitchBranchInput,
  setSwitchError,
  switchRepoInput,
  fieldInputStyle,
  switchError,
  switchBranchInput,
  localeOptions,
  switchLocaleInput,
  setSwitchLocaleInput,
  setSwitchFormOpen,
  syncableHosts,
  submitSwitchUpstreamForm,
}: UpstreamSwitchFormProps) {
  return (
    <View
      style={{
        borderRadius: 8,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface0,
        padding: 12,
        gap: 10,
      }}
    >
      <View
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 8,
        }}
      >
        <Text style={{ fontSize: 13, fontWeight: "600", color: colors.foreground }}>
          {isConnectingNew ? t("upstream.connectFormTitle") : t("upstream.switchFormTitle")}
        </Text>
        <ActionButton
          label={t("upstream.paseoEngineeringChip")}
          variant="secondary"
          size="sm"
          disabled={isRunning}
          onPress={() => {
            setSwitchRepoInput(DEFAULT_UPSTREAM_REPOSITORY);
            setSwitchBranchInput(DEFAULT_UPSTREAM_BRANCH);
            setSwitchError(null);
          }}
          colors={colors}
        />
      </View>

      <View style={{ gap: 4 }}>
        <Text style={{ fontSize: 12, fontWeight: "600", color: colors.foregroundMuted }}>
          {t("upstream.sourceLabel")}
        </Text>
        <TextInput
          value={switchRepoInput}
          editable={!isRunning}
          onChangeText={(txt: string) => {
            setSwitchRepoInput(txt);
            setSwitchError(null);
          }}
          placeholder={t("onboarding.initCustomRepoPlaceholder")}
          placeholderTextColor={colors.foregroundMuted}
          autoCapitalize="none"
          autoCorrect={false}
          accessibilityLabel={t("upstream.sourceLabel")}
          style={fieldInputStyle(Boolean(switchError), isRunning)}
        />
      </View>

      <View style={{ gap: 4 }}>
        <Text style={{ fontSize: 12, fontWeight: "600", color: colors.foregroundMuted }}>
          {t("upstream.branchLabel")}
        </Text>
        <TextInput
          value={switchBranchInput}
          editable={!isRunning}
          onChangeText={(txt: string) => {
            setSwitchBranchInput(txt);
            setSwitchError(null);
          }}
          placeholder={DEFAULT_UPSTREAM_BRANCH}
          placeholderTextColor={colors.foregroundMuted}
          autoCapitalize="none"
          autoCorrect={false}
          accessibilityLabel={t("upstream.branchLabel")}
          style={fieldInputStyle(false, isRunning)}
        />
      </View>

      <View style={{ gap: 5 }}>
        <Text style={{ fontSize: 12, fontWeight: "600", color: colors.foregroundMuted }}>
          {t("upstream.localeLabel")}
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {localeOptions.map((opt) => {
            const selected = switchLocaleInput === opt.id;
            return (
              <Pressable
                key={opt.id}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                disabled={isRunning}
                onPress={() => setSwitchLocaleInput(opt.id)}
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderRadius: 7,
                  backgroundColor: selected ? colors.surface2 : colors.surface1,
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

      {switchError && <Text style={{ fontSize: 12, color: colors.statusDanger }}>{switchError}</Text>}

      <View style={{ flexDirection: "row", justifyContent: "flex-end", flexWrap: "wrap", gap: 8 }}>
        <ActionButton
          label={t("common.cancel")}
          variant="secondary"
          size="sm"
          disabled={isRunning}
          onPress={() => {
            setSwitchFormOpen(false);
            setSwitchError(null);
          }}
          colors={colors}
        />
        {syncableHosts.length > 0 && (
          <ActionButton
            label={t("upstream.saveUpstreamOnly")}
            variant="secondary"
            size="sm"
            disabled={isRunning}
            onPress={() => submitSwitchUpstreamForm(false)}
            colors={colors}
          />
        )}
        <ActionButton
          label={
            syncableHosts.length > 0
              ? t("upstream.saveUpstreamAndSync", { count: syncableHosts.length })
              : t("upstream.applySwitchBtn")
          }
          variant="primary"
          size="sm"
          disabled={isRunning}
          onPress={() => submitSwitchUpstreamForm(syncableHosts.length > 0)}
          colors={colors}
        />
      </View>
    </View>
  );
}
