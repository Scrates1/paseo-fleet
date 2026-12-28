import type {
  createRoleCommands,
  getRoleSaveOptions,
  useRoleDetails,
  useRoleDraft,
  useRoleHostDrafts,
  useRoleNavigation,
} from "./role-edit-controller.ts";
import { RoleAdvancedFields, RoleDefaultFields, RoleHostOverrides } from "./role-edit-fields.tsx";
import { RoleFooter, RoleHeaderActions, RoleLeaveBanner } from "./role-edit-navigation.tsx";
import type { RoleEditViewProps } from "./role-edit-view.tsx";
import { ActionButton, InlineBanner, QuietTag } from "./ui-primitives.tsx";

export interface RoleEditorInputs {
  draft: ReturnType<typeof useRoleDraft>;
  props: RoleEditViewProps;
  details: ReturnType<typeof useRoleDetails>;
  navigation: ReturnType<typeof useRoleNavigation>;
  options: ReturnType<typeof getRoleSaveOptions>;
  hosts: ReturnType<typeof useRoleHostDrafts>;
  commands: ReturnType<typeof createRoleCommands>;
}

export function renderRoleSections(sources: RoleEditorInputs) {
  const { isCreate, existingRole, t, setRoleForm, setFormError, publish, pendingLeave } = sources.draft;
  const { writable, colors, isCheckingWritable } = sources.props;
  const { isUpstreamRole, provenanceTag } = sources.details;
  const { sharedDirty } = sources.navigation;
  const { hasHostsSection } = sources.options;

  const provenanceBanner =
    !isCreate && existingRole && writable && isUpstreamRole && sharedDirty ? (
      <InlineBanner
        tone="accent"
        title={t("provenance.willSaveAsOverrideTitle")}
        message={t("provenance.willSaveAsOverrideBody")}
        colors={colors}
        actions={
          <ActionButton
            label={t("provenance.discardSharedChanges")}
            variant="secondary"
            size="sm"
            onPress={() => {
              sources.draft.changeKind();
              setRoleForm({ ...existingRole });
              setFormError(null);
            }}
            colors={colors}
          />
        }
      />
    ) : null;

  const nameAndDefaultFields = <RoleDefaultFields {...sources} existingRole={existingRole} />;

  const hostsSection =
    hasHostsSection && existingRole ? (
      <RoleHostOverrides {...sources} existingRole={existingRole} />
    ) : null;

  const descriptionAndAdvancedFields = <RoleAdvancedFields {...sources} existingRole={existingRole} />;

  const headerRight = !publish.isActive && !sources.props.returnTo ? (
    <RoleHeaderActions {...sources} existingRole={existingRole} />
  ) : undefined;

  const topBanner = pendingLeave ? (
    <RoleLeaveBanner {...sources} pendingLeave={pendingLeave} />
  ) : undefined;

  const footer = !publish.isActive ? <RoleFooter {...sources} existingRole={existingRole} /> : undefined;

  const titleAccessory = (
    <>
      {provenanceTag && <QuietTag text={provenanceTag.text} tone={provenanceTag.tone} colors={colors} />}
      {!writable && !isCheckingWritable && (
        <QuietTag text={t("common.readOnlyPreview")} colors={colors} />
      )}
    </>
  );
  return {
    titleAccessory,
    headerRight,
    topBanner,
    footer,
    provenanceBanner,
    nameAndDefaultFields,
    descriptionAndAdvancedFields,
    hostsSection,
  };
}
