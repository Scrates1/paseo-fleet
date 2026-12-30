import type { PluginHandlerContext, PluginSettings } from "@getpaseo/plugin/server";
import type * as c from "../shared/contracts.ts";
import type { PolicySchema } from "../shared/settings.ts";
import type { EnrollmentLeaseCoordinator, HostOverrideStore, ObservationStore } from "./coordinator.ts";
import type {
  FetchHubSnapshotOptions,
  GitWriteProbeResult,
  HubSnapshot,
  InitHubKitOptions,
  InitHubKitResult,
  ProbeGitWriteAccessOptions,
  PublishHubKitOptions,
  PublishHubKitResult,
} from "./hub-sync.ts";
import type { PluginVersionChecker } from "./version-check.ts";

export type PaseoApi = PluginHandlerContext["paseo"];

export interface HubHostItem {
  registrationId: string | null;
  serverId: string | null;
  label: string;
  status: "online" | "offline" | "connecting" | "error" | "disabled";
  enabled: boolean;
  isSelf: boolean;
  autoAligning?: boolean;
  targetDescription?: string;
  lastOnlineAt?: string | null;
  errorMessage?: string | null;
  [key: string]: unknown;
}

export interface HubSourceSummary {
  repository: string;
  branch: string;
  sourceRevision: string | null;
  privateRevision?: string | null;
  fetchedAt: string | null;
  error: string | null;
  profiles?: c.HubKitGetOutput["profiles"];
  roleRoutes?: c.HubKitGetOutput["roleRoutes"];
  skills?: string[];
  enablePaseoTools?: boolean;
  extends?: c.ExtendsConfig | null;
  upstream?: c.UpstreamLayerInfo | null;
  [key: string]: unknown;
}

export interface HubManagerDeps {
  leases: EnrollmentLeaseCoordinator;
  store: ObservationStore;
  overrideStore?: HostOverrideStore;
  settings: PluginSettings<typeof PolicySchema>;
  fetchSnapshot?: (options: FetchHubSnapshotOptions) => Promise<HubSnapshot>;
  probeWriteAccess?: (options: ProbeGitWriteAccessOptions) => Promise<GitWriteProbeResult>;
  publishKitFn?: (options: PublishHubKitOptions) => Promise<PublishHubKitResult>;
  initKitFn?: (options: InitHubKitOptions) => Promise<InitHubKitResult>;
  readCachedSnapshot?: (
    repository: string,
    branch: string,
    options?: { allowLocalForTesting?: boolean; locale?: c.ExtendsLocale },
  ) => Promise<HubSnapshot | null>;
  peekWriteProbe?: (repository: string, branch: string) => { result: GitWriteProbeResult; fresh: boolean } | null;
  hasLocalMirror?: (repository: string, branch: string) => boolean;
  prewarmWriteProbe?: boolean;
  autoPushPollMs?: number;
  pendingAutoAlignPollMs?: number;
  allowLocalExtendsForTesting?: boolean;
  versionChecker?: PluginVersionChecker;
}
