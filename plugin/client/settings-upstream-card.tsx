import type React from "react";
import { Pressable, Text, View } from "react-native";
import type { HubKitGetOutput } from "../shared/contracts.ts";
import { DEFAULT_UPSTREAM_BRANCH, DEFAULT_UPSTREAM_REPOSITORY } from "../shared/settings.ts";
import { shortRepo, shortSha, type HostViewModel } from "./fleet-model.ts";
import type { TranslateFn, UpstreamLocale } from "./i18n.ts";
import { PublishProgressPanel } from "./publish-progress-panel.tsx";
import type { createUpstreamActions } from "./settings-controller.ts";
import type { SettingsCardInputs } from "./settings-layout.tsx";
import { UpstreamSwitchForm } from "./settings-upstream-form.tsx";
import type { countKitOrigins } from "./settings-view-model.ts";
import type { SettingsViewProps } from "./settings-view.tsx";
import {
  ActionButton,
  HairlineList,
  InlineBanner,
  QuietTag,
  StatusIndicator,
} from "./ui-primitives.tsx";
import type { KitPublishController } from "./use-kit-publish.ts";

interface UpstreamSourceRowProps {
  compact: SettingsViewProps["compact"];
  colors: SettingsViewProps["colors"];
  activeExtends: NonNullable<HubKitGetOutput["extends"]> | null;
  kit: HubKitGetOutput;
  t: TranslateFn;
  provenanceCounts: ReturnType<typeof countKitOrigins>;
  revalidating: SettingsViewProps["revalidating"];
  loading: SettingsViewProps["loading"];
  isRunning: boolean;
  onTestAndRefreshGit: SettingsViewProps["onTestAndRefreshGit"];
}

function UpstreamSourceRow({
  compact,
  colors,
  activeExtends,
  kit,
  t,
  provenanceCounts,
  revalidating,
  loading,
  isRunning,
  onTestAndRefreshGit,
}: UpstreamSourceRowProps) {
  return (
    <View
      style={{
        flexDirection: compact ? "column" : "row",
        justifyContent: "space-between",
        alignItems: compact ? "stretch" : "center",
        gap: 10,
      }}
    >
      <View style={{ flex: compact ? undefined : 1, minWidth: 0, gap: 6 }}>
        <Text style={{ fontSize: 13, fontWeight: "600", color: colors.foreground }}>
          {`${shortRepo(activeExtends?.repository ?? kit.upstream?.repository ?? "")} · ${
            activeExtends?.branch ?? kit.upstream?.branch ?? DEFAULT_UPSTREAM_BRANCH
          }${kit.upstream?.revision ? ` · #${shortSha(kit.upstream.revision)}` : ""}`}
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          <QuietTag
            text={t("provenance.countInherited", { count: provenanceCounts.inherited })}
            tone="neutral"
            colors={colors}
          />
          {provenanceCounts.override > 0 && (
            <QuietTag
              text={t("provenance.countOverride", { count: provenanceCounts.override })}
              tone="accent"
              colors={colors}
            />
          )}
          {provenanceCounts.hidden > 0 && (
            <QuietTag
              text={t("provenance.countHidden", { count: provenanceCounts.hidden })}
              tone="outlined"
              colors={colors}
            />
          )}
        </View>
      </View>
      <ActionButton
        label={revalidating ? t("common.checking") : t("upstream.checkUpstreamBtn")}
        variant="secondary"
        size="sm"
        disabled={revalidating || loading || isRunning}
        onPress={onTestAndRefreshGit}
        colors={colors}
      />
    </View>
  );
}

interface UpstreamLanguageSelectorProps {
  colors: SettingsViewProps["colors"];
  compact: SettingsViewProps["compact"];
  t: TranslateFn;
  localeOptions: ReadonlyArray<{ id: UpstreamLocale; label: string }>;
  effectiveUpstreamLocale: UpstreamLocale;
  writable: SettingsViewProps["writable"];
  isRunning: boolean;
  setUpstreamLocaleDraft: React.Dispatch<React.SetStateAction<UpstreamLocale | null>>;
  baselineUpstreamLocale: UpstreamLocale;
  upstreamPublish: KitPublishController;
}

function UpstreamLanguageSelector({
  colors,
  compact,
  t,
  localeOptions,
  effectiveUpstreamLocale,
  writable,
  isRunning,
  setUpstreamLocaleDraft,
  baselineUpstreamLocale,
  upstreamPublish,
}: UpstreamLanguageSelectorProps) {
  return (
    <View
      style={{
        borderTopWidth: 1,
        borderTopColor: colors.border,
        paddingTop: 10,
        flexDirection: compact ? "column" : "row",
        justifyContent: "space-between",
        alignItems: compact ? "stretch" : "center",
        gap: 8,
      }}
    >
      <View style={{ gap: 2 }}>
        <Text style={{ fontSize: 13, fontWeight: "600", color: colors.foreground }}>
          {t("upstream.localeLabel")}
        </Text>
        <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>
          {t("onboarding.initLocaleHint")}
        </Text>
      </View>
      <View style={{ flexDirection: "row", gap: 6 }}>
        {localeOptions.map((opt) => {
          const selected = effectiveUpstreamLocale === opt.id;
          return (
            <Pressable
              key={opt.id}
              accessibilityRole="button"
              accessibilityState={{ selected, disabled: !writable || isRunning }}
              disabled={!writable || isRunning}
              onPress={() => {
                setUpstreamLocaleDraft(opt.id === baselineUpstreamLocale ? null : opt.id);
                upstreamPublish.reset();
              }}
              style={{
                paddingHorizontal: 10,
                paddingVertical: 5,
                borderRadius: 7,
                backgroundColor: selected ? colors.surface2 : colors.surface0,
                borderWidth: 1,
                borderColor: selected ? colors.accent : colors.border,
                opacity: !writable || isRunning ? 0.5 : 1,
              }}
            >
              <Text
                style={{
                  fontSize: 12,
                  fontWeight: selected ? "600" : "400",
                  color: selected ? colors.foreground : colors.foregroundMuted,
                }}
              >
                {opt.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

interface UpstreamLanguageBannerProps {
  t: TranslateFn;
  effectiveUpstreamLocale: UpstreamLocale;
  colors: SettingsViewProps["colors"];
  setUpstreamLocaleDraft: React.Dispatch<React.SetStateAction<UpstreamLocale | null>>;
  syncableHosts: HostViewModel[];
  publishUpstreamExtends: ReturnType<typeof createUpstreamActions>["publishUpstreamExtends"];
  activeExtends: NonNullable<HubKitGetOutput["extends"]>;
}

function UpstreamLanguageBanner({
  t,
  effectiveUpstreamLocale,
  colors,
  setUpstreamLocaleDraft,
  syncableHosts,
  publishUpstreamExtends,
  activeExtends,
}: UpstreamLanguageBannerProps) {
  return (
    <InlineBanner
      tone="accent"
      message={t("upstream.localeDirtyBanner", {
        locale: effectiveUpstreamLocale === "zh-CN" ? t("upstream.localeZh") : t("upstream.localeEn"),
      })}
      colors={colors}
      actions={
        <>
          <ActionButton
            label={t("common.discard")}
            variant="secondary"
            size="sm"
            onPress={() => setUpstreamLocaleDraft(null)}
            colors={colors}
          />
          {syncableHosts.length > 0 && (
            <ActionButton
              label={t("upstream.saveUpstreamOnly")}
              variant="secondary"
              size="sm"
              onPress={() =>
                void publishUpstreamExtends(
                  {
                    repository: activeExtends.repository,
                    branch: activeExtends.branch,
                    locale: effectiveUpstreamLocale,
                  },
                  false,
                )
              }
              colors={colors}
            />
          )}
          <ActionButton
            label={
              syncableHosts.length > 0
                ? t("upstream.saveUpstreamAndSync", { count: syncableHosts.length })
                : t("upstream.saveUpstreamOnly")
            }
            variant="primary"
            size="sm"
            onPress={() =>
              void publishUpstreamExtends(
                {
                  repository: activeExtends.repository,
                  branch: activeExtends.branch,
                  locale: effectiveUpstreamLocale,
                },
                syncableHosts.length > 0,
              )
            }
            colors={colors}
          />
        </>
      }
    />
  );
}

interface DisconnectUpstreamBannerProps {
  t: TranslateFn;
  canDisconnectDrop: boolean;
  colors: SettingsViewProps["colors"];
  isRunning: boolean;
  publishUpstreamExtends: ReturnType<typeof createUpstreamActions>["publishUpstreamExtends"];
  syncableHosts: HostViewModel[];
  setConfirmDisconnect: React.Dispatch<React.SetStateAction<boolean>>;
}

function DisconnectUpstreamBanner({
  t,
  canDisconnectDrop,
  colors,
  isRunning,
  publishUpstreamExtends,
  syncableHosts,
  setConfirmDisconnect,
}: DisconnectUpstreamBannerProps) {
  return (
    <InlineBanner
      tone="warning"
      title={t("upstream.disconnectModalTitle")}
      message={
        canDisconnectDrop
          ? t("upstream.disconnectModalBody")
          : `${t("upstream.disconnectModalBody")} ${t("upstream.disconnectDropDisabledHint")}`
      }
      colors={colors}
      actions={
        <>
          <ActionButton
            label={t("upstream.disconnectKeepBtn")}
            variant="primary"
            size="sm"
            disabled={isRunning}
            onPress={() =>
              void publishUpstreamExtends(null, syncableHosts.length > 0, {
                materializeOnDisconnect: true,
                commitMessage: "chore(kit): materialize inherited config and disconnect upstream",
              })
            }
            colors={colors}
          />
          {syncableHosts.length > 0 && (
            <ActionButton
              label={t("upstream.disconnectKeepRepoOnly")}
              variant="secondary"
              size="sm"
              disabled={isRunning}
              onPress={() =>
                void publishUpstreamExtends(null, false, {
                  materializeOnDisconnect: true,
                  commitMessage: "chore(kit): materialize inherited config and disconnect upstream",
                })
              }
              colors={colors}
            />
          )}
          <ActionButton
            label={t("upstream.disconnectDropBtn")}
            variant="secondary"
            tone="danger"
            size="sm"
            disabled={!canDisconnectDrop || isRunning}
            onPress={() =>
              void publishUpstreamExtends(null, syncableHosts.length > 0, {
                materializeOnDisconnect: false,
                commitMessage: "chore(kit): disconnect upstream and drop inherited items",
              })
            }
            colors={colors}
          />
          {syncableHosts.length > 0 && canDisconnectDrop && (
            <ActionButton
              label={t("upstream.disconnectDropRepoOnly")}
              variant="secondary"
              tone="danger"
              size="sm"
              disabled={isRunning}
              onPress={() =>
                void publishUpstreamExtends(null, false, {
                  materializeOnDisconnect: false,
                  commitMessage: "chore(kit): disconnect upstream and drop inherited items",
                })
              }
              colors={colors}
            />
          )}
          <ActionButton
            label={t("common.cancel")}
            variant="ghost"
            size="sm"
            disabled={isRunning}
            onPress={() => setConfirmDisconnect(false)}
            colors={colors}
          />
        </>
      }
    />
  );
}

interface ConnectedUpstreamProps {
  upstreamWarningMsg: string | null;
  colors: SettingsViewProps["colors"];
  t: TranslateFn;
  revalidating: SettingsViewProps["revalidating"];
  loading: SettingsViewProps["loading"];
  isRunning: boolean;
  onTestAndRefreshGit: SettingsViewProps["onTestAndRefreshGit"];
  compact: SettingsViewProps["compact"];
  activeExtends: NonNullable<HubKitGetOutput["extends"]> | null;
  kit: HubKitGetOutput;
  provenanceCounts: ReturnType<typeof countKitOrigins>;
  localeOptions: ReadonlyArray<{ id: UpstreamLocale; label: string }>;
  effectiveUpstreamLocale: UpstreamLocale;
  writable: SettingsViewProps["writable"];
  setUpstreamLocaleDraft: React.Dispatch<React.SetStateAction<UpstreamLocale | null>>;
  baselineUpstreamLocale: UpstreamLocale;
  upstreamPublish: KitPublishController;
  upstreamLocaleDirty: boolean;
  syncableHosts: HostViewModel[];
  publishUpstreamExtends: ReturnType<typeof createUpstreamActions>["publishUpstreamExtends"];
  switchFormOpen: boolean;
  switchFormProps: Omit<React.ComponentProps<typeof UpstreamSwitchForm>, "isConnectingNew">;
  confirmDisconnect: boolean;
  canDisconnectDrop: boolean;
  setConfirmDisconnect: React.Dispatch<React.SetStateAction<boolean>>;
  openSwitchUpstreamForm: () => void;
  setSwitchFormOpen: React.Dispatch<React.SetStateAction<boolean>>;
  onOpenSharedPrompt?: () => void;
}

function ConnectedUpstream({
  upstreamWarningMsg,
  colors,
  t,
  revalidating,
  loading,
  isRunning,
  onTestAndRefreshGit,
  compact,
  activeExtends,
  kit,
  provenanceCounts,
  localeOptions,
  effectiveUpstreamLocale,
  writable,
  setUpstreamLocaleDraft,
  baselineUpstreamLocale,
  upstreamPublish,
  upstreamLocaleDirty,
  syncableHosts,
  publishUpstreamExtends,
  switchFormOpen,
  switchFormProps,
  confirmDisconnect,
  canDisconnectDrop,
  setConfirmDisconnect,
  openSwitchUpstreamForm,
  setSwitchFormOpen,
  onOpenSharedPrompt,
}: ConnectedUpstreamProps) {
  const showPromptAction =
    kit.upstream?.warningCode === "UPSTREAM_PROMPT_DROPPED_SKILL_DISABLED" &&
    Boolean(onOpenSharedPrompt);
  return (
    <>
      {/* Offline-cache / upstream warning banner */}
      {upstreamWarningMsg && (
        <InlineBanner
          tone="warning"
          message={upstreamWarningMsg}
          colors={colors}
          actions={
            <>
              {showPromptAction && onOpenSharedPrompt ? (
                <ActionButton
                  label={t("sharedPrompt.handleWarningAction")}
                  variant="primary"
                  size="sm"
                  disabled={isRunning}
                  onPress={onOpenSharedPrompt}
                  colors={colors}
                />
              ) : null}
              <ActionButton
                label={t("upstream.retryFetchBtn")}
                variant="secondary"
                size="sm"
                disabled={revalidating || loading || isRunning}
                onPress={onTestAndRefreshGit}
                colors={colors}
              />
            </>
          }
        />
      )}

      {/* Source info row */}
      <UpstreamSourceRow
        {...{
          compact,
          colors,
          activeExtends,
          kit,
          t,
          provenanceCounts,
          revalidating,
          loading,
          isRunning,
          onTestAndRefreshGit,
        }}
      />

      {/* Upstream Language Selector */}
      <UpstreamLanguageSelector
        {...{
          colors,
          compact,
          t,
          localeOptions,
          effectiveUpstreamLocale,
          writable,
          isRunning,
          setUpstreamLocaleDraft,
          baselineUpstreamLocale,
          upstreamPublish,
        }}
      />

      {upstreamLocaleDirty && activeExtends && (
        <UpstreamLanguageBanner
          {...{
            t,
            effectiveUpstreamLocale,
            colors,
            setUpstreamLocaleDraft,
            syncableHosts,
            publishUpstreamExtends,
            activeExtends,
          }}
        />
      )}

      {switchFormOpen && <UpstreamSwitchForm {...switchFormProps} isConnectingNew={false} />}

      {confirmDisconnect && (
        <DisconnectUpstreamBanner
          {...{
            t,
            canDisconnectDrop,
            colors,
            isRunning,
            publishUpstreamExtends,
            syncableHosts,
            setConfirmDisconnect,
          }}
        />
      )}

      {writable && !switchFormOpen && !confirmDisconnect && (
        <View
          style={{
            borderTopWidth: 1,
            borderTopColor: colors.border,
            paddingTop: 10,
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 8,
          }}
        >
          <ActionButton
            label={t("upstream.switchUpstreamBtn")}
            variant="secondary"
            size="sm"
            disabled={isRunning}
            onPress={openSwitchUpstreamForm}
            colors={colors}
          />
          <ActionButton
            label={t("upstream.disconnectAction")}
            variant="ghost"
            tone="danger"
            size="sm"
            disabled={isRunning}
            onPress={() => {
              setSwitchFormOpen(false);
              setConfirmDisconnect(true);
            }}
            colors={colors}
          />
        </View>
      )}
    </>
  );
}

interface UpstreamCardProps
  extends Pick<SettingsCardInputs, "draft" | "model" | "props" | "dirty" | "upstreamActions"> {
  kit: HubKitGetOutput;
  switchFormProps: Omit<React.ComponentProps<typeof UpstreamSwitchForm>, "isConnectingNew">;
}

export function UpstreamCard(inputs: UpstreamCardProps) {
  const {
    t,
    upstreamPublish,
    setUpstreamLocaleDraft,
    setSwitchFormOpen,
    setConfirmDisconnect,
    switchFormOpen,
    confirmDisconnect,
    upstreamLocale,
  } = inputs.draft;
  const {
    hasUpstream,
    rowPadH,
    upstreamWarningMsg,
    isRunning,
    provenanceCounts,
    localeOptions,
    canDisconnectDrop,
  } = inputs.model;
  const {
    colors,
    compact,
    onReloadKit,
    revalidating,
    loading,
    onTestAndRefreshGit,
    writable,
    onOpenSharedPrompt,
  } = inputs.props;
  const {
    activeExtends,
    effectiveUpstreamLocale,
    baselineUpstreamLocale,
    upstreamLocaleDirty,
    syncableHosts,
  } = inputs.dirty;
  const { publishUpstreamExtends, openSwitchUpstreamForm } = inputs.upstreamActions;
  const { kit, switchFormProps } = inputs;
  return (
    <HairlineList
      title={t("upstream.sectionTitle")}
      headerRight={
        hasUpstream ? (
          <StatusIndicator
            text={
              kit.upstream?.stale
                ? t("upstream.statusCachedOffline")
                : kit.upstream?.revision
                  ? t("devices.statusSynced")
                  : t("upstream.statusUnreachable")
            }
            tone={kit.upstream?.stale ? "warning" : kit.upstream?.revision ? "success" : "danger"}
            quietText={Boolean(!kit.upstream?.stale && kit.upstream?.revision)}
            colors={colors}
          />
        ) : (
          <QuietTag text={t("upstream.disconnectedBadge")} colors={colors} />
        )
      }
      colors={colors}
    >
      <View style={{ paddingHorizontal: rowPadH, paddingVertical: 12, gap: 12 }}>
        {upstreamPublish.isActive ? (
          <PublishProgressPanel
            state={upstreamPublish.state}
            colors={colors}
            compact={compact}
            onRetryAllFailed={() => void upstreamPublish.retryFailed()}
            onRetryHostWithAnchor={(sid) => void upstreamPublish.retryFailed(sid, true)}
            onRetryGit={() => void upstreamPublish.retryGit()}
            onReloadRemote={() => {
              void onReloadKit().then((ok) => {
                if (ok) {
                  setUpstreamLocaleDraft(null);
                  setSwitchFormOpen(false);
                  setConfirmDisconnect(false);
                  upstreamPublish.reset();
                }
              });
            }}
            onBackToEdit={
              !upstreamPublish.state.withGit || upstreamPublish.state.gitStatus === "error"
                ? () => upstreamPublish.reset()
                : undefined
            }
            onDoneClose={() => {
              setUpstreamLocaleDraft(null);
              setSwitchFormOpen(false);
              setConfirmDisconnect(false);
              upstreamPublish.reset();
            }}
            doneButtonLabel={t("common.done")}
          />
        ) : hasUpstream ? (
          <ConnectedUpstream
            {...{
              upstreamWarningMsg,
              colors,
              t,
              revalidating,
              loading,
              isRunning,
              onTestAndRefreshGit,
              compact,
              activeExtends,
              kit,
              provenanceCounts,
              localeOptions,
              effectiveUpstreamLocale,
              writable,
              setUpstreamLocaleDraft,
              baselineUpstreamLocale,
              upstreamPublish,
              upstreamLocaleDirty,
              syncableHosts,
              publishUpstreamExtends,
              switchFormOpen,
              switchFormProps,
              confirmDisconnect,
              canDisconnectDrop,
              setConfirmDisconnect,
              openSwitchUpstreamForm,
              setSwitchFormOpen,
              onOpenSharedPrompt,
            }}
          />
        ) : (
          <>
            <Text style={{ fontSize: 12, lineHeight: 18, color: colors.foregroundMuted }}>
              {t("upstream.standaloneHint")}
            </Text>
            {switchFormOpen ? (
              <UpstreamSwitchForm {...switchFormProps} isConnectingNew />
            ) : writable ? (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                <ActionButton
                  label={t("upstream.connectPaseoEngineeringBtn")}
                  variant="primary"
                  size="sm"
                  disabled={isRunning}
                  onPress={() =>
                    void publishUpstreamExtends(
                      {
                        repository: DEFAULT_UPSTREAM_REPOSITORY,
                        branch: DEFAULT_UPSTREAM_BRANCH,
                        locale: upstreamLocale,
                      },
                      syncableHosts.length > 0,
                      { commitMessage: "chore(kit): connect paseo-engineering upstream" },
                    )
                  }
                  colors={colors}
                />
                <ActionButton
                  label={t("upstream.customUpstreamBtn")}
                  variant="secondary"
                  size="sm"
                  disabled={isRunning}
                  onPress={openSwitchUpstreamForm}
                  colors={colors}
                />
              </View>
            ) : null}
          </>
        )}
      </View>
    </HairlineList>
  );
}
