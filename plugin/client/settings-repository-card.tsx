import { TextInput } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import type { HubKitGetOutput } from "../shared/contracts.ts";
import { formatLocalTime, shortRepo, shortSha } from "./fleet-model.ts";
import type { TranslateFn } from "./i18n.ts";
import { KitInitCard, type KitInitDraftState } from "./kit-init-card.tsx";
import type { InitKitRepoOptions } from "./kit-store.ts";
import type { SettingsCardInputs } from "./settings-layout.tsx";
import type { SettingsViewProps } from "./settings-view.tsx";
import { ActionButton, HairlineList, StatusIndicator } from "./ui-primitives.tsx";
import type { DraftPolicy, usePolicyDraft } from "./use-policy-draft.ts";

interface RepositoryConnectionStatusProps {
  compact: SettingsViewProps["compact"];
  savedRepoConfigured: boolean;
  t: TranslateFn;
  needsInit: NonNullable<SettingsViewProps["needsInit"]>;
  kit: HubKitGetOutput | null;
  loadError: SettingsViewProps["loadError"];
  loading: SettingsViewProps["loading"];
  writable: SettingsViewProps["writable"];
  isCheckingWritable: SettingsViewProps["isCheckingWritable"];
  colors: SettingsViewProps["colors"];
  locale: string;
  revalidating: SettingsViewProps["revalidating"];
  isRunning: boolean;
  initBusy: boolean;
  onTestAndRefreshGit: SettingsViewProps["onTestAndRefreshGit"];
}

function RepositoryConnectionStatus({
  compact,
  savedRepoConfigured,
  t,
  needsInit,
  kit,
  loadError,
  loading,
  writable,
  isCheckingWritable,
  colors,
  locale,
  revalidating,
  isRunning,
  initBusy,
  onTestAndRefreshGit,
}: RepositoryConnectionStatusProps) {
  return (
    <View
      style={{
        flexDirection: "row",
        justifyContent: "space-between",
        alignItems: "center",
        flexWrap: "wrap",
        gap: 8,
      }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 8,
          flex: compact ? undefined : 1,
          minWidth: 0,
        }}
      >
        <StatusIndicator
          text={
            !savedRepoConfigured
              ? t("settings.repoStatusUnconfigured")
              : needsInit
                ? t("settings.repoStatusNeedsInit")
                : !kit
                  ? loadError && !loading
                    ? t("settings.repoStatusFailed")
                    : t("settings.repoStatusChecking")
                  : writable
                    ? t("settings.repoStatusWritable")
                    : isCheckingWritable
                      ? t("settings.repoStatusCheckingWrite")
                      : kit.stale
                        ? t("settings.repoStatusStale")
                        : kit.readOnlyCode === "TRIAL_UPSTREAM_ONLY"
                          ? t("onboarding.trialBadge")
                          : t("settings.repoStatusReadOnly")
          }
          tone={
            !savedRepoConfigured
              ? "warning"
              : needsInit
                ? "accent"
                : !kit && loadError && !loading
                  ? "danger"
                  : writable
                    ? "success"
                    : isCheckingWritable || kit?.readOnlyCode === "TRIAL_UPSTREAM_ONLY"
                      ? "accent"
                      : kit
                        ? "warning"
                        : "neutral"
          }
          quietText={savedRepoConfigured && writable}
          colors={colors}
        />
        {savedRepoConfigured && kit?.baseRevision && (
          <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>
            {`${shortRepo(kit.repository)} · #${shortSha(kit.baseRevision)}${
              kit.fetchedAt ? ` · ${formatLocalTime(kit.fetchedAt, t, locale)}` : ""
            }`}
          </Text>
        )}
      </View>
      <ActionButton
        label={revalidating || loading ? t("common.checking") : t("settings.testAndRefreshBtn")}
        testActionLabel={t("settings.testAndRefreshA11y")}
        variant="secondary"
        size="sm"
        disabled={!savedRepoConfigured || revalidating || loading || isRunning || initBusy}
        onPress={onTestAndRefreshGit}
        colors={colors}
      />
    </View>
  );
}

interface RepositorySetupProps {
  colors: SettingsViewProps["colors"];
  rowPadH: number;
  compact: SettingsViewProps["compact"];
  savedRepoConfigured: boolean;
  t: TranslateFn;
  needsInit: NonNullable<SettingsViewProps["needsInit"]>;
  kit: HubKitGetOutput | null;
  loadError: SettingsViewProps["loadError"];
  loading: SettingsViewProps["loading"];
  writable: SettingsViewProps["writable"];
  isCheckingWritable: SettingsViewProps["isCheckingWritable"];
  locale: string;
  revalidating: SettingsViewProps["revalidating"];
  isRunning: boolean;
  initBusy: boolean;
  onTestAndRefreshGit: SettingsViewProps["onTestAndRefreshGit"];
  onInitRepo: SettingsViewProps["onInitRepo"];
  initKind: Exclude<SettingsViewProps["initKind"], undefined>;
  initError: Exclude<SettingsViewProps["initError"], undefined>;
  initErrorCode: Exclude<SettingsViewProps["initErrorCode"], undefined>;
  policySaving: boolean;
  policy: ReturnType<typeof usePolicyDraft>;
  initDraft: KitInitDraftState;
  handleInitRepoFromCard: (opts?: InitKitRepoOptions) => Promise<unknown>;
  trialSaving: boolean;
  handleQuickTryUpstream: () => Promise<void>;
  resolvedReadOnlyMsg: string | null;
}

function RepositorySetup({
  colors,
  rowPadH,
  compact,
  savedRepoConfigured,
  t,
  needsInit,
  kit,
  loadError,
  loading,
  writable,
  isCheckingWritable,
  locale,
  revalidating,
  isRunning,
  initBusy,
  onTestAndRefreshGit,
  onInitRepo,
  initKind,
  initError,
  initErrorCode,
  policySaving,
  policy,
  initDraft,
  handleInitRepoFromCard,
  trialSaving,
  handleQuickTryUpstream,
  resolvedReadOnlyMsg,
}: RepositorySetupProps) {
  return (
    <View
      style={{
        borderTopWidth: 1,
        borderTopColor: colors.border,
        paddingHorizontal: rowPadH,
        paddingVertical: 11,
        backgroundColor: colors.surface0,
        gap: 10,
      }}
    >
      <RepositoryConnectionStatus
        {...{
          compact,
          savedRepoConfigured,
          t,
          needsInit,
          kit,
          loadError,
          loading,
          writable,
          isCheckingWritable,
          colors,
          locale,
          revalidating,
          isRunning,
          initBusy,
          onTestAndRefreshGit,
        }}
      />

      {savedRepoConfigured && needsInit && onInitRepo && (
        <KitInitCard
          t={t}
          initKind={initKind}
          initBusy={initBusy}
          initError={initError}
          initErrorCode={initErrorCode}
          disabled={policySaving || policy.dirty}
          draft={initDraft}
          compact={compact}
          colors={colors}
          onInitRepo={handleInitRepoFromCard}
        />
      )}

      {!savedRepoConfigured && (
        <View style={{ gap: 8 }}>
          <Text style={{ fontSize: 12, lineHeight: 17, color: colors.foregroundMuted }}>
            {t("settings.unconfiguredFooterHint")}
          </Text>
          {/* Quick-Try Footer Strip */}
          <View
            style={{
              borderTopWidth: 1,
              borderTopColor: colors.border,
              paddingTop: 8,
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 8,
            }}
          >
            <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>
              {t("onboarding.noPrivateRepoYet")}
            </Text>
            <ActionButton
              label={trialSaving ? t("onboarding.tryUpstreamSaving") : t("onboarding.tryUpstreamAction")}
              testActionLabel={t("onboarding.tryUpstreamA11y")}
              variant="secondary"
              size="sm"
              disabled={policySaving || trialSaving}
              onPress={() => void handleQuickTryUpstream()}
              colors={colors}
            />
          </View>
        </View>
      )}

      {savedRepoConfigured &&
        !needsInit &&
        ((!kit && !loading && loadError) ||
          (kit && !writable && !isCheckingWritable && resolvedReadOnlyMsg)) && (
          <Text
            style={{
              fontSize: 12,
              lineHeight: 17,
              color: !kit && loadError ? colors.statusDanger : colors.statusWarning,
            }}
          >
            {!kit && loadError ? loadError : resolvedReadOnlyMsg}
          </Text>
        )}
    </View>
  );
}

interface RepositoryCardProps
  extends Pick<SettingsCardInputs, "model" | "props" | "draft" | "repoActions"> {
  activeDraft: DraftPolicy;
  kit: HubKitGetOutput | null;
}

export function RepositoryCard(inputs: RepositoryCardProps) {
  const {
    emphasizeRepoCard,
    savedRepoConfigured,
    rowPadH,
    policySaving,
    fieldInputStyle,
    isRunning,
    resolvedReadOnlyMsg,
  } = inputs.model;
  const {
    colors,
    compact,
    needsInit = false,
    loadError,
    loading,
    writable,
    isCheckingWritable,
    revalidating,
    initBusy = false,
    onTestAndRefreshGit,
    onInitRepo,
    initKind = null,
    initError = null,
    initErrorCode = null,
  } = inputs.props;
  const { t, policy, setPostConnectBanner, locale, initDraft, trialSaving } = inputs.draft;
  const { handleInitRepoFromCard, handleQuickTryUpstream } = inputs.repoActions;
  const { activeDraft, kit } = inputs;
  return (
    <View
      style={
        emphasizeRepoCard
          ? {
              borderWidth: 2,
              borderColor: colors.accent,
              borderRadius: 12,
              padding: compact ? 10 : 14,
              backgroundColor: colors.surface1,
              gap: 10,
            }
          : undefined
      }
    >
      {emphasizeRepoCard && (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 8,
          }}
        >
          <Text style={{ fontSize: 13, fontWeight: "700", color: colors.accent }}>
            {!savedRepoConfigured
              ? t("onboarding.step1Header")
              : needsInit
                ? t("onboarding.step2Header")
                : t("settings.repoSectionTitle")}
          </Text>
          <StatusIndicator
            text={
              !savedRepoConfigured
                ? t("onboarding.stepRequiredBadge")
                : needsInit
                  ? t("onboarding.stepInitReadyBadge")
                  : t("onboarding.stepCurrentBadge")
            }
            tone="accent"
            colors={colors}
          />
        </View>
      )}

      {!savedRepoConfigured && (
        <View
          style={{
            borderRadius: 8,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.surface0,
            paddingHorizontal: 12,
            paddingVertical: 10,
            gap: 5,
          }}
        >
          <Text style={{ fontSize: 12, fontWeight: "600", color: colors.foreground }}>
            {t("onboarding.firstRunGuideTitle")}
          </Text>
          <Text style={{ fontSize: 12, lineHeight: 18, color: colors.foregroundMuted }}>
            {t("onboarding.firstRunGuideStep1")}
          </Text>
          <Text style={{ fontSize: 12, lineHeight: 18, color: colors.foregroundMuted }}>
            {t("onboarding.firstRunGuideStep2")}
          </Text>
        </View>
      )}

      <HairlineList
        title={emphasizeRepoCard ? undefined : t("settings.repoSectionTitle")}
        colors={colors}
      >
        <View
          style={{
            paddingHorizontal: rowPadH,
            paddingVertical: 12,
            gap: 6,
          }}
        >
          <Text style={{ fontSize: 13, fontWeight: "600", color: colors.foreground }}>
            {t("settings.repoLabel")}
          </Text>
          <Text style={{ fontSize: 12, lineHeight: 17, color: colors.foregroundMuted }}>
            {t("settings.repoShortHint")}
          </Text>
          <TextInput
            key={`${policy.inputKeyPrefix}:repo`}
            value={activeDraft.repository}
            editable={!policySaving}
            onChangeText={(repository: string) => {
              setPostConnectBanner(null);
              policy.patchDraft({ repository });
            }}
            placeholder={t("settings.repoPlaceholder")}
            placeholderTextColor={colors.foregroundMuted}
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel={t("settings.repoLabel")}
            style={fieldInputStyle(
              Boolean(policy.validation.errors.repository),
              policySaving,
              !savedRepoConfigured && !activeDraft.repository.trim(),
            )}
          />
          {policy.validation.errors.repository && (
            <Text style={{ fontSize: 12, color: colors.statusDanger }}>
              {policy.validation.errors.repository}
            </Text>
          )}
        </View>

        <View
          style={{
            borderTopWidth: 1,
            borderTopColor: colors.border,
            paddingHorizontal: rowPadH,
            paddingVertical: 12,
            flexDirection: compact ? "column" : "row",
            alignItems: compact ? "stretch" : "center",
            justifyContent: "space-between",
            gap: compact ? 8 : 16,
          }}
        >
          <View style={{ flex: compact ? undefined : 1, minWidth: 0, gap: 3 }}>
            <Text style={{ fontSize: 13, fontWeight: "600", color: colors.foreground }}>
              {t("settings.branchLabel")}
            </Text>
            <Text style={{ fontSize: 12, lineHeight: 17, color: colors.foregroundMuted }}>
              {t("settings.branchHint")}
            </Text>
            {policy.validation.errors.branch && (
              <Text style={{ fontSize: 12, color: colors.statusDanger }}>
                {policy.validation.errors.branch}
              </Text>
            )}
          </View>
          <View style={{ width: compact ? undefined : 200 }}>
            <TextInput
              key={`${policy.inputKeyPrefix}:branch`}
              value={activeDraft.branch}
              editable={!policySaving}
              onChangeText={(branch: string) => policy.patchDraft({ branch })}
              placeholder="main"
              placeholderTextColor={colors.foregroundMuted}
              autoCapitalize="none"
              autoCorrect={false}
              accessibilityLabel={t("settings.branchLabel")}
              style={fieldInputStyle(Boolean(policy.validation.errors.branch), policySaving)}
            />
          </View>
        </View>

        {/* Integrated Git connectivity status footer */}
        <RepositorySetup
          {...{
            colors,
            rowPadH,
            compact,
            savedRepoConfigured,
            t,
            needsInit,
            kit,
            loadError,
            loading,
            writable,
            isCheckingWritable,
            locale,
            revalidating,
            isRunning,
            initBusy,
            onTestAndRefreshGit,
            onInitRepo,
            initKind,
            initError,
            initErrorCode,
            policySaving,
            policy,
            initDraft,
            handleInitRepoFromCard,
            trialSaving,
            handleQuickTryUpstream,
            resolvedReadOnlyMsg,
          }}
        />
      </HairlineList>
    </View>
  );
}
