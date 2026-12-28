import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import {
  pickWorkflowText,
  type HubKitGetOutput,
  type KitItemOrigin,
  type SkillWorkflow,
  type SkillWorkflowMode,
  type SkillWorkflowRole,
} from "../shared/contracts.ts";
import { formatProviderLabel } from "../shared/remote-ops.ts";
import type { RouteRole } from "../shared/role-routes.ts";
import type { HostViewModel } from "./fleet-model.ts";
import type { TranslateFn } from "./i18n-resources.ts";
import type { UpstreamLocale } from "./i18n.ts";
import {
  isPersonalAgentProfile,
  type FleetCatalogAggregate,
  type KitProfile,
} from "./kit-model.ts";
import {
  WorkflowNodeInspector,
  isWorkflowRouteRole,
} from "./skill-workflow-inspector.tsx";
import {
  buildWorkflowConnectorSvg,
  computeWorkflowDagLayout,
  type WorkflowDagLayout,
  type WorkflowNodeBox,
} from "./skill-workflow-layout.ts";
import { CompactSwitch, QuietTag } from "./ui-primitives.tsx";
import type { HiddenUpstreamController, WorkflowNodeDraft } from "./use-hidden-upstream.ts";
import type { RoleReorderController } from "./use-role-reorder.ts";

export interface SkillWorkflowCardProps {
  skillName: string;
  workflow: SkillWorkflow;
  skillEnabled: boolean;
  skillOrigin?: KitItemOrigin;
  kit?: HubKitGetOutput | null;
  reorder?: RoleReorderController;
  fleetCatalog?: FleetCatalogAggregate;
  hostModels?: readonly HostViewModel[];
  writable?: boolean;
  busy?: boolean;
  syncableTargetsCount?: number;
  selectedModeId?: string;
  onSelectMode?: (modeId: string) => void;
  selectedStageId?: string;
  onSelectStage?: (stageId: string) => void;
  nodeDraft?: WorkflowNodeDraft;
  onOpenNodeDraft?: (modeId: string, stageId: string) => void;
  onPatchNodeDraft?: (patch: Partial<WorkflowNodeDraft>) => void;
  onCloseNodeDraft?: () => void;
  onSaveNodeDraft?: () => void;
  onResetWorkflow?: () => void;
  onOpenEditSkill?: () => void;
  onOpenEditRole?: (roleId: string) => void;
  onToggleSkill?: (nextEnabled: boolean) => void;
  toggleDisabled?: boolean;
  onSelectDuty?: (role: RouteRole) => void;
  canvasWidth?: number;
  locale: UpstreamLocale;
  compact: boolean;
  colors: PluginTheme["colors"];
  t: TranslateFn;
}

interface ResolvedPrimaryBadge {
  label: string;
  isPersonal: boolean;
  extraCount: number;
}

function resolveStageModelBadge(options: {
  roleId: string;
  kit?: HubKitGetOutput | null;
  reorder?: RoleReorderController;
  fleetCatalog?: FleetCatalogAggregate;
}): ResolvedPrimaryBadge | null {
  const { roleId, kit, reorder, fleetCatalog } = options;
  if (!isWorkflowRouteRole(roleId)) return null;
  const routes = reorder?.priority?.draft?.routes ?? kit?.roleRoutes;
  if (!routes) return null;
  const ids = routes.roles[roleId];
  if (!ids || ids.length === 0) return null;
  const profiles: readonly KitProfile[] =
    reorder?.priority?.effectiveProfiles ?? ((kit?.profiles ?? []) as readonly KitProfile[]);
  const primary = profiles.find((p) => p.id === ids[0]);
  const extraCount = Math.max(0, ids.length - 1);
  if (!primary) {
    return { label: ids[0], isPersonal: false, extraCount };
  }
  if (isPersonalAgentProfile(primary)) {
    return { label: `&${primary.name || primary.id}`, isPersonal: true, extraCount };
  }
  const details = fleetCatalog?.providerDetails;
  const meta =
    details && Object.hasOwn(details, primary.provider) ? details[primary.provider] : undefined;
  return {
    label: `${formatProviderLabel(primary.provider, meta?.label)} / ${primary.model}`,
    isPersonal: false,
    extraCount,
  };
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

function WorkflowStageNode(props: {
  box: WorkflowNodeBox;
  role: SkillWorkflowRole | undefined;
  badge: ResolvedPrimaryBadge | null;
  selected: boolean;
  locale: UpstreamLocale;
  colors: PluginTheme["colors"];
  t: TranslateFn;
  onPress: () => void;
}) {
  const { box, role, badge, selected, locale, colors, t, onPress } = props;
  const { stage } = box;
  const stageName = pickWorkflowText(stage.name, locale);
  const roleName = role ? pickWorkflowText(role.name, locale) : stage.role;
  const roleWritable = Boolean(role?.writable);
  const stripeColor = stage.humanStop
    ? colors.statusWarning
    : roleWritable
      ? colors.accent
      : colors.foregroundMuted;
  const portDotStyle = {
    position: "absolute",
    left: Math.round(box.width / 2) - 4,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: selected ? colors.accent : colors.surface1,
    borderWidth: 1.5,
    borderColor: selected ? colors.accent : colors.border,
  } as const;

  return (
    <Pressable
      testID={`workflow-stage-node-${stage.id}`}
      accessibilityRole="button"
      accessibilityLabel={`${box.orderIndex + 1}. ${stageName} (${roleName})`}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={{
        position: "absolute",
        left: box.x,
        top: box.y,
        width: box.width,
        height: box.height,
        borderRadius: 10,
        backgroundColor: selected ? colors.surface2 : colors.surface1,
        borderWidth: selected ? 1.8 : 1,
        borderColor: selected ? colors.accent : colors.border,
        paddingLeft: 12,
        paddingRight: 9,
        paddingVertical: 8,
        justifyContent: "space-between",
      }}
    >
      <View
        pointerEvents="none"
        style={{
          position: "absolute",
          left: 0,
          top: 8,
          bottom: 8,
          width: 3,
          borderRadius: 2,
          backgroundColor: stripeColor,
        }}
      />
      {box.hasIncoming ? <View pointerEvents="none" style={{ ...portDotStyle, top: -4 }} /> : null}
      {box.hasOutgoing ? <View pointerEvents="none" style={{ ...portDotStyle, bottom: -4 }} /> : null}

      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 4 }}>
        <Text
          numberOfLines={1}
          style={{
            flex: 1,
            fontSize: 12,
            fontWeight: "700",
            color: colors.foreground,
          }}
        >
          {`${box.orderIndex + 1}. ${stageName}`}
        </Text>
        {stage.count ? (
          <Text style={{ fontSize: 10, fontWeight: "700", color: colors.foregroundMuted }}>
            {`×${stage.count}`}
          </Text>
        ) : null}
      </View>

      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 4 }}>
        <Text
          numberOfLines={1}
          style={{ flex: 1, fontSize: 11, fontWeight: "500", color: colors.foregroundMuted }}
        >
          {role?.tag ? `${role.tag} ${roleName}` : roleName}
        </Text>
        <Text
          style={{
            fontSize: 10,
            fontWeight: "600",
            color: stage.humanStop
              ? colors.statusWarning
              : roleWritable
                ? colors.accent
                : colors.foregroundMuted,
          }}
        >
          {stage.humanStop
            ? t("workflow.humanStopTag")
            : roleWritable
              ? t("workflow.writableTag")
              : t("workflow.readOnlyTag")}
        </Text>
      </View>

      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 4,
          paddingHorizontal: 7,
          paddingVertical: 3,
          borderRadius: 6,
          backgroundColor: colors.surface0,
          borderWidth: 1,
          borderColor: selected ? colors.accent : colors.border,
        }}
      >
        <Text
          numberOfLines={1}
          style={{
            flex: 1,
            fontSize: 10.5,
            fontWeight: badge?.isPersonal ? "700" : "500",
            color: badge?.isPersonal ? colors.accent : colors.foreground,
          }}
        >
          {badge ? badge.label : t("workflow.skillDefinedTag")}
        </Text>
        {badge && badge.extraCount > 0 ? (
          <Text style={{ fontSize: 10, fontWeight: "600", color: colors.foregroundMuted }}>
            {`+${badge.extraCount}`}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

export function buildWorkflowStudioBindings(options: {
  skillName: string;
  workflow: SkillWorkflow;
  skillEnabled: boolean;
  locale: UpstreamLocale;
  hiddenRestore?: HiddenUpstreamController;
  reorder?: RoleReorderController;
  onOpenEditSkill?: (skillName: string) => void;
}) {
  const { skillName, workflow, skillEnabled, locale, hiddenRestore, reorder, onOpenEditSkill } = options;
  return {
    selectedModeId: hiddenRestore?.workflowModes?.[skillName],
    onSelectMode: hiddenRestore
      ? (modeId: string) => hiddenRestore.setWorkflowMode(skillName, modeId)
      : undefined,
    selectedStageId: hiddenRestore?.workflowStages?.[skillName],
    onSelectStage: hiddenRestore
      ? (stageId: string) => hiddenRestore.setWorkflowStage(skillName, stageId)
      : undefined,
    nodeDraft: hiddenRestore?.workflowNodeDrafts?.[skillName],
    onOpenNodeDraft: hiddenRestore
      ? (modeId: string, stageId: string) =>
          hiddenRestore.openWorkflowNodeDraft(skillName, workflow, modeId, stageId, locale)
      : undefined,
    onPatchNodeDraft: hiddenRestore
      ? (patch: Partial<WorkflowNodeDraft>) => hiddenRestore.patchWorkflowNodeDraft(skillName, patch)
      : undefined,
    onCloseNodeDraft: hiddenRestore
      ? () => hiddenRestore.closeWorkflowNodeDraft(skillName)
      : undefined,
    onSaveNodeDraft: hiddenRestore
      ? () => void hiddenRestore.saveWorkflowNodeDraft(skillName, workflow, skillEnabled, locale)
      : undefined,
    onResetWorkflow: hiddenRestore
      ? () => void hiddenRestore.resetWorkflowOverride(skillName, skillEnabled)
      : undefined,
    onOpenEditSkill: onOpenEditSkill ? () => onOpenEditSkill(skillName) : undefined,
    onSelectDuty: reorder?.priority
      ? (duty: RouteRole) => reorder.priority.selectRole(duty)
      : undefined,
  };
}

function WorkflowCardHeader(props: {
  skillName: string;
  skillEnabled: boolean;
  skillOrigin?: KitItemOrigin;
  onToggleSkill?: (nextEnabled: boolean) => void;
  toggleDisabled?: boolean;
  compact: boolean;
  colors: PluginTheme["colors"];
  t: TranslateFn;
}) {
  const {
    skillName,
    skillEnabled,
    skillOrigin,
    onToggleSkill,
    toggleDisabled,
    compact,
    colors,
    t,
  } = props;
  return (
    <View
      style={{
        flexDirection: compact ? "column" : "row",
        justifyContent: "space-between",
        alignItems: compact ? "flex-start" : "center",
        gap: 8,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        <Text style={{ fontSize: 15, fontWeight: "600", color: colors.foreground }}>
          {skillName}
        </Text>
        <QuietTag
          text={skillEnabled ? t("workflow.skillEnabledTag") : t("workflow.skillDisabledPreviewTag")}
          tone={skillEnabled ? "success" : "neutral"}
          colors={colors}
        />
        {skillOrigin === "override" ? (
          <QuietTag text={t("provenance.override")} tone="accent" colors={colors} />
        ) : null}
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
  );
}

function WorkflowDagCanvas(props: {
  skillName: string;
  activeMode: SkillWorkflowMode;
  activeStageId: string;
  layout: WorkflowDagLayout;
  connectorSvg: string;
  rolesById: ReadonlyMap<string, SkillWorkflowRole>;
  kit?: HubKitGetOutput | null;
  reorder?: RoleReorderController;
  fleetCatalog?: FleetCatalogAggregate;
  sideBySide: boolean;
  locale: UpstreamLocale;
  colors: PluginTheme["colors"];
  t: TranslateFn;
  onSelectStage?: (stageId: string) => void;
  onSelectDuty?: (role: RouteRole) => void;
}) {
  const {
    skillName,
    activeMode,
    activeStageId,
    layout,
    connectorSvg,
    rolesById,
    kit,
    reorder,
    fleetCatalog,
    sideBySide,
    locale,
    colors,
    t,
    onSelectStage,
    onSelectDuty,
  } = props;
  return (
    <View
      style={{
        flexShrink: 0,
        maxWidth: sideBySide ? "58%" : "100%",
        minWidth: 0,
        borderRadius: 10,
        backgroundColor: colors.surface0,
        borderWidth: 1,
        borderColor: colors.border,
        paddingVertical: 6,
        paddingHorizontal: 8,
      }}
    >
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{
          justifyContent: "center",
          alignItems: "flex-start",
        }}
      >
        <View
          testID={`workflow-dag-canvas-${skillName}`}
          style={{ position: "relative", width: layout.width, height: layout.height }}
        >
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              left: 0,
              top: 0,
              width: layout.width,
              height: layout.height,
              overflow: "hidden",
            }}
          >
            <Icon icon={{ svg: connectorSvg }} size={layout.svgSize} />
          </View>
          {layout.nodes.map((box) => (
            <WorkflowStageNode
              key={`${activeMode.id}:${box.stage.id}`}
              box={box}
              role={rolesById.get(box.stage.role)}
              badge={resolveStageModelBadge({
                roleId: box.stage.role,
                kit,
                reorder,
                fleetCatalog,
              })}
              selected={box.stage.id === activeStageId}
              locale={locale}
              colors={colors}
              t={t}
              onPress={() => {
                onSelectStage?.(box.stage.id);
                if (isWorkflowRouteRole(box.stage.role)) {
                  onSelectDuty?.(box.stage.role);
                }
              }}
            />
          ))}
        </View>
      </ScrollView>
    </View>
  );
}

/**
 * Stateless vertical Bézier flowchart + click-to-edit Node Studio for skills declaring workflow.json (0 hooks).
 */
export function SkillWorkflowCard(props: SkillWorkflowCardProps) {
  const {
    skillName,
    workflow,
    skillEnabled,
    skillOrigin,
    kit,
    reorder,
    fleetCatalog,
    hostModels,
    writable = false,
    busy = false,
    syncableTargetsCount = 0,
    selectedModeId,
    onSelectMode,
    selectedStageId,
    onSelectStage,
    nodeDraft,
    onOpenNodeDraft,
    onPatchNodeDraft,
    onCloseNodeDraft,
    onSaveNodeDraft,
    onResetWorkflow,
    onOpenEditSkill,
    onOpenEditRole,
    onToggleSkill,
    toggleDisabled,
    onSelectDuty,
    canvasWidth,
    locale,
    compact,
    colors,
    t,
  } = props;

  const preferredModeId = selectedModeId ?? workflow.defaultMode;
  const activeMode =
    workflow.modes.find((m) => m.id === preferredModeId) ?? workflow.modes[0];
  const activeStage =
    activeMode.stages.find((s) => s.id === selectedStageId) ?? activeMode.stages[0];
  const activeStageIndex = Math.max(
    0,
    activeMode.stages.findIndex((s) => s.id === activeStage.id),
  );
  const rolesById = new Map(workflow.roles.map((r) => [r.id, r]));

  const layout = computeWorkflowDagLayout(activeMode, compact);
  const connectorSvg = buildWorkflowConnectorSvg({
    layout,
    selectedStageId: activeStage.id,
    colors,
  });
  const sideBySide = !compact && (!canvasWidth || canvasWidth >= 860);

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
      <WorkflowCardHeader
        skillName={skillName}
        skillEnabled={skillEnabled}
        skillOrigin={skillOrigin}
        onToggleSkill={onToggleSkill}
        toggleDisabled={toggleDisabled}
        compact={compact}
        colors={colors}
        t={t}
      />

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

      <View
        style={{
          flexDirection: sideBySide ? "row" : "column",
          alignItems: sideBySide ? "flex-start" : "stretch",
          gap: 14,
        }}
      >
        <WorkflowDagCanvas
          skillName={skillName}
          activeMode={activeMode}
          activeStageId={activeStage.id}
          layout={layout}
          connectorSvg={connectorSvg}
          rolesById={rolesById}
          kit={kit}
          reorder={reorder}
          fleetCatalog={fleetCatalog}
          sideBySide={sideBySide}
          locale={locale}
          colors={colors}
          t={t}
          onSelectStage={onSelectStage}
          onSelectDuty={onSelectDuty}
        />

        <View style={sideBySide ? { flex: 1, minWidth: 320 } : { width: "100%" }}>
          <WorkflowNodeInspector
            skillName={skillName}
            skillEnabled={skillEnabled}
            skillOrigin={skillOrigin}
            mode={activeMode}
            stage={activeStage}
            stageNumber={activeStageIndex + 1}
            role={rolesById.get(activeStage.role)}
            kit={kit}
            reorder={reorder}
            fleetCatalog={fleetCatalog}
            hostModels={hostModels}
            writable={writable}
            busy={busy}
            syncableTargetsCount={syncableTargetsCount}
            nodeDraft={nodeDraft}
            onOpenNodeDraft={
              onOpenNodeDraft ? () => onOpenNodeDraft(activeMode.id, activeStage.id) : undefined
            }
            onPatchNodeDraft={onPatchNodeDraft}
            onCloseNodeDraft={onCloseNodeDraft}
            onSaveNodeDraft={onSaveNodeDraft}
            onResetWorkflow={onResetWorkflow}
            onOpenEditSkill={onOpenEditSkill}
            onOpenEditRole={onOpenEditRole}
            locale={locale}
            compact={compact}
            colors={colors}
            t={t}
          />
        </View>
      </View>
    </View>
  );
}
