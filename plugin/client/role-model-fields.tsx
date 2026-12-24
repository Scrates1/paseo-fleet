import { Text, View } from "react-native";
import { formatProviderLabel } from "../shared/remote-ops.ts";
import { modelCandidateKey } from "../shared/role-routes.ts";
import { FormSelectRow } from "./form-select-row.tsx";
import { formatModeOption } from "./kit-model.ts";
import { ModelCatalogHeaderBar, SelectedModelCoverageHint } from "./model-catalog-hints.tsx";
import { buildModeOptions, ModelConfigForm, resolveProviderModeMetaFromCatalog } from "./model-config-form.tsx";
import type { RoleEditorInputs } from "./role-edit-layout.tsx";
import { ActionButton, HairlineList, InlineBanner, QuietTag } from "./ui-primitives.tsx";

type Inputs = Pick<RoleEditorInputs, "draft" | "props" | "navigation" | "details">;

function CandidateEditor({ draft, props, navigation }: Inputs) {
  const { models, t, refresh } = draft;
  const { colors, compact, onRefreshFleetModels } = props;
  const { fleetProviderCatalog: catalog } = navigation;
  const { editor, issue, locked } = models;
  if (!editor) return null;
  const { value, index } = editor;
  const heading = index === models.rows.length ? t("models.add") : t("models.edit", { n: index + 1 });
  return (
    <View style={{ borderWidth: 1, borderRadius: 10, borderColor: colors.accent, padding: 12, gap: 9 }}>
      <Text style={{ fontSize: 14, fontWeight: "600", color: colors.foreground }}>{heading}</Text>
      <ModelCatalogHeaderBar t={t} colors={colors} catalog={catalog} provider={value.provider}
        refresh={refresh} onRefresh={onRefreshFleetModels} />
      <HairlineList colors={colors}>
        <ModelConfigForm value={value} catalog={catalog} onChange={models.update} allowCustom
          fieldPrefix={heading} showModeField={false} disabled={locked} compact={compact} colors={colors} />
      </HairlineList>
      {issue ? (
        <Text accessibilityLiveRegion="polite"
          style={{ color: issue === "models.incomplete" ? colors.foregroundMuted : colors.statusDanger, fontSize: 12 }}>
          {t(issue)}
        </Text>
      ) : (
        <SelectedModelCoverageHint t={t} colors={colors} catalog={catalog} provider={value.provider} model={value.model} />
      )}
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}>
        <ActionButton label={t("common.cancel")} onPress={models.cancel} colors={colors} />
        <ActionButton label={t("models.apply")} variant="primary" onPress={models.confirm}
          disabled={locked || Boolean(issue)} colors={colors} />
      </View>
    </View>
  );
}

function ModelRow({ draft, props, index }: Inputs & { index: number }) {
  const { models, t } = draft;
  const { colors, compact } = props;
  const { provider, model, thinkingOptionId } = models.rows[index];
  const n = index + 1;
  const disabled = models.locked || Boolean(models.editor);
  const size = compact ? "md" : "sm";
  return (
    <View style={{ padding: 12, gap: 10, borderTopWidth: index ? 1 : 0, borderColor: colors.border,
      flexDirection: "row", alignItems: "center", flexWrap: "wrap" }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 9, flexBasis: 187, flexGrow: 1 }}>
        <QuietTag tone={index ? "outlined" : "accent"} text={String(n)} colors={colors} />
        <View style={{ flex: 1, gap: 3 }}>
          <Text selectable style={{ fontWeight: "600", fontSize: 14, lineHeight: 20, color: colors.foreground }}>
            {model || t("modelForm.selectModelPlaceholder")}
          </Text>
          <Text style={{ fontSize: 12, lineHeight: 17, color: colors.foregroundMuted }}>
            {[
              formatProviderLabel(provider), t("roles.thinkingPrefix", { level: thinkingOptionId || t("common.default") }),
              !index && t("models.primary"),
            ].filter(Boolean).join(t("common.dotSeparator"))}
          </Text>
        </View>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
        <ActionButton label="↑" size={size} testActionLabel={t("models.up", { n })}
          disabled={disabled || !index} onPress={() => models.reorder(index, -1)} colors={colors} />
        <ActionButton label="↓" size={size} testActionLabel={t("models.down", { n })}
          disabled={disabled || n >= models.rows.length} onPress={() => models.reorder(index, 1)} colors={colors} />
        <ActionButton label={t("common.edit")} size={size} testActionLabel={t("models.edit", { n })} variant="ghost"
          disabled={disabled} onPress={() => models.start(index)} colors={colors} />
        <ActionButton label={t("common.remove")} size={size} testActionLabel={t("models.remove", { n })}
          variant="ghost" tone="danger" disabled={disabled || models.rows.length === 1}
          onPress={() => models.reorder(index, "remove")} colors={colors} />
      </View>
    </View>
  );
}

function RoleModeField({ draft, props, details, navigation }: Inputs) {
  const { models, t, setRoleForm, setFormError } = draft;
  const { colors, compact } = props;
  const { provider, modeId } = details.modelValue;
  const meta = resolveProviderModeMetaFromCatalog(navigation.fleetProviderCatalog, provider);
  const current = meta.modes.find((m) => m.id === modeId);
  const unsupported = modeId && meta.modes.length > 0 && !current;
  return (
    <HairlineList colors={colors}>
      <FormSelectRow label={t("modelForm.modeLabel")} options={buildModeOptions(meta, t)}
        value={modeId} open={models.modeOpen} onToggle={() => models.setModeOpen(!models.modeOpen)}
        displayLabel={modeId ? formatModeOption(modeId, current?.label, current?.description, t).label : t("modelForm.defaultFollowProvider")}
        disabled={models.locked || Boolean(models.editor)} compact={compact} colors={colors}
        helperText={t("models.modeHint")} allowCustom customPlaceholder={t("modelForm.customModePlaceholder")}
        customActionLabel={t("modelForm.customModeAction")}
        onSelect={(value) => {
          setRoleForm((old) => ({ ...old, modeId: value }));
          setFormError(null);
          models.setModeOpen(false);
        }} />
      {unsupported && (
        <InlineBanner tone="warning" colors={colors} message={t("roleEdit.unsupportedProviderMode", {
          provider: formatProviderLabel(provider), mode: modeId, valid: meta.modes.map((m) => m.label || m.id).join(" / "),
        })} />
      )}
    </HairlineList>
  );
}

export function RoleModelFields(inputs: Inputs) {
  const { models, t } = inputs.draft;
  const { colors } = inputs.props;
  const { rows, locked, list, editor, mapped, canPin } = models;
  const full = rows.length >= 50;
  const muted = { fontSize: 12, lineHeight: 18, color: colors.foregroundMuted };
  return (
    <View style={{ gap: 10 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <Text accessibilityRole="header" style={{ fontSize: 15, fontWeight: "600", color: colors.foreground }}>
          {t("models.title")}
        </Text>
        <QuietTag text={t(list ? "models.explicit" : "models.automatic")} tone={list ? "accent" : "neutral"} colors={colors} />
        <View style={{ flexGrow: 1 }} />
        <ActionButton label={t("models.add")} onPress={() => models.start(rows.length)}
          disabled={locked || Boolean(editor) || full || !canPin} colors={colors} />
      </View>
      <Text style={muted}>{t(list ? "models.customHint" : "models.mappedHint")}</Text>
      {list && list.every((item) => item.model.startsWith("gemini") === list[0].model.startsWith("gemini")) &&
        <Text style={muted}>{t("models.singleFamily")}</Text>}
      {!mapped && <Text style={muted}>{t("models.unmapped")}</Text>}
      {models.stale && <InlineBanner tone="warning" message={t("models.stale")} colors={colors} />}
      {full && <Text style={muted}>{t("models.limit")}</Text>}
      {!canPin && <Text style={muted}>{t("models.invalid")}</Text>}
      {editor && <CandidateEditor {...inputs} />}
      <HairlineList colors={colors}>
        {rows.map((entry, index) => <ModelRow key={modelCandidateKey(entry)} {...inputs} index={index} />)}
      </HairlineList>
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
        <ActionButton label={t(list ? "models.inherit" : "models.pin")} size="sm" variant="ghost"
          disabled={locked || Boolean(editor) || !canPin} colors={colors} onPress={models.toggle} />
        {!list && models.dirty && <Text style={muted}>{t("models.resetHint")}</Text>}
      </View>
      <RoleModeField {...inputs} />
    </View>
  );
}
