import React, { type ReactNode } from "react";
import { Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useFleetTranslation } from "./i18n.ts";
import { ActionButton } from "./ui-primitives.tsx";

export interface DetailPageLayoutProps {
  backLabel?: string;
  backTestLabel?: string;
  backDisabled?: boolean;
  onBack: () => void;
  title: string;
  titleAccessory?: ReactNode;
  headerRight?: ReactNode;
  headerExtra?: ReactNode;
  topBanner?: ReactNode;
  footer?: ReactNode;
  maxWidth?: number;
  scrollable?: boolean;
  compact: boolean;
  colors: PluginTheme["colors"];
  children: ReactNode;
}

/**
 * Stateless full-canvas Master-Detail shell shared by RoleEditBody, SkillEditorBody, and DeviceManageBody.
 * Allocates zero React hooks so parent expansion remains invariant across view switches.
 */
export function DetailPageLayout({
  backLabel,
  backTestLabel,
  backDisabled = false,
  onBack,
  title,
  titleAccessory,
  headerRight,
  headerExtra,
  topBanner,
  footer,
  maxWidth = 1280,
  scrollable = true,
  compact,
  colors,
  children,
}: DetailPageLayoutProps) {
  const { t } = useFleetTranslation();
  const resolvedBackLabel = backLabel ?? `← ${t("common.back")}`;
  const hPad = compact ? 14 : 28;
  const contentMaxWidth = compact ? undefined : maxWidth;

  return (
    <View style={{ flex: 1, backgroundColor: colors.surface0 }}>
      {/* Sticky Full-Width Top Header Bar */}
      <View
        style={{
          paddingHorizontal: hPad,
          paddingVertical: 12,
          borderBottomWidth: 1,
          borderBottomColor: colors.border,
          backgroundColor: colors.surface1,
        }}
      >
        <View style={{ width: "100%", maxWidth: contentMaxWidth, gap: headerExtra ? 10 : 0 }}>
          <View
            style={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 10,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                flexWrap: compact ? "nowrap" : "wrap",
                gap: 8,
                width: compact ? "100%" : undefined,
                flex: compact ? undefined : 1,
                minWidth: 0,
              }}
            >
              <ActionButton
                label={resolvedBackLabel}
                testActionLabel={backTestLabel ?? resolvedBackLabel}
                variant="ghost"
                size="sm"
                disabled={backDisabled}
                onPress={onBack}
                colors={colors}
              />
              <Text
                numberOfLines={1}
                ellipsizeMode="tail"
                accessibilityLabel={title}
                style={{
                  minWidth: 0,
                  flexBasis: compact ? 0 : undefined,
                  flexGrow: compact ? 1 : 0,
                  fontSize: 16,
                  lineHeight: 22,
                  fontWeight: "700",
                  color: colors.foreground,
                  flexShrink: 1,
                }}
              >
                {title}
              </Text>
              {!compact && titleAccessory}
            </View>
            {headerRight || (compact && titleAccessory) ? (
              <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", maxWidth: "100%", gap: 8 }}>
                {compact && titleAccessory}
                {headerRight}
              </View>
            ) : null}
          </View>
          {headerExtra}
        </View>
      </View>

      {/* Optional sticky inline banners (unsaved confirm, anchor confirm, remote update notice) */}
      {topBanner}

      {/* Main Content Canvas */}
      {scrollable ? (
        <ScrollView
          style={{ flex: 1, backgroundColor: colors.surface0 }}
          contentContainerStyle={{
            paddingHorizontal: hPad,
            paddingVertical: compact ? 14 : 20,
            gap: 16,
          }}
          keyboardShouldPersistTaps="handled"
        >
          <View style={{ width: "100%", maxWidth: contentMaxWidth, gap: 16 }}>{children}</View>
        </ScrollView>
      ) : (
        <View
          style={{
            flex: 1,
            minHeight: 0,
            paddingHorizontal: hPad,
            paddingVertical: compact ? 12 : 16,
            backgroundColor: colors.surface0,
          }}
        >
          <View style={{ flex: 1, minHeight: 0, width: "100%", maxWidth: contentMaxWidth, gap: 12 }}>
            {children}
          </View>
        </View>
      )}

      {/* Optional Sticky Bottom Action Bar */}
      {footer ? (
        <View
          style={{
            paddingHorizontal: hPad,
            paddingVertical: 12,
            borderTopWidth: 1,
            borderTopColor: colors.border,
            backgroundColor: colors.surface1,
          }}
        >
          <View style={{ width: "100%", maxWidth: contentMaxWidth, gap: 8 }}>{footer}</View>
        </View>
      ) : null}
    </View>
  );
}
