import React from "react";
import { Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { formatProviderLabel } from "../shared/remote-ops.ts";
import { FormSelectRow, type FormSelectOption } from "./form-select-row.tsx";
import type { TranslateFn } from "./i18n-resources.ts";
import type { FleetCatalogAggregate } from "./kit-model.ts";
import { ModelConfigForm, type ModelProviderCatalog } from "./model-config-form.tsx";
import type { CandidateFormValue, InlineEditorState } from "./role-candidate-model.ts";
import { ActionButton } from "./ui-primitives.tsx";

export interface RoleCandidateEditorProps {
  t: TranslateFn;
  colors: PluginTheme["colors"];
  compact: boolean;
  editor: InlineEditorState;
  editorKey: string;
  roleLabel: string;
  rank: number;
  catalog: ModelProviderCatalog;
  fleetCatalog: FleetCatalogAggregate;
  reuseOptions: readonly FormSelectOption[];
  notices: readonly string[];
  disabled: boolean;
  onChangeForm: (next: CandidateFormValue) => void;
  onToggleReuse: () => void;
  onSelectReuse: (id: string) => void;
  onCancel: () => void;
  onConfirm: () => void;
}

function providerCoverageHint(
  editor: InlineEditorState,
  fleetCatalog: FleetCatalogAggregate,
  t: TranslateFn,
): string | null {
  const provider = editor.form.provider.trim().toLowerCase();
  const inspected = fleetCatalog.inspectedHostCount ?? 0;
  if (!provider || inspected <= 0) return null;
  const details = fleetCatalog.providerDetails;
  const meta = details && Object.hasOwn(details, provider) ? details[provider] : undefined;
  const available = meta?.availableHostCount ?? 0;
  if (available >= inspected) return null;
  return t("roleEdit.providerCoverageHint", {
    avail: available,
    total: inspected,
    provider: formatProviderLabel(provider, meta?.label),
  });
}

/** Stateless inline add/edit card; all state lives in `useRolePriority`. */
export function RoleCandidateEditor({
  t,
  colors,
  compact,
  editor,
  editorKey,
  roleLabel,
  rank,
  catalog,
  fleetCatalog,
  reuseOptions,
  notices,
  disabled,
  onChangeForm,
  onToggleReuse,
  onSelectReuse,
  onCancel,
  onConfirm,
}: RoleCandidateEditorProps) {
  const isAdd = editor.mode === "add";
  const coverage = providerCoverageHint(editor, fleetCatalog, t);
  return (
    <View
      testID="role-candidate-editor"
      style={{
        padding: 12,
        gap: 10,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: colors.accent,
        backgroundColor: colors.surface1,
      }}
    >
      <Text style={{ fontSize: 13, fontWeight: "600", color: colors.foreground }}>
        {isAdd
          ? t("routing.addModelTitle", { role: roleLabel, rank })
          : t("routing.editModelTitle", { rank })}
      </Text>
      {isAdd && (
        <FormSelectRow
          label={t("routing.quickReuseLabel")}
          value=""
          options={reuseOptions}
          open={editor.reuseOpen}
          disabled={disabled || reuseOptions.length === 0}
          placeholder={t("routing.quickReusePlaceholder")}
          accessibilityLabel={t("routing.quickReuseLabel")}
          onToggle={onToggleReuse}
          onSelect={onSelectReuse}
          colors={colors}
          compact={compact}
        />
      )}
      {notices.map((notice, index) => (
        <Text
          key={`notice-${index}`}
          style={{ fontSize: 12, lineHeight: 18, color: colors.statusWarning }}
        >
          {notice}
        </Text>
      ))}
      <ModelConfigForm
        key={editorKey}
        value={editor.form}
        catalog={catalog}
        onChange={onChangeForm}
        allowCustom
        showModeField
        disabled={disabled}
        compact={compact}
        colors={colors}
        fieldPrefix={`roleCandidate:${editorKey}`}
      />
      {coverage && (
        <Text style={{ fontSize: 12, lineHeight: 18, color: colors.statusWarning }}>{coverage}</Text>
      )}
      {isAdd && (
        <Text style={{ fontSize: 12, lineHeight: 18, color: colors.foregroundMuted }}>
          {t("routing.addAutoManageHint")}
        </Text>
      )}
      {editor.error && (
        <Text testID="role-candidate-error" style={{ fontSize: 12, color: colors.statusDanger }}>
          {editor.error}
        </Text>
      )}
      <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}>
        <ActionButton label={t("common.cancel")} disabled={disabled} onPress={onCancel} colors={colors} />
        <ActionButton
          label={isAdd ? t("routing.confirmAddRank", { rank }) : t("routing.confirmChangeModel")}
          variant="primary"
          disabled={disabled}
          onPress={onConfirm}
          colors={colors}
        />
      </View>
    </View>
  );
}
