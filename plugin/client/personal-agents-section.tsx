import type { PluginTheme } from "@getpaseo/plugin";
import { Text, View } from "react-native";
import type { HubKitGetOutput, KitItemOrigin } from "../shared/contracts.ts";
import { formatProviderLabel } from "../shared/remote-ops.ts";
import type { HostViewModel } from "./fleet-model.ts";
import type { TranslateFn } from "./i18n-resources.ts";
import {
  computeRoleFleetSummary,
  formatModeOption,
  formatThinkingShortLabel,
  isPersonalAgentProfile,
  type KitProfile,
} from "./kit-model.ts";
import {
  ActionButton,
  CompactSwitch,
  HairlineList,
  ListRow,
  StatusIndicator,
  provenanceTagForOrigin,
} from "./ui-primitives.tsx";

export interface ProfileListItem {
  profile: KitProfile;
  enabled: boolean;
  origin?: KitItemOrigin;
}

export interface AgentToggleSectionProps {
  kit: HubKitGetOutput | null;
  activeProfiles: readonly KitProfile[];
  hostModels: readonly HostViewModel[];
  writable: boolean;
  busy: boolean;
  compact: boolean;
  colors: PluginTheme["colors"];
  t: TranslateFn;
  onOpenCreatePersonalAgent: () => void;
  onOpenEditRole: (roleId: string) => void;
  onDuplicateRole: (role: KitProfile) => void;
  onToggleProfile?: (profile: KitProfile, origin: KitItemOrigin | undefined, nextEnabled: boolean) => void;
  onImportProfile?: (profile: KitProfile) => void;
}

function summarizePromptLine(prompt: string | undefined): string {
  if (!prompt) return "";
  const oneLine = prompt.replace(/\s+/g, " ").trim();
  return oneLine.length > 72 ? `${oneLine.slice(0, 72)}…` : oneLine;
}

export function collectUnifiedProfiles(
  kit: HubKitGetOutput | null,
  activeProfiles: readonly KitProfile[],
): { personal: ProfileListItem[]; presets: ProfileListItem[] } {
  const personal: ProfileListItem[] = [];
  const presets: ProfileListItem[] = [];
  for (const raw of activeProfiles) {
    const profile: KitProfile = { ...raw, name: raw.name ?? raw.id };
    const item: ProfileListItem = {
      profile,
      enabled: true,
      origin: kit?.profileOrigins?.[profile.id],
    };
    if (isPersonalAgentProfile(profile)) personal.push(item);
    else presets.push(item);
  }
  for (const disabled of kit?.disabledProfiles ?? []) {
    const profile: KitProfile = { ...disabled, name: disabled.name ?? disabled.id, enabled: false };
    const item: ProfileListItem = {
      profile,
      enabled: false,
      origin: disabled.origin,
    };
    if (isPersonalAgentProfile(profile)) personal.push(item);
    else presets.push(item);
  }
  return { personal, presets };
}

function UnmanagedImportBar(props: {
  unmanaged: readonly KitProfile[];
  writable: boolean;
  busy: boolean;
  colors: PluginTheme["colors"];
  t: TranslateFn;
  onImportProfile?: (profile: KitProfile) => void;
}) {
  const { unmanaged, writable, busy, colors, t, onImportProfile } = props;
  if (!writable || !onImportProfile || unmanaged.length === 0) return null;
  return (
    <View
      style={{
        padding: 12,
        borderRadius: 10,
        backgroundColor: colors.surface1,
        borderWidth: 1,
        borderColor: colors.border,
        gap: 8,
      }}
    >
      <Text style={{ fontSize: 12, fontWeight: "600", color: colors.foregroundMuted }}>
        {t("personalAgents.importTitle")}
      </Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {unmanaged.map((raw) => {
          const label = raw.name || raw.id;
          return (
            <View
              key={raw.id}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                paddingHorizontal: 10,
                paddingVertical: 6,
                borderRadius: 8,
                backgroundColor: colors.surface0,
                borderWidth: 1,
                borderColor: colors.border,
              }}
            >
              <Text style={{ fontSize: 12, fontWeight: "500", color: colors.foreground }}>
                {`${label} (${formatProviderLabel(raw.provider)}/${raw.model})`}
              </Text>
              <ActionButton
                label={t("personalAgents.importBtn")}
                testActionLabel={t("personalAgents.importA11y", { name: label })}
                variant="secondary"
                size="sm"
                disabled={busy}
                onPress={() => onImportProfile(raw)}
                colors={colors}
              />
            </View>
          );
        })}
      </View>
    </View>
  );
}

function ProfileSwitchList(props: {
  items: readonly ProfileListItem[];
  totalEnabledCount: number;
  isPersonal: boolean;
  kit: HubKitGetOutput | null;
  hostModels: readonly HostViewModel[];
  writable: boolean;
  busy: boolean;
  compact: boolean;
  colors: PluginTheme["colors"];
  t: TranslateFn;
  emptyText: string;
  onOpenEditRole: (roleId: string) => void;
  onDuplicateRole: (role: KitProfile) => void;
  onToggleProfile?: (profile: KitProfile, origin: KitItemOrigin | undefined, nextEnabled: boolean) => void;
}) {
  const {
    items,
    totalEnabledCount,
    isPersonal,
    kit,
    hostModels,
    writable,
    busy,
    compact,
    colors,
    t,
    emptyText,
    onOpenEditRole,
    onDuplicateRole,
    onToggleProfile,
  } = props;
  const hasUpstream = Boolean(kit?.extends || kit?.upstream);

  return (
    <HairlineList
      colors={colors}
      emptyState={
        items.length === 0 ? (
          <View style={{ padding: 20, alignItems: "center" }}>
            <Text style={{ fontSize: 12, lineHeight: 18, color: colors.foregroundMuted, textAlign: "center" }}>
              {emptyText}
            </Text>
          </View>
        ) : undefined
      }
    >
      {items.map((entry, index) => {
        const { profile, enabled, origin } = entry;
        const displayName = profile.name || profile.id;
        const summary = enabled ? computeRoleFleetSummary(profile, hostModels, t) : null;
        const baseMeta = [
          `${formatProviderLabel(profile.provider)} · ${profile.model}`,
          profile.modeId ? formatModeOption(profile.modeId, undefined, undefined, t).shortLabel : null,
          profile.thinkingOptionId
            ? t("roles.thinkingPrefix", { level: formatThinkingShortLabel(profile.thinkingOptionId, t) })
            : null,
          isPersonal ? summarizePromptLine(profile.systemPrompt) : null,
        ]
          .filter(Boolean)
          .join(t("common.dotSeparator"));
        const tag = !enabled
          ? { text: t("personalAgents.disabledTag"), tone: "neutral" as const }
          : isPersonal
            ? { text: t("personalAgents.tag"), tone: "accent" as const }
            : provenanceTagForOrigin(origin, hasUpstream, t);
        const disableToggleOff = enabled && totalEnabledCount <= 1;

        return (
          <ListRow
            key={profile.id}
            index={index}
            title={displayName}
            tag={tag}
            subtitle={baseMeta}
            subtitleLines={2}
            subtitleColor={
              summary && summary.attentionHosts.length > 0 ? colors.statusDanger : colors.foregroundMuted
            }
            rightMeta={
              summary ? (
                <StatusIndicator
                  text={summary.summaryText}
                  tone={summary.tone}
                  quietText={summary.tone === "success" || summary.tone === "neutral"}
                  colors={colors}
                />
              ) : undefined
            }
            rightAction={
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                {onToggleProfile ? (
                  <CompactSwitch
                    value={enabled}
                    caption={enabled ? t("common.enabled") : t("common.disabled")}
                    disabled={!writable || busy || disableToggleOff}
                    accessibilityLabel={t("personalAgents.toggleAgentA11y", { name: displayName })}
                    onValueChange={(next) => onToggleProfile(profile, origin, next)}
                    colors={colors}
                  />
                ) : null}
                {writable && kit ? (
                  <ActionButton
                    label={t("roles.duplicateRole")}
                    testActionLabel={t("roles.duplicateRoleA11y", { id: profile.id })}
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onPress={() => onDuplicateRole(profile)}
                    colors={colors}
                  />
                ) : null}
              </View>
            }
            showChevron
            accessibilityLabel={
              writable
                ? t("roles.editRoleA11y", { name: displayName })
                : t("roles.viewRoleA11y", { name: displayName })
            }
            onPress={() => onOpenEditRole(profile.id)}
            compact={compact}
            colors={colors}
          />
        );
      })}
    </HairlineList>
  );
}

/** Stateless Personal Agents ("我的角色") section with 1-click enable/disable switches (0 hooks). */
export function PersonalAgentsSection(props: AgentToggleSectionProps) {
  const {
    kit,
    activeProfiles,
    hostModels,
    writable,
    busy,
    compact,
    colors,
    t,
    onOpenCreatePersonalAgent,
    onOpenEditRole,
    onDuplicateRole,
    onToggleProfile,
    onImportProfile,
  } = props;
  const { personal } = collectUnifiedProfiles(kit, activeProfiles);
  const unmanaged = (kit?.unmanagedProfiles ?? []) as readonly KitProfile[];

  return (
    <View style={{ gap: 10 }}>
      <View
        style={{
          flexDirection: compact ? "column" : "row",
          justifyContent: "space-between",
          alignItems: compact ? "stretch" : "center",
          gap: 8,
        }}
      >
        <View style={{ gap: 2, flex: compact ? undefined : 1 }}>
          <Text style={{ fontSize: 16, fontWeight: "600", color: colors.foreground }}>
            {t("personalAgents.sectionTitle")}
          </Text>
          <Text style={{ fontSize: 12, lineHeight: 17, color: colors.foregroundMuted }}>
            {t("personalAgents.sectionSubtitle")}
          </Text>
        </View>
        {writable ? (
          <View style={{ alignSelf: compact ? "flex-start" : "auto" }}>
            <ActionButton
              label={t("personalAgents.addBtn")}
              testActionLabel={t("personalAgents.addA11y")}
              variant="primary"
              size="sm"
              disabled={busy || !kit}
              onPress={onOpenCreatePersonalAgent}
              colors={colors}
            />
          </View>
        ) : null}
      </View>

      <UnmanagedImportBar
        unmanaged={unmanaged}
        writable={writable}
        busy={busy}
        colors={colors}
        t={t}
        onImportProfile={onImportProfile}
      />

      <ProfileSwitchList
        items={personal}
        totalEnabledCount={activeProfiles.length}
        isPersonal
        kit={kit}
        hostModels={hostModels}
        writable={writable}
        busy={busy}
        compact={compact}
        colors={colors}
        t={t}
        emptyText={t("personalAgents.emptyHint")}
        onOpenEditRole={onOpenEditRole}
        onDuplicateRole={onDuplicateRole}
        onToggleProfile={onToggleProfile}
      />
    </View>
  );
}

/** Stateless Base Model Presets section with 1-click enable/disable switches (0 hooks). */
export function ModelPresetsSection(
  props: Omit<AgentToggleSectionProps, "onOpenCreatePersonalAgent" | "onImportProfile"> & {
    onOpenCreatePreset?: () => void;
    onEnterReorder?: () => void;
    canReorder?: boolean;
  },
) {
  const {
    kit,
    activeProfiles,
    hostModels,
    writable,
    busy,
    compact,
    colors,
    t,
    onOpenEditRole,
    onDuplicateRole,
    onToggleProfile,
    onOpenCreatePreset,
    onEnterReorder,
    canReorder,
  } = props;
  const { presets } = collectUnifiedProfiles(kit, activeProfiles);

  return (
    <View style={{ gap: 10 }}>
      <View
        style={{
          flexDirection: compact ? "column" : "row",
          justifyContent: "space-between",
          alignItems: compact ? "stretch" : "center",
          gap: 8,
        }}
      >
        <View style={{ gap: 2, flex: compact ? undefined : 1 }}>
          <Text style={{ fontSize: 16, fontWeight: "600", color: colors.foreground }}>
            {t("personalAgents.presetsTitle")}
          </Text>
          <Text style={{ fontSize: 12, lineHeight: 17, color: colors.foregroundMuted }}>
            {t("personalAgents.presetsSubtitle")}
          </Text>
        </View>
        {writable ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {canReorder && onEnterReorder ? (
              <ActionButton
                label={t("roles.reorderRoles")}
                testActionLabel={t("roles.reorderA11y")}
                variant="secondary"
                size="sm"
                disabled={busy}
                onPress={onEnterReorder}
                colors={colors}
              />
            ) : null}
            {onOpenCreatePreset ? (
              <ActionButton
                label={t("roles.addRoleBtn")}
                testActionLabel={t("roles.addRoleA11y")}
                variant="secondary"
                size="sm"
                disabled={busy || !kit}
                onPress={onOpenCreatePreset}
                colors={colors}
              />
            ) : null}
          </View>
        ) : null}
      </View>

      <ProfileSwitchList
        items={presets}
        totalEnabledCount={activeProfiles.length}
        isPersonal={false}
        kit={kit}
        hostModels={hostModels}
        writable={writable}
        busy={busy}
        compact={compact}
        colors={colors}
        t={t}
        emptyText={t("roles.emptyListText")}
        onOpenEditRole={onOpenEditRole}
        onDuplicateRole={onDuplicateRole}
        onToggleProfile={onToggleProfile}
      />
    </View>
  );
}
