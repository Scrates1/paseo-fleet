import React, { useState } from "react";
import { Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import {
  formatProviderLabel,
  resolveModeIdForProvider,
  type ModelCandidate,
  type ProviderModeOption,
} from "../shared/remote-ops.ts";
import type { LiveHostInspection } from "./fleet-model.ts";
import {
  COMMON_THINKING_OPTIONS,
  KNOWN_PASEO_PROVIDER_IDS,
  KNOWN_PROVIDER_FALLBACK_MODES,
  formatModeOption,
  formatThinkingLabel,
  inferModelFamily,
  type FleetCatalogAggregate,
  type FleetCatalogModel,
} from "./kit-model.ts";
import { FormSelectRow, type FormSelectOption } from "./form-select-row.tsx";
import { createStaticTranslator, useFleetTranslation, type TranslateFn } from "./i18n.ts";
import { ActionButton } from "./ui-primitives.tsx";

const defaultZhTranslator = createStaticTranslator("zh-CN");

export interface ModelConfigValue {
  provider: string;
  model: string;
  modeId: string;
  thinkingOptionId: string;
}

interface CatalogTimes {
  fetchedAt?: string | null;
  inspectedAt?: string | null;
}

export interface CatalogProviderEntry extends CatalogTimes {
  id: string;
  label: string;
  available: boolean;
  badge?: string;
  defaultModeId: string | null;
  modes: readonly ProviderModeOption[];
  models: readonly FleetCatalogModel[];
}

export interface ModelProviderCatalog extends CatalogTimes {
  // Keep freshness for hosts with no selectable models for this provider.
  fetchedAtByProvider?: ReadonlyMap<string, string | null>;
  providers: readonly CatalogProviderEntry[];
  inspectedHostCount?: number;
}

export function resolveProviderModeMetaFromCatalog(
  catalog: ModelProviderCatalog,
  providerId: string,
): { modes: readonly ProviderModeOption[]; defaultModeId: string | null } {
  const entry = catalog.providers.find((p) => p.id === providerId);
  if (entry && entry.modes.length > 0) {
    return { modes: entry.modes, defaultModeId: entry.defaultModeId };
  }
  const fallback = KNOWN_PROVIDER_FALLBACK_MODES[providerId];
  if (fallback) {
    return { modes: fallback.modes, defaultModeId: fallback.defaultModeId };
  }
  return { modes: [], defaultModeId: null };
}

export function buildFleetProviderCatalog(
  fleetCatalog: FleetCatalogAggregate,
  t?: TranslateFn,
): ModelProviderCatalog {
  const tr = t ?? defaultZhTranslator;
  const readyIds = [...fleetCatalog.providers].sort((a, b) => {
    const ca = fleetCatalog.providerDetails?.[a]?.availableHostCount ?? 0;
    const cb = fleetCatalog.providerDetails?.[b]?.availableHostCount ?? 0;
    if (cb !== ca) return cb - ca;
    return a.localeCompare(b);
  });
  const readySet = new Set(readyIds);
  const otherIds = [
    ...new Set([
      ...Object.keys(fleetCatalog.providerDetails ?? {}),
      ...KNOWN_PASEO_PROVIDER_IDS,
    ]),
  ]
    .filter((id) => !readySet.has(id))
    .sort((a, b) => a.localeCompare(b));

  const providers: CatalogProviderEntry[] = [];
  for (const id of readyIds) {
    const meta = fleetCatalog.providerDetails?.[id];
    const fallback = KNOWN_PROVIDER_FALLBACK_MODES[id];
    const models = fleetCatalog.modelsByProvider[id] ?? [];
    const availCount = meta?.availableHostCount ?? 0;
    providers.push({
      id,
      label: formatProviderLabel(id, meta?.label),
      fetchedAt: meta?.latestFetchedAt,
      inspectedAt: meta?.latestInspectedAt,
      available: true,
      badge: availCount > 0 ? tr("modelForm.hostsAvailable", { count: availCount }) : undefined,
      defaultModeId: meta?.defaultModeId ?? fallback?.defaultModeId ?? null,
      modes: meta && meta.modes.length > 0 ? meta.modes : (fallback?.modes ?? []),
      models,
    });
  }
  for (const id of otherIds) {
    const meta = fleetCatalog.providerDetails?.[id];
    const fallback = KNOWN_PROVIDER_FALLBACK_MODES[id];
    providers.push({
      id,
      label: formatProviderLabel(id, meta?.label),
      fetchedAt: meta?.latestFetchedAt,
      inspectedAt: meta?.latestInspectedAt,
      available: false,
      defaultModeId: meta?.defaultModeId ?? fallback?.defaultModeId ?? null,
      modes: meta && meta.modes.length > 0 ? meta.modes : (fallback?.modes ?? []),
      models: fleetCatalog.modelsByProvider[id] ?? [],
    });
  }
  return { providers, inspectedHostCount: fleetCatalog.inspectedHostCount ?? 0 };
}

export function buildHostProviderCatalog(
  live: LiveHostInspection | undefined,
  t?: TranslateFn,
): ModelProviderCatalog {
  if (!live) return { providers: [] };
  const tr = t ?? defaultZhTranslator;
  const providers: CatalogProviderEntry[] = [];
  const seen = new Set<string>();
  const fetchedAtByProvider = new Map<string, string | null>();

  const toFleetModels = (list: readonly ModelCandidate[] | undefined): FleetCatalogModel[] =>
    (list ?? []).map((m) => ({
      id: m.id,
      ...(m.label ? { label: m.label } : {}),
      ...(m.description ? { description: m.description } : {}),
      ...(m.isDefault ? { isDefault: true } : {}),
      ...(m.defaultThinkingOptionId ? { defaultThinkingOptionId: m.defaultThinkingOptionId } : {}),
      thinkingOptions: (m.thinkingOptions ?? []).map((t: any) =>
        typeof t === "string" ? { id: t, label: t } : { id: t.id, label: t.label || t.id },
      ),
    }));

  for (const p of live.providers ?? []) {
    if (!p?.id || seen.has(p.id)) continue;
    fetchedAtByProvider.set(p.id, p.fetchedAt ?? null);
    const models = toFleetModels(live.catalog?.[p.id]);
    if (!p.available || models.length === 0) continue;
    seen.add(p.id);
    const fallback = KNOWN_PROVIDER_FALLBACK_MODES[p.id];
    providers.push({
      id: p.id,
      fetchedAt: p.fetchedAt,
      inspectedAt: live.inspectedAt,
      label: formatProviderLabel(p.id, p.label),
      available: true,
      badge: tr("modelForm.modelsCount", { count: models.length }),
      defaultModeId: p.defaultModeId ?? fallback?.defaultModeId ?? null,
      modes: p.modes && p.modes.length > 0 ? p.modes : (fallback?.modes ?? []),
      models,
    });
  }

  for (const [pid, rawModels] of Object.entries(live.catalog ?? {})) {
    if (!pid || seen.has(pid) || !Array.isArray(rawModels) || rawModels.length === 0) continue;
    seen.add(pid);
    const models = toFleetModels(rawModels);
    const fallback = KNOWN_PROVIDER_FALLBACK_MODES[pid];
    providers.push({
      id: pid,
      fetchedAt: fetchedAtByProvider.get(pid),
      inspectedAt: live.inspectedAt,
      label: formatProviderLabel(pid),
      available: true,
      badge: tr("modelForm.modelsCount", { count: models.length }),
      defaultModeId: fallback?.defaultModeId ?? null,
      modes: fallback?.modes ?? [],
      models,
    });
  }

  providers.sort((a, b) => a.label.localeCompare(b.label));
  return { providers, inspectedAt: live.inspectedAt, fetchedAtByProvider };
}

export function cascadeModelConfigChange(
  current: ModelConfigValue,
  field: "provider" | "model" | "modeId" | "thinkingOptionId",
  nextVal: string,
  catalog: ModelProviderCatalog,
  restoreBaseline?: Partial<ModelConfigValue> | null,
): ModelConfigValue {
  if (field === "modeId") {
    return { ...current, modeId: nextVal };
  }
  if (field === "thinkingOptionId") {
    return { ...current, thinkingOptionId: nextVal };
  }
  if (field === "model") {
    const provEntry = catalog.providers.find((p) => p.id === current.provider.trim());
    const nextModelObj = provEntry?.models.find((m) => m.id === nextVal.trim());
    let nextThinking = current.thinkingOptionId;
    if (nextModelObj) {
      if (nextModelObj.thinkingOptions.length === 0) {
        nextThinking = "";
      } else if (
        current.thinkingOptionId &&
        !nextModelObj.thinkingOptions.some((o) => o.id === current.thinkingOptionId)
      ) {
        nextThinking = nextModelObj.defaultThinkingOptionId ?? "";
      }
    }
    const modeMeta = resolveProviderModeMetaFromCatalog(catalog, current.provider.trim());
    const nextMode =
      modeMeta.modes.length > 0 &&
      current.modeId.trim() &&
      !modeMeta.modes.some((m) => m.id === current.modeId.trim())
        ? (resolveModeIdForProvider(current.modeId, modeMeta) ?? "")
        : current.modeId;
    return {
      ...current,
      model: nextVal,
      modeId: nextMode,
      thinkingOptionId: nextThinking,
    };
  }

  // Provider change: no-op when re-selecting the already active provider with a valid model;
  // otherwise restore baseline if switching back, or align model, mode & thinking cleanly.
  const nextProv = nextVal.trim();
  const provEntry = catalog.providers.find((p) => p.id === nextProv);
  const nextModels = provEntry?.models ?? [];
  if (
    nextProv === current.provider.trim() &&
    current.model.trim() &&
    (nextModels.length === 0 || nextModels.some((m) => m.id === current.model.trim()))
  ) {
    return current;
  }
  const modeMeta = resolveProviderModeMetaFromCatalog(catalog, nextProv);

  if (
    restoreBaseline &&
    restoreBaseline.provider === nextProv &&
    restoreBaseline.model &&
    (nextModels.length === 0 || nextModels.some((m) => m.id === restoreBaseline.model))
  ) {
    const origModelObj = nextModels.find((m) => m.id === restoreBaseline.model);
    const origThink =
      origModelObj && origModelObj.thinkingOptions.length === 0
        ? ""
        : (restoreBaseline.thinkingOptionId ?? "");
    return {
      provider: nextProv,
      model: restoreBaseline.model,
      modeId: restoreBaseline.modeId ?? "",
      thinkingOptionId: origThink,
    };
  }

  const keepModel = nextModels.find((m) => m.id === current.model.trim()) ?? null;
  const pickedModel = keepModel ?? nextModels.find((m) => m.isDefault) ?? nextModels[0] ?? null;
  const nextModelId = pickedModel?.id ?? "";
  const nextThinking = pickedModel
    ? pickedModel.thinkingOptions.length === 0
      ? ""
      : current.thinkingOptionId &&
          pickedModel.thinkingOptions.some((o) => o.id === current.thinkingOptionId)
        ? current.thinkingOptionId
        : (pickedModel.defaultThinkingOptionId ?? "")
    : "";
  const nextMode = resolveModeIdForProvider(current.modeId, modeMeta) ?? "";
  return {
    provider: nextProv,
    model: nextModelId,
    modeId: nextMode,
    thinkingOptionId: nextThinking,
  };
}

export interface ModelConfigFormProps {
  value: ModelConfigValue;
  catalog: ModelProviderCatalog;
  onChange: (next: ModelConfigValue) => void;
  restoreBaseline?: Partial<ModelConfigValue> | null;
  allowCustom?: boolean;
  showModeField?: boolean;
  disabled?: boolean;
  compact: boolean;
  colors: PluginTheme["colors"];
  fieldPrefix?: string;
}

type ActiveField = "provider" | "model" | "mode" | "thinking" | null;

function buildProviderOptions(catalog: ModelProviderCatalog, colors: PluginTheme["colors"], t: TranslateFn) {
  const readyCount = catalog.providers.filter((p) => p.available).length;
  const unreadyCount = catalog.providers.filter((p) => !p.available).length;
  const useProviderGroups = readyCount > 0 && unreadyCount > 0;
  return catalog.providers.map((p) => ({
    value: p.id,
    label: p.label,
    badge: p.badge,
    dotColor: p.available ? colors.statusSuccess : colors.foregroundMuted,
    group: useProviderGroups
      ? p.available
        ? t("modelForm.groupReady")
        : t("modelForm.groupNotEnabled")
      : undefined,
  }));
}

function buildModelOptions(currentModels: readonly FleetCatalogModel[], t: TranslateFn): FormSelectOption[] {
  const labelCounts = new Map<string, number>();
  for (const m of currentModels) {
    const lbl = (m.label?.trim() || m.id).toLowerCase();
    labelCounts.set(lbl, (labelCounts.get(lbl) ?? 0) + 1);
  }
  const sortedModels = [...currentModels].sort((a, b) => {
    if (a.isDefault && !b.isDefault) return -1;
    if (!a.isDefault && b.isDefault) return 1;
    return (a.label || a.id).localeCompare(b.label || b.id);
  });
  return sortedModels.map((m) => {
    const baseLabel = m.label?.trim() || m.id;
    const { availableHostCount: count, observedHostCount: total } = m;
    const coverage = count != null && total != null && total > 1 && count < total
      ? `${count}/${total}`
      : undefined;
    const dup = (labelCounts.get(baseLabel.toLowerCase()) ?? 0) > 1;
    return {
      value: m.id,
      label: dup ? `${baseLabel} (${m.id})` : baseLabel,
      sublabel: [coverage, baseLabel !== m.id ? m.id : undefined].filter(Boolean).join(" · ") || undefined,
      badge: m.isDefault ? t("modelForm.defaultBadge") : undefined,
      family: inferModelFamily(m, t),
    };
  });
}

export function buildModeOptions(
  modeMeta: ReturnType<typeof resolveProviderModeMetaFromCatalog>,
  t: TranslateFn,
): FormSelectOption[] {
  return [
    { value: "", label: t("modelForm.defaultFollowProvider") },
    ...modeMeta.modes.map((m) => {
      const formatted = formatModeOption(m.id, m.label, m.description, t);
      return {
        value: m.id,
        label: formatted.label,
        sublabel: formatted.sublabel,
        badge: m.id === modeMeta.defaultModeId ? t("modelForm.defaultBadge") : undefined,
      };
    }),
  ];
}

function buildThinkingOptions(matchedModel: FleetCatalogModel | undefined, t: TranslateFn) {
  const thinkingUnsupported = Boolean(matchedModel && matchedModel.thinkingOptions.length === 0);
  const rawThinkingList = matchedModel
    ? matchedModel.thinkingOptions
    : COMMON_THINKING_OPTIONS.map((id) => ({
        id,
        label: formatThinkingLabel(id, undefined, t),
      }));
  const thinkingOptions: FormSelectOption[] = [
    { value: "", label: t("modelForm.defaultFollowModel") },
    ...rawThinkingList.map((opt) => ({
      value: opt.id,
      label: formatThinkingLabel(opt.id, opt.label, t),
      badge: matchedModel?.defaultThinkingOptionId === opt.id ? t("modelForm.defaultBadge") : undefined,
    })),
  ];
  return { thinkingUnsupported, rawThinkingList, thinkingOptions };
}

export function ModelConfigForm({
  value,
  catalog,
  onChange,
  restoreBaseline,
  allowCustom = false,
  showModeField = true,
  disabled = false,
  compact,
  colors,
  fieldPrefix,
}: ModelConfigFormProps) {
  const { t } = useFleetTranslation();
  const [activeField, setActiveField] = useState<ActiveField>(null);

  const providerKey = value.provider.trim();
  const modelKey = value.model.trim();
  const modeKey = value.modeId.trim();
  const thinkingKey = value.thinkingOptionId.trim();

  const currentProvider = catalog.providers.find((p) => p.id === providerKey);
  const currentModels = currentProvider?.models ?? [];
  const matchedModel = currentModels.find((m) => m.id === modelKey);
  const modeMeta = resolveProviderModeMetaFromCatalog(catalog, providerKey);

  const toggleField = (field: Exclude<ActiveField, null>) => {
    setActiveField((prev) => (prev === field ? null : field));
  };

  const applyField = (
    field: "provider" | "model" | "modeId" | "thinkingOptionId",
    nextVal: string,
  ) => {
    const next = cascadeModelConfigChange(value, field, nextVal, catalog, restoreBaseline);
    setActiveField(field === "provider" && !next.model.trim() ? "model" : null);
    onChange(next);
  };

  const providerOptions = buildProviderOptions(catalog, colors, t);
  const modelOptions = buildModelOptions(currentModels, t);
  const modeOptions = buildModeOptions(modeMeta, t);
  const { thinkingUnsupported, rawThinkingList, thinkingOptions } = buildThinkingOptions(matchedModel, t);

  const providerDisplayLabel = currentProvider?.label ?? (providerKey ? formatProviderLabel(providerKey) : undefined);
  const modelDisplayLabel = matchedModel?.label?.trim() || (modelKey || undefined);
  const matchedMode = modeMeta.modes.find((m) => m.id === modeKey);
  const modeDisplayLabel = modeKey
    ? formatModeOption(modeKey, matchedMode?.label, matchedMode?.description, t).label
    : t("modelForm.defaultFollowProvider");
  const matchedThinking = rawThinkingList.find((th) => th.id === thinkingKey);
  const thinkingDisplayLabel = thinkingKey
    ? formatThinkingLabel(thinkingKey, matchedThinking?.label, t)
    : t("modelForm.defaultFollowModel");

  const labelPrefix = fieldPrefix ? `${fieldPrefix} ` : "";
  let rowIndex = 0;

  return (
    <View>
      <FormSelectRow
        index={rowIndex++}
        label={t("modelForm.providerLabel")}
        accessibilityLabel={t("modelForm.selectProviderA11y", { prefix: labelPrefix })}
        value={providerKey}
        displayLabel={providerDisplayLabel}
        displayBadge={currentProvider?.badge}
        displayDotColor={
          currentProvider
            ? currentProvider.available
              ? colors.statusSuccess
              : colors.statusWarning
            : undefined
        }
        placeholder={t("modelForm.selectProviderPlaceholder")}
        options={providerOptions}
        open={activeField === "provider"}
        onToggle={() => toggleField("provider")}
        onSelect={(val) => applyField("provider", val)}
        allowCustom={allowCustom}
        customPlaceholder={t("modelForm.customProviderPlaceholder")}
        customActionLabel={t("modelForm.customProviderAction")}
        disabled={disabled}
        compact={compact}
        colors={colors}
      />

      <FormSelectRow
        index={rowIndex++}
        label={t("modelForm.modelLabel")}
        accessibilityLabel={t("modelForm.selectModelA11y", { prefix: labelPrefix })}
        value={modelKey}
        displayLabel={modelDisplayLabel}
        displayBadge={
          matchedModel?.isDefault
            ? t("modelForm.defaultBadge")
            : !modelKey && activeField !== "model" && currentModels.length > 0
              ? t("modelForm.modelsSelectable", { count: currentModels.length })
              : undefined
        }
        placeholder={
          currentModels.length === 0 && allowCustom
            ? t("modelForm.inputModelPlaceholder")
            : t("modelForm.selectModelPlaceholder")
        }
        options={modelOptions}
        searchThreshold={allowCustom ? 0 : 8}
        open={activeField === "model"}
        onToggle={() => toggleField("model")}
        onSelect={(val) => applyField("model", val)}
        allowCustom={allowCustom}
        customPlaceholder={t("modelForm.customModelPlaceholder")}
        customActionLabel={t("modelForm.customModelAction")}
        searchPlaceholder={t("modelForm.searchModelsCount", { count: currentModels.length })}
        enableFamilyFilter
        helperText={
          currentModels.length === 0 && allowCustom && !disabled
            ? t("modelForm.noOnlineCatalogHelper")
            : undefined
        }
        disabled={disabled}
        compact={compact}
        colors={colors}
      />

      {showModeField && (
        <FormSelectRow
          index={rowIndex++}
          label={t("modelForm.modeLabel")}
          accessibilityLabel={t("modelForm.selectModeA11y", { prefix: labelPrefix })}
          value={modeKey}
          displayLabel={modeDisplayLabel}
          options={modeOptions}
          open={activeField === "mode"}
          onToggle={() => toggleField("mode")}
          onSelect={(val) => applyField("modeId", val)}
          allowCustom={allowCustom}
          customPlaceholder={t("modelForm.customModePlaceholder")}
          customActionLabel={t("modelForm.customModeAction")}
          disabled={disabled}
          compact={compact}
          colors={colors}
        />
      )}

      {thinkingUnsupported ? (
        <View>
          <FormSelectRow
            index={rowIndex++}
            label={t("modelForm.thinkingLabel")}
            value=""
            options={[]}
            open={false}
            onToggle={() => {}}
            onSelect={() => {}}
            readOnlyText={t("modelForm.thinkingNotConfigurable")}
            compact={compact}
            colors={colors}
          />
          {thinkingKey && !disabled ? (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                paddingHorizontal: compact ? 12 : 14,
                paddingBottom: 10,
                marginLeft: compact ? 0 : 88,
                flexWrap: "wrap",
              }}
            >
              <Text style={{ fontSize: 11, lineHeight: 16, color: colors.statusWarning }}>
                {t("modelForm.legacyThinkingWarning", { value: thinkingKey })}
              </Text>
              <ActionButton
                label={t("modelForm.clearNow")}
                variant="ghost"
                size="sm"
                onPress={() => applyField("thinkingOptionId", "")}
                colors={colors}
              />
            </View>
          ) : null}
        </View>
      ) : (
        <FormSelectRow
          index={rowIndex++}
          label={t("modelForm.thinkingLabel")}
          accessibilityLabel={t("modelForm.selectThinkingA11y", { prefix: labelPrefix })}
          value={thinkingKey}
          displayLabel={thinkingDisplayLabel}
          options={thinkingOptions}
          open={activeField === "thinking"}
          onToggle={() => toggleField("thinking")}
          onSelect={(val) => applyField("thinkingOptionId", val)}
          disabled={disabled}
          compact={compact}
          colors={colors}
        />
      )}
    </View>
  );
}
