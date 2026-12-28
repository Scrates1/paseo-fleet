import type { PluginTheme } from "@getpaseo/plugin";
import { TextInput } from "@getpaseo/plugin/client/ui";
import type React from "react";
import { Pressable, Text, View } from "react-native";
import {
  pickWorkflowText,
  type HubKitGetOutput,
  type KitItemOrigin,
  type SkillWorkflowMode,
  type SkillWorkflowRole,
  type SkillWorkflowStage,
} from "../shared/contracts.ts";
import { formatProviderLabel } from "../shared/remote-ops.ts";
import { ROUTE_ROLES, type RouteRole } from "../shared/role-routes.ts";
import type { HostViewModel } from "./fleet-model.ts";
import type { TranslateFn, UpstreamLocale } from "./i18n-resources.ts";
import {
  isPersonalAgentProfile,
  type FleetCatalogAggregate,
  type KitProfile,
} from "./kit-model.ts";
import { buildFleetProviderCatalog } from "./model-config-form.tsx";
import { RoleCandidateEditor } from "./role-candidate-editor.tsx";
import {
  countHostOverrides,
  isSelectableCandidate,
  profileRoleReferences,
  type InlineEditorState,
} from "./role-candidate-model.ts";
import { ActionButton, CompactSwitch, HairlineList, QuietTag } from "./ui-primitives.tsx";
import type { WorkflowNodeDraft } from "./use-hidden-upstream.ts";
import type { RoleReorderController } from "./use-role-reorder.ts";

export interface WorkflowNodeInspectorProps {
  skillName: string;
  skillEnabled: boolean;
  skillOrigin?: KitItemOrigin;
  mode: SkillWorkflowMode;
  stage: SkillWorkflowStage;
  stageNumber: number;
  role: SkillWorkflowRole | undefined;
  kit?: HubKitGetOutput | null;
  reorder?: RoleReorderController;
  fleetCatalog?: FleetCatalogAggregate;
  hostModels?: readonly HostViewModel[];
  writable: boolean;
  busy: boolean;
  syncableTargetsCount: number;
  nodeDraft?: WorkflowNodeDraft;
  onOpenNodeDraft?: () => void;
  onPatchNodeDraft?: (patch: Partial<WorkflowNodeDraft>) => void;
  onCloseNodeDraft?: () => void;
  onSaveNodeDraft?: () => void;
  onResetWorkflow?: () => void;
  onOpenEditSkill?: () => void;
  onOpenEditRole?: (roleId: string) => void;
  locale: UpstreamLocale;
  compact: boolean;
  colors: PluginTheme["colors"];
  t: TranslateFn;
}

export function isWorkflowRouteRole(id: string): id is RouteRole {
  return (ROUTE_ROLES as readonly string[]).includes(id);
}

function formatProfileHeadline(
  profile: KitProfile | undefined,
  fallbackId: string,
  fleetCatalog: FleetCatalogAggregate | undefined,
): string {
  if (!profile) return fallbackId;
  const details = fleetCatalog?.providerDetails;
  const providerMeta =
    details && Object.hasOwn(details, profile.provider) ? details[profile.provider] : undefined;
  const providerModel = `${formatProviderLabel(profile.provider, providerMeta?.label)} / ${profile.model}`;
  if (isPersonalAgentProfile(profile)) {
    return `&${profile.name || profile.id} · ${providerModel}`;
  }
  return profile.name && profile.name !== profile.id
    ? `${profile.name} · ${providerModel}`
    : providerModel;
}

function QuickBindPills(props: {
  dutyRole: RouteRole;
  primaryId: string | undefined;
  profiles: readonly KitProfile[];
  locked: boolean;
  reorder: RoleReorderController;
  colors: PluginTheme["colors"];
  t: TranslateFn;
}) {
  const { dutyRole, primaryId, profiles, locked, reorder, colors, t } = props;
  const selectable = profiles.filter(isSelectableCandidate);
  if (selectable.length === 0) return null;
  const sorted = [...selectable].sort((a, b) => {
    const pa = isPersonalAgentProfile(a) ? 0 : 1;
    const pb = isPersonalAgentProfile(b) ? 0 : 1;
    return pa - pb;
  });

  return (
    <View style={{ gap: 6 }}>
      <Text style={{ fontSize: 11, fontWeight: "600", color: colors.foregroundMuted }}>
        {t("workflow.quickBindTitle")}
      </Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {sorted.slice(0, 8).map((prof) => {
          const isPrimary = prof.id === primaryId;
          const personal = isPersonalAgentProfile(prof);
          const chipName = personal ? `&${prof.name || prof.id}` : prof.name || prof.id;
          return (
            <Pressable
              key={prof.id}
              accessibilityRole="button"
              accessibilityLabel={t("workflow.quickBindSetPrimary", { name: chipName })}
              accessibilityState={{ selected: isPrimary, disabled: locked || isPrimary }}
              disabled={locked || isPrimary}
              onPress={() =>
                reorder.priority.change({ type: "setPrimary", id: prof.id, role: dutyRole })
              }
              style={{
                paddingHorizontal: 9,
                paddingVertical: 4,
                borderRadius: 999,
                borderWidth: 1,
                borderColor: isPrimary ? colors.accent : colors.border,
                backgroundColor: isPrimary ? colors.surface2 : colors.surface0,
                opacity: locked && !isPrimary ? 0.55 : 1,
              }}
            >
              <Text
                numberOfLines={1}
                style={{
                  fontSize: 11,
                  fontWeight: isPrimary || personal ? "600" : "500",
                  color: isPrimary
                    ? colors.accent
                    : personal
                      ? colors.foreground
                      : colors.foregroundMuted,
                }}
              >
                {isPrimary ? `#1 ${chipName}` : chipName}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function InspectorCandidateRow(props: {
  dutyRole: RouteRole;
  id: string;
  idx: number;
  totalCount: number;
  profile: KitProfile | undefined;
  fleetCatalog: FleetCatalogAggregate;
  locked: boolean;
  busy: boolean;
  reorder: RoleReorderController;
  onOpenEditRole?: (roleId: string) => void;
  editorCard: React.ReactElement | null;
  colors: PluginTheme["colors"];
  t: TranslateFn;
}) {
  const {
    dutyRole,
    id,
    idx,
    totalCount,
    profile,
    fleetCatalog,
    locked,
    busy,
    reorder,
    onOpenEditRole,
    editorCard,
    colors,
    t,
  } = props;
  const priority = reorder.priority;
  const headline = formatProfileHeadline(profile, id, fleetCatalog);
  const invalidCandidate = !profile || !isSelectableCandidate(profile);
  return (
    <View
      style={{
        padding: 10,
        gap: 6,
        borderTopWidth: idx > 0 ? 1 : 0,
        borderColor: colors.border,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <QuietTag
          text={idx === 0 ? t("routing.rankPrimary") : t("routing.rankFallback", { rank: idx + 1 })}
          tone={invalidCandidate ? "danger" : idx === 0 ? "accent" : "outlined"}
          colors={colors}
        />
        <Text
          numberOfLines={1}
          style={{ flex: 1, fontSize: 12, fontWeight: "600", color: colors.foreground }}
        >
          {headline}
        </Text>
      </View>
      {invalidCandidate ? (
        <Text style={{ fontSize: 11, color: colors.statusDanger }}>
          {t("routing.missingWithId", { id })}
        </Text>
      ) : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
        <ActionButton
          label="↑"
          testActionLabel={t("roles.moveUp", { id })}
          size="sm"
          disabled={locked || idx === 0}
          onPress={() => priority.change({ type: "move", id, delta: -1, role: dutyRole })}
          colors={colors}
        />
        <ActionButton
          label="↓"
          testActionLabel={t("roles.moveDown", { id })}
          size="sm"
          disabled={locked || idx >= totalCount - 1}
          onPress={() => priority.change({ type: "move", id, delta: 1, role: dutyRole })}
          colors={colors}
        />
        <ActionButton
          label={t("routing.changeModelBtn")}
          testActionLabel={t("routing.changeModelA11y", { rank: idx + 1 })}
          size="sm"
          variant="ghost"
          disabled={locked}
          onPress={() => priority.startEdit(idx, dutyRole)}
          colors={colors}
        />
        {onOpenEditRole && profile && !priority.hasDraftChanges ? (
          <ActionButton
            label={t("common.edit")}
            testActionLabel={t("routing.edit", { id })}
            size="sm"
            variant="ghost"
            disabled={busy}
            onPress={() => onOpenEditRole(id)}
            colors={colors}
          />
        ) : null}
        <ActionButton
          label={t("common.remove")}
          testActionLabel={t("routing.remove", { id })}
          size="sm"
          variant="ghost"
          tone="danger"
          disabled={locked || totalCount <= 1}
          onPress={() => priority.change({ type: "remove", id, role: dutyRole })}
          colors={colors}
        />
      </View>
      {editorCard}
    </View>
  );
}

function InspectorSaveRoutesBar(props: {
  reorder: RoleReorderController;
  busy: boolean;
  syncableTargetsCount: number;
  colors: PluginTheme["colors"];
  t: TranslateFn;
}) {
  const { reorder, busy, syncableTargetsCount, colors, t } = props;
  const priority = reorder.priority;
  if (!priority.hasDraftChanges) return null;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}>
      <ActionButton
        label={t("common.cancel")}
        size="sm"
        disabled={busy}
        onPress={() => reorder.cancel(true)}
        colors={colors}
      />
      {syncableTargetsCount > 0 ? (
        <ActionButton
          label={t("workflow.saveRoutesBtn")}
          size="sm"
          variant="secondary"
          disabled={!priority.canSave || busy}
          onPress={() => void reorder.save(false)}
          colors={colors}
        />
      ) : null}
      <ActionButton
        label={
          syncableTargetsCount > 0
            ? t("workflow.saveRoutesAndSyncBtn", { count: syncableTargetsCount })
            : t("workflow.saveRoutesBtn")
        }
        size="sm"
        variant="primary"
        disabled={!priority.canSave || busy}
        onPress={() => void reorder.save(syncableTargetsCount > 0)}
        colors={colors}
      />
    </View>
  );
}

function buildCandidateEditorNotices(options: {
  t: TranslateFn;
  kit: HubKitGetOutput;
  editor: InlineEditorState;
  profile?: KitProfile;
  refRoles: readonly RouteRole[];
  roleLabel: string;
  hostModels: readonly HostViewModel[];
}): string[] {
  const { t, kit, editor, profile, refRoles, roleLabel, hostModels } = options;
  if (editor.mode !== "edit" || !profile) return [];
  if (refRoles.length > 1) {
    const others = refRoles.filter((r) => r !== editor.role).map((r) => t(`routing.${r}`));
    return [
      t("routing.sharedForkNotice", {
        count: refRoles.length - 1,
        roles: others.join(t("common.listSeparator")),
        currentRole: roleLabel,
      }),
    ];
  }
  const overrides = countHostOverrides(profile.id, hostModels);
  if (overrides === 0) return [];
  const same =
    editor.form.provider.trim().toLowerCase() === profile.provider.trim().toLowerCase() &&
    editor.form.model.trim() === profile.model.trim();
  const untouchedUpstream = Boolean(kit.extends || kit.upstream) && kit.profileOrigins?.[profile.id] === "upstream";
  return [
    same && isSelectableCandidate(profile) && !untouchedUpstream
      ? t("routing.exclusiveKeepOverrides", { count: overrides })
      : t("routing.rebindOverridesNotice", { count: overrides }),
  ];
}

function CandidateQuickList(props: {
  dutyRole: RouteRole;
  roleDisplayName: string;
  kit: HubKitGetOutput;
  reorder: RoleReorderController;
  fleetCatalog: FleetCatalogAggregate;
  hostModels: readonly HostViewModel[];
  sharedStageCount: number;
  writable: boolean;
  busy: boolean;
  syncableTargetsCount: number;
  onOpenEditRole?: (roleId: string) => void;
  compact: boolean;
  colors: PluginTheme["colors"];
  t: TranslateFn;
}) {
  const {
    dutyRole,
    roleDisplayName,
    kit,
    reorder,
    fleetCatalog,
    hostModels,
    sharedStageCount,
    writable,
    busy,
    syncableTargetsCount,
    onOpenEditRole,
    compact,
    colors,
    t,
  } = props;
  const priority = reorder.priority;
  const routes = priority.draft?.routes ?? kit.roleRoutes;
  if (!routes) return null;
  const ids = routes.roles[dutyRole];
  const byId = new Map(priority.effectiveProfiles.map((p) => [p.id, p]));
  const refs = profileRoleReferences(routes);
  const roleLabel = roleDisplayName.trim() || t(`routing.${dutyRole}`);
  const locked = !priority.canEdit || Boolean(priority.draft?.discarding) || busy || !writable;
  const editor = priority.inlineEditor?.role === dutyRole ? priority.inlineEditor : null;
  const catalog = buildFleetProviderCatalog(fleetCatalog, t);
  const reuseOptions = priority.effectiveProfiles
    .filter((p) => isSelectableCandidate(p) && !ids.includes(p.id))
    .map((p) => ({
      value: p.id,
      label: p.name && p.name !== p.id ? `${p.name} · ${p.id}` : p.id,
      sublabel: [p.model, p.modeId || t("common.default")].join(" · "),
    }));
  const targetProfile =
    editor && editor.mode === "edit" && editor.targetIndex !== null
      ? byId.get(ids[editor.targetIndex])
      : undefined;
  const editorCard = editor ? (
    <RoleCandidateEditor
      t={t}
      colors={colors}
      compact={compact}
      editor={editor}
      editorKey={
        editor.mode === "add"
          ? `wf-add:${dutyRole}`
          : `wf-edit:${dutyRole}:${editor.targetId ?? editor.targetIndex}`
      }
      roleLabel={roleLabel}
      rank={editor.mode === "add" ? ids.length + 1 : (editor.targetIndex ?? 0) + 1}
      catalog={catalog}
      fleetCatalog={fleetCatalog}
      reuseOptions={reuseOptions}
      notices={buildCandidateEditorNotices({
        t,
        kit,
        editor,
        profile: targetProfile,
        refRoles: targetProfile ? (refs.get(targetProfile.id) ?? []) : [],
        roleLabel,
        hostModels,
      })}
      disabled={locked}
      onChangeForm={priority.setInlineForm}
      onToggleReuse={priority.toggleInlineReuse}
      onSelectReuse={(id) => priority.change({ type: "add", id, role: dutyRole })}
      onCancel={priority.cancelInline}
      onConfirm={priority.confirmInline}
    />
  ) : null;

  return (
    <View
      testID="workflow-inspector-candidates"
      style={{
        paddingTop: 10,
        borderTopWidth: 1,
        borderTopColor: colors.border,
        gap: 10,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <Text style={{ fontSize: 12, fontWeight: "600", color: colors.foreground }}>
          {t("workflow.candidatesTitle", { role: roleLabel })}
        </Text>
        <ActionButton
          label={t("workflow.addCandidateBtn")}
          variant="secondary"
          size="sm"
          disabled={locked || ids.length >= 50}
          onPress={() => priority.startAdd(dutyRole)}
          colors={colors}
        />
      </View>

      {sharedStageCount > 1 ? (
        <Text style={{ fontSize: 11, lineHeight: 16, color: colors.foregroundMuted }}>
          {t("workflow.sharedDutyHint", { role: roleLabel, count: sharedStageCount })}
        </Text>
      ) : null}

      <QuickBindPills
        dutyRole={dutyRole}
        primaryId={ids[0]}
        profiles={priority.effectiveProfiles}
        locked={locked}
        reorder={reorder}
        colors={colors}
        t={t}
      />

      {editor && editor.mode === "add" ? editorCard : null}

      <HairlineList colors={colors}>
        {ids.map((id, idx) => (
          <InspectorCandidateRow
            key={id}
            dutyRole={dutyRole}
            id={id}
            idx={idx}
            totalCount={ids.length}
            profile={byId.get(id)}
            fleetCatalog={fleetCatalog}
            locked={locked}
            busy={busy}
            reorder={reorder}
            onOpenEditRole={onOpenEditRole}
            editorCard={
              editor && editor.mode === "edit" && editor.targetIndex === idx ? editorCard : null
            }
            colors={colors}
            t={t}
          />
        ))}
      </HairlineList>

      <InspectorSaveRoutesBar
        reorder={reorder}
        busy={busy}
        syncableTargetsCount={syncableTargetsCount}
        colors={colors}
        t={t}
      />
    </View>
  );
}

function NodePropertiesEditor(props: {
  stage: SkillWorkflowStage;
  role: SkillWorkflowRole | undefined;
  skillOrigin?: KitItemOrigin;
  writable: boolean;
  busy: boolean;
  nodeDraft?: WorkflowNodeDraft;
  isEditingThisStage: boolean;
  onOpenNodeDraft?: () => void;
  onPatchNodeDraft?: (patch: Partial<WorkflowNodeDraft>) => void;
  onCloseNodeDraft?: () => void;
  onSaveNodeDraft?: () => void;
  onResetWorkflow?: () => void;
  onOpenEditSkill?: () => void;
  locale: UpstreamLocale;
  colors: PluginTheme["colors"];
  t: TranslateFn;
}) {
  const {
    stage,
    role,
    skillOrigin,
    writable,
    busy,
    nodeDraft,
    isEditingThisStage,
    onOpenNodeDraft,
    onPatchNodeDraft,
    onCloseNodeDraft,
    onSaveNodeDraft,
    onResetWorkflow,
    onOpenEditSkill,
    locale,
    colors,
    t,
  } = props;
  const effectiveSummary = stage.summary
    ? pickWorkflowText(stage.summary, locale)
    : role
      ? pickWorkflowText(role.summary, locale)
      : "";

  const inputStyle = {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 7,
    backgroundColor: colors.surface0,
    color: colors.foreground,
    paddingHorizontal: 10,
    paddingVertical: 7,
    fontSize: 12,
  } as const;

  return (
    <View
      testID="workflow-inspector-node-props"
      style={{
        paddingTop: 10,
        borderTopWidth: 1,
        borderTopColor: colors.border,
        gap: 8,
      }}
    >
      <Text style={{ fontSize: 12, fontWeight: "600", color: colors.foreground }}>
        {t("workflow.nodePropsTitle")}
      </Text>

      {isEditingThisStage && nodeDraft ? (
        <View style={{ gap: 8 }}>
          <View style={{ gap: 4 }}>
            <Text style={{ fontSize: 11, fontWeight: "600", color: colors.foregroundMuted }}>
              {t("workflow.nodeNameLabel")}
            </Text>
            <TextInput
              accessibilityLabel={t("workflow.nodeNameLabel")}
              value={nodeDraft.name}
              editable={!busy}
              onChangeText={(text) => onPatchNodeDraft?.({ name: text })}
              style={inputStyle}
            />
          </View>
          <View style={{ gap: 4 }}>
            <Text style={{ fontSize: 11, fontWeight: "600", color: colors.foregroundMuted }}>
              {t("workflow.nodeSummaryLabel")}
            </Text>
            <TextInput
              accessibilityLabel={t("workflow.nodeSummaryLabel")}
              value={nodeDraft.summary}
              editable={!busy}
              multiline
              onChangeText={(text) => onPatchNodeDraft?.({ summary: text })}
              style={{ ...inputStyle, minHeight: 58, textAlignVertical: "top" }}
            />
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
            <View style={{ flex: 1, minWidth: 110, gap: 4 }}>
              <Text style={{ fontSize: 11, fontWeight: "600", color: colors.foregroundMuted }}>
                {t("workflow.nodeCountLabel")}
              </Text>
              <TextInput
                accessibilityLabel={t("workflow.nodeCountLabel")}
                value={nodeDraft.count}
                editable={!busy}
                placeholder="1"
                placeholderTextColor={colors.foregroundMuted}
                onChangeText={(text) => onPatchNodeDraft?.({ count: text })}
                style={inputStyle}
              />
            </View>
            <CompactSwitch
              value={nodeDraft.writable}
              caption={t("workflow.writableTag")}
              disabled={busy}
              accessibilityLabel={t("workflow.writableTag")}
              onValueChange={(next) => onPatchNodeDraft?.({ writable: next })}
              colors={colors}
            />
            <CompactSwitch
              value={nodeDraft.humanStop}
              caption={t("workflow.humanStopTag")}
              disabled={busy}
              accessibilityLabel={t("workflow.humanStopTag")}
              onValueChange={(next) => onPatchNodeDraft?.({ humanStop: next })}
              colors={colors}
            />
          </View>
          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
            <ActionButton
              label={t("common.cancel")}
              size="sm"
              disabled={busy}
              onPress={() => onCloseNodeDraft?.()}
              colors={colors}
            />
            <ActionButton
              label={t("workflow.saveNodeBtn")}
              size="sm"
              variant="primary"
              disabled={busy || !nodeDraft.name.trim()}
              onPress={() => onSaveNodeDraft?.()}
              colors={colors}
            />
          </View>
        </View>
      ) : (
        <>
          {effectiveSummary ? (
            <Text style={{ fontSize: 12, lineHeight: 18, color: colors.foregroundMuted }}>
              {effectiveSummary}
            </Text>
          ) : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            {writable && onOpenNodeDraft ? (
              <ActionButton
                label={t("workflow.editNodeBtn")}
                size="sm"
                variant="secondary"
                disabled={busy}
                onPress={onOpenNodeDraft}
                colors={colors}
              />
            ) : null}
            {onOpenEditSkill ? (
              <ActionButton
                label={t("workflow.editSkillMdBtn")}
                size="sm"
                variant="ghost"
                disabled={busy}
                onPress={onOpenEditSkill}
                colors={colors}
              />
            ) : null}
            {writable && skillOrigin === "override" && onResetWorkflow ? (
              <ActionButton
                label={t("workflow.resetFlowBtn")}
                size="sm"
                variant="ghost"
                disabled={busy}
                onPress={onResetWorkflow}
                colors={colors}
              />
            ) : null}
          </View>
        </>
      )}
    </View>
  );
}

/** Stateless click-to-edit Node Inspector panel (0 React hooks). */
export function WorkflowNodeInspector(props: WorkflowNodeInspectorProps) {
  const {
    skillEnabled,
    skillOrigin,
    mode,
    stage,
    stageNumber,
    role,
    kit,
    reorder,
    fleetCatalog,
    hostModels = [],
    writable,
    busy,
    syncableTargetsCount,
    nodeDraft,
    onOpenNodeDraft,
    onPatchNodeDraft,
    onCloseNodeDraft,
    onSaveNodeDraft,
    onResetWorkflow,
    onOpenEditSkill,
    onOpenEditRole,
    locale,
    compact,
    colors,
    t,
  } = props;

  const stageName = pickWorkflowText(stage.name, locale);
  const roleName = role ? pickWorkflowText(role.name, locale) : stage.role;
  const roleWritable = Boolean(role?.writable);
  const sharedStageCount = mode.stages.filter((s) => s.role === stage.role).length;
  const isEditingThisStage = Boolean(
    nodeDraft && nodeDraft.modeId === mode.id && nodeDraft.stageId === stage.id,
  );

  return (
    <View
      testID="workflow-node-inspector"
      style={{
        padding: compact ? 12 : 14,
        borderRadius: 10,
        backgroundColor: colors.surface1,
        borderWidth: 1,
        borderColor: colors.border,
        gap: 10,
      }}
    >
      <View style={{ gap: 6 }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
          <Text style={{ fontSize: 11, fontWeight: "700", color: colors.accent }}>
            {t("workflow.inspectorTitle")}
          </Text>
          {stage.count ? <QuietTag text={`×${stage.count}`} tone="neutral" colors={colors} /> : null}
        </View>
        <Text style={{ fontSize: 15, fontWeight: "600", color: colors.foreground }}>
          {`${stageNumber}. ${stageName}`}
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
          <QuietTag
            text={role?.tag ? `${role.tag} ${roleName}` : roleName}
            tone="outlined"
            colors={colors}
          />
          <QuietTag
            text={roleWritable ? t("workflow.writableTag") : t("workflow.readOnlyTag")}
            tone={roleWritable ? "accent" : "neutral"}
            colors={colors}
          />
          {stage.parallel ? <QuietTag text={t("workflow.parallelTag")} tone="neutral" colors={colors} /> : null}
          {stage.humanStop ? <QuietTag text={t("workflow.humanStopTag")} tone="warning" colors={colors} /> : null}
        </View>
        {!skillEnabled ? (
          <Text style={{ fontSize: 11, lineHeight: 16, color: colors.foregroundMuted }}>
            {t("workflow.disabledEditableHint")}
          </Text>
        ) : null}
      </View>

      {skillEnabled && kit?.roleRoutes && reorder && fleetCatalog && isWorkflowRouteRole(stage.role) ? (
        <CandidateQuickList
          dutyRole={stage.role}
          roleDisplayName={roleName}
          kit={kit}
          reorder={reorder}
          fleetCatalog={fleetCatalog}
          hostModels={hostModels}
          sharedStageCount={sharedStageCount}
          writable={writable}
          busy={busy}
          syncableTargetsCount={syncableTargetsCount}
          onOpenEditRole={onOpenEditRole}
          compact={compact}
          colors={colors}
          t={t}
        />
      ) : null}

      <NodePropertiesEditor
        stage={stage}
        role={role}
        skillOrigin={skillOrigin}
        writable={writable}
        busy={busy}
        nodeDraft={nodeDraft}
        isEditingThisStage={isEditingThisStage}
        onOpenNodeDraft={onOpenNodeDraft}
        onPatchNodeDraft={onPatchNodeDraft}
        onCloseNodeDraft={onCloseNodeDraft}
        onSaveNodeDraft={onSaveNodeDraft}
        onResetWorkflow={onResetWorkflow}
        onOpenEditSkill={onOpenEditSkill}
        locale={locale}
        colors={colors}
        t={t}
      />
    </View>
  );
}
