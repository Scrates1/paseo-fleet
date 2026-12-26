import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import {
  pickWorkflowText,
  type SkillWorkflow,
  type SkillWorkflowMode,
  type SkillWorkflowRole,
  type SkillWorkflowStage,
} from "../shared/contracts.ts";
import type { RouteRole } from "../shared/role-routes.ts";
import { ROUTE_ROLES } from "../shared/role-routes.ts";
import type { TranslateFn } from "./i18n-resources.ts";
import type { UpstreamLocale } from "./i18n.ts";
import { CompactSwitch, QuietTag } from "./ui-primitives.tsx";

export interface SkillWorkflowCardProps {
  skillName: string;
  workflow: SkillWorkflow;
  skillEnabled: boolean;
  selectedModeId?: string;
  onSelectMode?: (modeId: string) => void;
  onToggleSkill?: (nextEnabled: boolean) => void;
  toggleDisabled?: boolean;
  onSelectDuty?: (role: RouteRole) => void;
  locale: UpstreamLocale;
  compact: boolean;
  colors: PluginTheme["colors"];
  t: TranslateFn;
}

function isRouteRoleId(id: string): id is RouteRole {
  return (ROUTE_ROLES as readonly string[]).includes(id);
}

function StageNode(props: {
  stage: SkillWorkflowStage;
  index: number;
  isLast: boolean;
  role: SkillWorkflowRole | undefined;
  locale: UpstreamLocale;
  colors: PluginTheme["colors"];
  t: TranslateFn;
  onSelectDuty?: (role: RouteRole) => void;
}) {
  const { stage, index, isLast, role, locale, colors, t, onSelectDuty } = props;
  const stageName = pickWorkflowText(stage.name, locale);
  const roleName = role ? pickWorkflowText(role.name, locale) : stage.role;
  const writable = Boolean(role?.writable);
  const canJump = Boolean(onSelectDuty && isRouteRoleId(stage.role));
  const cardBody = (
    <View
      style={{
        minWidth: 146,
        maxWidth: 220,
        paddingHorizontal: 10,
        paddingVertical: 8,
        borderRadius: 8,
        backgroundColor: colors.surface0,
        borderWidth: 1,
        borderColor: stage.humanStop
          ? colors.statusWarning
          : writable
            ? colors.accent
            : colors.border,
        gap: 4,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
        <Text style={{ fontSize: 11, fontWeight: "700", color: colors.foregroundMuted }}>
          {`${index + 1}. ${stageName}`}
        </Text>
        {stage.count ? <QuietTag text={`×${stage.count}`} tone="neutral" colors={colors} /> : null}
      </View>
      <Text style={{ fontSize: 12, fontWeight: "600", color: colors.foreground }} numberOfLines={1}>
        {role?.tag ? `${role.tag} ${roleName}` : roleName}
      </Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
        <QuietTag
          text={writable ? t("workflow.writableTag") : t("workflow.readOnlyTag")}
          tone={writable ? "accent" : "neutral"}
          colors={colors}
        />
        {stage.parallel ? <QuietTag text={t("workflow.parallelTag")} tone="neutral" colors={colors} /> : null}
        {stage.humanStop ? <QuietTag text={t("workflow.humanStopTag")} tone="warning" colors={colors} /> : null}
      </View>
    </View>
  );

  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      {canJump ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("workflow.jumpToDutyA11y", { role: roleName })}
          onPress={() => {
            if (isRouteRoleId(stage.role)) onSelectDuty?.(stage.role);
          }}
        >
          {cardBody}
        </Pressable>
      ) : (
        cardBody
      )}
      {!isLast ? <Icon name="ChevronRight" size={14} color={colors.foregroundMuted} /> : null}
    </View>
  );
}

function ModeSelector(props: {
  modes: readonly SkillWorkflowMode[];
  activeMode: SkillWorkflowMode;
  locale: UpstreamLocale;
  colors: PluginTheme["colors"];
  onSelectMode?: (modeId: string) => void;
}) {
  const { modes, activeMode, locale, colors, onSelectMode } = props;
  if (modes.length <= 1) return null;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {modes.map((mode) => {
        const selected = mode.id === activeMode.id;
        const label = pickWorkflowText(mode.name, locale);
        return (
          <Pressable
            key={mode.id}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ selected }}
            onPress={() => onSelectMode?.(mode.id)}
            style={{
              paddingHorizontal: 10,
              paddingVertical: 5,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: selected ? colors.accent : colors.border,
              backgroundColor: selected ? colors.surface2 : colors.surface0,
            }}
          >
            <Text
              style={{
                fontSize: 12,
                fontWeight: selected ? "600" : "400",
                color: selected ? colors.foreground : colors.foregroundMuted,
              }}
            >
              {label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Stateless visual diagram and read-only role cards for any skill declaring workflow.json (0 hooks). */
export function SkillWorkflowCard(props: SkillWorkflowCardProps) {
  const {
    skillName,
    workflow,
    skillEnabled,
    selectedModeId,
    onSelectMode,
    onToggleSkill,
    toggleDisabled,
    onSelectDuty,
    locale,
    compact,
    colors,
    t,
  } = props;
  const activeMode = workflow.modes.find((m) => m.id === selectedModeId) ?? workflow.modes[0];
  const rolesById = new Map(workflow.roles.map((r) => [r.id, r]));

  return (
    <View
      testID={`skill-workflow-card-${skillName}`}
      style={{
        borderRadius: 10,
        backgroundColor: colors.surface1,
        borderWidth: 1,
        borderColor: colors.border,
        padding: compact ? 12 : 16,
        gap: 12,
      }}
    >
      <View
        style={{
          flexDirection: compact ? "column" : "row",
          justifyContent: "space-between",
          alignItems: compact ? "flex-start" : "center",
          gap: 8,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          <Text style={{ fontSize: 15, fontWeight: "600", color: colors.foreground }}>{skillName}</Text>
          <QuietTag
            text={skillEnabled ? t("workflow.skillEnabledTag") : t("workflow.skillDisabledPreviewTag")}
            tone={skillEnabled ? "success" : "neutral"}
            colors={colors}
          />
        </View>
        {onToggleSkill ? (
          <CompactSwitch
            value={skillEnabled}
            caption={skillEnabled ? t("common.enabled") : t("common.disabled")}
            disabled={toggleDisabled}
            accessibilityLabel={t("personalAgents.toggleSkillA11y", { name: skillName })}
            onValueChange={onToggleSkill}
            colors={colors}
          />
        ) : null}
      </View>

      <ModeSelector
        modes={workflow.modes}
        activeMode={activeMode}
        locale={locale}
        colors={colors}
        onSelectMode={onSelectMode}
      />

      {activeMode.summary ? (
        <Text style={{ fontSize: 12, lineHeight: 18, color: colors.foregroundMuted }}>
          {pickWorkflowText(activeMode.summary, locale)}
        </Text>
      ) : null}

      <View style={{ gap: 6 }}>
        <Text style={{ fontSize: 12, fontWeight: "600", color: colors.foregroundMuted }}>
          {t("workflow.stagesTitle")}
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          {activeMode.stages.map((stage, idx) => (
            <StageNode
              key={`${activeMode.id}:${stage.id}:${idx}`}
              stage={stage}
              index={idx}
              isLast={idx === activeMode.stages.length - 1}
              role={rolesById.get(stage.role)}
              locale={locale}
              colors={colors}
              t={t}
              onSelectDuty={skillEnabled ? onSelectDuty : undefined}
            />
          ))}
        </View>
      </View>

      <View style={{ gap: 6 }}>
        <Text style={{ fontSize: 12, fontWeight: "600", color: colors.foregroundMuted }}>
          {t("workflow.rolesTitle")}
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {workflow.roles.map((role) => {
            const rName = pickWorkflowText(role.name, locale);
            const rSummary = pickWorkflowText(role.summary, locale);
            return (
              <View
                key={role.id}
                style={{
                  flexBasis: compact ? "100%" : "48%",
                  flexGrow: 1,
                  padding: 10,
                  borderRadius: 8,
                  backgroundColor: colors.surface0,
                  borderWidth: 1,
                  borderColor: colors.border,
                  gap: 4,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                  <Text style={{ fontSize: 13, fontWeight: "600", color: colors.foreground }}>
                    {role.tag ? `${role.tag} ${rName}` : rName}
                  </Text>
                  <QuietTag
                    text={role.writable ? t("workflow.writableTag") : t("workflow.readOnlyTag")}
                    tone={role.writable ? "accent" : "neutral"}
                    colors={colors}
                  />
                  <QuietTag text={t("workflow.skillDefinedTag")} tone="neutral" colors={colors} />
                </View>
                <Text style={{ fontSize: 12, lineHeight: 17, color: colors.foregroundMuted }}>
                  {rSummary}
                </Text>
              </View>
            );
          })}
        </View>
      </View>
    </View>
  );
}
