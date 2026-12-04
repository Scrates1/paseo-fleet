import React, { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { Markdown, ScrollView, TextInput, copyText } from "@getpaseo/plugin/client/ui";
import {
  sanitizeCommitMessage,
  utf8ByteLength,
  type HubKitGetOutput,
  type KitItemOrigin,
  type KitSkillItem,
} from "../shared/contracts.ts";
import type { Rpc } from "../shared/remote-ops.ts";
import { shortRepo, shortSha, type HostViewModel, type HubSourceInfo } from "./fleet-model.ts";
import { resolveReadOnlyMessage, useFleetTranslation, type UpstreamLocale } from "./i18n.ts";
import {
  countLines,
  createNewSkillTemplate,
  formatBytes,
  normalizeSkillMarkdown,
  parseSkillFrontmatter,
  validateSkillDraft,
} from "./kit-model.ts";
import type {
  HostPushExecutor,
  KitPublishInputDraft,
  PushTargetSpec,
} from "./kit-publish-runner.ts";
import type { RemoteKitUpdateNotice } from "./kit-store.ts";
import { DetailPageLayout } from "./detail-page-layout.tsx";
import { PublishProgressPanel } from "./publish-progress-panel.tsx";
import { useKitPublishController } from "./use-kit-publish.ts";
import {
  ActionButton,
  InlineBanner,
  QuietTag,
  SectionHeader,
  StatusIndicator,
  provenanceTagForOrigin,
} from "./ui-primitives.tsx";

export type SkillEditorMode = "edit" | "split" | "preview";

const useDeferredValueSafe: <T>(value: T) => T =
  typeof (React as any).useDeferredValue === "function"
    ? (React as any).useDeferredValue
    : (value) => value;

export interface SkillEditorBodyProps {
  originalName: string | null; // null = create new skill
  initialDraft?: { name: string; skillMd: string } | null;
  kit: HubKitGetOutput | null;
  skills: readonly KitSkillItem[];
  writable: boolean;
  hostModels: readonly HostViewModel[];
  remoteUpdateNotice: RemoteKitUpdateNotice | null;
  rpc: Rpc;
  compact: boolean;
  canvasWidth?: number;
  colors: PluginTheme["colors"];
  closeHandlerRef: { current: (() => void) | null };
  onClose: () => void;
  onDuplicateSkill?: (skill: KitSkillItem) => void;
  onConnectPrivateRepo?: () => void;
  trialLocale?: UpstreamLocale;
  trialLocaleBusy?: boolean;
  onSwitchTrialLocale?: (nextLocale: UpstreamLocale) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onPublishBusyChange: (busy: boolean) => void;
  onGitPublished: (kit: HubKitGetOutput, hubSource: HubSourceInfo) => void;
  onPushHost: HostPushExecutor;
  onReloadKit: () => Promise<boolean>;
  onApplyRemoteUpdate: () => void;
  onDismissRemoteUpdate: () => void;
  toast: { show: (message: string) => void; error: (message: string) => void };
}

type SkillConfirmAction = null | "delete" | "hide" | "reset";

/**
 * Full-canvas Skill Editor with pinned top/bottom bars, live Markdown split preview,
 * upstream provenance CoW flows, and delta-first publishes (omitting `profiles` everywhere).
 */
export function SkillEditorBody({
  originalName,
  initialDraft,
  kit,
  skills,
  writable,
  hostModels,
  remoteUpdateNotice,
  rpc,
  compact,
  canvasWidth,
  colors,
  closeHandlerRef,
  onClose,
  onDuplicateSkill,
  onConnectPrivateRepo,
  trialLocale,
  trialLocaleBusy = false,
  onSwitchTrialLocale,
  onDirtyChange,
  onPublishBusyChange,
  onGitPublished,
  onPushHost,
  onReloadKit,
  onApplyRemoteUpdate,
  onDismissRemoteUpdate,
  toast,
}: SkillEditorBodyProps) {
  const { t, upstreamLocale } = useFleetTranslation();
  const effectiveTrialLocale: UpstreamLocale =
    trialLocale ?? kit?.upstream?.locale ?? upstreamLocale;
  const trialLocaleOptions: ReadonlyArray<{ id: UpstreamLocale; label: string }> = [
    { id: "en", label: t("onboarding.trialLocaleEn") },
    { id: "zh-CN", label: t("onboarding.trialLocaleZh") },
  ];
  const isCreate = originalName === null;
  const existingSkill = useMemo(
    () => (originalName ? skills.find((s) => s.name === originalName) ?? null : null),
    [originalName, skills],
  );
  const hydratedNameRef = useRef<string | null>(existingSkill?.name ?? null);

  const hasUpstream = Boolean(kit?.extends || kit?.upstream);
  const skillOrigin: KitItemOrigin | undefined =
    !isCreate && existingSkill ? existingSkill.origin : undefined;
  const isUpstreamSkill = hasUpstream && skillOrigin === "upstream";
  const isOverrideSkill = hasUpstream && skillOrigin === "override";
  const isPrivateSkill = !isCreate && !isUpstreamSkill && !isOverrideSkill;

  const canSplit =
    !compact && writable && (canvasWidth === undefined || canvasWidth === 0 || canvasWidth >= 900);

  const [skillName, setSkillName] = useState(
    () => originalName ?? initialDraft?.name ?? "",
  );
  const [skillMd, setSkillMd] = useState(() =>
    originalName
      ? (existingSkill?.skillMd ?? "")
      : (initialDraft?.skillMd ?? createNewSkillTemplate("new-skill", t)),
  );
  const [editorMode, setEditorMode] = useState<SkillEditorMode>(() =>
    !writable || isUpstreamSkill ? "preview" : canSplit ? "split" : "edit",
  );
  const userSelectedModeRef = useRef(false);
  const prevWritableRef = useRef(writable);
  const [templateDirty, setTemplateDirty] = useState(() =>
    Boolean(originalName || initialDraft?.skillMd),
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<SkillConfirmAction>(null);
  const [confirmDiscardBack, setConfirmDiscardBack] = useState(false);

  const publish = useKitPublishController({
    rpc,
    onPublishBusyChange,
    onGitPublished,
    onPushHost,
    toast,
    t,
  });

  // Hydrate if skill arrives after cold mount.
  useEffect(() => {
    if (isCreate || !existingSkill) return;
    if (hydratedNameRef.current === existingSkill.name) return;
    hydratedNameRef.current = existingSkill.name;
    setSkillName(existingSkill.name);
    setSkillMd(existingSkill.skillMd);
    setTemplateDirty(true);
    if (hasUpstream && existingSkill.origin === "upstream" && !userSelectedModeRef.current) {
      setEditorMode("preview");
    }
  }, [isCreate, existingSkill, hasUpstream]);

  // Upgrade out of read-only preview once background write-probe confirms writable (for non-upstream skills).
  useEffect(() => {
    const wasWritable = prevWritableRef.current;
    prevWritableRef.current = writable;
    if (!wasWritable && writable && !userSelectedModeRef.current && !isUpstreamSkill) {
      setEditorMode(canSplit ? "split" : "edit");
    }
  }, [writable, canSplit, isUpstreamSkill]);

  const deferredSkillMd = useDeferredValueSafe(skillMd);
  const normalizedSkillMd = useMemo(() => normalizeSkillMarkdown(skillMd), [skillMd]);
  const skillStats = useMemo(
    () => ({
      bytes: utf8ByteLength(skillMd),
      lines: countLines(skillMd),
    }),
    [skillMd],
  );
  const parsedPreview = useMemo(() => parseSkillFrontmatter(deferredSkillMd), [deferredSkillMd]);

  const isDirty = useMemo(() => {
    if (isCreate) return Boolean(skillName.trim() || templateDirty);
    if (!existingSkill) return false;
    return normalizeSkillMarkdown(existingSkill.skillMd) !== normalizedSkillMd;
  }, [isCreate, skillName, templateDirty, existingSkill, normalizedSkillMd]);

  const activeDirty =
    isDirty && (publish.state.phase === "idle" || publish.state.phase === "error");

  useEffect(() => {
    onDirtyChange?.(activeDirty);
    return () => {
      onDirtyChange?.(false);
    };
  }, [activeDirty, onDirtyChange]);

  useEffect(() => {
    if (confirmDiscardBack && !activeDirty) {
      setConfirmDiscardBack(false);
    }
  }, [confirmDiscardBack, activeDirty]);

  const requestClose = () => {
    if (publish.isRunning) {
      toast.error(t("skillEdit.busyWaitError"));
      return;
    }
    if (activeDirty) {
      setConfirmDiscardBack(true);
      return;
    }
    onClose();
  };

  useEffect(() => {
    closeHandlerRef.current = requestClose;
    return () => {
      closeHandlerRef.current = null;
    };
  }, [publish.isRunning, activeDirty, onClose, toast]);

  const syncableHosts = useMemo(
    () =>
      hostModels.filter(
        (m) => !m.excluded && m.online && m.host.hasRealServerId && !m.hubPushPaused,
      ),
    [hostModels],
  );

  const provenanceTag = provenanceTagForOrigin(skillOrigin, hasUpstream, t);
  const isTrialMode = kit?.readOnlyCode === "TRIAL_UPSTREAM_ONLY";
  const resolvedReadOnlyMsg = kit
    ? resolveReadOnlyMessage(kit.readOnlyCode, kit.readOnlyReason, t)
    : null;
  const upstreamLabel = kit?.extends?.repository
    ? shortRepo(kit.extends.repository)
    : kit?.upstream?.repository
      ? shortRepo(kit.upstream.repository)
      : t("surface.companionName");

  async function executeSave(withFleetPush: boolean, forceFreezeOverride = false) {
    if (publish.isRunning || !kit) return;
    if (!writable || !kit.baseRevision) {
      setFormError(resolvedReadOnlyMsg ?? t("skillEdit.readOnlyCannotSave"));
      return;
    }
    const trimmedName = skillName.trim();
    const hiddenSkillNames = (kit.disabledUpstreamSkills ?? []).map((s) => s.name);
    if (trimmedName !== originalName && hiddenSkillNames.includes(trimmedName)) {
      setFormError(t("validation.skill.nameHiddenDuplicate", { name: trimmedName }));
      return;
    }
    const err = validateSkillDraft(
      trimmedName,
      skillMd,
      [...skills.map((s) => s.name), ...hiddenSkillNames],
      originalName ?? undefined,
      t,
    );
    if (err) {
      setFormError(err);
      return;
    }
    const normalizedMd = normalizeSkillMarkdown(skillMd);
    // Delta-first CoW skill publish: OMIT `profiles`!
    const publishInput: KitPublishInputDraft = {
      baseRevision: kit.baseRevision,
      enablePaseoTools: kit.enablePaseoTools,
      upsertedSkills: [{ name: trimmedName, skillMd: normalizedMd }],
      deletedSkills: [],
      commitMessage: sanitizeCommitMessage(
        originalName
          ? forceFreezeOverride
            ? `chore(kit): override skill ${trimmedName}`
            : `chore(kit): update skill ${trimmedName}`
          : `chore(kit): add skill ${trimmedName}`,
      ),
    };
    const targets: PushTargetSpec[] = withFleetPush
      ? syncableHosts.map((m) => ({ serverId: m.host.serverId, label: m.host.label }))
      : [];
    setFormError(null);
    setConfirmAction(null);
    setConfirmDiscardBack(false);

    await publish.run({
      publishInput,
      targets,
      successToast: forceFreezeOverride
        ? targets.length > 0
          ? t("provenance.convertedOverrideAndSynced", {
              name: trimmedName,
              count: targets.length,
            })
          : t("provenance.convertedOverrideOnly", { name: trimmedName })
        : targets.length > 0
          ? t("skillEdit.savedNamedAndSynced", { name: trimmedName, count: targets.length })
          : t("skillEdit.savedNamedOnly", { name: trimmedName }),
      retrySuccessToast: t("skillEdit.saveRetrySuccess"),
      onAllSucceeded: onClose,
    });
  }

  async function executeDelete(withFleetPush: boolean) {
    if (publish.isRunning || !kit || !kit.baseRevision || !originalName || skills.length <= 1) {
      return;
    }
    const delName = originalName;
    // Delta-first CoW skill delete: OMIT `profiles`!
    const publishInput: KitPublishInputDraft = {
      baseRevision: kit.baseRevision,
      enablePaseoTools: kit.enablePaseoTools,
      upsertedSkills: [],
      deletedSkills: [delName],
      commitMessage: sanitizeCommitMessage(`chore(kit): remove skill ${delName}`),
    };
    const targets: PushTargetSpec[] = withFleetPush
      ? syncableHosts.map((m) => ({ serverId: m.host.serverId, label: m.host.label }))
      : [];
    setConfirmAction(null);
    setConfirmDiscardBack(false);

    await publish.run({
      publishInput,
      targets,
      successToast:
        targets.length > 0
          ? t("skillEdit.deletedNamedAndSynced", { name: delName, count: targets.length })
          : t("skillEdit.deletedNamedOnly", { name: delName }),
      retrySuccessToast: t("skillEdit.deleteRetrySuccess"),
      onAllSucceeded: onClose,
    });
  }

  async function executeResetToUpstream(withFleetPush: boolean) {
    if (publish.isRunning || !kit || !kit.baseRevision || !originalName || !writable) return;
    const targetName = originalName;
    const publishInput: KitPublishInputDraft = {
      baseRevision: kit.baseRevision,
      enablePaseoTools: kit.enablePaseoTools,
      upsertedSkills: [],
      deletedSkills: [],
      resetSkills: [targetName],
      commitMessage: sanitizeCommitMessage(`chore(kit): reset skill ${targetName} to upstream`),
    };
    const targets: PushTargetSpec[] = withFleetPush
      ? syncableHosts.map((m) => ({ serverId: m.host.serverId, label: m.host.label }))
      : [];
    setConfirmAction(null);
    setConfirmDiscardBack(false);

    await publish.run({
      publishInput,
      targets,
      successToast:
        targets.length > 0
          ? t("skillEdit.resetNamedAndSynced", { name: targetName, count: targets.length })
          : t("skillEdit.resetNamedOnly", { name: targetName }),
      retrySuccessToast: t("skillEdit.resetRetrySuccess"),
      onAllSucceeded: onClose,
    });
  }

  async function executeHideUpstream(withFleetPush: boolean) {
    if (
      publish.isRunning ||
      !kit ||
      !kit.baseRevision ||
      !originalName ||
      !writable ||
      skills.length <= 1
    ) {
      return;
    }
    const hideName = originalName;
    const nextDisabled = [
      ...new Set([...(kit.disabledUpstreamSkills ?? []).map((s) => s.name), hideName]),
    ];
    const publishInput: KitPublishInputDraft = {
      baseRevision: kit.baseRevision,
      enablePaseoTools: kit.enablePaseoTools,
      upsertedSkills: [],
      deletedSkills: [],
      disabledUpstreamSkills: nextDisabled,
      commitMessage: sanitizeCommitMessage(`chore(kit): hide upstream skill ${hideName}`),
    };
    const targets: PushTargetSpec[] = withFleetPush
      ? syncableHosts.map((m) => ({ serverId: m.host.serverId, label: m.host.label }))
      : [];
    setConfirmAction(null);
    setConfirmDiscardBack(false);

    await publish.run({
      publishInput,
      targets,
      successToast:
        targets.length > 0
          ? t("skillEdit.hiddenNamedAndSynced", { name: hideName, count: targets.length })
          : t("skillEdit.hiddenNamedOnly", { name: hideName }),
      retrySuccessToast: t("skillEdit.hideRetrySuccess"),
      onAllSucceeded: onClose,
    });
  }

  function handleCopySkill() {
    void copyText(skillMd)
      .then(() => toast.show(t("skillEdit.copiedMarkdown")))
      .catch(() => toast.error(t("common.copyFailed")));
  }

  // P0-1 parity: never unmount active PublishProgressPanel mid-delete!
  if (!publish.isActive && !isCreate && !kit) {
    return (
      <View
        style={{
          flex: 1,
          backgroundColor: colors.surface0,
          padding: 28,
          alignItems: "center",
          justifyContent: "center",
          gap: 10,
        }}
      >
        <ActivityIndicator size="small" color={colors.accent} />
        <Text style={{ fontSize: 13, color: colors.foregroundMuted }}>
          {t("skillEdit.loadingSkillContent")}
        </Text>
      </View>
    );
  }

  if (!publish.isActive && !isCreate && !existingSkill) {
    return (
      <DetailPageLayout
        backLabel={t("skillEdit.backLabelArrow")}
        backTestLabel={t("skillEdit.backLabelA11y")}
        onBack={onClose}
        title={originalName || t("skills.title")}
        compact={compact}
        colors={colors}
      >
        <InlineBanner
          tone="neutral"
          title={t("skillEdit.missingSkillTitle")}
          message={t("skillEdit.missingSkillBody")}
          colors={colors}
          actions={
            <ActionButton
              label={t("skillEdit.backLabelA11y")}
              variant="primary"
              size="sm"
              onPress={onClose}
              colors={colors}
            />
          }
        />
      </DetailPageLayout>
    );
  }

  const effectiveMode: SkillEditorMode = !writable
    ? "preview"
    : editorMode === "split" && !canSplit
      ? "edit"
      : editorMode;
  const isSplitActive = effectiveMode === "split" && !publish.isActive;
  const bytes = skillStats.bytes;
  const overLimit = bytes > 256 * 1024;
  const companionFiles = existingSkill?.companionFiles ?? [];
  const canRemoveOrHide = Boolean(writable && !isCreate && skills.length > 1);
  const canSave = !overLimit && (isCreate ? Boolean(skillName.trim() && skillMd.trim()) : isDirty);
  const isSavingAsOverride = isUpstreamSkill && isDirty;
  const modeChoices: readonly SkillEditorMode[] = canSplit
    ? (["edit", "split", "preview"] as const)
    : (["edit", "preview"] as const);
  const hPad = compact ? 14 : 28;

  const provenanceBanner =
    !isCreate && existingSkill && writable ? (
      isUpstreamSkill ? (
        isDirty ? (
          <InlineBanner
            tone="accent"
            title={t("provenance.willSaveAsOverrideTitle")}
            message={t("provenance.willSaveSkillOverrideBody")}
            colors={colors}
            actions={
              <ActionButton
                label={t("provenance.discardSharedChanges")}
                variant="secondary"
                size="sm"
                onPress={() => {
                  setSkillMd(existingSkill.skillMd);
                  setFormError(null);
                }}
                colors={colors}
              />
            }
          />
        ) : (
          <InlineBanner
            tone="neutral"
            title={t("provenance.inheritedDetail")}
            message={t("provenance.inheritedSkillNotice")}
            colors={colors}
            actions={
              <>
                {effectiveMode === "preview" ? (
                  <ActionButton
                    label={t("provenance.editAsOverride")}
                    variant="secondary"
                    size="sm"
                    onPress={() => {
                      userSelectedModeRef.current = true;
                      setEditorMode(canSplit ? "split" : "edit");
                    }}
                    colors={colors}
                  />
                ) : (
                  <ActionButton
                    label={t("provenance.freezeAsOverride")}
                    variant="secondary"
                    size="sm"
                    disabled={publish.isRunning}
                    onPress={() => void executeSave(syncableHosts.length > 0, true)}
                    colors={colors}
                  />
                )}
                {onDuplicateSkill && (
                  <ActionButton
                    label={t("provenance.duplicateAsPrivate")}
                    variant="ghost"
                    size="sm"
                    disabled={publish.isRunning}
                    onPress={() => onDuplicateSkill(existingSkill)}
                    colors={colors}
                  />
                )}
              </>
            }
          />
        )
      ) : isOverrideSkill ? (
        <InlineBanner
          tone="accent"
          title={t("provenance.overrideDetail")}
          message={t("provenance.overrideDetachedNotice")}
          colors={colors}
          actions={
            <>
              <ActionButton
                label={t("provenance.resetToUpstream")}
                variant="secondary"
                size="sm"
                disabled={publish.isRunning}
                onPress={() => setConfirmAction("reset")}
                colors={colors}
              />
              {onDuplicateSkill && (
                <ActionButton
                  label={t("provenance.duplicateAsPrivate")}
                  variant="ghost"
                  size="sm"
                  disabled={publish.isRunning}
                  onPress={() => onDuplicateSkill(existingSkill)}
                  colors={colors}
                />
              )}
            </>
          }
        />
      ) : null
    ) : null;

  const headerRight = !publish.isActive ? (
    <>
      {activeDirty && (
        <StatusIndicator text={t("common.unsavedChanges")} tone="accent" colors={colors} />
      )}
      {writable ? (
        <View
          style={{
            flexDirection: "row",
            padding: 2,
            borderRadius: 8,
            backgroundColor: colors.surface0,
            borderWidth: 1,
            borderColor: colors.border,
            gap: 2,
          }}
        >
          {modeChoices.map((m) => {
            const active = effectiveMode === m;
            return (
              <Pressable
                key={m}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                onPress={() => {
                  userSelectedModeRef.current = true;
                  setEditorMode(m);
                }}
                style={{
                  paddingHorizontal: 11,
                  paddingVertical: 4,
                  borderRadius: 6,
                  backgroundColor: active ? colors.surface2 : "transparent",
                }}
              >
                <Text
                  style={{
                    fontSize: 12,
                    fontWeight: active ? "600" : "400",
                    color: active ? colors.foreground : colors.foregroundMuted,
                  }}
                >
                  {m === "edit"
                    ? t("skillEdit.modeEdit")
                    : m === "split"
                      ? t("skillEdit.modeSplit")
                      : t("skillEdit.modePreview")}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : (
        <QuietTag text={t("common.readOnlyPreview")} colors={colors} />
      )}
      <ActionButton
        label={t("skillEdit.copyRaw")}
        variant="secondary"
        size="sm"
        onPress={handleCopySkill}
        colors={colors}
      />
    </>
  ) : undefined;

  const topBanner =
    confirmDiscardBack || (remoteUpdateNotice && !publish.isActive) ? (
      <View>
        {confirmDiscardBack && (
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
                maxWidth: compact ? undefined : 1280,
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 8,
              }}
            >
              <Text style={{ fontSize: 12, lineHeight: 18, color: colors.statusWarning }}>
                {t("skillEdit.discardBackConfirm")}
              </Text>
              <View style={{ flexDirection: "row", gap: 8 }}>
                <ActionButton
                  label={t("common.keepEditing")}
                  variant="secondary"
                  size="sm"
                  onPress={() => setConfirmDiscardBack(false)}
                  colors={colors}
                />
                <ActionButton
                  label={t("common.discardAndBack")}
                  testActionLabel={t("skillEdit.discardBackA11y")}
                  variant="primary"
                  size="sm"
                  onPress={() => {
                    setConfirmDiscardBack(false);
                    onClose();
                  }}
                  colors={colors}
                />
              </View>
            </View>
          </View>
        )}
        {remoteUpdateNotice && !publish.isActive && (
          <View style={{ paddingHorizontal: hPad, paddingTop: 10 }}>
            <View style={{ width: "100%", maxWidth: compact ? undefined : 1280 }}>
              <InlineBanner
                tone="accent"
                message={`${t("roles.remoteUpdatedShort", {
                  rev: shortSha(remoteUpdateNotice.revision) ?? remoteUpdateNotice.revision,
                })}${isDirty ? t("skillEdit.remoteUpdateDirtySuffix") : ""}`}
                colors={colors}
                actions={
                  <>
                    <ActionButton
                      label={
                        isDirty ? t("skillEdit.discardAndLoadLatest") : t("common.loadLatest")
                      }
                      variant="primary"
                      size="sm"
                      onPress={() => {
                        onApplyRemoteUpdate();
                        onClose();
                      }}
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
        )}
      </View>
    ) : undefined;

  const skillNameSection = isCreate ? (
    <View style={{ gap: 6 }}>
      <SectionHeader
        title={t("skillEdit.slugLabel")}
        right={
          <Text style={{ fontSize: 11, color: colors.foregroundMuted }}>
            {t("skillEdit.slugFormatHint")}
          </Text>
        }
        colors={colors}
      />
      <TextInput
        value={skillName}
        onChangeText={(text: string) => {
          setSkillName(text);
          setFormError(null);
          if (!templateDirty) {
            setSkillMd(createNewSkillTemplate(text.trim() || "new-skill", t));
          }
        }}
        placeholder={t("skillEdit.slugInputPlaceholder")}
        placeholderTextColor={colors.foregroundMuted}
        autoCapitalize="none"
        autoCorrect={false}
        style={{
          fontSize: 14,
          color: colors.foreground,
          backgroundColor: colors.surface1,
          borderWidth: 1,
          borderColor: colors.border,
          borderRadius: 10,
          paddingHorizontal: 12,
          paddingVertical: 9,
        }}
      />
    </View>
  ) : null;

  const previewBody = (
    <View style={{ gap: 10 }}>
      {parsedPreview.hasFrontmatter && (
        <View
          style={{
            paddingBottom: 10,
            borderBottomWidth: 1,
            borderBottomColor: colors.border,
            gap: 4,
          }}
        >
          <Text style={{ fontSize: 15, fontWeight: "600", color: colors.foreground }}>
            {parsedPreview.name || skillName || t("skillEdit.previewFallbackTitle")}
          </Text>
          {parsedPreview.description ? (
            <Text style={{ fontSize: 12, lineHeight: 18, color: colors.foregroundMuted }}>
              {parsedPreview.description}
            </Text>
          ) : null}
        </View>
      )}
      <Markdown>
        {parsedPreview.body || skillMd || t("skillEdit.emptyMarkdownPlaceholder")}
      </Markdown>
    </View>
  );

  const metaStatsText = `${t("skills.lineCount", { count: skillStats.lines })}${t("common.dotSeparator")}${formatBytes(bytes)} / 256 KB`;

  const metaBar = (
    <View
      style={{
        borderTopWidth: 1,
        borderTopColor: colors.border,
        paddingTop: 8,
        flexDirection: "row",
        justifyContent: "space-between",
        alignItems: "center",
        flexWrap: "wrap",
        gap: 6,
      }}
    >
      <Text
        style={{
          fontSize: 11,
          color: overLimit ? colors.statusDanger : colors.foregroundMuted,
        }}
      >
        {metaStatsText}
      </Text>
      {companionFiles.length > 0 && (
        <Text style={{ fontSize: 11, color: colors.foregroundMuted }}>
          {t("skillEdit.companionReadOnlyBar", { count: companionFiles.length })}
        </Text>
      )}
    </View>
  );

  const alertsBlock = (
    <>
      {confirmAction === "reset" && originalName && (
        <InlineBanner
          tone="warning"
          title={t("provenance.resetConfirmTitle")}
          message={t("provenance.resetConfirmBody", { upstream: upstreamLabel })}
          colors={colors}
          actions={
            <>
              <ActionButton
                label={t("common.copyBackup")}
                variant="secondary"
                size="sm"
                onPress={handleCopySkill}
                colors={colors}
              />
              <ActionButton
                label={t("common.cancel")}
                variant="ghost"
                size="sm"
                onPress={() => setConfirmAction(null)}
                colors={colors}
              />
              {syncableHosts.length > 0 && (
                <ActionButton
                  label={t("provenance.resetInRepoOnly")}
                  variant="secondary"
                  size="sm"
                  onPress={() => void executeResetToUpstream(false)}
                  colors={colors}
                />
              )}
              <ActionButton
                label={
                  syncableHosts.length > 0
                    ? t("provenance.resetAndSync", { count: syncableHosts.length })
                    : t("provenance.resetToUpstream")
                }
                variant="primary"
                size="sm"
                onPress={() => void executeResetToUpstream(syncableHosts.length > 0)}
                colors={colors}
              />
            </>
          }
        />
      )}
      {formError && (
        <Text style={{ fontSize: 12, lineHeight: 18, color: colors.statusDanger }}>{formError}</Text>
      )}
    </>
  );

  const footerConfirmBanner =
    confirmAction === "hide" && originalName ? (
      <InlineBanner
        tone="warning"
        title={t("provenance.hideConfirmTitle")}
        message={t("provenance.hideConfirmBody")}
        colors={colors}
        actions={
          <>
            <ActionButton
              label={t("common.cancel")}
              variant="secondary"
              size="sm"
              onPress={() => setConfirmAction(null)}
              colors={colors}
            />
            {syncableHosts.length > 0 && (
              <ActionButton
                label={t("provenance.hideInRepoOnly")}
                variant="secondary"
                size="sm"
                onPress={() => void executeHideUpstream(false)}
                colors={colors}
              />
            )}
            <ActionButton
              label={
                syncableHosts.length > 0
                  ? t("provenance.hideAndSync", { count: syncableHosts.length })
                  : t("provenance.hideUpstreamItem")
              }
              variant="primary"
              tone="danger"
              size="sm"
              onPress={() => void executeHideUpstream(syncableHosts.length > 0)}
              colors={colors}
            />
          </>
        }
      />
    ) : confirmAction === "delete" && originalName ? (
      <InlineBanner
        tone="danger"
        title={t("skillEdit.deleteModalTitle", { name: originalName })}
        message={
          companionFiles.length > 0
            ? t("skillEdit.deleteModalWithCompanions", {
                files: companionFiles.join(t("common.listJoinSeparator")),
              })
            : t("skillEdit.deleteModalBody")
        }
        colors={colors}
        actions={
          <>
            <ActionButton
              label={t("common.cancel")}
              variant="secondary"
              size="sm"
              onPress={() => setConfirmAction(null)}
              colors={colors}
            />
            {syncableHosts.length > 0 && (
              <ActionButton
                label={t("roleEdit.deleteFromRepoOnly")}
                variant="secondary"
                size="sm"
                onPress={() => void executeDelete(false)}
                colors={colors}
              />
            )}
            <ActionButton
              label={
                syncableHosts.length > 0
                  ? t("roleEdit.deleteAndSync", { count: syncableHosts.length })
                  : t("roleEdit.confirmDelete")
              }
              testActionLabel={t("skillEdit.confirmDeleteSkillA11y", { name: originalName })}
              variant="primary"
              tone="danger"
              size="sm"
              onPress={() => void executeDelete(syncableHosts.length > 0)}
              colors={colors}
            />
          </>
        }
      />
    ) : null;

  const footer =
    !publish.isActive && writable ? (
      <>
        {footerConfirmBanner}
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 8,
          }}
        >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          {!isCreate && (isUpstreamSkill || isOverrideSkill) && (
            <>
              <ActionButton
                label={t("provenance.hideUpstreamItem")}
                testActionLabel={`${t("provenance.hideUpstreamItem")} ${originalName ?? ""}`}
                variant="ghost"
                tone="danger"
                size="sm"
                disabled={!canRemoveOrHide || publish.isRunning}
                onPress={() => setConfirmAction("hide")}
                colors={colors}
              />
              {!canRemoveOrHide && (
                <Text style={{ fontSize: 11, color: colors.foregroundMuted }}>
                  {t("common.keepAtLeastOne")}
                </Text>
              )}
            </>
          )}
          {!isCreate && isPrivateSkill && (
            <>
              <ActionButton
                label={t("skillEdit.deleteSkill")}
                testActionLabel={t("skillEdit.deleteSkillA11y", { name: originalName ?? "" })}
                variant="ghost"
                tone="danger"
                size="sm"
                disabled={!canRemoveOrHide || publish.isRunning}
                onPress={() => setConfirmAction("delete")}
                colors={colors}
              />
              {!canRemoveOrHide && (
                <Text style={{ fontSize: 11, color: colors.foregroundMuted }}>
                  {t("common.keepAtLeastOne")}
                </Text>
              )}
            </>
          )}
        </View>
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          <ActionButton
            label={t("common.cancel")}
            variant="secondary"
            disabled={publish.isRunning}
            onPress={requestClose}
            colors={colors}
          />
          {syncableHosts.length > 0 && (
            <ActionButton
              label={
                isSavingAsOverride ? t("skillEdit.saveOverrideRepoOnly") : t("skillEdit.saveOnly")
              }
              variant="secondary"
              disabled={!canSave || publish.isRunning}
              onPress={() => void executeSave(false)}
              colors={colors}
            />
          )}
          <ActionButton
            label={
              isSavingAsOverride
                ? syncableHosts.length > 0
                  ? t("skillEdit.saveAsOverrideAndSync", { count: syncableHosts.length })
                  : t("skillEdit.saveAsOverride")
                : syncableHosts.length > 0
                  ? t("skillEdit.saveAndSync", { count: syncableHosts.length })
                  : t("skillEdit.saveOnly")
            }
            testActionLabel={t("skillEdit.saveAndSyncSkillA11y")}
            variant="primary"
            disabled={!canSave || publish.isRunning}
            onPress={() => void executeSave(syncableHosts.length > 0)}
            colors={colors}
          />
        </View>
        </View>
      </>
    ) : !publish.isActive ? (
      <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
        <ActionButton label={t("common.back")} variant="secondary" onPress={onClose} colors={colors} />
      </View>
    ) : undefined;

  const readOnlyOrTrialBanner =
    !writable && kit ? (
      isTrialMode ? (
        <InlineBanner
          tone="accent"
          title={t("onboarding.trialBadge")}
          message={t("onboarding.trialBanner", { repo: shortRepo(kit.repository) })}
          colors={colors}
          actions={
            onSwitchTrialLocale || onConnectPrivateRepo ? (
              <>
                {onSwitchTrialLocale && (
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
                )}
                {onConnectPrivateRepo && (
                  <ActionButton
                    label={t("onboarding.trialBannerConnect")}
                    testActionLabel={t("onboarding.connectPrivateRepoA11y")}
                    variant="primary"
                    size="sm"
                    onPress={onConnectPrivateRepo}
                    colors={colors}
                  />
                )}
              </>
            ) : undefined
          }
        />
      ) : resolvedReadOnlyMsg ? (
        <InlineBanner tone="warning" message={resolvedReadOnlyMsg} colors={colors} />
      ) : null
    ) : null;

  return (
    <DetailPageLayout
      backLabel={t("skillEdit.backLabelArrow")}
      backTestLabel={t("skillEdit.backLabelA11y")}
      backDisabled={publish.isRunning}
      onBack={requestClose}
      title={isCreate ? t("skillEdit.addTitle") : originalName || t("skillEdit.editFallbackTitle")}
      titleAccessory={
        provenanceTag ? (
          <QuietTag text={provenanceTag.text} tone={provenanceTag.tone} colors={colors} />
        ) : undefined
      }
      headerRight={headerRight}
      topBanner={topBanner}
      footer={footer}
      scrollable={!isSplitActive}
      compact={compact}
      colors={colors}
    >
      {publish.isActive ? (
        <View style={{ width: "100%", maxWidth: 780 }}>
          <PublishProgressPanel
            state={publish.state}
            colors={colors}
            compact={compact}
            onRetryAllFailed={() => void publish.retryFailed()}
            onRetryHostWithAnchor={(sid) => void publish.retryFailed(sid, true)}
            onRetryGit={() => void publish.retryGit()}
            onCopyBackup={handleCopySkill}
            onReloadRemote={() => {
              void onReloadKit().then((ok) => {
                if (ok) {
                  publish.reset();
                  onClose();
                }
              });
            }}
            onBackToEdit={
              !publish.state.withGit || publish.state.gitStatus === "error"
                ? () => publish.reset()
                : undefined
            }
            onDoneClose={() => {
              publish.reset();
              onClose();
            }}
            doneButtonLabel={t("skillEdit.backLabelA11y")}
          />
        </View>
      ) : isSplitActive ? (
        <>
          {readOnlyOrTrialBanner}
          {provenanceBanner}
          {skillNameSection}
          <Text style={{ fontSize: 12, lineHeight: 18, color: colors.foregroundMuted }}>
            {t("skillEdit.splitHint")}
          </Text>

          <View style={{ flex: 1, minHeight: 0, flexDirection: "row", gap: 16 }}>
            {/* Left Split Pane: Markdown Source */}
            <View
              style={{
                flex: 1,
                minWidth: 0,
                minHeight: 0,
                borderRadius: 10,
                backgroundColor: colors.surface1,
                borderWidth: 1,
                borderColor: overLimit ? colors.statusDanger : colors.border,
                overflow: "hidden",
              }}
            >
              <View
                style={{
                  paddingHorizontal: 14,
                  paddingVertical: 8,
                  borderBottomWidth: 1,
                  borderBottomColor: colors.border,
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <Text style={{ fontSize: 12, fontWeight: "600", color: colors.foregroundMuted }}>
                  {t("skillEdit.markdownSourceHeader")}
                </Text>
                <Text
                  style={{
                    fontSize: 11,
                    color: overLimit ? colors.statusDanger : colors.foregroundMuted,
                  }}
                >
                  {metaStatsText}
                </Text>
              </View>
              <ScrollView
                style={{ flex: 1 }}
                contentContainerStyle={{ padding: 14 }}
                keyboardShouldPersistTaps="handled"
              >
                <TextInput
                  value={skillMd}
                  onChangeText={(text: string) => {
                    setSkillMd(text);
                    setTemplateDirty(true);
                    setFormError(null);
                  }}
                  multiline
                  textAlignVertical="top"
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder={t("skillEdit.markdownPlaceholder")}
                  placeholderTextColor={colors.foregroundMuted}
                  style={{
                    fontSize: 13,
                    lineHeight: 20,
                    color: colors.foreground,
                    minHeight: 380,
                  }}
                />
              </ScrollView>
            </View>

            {/* Right Split Pane: Live Markdown Preview */}
            <View
              style={{
                flex: 1,
                minWidth: 0,
                minHeight: 0,
                borderRadius: 10,
                backgroundColor: colors.surface1,
                borderWidth: 1,
                borderColor: colors.border,
                overflow: "hidden",
              }}
            >
              <View
                style={{
                  paddingHorizontal: 14,
                  paddingVertical: 8,
                  borderBottomWidth: 1,
                  borderBottomColor: colors.border,
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <Text style={{ fontSize: 12, fontWeight: "600", color: colors.foregroundMuted }}>
                  {t("skillEdit.livePreviewHeader")}
                </Text>
                {companionFiles.length > 0 && (
                  <Text style={{ fontSize: 11, color: colors.foregroundMuted }}>
                    {t("skillEdit.companionReadOnlyShort", { count: companionFiles.length })}
                  </Text>
                )}
              </View>
              <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 14 }}>
                {previewBody}
              </ScrollView>
            </View>
          </View>

          {alertsBlock}
        </>
      ) : (
        <>
          {readOnlyOrTrialBanner}
          {provenanceBanner}
          {skillNameSection}
          <Text style={{ fontSize: 12, lineHeight: 18, color: colors.foregroundMuted }}>
            {t("skillEdit.singlePaneHint")}
          </Text>

          <View
            style={{
              borderRadius: 10,
              backgroundColor: colors.surface1,
              borderWidth: 1,
              borderColor: overLimit ? colors.statusDanger : colors.border,
              padding: 14,
              gap: 10,
            }}
          >
            {effectiveMode === "edit" && writable ? (
              <TextInput
                value={skillMd}
                onChangeText={(text: string) => {
                  setSkillMd(text);
                  setTemplateDirty(true);
                  setFormError(null);
                }}
                multiline
                textAlignVertical="top"
                autoCapitalize="none"
                autoCorrect={false}
                placeholder={t("skillEdit.markdownPlaceholder")}
                placeholderTextColor={colors.foregroundMuted}
                style={{
                  fontSize: 13,
                  lineHeight: 20,
                  color: colors.foreground,
                  minHeight: compact ? 260 : 440,
                }}
              />
            ) : (
              <View style={{ minHeight: compact ? 200 : 280 }}>{previewBody}</View>
            )}
            {metaBar}
          </View>

          {alertsBlock}
        </>
      )}
    </DetailPageLayout>
  );
}
