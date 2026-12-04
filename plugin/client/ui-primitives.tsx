import React, { type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { KitItemOrigin } from "../shared/contracts.ts";
import type { TranslateFn } from "./i18n-resources.ts";

export const FALLBACK_COLORS: PluginTheme["colors"] = {
  surface0: "#141416",
  surface1: "#1c1c20",
  surface2: "#26262b",
  border: "#323238",
  foreground: "#f2f2f5",
  foregroundMuted: "#9e9ea8",
  accent: "#e07a3c",
  accentForeground: "#ffffff",
  statusSuccess: "#3ba55d",
  statusWarning: "#d99b26",
  statusDanger: "#e05252",
};

export type BadgeTone = "success" | "warning" | "danger" | "accent" | "neutral";
export type QuietTagTone = BadgeTone | "outlined";

export function toneColor(tone: BadgeTone, colors: PluginTheme["colors"]): string {
  if (tone === "success") return colors.statusSuccess;
  if (tone === "warning") return colors.statusWarning;
  if (tone === "danger") return colors.statusDanger;
  if (tone === "accent") return colors.accent;
  return colors.foregroundMuted;
}

export function provenanceTagForOrigin(
  origin: KitItemOrigin | undefined,
  hasUpstream: boolean,
  t: TranslateFn,
): { text: string; tone: QuietTagTone } | undefined {
  if (!hasUpstream) return undefined;
  if (origin === "upstream") return { text: t("provenance.inherited"), tone: "neutral" };
  if (origin === "override") return { text: t("provenance.override"), tone: "accent" };
  if (origin === "private") return { text: t("provenance.private"), tone: "outlined" };
  return undefined;
}

/**
 * Low-noise tag for static metadata and provenance ("Inherited", "Private Override", "Private").
 */
export function QuietTag({
  text,
  tone = "neutral",
  colors,
}: {
  text: string;
  tone?: QuietTagTone;
  colors: PluginTheme["colors"];
}) {
  const isOutlined = tone === "outlined";
  const fg = isOutlined
    ? colors.foreground
    : tone === "neutral"
      ? colors.foregroundMuted
      : toneColor(tone, colors);
  return (
    <View
      style={{
        paddingHorizontal: 7,
        paddingVertical: 2,
        borderRadius: 6,
        backgroundColor: isOutlined ? colors.surface0 : colors.surface2,
        ...(isOutlined ? { borderWidth: 1, borderColor: colors.border } : {}),
        alignSelf: "flex-start",
      }}
    >
      <Text style={{ fontSize: 11, lineHeight: 15, fontWeight: "600", color: fg }}>{text}</Text>
    </View>
  );
}

/**
 * Calm dot + text indicator: healthy states stay quiet while issues stand out cleanly.
 */
export function StatusIndicator({
  text,
  tone,
  quietText = false,
  colors,
}: {
  text: string;
  tone: BadgeTone;
  quietText?: boolean;
  colors: PluginTheme["colors"];
}) {
  const dotColor = toneColor(tone, colors);
  const textColor = quietText ? colors.foregroundMuted : dotColor;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start" }}>
      <View
        style={{
          width: 6,
          height: 6,
          borderRadius: 999,
          backgroundColor: dotColor,
        }}
      />
      <Text
        style={{
          fontSize: 12,
          lineHeight: 16,
          fontWeight: quietText ? "500" : "600",
          color: textColor,
        }}
      >
        {text}
      </Text>
    </View>
  );
}

export function ActionButton({
  label,
  variant = "secondary",
  size = "md",
  tone = "default",
  disabled = false,
  onPress,
  colors,
  testActionLabel,
}: {
  label: string;
  variant?: "primary" | "secondary" | "ghost";
  size?: "sm" | "md";
  tone?: "default" | "danger";
  disabled?: boolean;
  onPress: () => void;
  colors: PluginTheme["colors"];
  testActionLabel?: string;
}) {
  const isDanger = tone === "danger";
  const bg =
    variant === "primary"
      ? isDanger
        ? colors.statusDanger
        : colors.accent
      : variant === "secondary"
        ? colors.surface2
        : "transparent";
  const fg =
    variant === "primary"
      ? colors.accentForeground
      : isDanger
        ? colors.statusDanger
        : colors.foreground;
  const borderColor =
    variant === "primary"
      ? isDanger
        ? colors.statusDanger
        : colors.accent
      : isDanger
        ? colors.statusDanger
        : colors.border;
  const isSm = size === "sm";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={testActionLabel ?? label}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed, hovered }: any) => ({
        minHeight: isSm ? 28 : 34,
        paddingHorizontal: isSm ? 10 : 12,
        paddingVertical: isSm ? 4 : 6,
        borderRadius: 7,
        backgroundColor: bg,
        borderWidth: variant === "ghost" ? 0 : 1,
        borderColor: hovered && !disabled ? (isDanger ? colors.statusDanger : colors.accent) : borderColor,
        opacity: disabled ? 0.45 : pressed ? 0.78 : hovered ? 0.92 : 1,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
      })}
    >
      <Text
        style={{
          fontSize: isSm ? 12 : 13,
          lineHeight: isSm ? 16 : 18,
          fontWeight: variant === "primary" ? "700" : "600",
          color: fg,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

export function CompactSwitch({
  value,
  caption,
  muted = false,
  disabled = false,
  accessibilityLabel,
  onValueChange,
  colors,
}: {
  value: boolean;
  caption: string;
  muted?: boolean;
  disabled?: boolean;
  accessibilityLabel: string;
  onValueChange: (next: boolean) => void;
  colors: PluginTheme["colors"];
}) {
  const trackBg = value ? (muted ? colors.border : colors.accent) : colors.surface2;
  const trackBorder = value ? (muted ? colors.foregroundMuted : colors.accent) : colors.border;
  const thumbBg = value ? (muted ? colors.foreground : colors.accentForeground) : colors.foregroundMuted;
  const captionColor = value && !muted ? colors.foreground : colors.foregroundMuted;
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: value, disabled }}
      disabled={disabled}
      onPress={() => onValueChange(!value)}
      style={({ pressed, hovered }: any) => ({
        minHeight: 34,
        paddingHorizontal: 8,
        paddingVertical: 4,
        borderRadius: 8,
        backgroundColor: hovered && !disabled ? colors.surface2 : "transparent",
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        opacity: disabled ? 0.45 : pressed ? 0.78 : 1,
      })}
    >
      <View
        style={{
          width: 36,
          height: 20,
          borderRadius: 999,
          padding: 2,
          backgroundColor: trackBg,
          borderWidth: 1,
          borderColor: trackBorder,
          justifyContent: "center",
          alignItems: value ? "flex-end" : "flex-start",
        }}
      >
        <View
          style={{
            width: 14,
            height: 14,
            borderRadius: 999,
            backgroundColor: thumbBg,
          }}
        />
      </View>
      <Text style={{ fontSize: 12, lineHeight: 16, color: captionColor }}>{caption}</Text>
    </Pressable>
  );
}

export function SectionHeader({
  title,
  right,
  colors,
}: {
  title: string;
  right?: ReactNode;
  colors: PluginTheme["colors"];
}) {
  return (
    <View
      style={{
        flexDirection: "row",
        justifyContent: "space-between",
        alignItems: "center",
        gap: 8,
        paddingHorizontal: 2,
      }}
    >
      <Text
        style={{
          fontSize: 12,
          lineHeight: 16,
          fontWeight: "600",
          color: colors.foregroundMuted,
        }}
      >
        {title}
      </Text>
      {right ? <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>{right}</View> : null}
    </View>
  );
}

export function HairlineList({
  title,
  headerRight,
  emptyState,
  children,
  colors,
}: {
  title?: string;
  headerRight?: ReactNode;
  emptyState?: ReactNode;
  children?: ReactNode;
  colors: PluginTheme["colors"];
}) {
  return (
    <View style={{ gap: 6 }}>
      {title ? <SectionHeader title={title} right={headerRight} colors={colors} /> : null}
      <View
        style={{
          backgroundColor: colors.surface1,
          borderRadius: 10,
          borderWidth: 1,
          borderColor: colors.border,
          overflow: "hidden",
        }}
      >
        {emptyState ?? children}
      </View>
    </View>
  );
}

export function ListRow({
  index,
  leadingDotColor,
  title,
  tag,
  subtitle,
  subtitleColor,
  subtitleLines = 1,
  rightMeta,
  rightAction,
  showChevron = false,
  onPress,
  accessibilityLabel,
  compact,
  colors,
}: {
  index: number;
  leadingDotColor?: string;
  title: string;
  tag?: { text: string; tone?: QuietTagTone };
  subtitle?: string;
  subtitleColor?: string;
  subtitleLines?: number;
  rightMeta?: ReactNode;
  rightAction?: ReactNode;
  showChevron?: boolean;
  onPress?: () => void;
  accessibilityLabel?: string;
  compact: boolean;
  colors: PluginTheme["colors"];
}) {
  const mainBody = (
    <View
      style={{
        flexDirection: compact ? "column" : "row",
        alignItems: compact ? "stretch" : "center",
        justifyContent: "space-between",
        gap: compact ? 8 : 12,
      }}
    >
      <View style={{ flex: compact ? undefined : 1, minWidth: 0, gap: 3 }}>
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          {leadingDotColor ? (
            <View
              style={{
                width: 8,
                height: 8,
                borderRadius: 999,
                backgroundColor: leadingDotColor,
              }}
            />
          ) : null}
          <Text
            numberOfLines={1}
            style={{
              fontSize: 14,
              lineHeight: 20,
              fontWeight: "600",
              color: colors.foreground,
              flexShrink: 1,
            }}
          >
            {title}
          </Text>
          {tag ? <QuietTag text={tag.text} tone={tag.tone ?? "neutral"} colors={colors} /> : null}
        </View>
        {subtitle ? (
          <Text
            numberOfLines={subtitleLines}
            style={{
              fontSize: 12,
              lineHeight: 17,
              color: subtitleColor ?? colors.foregroundMuted,
            }}
          >
            {subtitle}
          </Text>
        ) : null}
      </View>

      {(rightMeta || showChevron) && (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: compact ? "space-between" : "flex-end",
            flexWrap: "wrap",
            gap: 8,
            flexShrink: 0,
          }}
        >
          {rightMeta}
          {showChevron ? (
            <Icon name="ChevronRight" size={14} color={colors.foregroundMuted} />
          ) : null}
        </View>
      )}
    </View>
  );

  const containerStyle = {
    borderTopWidth: index === 0 ? 0 : 1,
    borderTopColor: colors.border,
    backgroundColor: colors.surface1,
    paddingHorizontal: compact ? 12 : 16,
    paddingVertical: 12,
    minHeight: 52,
    flexDirection: compact ? ("column" as const) : ("row" as const),
    alignItems: compact ? ("stretch" as const) : ("center" as const),
    justifyContent: "space-between" as const,
    gap: compact ? 8 : 10,
  };

  if (!onPress) {
    return (
      <View style={containerStyle}>
        <View style={{ flex: compact ? undefined : 1, minWidth: 0 }}>{mainBody}</View>
        {rightAction ? (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: compact ? "flex-end" : "flex-end",
              gap: 6,
              flexShrink: 0,
            }}
          >
            {rightAction}
          </View>
        ) : null}
      </View>
    );
  }

  if (!rightAction) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? title}
        onPress={onPress}
        style={({ pressed, hovered }: any) => ({
          borderTopWidth: index === 0 ? 0 : 1,
          borderTopColor: colors.border,
          paddingHorizontal: compact ? 12 : 16,
          paddingVertical: 12,
          minHeight: 52,
          backgroundColor: hovered ? colors.surface2 : colors.surface1,
          opacity: pressed ? 0.84 : 1,
        })}
      >
        {mainBody}
      </Pressable>
    );
  }

  return (
    <View style={containerStyle}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? title}
        onPress={onPress}
        style={({ pressed, hovered }: any) => ({
          flex: compact ? undefined : 1,
          minWidth: 0,
          borderRadius: 6,
          paddingHorizontal: 4,
          paddingVertical: 2,
          marginHorizontal: -4,
          backgroundColor: hovered ? colors.surface2 : "transparent",
          opacity: pressed ? 0.82 : 1,
        })}
      >
        {mainBody}
      </Pressable>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "flex-end",
          gap: 6,
          flexShrink: 0,
        }}
      >
        {rightAction}
      </View>
    </View>
  );
}

export function InlineBanner({
  tone,
  title,
  message,
  actions,
  colors,
}: {
  tone: "warning" | "danger" | "accent" | "success" | "neutral";
  title?: string;
  message: string;
  actions?: ReactNode;
  colors: PluginTheme["colors"];
}) {
  const borderColor = tone === "neutral" ? colors.border : toneColor(tone, colors);
  const textColor = tone === "neutral" ? colors.foreground : toneColor(tone, colors);
  return (
    <View
      style={{
        paddingHorizontal: 12,
        paddingVertical: 10,
        borderRadius: 8,
        backgroundColor: colors.surface1,
        borderWidth: 1,
        borderColor,
        gap: 8,
      }}
    >
      <View style={{ gap: 3 }}>
        {title ? (
          <Text style={{ fontSize: 13, lineHeight: 18, fontWeight: "600", color: textColor }}>
            {title}
          </Text>
        ) : null}
        <Text style={{ fontSize: 12, lineHeight: 18, color: title ? colors.foregroundMuted : textColor }}>
          {message}
        </Text>
      </View>
      {actions ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          {actions}
        </View>
      ) : null}
    </View>
  );
}
