import type { PluginTheme } from "@getpaseo/plugin";
import { Pressable, Text, View } from "react-native";
import type { HubKitGetOutput } from "../shared/contracts.ts";
import { shortRepo, shortSha } from "./fleet-model.ts";
import type { UpstreamLocale } from "./i18n.ts";
import type { TranslateFn } from "./i18n-resources.ts";
import type { RemoteKitUpdateNotice } from "./kit-store.ts";
import { ActionButton, InlineBanner, NO_FOCUS_RING_STYLE } from "./ui-primitives.tsx";

export function SharedPromptLeaveAndRemoteBanner(props: {
  t: TranslateFn;
  colors: PluginTheme["colors"];
  compact: boolean;
  confirmDiscardBack: boolean;
  isDirty: boolean;
  remoteUpdateNotice: RemoteKitUpdateNotice | null;
  onKeepEditing: () => void;
  onConfirmDiscardBack: () => void;
  onLoadLatest: () => void;
  onDismissRemoteUpdate: () => void;
}) {
  const {
    t,
    colors,
    compact,
    confirmDiscardBack,
    isDirty,
    remoteUpdateNotice,
    onKeepEditing,
    onConfirmDiscardBack,
    onLoadLatest,
    onDismissRemoteUpdate,
  } = props;
  if (!confirmDiscardBack && !remoteUpdateNotice) return null;
  const hPad = compact ? 14 : 28;
  return (
    <View>
      {confirmDiscardBack ? (
        <View
          style={{
            paddingHorizontal: hPad,
            paddingVertical: 10,
            backgroundColor: colors.surface2,
            borderBottomWidth: 1,
            borderColor: colors.statusWarning,
          }}
        >
          <View
            style={{
              width: "100%",
              maxWidth: compact ? undefined : 1040,
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 8,
            }}
          >
            <Text style={{ fontSize: 12, lineHeight: 18, color: colors.statusWarning }}>
              {t("sharedPrompt.discardBackConfirm")}
            </Text>
            <View style={{ flexDirection: "row", gap: 8 }}>
              <ActionButton
                label={t("common.keepEditing")}
                variant="secondary"
                size="sm"
                onPress={onKeepEditing}
                colors={colors}
              />
              <ActionButton
                label={t("common.discardAndBack")}
                testActionLabel={t("sharedPrompt.discardBackA11y")}
                variant="primary"
                size="sm"
                onPress={onConfirmDiscardBack}
                colors={colors}
              />
            </View>
          </View>
        </View>
      ) : null}

      {remoteUpdateNotice ? (
        <View style={{ paddingHorizontal: hPad, paddingTop: 10 }}>
          <View style={{ width: "100%", maxWidth: compact ? undefined : 1040 }}>
            <InlineBanner
              tone="accent"
              message={`${t("roles.remoteUpdatedShort", {
                rev: shortSha(remoteUpdateNotice.revision) ?? remoteUpdateNotice.revision,
              })}${isDirty ? t("skillEdit.remoteUpdateDirtySuffix") : ""}`}
              colors={colors}
              actions={
                <>
                  <ActionButton
                    label={isDirty ? t("skillEdit.discardAndLoadLatest") : t("common.loadLatest")}
                    variant="primary"
                    size="sm"
                    onPress={onLoadLatest}
                    colors={colors}
                  />
                  <ActionButton
                    label={t("common.later")}
                    variant="ghost"
                    size="sm"
                    onPress={onDismissRemoteUpdate}
                    colors={colors}
                  />
                </>
              }
            />
          </View>
        </View>
      ) : null}
    </View>
  );
}

function SharedPromptReadOnlyBanner(props: {
  t: TranslateFn;
  colors: PluginTheme["colors"];
  kit: HubKitGetOutput;
  isTrialMode: boolean;
  resolvedReadOnlyMsg: string | null;
  effectiveTrialLocale: UpstreamLocale;
  trialLocaleOptions: ReadonlyArray<{ id: UpstreamLocale; label: string }>;
  trialLocaleBusy: boolean;
  onSwitchTrialLocale?: (nextLocale: UpstreamLocale) => void;
  onConnectPrivateRepo?: () => void;
}) {
  const {
    t,
    colors,
    kit,
    isTrialMode,
    resolvedReadOnlyMsg,
    effectiveTrialLocale,
    trialLocaleOptions,
    trialLocaleBusy,
    onSwitchTrialLocale,
    onConnectPrivateRepo,
  } = props;
  if (!isTrialMode) {
    return resolvedReadOnlyMsg ? (
      <InlineBanner tone="warning" message={resolvedReadOnlyMsg} colors={colors} />
    ) : null;
  }
  return (
    <InlineBanner
      tone="accent"
      title={t("onboarding.trialBadge")}
      message={t("onboarding.trialBanner", { repo: shortRepo(kit.repository) })}
      colors={colors}
      actions={
        onSwitchTrialLocale || onConnectPrivateRepo ? (
          <>
            {onSwitchTrialLocale ? (
              <View
                style={{
                  flexDirection: "row",
                  padding: 2,
                  borderRadius: 7,
                  backgroundColor: colors.surface0,
                  borderWidth: 1,
                  borderColor: colors.border,
                  gap: 2,
                }}
              >
                {trialLocaleOptions.map((opt) => {
                  const selected = effectiveTrialLocale === opt.id;
                  return (
                    <Pressable
                      key={opt.id}
                      accessibilityRole="button"
                      accessibilityLabel={t("onboarding.trialLocaleSwitchA11y", {
                        locale: opt.label,
                      })}
                      accessibilityState={{ selected, disabled: trialLocaleBusy }}
                      disabled={trialLocaleBusy}
                      onPress={() => onSwitchTrialLocale(opt.id)}
                      style={{
                        paddingHorizontal: 8,
                        paddingVertical: 4,
                        borderRadius: 5,
                        backgroundColor: selected ? colors.surface2 : "transparent",
                        opacity: trialLocaleBusy ? 0.5 : 1,
                        ...NO_FOCUS_RING_STYLE,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 11,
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
            ) : null}
            {onConnectPrivateRepo ? (
              <ActionButton
                label={t("onboarding.trialBannerConnect")}
                testActionLabel={t("onboarding.connectPrivateRepoA11y")}
                variant="primary"
                size="sm"
                onPress={onConnectPrivateRepo}
                colors={colors}
              />
            ) : null}
          </>
        ) : undefined
      }
    />
  );
}

function SharedPromptOverrideSection(props: {
  t: TranslateFn;
  colors: PluginTheme["colors"];
  upstreamLabel: string;
  upstreamRaw: string | undefined;
  showUpstreamRaw: boolean;
  confirmResetUpstream: boolean;
  syncableCount: number;
  busy: boolean;
  onToggleUpstreamRaw: () => void;
  onAdoptUpstream: () => void;
  onRequestResetUpstream: () => void;
  onCancelResetUpstream: () => void;
  onConfirmResetUpstream: (withFleetPush: boolean) => void;
}) {
  const {
    t,
    colors,
    upstreamLabel,
    upstreamRaw,
    showUpstreamRaw,
    confirmResetUpstream,
    syncableCount,
    busy,
    onToggleUpstreamRaw,
    onAdoptUpstream,
    onRequestResetUpstream,
    onCancelResetUpstream,
    onConfirmResetUpstream,
  } = props;
  return (
    <View style={{ gap: 10 }}>
      <InlineBanner
        tone="neutral"
        title={t("sharedPrompt.overrideBannerTitle")}
        message={t("sharedPrompt.overrideBannerBody", { upstream: upstreamLabel })}
        colors={colors}
        actions={
          <>
            {upstreamRaw ? (
              <ActionButton
                label={
                  showUpstreamRaw
                    ? t("sharedPrompt.hideUpstreamRaw")
                    : t("sharedPrompt.viewUpstreamRaw")
                }
                variant="secondary"
                size="sm"
                onPress={onToggleUpstreamRaw}
                colors={colors}
              />
            ) : null}
            <ActionButton
              label={t("provenance.resetToUpstream")}
              variant="secondary"
              size="sm"
              disabled={busy}
              onPress={onRequestResetUpstream}
              colors={colors}
            />
          </>
        }
      />

      {showUpstreamRaw && upstreamRaw ? (
        <View
          style={{
            borderRadius: 10,
            backgroundColor: colors.surface1,
            borderWidth: 1,
            borderColor: colors.border,
            overflow: "hidden",
          }}
        >
          <View
            style={{
              paddingHorizontal: 12,
              paddingVertical: 8,
              backgroundColor: colors.surface2,
              borderBottomWidth: 1,
              borderBottomColor: colors.border,
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 8,
            }}
          >
            <Text style={{ fontSize: 12, fontWeight: "600", color: colors.foregroundMuted }}>
              {t("sharedPrompt.upstreamRawHeader", { upstream: upstreamLabel })}
            </Text>
            <ActionButton
              label={t("sharedPrompt.fillIntoEditor")}
              variant="secondary"
              size="sm"
              disabled={busy}
              onPress={onAdoptUpstream}
              colors={colors}
            />
          </View>
          <View style={{ padding: 12 }}>
            <Text
              selectable
              style={{
                fontFamily: "monospace",
                fontSize: 12,
                lineHeight: 19,
                color: colors.foregroundMuted,
              }}
            >
              {upstreamRaw}
            </Text>
          </View>
        </View>
      ) : null}

      {confirmResetUpstream ? (
        <InlineBanner
          tone="warning"
          title={t("sharedPrompt.resetConfirmTitle")}
          message={t("sharedPrompt.resetConfirmBody", { upstream: upstreamLabel })}
          colors={colors}
          actions={
            <>
              <ActionButton
                label={t("common.cancel")}
                variant="ghost"
                size="sm"
                disabled={busy}
                onPress={onCancelResetUpstream}
                colors={colors}
              />
              {syncableCount > 0 ? (
                <ActionButton
                  label={t("provenance.resetInRepoOnly")}
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  onPress={() => onConfirmResetUpstream(false)}
                  colors={colors}
                />
              ) : null}
              <ActionButton
                label={
                  syncableCount > 0
                    ? t("provenance.resetAndSync", { count: syncableCount })
                    : t("provenance.resetToUpstream")
                }
                variant="primary"
                size="sm"
                disabled={busy}
                onPress={() => onConfirmResetUpstream(syncableCount > 0)}
                colors={colors}
              />
            </>
          }
        />
      ) : null}
    </View>
  );
}

export function SharedPromptStatusBanners(props: {
  t: TranslateFn;
  colors: PluginTheme["colors"];
  kit: HubKitGetOutput | null;
  writable: boolean;
  isDirty: boolean;
  isDroppedWarning: boolean;
  droppedSkills: readonly string[];
  upstreamLabel: string;
  isTrialMode: boolean;
  resolvedReadOnlyMsg: string | null;
  effectiveTrialLocale: UpstreamLocale;
  trialLocaleOptions: ReadonlyArray<{ id: UpstreamLocale; label: string }>;
  trialLocaleBusy: boolean;
  showUpstreamRaw: boolean;
  confirmResetUpstream: boolean;
  syncableCount: number;
  busy: boolean;
  onSwitchTrialLocale?: (nextLocale: UpstreamLocale) => void;
  onConnectPrivateRepo?: () => void;
  onResetDraft: () => void;
  onToggleUpstreamRaw: () => void;
  onAdoptUpstream: () => void;
  onNavigateToSkills?: () => void;
  onRequestResetUpstream: () => void;
  onCancelResetUpstream: () => void;
  onConfirmResetUpstream: (withFleetPush: boolean) => void;
}) {
  const {
    t,
    colors,
    kit,
    writable,
    isDirty,
    isDroppedWarning,
    droppedSkills,
    upstreamLabel,
    isTrialMode,
    resolvedReadOnlyMsg,
    effectiveTrialLocale,
    trialLocaleOptions,
    trialLocaleBusy,
    showUpstreamRaw,
    confirmResetUpstream,
    syncableCount,
    busy,
    onSwitchTrialLocale,
    onConnectPrivateRepo,
    onResetDraft,
    onToggleUpstreamRaw,
    onAdoptUpstream,
    onNavigateToSkills,
    onRequestResetUpstream,
    onCancelResetUpstream,
    onConfirmResetUpstream,
  } = props;
  if (!kit) return null;

  if (!writable) {
    return (
      <SharedPromptReadOnlyBanner
        t={t}
        colors={colors}
        kit={kit}
        isTrialMode={isTrialMode}
        resolvedReadOnlyMsg={resolvedReadOnlyMsg}
        effectiveTrialLocale={effectiveTrialLocale}
        trialLocaleOptions={trialLocaleOptions}
        trialLocaleBusy={trialLocaleBusy}
        onSwitchTrialLocale={onSwitchTrialLocale}
        onConnectPrivateRepo={onConnectPrivateRepo}
      />
    );
  }

  if (isDroppedWarning) {
    return (
      <InlineBanner
        tone="warning"
        title={t("sharedPrompt.droppedBannerTitle")}
        message={
          droppedSkills.length > 0
            ? t("sharedPrompt.droppedBannerWithSkills", { skills: droppedSkills.join(", ") })
            : t("sharedPrompt.droppedBannerFallback")
        }
        colors={colors}
        actions={
          <>
            {kit.upstreamAppendSystemPrompt ? (
              <ActionButton
                label={t("sharedPrompt.editFromUpstreamBtn")}
                variant="primary"
                size="sm"
                disabled={busy}
                onPress={onAdoptUpstream}
                colors={colors}
              />
            ) : null}
            {onNavigateToSkills ? (
              <ActionButton
                label={t("sharedPrompt.goEnableSkillsBtn")}
                variant="secondary"
                size="sm"
                disabled={busy}
                onPress={onNavigateToSkills}
                colors={colors}
              />
            ) : null}
          </>
        }
      />
    );
  }

  if (kit.appendSystemPromptOrigin === "upstream") {
    return isDirty ? (
      <InlineBanner
        tone="accent"
        title={t("sharedPrompt.willSaveOverrideTitle")}
        message={t("sharedPrompt.willSaveOverrideBody")}
        colors={colors}
        actions={
          <ActionButton
            label={t("common.discardChanges")}
            variant="secondary"
            size="sm"
            disabled={busy}
            onPress={onResetDraft}
            colors={colors}
          />
        }
      />
    ) : (
      <InlineBanner
        tone="neutral"
        title={t("sharedPrompt.inheritedNoticeTitle")}
        message={t("sharedPrompt.inheritedNoticeBody", { upstream: upstreamLabel })}
        colors={colors}
      />
    );
  }

  if (kit.appendSystemPromptOrigin === "override") {
    return (
      <SharedPromptOverrideSection
        t={t}
        colors={colors}
        upstreamLabel={upstreamLabel}
        upstreamRaw={kit.upstreamAppendSystemPrompt}
        showUpstreamRaw={showUpstreamRaw}
        confirmResetUpstream={confirmResetUpstream}
        syncableCount={syncableCount}
        busy={busy}
        onToggleUpstreamRaw={onToggleUpstreamRaw}
        onAdoptUpstream={onAdoptUpstream}
        onRequestResetUpstream={onRequestResetUpstream}
        onCancelResetUpstream={onCancelResetUpstream}
        onConfirmResetUpstream={onConfirmResetUpstream}
      />
    );
  }

  return null;
}
