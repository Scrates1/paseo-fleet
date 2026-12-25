import React from "react";
import { Pressable, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import type { HubKitGetOutput } from "../shared/contracts.ts";
import { formatProviderLabel } from "../shared/remote-ops.ts";
import { ROUTE_ROLES, type RoleRoutes, type RouteRole } from "../shared/role-routes.ts";
import type { HostViewModel } from "./fleet-model.ts";
import type { TranslateFn } from "./i18n-resources.ts";
import {
  computeRoleFleetSummary,
  type FleetCatalogAggregate,
  type KitProfile,
} from "./kit-model.ts";
import { buildFleetProviderCatalog } from "./model-config-form.tsx";
import { RoleCandidateEditor } from "./role-candidate-editor.tsx";
import {
  arraysEqual,
  countHostOverrides,
  isSelectableCandidate,
  profileRoleReferences,
  type InlineEditorState,
} from "./role-candidate-model.ts";
import { RolePoolSection } from "./role-pool-section.tsx";
import type { HiddenUpstreamController } from "./use-hidden-upstream.ts";
import type { RoleReorderController } from "./use-role-reorder.ts";
import { ActionButton, HairlineList, InlineBanner, QuietTag, StatusIndicator, provenanceTagForOrigin } from "./ui-primitives.tsx";

export interface RolePrioritiesProps {
  t: TranslateFn;
  colors: PluginTheme["colors"];
  compact: boolean;
  canvasWidth?: number;
  kit: HubKitGetOutput;
  reorder: RoleReorderController;
  profiles: readonly KitProfile[];
  fleetCatalog: FleetCatalogAggregate;
  hostModels: readonly HostViewModel[];
  hiddenRestore?: HiddenUpstreamController;
  writable: boolean;
  syncableTargetsCount: number;
  onOpenEditRole: (id: string) => void;
  onOpenCreateRole: () => void;
}

type WorkbenchProps = RolePrioritiesProps & {
  routes: RoleRoutes;
  effectiveProfiles: readonly KitProfile[];
  hiddenRestoreBusy: boolean;
};

function providerMetaOf(catalog: FleetCatalogAggregate, provider: string) {
  const details = catalog.providerDetails;
  if (!details || !Object.hasOwn(details, provider)) return undefined;
  return details[provider];
}

function WorkbenchHeader({ t, colors, kit, reorder, syncableTargetsCount, hiddenRestoreBusy }: WorkbenchProps) {
  const priority = reorder.priority;
  const dirty = priority.hasDraftChanges;
  const overridden = Boolean(priority.draft?.overridden ?? kit.roleRoutesOverridden);
  return (
    <View style={{ gap: 10 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <Text accessibilityRole="header" style={{ fontSize: 20, fontWeight: "600", color: colors.foreground }}>
          {t("roles.title")}
        </Text>
        <QuietTag text={t(overridden || dirty ? "routing.custom" : "routing.defaults")} colors={colors} />
        {dirty && <QuietTag text={t("common.unsavedChanges")} tone="warning" colors={colors} />}
        <View style={{ flexGrow: 1 }} />
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          {dirty && (
            <ActionButton
              label={t("common.cancel")}
              disabled={Boolean(priority.draft?.discarding)}
              onPress={() => priority.change({ type: "discard" })}
              colors={colors}
            />
          )}
          {syncableTargetsCount > 0 && (
            <ActionButton
              label={t("roleEdit.saveOnly")}
              disabled={!priority.canSave || hiddenRestoreBusy}
              onPress={() => void reorder.save(false)}
              colors={colors}
            />
          )}
          <ActionButton
            label={syncableTargetsCount > 0 ? t("roleEdit.saveAndSync", { count: syncableTargetsCount }) : t("common.save")}
            variant="primary"
            disabled={!priority.canSave || hiddenRestoreBusy}
            onPress={() => void reorder.save(syncableTargetsCount > 0)}
            colors={colors}
          />
        </View>
      </View>
      <Text style={{ fontSize: 13, lineHeight: 19, color: colors.foregroundMuted }}>{t("routing.hint")}</Text>
      {priority.draft?.discarding && (
        <InlineBanner
          tone="warning"
          message={t("routing.discard")}
          colors={colors}
          actions={
            <>
              <ActionButton label={t("common.keepEditing")} colors={colors} onPress={() => priority.change({ type: "discard" })} />
              <ActionButton label={t("common.discardAndBack")} colors={colors} tone="danger" onPress={() => reorder.cancel()} />
            </>
          }
        />
      )}
      {priority.invalid && <InlineBanner tone="danger" message={t("routing.invalid")} colors={colors} />}
    </View>
  );
}

function DutyNav(props: WorkbenchProps & { stacked: boolean }) {
  const { t, colors, reorder, routes, effectiveProfiles, hiddenRestoreBusy, stacked } = props;
  const priority = reorder.priority;
  const eligible = new Set(effectiveProfiles.filter(isSelectableCandidate).map((profile) => profile.id));
  const byId = new Map(effectiveProfiles.map((profile) => [profile.id, profile]));
  return (
    <View
      testID="role-duty-grid"
      style={{
        flexDirection: stacked ? "row" : "column",
        flexWrap: stacked ? "wrap" : "nowrap",
        gap: 6,
        width: stacked ? "100%" : 220,
      }}
    >
      {ROUTE_ROLES.map((role) => {
        const ids = routes.roles[role];
        const selected = role === priority.selectedRole;
        const label = t(`routing.${role}`);
        const warning = ids.some((id) => !eligible.has(id));
        const changed = Boolean(
          props.reorder.priority.draft &&
            (!arraysEqual(ids, props.reorder.priority.draft.original.roles[role]) ||
              ids.some((id) => Object.hasOwn(props.reorder.priority.draft?.stagedProfiles ?? {}, id))),
        );
        const primary = byId.get(ids[0]);
        const subtitle = primary
          ? `${formatProviderLabel(primary.provider, providerMetaOf(props.fleetCatalog, primary.provider)?.label)} / ${primary.model}`
          : t("routing.noCandidatesShort");
        return (
          <Pressable
            key={role}
            accessibilityRole="button"
            accessibilityLabel={[label, t("routing.candidates", { count: ids.length }), warning ? t("routing.missing") : ""].filter(Boolean).join(" · ")}
            accessibilityState={{ selected, disabled: Boolean(priority.draft?.discarding) || hiddenRestoreBusy }}
            disabled={Boolean(priority.draft?.discarding) || hiddenRestoreBusy}
            onPress={() => priority.selectRole(role)}
            style={{
              flexBasis: stacked ? "31%" : undefined,
              flexGrow: stacked ? 1 : 0,
              gap: 3,
              minHeight: stacked ? 44 : 52,
              borderWidth: 1,
              borderRadius: 8,
              paddingHorizontal: 10,
              paddingVertical: 7,
              borderColor: selected ? colors.accent : colors.border,
              backgroundColor: selected ? colors.surface2 : colors.surface1,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
              <Text style={{ flexShrink: 1, color: colors.foreground, fontSize: 13, fontWeight: selected ? "600" : "400" }}>
                {changed ? `● ${label}` : label}
              </Text>
              <QuietTag text={warning ? "!" : String(ids.length)} tone={warning ? "danger" : selected ? "accent" : "neutral"} colors={colors} />
            </View>
            {!stacked && (
              <Text numberOfLines={1} style={{ fontSize: 11, color: colors.foregroundMuted }}>
                {subtitle}
              </Text>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}

function editorNotices(options: {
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
    const others = refRoles.filter((role) => role !== editor.role).map((role) => t(`routing.${role}`));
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
  const hasUpstream = Boolean(kit.extends || kit.upstream);
  const untouchedUpstream = hasUpstream && kit.profileOrigins?.[profile.id] === "upstream";
  const inPlace = same && isSelectableCandidate(profile) && !untouchedUpstream;
  return [
    inPlace
      ? t("routing.exclusiveKeepOverrides", { count: overrides })
      : t("routing.rebindOverridesNotice", { count: overrides }),
  ];
}

interface CandidateRowProps {
  t: TranslateFn;
  colors: PluginTheme["colors"];
  compact: boolean;
  kit: HubKitGetOutput;
  reorder: RoleReorderController;
  fleetCatalog: FleetCatalogAggregate;
  hostModels: readonly HostViewModel[];
  role: RouteRole;
  roleLabel: string;
  index: number;
  id: string;
  profile?: KitProfile;
  refRoles: readonly RouteRole[];
  isHiddenUpstream: boolean;
  isStaged: boolean;
  isFreshStaged: boolean;
  readonlyTrial: boolean;
  locked: boolean;
  hiddenRestoreBusy: boolean;
  onOpenEditRole: (id: string) => void;
  editorCard?: React.ReactElement | null;
}

function CandidateRow(props: CandidateRowProps) {
  const { t, colors, compact, kit, reorder, profile, id, index, refRoles } = props;
  const priority = reorder.priority;
  const draft = priority.draft;
  const rank = index + 1;
  const count = priority.activeRoutes?.roles[props.role].length ?? 0;
  const missing = !profile || !isSelectableCandidate(profile);
  const size = compact ? "md" : "sm";
  const title = profile
    ? `${formatProviderLabel(profile.provider, providerMetaOf(props.fleetCatalog, profile.provider)?.label)} / ${profile.model}`
    : id;
  const summary = profile ? computeRoleFleetSummary(profile, props.hostModels, t) : null;
  const provenance = provenanceTagForOrigin(kit.profileOrigins?.[id], Boolean(kit.extends || kit.upstream), t);
  const detailDisabled =
    !profile ||
    props.isFreshStaged ||
    Boolean(reorder.dirty) ||
    Boolean(draft?.discarding) ||
    Boolean(reorder.publish?.isActive) ||
    props.hiddenRestoreBusy;
  return (
    <View style={{ padding: 12, gap: 8, borderTopWidth: index ? 1 : 0, borderColor: colors.border }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 10 }}>
        <QuietTag text={index === 0 ? t("routing.rankPrimary") : t("routing.rankFallback", { rank })} tone={index === 0 ? "accent" : "outlined"} colors={colors} />
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text style={{ fontSize: 14, fontWeight: "600", lineHeight: 20, color: colors.foreground }}>{title}</Text>
          {profile && (
            <>
              <Text selectable style={{ fontSize: 12, color: colors.foregroundMuted }}>{profile.model}</Text>
              <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>
                {t("routing.settings", { mode: profile.modeId || t("common.default"), level: profile.thinkingOptionId || t("common.default") })}
              </Text>
            </>
          )}
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
            {provenance && <QuietTag text={provenance.text} tone={provenance.tone} colors={colors} />}
            {props.isFreshStaged && <QuietTag text={t("routing.stagedNewTag")} tone="accent" colors={colors} />}
            {refRoles.length > 1 && <QuietTag text={t("routing.sharedAcross", { count: refRoles.length })} colors={colors} />}
          </View>
          {summary && (
            <StatusIndicator text={summary.summaryText} tone={summary.tone} quietText={summary.tone === "success" || summary.tone === "neutral"} colors={colors} />
          )}
          {missing && (
            <Text style={{ color: colors.statusDanger, fontSize: 12 }}>{t("routing.missingWithId", { id })}</Text>
          )}
          {missing && props.isHiddenUpstream && (
            <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{t("routing.missingHiddenHint")}</Text>
          )}
        </View>
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
        <ActionButton label="↑" testActionLabel={t("roles.moveUp", { id })} size={size} disabled={props.locked || !index} colors={colors} onPress={() => priority.change({ type: "move", id, delta: -1 })} />
        <ActionButton label="↓" testActionLabel={t("roles.moveDown", { id })} size={size} disabled={props.locked || index >= count - 1} colors={colors} onPress={() => priority.change({ type: "move", id, delta: 1 })} />
        <ActionButton label={t("routing.changeModelBtn")} testActionLabel={t("routing.changeModelA11y", { rank })} size={size} variant="ghost" disabled={props.locked} colors={colors} onPress={() => priority.startEdit(index)} />
        <ActionButton
          label={props.readonlyTrial ? t("routing.deviceAdaptReadOnlyBtn") : t("routing.deviceAdaptBtn")}
          testActionLabel={t("routing.deviceAdaptA11y", { id })}
          size={size}
          variant="ghost"
          disabled={detailDisabled}
          colors={colors}
          onPress={() => props.onOpenEditRole(id)}
        />
        <ActionButton label={t("common.remove")} testActionLabel={t("routing.remove", { id })} size={size} variant="ghost" tone="danger" disabled={props.locked || count <= 1} colors={colors} onPress={() => priority.change({ type: "remove", id })} />
      </View>
      {props.editorCard}
    </View>
  );
}

function CandidatePanel(props: WorkbenchProps) {
  const { t, colors, compact, kit, reorder, fleetCatalog, hostModels, hiddenRestore, writable } = props;
  const priority = reorder.priority;
  const draft = priority.draft;
  const role = priority.selectedRole;
  const roleLabel = t(`routing.${role}`);
  const ids = props.routes.roles[role];
  const byId = new Map(props.effectiveProfiles.map((profile) => [profile.id, profile]));
  const refs = profileRoleReferences(props.routes);
  const hiddenIds = new Set((kit.disabledUpstreamProfiles ?? []).map((profile) => profile.id));
  const baseIds = new Set((kit.profiles ?? []).map((profile) => profile.id));
  const locked = !priority.canEdit || Boolean(draft?.discarding) || props.hiddenRestoreBusy;
  const readonlyTrial = !writable && kit.readOnlyCode === "TRIAL_UPSTREAM_ONLY";
  const full = ids.length >= 50;
  const editor = priority.inlineEditor;
  const catalog = buildFleetProviderCatalog(fleetCatalog, t);
  const reuseOptions = props.effectiveProfiles
    .filter((profile) => isSelectableCandidate(profile) && !ids.includes(profile.id))
    .map((profile) => ({
      value: profile.id,
      label: profile.name && profile.name !== profile.id ? `${profile.name} · ${profile.id}` : profile.id,
      sublabel: [profile.model, profile.modeId || t("common.default")].join(" · "),
    }));
  const editorKey = editor
    ? editor.mode === "add"
      ? `add:${editor.role}`
      : `edit:${editor.role}:${editor.targetId ?? editor.targetIndex}`
    : "";
  const editingProfile = editor?.targetId ? byId.get(editor.targetId) : undefined;
  const editorCard = editor ? (
    <RoleCandidateEditor
      t={t}
      colors={colors}
      compact={compact}
      editor={editor}
      editorKey={editorKey}
      roleLabel={roleLabel}
      rank={editor.mode === "add" ? ids.length + 1 : (editor.targetIndex ?? 0) + 1}
      catalog={catalog}
      fleetCatalog={fleetCatalog}
      reuseOptions={reuseOptions}
      notices={editorNotices({
        t,
        kit,
        editor,
        profile: editingProfile,
        refRoles: editor.targetId ? (refs.get(editor.targetId) ?? []) : [],
        roleLabel,
        hostModels,
      })}
      disabled={locked}
      onChangeForm={priority.setInlineForm}
      onToggleReuse={priority.toggleInlineReuse}
      onSelectReuse={(id: string) => priority.change({ type: "add", id })}
      onCancel={priority.cancelInline}
      onConfirm={priority.confirmInline}
    />
  ) : null;
  return (
    <View testID="role-candidate-panel" style={{ flex: 1, minWidth: 0, gap: 10 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <View style={{ flex: 1, minWidth: 160, gap: 2 }}>
          <Text style={{ fontSize: 15, fontWeight: "600", color: colors.foreground }}>{t("routing.roleHeading", { role: roleLabel })}</Text>
          <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>{t(`routing.${role}Desc`)}</Text>
        </View>
        <QuietTag text={t("routing.candidates", { count: ids.length })} colors={colors} />
        <ActionButton label={t("routing.addModelBtn")} variant="primary" size="sm" disabled={locked || full} onPress={priority.startAdd} colors={colors} />
      </View>
      {editor && editor.mode === "add" && editorCard}
      <HairlineList colors={colors}>
        {ids.map((id, index) => {
          const profile = byId.get(id);
          const isStaged = Boolean(draft && Object.hasOwn(draft.stagedProfiles, id));
          return (
            <CandidateRow
              key={id}
              t={t}
              colors={colors}
              compact={compact}
              kit={kit}
              reorder={reorder}
              fleetCatalog={fleetCatalog}
              hostModels={hostModels}
              role={role}
              roleLabel={roleLabel}
              index={index}
              id={id}
              profile={profile}
              refRoles={refs.get(id) ?? []}
              isHiddenUpstream={hiddenIds.has(id)}
              isStaged={isStaged}
              isFreshStaged={isStaged && !baseIds.has(id)}
              readonlyTrial={readonlyTrial}
              locked={locked}
              hiddenRestoreBusy={props.hiddenRestoreBusy}
              onOpenEditRole={props.onOpenEditRole}
              editorCard={editor && editor.mode === "edit" && editor.targetIndex === index ? editorCard : null}
            />
          );
        })}
      </HairlineList>
      {ids.length <= 1 && <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>{t("routing.keepOneHint")}</Text>}
      {(draft?.overridden ?? kit.roleRoutesOverridden) && (
        <View style={{ alignItems: "flex-start" }}>
          <ActionButton label={t("routing.reset")} variant="ghost" size="sm" disabled={locked} onPress={() => priority.change({ type: "reset" })} colors={colors} />
        </View>
      )}
    </View>
  );
}

/** Stateless workbench: fixed six duties on the left/top, ordered candidate pool on the right/bottom. */
export function RolePriorities(props: RolePrioritiesProps) {
  const { t, colors, compact, canvasWidth, kit, reorder, hiddenRestore } = props;
  const priority = reorder.priority;
  const draft = priority.draft;
  const routes = draft?.routes ?? kit.roleRoutes;
  if (!routes) return null;
  const hiddenRestoreBusy = Boolean(hiddenRestore?.confirmRoleId || hiddenRestore?.publish.isActive);
  const poolLocked = priority.hasDraftChanges || priority.inlineOpen || Boolean(reorder.publish?.isActive);
  const wide = !compact && (!canvasWidth || canvasWidth >= 860);
  const workbenchProps: WorkbenchProps = {
    ...props,
    routes,
    effectiveProfiles: priority.effectiveProfiles,
    hiddenRestoreBusy,
  };
  const poolProps = {
    t,
    colors,
    compact,
    kit,
    reorder,
    profiles: priority.effectiveProfiles,
    routes,
    hiddenRestore,
    writable: props.writable,
    syncableTargetsCount: props.syncableTargetsCount,
    poolLocked,
    hiddenRestoreBusy,
    onOpenEditRole: props.onOpenEditRole,
    onOpenCreateRole: props.onOpenCreateRole,
  };
  return (
    <View style={{ gap: 14 }}>
      <WorkbenchHeader {...workbenchProps} />
      {draft?.reset ? (
        <InlineBanner
          tone="warning"
          message={t("routing.resetHint")}
          colors={colors}
          actions={
            <ActionButton
              label={t("routing.undo")}
              disabled={!priority.canEdit || Boolean(draft.discarding) || hiddenRestoreBusy}
              colors={colors}
              onPress={() => priority.change({ type: "reset" })}
            />
          }
        />
      ) : (
        <View
          testID={wide ? "role-workbench-wide" : "role-workbench-compact"}
          style={{ flexDirection: wide ? "row" : "column", gap: 18 }}
        >
          {wide && <DutyNav {...workbenchProps} stacked={false} />}
          <View style={{ flex: wide ? 1 : undefined, minWidth: 0, gap: 12 }}>
            {!wide && <DutyNav {...workbenchProps} stacked />}
            <CandidatePanel {...workbenchProps} />
          </View>
        </View>
      )}
      <RolePoolSection {...poolProps} />
    </View>
  );
}
