import React, { type ReactNode } from "react";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  ScrollView,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import type { EnrollmentPolicy } from "../shared/settings.ts";
import { useFleetTranslation } from "./i18n.ts";
import { usePolicyDraft } from "./use-policy-draft.ts";

export interface SettingsScreenProps extends Partial<PluginSurfaceProps> {
  embedded?: boolean;
  sectionOrder?: "source-first" | "policy-first";
  mcpSlot?: ReactNode;
  gitStatusSlot?: ReactNode;
  onOpenStudio?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onSaved?: (saved: EnrollmentPolicy) => void;
}

/**
 * Native Paseo Settings Screen (`addSettingsScreen('policy')`).
 * Shares all validation, CAS conflict protection, and save/reset logic via `usePolicyDraft`.
 */
export function SettingsScreen(props?: SettingsScreenProps) {
  const { t } = useFleetTranslation();
  const embedded = Boolean(props?.embedded);
  const policy = usePolicyDraft({
    onDirtyChange: props?.onDirtyChange,
    onSaved: props?.onSaved,
    t,
  });
  const { state } = policy;

  const Container: any = embedded ? React.Fragment : ScrollView;

  if (state.status === "loading") {
    return (
      <Container>
        <SettingsSection title={t("settings.policyScreenTitle")}>
          <SettingsCard>
            <SettingsRow label={t("settings.loadingPolicy")} />
          </SettingsCard>
        </SettingsSection>
      </Container>
    );
  }

  if (state.status === "error") {
    return (
      <Container>
        <SettingsSection title={t("settings.policyScreenTitle")}>
          <SettingsCard>
            <SettingsAction
              label={t("settings.loadPolicyFailed")}
              error={state.error}
              actionLabel={t("common.reload")}
              onPress={() => void state.reload()}
            />
          </SettingsCard>
        </SettingsSection>
      </Container>
    );
  }

  if (state.status === "invalid") {
    return (
      <Container>
        <SettingsSection title={t("settings.policyScreenTitle")}>
          <SettingsCard>
            <SettingsAction
              label={t("settings.invalidPolicyTitle")}
              hint={t("settings.invalidPolicyHint")}
              error={state.error}
              actionLabel={t("settings.resetToDefault")}
              disabled={state.saving}
              onPress={() => void state.reset()}
            />
            <SettingsAction
              label={t("settings.reloadFromServer")}
              actionLabel={t("common.reload")}
              disabled={state.saving}
              onPress={() => void state.reload()}
            />
          </SettingsCard>
        </SettingsSection>
      </Container>
    );
  }

  const activeDraft = policy.activeDraft!;
  const { validation, dirty, externalChanged, displayedSaveError, inputKeyPrefix } = policy;

  const sourceSection = (
    <SettingsSection title={t("settings.repoSectionTitle")}>
      <SettingsCard>
        <SettingsInput
          key={`${inputKeyPrefix}:repo`}
          label={t("settings.repoLabel")}
          hint={t("settings.repoHint")}
          initialValue={activeDraft.repository}
          error={validation.errors.repository ?? null}
          disabled={state.saving}
          onChangeText={(repository) => policy.patchDraft({ repository })}
        />
        <SettingsInput
          key={`${inputKeyPrefix}:branch`}
          label={t("settings.branchLabel")}
          hint={t("settings.branchHint")}
          initialValue={activeDraft.branch}
          error={validation.errors.branch ?? null}
          disabled={state.saving}
          onChangeText={(branch) => policy.patchDraft({ branch })}
        />
      </SettingsCard>
      {props?.gitStatusSlot ?? null}
    </SettingsSection>
  );

  const policySection = (
    <SettingsSection title={t("settings.autoSyncSectionTitle")}>
      <SettingsCard>
        <SettingsSwitch
          label={t("settings.autoSyncLabel")}
          hint={t("settings.autoSyncHint")}
          value={activeDraft.hubAutoPush}
          disabled={state.saving}
          onValueChange={(hubAutoPush) => policy.patchDraft({ hubAutoPush })}
        />
        <SettingsInput
          key={`${inputKeyPrefix}:interval`}
          label={t("settings.intervalLabel")}
          hint={t("settings.intervalHint")}
          initialValue={activeDraft.intervalText}
          disabled={!activeDraft.hubAutoPush || state.saving}
          error={validation.errors.interval ?? null}
          onChangeText={(intervalText) => policy.patchDraft({ intervalText })}
        />
      </SettingsCard>
    </SettingsSection>
  );

  const saveSection =
    dirty || externalChanged || Boolean(displayedSaveError) ? (
      <SettingsSection title={t("settings.saveSectionTitle")}>
        <SettingsCard>
          <SettingsAction
            label={
              externalChanged
                ? t("settings.externalChangedTitle")
                : t("settings.dirtyTitle")
            }
            hint={
              externalChanged
                ? t("settings.externalChangedHint")
                : t("settings.dirtyHint")
            }
            error={displayedSaveError}
            actionLabel={state.saving ? t("common.saving") : t("settings.saveChanges")}
            disabled={!policy.canSave}
            onPress={() => void policy.saveChanges()}
          />
          {dirty && !externalChanged && (
            <SettingsAction
              label={t("settings.discardDraftTitle")}
              actionLabel={t("settings.discardDraftAction")}
              disabled={state.saving}
              onPress={policy.resetToSaved}
            />
          )}
          {(externalChanged || displayedSaveError) && (
            <SettingsAction
              label={t("settings.reloadLatestTitle")}
              hint={t("settings.reloadLatestHint")}
              actionLabel={t("settings.reloadLatestAction")}
              disabled={state.saving}
              onPress={() => void policy.reloadLatest()}
            />
          )}
        </SettingsCard>
      </SettingsSection>
    ) : null;

  const policyFirst = props?.sectionOrder === "policy-first";
  const studioSection = !embedded ? (
    <SettingsSection title={t("surface.productName")}>
      <SettingsCard>
        {props?.onOpenStudio ? (
          <SettingsAction
            label={t("settings.openStudioTitle")}
            hint={t("settings.openStudioHint")}
            actionLabel={t("settings.openStudioBtn")}
            onPress={props.onOpenStudio}
          />
        ) : (
          <SettingsRow
            label={t("settings.openStudioTitle")}
            hint={t("settings.openStudioShortcutHint")}
          />
        )}
      </SettingsCard>
    </SettingsSection>
  ) : null;

  return (
    <Container>
      {studioSection}
      {policyFirst ? (
        <>
          {props?.mcpSlot ?? null}
          {policySection}
          {sourceSection}
          {saveSection}
        </>
      ) : (
        <>
          {sourceSection}
          {policySection}
          {saveSection}
        </>
      )}
    </Container>
  );
}
