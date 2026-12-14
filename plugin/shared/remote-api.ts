import type { z } from "zod";
import type { KitProfileOverride } from "./kit-profile.ts";

interface RemoteConfig {
  agentProfiles?: Array<KitProfileOverride & { id: string; provider: string }>;
  appendSystemPrompt?: string;
  mcp?: { enabled?: boolean; injectIntoAgents?: boolean };
}

interface ProviderQuery {
  cwd?: string;
  requestId?: string;
}

interface RemoteProviders {
  refresh?(options?: ProviderQuery & { providers?: string[] }): Promise<unknown>;
  snapshot?(options?: ProviderQuery): Promise<unknown>;
  waitForReady?(options?: ProviderQuery & { timeoutMs?: number }): Promise<unknown>;
  listAvailable(options?: { requestId?: string }): Promise<{ providers?: unknown[]; error?: unknown }>;
  listModels(provider: string, options?: ProviderQuery): Promise<{ models?: unknown; error?: unknown; fetchedAt?: unknown }>;
  listModes?(provider: string, options?: ProviderQuery): Promise<unknown>;
}

interface AnchorWorkspace {
  id: string;
  directory: string | null;
}

export interface TemporaryWorkspace extends AnchorWorkspace {
  archive(): Promise<{ error?: unknown }>;
}

interface RemoteWorkspaces {
  list(): Promise<{ entries: Array<{ id: string; workspaceDirectory?: string | null; archivingAt?: string | null }> }>;
  create(input: {
    source: { kind: "directory"; path: string; projectId: string };
    background: boolean;
  }): Promise<TemporaryWorkspace>;
  open(path: string): Promise<AnchorWorkspace>;
}

export interface RemoteTerminal {
  write(data: string): number | Promise<unknown>;
  refresh(): Promise<unknown>;
  capture(options?: { stripAnsi?: boolean; start?: number }): Promise<{ lines: string[] }>;
  kill(): Promise<unknown>;
}

export interface RemoteApi {
  config: { get(): Promise<{ config: RemoteConfig }> };
  providers: RemoteProviders;
  workspaces: RemoteWorkspaces;
  projects: { list(): Promise<{ projects: Array<{ projectRootPath: string; projectId: string }> }> };
  terminals: {
    create(input: {
      workspaceId: string;
      command: string;
      args: string[];
      size: { cols: number; rows: number };
      name: string;
    }): Promise<RemoteTerminal>;
  };
}

export type Rpc = <I extends z.ZodType, O extends z.ZodType>(
  contract: { name: string; input: I; output: O },
  input: z.input<I>,
) => Promise<z.output<O>>;
