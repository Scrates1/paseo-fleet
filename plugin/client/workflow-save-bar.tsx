import type { PluginTheme } from "@getpaseo/plugin";
import { ActivityIndicator, Text, View } from "react-native";
import type { SkillWorkflow } from "../shared/contracts.ts";
import type { TranslateFn } from "./i18n-resources.ts";
import type { HostPushProgressItem } from "./kit-publish-runner.ts";
import { ActionButton } from "./ui-primitives.tsx";
import type { WorkflowController } from "./workflow-controller.ts";
import type { WorkflowLocation } from "./workflow-node-draft.ts";

interface BarProps {
  flow: WorkflowController;
  location: WorkflowLocation;
  workflow: SkillWorkflow;
  skillEnabled: boolean;
  writable: boolean;
  t: TranslateFn;
  colors: PluginTheme["colors"];
}

const row = { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 } as const;

function DeviceResult({ item, flow, colors, t }: Pick<BarProps, "flow" | "colors" | "t"> & {
  item: HostPushProgressItem;
}) {
  const status = { pending: "publish.hostPending", running: "publish.hostRunning",
    ok: "publish.hostOk", failed: "publish.hostFailed" } as const;
  const failed = item.status === "failed";
  return (
    <View style={row}>
      <Text style={{ color: failed ? colors.statusDanger : colors.foregroundMuted, fontSize: 12, flex: 1 }}>
        {[item.label, t(status[item.status]), failed && item.message].filter(Boolean).join(" · ")}
      </Text>
      {failed && !flow.running && (
        <ActionButton
          label={t(item.needsAnchor ? "publish.initHomeAndRetry" : "flow.retryDevice")}
          size="sm" colors={colors}
          onPress={() => void flow.publish.retryFailed(item.serverId, Boolean(item.needsAnchor))}
        />
      )}
    </View>
  );
}

function SyncProgress({ flow, colors, t }: BarProps) {
  const { publish, running } = flow;
  const { gitStatus, gitError, hostResults } = publish.state;
  const failed = hostResults.find((item) => item.status === "failed");
  const total = hostResults.length;
  const done = hostResults.filter((item) => item.status === "ok").length;
  if (flow.ui.reloading) {
    return <Text style={{ color: colors.foreground }}>{t("common.refreshing")}</Text>;
  }
  if (gitError) {
    return (
      <View style={row}>
        <Text style={{ flex: 1, minWidth: 160, color: colors.statusDanger, fontSize: 13 }}>
          {t("flow.error", { reason: gitError.message })}
        </Text>
        <ActionButton label={t("common.keepEditing")} size="sm" colors={colors} onPress={flow.closeProgress} />
        <ActionButton label={t(flow.conflict ? "common.loadLatest" : "common.retry")}
          variant="primary" size="sm" colors={colors}
          onPress={flow.conflict ? flow.requestLatest : () => void publish.retryGit()} />
      </View>
    );
  }
  const saving = gitStatus === "running";
  const message = saving ? t("flow.saving") : t("flow.syncing", { done, total });
  return (
    <>
      <View style={row}>
        {running && <ActivityIndicator size="small" color={colors.accent} />}
        <Text style={{ flex: 1, minWidth: 160, color: running ? colors.foreground : colors.statusDanger, fontSize: 13 }}>
          {!running && failed ? t("flow.partial", {
            done, total, device: failed.label, reason: failed.message || t("publish.hostFailed"),
          }) : message}
        </Text>
        {!running && failed && (
          <>
            <ActionButton label={t("flow.retryFailed")} variant="primary" size="sm" colors={colors}
              onPress={() => void publish.retryFailed()} />
            <ActionButton label={t(flow.ui.details ? "flow.hideDetails" : "flow.details")}
              size="sm" colors={colors} onPress={flow.toggleDetails} />
            <ActionButton label={t("common.done")} size="sm" colors={colors} onPress={flow.closeProgress} />
          </>
        )}
      </View>
      {running && (
        <View style={{ height: 3, backgroundColor: colors.border }}>
          <View style={{ height: 3, backgroundColor: colors.accent, width: saving ? "28%" : `${30 + 70 * done / Math.max(total, 1)}%` }} />
        </View>
      )}
      {(!saving && (running || flow.ui.details)) && hostResults.map((item) =>
        <DeviceResult key={item.serverId} item={item} flow={flow} colors={colors} t={t} />,
      )}
    </>
  );
}

function SaveActions({ flow, location, workflow, skillEnabled, writable, colors, t }: BarProps) {
  const { skillName } = location;
  const { drafts, hasPriority, count, error, affected } = flow.summary(skillName);
  const priorityLabel = affected.length > 1
    ? t("flow.sharedPriority", { count: affected.length }) : t("flow.priority");
  const parts = [drafts.length && t("workflow.nodePropsTitle"), hasPriority && priorityLabel]
    .filter(Boolean).join(" · ");
  const devices = skillEnabled ? flow.deviceCount : 0;
  return (
    <View style={row}>
      <Text style={{ fontSize: 13, color: colors.statusWarning, flex: 1, minWidth: 140 }}>
        {t("flow.summary", { count, parts })}
      </Text>
      {!!error && <Text style={{ fontSize: 12, color: colors.statusDanger }}>{error}</Text>}
      <ActionButton label={t("flow.discard")} colors={colors} size="sm"
        disabled={flow.running || flow.publish.isRunning} onPress={() => flow.discard(skillName)} />
      <ActionButton
        label={devices ? t("flow.saveSync", { count: devices }) : t("common.save")}
        variant="primary" size="sm" colors={colors}
        disabled={!writable || !!error || flow.running || flow.publish.isActive}
        onPress={() => void flow.save(location, workflow, skillEnabled)}
      />
    </View>
  );
}

export function WorkflowSaveBar(props: BarProps) {
  const { flow, colors, location: { skillName }, t } = props;
  const { ui } = flow;
  const active = ui.source?.skillName === skillName;
  const blocked = ui.blocked?.skillName === skillName;
  const undo = ui.undo?.skillName === skillName ? ui.undo : undefined;
  const success = ui.success?.skillName === skillName ? ui.success : undefined;
  const dirty = flow.summary(skillName).count > 0;
  if (!active && !undo && !success && !dirty) return null;
  return (
    <View
      testID={`workflow-save-bar-${skillName}`}
      ref={(view) => ui.viewport.bar(skillName, view, active ? flow.reportVisibility : undefined)}
      onLayout={() => ui.viewport.reveal()}
      style={{
        borderTopWidth: 1, borderTopColor: blocked ? colors.statusWarning : colors.border,
        backgroundColor: blocked ? colors.surface2 : colors.surface1,
        paddingTop: 12, paddingHorizontal: 6, gap: 8,
      }}
    >
      {active ? <SyncProgress {...props} /> : dirty ? <SaveActions {...props} /> : undo ? (
        <View style={row}>
          <Text style={{ flex: 1, color: colors.foregroundMuted, fontSize: 13 }}>
            {t("flow.discarded", { count: undo.nodes.length + Number(Boolean(undo.priority)) })}
          </Text>
          <ActionButton label={t("flow.undo")} size="sm" colors={colors} onPress={flow.restore} />
        </View>
      ) : <Text style={{ color: colors.statusSuccess }}>{success?.message}</Text>}
    </View>
  );
}
