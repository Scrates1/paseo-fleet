import React from "react";
import { Pressable, Text, View } from "react-native";
import { formatProviderLabel } from "../shared/remote-ops.ts";
import { ROUTE_ROLES } from "../shared/role-routes.ts";
import { FormSelectRow } from "./form-select-row.tsx";
import type { TranslateFn } from "./i18n-resources.ts";
import type { KitProfile } from "./kit-model.ts";
import { isSelectableCandidate, type PriorityDraft } from "./role-priority.ts";
import type { RolesViewProps } from "./roles-view.tsx";
import { ActionButton, HairlineList, InlineBanner, QuietTag } from "./ui-primitives.tsx";

type PriorityProps = Pick<RolesViewProps,
  "colors" | "compact" | "profiles" | "reorder" | "syncableTargetsCount" | "onOpenEditRole"
> & { draft: PriorityDraft; t: TranslateFn };

function PriorityHeader({ t, colors, reorder, draft, syncableTargetsCount: count }: PriorityProps) {
  const { change, stale, invalid, canEdit, canSave } = reorder.priority;
  const cancel = () => reorder.dirty ? change({ type: "discard" }) : reorder.cancel();
  return (
    <View style={{ gap: 10 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <Text accessibilityRole="header" style={{ fontSize: 20, fontWeight: "600", color: colors.foreground }}>
          {t("routing.title")}
        </Text>
        <QuietTag text={t(draft.overridden || reorder.dirty ? "routing.custom" : "routing.defaults")} colors={colors} />
        {reorder.dirty && <QuietTag text={t("common.unsavedChanges")} tone="warning" colors={colors} />}
        <View style={{ flexGrow: 1 }} />
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <ActionButton label={t(reorder.dirty ? "common.cancel" : "common.back")}
            disabled={draft.discarding} onPress={cancel} colors={colors} />
          {count > 0 && (
            <ActionButton label={t("roleEdit.saveOnly")} disabled={!canSave}
              onPress={() => void reorder.save(false)} colors={colors} />
          )}
          <ActionButton label={count ? t("roleEdit.saveAndSync", { count }) : t("common.save")}
            variant="primary" disabled={!canSave} onPress={() => void reorder.save(count > 0)} colors={colors} />
        </View>
      </View>
      <Text style={{ fontSize: 13, lineHeight: 19, color: colors.foregroundMuted }}>{t("routing.hint")}</Text>
      {draft.discarding && (
        <InlineBanner tone="warning" message={t("routing.discard")} colors={colors} actions={
          <>
            <ActionButton label={t("common.keepEditing")} colors={colors} onPress={() => change({ type: "discard" })} />
            <ActionButton label={t("common.discardAndBack")} colors={colors} tone="danger"
              onPress={() => reorder.cancel()} />
          </>
        } />
      )}
      {!canEdit && <InlineBanner tone="warning" message={t(stale ? "routing.stale" : "common.readOnlyPreview")} colors={colors} />}
      {invalid && <InlineBanner tone="danger" message={t("routing.invalid")} colors={colors} />}
    </View>
  );
}

function PriorityRoles({ t, colors, compact, draft, reorder, profiles }: PriorityProps) {
  const eligible = new Set(profiles.filter(isSelectableCandidate).map((profile) => profile.id));
  return (
    <View style={{
      flexDirection: compact ? "row" : "column", flexWrap: compact ? "wrap" : "nowrap",
      gap: 5, width: compact ? "100%" : 166,
    }}>
      {ROUTE_ROLES.map((role) => {
        const ids = draft.routes.roles[role];
        const selected = role === draft.role;
        const label = t(`routing.${role}`);
        const warning = ids.some((id) => !eligible.has(id));
        return (
          <Pressable key={role} accessibilityRole="button"
            accessibilityLabel={[label, t("routing.candidates", { count: ids.length }),
              warning ? t("routing.missing") : ""].filter(Boolean).join(" · ")}
            accessibilityState={{ selected, disabled: draft.discarding }}
            disabled={draft.discarding} onPress={() => reorder.priority.change({ type: "select", role })}
            style={{
              flexDirection: "row", alignItems: "center", justifyContent: "space-between",
              flexBasis: compact ? 102 : undefined, flexGrow: compact ? 1 : 0, minHeight: 42, gap: 6,
              borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 7,
              borderColor: selected ? colors.accent : colors.border,
              backgroundColor: selected ? colors.surface2 : colors.surface1,
            }}
          >
            <Text style={{ flexShrink: 1, color: colors.foreground, fontSize: 13, fontWeight: selected ? "600" : "400" }}>
              {label}
            </Text>
            <QuietTag text={warning ? "!" : String(ids.length)}
              tone={warning ? "danger" : selected ? "accent" : "neutral"} colors={colors} />
          </Pressable>
        );
      })}
    </View>
  );
}

function modelSettings(profile: KitProfile, t: TranslateFn) {
  return t("routing.settings", {
    mode: profile.modeId || t("common.default"),
    level: profile.thinkingOptionId || t("common.default"),
  });
}

function modelLabel(profile: KitProfile) {
  return [formatProviderLabel(profile.provider), profile.model].join(" / ");
}

type CandidateProps = PriorityProps & {
  index: number; id: string; profile?: KitProfile; locked: boolean;
};

function CandidateRow({ t, colors, compact, draft, reorder, onOpenEditRole, profile, id, index, locked }: CandidateProps) {
  const { change } = reorder.priority;
  const count = draft.routes.roles[draft.role].length;
  const size = compact ? "md" : "sm";
  return (
    <View style={{
      padding: 12, gap: 10, borderTopWidth: index ? 1 : 0, borderColor: colors.border,
      flexDirection: compact ? "column" : "row", flexWrap: "wrap", alignItems: compact ? "stretch" : "center",
    }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 10, flexGrow: 1, flexBasis: compact ? undefined : 210 }}>
        <QuietTag text={String(index + 1)} tone={index === 0 ? "accent" : "outlined"} colors={colors} />
        <View style={{ flex: 1, gap: 3 }}>
          <Text style={{ fontSize: 14, fontWeight: "600", lineHeight: 20, color: colors.foreground }}>
            {profile?.name && profile.name !== id ? profile.name + " · " + id : id}
          </Text>
          {profile && <>
            <Text selectable style={{ fontSize: 13, color: colors.foreground }}>{modelLabel(profile)}</Text>
            <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>{modelSettings(profile, t)}</Text>
          </>}
          {(!profile || !isSelectableCandidate(profile)) &&
            <Text style={{ color: colors.statusDanger, fontSize: 12 }}>{t("routing.missing")}</Text>}
        </View>
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
        <ActionButton label="↑" testActionLabel={t("roles.moveUp", { id })} size={size}
          disabled={locked || !index} colors={colors} onPress={() => change({ type: "move", id, delta: -1 })} />
        <ActionButton label="↓" testActionLabel={t("roles.moveDown", { id })} size={size}
          disabled={locked || index >= count - 1} colors={colors} onPress={() => change({ type: "move", id, delta: 1 })} />
        <ActionButton label={t("common.edit")} testActionLabel={t("routing.edit", { id })} size={size}
          disabled={locked || !profile || reorder.dirty} colors={colors} variant="ghost"
          onPress={() => {
            reorder.cancel();
            onOpenEditRole(id);
          }} />
        <ActionButton label={t("common.remove")} testActionLabel={t("routing.remove", { id })} size={size}
          disabled={locked || count <= 1} colors={colors} variant="ghost" tone="danger"
          onPress={() => change({ type: "remove", id })} />
      </View>
    </View>
  );
}

function WorkerTarget({ reorder, colors, t }: PriorityProps) {
  const settings = reorder.priority.workerTarget;
  const ready = settings?.status === "ready";
  const enabled = ready && settings.values.preferDeepSeekFlashHigh;
  return (
    <InlineBanner tone={settings?.saveError ? "warning" : "neutral"} colors={colors}
      title={t(!ready ? "routing.targetUnavailable" : enabled ? "routing.targetFirst" : "routing.targetOff")}
      message={t(settings?.saveError ? "routing.targetFailed" : "routing.targetHint")}
      actions={ready && (
        <ActionButton size="sm" colors={colors} disabled={settings.saving || reorder.priority.draft?.discarding}
          label={t(enabled ? "routing.targetDisable" : "routing.targetEnable")}
          onPress={() => void settings.save({ preferDeepSeekFlashHigh: !enabled }, settings.revision)} />
      )} />
  );
}

function PriorityList(props: PriorityProps) {
  const { t, colors, compact, draft, reorder, profiles } = props;
  const { canEdit, change } = reorder.priority;
  const locked = !canEdit || draft.discarding;
  const ids = draft.routes.roles[draft.role];
  const byId = new Map(profiles.map((p) => [p.id, p]));
  const options = profiles.filter((p) => !ids.includes(p.id) && isSelectableCandidate(p)).map((p) => ({
    value: p.id,
    label: p.name && p.name !== p.id ? p.name + " · " + p.id : p.id,
    sublabel: [modelLabel(p), modelSettings(p, t)].join(" · "),
  }));
  const full = ids.length >= 50;
  return (
    <View style={{ flex: compact ? undefined : 1, gap: 10 }}>
      {draft.role === "worker" && <WorkerTarget {...props} />}
      <HairlineList title={draft.role === "worker" ? t("routing.workerRoutes") : t(`routing.${draft.role}`)} colors={colors}
        headerRight={<QuietTag text={t("routing.candidates", { count: ids.length })} colors={colors} />}>
        {ids.map((id, index) => (
          <CandidateRow key={id} {...props} id={id} index={index} profile={byId.get(id)} locked={locked} />
        ))}
      </HairlineList>
      {reorder.dirty && <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>{t("routing.editHint")}</Text>}
      <HairlineList colors={colors}>
        <FormSelectRow label={t("routing.add")} value="" options={options} open={!locked && draft.picker}
          disabled={locked || full || !options.length}
          placeholder={t(full ? "routing.limit" : options.length ? "routing.pick" : "routing.none")}
          accessibilityLabel={t("routing.add")} helperText={t("routing.addHelp")}
          onToggle={() => change({ type: "picker" })} onSelect={(id) => change({ type: "add", id })}
          colors={colors} compact={compact} />
      </HairlineList>
      <Text style={{ fontSize: 12, lineHeight: 18, color: colors.foregroundMuted }}>{t("routing.details")}</Text>
      {draft.overridden && (
        <View style={{ alignItems: "flex-start" }}>
          <ActionButton label={t("routing.reset")} variant="ghost" size="sm" disabled={locked}
            onPress={() => change({ type: "reset" })} colors={colors} />
        </View>
      )}
    </View>
  );
}

export function RolePriorities(props: PriorityProps) {
  const { draft, compact, colors, reorder, t } = props;
  return (
    <View style={{ gap: 16 }}>
      <PriorityHeader {...props} />
      {draft.reset ? (
        <InlineBanner tone="warning" message={t("routing.resetHint")} colors={colors} actions={
          <ActionButton label={t("routing.undo")} disabled={!reorder.priority.canEdit || draft.discarding}
            colors={colors} onPress={() => reorder.priority.change({ type: "reset" })} />
        } />
      ) : (
        <View style={{ flexDirection: compact ? "column" : "row", gap: compact ? 12 : 18 }}>
          <PriorityRoles {...props} />
          <PriorityList {...props} />
        </View>
      )}
    </View>
  );
}
