import React, { useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { shortSha } from "./fleet-model.ts";
import type { PublishRunState } from "./kit-publish-runner.ts";
import { resolvePublishErrorMessage, useFleetTranslation } from "./i18n.ts";
import { ActionButton, HairlineList, InlineBanner, StatusIndicator } from "./ui-primitives.tsx";

export interface PublishProgressPanelProps {
  state: PublishRunState;
  colors: PluginTheme["colors"];
  compact: boolean;
  onRetryAllFailed: () => void;
  onRetryHostWithAnchor: (serverId: string) => void;
  onRetryGit?: () => void;
  onCopyBackup?: () => void;
  onReloadRemote?: () => void;
  onBackToEdit?: () => void;
  onDoneClose?: () => void;
  doneButtonLabel?: string;
}

export function PublishProgressPanel({
  state,
  colors,
  compact,
  onRetryAllFailed,
  onRetryHostWithAnchor,
  onRetryGit,
  onCopyBackup,
  onReloadRemote,
  onBackToEdit,
  onDoneClose,
  doneButtonLabel,
}: PublishProgressPanelProps) {
  const { t } = useFleetTranslation();
  const [confirmReload, setConfirmReload] = useState(false);
  const resolvedDoneLabel = doneButtonLabel ?? t("common.done");

  const failedHosts = state.hostResults.filter((h) => h.status === "failed");
  const okHosts = state.hostResults.filter((h) => h.status === "ok");
  const isRunning = state.phase === "running";

  return (
    <View style={{ gap: 12 }}>
      {state.withGit && (
        <View
          style={{
            padding: 14,
            borderRadius: 10,
            backgroundColor: colors.surface1,
            borderWidth: 1,
            borderColor:
              state.gitStatus === "error"
                ? colors.statusDanger
                : state.gitStatus === "ok" || state.gitStatus === "unchanged"
                  ? colors.statusSuccess
                  : colors.border,
            gap: 8,
          }}
        >
          <View
            style={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 8,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              {state.gitStatus === "running" && (
                <ActivityIndicator size="small" color={colors.accent} />
              )}
              <Text style={{ fontSize: 13, fontWeight: "600", color: colors.foreground }}>
                {t("publish.saveToRepoTitle")}
              </Text>
            </View>
            {state.gitStatus === "running" && (
              <StatusIndicator text={t("publish.saving")} tone="accent" colors={colors} />
            )}
            {state.gitStatus === "ok" && (
              <StatusIndicator
                text={
                  state.commitShortSha
                    ? t("publish.savedWithSha", { sha: state.commitShortSha })
                    : t("publish.saved")
                }
                tone="success"
                quietText
                colors={colors}
              />
            )}
            {state.gitStatus === "unchanged" && (
              <StatusIndicator text={t("publish.unchanged")} tone="neutral" quietText colors={colors} />
            )}
            {state.gitStatus === "error" && (
              <StatusIndicator
                text={
                  state.gitError?.code === "CONFLICT"
                    ? t("publish.conflictBadge")
                    : t("publish.saveFailedBadge")
                }
                tone="danger"
                colors={colors}
              />
            )}
          </View>

          {state.gitStatus === "error" && state.gitError && (
            <View style={{ gap: 8 }}>
              <Text style={{ fontSize: 12, lineHeight: 18, color: colors.statusDanger }}>
                {resolvePublishErrorMessage(state.gitError.code, state.gitError.message, t, "publish")}
              </Text>
              {state.gitError.code === "CONFLICT" && (
                <Text style={{ fontSize: 12, lineHeight: 18, color: colors.foregroundMuted }}>
                  {state.gitError.remoteRevision
                    ? t("publish.conflictHintWithRev", {
                        rev: shortSha(state.gitError.remoteRevision) ?? state.gitError.remoteRevision,
                      })
                    : t("publish.conflictHintNoRev")}
                </Text>
              )}

              {confirmReload && onReloadRemote ? (
                <InlineBanner
                  tone="warning"
                  message={t("publish.confirmReloadBanner")}
                  colors={colors}
                  actions={
                    <>
                      <ActionButton
                        label={t("publish.notReloadNow")}
                        variant="secondary"
                        size="sm"
                        onPress={() => setConfirmReload(false)}
                        colors={colors}
                      />
                      <ActionButton
                        label={t("publish.confirmReloadAction")}
                        testActionLabel={t("publish.confirmReloadA11y")}
                        variant="primary"
                        size="sm"
                        onPress={() => {
                          setConfirmReload(false);
                          onReloadRemote();
                        }}
                        colors={colors}
                      />
                    </>
                  }
                />
              ) : (
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  {onCopyBackup && (
                    <ActionButton
                      label={t("common.copyBackup")}
                      testActionLabel={t("publish.copyDraftA11y")}
                      variant="secondary"
                      size="sm"
                      onPress={onCopyBackup}
                      colors={colors}
                    />
                  )}
                  {onBackToEdit && (
                    <ActionButton
                      label={t("publish.backToEdit")}
                      testActionLabel={t("publish.backToEdit")}
                      variant="secondary"
                      size="sm"
                      onPress={onBackToEdit}
                      colors={colors}
                    />
                  )}
                  {state.gitError.code === "CONFLICT" && onReloadRemote ? (
                    <ActionButton
                      label={t("roles.reloadLatest")}
                      testActionLabel={t("publish.reloadLatestA11y")}
                      variant="primary"
                      size="sm"
                      onPress={() => setConfirmReload(true)}
                      colors={colors}
                    />
                  ) : (
                    state.gitError.code !== "READ_ONLY" &&
                    state.gitError.code !== "VALIDATION_ERROR" &&
                    onRetryGit && (
                      <ActionButton
                        label={t("publish.retrySave")}
                        testActionLabel={t("publish.retryCommitA11y")}
                        variant="primary"
                        size="sm"
                        onPress={onRetryGit}
                        colors={colors}
                      />
                    )
                  )}
                </View>
              )}
            </View>
          )}
        </View>
      )}

      {state.withFleetPush &&
        (!state.withGit || state.gitStatus === "ok" || state.gitStatus === "unchanged") &&
        state.hostResults.length > 0 && (
          <HairlineList
            title={t("publish.syncDevicesHeader", {
              ok: okHosts.length,
              total: state.hostResults.length,
            })}
            headerRight={
              isRunning ? (
                <StatusIndicator text={t("publish.syncing")} tone="accent" colors={colors} />
              ) : failedHosts.length === 0 ? (
                <StatusIndicator text={t("publish.allDone")} tone="success" quietText colors={colors} />
              ) : (
                <StatusIndicator
                  text={t("publish.failedCount", { count: failedHosts.length })}
                  tone="warning"
                  colors={colors}
                />
              )
            }
            colors={colors}
          >
            {state.hostResults.map((item, idx) => (
              <View
                key={item.serverId}
                style={{
                  borderTopWidth: idx === 0 ? 0 : 1,
                  borderTopColor: colors.border,
                  paddingHorizontal: compact ? 12 : 14,
                  paddingVertical: 10,
                  gap: 6,
                }}
              >
                <View
                  style={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                  }}
                >
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text
                      numberOfLines={1}
                      style={{ fontSize: 13, fontWeight: "600", color: colors.foreground }}
                    >
                      {item.label}
                    </Text>
                    {item.message ? (
                      <Text
                        style={{
                          fontSize: 12,
                          lineHeight: 17,
                          color:
                            item.status === "failed"
                              ? colors.statusDanger
                              : colors.foregroundMuted,
                        }}
                      >
                        {item.message}
                      </Text>
                    ) : null}
                  </View>
                  <StatusIndicator
                    text={
                      item.status === "ok"
                        ? t("publish.hostOk")
                        : item.status === "failed"
                          ? t("publish.hostFailed")
                          : item.status === "running"
                            ? t("publish.hostRunning")
                            : t("publish.hostPending")
                    }
                    tone={
                      item.status === "ok"
                        ? "success"
                        : item.status === "failed"
                          ? "danger"
                          : item.status === "running"
                            ? "accent"
                            : "neutral"
                    }
                    quietText={item.status === "ok" || item.status === "pending"}
                    colors={colors}
                  />
                </View>

                {item.status === "failed" && item.needsAnchor && !isRunning && (
                  <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
                    <ActionButton
                      label={t("publish.initHomeAndRetry")}
                      testActionLabel={t("publish.initRetryHostA11y", { label: item.label })}
                      variant="primary"
                      size="sm"
                      onPress={() => onRetryHostWithAnchor(item.serverId)}
                      colors={colors}
                    />
                  </View>
                )}
              </View>
            ))}
          </HairlineList>
        )}

      {state.phase === "done" && (
        <View style={{ flexDirection: "row", justifyContent: "flex-end", flexWrap: "wrap", gap: 8 }}>
          {failedHosts.length > 0 && (
            <ActionButton
              label={t("publish.retryFailedDevices", { count: failedHosts.length })}
              testActionLabel={t("publish.retryFailedA11y")}
              variant="secondary"
              onPress={onRetryAllFailed}
              colors={colors}
            />
          )}
          {onBackToEdit && failedHosts.length > 0 && (!state.withGit || state.gitStatus === "error") && (
            <ActionButton
              label={t("publish.backToEditLabel")}
              variant="secondary"
              onPress={onBackToEdit}
              colors={colors}
            />
          )}
          {onDoneClose && (
            <ActionButton
              label={resolvedDoneLabel}
              testActionLabel={t("publish.doneCloseA11y")}
              variant="primary"
              onPress={onDoneClose}
              colors={colors}
            />
          )}
        </View>
      )}
    </View>
  );
}
