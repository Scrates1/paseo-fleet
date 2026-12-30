import React, { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useFleetTranslation } from "./i18n.ts";
import { ActionButton, NO_FOCUS_RING_STYLE, QuietTag } from "./ui-primitives.tsx";

export interface FormSelectOption {
  value: string;
  label: string;
  sublabel?: string;
  badge?: string;
  group?: string;
  family?: string;
  dotColor?: string;
  disabled?: boolean;
}

export interface FormSelectRowProps {
  label: string;
  value: string;
  displayLabel?: string;
  displayBadge?: string;
  displayDotColor?: string;
  placeholder?: string;
  options: readonly FormSelectOption[];
  open: boolean;
  onToggle: () => void;
  onSelect: (value: string) => void;
  allowCustom?: boolean;
  customPlaceholder?: string;
  customActionLabel?: string;
  searchPlaceholder?: string;
  searchThreshold?: number;
  enableFamilyFilter?: boolean;
  helperText?: string;
  disabled?: boolean;
  readOnlyText?: string;
  index?: number;
  compact: boolean;
  colors: PluginTheme["colors"];
  accessibilityLabel?: string;
}

const selectInputStyle = { flex: 1, fontSize: 12, paddingVertical: 6 };

export function FormSelectRow({
  label,
  value,
  displayLabel,
  displayBadge,
  displayDotColor,
  placeholder,
  options,
  open,
  onToggle,
  onSelect,
  allowCustom = false,
  customPlaceholder,
  customActionLabel,
  searchPlaceholder,
  searchThreshold = 8,
  enableFamilyFilter = false,
  helperText,
  disabled = false,
  readOnlyText,
  index = 0,
  compact,
  colors,
  accessibilityLabel,
}: FormSelectRowProps) {
  const { t } = useFleetTranslation();
  const [search, setSearch] = useState("");
  const [selectedFamily, setSelectedFamily] = useState<string>("");
  const [customMode, setCustomMode] = useState(false);
  const [customInput, setCustomInput] = useState("");

  const resolvedPlaceholder = placeholder ?? t("common.selectPlaceholder");
  const resolvedCustomPlaceholder = customPlaceholder ?? t("modelForm.customDefaultPlaceholder");
  const resolvedCustomActionLabel = customActionLabel ?? t("modelForm.customDefaultAction");
  const resolvedSearchPlaceholder = searchPlaceholder ?? t("modelForm.searchDefaultPlaceholder");
  const otherFamilyLabel = t("modelForm.familyOther");

  useEffect(() => {
    if (!open) {
      setSearch("");
      setSelectedFamily("");
      setCustomMode(false);
      setCustomInput("");
    }
  }, [open]);

  const matched = options.find((o) => o.value === value);
  const resolvedLabel =
    displayLabel ?? matched?.label ?? (value.trim() ? value.trim() : resolvedPlaceholder);
  const isPlaceholder = !matched && !value.trim() && !displayLabel;
  const resolvedBadge = displayBadge ?? matched?.badge;
  const resolvedDot = displayDotColor ?? matched?.dotColor;

  const showSearch = options.length > searchThreshold;
  const families: Array<{ name: string; count: number }> = [];
  if (enableFamilyFilter && options.length > 10) {
    const counts = new Map<string, number>();
    for (const opt of options) {
      const fam = opt.family || otherFamilyLabel;
      counts.set(fam, (counts.get(fam) ?? 0) + 1);
    }
    if (counts.size >= 2) {
      for (const [name, count] of counts.entries()) {
        families.push({ name, count });
      }
      families.sort((a, b) => {
        if (a.name === otherFamilyLabel) return 1;
        if (b.name === otherFamilyLabel) return -1;
        return b.count - a.count || a.name.localeCompare(b.name);
      });
    }
  }

  const effectiveFamily =
    selectedFamily && families.some((f) => f.name === selectedFamily) ? selectedFamily : "";

  const normalizedQuery = search.trim().toLowerCase();
  const filteredOptions = options.filter((opt) => {
    if (effectiveFamily && (opt.family || otherFamilyLabel) !== effectiveFamily) return false;
    if (!normalizedQuery) return true;
    return (
      opt.label.toLowerCase().includes(normalizedQuery) ||
      opt.value.toLowerCase().includes(normalizedQuery) ||
      (opt.sublabel ?? "").toLowerCase().includes(normalizedQuery)
    );
  });

  const exactQueryMatch =
    Boolean(normalizedQuery) &&
    options.some((opt) => opt.value.toLowerCase() === normalizedQuery);

  // Preserve original group ordering while grouping consecutive / shared group labels.
  const groupedSections: Array<{ group: string | null; items: FormSelectOption[] }> = [];
  const sectionMap = new Map<string, { group: string | null; items: FormSelectOption[] }>();
  for (const opt of filteredOptions) {
    const key = opt.group ?? "__default__";
    let section = sectionMap.get(key);
    if (!section) {
      section = { group: opt.group ?? null, items: [] };
      sectionMap.set(key, section);
      groupedSections.push(section);
    }
    section.items.push(opt);
  }

  const commitCustomValue = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    setCustomMode(false);
    setCustomInput("");
    setSearch("");
    onSelect(trimmed);
  };

  return (
    <View
      style={{
        borderTopWidth: index === 0 ? 0 : 1,
        borderTopColor: colors.border,
        paddingHorizontal: compact ? 12 : 14,
        paddingVertical: 10,
        gap: 6,
      }}
    >
      <View
        style={{
          flexDirection: compact ? "column" : "row",
          alignItems: compact ? "stretch" : "center",
          gap: compact ? 5 : 10,
        }}
      >
        <Text
          style={{
            width: compact ? undefined : 78,
            fontSize: 12,
            lineHeight: 17,
            fontWeight: "500",
            color: colors.foregroundMuted,
            flexShrink: 0,
          }}
        >
          {label}
        </Text>

        {readOnlyText !== undefined ? (
          <View
            style={{
              flex: compact ? undefined : 1,
              minHeight: 38,
              justifyContent: "center",
              paddingHorizontal: 10,
              borderRadius: 8,
              backgroundColor: colors.surface0,
              borderWidth: 1,
              borderColor: colors.border,
              opacity: 0.72,
            }}
          >
            <Text style={{ fontSize: 12, lineHeight: 17, color: colors.foregroundMuted }}>
              {readOnlyText}
            </Text>
          </View>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={accessibilityLabel ?? t("modelForm.selectA11y", { label })}
            accessibilityState={{ expanded: open, disabled }}
            disabled={disabled}
            onPress={onToggle}
            style={({ pressed, hovered }: any) => ({
              flex: compact ? undefined : 1,
              minHeight: 38,
              paddingHorizontal: 11,
              paddingVertical: 7,
              borderRadius: 8,
              backgroundColor: colors.surface0,
              borderWidth: 1,
              borderColor: open
                ? colors.accent
                : hovered && !disabled
                  ? colors.foregroundMuted
                  : colors.border,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              opacity: disabled ? 0.55 : pressed ? 0.85 : 1,
            })}
          >
            <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 7 }}>
              {resolvedDot ? (
                <View
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: 999,
                    backgroundColor: resolvedDot,
                    flexShrink: 0,
                  }}
                />
              ) : null}
              <Text
                numberOfLines={1}
                style={{
                  fontSize: 13,
                  lineHeight: 18,
                  fontWeight: isPlaceholder ? "400" : "500",
                  color: isPlaceholder ? colors.foregroundMuted : colors.foreground,
                  flexShrink: 1,
                }}
              >
                {resolvedLabel}
              </Text>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
              {resolvedBadge && !compact ? (
                <QuietTag text={resolvedBadge} colors={colors} />
              ) : null}
              {!disabled ? (
                <Icon
                  name={open ? "ChevronUp" : "ChevronDown"}
                  size={14}
                  color={colors.foregroundMuted}
                />
              ) : null}
            </View>
          </Pressable>
        )}
      </View>

      {open && !disabled && readOnlyText === undefined && (
        <View
          style={{
            marginLeft: compact ? 0 : 88,
            borderRadius: 8,
            backgroundColor: colors.surface0,
            borderWidth: 1,
            borderColor: colors.border,
            overflow: "hidden",
          }}
        >
          {showSearch && (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                paddingHorizontal: 10,
                minHeight: 36,
                borderBottomWidth: 1,
                borderBottomColor: colors.border,
              }}
            >
              <Icon name="Search" size={13} color={colors.foregroundMuted} />
              <TextInput
                value={search}
                onChangeText={setSearch}
                placeholder={resolvedSearchPlaceholder}
                placeholderTextColor={colors.foregroundMuted}
                autoCapitalize="none"
                autoCorrect={false}
                style={{
                  ...selectInputStyle,
                  color: colors.foreground,
                  ...NO_FOCUS_RING_STYLE,
                }}
              />
              {search.length > 0 && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("modelForm.clearSearchA11y")}
                  onPress={() => setSearch("")}
                  style={{ padding: 2 }}
                >
                  <Icon name="X" size={13} color={colors.foregroundMuted} />
                </Pressable>
              )}
            </View>
          )}

          {families.length >= 2 && (
            <View
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                gap: 6,
                paddingHorizontal: 10,
                paddingVertical: 7,
                borderBottomWidth: 1,
                borderBottomColor: colors.border,
              }}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: !effectiveFamily }}
                onPress={() => setSelectedFamily("")}
                style={{
                  paddingHorizontal: 8,
                  paddingVertical: 3,
                  borderRadius: 6,
                  backgroundColor: !effectiveFamily ? colors.surface2 : "transparent",
                  borderWidth: 1,
                  borderColor: !effectiveFamily ? colors.accent : colors.border,
                }}
              >
                <Text
                  style={{
                    fontSize: 11,
                    lineHeight: 15,
                    fontWeight: !effectiveFamily ? "600" : "400",
                    color: !effectiveFamily ? colors.foreground : colors.foregroundMuted,
                  }}
                >
                  {t("modelForm.allCount", { count: options.length })}
                </Text>
              </Pressable>
              {families.map((fam) => {
                const active = effectiveFamily === fam.name;
                return (
                  <Pressable
                    key={fam.name}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    onPress={() => setSelectedFamily(active ? "" : fam.name)}
                    style={{
                      paddingHorizontal: 8,
                      paddingVertical: 3,
                      borderRadius: 6,
                      backgroundColor: active ? colors.surface2 : "transparent",
                      borderWidth: 1,
                      borderColor: active ? colors.accent : colors.border,
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 11,
                        lineHeight: 15,
                        fontWeight: active ? "600" : "400",
                        color: active ? colors.foreground : colors.foregroundMuted,
                      }}
                    >
                      {`${fam.name} (${fam.count})`}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          )}

          <ScrollView
            style={{ maxHeight: compact ? 200 : 320 }}
            nestedScrollEnabled
            keyboardShouldPersistTaps="handled"
          >
            {filteredOptions.length === 0 ? (
              <View style={{ padding: 12, alignItems: "center" }}>
                <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>
                  {normalizedQuery
                    ? t("modelForm.noSearchMatch", { query: search.trim() })
                    : t("modelForm.noOptionsAvailable")}
                </Text>
              </View>
            ) : (
              groupedSections.map((section, sIdx) => (
                <View key={section.group ?? `sec_${sIdx}`}>
                  {section.group ? (
                    <View
                      style={{
                        paddingHorizontal: 10,
                        paddingTop: sIdx === 0 ? 7 : 10,
                        paddingBottom: 4,
                        borderTopWidth: sIdx === 0 ? 0 : 1,
                        borderTopColor: colors.border,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 11,
                          lineHeight: 15,
                          fontWeight: "600",
                          color: colors.foregroundMuted,
                        }}
                      >
                        {section.group}
                      </Text>
                    </View>
                  ) : null}
                  {section.items.map((opt, optIdx) => {
                    const selected = opt.value === value;
                    return (
                      <Pressable
                        key={`${opt.value || "__empty__"}_${optIdx}`}
                        accessibilityRole="button"
                        accessibilityState={{ selected, disabled: Boolean(opt.disabled) }}
                        disabled={opt.disabled}
                        onPress={() => onSelect(opt.value)}
                        style={({ pressed, hovered }: any) => ({
                          minHeight: compact ? 42 : 36,
                          paddingHorizontal: 10,
                          paddingVertical: 7,
                          backgroundColor: selected
                            ? colors.surface2
                            : hovered && !opt.disabled
                              ? colors.surface1
                              : "transparent",
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 8,
                          opacity: opt.disabled ? 0.45 : pressed ? 0.8 : 1,
                        })}
                      >
                        <View style={{ width: 15, alignItems: "center", flexShrink: 0 }}>
                          {selected ? (
                            <Icon name="Check" size={14} color={colors.accent} />
                          ) : opt.dotColor ? (
                            <View
                              style={{
                                width: 6,
                                height: 6,
                                borderRadius: 999,
                                backgroundColor: opt.dotColor,
                              }}
                            />
                          ) : null}
                        </View>
                        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                          <Text
                            numberOfLines={1}
                            style={{
                              fontSize: 13,
                              lineHeight: 18,
                              fontWeight: selected ? "600" : "400",
                              color: colors.foreground,
                            }}
                          >
                            {opt.label}
                          </Text>
                          {opt.sublabel && opt.sublabel !== opt.label ? (
                            <Text
                              numberOfLines={1}
                              style={{
                                fontSize: 11,
                                lineHeight: 15,
                                color: colors.foregroundMuted,
                              }}
                            >
                              {opt.sublabel}
                            </Text>
                          ) : null}
                        </View>
                        {opt.badge ? <QuietTag text={opt.badge} colors={colors} /> : null}
                      </Pressable>
                    );
                  })}
                </View>
              ))
            )}

            {allowCustom && normalizedQuery && !exactQueryMatch && (
              <Pressable
                accessibilityRole="button"
                onPress={() => commitCustomValue(search)}
                style={({ hovered }: any) => ({
                  paddingHorizontal: 10,
                  paddingVertical: 9,
                  borderTopWidth: 1,
                  borderTopColor: colors.border,
                  backgroundColor: hovered ? colors.surface1 : "transparent",
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                })}
              >
                <Icon name="Plus" size={13} color={colors.accent} />
                <Text style={{ fontSize: 12, fontWeight: "600", color: colors.accent }}>
                  {t("modelForm.useCustomQuery", { query: search.trim() })}
                </Text>
              </Pressable>
            )}
          </ScrollView>

          {allowCustom && (
            <View
              style={{
                borderTopWidth: 1,
                borderTopColor: colors.border,
                paddingHorizontal: 10,
                paddingVertical: 8,
                backgroundColor: colors.surface1,
              }}
            >
              {customMode ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <TextInput
                    value={customInput}
                    onChangeText={setCustomInput}
                    onSubmitEditing={() => commitCustomValue(customInput)}
                    returnKeyType="done"
                    placeholder={resolvedCustomPlaceholder}
                    placeholderTextColor={colors.foregroundMuted}
                    autoCapitalize="none"
                    autoCorrect={false}
                    style={{
                      ...selectInputStyle,
                      color: colors.foreground,
                      backgroundColor: colors.surface0,
                      borderWidth: 1,
                      borderColor: colors.border,
                      borderRadius: 6,
                      paddingHorizontal: 8,
                      ...NO_FOCUS_RING_STYLE,
                    }}
                  />
                  <ActionButton
                    label={t("common.confirm")}
                    variant="primary"
                    size="sm"
                    disabled={!customInput.trim()}
                    onPress={() => commitCustomValue(customInput)}
                    colors={colors}
                  />
                  <ActionButton
                    label={t("common.cancel")}
                    variant="ghost"
                    size="sm"
                    onPress={() => {
                      setCustomMode(false);
                      setCustomInput("");
                    }}
                    colors={colors}
                  />
                </View>
              ) : (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    setCustomInput(matched ? "" : value);
                    setCustomMode(true);
                  }}
                  style={({ pressed }: any) => ({
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    paddingVertical: 2,
                    opacity: pressed ? 0.75 : 1,
                  })}
                >
                  <Icon name="Plus" size={13} color={colors.foregroundMuted} />
                  <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>
                    {resolvedCustomActionLabel}
                  </Text>
                </Pressable>
              )}
            </View>
          )}
        </View>
      )}

      {helperText ? (
        <Text
          style={{
            marginLeft: compact ? 0 : 88,
            fontSize: 11,
            lineHeight: 16,
            color: colors.foregroundMuted,
          }}
        >
          {helperText}
        </Text>
      ) : null}
    </View>
  );
}
