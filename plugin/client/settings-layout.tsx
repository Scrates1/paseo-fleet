import type {
  createSettingsRepositoryActions,
  createUpstreamActions,
  useSettingsCardModel,
  useSettingsDirtyState,
  useSettingsDraftState,
} from "./settings-controller.ts";
import { AutoSyncCard, PolicySaveBanner, SharedToolsCard } from "./settings-policy-cards.tsx";
import { RepositoryCard } from "./settings-repository-card.tsx";
import { UpstreamCard } from "./settings-upstream-card.tsx";
import type { SettingsViewProps } from "./settings-view.tsx";

export interface SettingsCardInputs {
  draft: ReturnType<typeof useSettingsDraftState>;
  props: SettingsViewProps;
  model: ReturnType<typeof useSettingsCardModel>;
  dirty: ReturnType<typeof useSettingsDirtyState>;
  repoActions: ReturnType<typeof createSettingsRepositoryActions>;
  upstreamActions: ReturnType<typeof createUpstreamActions>;
}

export function renderSettingsCards(sources: SettingsCardInputs) {
  const {
    t,
    setSwitchRepoInput,
    setSwitchBranchInput,
    setSwitchError,
    switchRepoInput,
    switchError,
    switchBranchInput,
    switchLocaleInput,
    setSwitchLocaleInput,
    setSwitchFormOpen,
  } = sources.draft;
  const { colors, kit } = sources.props;
  const { isRunning, showPolicySaveBar, activeDraft, fieldInputStyle, localeOptions, showUpstreamCard } =
    sources.model;
  const { syncableHosts } = sources.dirty;

  const { submitSwitchUpstreamForm } = sources.upstreamActions;
  const mcpCard = <SharedToolsCard {...sources} />;

  const policySaveBanner = showPolicySaveBar ? <PolicySaveBanner {...sources} /> : null;

  const autoSyncCard = activeDraft ? <AutoSyncCard {...sources} activeDraft={activeDraft} /> : null;

  const repoCard = activeDraft ? (
    <RepositoryCard {...sources} activeDraft={activeDraft} kit={kit} />
  ) : null;

  const switchFormProps = {
    colors,
    t,
    isRunning,
    setSwitchRepoInput,
    setSwitchBranchInput,
    setSwitchError,
    switchRepoInput,
    fieldInputStyle,
    switchError,
    switchBranchInput,
    localeOptions,
    switchLocaleInput,
    setSwitchLocaleInput,
    setSwitchFormOpen,
    syncableHosts,
    submitSwitchUpstreamForm,
  };

  const upstreamCard =
    showUpstreamCard && kit ? (
      <UpstreamCard {...sources} kit={kit} switchFormProps={switchFormProps} />
    ) : null;
  return { mcpCard, repoCard, policySaveBanner, upstreamCard, autoSyncCard };
}
