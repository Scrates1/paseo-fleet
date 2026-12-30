import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import { formatSummonName } from "../shared/contracts-invoke.ts";
import { formatProviderLabel } from "../shared/remote-ops.ts";
import type { KitProfile } from "./kit-model.ts";
import { clearCatalogRefresh, ModelCatalogHeaderBar, SelectedModelCoverageHint } from "./model-catalog-hints.tsx";
import { ModelConfigForm } from "./model-config-form.tsx";
import type { RoleEditorInputs } from "./role-edit-layout.tsx";
import { initialHostDraftForRole, RoleHostsSection } from "./role-hosts-section.tsx";
import { ActionButton, HairlineList, NO_FOCUS_RING_STYLE, SectionHeader } from "./ui-primitives.tsx";

interface RoleDefaultFieldsProps
  extends Pick<RoleEditorInputs, "draft" | "props" | "details" | "navigation"> {
  existingRole: KitProfile | null;
}

export function RoleDefaultFields(inputs: RoleDefaultFieldsProps) {
  const { t, roleForm, setRoleForm, setFormError, personal, isCreate, changeKind } = inputs.draft;
  const nameLabel = t(personal ? "flow.summonName" : "roleEdit.nameSection");
  const { colors, writable, compact } = inputs.props;
  const { modelValue, showCoverageHint, selectedProvAvail, inspectedCount, selectedProvMeta } =
    inputs.details;
  const { fleetProviderCatalog } = inputs.navigation;
  const { existingRole } = inputs;
  return (
    <>
      <View style={{ gap: 6 }}>
        <SectionHeader title={`${nameLabel} *`} colors={colors} />
        <TextInput
          accessibilityLabel={nameLabel}
          value={String(roleForm.name ?? "")}
          editable={writable}
          onChangeText={(text: string) => {
            setRoleForm((old) => ({ ...old, name: text }));
            setFormError(null);
          }}
          placeholder={t(personal ? "flow.nameExample" : "roleEdit.nameInputPlaceholder")}
          placeholderTextColor={colors.foregroundMuted}
          style={{
            fontSize: 14,
            fontWeight: "500",
            color: colors.foreground,
            backgroundColor: colors.surface1,
            borderWidth: 1,
            borderColor: colors.border,
            borderRadius: 10,
            paddingHorizontal: 12,
            paddingVertical: 10,
            opacity: writable ? 1 : 0.65,
            ...NO_FOCUS_RING_STYLE,
          }}
        />
        {personal && (
          <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
            {t("flow.preview", { name: formatSummonName(roleForm.name.trim() || nameLabel) })}
          </Text>
        )}
      </View>

      {personal && (
        <View style={{ gap: 6 }}>
          <SectionHeader title={`${t("roleEdit.descriptionSection")} *`} colors={colors} />
          <Text style={{ fontSize: 12, lineHeight: 17, color: colors.foregroundMuted }}>
            {t("roleEdit.systemPromptHint")}
          </Text>
          <View
            style={{
              borderRadius: 10,
              backgroundColor: colors.surface1,
              borderWidth: 1,
              borderColor: colors.border,
              padding: 12,
            }}
          >
            <TextInput
              accessibilityLabel={t("roleEdit.descriptionSection")}
              value={String(roleForm.systemPrompt ?? "")}
              editable={writable}
              onChangeText={(text: string) => {
                setRoleForm((old) => ({ ...old, systemPrompt: text }));
                setFormError(null);
              }}
              multiline
              textAlignVertical="top"
              placeholder={t("roleEdit.descriptionPlaceholder")}
              placeholderTextColor={colors.foregroundMuted}
              style={{
                fontSize: 13,
                lineHeight: 20,
                color: colors.foreground,
                minHeight: compact ? 96 : 132,
                opacity: writable ? 1 : 0.7,
                ...NO_FOCUS_RING_STYLE,
              }}
            />
          </View>
          {writable && !isCreate && !roleForm.systemPrompt?.trim() && (
            <View style={{ gap: 6, alignItems: "flex-start" }}>
              <Text style={{ color: colors.statusDanger, fontSize: 12 }}>{t("flow.needPrompt")}</Text>
              <ActionButton label={t("flow.asPreset")} onPress={() => changeKind(false)} colors={colors} size="sm" />
            </View>
          )}
        </View>
      )}

      <View style={{ gap: 6 }}>
        <SectionHeader title={t("roleEdit.defaultConfigSection")} colors={colors} />
        <ModelCatalogHeaderBar
          t={t}
          colors={colors}
          catalog={fleetProviderCatalog}
          provider={modelValue.provider}
          refresh={inputs.draft.refresh}
          onRefresh={inputs.props.onRefreshFleetModels}
        />
        <HairlineList colors={colors}>
          <ModelConfigForm
            value={modelValue}
            catalog={fleetProviderCatalog}
            restoreBaseline={
              existingRole
                ? {
                    provider: existingRole.provider,
                    model: existingRole.model,
                    modeId: existingRole.modeId,
                    thinkingOptionId: existingRole.thinkingOptionId ?? undefined,
                  }
                : undefined
            }
            allowCustom
            disabled={!writable}
            compact={compact}
            colors={colors}
            fieldPrefix={t("common.default")}
            onChange={(next) => {
              if (next.provider !== modelValue.provider) {
                clearCatalogRefresh(inputs.draft.refresh, modelValue.provider);
              }
              setRoleForm((old) => ({
                ...old,
                provider: next.provider,
                model: next.model,
                modeId: next.modeId,
                thinkingOptionId: next.thinkingOptionId,
              }));
              setFormError(null);
            }}
          />
        </HairlineList>
        <SelectedModelCoverageHint
          t={t}
          colors={colors}
          catalog={fleetProviderCatalog}
          provider={modelValue.provider}
          model={modelValue.model}
        />
        {showCoverageHint && (
          <Text
            style={{
              fontSize: 11,
              lineHeight: 16,
              color: colors.foregroundMuted,
              paddingHorizontal: 2,
            }}
          >
            {t("roleEdit.providerCoverageHint", {
              avail: selectedProvAvail,
              total: inspectedCount,
              provider: formatProviderLabel(modelValue.provider.trim(), selectedProvMeta?.label),
            })}
          </Text>
        )}
      </View>
    </>
  );
}

interface RoleHostOverridesProps
  extends Pick<RoleEditorInputs, "details" | "hosts" | "navigation" | "props" | "draft" | "commands"> {
  existingRole: KitProfile;
}

export function RoleHostOverrides(inputs: RoleHostOverridesProps) {
  const { modelValue, defaultConfigChanged, managedHosts } = inputs.details;
  const {
    hostDrafts,
    touchedHostIds,
    expandedHosts,
    setExpandedHosts,
    setTouchedHostIds,
    setHostDrafts,
  } = inputs.hosts;
  const { dirtyHostServerIds, requestLeave } = inputs.navigation;
  const { hubAutoPush = true, compact, colors, onOpenDeviceManage } = inputs.props;
  const { setFormError } = inputs.draft;
  const { executeAutoFillOthersAndApply } = inputs.commands;
  const { existingRole } = inputs;
  return (
    <RoleHostsSection
      t={inputs.draft.t}
      fleetCatalog={inputs.props.fleetCatalog}
      onRefreshHostModels={inputs.props.onRefreshHostModels}
      refresh={inputs.draft.refresh}
      existingRole={existingRole}
      modelValue={modelValue}
      defaultConfigChanged={defaultConfigChanged}
      managedHosts={managedHosts}
      hostDrafts={hostDrafts}
      dirtyHostServerIds={dirtyHostServerIds}
      touchedHostIds={touchedHostIds}
      expandedHosts={expandedHosts}
      hubAutoPush={hubAutoPush}
      compact={compact}
      colors={colors}
      onToggleExpand={(sid) => setExpandedHosts((prev) => ({ ...prev, [sid]: !prev[sid] }))}
      onExpandHosts={(sids) =>
        setExpandedHosts((prev) => {
          const next = { ...prev };
          for (const id of sids) next[id] = true;
          return next;
        })
      }
      onSelectDefaultMode={(sid) => {
        setTouchedHostIds((prev) => ({ ...prev, [sid]: true }));
        setHostDrafts((prev) => ({ ...prev, [sid]: { mode: "default" } }));
        setFormError(null);
      }}
      onSelectCustomMode={(sid, initialConfig) => {
        setTouchedHostIds((prev) => ({ ...prev, [sid]: true }));
        setHostDrafts((prev) => ({
          ...prev,
          [sid]: { mode: "custom", config: initialConfig },
        }));
        setFormError(null);
      }}
      onChangeHostConfig={(sid, nextCfg) => {
        setTouchedHostIds((prev) => ({ ...prev, [sid]: true }));
        setHostDrafts((prev) => ({ ...prev, [sid]: { mode: "custom", config: nextCfg } }));
        setFormError(null);
      }}
      onAdoptRecommended={(sid) => {
        setTouchedHostIds((prev) => ({ ...prev, [sid]: true }));
        setFormError(null);
      }}
      onRevertHost={(sid, hostModel) => {
        setTouchedHostIds((prev) => {
          const next = { ...prev };
          delete next[sid];
          return next;
        });
        setHostDrafts((prev) => ({
          ...prev,
          [sid]: initialHostDraftForRole(hostModel, existingRole),
        }));
      }}
      onAutoFillOthersAndApply={(sid, others) => void executeAutoFillOthersAndApply(sid, others)}
      onOpenDeviceManage={
        onOpenDeviceManage ? (sid) => requestLeave({ kind: "device", serverId: sid }) : undefined
      }
    />
  );
}

interface RoleAdvancedFieldsProps
  extends Pick<RoleEditorInputs, "draft" | "props" | "navigation" | "commands"> {
  existingRole: KitProfile | null;
}

export function RoleAdvancedFields(inputs: RoleAdvancedFieldsProps) {
  const { t, roleForm, setRoleForm, setFormError, toggleAdvanced, showAdvanced, isCreate } =
    inputs.draft;
  const { colors, writable, compact } = inputs.props;
  const { effectiveRoleId } = inputs.navigation;
  const { handleCopyRoleBackup } = inputs.commands;
  const { existingRole } = inputs;
  return (
    <>
      <View style={{ gap: 6 }}>
        <Pressable
          accessibilityRole="button"
          onPress={toggleAdvanced}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingVertical: 4,
            alignSelf: "flex-start",
          }}
        >
          <Icon
            name={showAdvanced ? "ChevronDown" : "ChevronRight"}
            size={13}
            color={colors.foregroundMuted}
          />
          <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>
            {t("roleEdit.advancedOptions")}
          </Text>
        </Pressable>

        {showAdvanced && (
          <View
            style={{
              padding: 12,
              borderRadius: 10,
              backgroundColor: colors.surface1,
              borderWidth: 1,
              borderColor: colors.border,
              gap: 10,
            }}
          >
            {isCreate ? (
              <View style={{ gap: 4 }}>
                <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>
                  {t("roleEdit.customIdHint")}
                </Text>
                <TextInput
                  value={String(roleForm.id ?? "")}
                  onChangeText={(text: string) => {
                    setRoleForm((old) => ({ ...old, id: text }));
                    setFormError(null);
                  }}
                  placeholder={effectiveRoleId}
                  placeholderTextColor={colors.foregroundMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={{
                    fontSize: 12,
                    color: colors.foreground,
                    backgroundColor: colors.surface0,
                    borderWidth: 1,
                    borderColor: colors.border,
                    borderRadius: 7,
                    paddingHorizontal: 10,
                    paddingVertical: 7,
                    ...NO_FOCUS_RING_STYLE,
                  }}
                />
              </View>
            ) : (
              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 8,
                  flexWrap: "wrap",
                }}
              >
                <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>
                  {t("roleEdit.internalIdLabel", { id: existingRole?.id ?? "" })}
                </Text>
                <ActionButton
                  label={t("roleEdit.copyConfigJson")}
                  variant="secondary"
                  size="sm"
                  onPress={handleCopyRoleBackup}
                  colors={colors}
                />
              </View>
            )}
            {isCreate && (
              <ActionButton label={t("roleEdit.copyConfigJson")} onPress={handleCopyRoleBackup} colors={colors} size="sm" />
            )}
          </View>
        )}
      </View>
      {writable && !inputs.draft.personal && (
        <Pressable accessibilityRole="button" onPress={() => inputs.draft.changeKind(true)}>
          <Text style={{ fontSize: 12, color: colors.accent }}>
            {t(isCreate ? "flow.createPersonal" : "flow.asPersonal")}
          </Text>
        </Pressable>
      )}
    </>
  );
}
