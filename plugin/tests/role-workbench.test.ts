import test from "node:test";
import assert from "node:assert/strict";
import { createRequire, registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import "./setup.ts";
import { ROUTE_PROFILE_ID_RE, type RoleRoutes } from "../shared/role-routes.ts";
import type { HubKitGetOutput, HubKitPublishInput } from "../shared/contracts.ts";
import type { Rpc } from "../shared/remote-ops.ts";
import { createStaticTranslator, resolveFromResources } from "../client/i18n-resources.ts";
import type { FleetCatalogAggregate, KitProfile } from "../client/kit-model.ts";
import type { HostViewModel, HubSourceInfo, LiveHostInspection } from "../client/fleet-model.ts";
import type { KitStoreState, RemoteKitUpdateNotice } from "../client/kit-store.ts";
import type { HiddenUpstreamController } from "../client/use-hidden-upstream.ts";
import type { RoleReorderController } from "../client/use-role-reorder.ts";
import type { RolesViewProps } from "../client/roles-view.tsx";
import type { useFleetController } from "../client/use-fleet-controller.ts";
import type { HostPushExecutor } from "../client/kit-publish-runner.ts";

const runtimeApp = process.env.PASEO_RUNTIME_APP ?? join(homedir(), ".local/share/paseo-runtime/app");
const runtimeCompilerEsbuild = resolve(
  join(runtimeApp, "node_modules/@getpaseo/server/dist/server/server/plugins/compiler-esbuild.js"),
);
const pluginRootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

interface EsbuildLike {
  transformSync: (code: string, options: { loader: "tsx"; jsx: "automatic" }) => { code: string };
}

let esbuild: EsbuildLike;
if (existsSync(runtimeCompilerEsbuild)) {
  const mod = (await import(pathToFileURL(runtimeCompilerEsbuild).href)) as { loadEsbuild: () => EsbuildLike };
  esbuild = mod.loadEsbuild();
} else {
  const localRequire = createRequire(join(pluginRootDir, "package.json"));
  esbuild = localRequire("esbuild") as EsbuildLike;
}

let states: unknown[] = [];
let stateCursor = 0;
let hookOrderLog: string[] = [];
let expectedHookOrder: string[] | null = null;
let effectCallbacks: Array<() => unknown> = [];
const toasts: Array<[string, string]> = [];
const copiedTexts: string[] = [];
let rpcCalls: Array<{ name: string; data: unknown }> = [];
let rpcHandler: ((name: string, data: unknown) => unknown) | null = null;

interface UiEnv {
  locale: string;
  resolveTranslation: (
    messages: unknown,
    key: string,
    options: Record<string, unknown> | undefined,
    locale?: string,
  ) => string;
  cursor: number;
  states: unknown[];
  hooks: string[];
  effects: Array<() => unknown>;
  toasts: Array<[string, string]>;
  copied: string[];
  settings: () => unknown;
  rpc: (contract: unknown, input: unknown) => Promise<unknown>;
}

const uiEnv: UiEnv = {
  locale: "en",
  resolveTranslation: (messages, key, options, locale) =>
    resolveFromResources((messages as { resources: unknown } | undefined)?.resources ?? {}, key, options, locale),
  get cursor() {
    return stateCursor;
  },
  set cursor(value: number) {
    stateCursor = value;
  },
  get states() {
    return states;
  },
  get hooks() {
    return hookOrderLog;
  },
  get effects() {
    return effectCallbacks;
  },
  toasts,
  copied: copiedTexts,
  settings: () => undefined,
  rpc: async (contract, input) => {
    const c = contract as {
      name?: string;
      input?: { safeParse?: (value: unknown) => { success: boolean; data?: unknown; error?: { message?: string } } };
    };
    const parsed = c?.input?.safeParse ? c.input.safeParse(input) : { success: true, data: input };
    if (!parsed.success) throw Error(`Invalid RPC input for ${c?.name}: ${parsed.error?.message}`);
    rpcCalls.push({ name: c?.name ?? "", data: parsed.data });
    return rpcHandler ? rpcHandler(c?.name ?? "", parsed.data) : parsed.data;
  },
};

(globalThis as unknown as { __uiHook: UiEnv }).__uiHook = uiEnv;

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "react") {
      return {
        url:
          "data:text/javascript," +
          encodeURIComponent(`
   export default {Fragment:'Fragment',createElement:(type,props,...children)=>({type,props:{...(props||{}),children:children.length<=1?children[0]:children}})};
   export const Fragment='Fragment';
   export function useState(init){globalThis.__uiHook.hooks.push('useState');const idx=globalThis.__uiHook.cursor++;if(!(idx in globalThis.__uiHook.states))globalThis.__uiHook.states[idx]=typeof init==='function'?init():init;return [globalThis.__uiHook.states[idx],v=>{globalThis.__uiHook.states[idx]=typeof v==='function'?v(globalThis.__uiHook.states[idx]):v;}];}
   export function useRef(init){globalThis.__uiHook.hooks.push('useRef');const idx=globalThis.__uiHook.cursor++;if(!(idx in globalThis.__uiHook.states))globalThis.__uiHook.states[idx]={current:init};return globalThis.__uiHook.states[idx];}
   export function useEffect(fn){globalThis.__uiHook.hooks.push('useEffect');if(typeof fn==='function')globalThis.__uiHook.effects.push(fn);}
   export function useMemo(fn){globalThis.__uiHook.hooks.push('useMemo');return fn();}
   export function useCallback(fn){globalThis.__uiHook.hooks.push('useCallback');return fn;}
   `),
        shortCircuit: true,
      };
    }
    if (specifier === "react/jsx-runtime") {
      return {
        url:
          "data:text/javascript," +
          encodeURIComponent(`
   export const Fragment='Fragment';
   export function jsx(type,props,key){return {type,key,props:props||{}};}
   export const jsxs=jsx;
   `),
        shortCircuit: true,
      };
    }
    if (specifier === "react-native") {
      return {
        url:
          "data:text/javascript," +
          encodeURIComponent(
            "export const Text='Text';export const View='View';export const Pressable='Pressable';export const ActivityIndicator='ActivityIndicator';export const ScrollView='ScrollView';",
          ),
        shortCircuit: true,
      };
    }
    if (specifier === "@getpaseo/plugin/client") {
      return {
        url:
          "data:text/javascript," +
          encodeURIComponent(`
   export function useSettings(){return globalThis.__uiHook.settings();}
   export function useRpc(c){return input=>globalThis.__uiHook.rpc(c,input);}
   export function defineTranslations(definition){const resources=definition?.resources??{};return {resources,message(key,options){return Object.freeze({__paseoMessage:true,resources,key,options});}};}
   export function useTranslation(messages){const locale=globalThis.__uiHook.locale??'en';const t=(key,options)=>globalThis.__uiHook.resolveTranslation(messages,key,options,locale);return {locale,t};}
  `),
        shortCircuit: true,
      };
    }
    if (specifier === "@getpaseo/plugin/client/ui") {
      return {
        url:
          "data:text/javascript," +
          encodeURIComponent(`
   function Modal(){}
   Modal.displayName='Modal';
   Modal.Content='ModalContent';
   export {Modal};
   export const ScrollView='ScrollView',Icon='Icon',TextInput='TextInput',Markdown='Markdown',Loading='Loading',SettingsSection='SettingsSection',SettingsCard='SettingsCard',SettingsRow='SettingsRow',SettingsSwitch='SettingsSwitch',SettingsSelect='SettingsSelect',SettingsInput='SettingsInput',SettingsAction='SettingsAction',SidebarRow='SidebarRow',ExternalLink='ExternalLink';
   export const copyText=async(text)=>{globalThis.__uiHook.copied.push(String(text??''));};
   export function useToast(){return {show:msg=>globalThis.__uiHook.toasts.push(['show',msg]),error:msg=>globalThis.__uiHook.toasts.push(['error',msg])};}
  `),
        shortCircuit: true,
      };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.endsWith(".tsx")) {
      const { code } = esbuild.transformSync(readFileSync(fileURLToPath(url), "utf8"), {
        loader: "tsx",
        jsx: "automatic",
      });
      return { format: "module", source: code, shortCircuit: true };
    }
    return next(url, context);
  },
});

const { useRoleReorderController } = await import("../client/use-role-reorder.ts");
const { RolesView } = await import("../client/roles-view.tsx");
const { PublishProgressPanel } = await import("../client/publish-progress-panel.tsx");
const { FALLBACK_COLORS } = await import("../client/ui-primitives.tsx");
const { buildNavigationItems } = await import("../client/dashboard-model.ts");
const { handleSameTabRolesClick } = await import("../client/dashboard-actions.ts");
const {
  buildRouteProfileId,
  candidateFingerprint,
  cloneRoleRoutes,
  confirmInlineCandidate,
  formFingerprint,
  normalizeCandidateForm,
} = await import("../client/role-candidate-model.ts");

interface TreeElement {
  type: unknown;
  key?: unknown;
  props: Record<string, unknown>;
}

const STATEFUL_BOUNDARIES = new Set([
  "RoleEditBody",
  "SkillEditorBody",
  "DeviceManageBody",
  "ModelConfigForm",
  "FormSelectRow",
  "PublishProgressPanel",
]);

function isElement(node: unknown): node is TreeElement {
  return Boolean(node) && typeof node === "object" && !Array.isArray(node) && "props" in (node as object);
}

function expandCustomTree(node: unknown, boundaries: Set<string> = STATEFUL_BOUNDARIES): unknown {
  if (!node) return node;
  if (Array.isArray(node)) return node.map((item) => expandCustomTree(item, boundaries));
  if (!isElement(node)) return node;
  if (typeof node.type === "function") {
    const name = (node.type as { name?: string }).name ?? "";
    if (!boundaries.has(name) && name !== "Modal") {
      return expandCustomTree((node.type as (p: Record<string, unknown>) => unknown)(node.props), boundaries);
    }
  }
  const nextProps: Record<string, unknown> = { ...node.props };
  for (const key of ["trailing", "children", "mcpSlot", "gitStatusSlot"]) {
    if (key in nextProps) nextProps[key] = expandCustomTree(nextProps[key], boundaries);
  }
  return { ...node, props: nextProps };
}

function renderComponent<P>(
  Component: (props: P) => unknown,
  props: P,
  boundaries?: Set<string>,
): unknown {
  stateCursor = 0;
  hookOrderLog = [];
  effectCallbacks = [];
  const tree = expandCustomTree(Component(props), boundaries);
  if (expectedHookOrder) {
    assert.deepEqual(hookOrderLog, expectedHookOrder, "hook order must stay identical across transitions");
  }
  return tree;
}

function collect(
  node: unknown,
  predicate: (el: TreeElement) => boolean,
  out: TreeElement[] = [],
): TreeElement[] {
  if (!node) return out;
  if (Array.isArray(node)) {
    for (const item of node) collect(item, predicate, out);
    return out;
  }
  if (!isElement(node)) return out;
  if (predicate(node)) out.push(node);
  for (const key of ["trailing", "children", "mcpSlot", "gitStatusSlot"]) {
    collect(node.props[key], predicate, out);
  }
  return out;
}

function textOf(node: unknown): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(" ");
  if (!isElement(node)) return "";
  const parts: string[] = [];
  for (const key of ["label", "hint", "error", "actionLabel", "title", "text", "placeholder"]) {
    const value = node.props[key];
    if (typeof value === "string") parts.push(value);
  }
  for (const key of ["trailing", "children", "mcpSlot", "gitStatusSlot"]) {
    if (node.props[key] !== undefined) parts.push(textOf(node.props[key]));
  }
  return parts.join(" ");
}

function pressables(tree: unknown): TreeElement[] {
  return collect(tree, (el) => el.type === "Pressable");
}

function buttonByLabel(tree: unknown, label: string): TreeElement {
  const matches = pressables(tree).filter((el) => el.props.accessibilityLabel === label);
  assert.equal(matches.length, 1, `Expected a unique button for ${label}, got ${matches.length}`);
  return matches[0];
}

function pressButton(tree: unknown, label: string): void {
  const el = buttonByLabel(tree, label);
  assert.ok(!el.props.disabled, `Button ${label} should be enabled`);
  (el.props.onPress as () => void)();
}

function byTestId(tree: unknown, testId: string): TreeElement | undefined {
  return collect(tree, (el) => el.props.testID === testId)[0];
}

function profile(
  id: string,
  name: string,
  provider: string,
  model: string,
  options: { modeId?: string; thinkingOptionId?: string } = {},
) {
  return {
    id,
    name,
    provider,
    model,
    ...(options.modeId ? { modeId: options.modeId } : {}),
    ...(options.thinkingOptionId !== undefined ? { thinkingOptionId: options.thinkingOptionId } : {}),
  };
}

function baseProfiles() {
  return [
    profile("p_priv", "Private Worker", "deepseek", "deepseek-flash", { modeId: "full-access", thinkingOptionId: "high" }),
    profile("p_over", "Shared Codex", "codex", "gpt-5", { modeId: "auto-review", thinkingOptionId: "high" }),
    profile("p_shared", "Shared Reviewer", "antigravity", "gemini-2.5-pro", { thinkingOptionId: "high" }),
    profile("p_up", "Upstream Codex", "codex", "gpt-5-mini", { modeId: "full-access" }),
    profile("p_free", "Standalone Claude", "claude", "claude-opus-4", { thinkingOptionId: "high" }),
  ];
}

function baseRoutes(): RoleRoutes {
  return {
    version: 1,
    roles: {
      coordinator: ["p_shared"],
      triage: ["p_shared"],
      explorer: ["p_shared"],
      redteam: ["p_shared"],
      worker: ["p_priv", "p_over", "p_up"],
      reviewer: ["p_shared", "p_over"],
    },
  };
}

function makeKit(overrides: Partial<HubKitGetOutput> = {}): HubKitGetOutput {
  const rev = "a".repeat(40);
  return {
    repository: "https://example.invalid/acme/config.git",
    branch: "main",
    baseRevision: rev,
    effectiveRevision: `${rev}+${"e".repeat(40)}`,
    fetchedAt: "2026-12-25T00:00:00Z",
    enablePaseoTools: true,
    profiles: baseProfiles(),
    roleRoutes: baseRoutes(),
    roleRoutesOverridden: true,
    profileOrigins: { p_priv: "private", p_over: "override", p_shared: "override", p_up: "upstream" },
    skills: [],
    extends: { repository: "https://example.invalid/acme/upstream.git", branch: "main", locale: "en" },
    writable: true,
    writableStatus: "ready",
    readOnlyReason: null,
    ...overrides,
  };
}

function makeCatalog(overrides: Partial<FleetCatalogAggregate> = {}): FleetCatalogAggregate {
  return {
    providers: ["deepseek", "codex", "antigravity", "claude"],
    inspectedHostCount: 3,
    providerDetails: {
      deepseek: {
        id: "deepseek",
        label: "DeepSeek",
        availableHostCount: 3,
        totalHostCount: 3,
        defaultModeId: "full-access",
        modes: [{ id: "full-access", label: "Full Access" }],
        modelCount: 1,
      },
      codex: {
        id: "codex",
        label: "Codex",
        availableHostCount: 3,
        totalHostCount: 3,
        defaultModeId: "auto-review",
        modes: [
          { id: "default", label: "Default Permissions" },
          { id: "auto-review", label: "Auto-review" },
          { id: "full-access", label: "Full Access" },
        ],
        modelCount: 2,
      },
      antigravity: {
        id: "antigravity",
        label: "Antigravity",
        availableHostCount: 1,
        totalHostCount: 3,
        defaultModeId: "full-access",
        modes: [{ id: "full-access", label: "Full access" }],
        modelCount: 2,
      },
      claude: {
        id: "claude",
        label: "Claude",
        availableHostCount: 2,
        totalHostCount: 3,
        defaultModeId: "auto",
        modes: [{ id: "auto", label: "Auto" }],
        modelCount: 1,
      },
    },
    modelsByProvider: {
      deepseek: [
        {
          id: "deepseek-flash",
          label: "DeepSeek Flash",
          thinkingOptions: [
            { id: "high", label: "High" },
            { id: "xhigh", label: "XHigh" },
          ],
        },
      ],
      codex: [
        { id: "gpt-5", label: "GPT-5", thinkingOptions: [{ id: "high", label: "High" }] },
        { id: "gpt-5-mini", label: "GPT-5 Mini", thinkingOptions: [] },
      ],
      antigravity: [
        { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro", thinkingOptions: [] },
        { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash", thinkingOptions: [] },
      ],
      claude: [{ id: "claude-opus-4", label: "Claude Opus 4", thinkingOptions: [{ id: "high", label: "High" }] }],
    },
    ...overrides,
  };
}

function makeHostWithOverride(profileId: string): HostViewModel {
  const roleStatus = {
    id: profileId,
    name: profileId,
    expectedProvider: "codex",
    expectedModel: "gpt-5",
    expectedThinking: "high",
    installed: true,
    actualProvider: "codex",
    actualModel: "gpt-5",
    actualThinking: "high",
    state: "adapted",
    overrideSource: "explicit",
  };
  const live = { roleStatuses: [roleStatus] } as unknown as LiveHostInspection;
  return {
    excluded: false,
    online: true,
    host: { serverId: "srv_override", label: "override-host", hasRealServerId: true },
    live,
  } as unknown as HostViewModel;
}

function makeSyncableHost(): HostViewModel {
  return {
    excluded: false,
    online: true,
    hubPushPaused: false,
    host: { serverId: "srv_alpha", label: "alpha", hasRealServerId: true },
  } as unknown as HostViewModel;
}

function testRpc(): Rpc {
  return ((contract: unknown, input: unknown) => uiEnv.rpc(contract, input)) as unknown as Rpc;
}

interface ControllerOptions {
  kit: HubKitGetOutput;
  hostModels?: readonly HostViewModel[];
  catalog?: FleetCatalogAggregate;
  remoteChanged?: boolean;
  writable?: boolean;
  toast?: { show: (message: string) => void; error: (message: string) => void };
  t?: ReturnType<typeof createStaticTranslator>;
  onPushHost?: HostPushExecutor;
  onGitPublished?: (kit: HubKitGetOutput, hubSource: HubSourceInfo) => void;
}

function makeControllerHarness(options: ControllerOptions) {
  const handle: { ctrl?: RoleReorderController } = {};
  function Harness() {
    handle.ctrl = useRoleReorderController({
      kit: options.kit,
      writable: options.writable ?? true,
      hostModels: options.hostModels ?? [],
      fleetCatalog: options.catalog ?? makeCatalog(),
      remoteChanged: options.remoteChanged ?? false,
      rpc: testRpc(),
      onPublishBusyChange: () => {},
      onGitPublished: options.onGitPublished ?? (() => {}),
      onPushHost: options.onPushHost ?? (async () => ({ ok: true, message: "ok" })),
      isProgressVisible: () => true,
      toast: options.toast ?? { show: () => {}, error: () => {} },
      t: options.t ?? createStaticTranslator("en"),
    });
    return null;
  }
  function redraw() {
    renderComponent(Harness, {});
    return handle.ctrl as RoleReorderController;
  }
  return { redraw, ctrl: () => handle.ctrl as RoleReorderController };
}

interface RolesViewHarnessOptions extends Omit<ControllerOptions, "toast"> {
  remoteUpdateNotice?: RemoteKitUpdateNotice | null;
  hiddenRestore?: HiddenUpstreamController;
  onOpenEditRole?: (id: string) => void;
  onReloadKit?: () => Promise<boolean>;
  onApplyRemoteUpdate?: () => void;
  onDismissRemoteUpdate?: () => void;
  compact?: boolean;
  canvasWidth?: number;
}

function makeRolesHarness(options: RolesViewHarnessOptions) {
  const mutable = { notice: options.remoteUpdateNotice ?? null };
  const handle: { ctrl?: RoleReorderController } = {};
  function Harness() {
    const ctrl = useRoleReorderController({
      kit: options.kit,
      writable: options.writable ?? true,
      hostModels: options.hostModels ?? [],
      fleetCatalog: options.catalog ?? makeCatalog(),
      remoteChanged: options.remoteChanged ?? false,
      rpc: testRpc(),
      onPublishBusyChange: () => {},
      onGitPublished: options.onGitPublished ?? (() => {}),
      onPushHost: options.onPushHost ?? (async () => ({ ok: true, message: "ok" })),
      isProgressVisible: () => true,
      toast: { show: () => {}, error: () => {} },
      t: options.t ?? createStaticTranslator("en"),
    });
    handle.ctrl = ctrl;
    const props: RolesViewProps = {
      kit: options.kit,
      profiles: (options.kit.profiles ?? []) as KitProfile[],
      loading: false,
      revalidating: false,
      loadError: null,
      writable: options.writable ?? true,
      isCheckingWritable: false,
      hubSupported: true,
      hostModels: options.hostModels ?? [],
      fleetCatalog: options.catalog ?? makeCatalog(),
      remoteUpdateNotice: mutable.notice,
      reorder: ctrl,
      hiddenRestore: options.hiddenRestore,
      syncableTargetsCount: 2,
      compact: options.compact ?? false,
      canvasWidth: options.canvasWidth,
      colors: FALLBACK_COLORS,
      onOpenCreateRole: () => {},
      onOpenEditRole: options.onOpenEditRole ?? (() => {}),
      onDuplicateRole: () => {},
      onRetryLoad: () => {},
      onApplyRemoteUpdate: options.onApplyRemoteUpdate ?? (() => {}),
      onDismissRemoteUpdate: options.onDismissRemoteUpdate ?? (() => {}),
      onReloadKit: options.onReloadKit ?? (async () => true),
    };
    return RolesView(props);
  }
  function redraw() {
    const tree = renderComponent(Harness, {});
    return { tree, ctrl: handle.ctrl as RoleReorderController };
  }
  return { redraw, setNotice: (notice: RemoteKitUpdateNotice | null) => { mutable.notice = notice; } };
}

function resetState(): void {
  states = [];
  expectedHookOrder = null;
  rpcCalls = [];
  rpcHandler = null;
  toasts.length = 0;
  copiedTexts.length = 0;
}

test("Clean live mode stays inactive until a real mutation and auto-collapses every reverted draft", () => {
  resetState();
  const kit = makeKit();
  const harness = makeControllerHarness({ kit });
  let ctrl = harness.redraw();
  assert.equal(ctrl.active, false);
  assert.equal(ctrl.dirty, false);
  assert.equal(ctrl.priority.draft, null);
  // Frame-1 cache -> remote revalidate with no draft never self-locks stale.
  kit.effectiveRevision = `${"c".repeat(40)}+${"f".repeat(40)}`;
  ctrl = harness.redraw();
  assert.equal(ctrl.active, false);
  assert.equal(ctrl.priority.stale, false);
  // Unlocked view state must never create a draft.
  ctrl.priority.selectRole("reviewer");
  ctrl.priority.togglePool();
  ctrl = harness.redraw();
  assert.equal(ctrl.priority.selectedRole, "reviewer");
  assert.equal(ctrl.priority.poolExpanded, true);
  assert.equal(ctrl.priority.draft, null);
  assert.equal(ctrl.active, false);
  ctrl.priority.selectRole("worker");
  ctrl = harness.redraw();
  // Move up then down reverts to clean live mode.
  ctrl.priority.change({ type: "move", id: "p_over", delta: -1 });
  ctrl = harness.redraw();
  assert.deepEqual(ctrl.priority.draft?.routes.roles.worker, ["p_over", "p_priv", "p_up"]);
  assert.equal(ctrl.active, true);
  ctrl.priority.change({ type: "move", id: "p_over", delta: 1 });
  ctrl = harness.redraw();
  assert.equal(ctrl.priority.draft, null);
  assert.equal(ctrl.active, false);
  assert.equal(ctrl.dirty, false);
  // Add then remove reverts to clean live mode.
  ctrl.priority.change({ type: "add", id: "p_free" });
  ctrl = harness.redraw();
  assert.equal(ctrl.active, true);
  ctrl.priority.change({ type: "remove", id: "p_free" });
  ctrl = harness.redraw();
  assert.equal(ctrl.priority.draft, null);
  assert.equal(ctrl.active, false);
  // Reset then undo reverts to clean live mode.
  ctrl.priority.change({ type: "reset" });
  ctrl = harness.redraw();
  assert.equal(ctrl.priority.draft?.reset, true);
  ctrl.priority.change({ type: "reset" });
  ctrl = harness.redraw();
  assert.equal(ctrl.priority.draft, null);
  assert.equal(ctrl.active, false);
  });

test("Inline dirty state guards navigation while open editors disable top-bar save and close on structural actions", () => {
  resetState();
  const kit = makeKit();
  const harness = makeControllerHarness({ kit });
  let ctrl = harness.redraw();
  ctrl.priority.selectRole("worker");
  ctrl = harness.redraw();
  ctrl.priority.startEdit(0);
  ctrl = harness.redraw();
  assert.equal(ctrl.priority.inlineOpen, true);
  assert.equal(ctrl.priority.inlineDirty, false);
  ctrl.priority.setInlineForm({ provider: "deepseek", model: "deepseek-flash", modeId: "full-access", thinkingOptionId: "xhigh" });
  ctrl = harness.redraw();
  assert.equal(ctrl.priority.inlineDirty, true);
  assert.equal(ctrl.priority.hasDraftChanges, false);
  assert.equal(ctrl.dirty, true);
  // selectRole structurally closes the editor and clears inlineDirty.
  ctrl.priority.selectRole("reviewer");
  ctrl = harness.redraw();
  assert.equal(ctrl.priority.inlineEditor, null);
  assert.equal(ctrl.priority.selectedRole, "reviewer");
  assert.equal(ctrl.dirty, false);
  // With a draft present, an open inline editor still blocks top-bar Save.
  ctrl.priority.change({ type: "move", id: "p_over", delta: -1 });
  ctrl = harness.redraw();
  assert.equal(ctrl.priority.hasDraftChanges, true);
  assert.equal(ctrl.priority.canSave, true);
  ctrl.priority.startAdd();
  ctrl = harness.redraw();
  assert.equal(ctrl.priority.inlineOpen, true);
  assert.equal(ctrl.priority.canSave, false);
  ctrl.priority.cancelInline();
  ctrl = harness.redraw();
  assert.equal(ctrl.priority.canSave, true);
  // A move structurally closes the inline editor too.
  ctrl.priority.startAdd();
  ctrl = harness.redraw();
  ctrl.priority.change({ type: "move", id: "p_over", delta: 1 });
  ctrl = harness.redraw();
  assert.equal(ctrl.priority.inlineEditor, null);
  });

test("Same-provider same-model in-place edit preserves overrides and omits roleRoutes from the publish payload", async () => {
  resetState();
  const kit = makeKit({ roleRoutesOverridden: false });
  const hostModels = [makeHostWithOverride("p_priv")];
  const harness = makeControllerHarness({ kit, hostModels });
  let ctrl = harness.redraw();
  ctrl.priority.startEdit(0);
  ctrl = harness.redraw();
  ctrl.priority.setInlineForm({ provider: "deepseek", model: "deepseek-flash", modeId: "full-access", thinkingOptionId: "xhigh" });
  ctrl = harness.redraw();
  ctrl.priority.confirmInline();
  ctrl = harness.redraw();
  const staged = ctrl.priority.draft?.stagedProfiles.p_priv;
  assert.ok(staged);
  assert.equal(staged.thinkingOptionId, "xhigh");
  assert.deepEqual(ctrl.priority.draft?.routes.roles.worker, ["p_priv", "p_over", "p_up"]);
  // [A-B2] routes are unchanged: omit both roleRoutes and roleRoutesBaseRevision.
  const payloads: HubKitPublishInput[] = [];
  rpcHandler = (_name, data) => {
    payloads.push(data as HubKitPublishInput);
    return {
      ok: true,
      previousRevision: kit.baseRevision,
      newRevision: "b".repeat(40),
      kit,
      hubSource: { repository: kit.repository, branch: kit.branch, sourceRevision: kit.effectiveRevision },
    };
  };
  await ctrl.save(false);
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].upsertedProfiles?.length, 1);
  assert.equal(payloads[0].upsertedProfiles?.[0].id, "p_priv");
  assert.equal(payloads[0].roleRoutes, undefined);
  assert.equal(payloads[0].roleRoutesBaseRevision, undefined);
  assert.equal(payloads[0].profiles, undefined);
  resetState();
  // Clearing mode/thinking to "" omits both keys while updating in place.
  const clearedKit = makeKit();
  const harness2 = makeControllerHarness({ kit: clearedKit });
  ctrl = harness2.redraw();
  ctrl.priority.startEdit(0);
  ctrl = harness2.redraw();
  ctrl.priority.setInlineForm({ provider: "deepseek", model: "deepseek-flash", modeId: "", thinkingOptionId: "" });
  ctrl = harness2.redraw();
  ctrl.priority.confirmInline();
  ctrl = harness2.redraw();
  const cleared = ctrl.priority.draft?.stagedProfiles.p_priv;
  assert.ok(cleared);
  assert.equal(Object.hasOwn(cleared, "modeId"), false);
  assert.equal(Object.hasOwn(cleared, "thinkingOptionId"), false);
  });

test("Provider/model changes, shared profiles, untouched upstream and broken references all slot-rebind", async () => {
  resetState();
  const kit = makeKit();
  const harness = makeControllerHarness({ kit });
  let ctrl = harness.redraw();
  // 1. Provider/model change on exclusive private profile mints a new profile.
  ctrl.priority.startEdit(0);
  ctrl = harness.redraw();
  ctrl.priority.setInlineForm({ provider: "claude", model: "claude-opus-4", modeId: "auto", thinkingOptionId: "high" });
  ctrl = harness.redraw();
  ctrl.priority.confirmInline();
  ctrl = harness.redraw();
  const rebindId = ctrl.priority.draft?.routes.roles.worker[0];
  assert.ok(rebindId && rebindId !== "p_priv");
  assert.equal(ctrl.priority.draft?.stagedProfiles.p_priv, undefined);
  // 2. Editing a multi-duty shared profile rebinds only this slot.
  ctrl.priority.startEdit(1);
  ctrl = harness.redraw();
  ctrl.priority.setInlineForm({ provider: "codex", model: "gpt-5", modeId: "full-access", thinkingOptionId: "high" });
  ctrl = harness.redraw();
  ctrl.priority.confirmInline();
  ctrl = harness.redraw();
  assert.notEqual(ctrl.priority.draft?.routes.roles.worker[1], "p_over");
  assert.equal(ctrl.priority.draft?.routes.roles.reviewer[1], "p_over");
  assert.equal(ctrl.priority.draft?.stagedProfiles.p_over, undefined);
  // 3. Editing an untouched upstream profile rebinds instead of materializing it.
  ctrl.priority.startEdit(2);
  ctrl = harness.redraw();
  ctrl.priority.setInlineForm({ provider: "codex", model: "gpt-5-mini", modeId: "auto-review", thinkingOptionId: "" });
  ctrl = harness.redraw();
  ctrl.priority.confirmInline();
  ctrl = harness.redraw();
  assert.notEqual(ctrl.priority.draft?.routes.roles.worker[2], "p_up");
  assert.equal(ctrl.priority.draft?.stagedProfiles.p_up, undefined);
  // 4. A missing/broken reference is replaced cleanly.
  resetState();
  const brokenKit = makeKit();
  brokenKit.roleRoutes = { ...baseRoutes(), roles: { ...baseRoutes().roles, worker: ["ghost", "p_over", "p_up"] } };
  const brokenHarness = makeControllerHarness({ kit: brokenKit });
  ctrl = brokenHarness.redraw();
  assert.equal(ctrl.priority.invalid, true);
  ctrl.priority.startEdit(0);
  ctrl = brokenHarness.redraw();
  ctrl.priority.setInlineForm({ provider: "claude", model: "claude-opus-4", modeId: "auto", thinkingOptionId: "high" });
  ctrl = brokenHarness.redraw();
  ctrl.priority.confirmInline();
  ctrl = brokenHarness.redraw();
  assert.notEqual(ctrl.priority.draft?.routes.roles.worker[0], "ghost");
  assert.equal(ctrl.priority.invalid, false);
  });

test("In-place edits that are later rebound or removed are pruned from stagedProfiles immediately", () => {
  resetState();
  const kit = makeKit();
  const harness = makeControllerHarness({ kit });
  let ctrl = harness.redraw();
  ctrl.priority.startEdit(0);
  ctrl = harness.redraw();
  ctrl.priority.setInlineForm({ provider: "deepseek", model: "deepseek-flash", modeId: "full-access", thinkingOptionId: "xhigh" });
  ctrl = harness.redraw();
  ctrl.priority.confirmInline();
  ctrl = harness.redraw();
  assert.ok(ctrl.priority.draft?.stagedProfiles.p_priv);
  // Re-edit the same slot into a different model (slot rebind) -> old staged edit is pruned.
  ctrl.priority.startEdit(0);
  ctrl = harness.redraw();
  ctrl.priority.setInlineForm({ provider: "claude", model: "claude-opus-4", modeId: "auto", thinkingOptionId: "high" });
  ctrl = harness.redraw();
  ctrl.priority.confirmInline();
  ctrl = harness.redraw();
  assert.equal(ctrl.priority.draft?.stagedProfiles.p_priv, undefined);
  const effective = ctrl.priority.effectiveProfiles.find((entry) => entry.id === "p_priv");
  assert.equal(effective?.thinkingOptionId, "high");
  // Removing an in-place edited slot also prunes its staged entry.
  resetState();
  const kit2 = makeKit();
  const harness2 = makeControllerHarness({ kit: kit2 });
  ctrl = harness2.redraw();
  ctrl.priority.startEdit(0);
  ctrl = harness2.redraw();
  ctrl.priority.setInlineForm({ provider: "deepseek", model: "deepseek-flash", modeId: "full-access", thinkingOptionId: "xhigh" });
  ctrl = harness2.redraw();
  ctrl.priority.confirmInline();
  ctrl = harness2.redraw();
  ctrl.priority.change({ type: "remove", id: "p_priv" });
  ctrl = harness2.redraw();
  assert.equal(ctrl.priority.draft?.stagedProfiles.p_priv, undefined);
  });

test("Atomic publish sends upsertedProfiles plus roleRoutes once and reset omits upsertedProfiles", async () => {
  resetState();
  const kit = makeKit();
  const harness = makeControllerHarness({ kit });
  let ctrl = harness.redraw();
  ctrl.priority.startAdd();
  ctrl = harness.redraw();
  ctrl.priority.setInlineForm({ provider: "openrouter", model: "qwen/qwen3-coder", modeId: "full-access", thinkingOptionId: "high" });
  ctrl = harness.redraw();
  ctrl.priority.confirmInline();
  ctrl = harness.redraw();
  const newId = ctrl.priority.draft?.routes.roles.worker[3];
  assert.ok(newId && newId.startsWith("route_openrouter_"));
  const payloads: HubKitPublishInput[] = [];
  rpcHandler = (_name, data) => {
    payloads.push(data as HubKitPublishInput);
    return {
      ok: true,
      previousRevision: kit.baseRevision,
      newRevision: "b".repeat(40),
      kit,
      hubSource: { repository: kit.repository, branch: kit.branch, sourceRevision: kit.effectiveRevision },
    };
  };
  await ctrl.save(false);
  assert.equal(rpcCalls.filter((call) => call.name === "paseoshared.hub.kit.publish").length, 1);
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].roleRoutesBaseRevision, kit.effectiveRevision);
  assert.equal(payloads[0].upsertedProfiles?.length, 1);
  assert.equal(payloads[0].upsertedProfiles?.[0].id, newId);
  assert.deepEqual(payloads[0].roleRoutes?.roles.worker.slice(-1), [newId]);
  assert.equal(payloads[0].profiles, undefined);
  // Reset keeps staged profiles in memory for Undo, and omits upsertedProfiles when saved.
  resetState();
  const kit2 = makeKit();
  const harness2 = makeControllerHarness({ kit: kit2 });
  ctrl = harness2.redraw();
  ctrl.priority.startAdd();
  ctrl = harness2.redraw();
  ctrl.priority.setInlineForm({ provider: "openrouter", model: "qwen/qwen3-coder", modeId: "full-access", thinkingOptionId: "high" });
  ctrl = harness2.redraw();
  ctrl.priority.confirmInline();
  ctrl = harness2.redraw();
  ctrl.priority.change({ type: "reset" });
  ctrl = harness2.redraw();
  assert.equal(ctrl.priority.draft?.reset, true);
  assert.equal(Object.keys(ctrl.priority.draft?.stagedProfiles ?? {}).length, 1);
  ctrl.priority.change({ type: "reset" });
  ctrl = harness2.redraw();
  assert.equal(ctrl.priority.draft?.reset, false);
  assert.equal(ctrl.priority.draft?.routes.roles.worker.length, 4);
  ctrl.priority.change({ type: "reset" });
  ctrl = harness2.redraw();
  const resetPayloads: HubKitPublishInput[] = [];
  rpcHandler = (_name, data) => {
    resetPayloads.push(data as HubKitPublishInput);
    return {
      ok: true,
      previousRevision: kit2.baseRevision,
      newRevision: "b".repeat(40),
      kit: kit2,
      hubSource: { repository: kit2.repository, branch: kit2.branch, sourceRevision: kit2.effectiveRevision },
    };
  };
  await ctrl.save(false);
  assert.equal(resetPayloads[0].roleRoutes, null);
  assert.equal(resetPayloads[0].upsertedProfiles, undefined);
  assert.equal(resetPayloads[0].roleRoutesBaseRevision, kit2.effectiveRevision);
  });

function manyProfiles(count: number) {
  const profiles: ReturnType<typeof profile>[] = [];
  for (let index = 0; index < count; index++) {
    profiles.push(profile(`p${index}`, `Pool ${index}`, "codex", `model-${index}`, { modeId: "full-access" }));
  }
  return profiles;
}

test("Fifty-profile cap still permits editing a fresh unsaved candidate at the limit", () => {
  resetState();
  const profiles = manyProfiles(49);
  const routes: RoleRoutes = {
    version: 1,
    roles: {
      coordinator: ["p0"],
      triage: ["p1"],
      explorer: ["p2"],
      redteam: ["p3"],
      worker: ["p4"],
      reviewer: ["p5"],
    },
  };
  const kit = makeKit({ profiles, roleRoutes: routes });
  const harness = makeControllerHarness({ kit });
  let ctrl = harness.redraw();
  ctrl.priority.selectRole("worker");
  ctrl = harness.redraw();
  ctrl.priority.startAdd();
  ctrl = harness.redraw();
  ctrl.priority.setInlineForm({ provider: "codex", model: "fresh-model-a", modeId: "full-access", thinkingOptionId: "" });
  ctrl = harness.redraw();
  ctrl.priority.confirmInline();
  ctrl = harness.redraw();
  assert.equal(ctrl.priority.inlineEditor, null);
  assert.equal(ctrl.priority.effectiveProfiles.length, 50);
  const freshId = ctrl.priority.draft?.routes.roles.worker[1];
  assert.ok(freshId && freshId.startsWith("route_codex_fresh_model_a"));
  // A second brand-new profile is rejected at the cap.
  ctrl.priority.startAdd();
  ctrl = harness.redraw();
  ctrl.priority.setInlineForm({ provider: "codex", model: "fresh-model-b", modeId: "full-access", thinkingOptionId: "" });
  ctrl = harness.redraw();
  ctrl.priority.confirmInline();
  ctrl = harness.redraw();
  assert.match(ctrl.priority.inlineEditor?.error ?? "", /50-profile limit/);
  assert.equal(ctrl.priority.draft?.routes.roles.worker.length, 2);
  // Re-editing the fresh unsaved candidate at 49 + 1 = 50 releases the old slot and is allowed.
  ctrl.priority.startEdit(1);
  ctrl = harness.redraw();
  ctrl.priority.setInlineForm({ provider: "codex", model: "fresh-model-c", modeId: "full-access", thinkingOptionId: "" });
  ctrl = harness.redraw();
  ctrl.priority.confirmInline();
  ctrl = harness.redraw();
  assert.equal(ctrl.priority.inlineEditor, null);
  const replacedId = ctrl.priority.draft?.routes.roles.worker[1];
  assert.ok(replacedId && replacedId !== freshId && replacedId.startsWith("route_codex_fresh_model_c"));
  assert.equal(ctrl.priority.draft?.stagedProfiles[freshId], undefined);
  });

test("Inline validation rejects ineligible providers, malformed models, unknown modes and same-duty duplicates", () => {
  resetState();
  const kit = makeKit();
  const harness = makeControllerHarness({ kit });
  let ctrl = harness.redraw();
  ctrl.priority.startAdd();
  ctrl = harness.redraw();
  const attempt = (form: { provider: string; model: string; modeId: string; thinkingOptionId: string }) => {
    ctrl.priority.setInlineForm(form);
    ctrl = harness.redraw();
    ctrl.priority.confirmInline();
    ctrl = harness.redraw();
    return ctrl.priority.inlineEditor?.error ?? "";
  };
  assert.match(attempt({ provider: "acp", model: "gpt-5", modeId: "", thinkingOptionId: "" }), /not eligible for dispatch/);
  assert.match(attempt({ provider: "__proto__", model: "gpt-5", modeId: "", thinkingOptionId: "" }), /not eligible for dispatch/);
  assert.match(attempt({ provider: "constructor", model: "gpt-5", modeId: "", thinkingOptionId: "" }), /not eligible for dispatch/);
  assert.match(attempt({ provider: "prototype", model: "gpt-5", modeId: "", thinkingOptionId: "" }), /not eligible for dispatch/);
  assert.match(attempt({ provider: "codex", model: "bad model", modeId: "", thinkingOptionId: "" }), /not eligible for dispatch/);
  assert.match(attempt({ provider: "codex", model: "gpt-5", modeId: "yolo", thinkingOptionId: "" }), /does not support permission mode/);
  assert.match(
    attempt({ provider: "deepseek", model: "deepseek-flash", modeId: "full-access", thinkingOptionId: "high" }),
    /already includes an identical .* \(at #1\)/,
  );
  assert.equal(ctrl.priority.draft, null);
  });

test("Unicode model IDs mint deterministic single-underscore route IDs and persisted thinking never false-matches", () => {
  resetState();
  const unicode = normalizeCandidateForm(
    { provider: "OpenRouter", model: "org/中文模型", modeId: "full-access", thinkingOptionId: "high" },
    undefined,
  );
  const id = buildRouteProfileId(unicode, new Set());
  assert.match(id, /^route_openrouter_org_[0-9a-f]{6}_full_acces_high$/);
  assert.equal(id.includes("__"), false);
  assert.ok(ROUTE_PROFILE_ID_RE.test(id));
  assert.equal(id, buildRouteProfileId(unicode, new Set()));
  const symbolic = normalizeCandidateForm(
    { provider: "openrouter", model: "org/a?b", modeId: "", thinkingOptionId: "" },
    undefined,
  );
  const symbolicId = buildRouteProfileId(symbolic, new Set());
  assert.match(symbolicId, /^route_openrouter_org_a_b_[0-9a-f]{6}$/);
  assert.equal(symbolicId.includes("__"), false);
  // Trailing underscores from every slice are trimmed, never producing double underscores.
  const trimmedSlug = normalizeCandidateForm(
    { provider: "my-custom-pro-v2", model: "abcdefghijklmnopqrstuvw_xyz", modeId: "full-access", thinkingOptionId: "" },
    undefined,
  );
  const trimmedId = buildRouteProfileId(trimmedSlug, new Set());
  assert.equal(trimmedId.includes("__"), false);
  assert.ok(ROUTE_PROFILE_ID_RE.test(trimmedId));
  // [E-3] persisted thinkingOptionId is matched verbatim, never normalized against the catalog.
  const catalog = makeCatalog();
  const persisted = profile("p_think", "Thinking", "antigravity", "gemini-2.5-flash", { thinkingOptionId: "high" });
  const submitted = formFingerprint(
    { provider: "antigravity", model: "gemini-2.5-flash", modeId: "", thinkingOptionId: "" },
    catalog,
  );
  assert.notEqual(candidateFingerprint(persisted), submitted);
  assert.equal(
    normalizeCandidateForm(
      { provider: "antigravity", model: "gemini-2.5-flash", modeId: "", thinkingOptionId: "high" },
      catalog,
    ).thinkingOptionId,
    "",
  );
  // Editing it clears the persisted thinking field instead of treating it as a no-op.
  const profiles = [persisted, ...manyProfiles(5)];
  const routes: RoleRoutes = {
    version: 1,
    roles: {
      coordinator: ["p0"],
      triage: ["p1"],
      explorer: ["p2"],
      redteam: ["p3"],
      worker: ["p_think"],
      reviewer: ["p4"],
    },
  };
  const kit = makeKit({ profiles, roleRoutes: routes, profileOrigins: { p_think: "private" } });
  const harness = makeControllerHarness({ kit, catalog });
  let ctrl = harness.redraw();
  ctrl.priority.startEdit(0);
  ctrl = harness.redraw();
  ctrl.priority.setInlineForm({ provider: "antigravity", model: "gemini-2.5-flash", modeId: "", thinkingOptionId: "high" });
  ctrl = harness.redraw();
  ctrl.priority.confirmInline();
  ctrl = harness.redraw();
  const staged = ctrl.priority.draft?.stagedProfiles.p_think;
  assert.ok(staged);
  assert.equal(Object.hasOwn(staged, "thinkingOptionId"), false);
  });

test("Workbench renders provider coverage hint, responsive layouts and keeps detail buttons clickable when read-only", () => {
  resetState();
  const catalog = makeCatalog();
  const opened: string[] = [];
  const harness = makeRolesHarness({ kit: makeKit(), catalog, onOpenEditRole: (id) => opened.push(id) });
  let { tree, ctrl } = harness.redraw();
  assert.ok(byTestId(tree, "role-workbench-wide"));
  ctrl.priority.startAdd();
  ctrl.priority.setInlineForm({ provider: "antigravity", model: "gemini-2.5-pro", modeId: "full-access", thinkingOptionId: "" });
  tree = harness.redraw().tree;
  assert.match(textOf(tree), /1\/3 online devices have Antigravity enabled/);
  ctrl.priority.cancelInline();
  tree = harness.redraw().tree;
  pressButton(tree, "Open per-device overrides and details for p_priv");
  assert.deepEqual(opened, ["p_priv"]);
  for (const width of [undefined, 0, 860]) {
    resetState();
    const wideTree = makeRolesHarness({ kit: makeKit(), canvasWidth: width }).redraw().tree;
    assert.ok(byTestId(wideTree, "role-workbench-wide"), `expected wide layout at ${width}`);
  }
  for (const variant of [{ canvasWidth: 700, compact: false }, { canvasWidth: 1000, compact: true }]) {
    resetState();
    const compactTree = makeRolesHarness({ kit: makeKit(), ...variant }).redraw().tree;
    assert.ok(byTestId(compactTree, "role-workbench-compact"), `expected compact layout for ${variant.canvasWidth}/${variant.compact}`);
  }
  // Read-only trial: Details stays clickable and RoleEditBody can still open.
  resetState();
  const trialKit = makeKit({ writable: false, readOnlyCode: "TRIAL_UPSTREAM_ONLY", readOnlyReason: "Trial" });
  const trialOpened: string[] = [];
  const trialTree = makeRolesHarness({ kit: trialKit, writable: false, onOpenEditRole: (id) => trialOpened.push(id) }).redraw().tree;
  const details = buttonByLabel(trialTree, "Open per-device overrides and details for p_priv");
  assert.equal(details.props.disabled, false);
  assert.match(textOf(details), /Details/);
  (details.props.onPress as () => void)();
  assert.deepEqual(trialOpened, ["p_priv"]);
  // Protected branch: Device Overrides stays clickable as well.
  resetState();
  const protectedKit = makeKit({ writable: false, readOnlyCode: "PROTECTED_BRANCH", readOnlyReason: "Protected" });
  const protectedTree = makeRolesHarness({ kit: protectedKit, writable: false }).redraw().tree;
  const adapt = buttonByLabel(protectedTree, "Open per-device overrides and details for p_priv");
  assert.equal(adapt.props.disabled, false);
  assert.match(textOf(adapt), /Device Overrides/);
  });

test("Bidirectional mutual exclusion locks workbench and pool editing while allowing clean inline close", () => {
  resetState();
  const hiddenPublish = { isActive: false, isRunning: false } as unknown as HiddenUpstreamController["publish"];
  const hiddenRestore = {
    confirmRoleId: "p_hidden",
    rolesExpanded: true,
    activeKind: "role",
    publish: hiddenPublish,
    setConfirmRoleId: () => {},
    toggleRolesExpanded: () => {},
    restoreRole: async () => {},
    dismiss: () => {},
    reset: () => {},
  } as unknown as HiddenUpstreamController;
  const harness = makeRolesHarness({ kit: makeKit(), hiddenRestore });
  let { tree, ctrl } = harness.redraw();
  assert.equal(buttonByLabel(tree, "+ Add Candidate Model").props.disabled, true);
  assert.equal(buttonByLabel(tree, "Move up p_over").props.disabled, true);
  ctrl.priority.togglePool();
  tree = harness.redraw().tree;
  assert.equal(buttonByLabel(tree, "Reorder roles").props.disabled, true);
  // Forward lock: a workbench draft locks all pool write/reorder triggers.
  resetState();
  const harness2 = makeRolesHarness({ kit: makeKit() });
  ({ tree, ctrl } = harness2.redraw());
  ctrl.priority.change({ type: "move", id: "p_over", delta: -1 });
  ctrl.priority.togglePool();
  tree = harness2.redraw().tree;
  assert.equal(buttonByLabel(tree, "Reorder roles").props.disabled, true);
  assert.equal(buttonByLabel(tree, "+ Add Standalone Profile").props.disabled, true);
  // Clean open inline editor also locks the pool, and clean same-role select keeps selectedRole.
  resetState();
  const harness3 = makeRolesHarness({ kit: makeKit() });
  ({ tree, ctrl } = harness3.redraw());
  ctrl.priority.selectRole("reviewer");
  ctrl.priority.togglePool();
  ctrl.priority.startAdd();
  tree = harness3.redraw().tree;
  assert.equal(buttonByLabel(tree, "Reorder roles").props.disabled, true);
  ctrl.priority.cancelInline();
  ctrl = harness3.redraw().ctrl;
  assert.equal(ctrl.priority.selectedRole, "reviewer");
  });

test("Cold-boot nav badge waits for paseo-engineering kits and reports six roles or profile count", () => {
  resetState();
  const t = createStaticTranslator("en");
  const fleet = { hubLoaded: true } as unknown as ReturnType<typeof useFleetController>;
  const hubSource = (skills: string[], profiles: ReturnType<typeof profile>[] = []): HubSourceInfo =>
    ({
      repository: "https://example.invalid/acme/config.git",
      branch: "main",
      sourceRevision: "a".repeat(40),
      fetchedAt: null,
      error: null,
      profiles,
      skills,
      enablePaseoTools: true,
    }) as unknown as HubSourceInfo;
  const kitStore = (kit: HubKitGetOutput | null, needsInit = false): KitStoreState =>
    ({ needsInit, kit }) as unknown as KitStoreState;
  const rolesCount = (kit: HubKitGetOutput | null, hub: HubSourceInfo | null) =>
    buildNavigationItems({
      kitStore: kitStore(kit),
      hubSource: hub,
      fleet,
      hostModels: [],
      t,
      fleetObsSettled: true,
      attentionCount: 0,
    }).find((item) => item.id === "roles")?.count;
  assert.equal(rolesCount(null, hubSource(["paseo-engineering"])), undefined);
  assert.equal(rolesCount(makeKit(), hubSource(["paseo-engineering"])), 6);
  assert.equal(rolesCount(makeKit({ roleRoutes: undefined }), null), 5);
  assert.equal(rolesCount(null, hubSource(["code-review"], [profile("a", "A", "codex", "gpt-5")])), 1);
  assert.equal(rolesCount(null, null), undefined);
  });

test("Legacy RolesView partial mocks fall back to the classic list and keep hook order stable", async () => {
  resetState();
  const kit = makeKit({ roleRoutes: undefined });
  const legacyReorder = {
    active: false,
    dirty: false,
    orderedProfiles: [],
    enter: () => {},
    move: () => {},
    cancel: () => {},
    save: async () => {},
  } as unknown as RoleReorderController;
  function LegacyHarness() {
    return RolesView({
      kit,
      profiles: kit.profiles as KitProfile[],
      loading: false,
      revalidating: false,
      loadError: null,
      writable: true,
      isCheckingWritable: false,
      hubSupported: true,
      hostModels: [],
      fleetCatalog: makeCatalog(),
      remoteUpdateNotice: null,
      reorder: legacyReorder,
      syncableTargetsCount: 0,
      compact: false,
      colors: FALLBACK_COLORS,
      onOpenCreateRole: () => {},
      onOpenEditRole: () => {},
      onDuplicateRole: () => {},
      onRetryLoad: () => {},
      onApplyRemoteUpdate: () => {},
      onDismissRemoteUpdate: () => {},
      onReloadKit: async () => true,
    });
  }
  const tree = renderComponent(LegacyHarness, {});
  assert.match(textOf(tree), /Private Worker/);
  assert.equal(byTestId(tree, "role-workbench-wide"), undefined);
  // Even with roleRoutes present, a mock without `priority` keeps the classic fallback.
  resetState();
  const routeKit = makeKit();
  function RouteMockHarness() {
    return RolesView({
      kit: routeKit,
      profiles: routeKit.profiles as KitProfile[],
      loading: false,
      revalidating: false,
      loadError: null,
      writable: true,
      isCheckingWritable: false,
      hubSupported: true,
      hostModels: [],
      fleetCatalog: makeCatalog(),
      remoteUpdateNotice: null,
      reorder: legacyReorder,
      syncableTargetsCount: 0,
      compact: false,
      colors: FALLBACK_COLORS,
      onOpenCreateRole: () => {},
      onOpenEditRole: () => {},
      onDuplicateRole: () => {},
      onRetryLoad: () => {},
      onApplyRemoteUpdate: () => {},
      onDismissRemoteUpdate: () => {},
      onReloadKit: async () => true,
    });
  }
  const routeMockTree = renderComponent(RouteMockHarness, {});
  assert.match(textOf(routeMockTree), /Private Worker/);
  assert.equal(byTestId(routeMockTree, "role-workbench-wide"), undefined);
  // Real workbench hook order stays constant across every interactive transition.
  resetState();
  const harness = makeRolesHarness({ kit: makeKit() });
  harness.redraw();
  expectedHookOrder = [...hookOrderLog];
  let firstDraw = harness.redraw();
  let ctrl = firstDraw.ctrl;
  let workbenchTree = firstDraw.tree;
  const draw = () => {
    firstDraw = harness.redraw();
    ctrl = firstDraw.ctrl;
    workbenchTree = firstDraw.tree;
    return firstDraw;
  };
  ctrl.priority.selectRole("reviewer");
  draw();
  ctrl.priority.startAdd();
  draw();
  ctrl.priority.toggleInlineReuse();
  draw();
  ctrl.priority.setInlineForm({ provider: "claude", model: "claude-opus-4", modeId: "", thinkingOptionId: "high" });
  draw();
  ctrl.priority.confirmInline();
  draw();
  assert.deepEqual(ctrl.priority.draft?.routes.roles.reviewer, ["p_shared", "p_over", "p_free"]);
  ctrl.priority.togglePool();
  draw();
  ctrl.priority.togglePool();
  draw();
  ctrl.cancel();
  draw();
  // Display-order reorder lifecycle inside the same hook-order assertion chain.
  ctrl.enter();
  draw();
  ctrl.move(0, 1);
  draw();
  ctrl.cancel();
  draw();
  // CONFLICT recovery inside the same hook-order assertion chain.
  ctrl.priority.change({ type: "move", id: "p_over", delta: -1 });
  draw();
  rpcHandler = () => ({ ok: false, code: "CONFLICT", message: "Changed upstream" });
  await ctrl.save(false);
  draw();
  assert.equal(ctrl.publish.state.gitError?.code, "CONFLICT");
  ctrl.publish.reset();
  draw();
  assert.ok(byTestId(workbenchTree, "role-workbench-wide"));
  expectedHookOrder = null;
  });

test("Recovery banner shows Copy Backup and Load Latest, hides Dismiss on stale-only, and survives failed reload", async () => {
  resetState();
  let reloadCalls = 0;
  const notice: RemoteKitUpdateNotice = {
    revision: "b".repeat(40),
    data: makeKit({ baseRevision: "b".repeat(40) }),
  };
  let dismissed = 0;
  const harness = makeRolesHarness({
    kit: makeKit(),
    remoteUpdateNotice: notice,
    onDismissRemoteUpdate: () => {
      dismissed += 1;
    },
    onReloadKit: async () => {
      reloadCalls += 1;
      return false;
    },
  });
  let { tree, ctrl } = harness.redraw();
  assert.match(textOf(tree), /Repository updated to #bbbbbbb/);
  pressButton(tree, "Dismiss");
  assert.equal(dismissed, 1);
  // With draft changes, Dismiss disappears and Copy Backup is offered instead.
  ctrl.priority.change({ type: "move", id: "p_over", delta: -1 });
  tree = harness.redraw().tree;
  assert.equal(collect(tree, (el) => el.type === "Pressable" && el.props.accessibilityLabel === "Dismiss").length, 0);
  pressButton(tree, "Copy Backup");
  await new Promise((resolveTick) => setTimeout(resolveTick, 0));
  const backup = JSON.parse(copiedTexts[copiedTexts.length - 1]) as Record<string, unknown>;
  assert.equal(backup.version, 1);
  assert.equal(backup.baseRevision, "a".repeat(40));
  assert.equal(backup.effectiveRevision, `${"a".repeat(40)}+${"e".repeat(40)}`);
  assert.deepEqual((backup.roleRoutes as RoleRoutes).roles.worker, ["p_over", "p_priv", "p_up"]);
  assert.deepEqual(backup.upsertedProfiles, []);
  // Stale-only (offline cache) banner has Load Latest and never Dismiss; failed reload keeps the draft.
  resetState();
  const staleKit = makeKit();
  const staleHarness = makeRolesHarness({
    kit: staleKit,
    remoteUpdateNotice: null,
    onReloadKit: async () => {
      reloadCalls += 1;
      return false;
    },
  });
  ({ tree, ctrl } = staleHarness.redraw());
  ctrl.priority.change({ type: "move", id: "p_over", delta: -1 });
  staleKit.stale = true;
  tree = staleHarness.redraw().tree;
  assert.match(textOf(tree), /Click Load Latest/);
  assert.equal(collect(tree, (el) => el.type === "Pressable" && el.props.accessibilityLabel === "Dismiss").length, 0);
  pressButton(tree, "Load Latest");
  await new Promise((resolveTick) => setTimeout(resolveTick, 0));
  ctrl = staleHarness.redraw().ctrl;
  assert.equal(reloadCalls, 1);
  assert.ok(ctrl.priority.draft);
  assert.deepEqual(ctrl.priority.draft?.routes.roles.worker, ["p_over", "p_priv", "p_up"]);
  });

test("Recovery banner hides during active Stage-2 publish and CONFLICT progress offers 1-click backup", async () => {
  resetState();
  const kit = makeKit();
  const notice: RemoteKitUpdateNotice = { revision: "b".repeat(40), data: makeKit({ baseRevision: "b".repeat(40) }) };
  const gate = Promise.withResolvers<void>();
  const harness = makeRolesHarness({
    kit,
    hostModels: [makeSyncableHost()],
    remoteUpdateNotice: notice,
    onGitPublished: (published) => {
      kit.baseRevision = published.baseRevision;
      kit.effectiveRevision = published.effectiveRevision;
    },
    onPushHost: async () => {
      await gate.promise;
      return { ok: true, message: "ok" };
    },
    onReloadKit: async () => true,
  });
  let { tree, ctrl } = harness.redraw();
  ctrl.priority.change({ type: "move", id: "p_over", delta: -1 });
  ({ tree, ctrl } = harness.redraw());
  rpcHandler = (name) => {
    if (name === "paseoshared.hub.kit.publish") {
      return {
        ok: true,
        previousRevision: kit.baseRevision,
        newRevision: "b".repeat(40),
        kit: { ...kit, baseRevision: "b".repeat(40), effectiveRevision: "b".repeat(40) },
        hubSource: { repository: kit.repository, branch: kit.branch, sourceRevision: kit.effectiveRevision },
      };
    }
    return {};
  };
  const pending = ctrl.save(true);
  await new Promise((resolveTick) => setTimeout(resolveTick, 0));
  const mid = harness.redraw();
  assert.ok(mid.ctrl.publish.isActive, "Stage-2 host push should keep publish active");
  assert.equal(mid.ctrl.publish.state.gitStatus, "ok");
  assert.ok(
    mid.ctrl.publish.state.hostResults.some((item) => item.status === "running"),
    "host push should be in Stage-2 running state",
  );
  assert.equal(mid.ctrl.priority.stale, true, "advanced revision makes the draft stale");
  assert.doesNotMatch(textOf(mid.tree), /Repository updated/);
  assert.doesNotMatch(textOf(mid.tree), /Click Load Latest/);
  assert.equal(collect(mid.tree, (el) => el.type === PublishProgressPanel).length, 1);
  gate.resolve();
  await pending;
  resetState();
  // CONFLICT inside PublishProgressPanel exposes the same Copy Backup payload.
  const conflictKit = makeKit();
  const conflictHarness = makeRolesHarness({ kit: conflictKit });
  ({ tree, ctrl } = conflictHarness.redraw());
  ctrl.priority.change({ type: "move", id: "p_over", delta: -1 });
  ({ tree, ctrl } = conflictHarness.redraw());
  rpcHandler = () => ({ ok: false, code: "CONFLICT", message: "Changed upstream" });
  await ctrl.save(false);
  tree = conflictHarness.redraw().tree;
  const progress = collect(tree, (el) => el.type === PublishProgressPanel)[0];
  assert.ok(progress);
  assert.equal(typeof progress.props.onCopyBackup, "function");
  (progress.props.onCopyBackup as () => void)();
  await new Promise((resolveTick) => setTimeout(resolveTick, 0));
  const backup = JSON.parse(copiedTexts[copiedTexts.length - 1]) as { roleRoutes: RoleRoutes };
  assert.deepEqual(backup.roleRoutes.roles.worker, ["p_over", "p_priv", "p_up"]);
  });

test("Workbench hidden-upstream restore renders its progress panel and locks pool rows", () => {
  resetState();
  let dismissed = 0;
  const publish = {
    isActive: true,
    isRunning: false,
    state: { phase: "error", withGit: true, withFleetPush: true, gitStatus: "error", hostResults: [] },
    retryFailed: async () => null,
    retryGit: async () => null,
    reset: () => {},
  } as unknown as HiddenUpstreamController["publish"];
  const hiddenRestore = {
    confirmRoleId: null,
    rolesExpanded: true,
    activeKind: "role",
    publish,
    setConfirmRoleId: () => {},
    toggleRolesExpanded: () => {},
    restoreRole: async () => {},
    dismiss: () => {
      dismissed += 1;
    },
    reset: () => {},
  } as unknown as HiddenUpstreamController;
  const harness = makeRolesHarness({ kit: makeKit(), hiddenRestore });
  let { tree, ctrl } = harness.redraw();
  assert.ok(byTestId(tree, "role-workbench-wide"));
  ctrl.priority.togglePool();
  tree = harness.redraw().tree;
  const progress = collect(tree, (el) => el.type === PublishProgressPanel)[0];
  assert.ok(progress, "workbench must render the hidden-restore progress panel");
  assert.ok(buttonByLabel(tree, "Open per-device overrides and details for p_priv").props.disabled);
  assert.equal(buttonByLabel(tree, "Reorder roles").props.disabled, true);
  const poolRow = collect(
    tree,
    (el) => el.type === "Pressable" && el.props.accessibilityLabel === "Edit role Private Worker",
  );
  assert.equal(poolRow.length, 0, "locked pool rows must not be pressable");
  (progress.props.onDoneClose as () => void)();
  assert.equal(dismissed, 1);
  });

test("Duty grid uses a 2x3 wrap layout on narrow desktop canvases", () => {
  resetState();
  const narrow = makeRolesHarness({ kit: makeKit(), compact: false, canvasWidth: 700 }).redraw().tree;
  assert.ok(byTestId(narrow, "role-workbench-compact"));
  const narrowGrid = byTestId(narrow, "role-duty-grid");
  assert.ok(narrowGrid);
  const narrowStyle = narrowGrid.props.style as { flexDirection?: string; flexWrap?: string; width?: unknown };
  assert.equal(narrowStyle.flexDirection, "row");
  assert.equal(narrowStyle.flexWrap, "wrap");
  assert.equal(narrowStyle.width, "100%");
  const dutyButton = pressables(narrow).find((el) =>
    String(el.props.accessibilityLabel ?? "").startsWith("Worker · "),
  );
  assert.ok(dutyButton);
  assert.equal((dutyButton.props.style as { flexBasis?: string }).flexBasis, "31%");
  resetState();
  const wide = makeRolesHarness({ kit: makeKit(), compact: false, canvasWidth: 860 }).redraw().tree;
  assert.ok(byTestId(wide, "role-workbench-wide"));
  const wideGrid = byTestId(wide, "role-duty-grid");
  const wideStyle = wideGrid?.props.style as { flexDirection?: string; flexWrap?: string; width?: unknown };
  assert.equal(wideStyle.flexDirection, "column");
  assert.equal(wideStyle.flexWrap, "nowrap");
  assert.equal(wideStyle.width, 220);
  resetState();
  const compactTree = makeRolesHarness({ kit: makeKit(), compact: true, canvasWidth: 1000 }).redraw().tree;
  const compactGrid = byTestId(compactTree, "role-duty-grid");
  assert.equal((compactGrid?.props.style as { flexDirection?: string }).flexDirection, "row");
  });

test("English candidate minting keeps generated profile names and UI free of CJK", () => {
  resetState();
  uiEnv.locale = "en";
  const harness = makeRolesHarness({ kit: makeKit() });
  let { tree, ctrl } = harness.redraw();
  ctrl.priority.startAdd();
  ({ tree, ctrl } = harness.redraw());
  ctrl.priority.setInlineForm({ provider: "openrouter", model: "qwen/qwen3-coder", modeId: "full-access", thinkingOptionId: "high" });
  ({ tree, ctrl } = harness.redraw());
  ctrl.priority.confirmInline();
  ({ tree, ctrl } = harness.redraw());
  const addedId = ctrl.priority.draft?.routes.roles.worker[3];
  const staged = addedId ? ctrl.priority.draft?.stagedProfiles[addedId] : undefined;
  assert.ok(staged);
  assert.match(staged.name, /High/);
  assert.doesNotMatch(staged.name, /[\u4e00-\u9fff]/);
  ctrl.priority.togglePool();
  tree = harness.redraw().tree;
  const rendered = textOf(tree);
  assert.match(rendered, /qwen\/qwen3-coder \(Full Access · High\)/);
  assert.doesNotMatch(rendered, /[\u4e00-\u9fff]/);
  });

test("Inline add reuses an existing idle profile by fingerprint without minting", () => {
  resetState();
  const harness = makeControllerHarness({ kit: makeKit() });
  let ctrl = harness.redraw();
  ctrl.priority.selectRole("reviewer");
  ctrl = harness.redraw();
  ctrl.priority.startAdd();
  ctrl = harness.redraw();
  ctrl.priority.setInlineForm({ provider: "claude", model: "claude-opus-4", modeId: "", thinkingOptionId: "high" });
  ctrl = harness.redraw();
  ctrl.priority.confirmInline();
  ctrl = harness.redraw();
  assert.deepEqual(ctrl.priority.draft?.routes.roles.reviewer, ["p_shared", "p_over", "p_free"]);
  assert.equal(Object.keys(ctrl.priority.draft?.stagedProfiles ?? {}).length, 0);
  assert.equal(ctrl.priority.hasDraftChanges, true);
  });

test("Adapted hosts without overrideSource keep in-place edits while untouched upstream overrides promise rebind", () => {
  resetState();
  const idle = profile("p_idle", "Idle Match", "deepseek", "deepseek-flash", {
    modeId: "full-access",
    thinkingOptionId: "xhigh",
  });
  const kit = makeKit({ profiles: [...baseProfiles(), idle] });
  const adaptedOnly = {
    live: {
      roleStatuses: [
        {
          id: "p_priv",
          name: "x",
          expectedProvider: "deepseek",
          expectedModel: "deepseek-flash",
          expectedThinking: "high",
          installed: true,
          actualProvider: "deepseek",
          actualModel: "deepseek-flash",
          actualThinking: "high",
          state: "adapted",
        },
      ],
    },
  } as unknown as HostViewModel;
  const harness = makeControllerHarness({ kit, hostModels: [adaptedOnly] });
  let ctrl = harness.redraw();
  ctrl.priority.startEdit(0);
  ctrl = harness.redraw();
  ctrl.priority.setInlineForm({ provider: "deepseek", model: "deepseek-flash", modeId: "full-access", thinkingOptionId: "xhigh" });
  ctrl = harness.redraw();
  ctrl.priority.confirmInline();
  ctrl = harness.redraw();
  assert.equal(ctrl.priority.draft?.routes.roles.worker[0], "p_priv");
  assert.equal(ctrl.priority.draft?.stagedProfiles.p_priv?.thinkingOptionId, "xhigh");
  // suspendedOverride also counts as a host override.
  resetState();
  const kit2 = makeKit({ profiles: [...baseProfiles(), idle] });
  const suspended = {
    live: {
      roleStatuses: [
        {
          id: "p_priv",
          name: "x",
          expectedProvider: "deepseek",
          expectedModel: "deepseek-flash",
          expectedThinking: "high",
          installed: true,
          actualProvider: "deepseek",
          actualModel: "deepseek-flash",
          actualThinking: "high",
          state: "synced",
          suspendedOverride: { model: "deepseek-flash" },
        },
      ],
    },
  } as unknown as HostViewModel;
  const harness2 = makeControllerHarness({ kit: kit2, hostModels: [suspended] });
  ctrl = harness2.redraw();
  ctrl.priority.startEdit(0);
  ctrl = harness2.redraw();
  ctrl.priority.setInlineForm({ provider: "deepseek", model: "deepseek-flash", modeId: "full-access", thinkingOptionId: "xhigh" });
  ctrl = harness2.redraw();
  ctrl.priority.confirmInline();
  ctrl = harness2.redraw();
  assert.equal(ctrl.priority.draft?.routes.roles.worker[0], "p_priv");
  assert.ok(ctrl.priority.draft?.stagedProfiles.p_priv);
  // Untouched upstream with device overrides must promise a rebind, not an in-place update.
  resetState();
  const upstreamView = makeRolesHarness({ kit: makeKit(), hostModels: [makeHostWithOverride("p_up")] });
  const first = upstreamView.redraw();
  first.ctrl.priority.startEdit(2);
  const upstreamTree = upstreamView.redraw().tree;
  assert.match(textOf(upstreamTree), /will not carry over/);
  assert.doesNotMatch(textOf(upstreamTree), /Updates this configuration in place/);
  resetState();
  const privateView = makeRolesHarness({ kit: makeKit(), hostModels: [makeHostWithOverride("p_priv")] });
  const second = privateView.redraw();
  second.ctrl.priority.startEdit(0);
  const privateTree = privateView.redraw().tree;
  assert.match(textOf(privateTree), /Updates this configuration in place/);
  });

test("Fresh unsaved candidate re-edit at the 60-char boundary and at 49+1=50 keeps the clean id", () => {
  resetState();
  const harness = makeControllerHarness({ kit: makeKit() });
  let ctrl = harness.redraw();
  const form = {
    provider: "myprovider1234",
    model: "org/model-name-1234567890?v",
    modeId: "full-access",
    thinkingOptionId: "low",
  };
  ctrl.priority.startAdd();
  ctrl = harness.redraw();
  ctrl.priority.setInlineForm(form);
  ctrl = harness.redraw();
  ctrl.priority.confirmInline();
  ctrl = harness.redraw();
  const oldId = ctrl.priority.draft?.routes.roles.worker[3];
  assert.ok(oldId);
  assert.equal(oldId.length, 60);
  assert.equal(oldId.includes("__"), false);
  ctrl.priority.startEdit(3);
  ctrl = harness.redraw();
  ctrl.priority.setInlineForm({ ...form, thinkingOptionId: "high" });
  ctrl = harness.redraw();
  ctrl.priority.confirmInline();
  ctrl = harness.redraw();
  assert.equal(ctrl.priority.draft?.routes.roles.worker[3], oldId);
  assert.equal(oldId.endsWith("_2"), false);
  assert.equal(ctrl.priority.draft?.stagedProfiles[oldId]?.thinkingOptionId, "high");
  // 49 in-place edits + 1 fresh unsaved candidate = 50: re-editing the fresh candidate is allowed.
  const base49 = manyProfiles(49);
  const ids = base49.map((entry) => entry.id);
  const routes: RoleRoutes = {
    version: 1,
    roles: {
      coordinator: ["p0"],
      triage: ["p1"],
      explorer: ["p2"],
      redteam: ["p3"],
      worker: ["route_fresh", ...ids],
      reviewer: ["p4"],
    },
  };
  const staged: Record<string, KitProfile> = {};
  for (const entry of base49) staged[entry.id] = { ...entry, notes: "edited" };
  staged.route_fresh = {
    id: "route_fresh",
    name: "Fresh",
    provider: "codex",
    model: "old-fresh",
    modeId: "full-access",
  };
  const kit = makeKit({ profiles: base49, roleRoutes: routes });
  const working = {
    discarding: false,
    reset: false,
    overridden: true,
    original: cloneRoleRoutes(routes),
    routes,
    stagedProfiles: staged,
    repository: kit.repository,
    branch: kit.branch,
    baseRevision: kit.baseRevision,
    effectiveRevision: kit.effectiveRevision ?? "",
  };
  const initial = { provider: "codex", model: "old-fresh", modeId: "full-access", thinkingOptionId: "" };
  const result = confirmInlineCandidate({
    kit,
    draft: working,
    editor: {
      role: "worker",
      mode: "edit",
      targetIndex: 0,
      targetId: "route_fresh",
      initialForm: initial,
      form: { ...initial, model: "new-fresh" },
      reuseOpen: false,
      error: null,
    },
    catalog: makeCatalog(),
    hostModels: [],
    t: createStaticTranslator("en"),
  });
  assert.equal(result.ok, true);
  if (result.ok) {
    const newId = result.draft?.routes.roles.worker[0];
    assert.ok(newId && newId !== "route_fresh" && newId.startsWith("route_codex_new_fresh"));
    assert.equal(result.draft?.stagedProfiles.route_fresh, undefined);
    assert.equal(result.draft?.routes.roles.worker.length, 50);
  }
  });

test("Per-role 50 candidate limit guards inline confirm and startAdd", () => {
  resetState();
  const profiles50 = manyProfiles(50);
  const workerIds = profiles50.map((entry) => entry.id);
  const routes: RoleRoutes = {
    version: 1,
    roles: {
      coordinator: ["p0"],
      triage: ["p0"],
      explorer: ["p0"],
      redteam: ["p0"],
      worker: workerIds,
      reviewer: ["p1"],
    },
  };
  const kit = makeKit({ profiles: profiles50, roleRoutes: routes });
  const addForm = { provider: "codex", model: "fifty-first", modeId: "full-access", thinkingOptionId: "" };
  const result = confirmInlineCandidate({
    kit,
    draft: null,
    editor: {
      role: "worker",
      mode: "add",
      targetIndex: null,
      targetId: null,
      initialForm: addForm,
      form: addForm,
      reuseOpen: false,
      error: null,
    },
    catalog: makeCatalog(),
    hostModels: [],
    t: createStaticTranslator("en"),
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.errorKey, "routing.limit");
  const harness = makeControllerHarness({ kit });
  let ctrl = harness.redraw();
  ctrl.priority.selectRole("worker");
  ctrl = harness.redraw();
  assert.equal(ctrl.priority.activeRoutes?.roles.worker.length, 50);
  ctrl.priority.startAdd();
  ctrl = harness.redraw();
  assert.equal(ctrl.priority.inlineEditor, null);
  });

test("handleSameTabRolesClick clears clean inline editors and order mode without touching dirty states", () => {
  resetState();
  let inlineCancelled = 0;
  let cancelled = 0;
  interface FakeReorder {
    active: boolean;
    dirty: boolean;
    orderModeActive?: boolean;
    publish: { isRunning: boolean };
    priority?: { inlineOpen: boolean; cancelInline: () => void };
    cancel: () => void;
  }
  const base: FakeReorder = {
    active: true,
    dirty: false,
    orderModeActive: false,
    publish: { isRunning: false },
    priority: {
      inlineOpen: true,
      cancelInline: () => {
        inlineCancelled += 1;
      },
    },
    cancel: () => {
      cancelled += 1;
    },
  };
  const click = (patch: Partial<FakeReorder>) =>
    handleSameTabRolesClick({ ...base, ...patch } as unknown as ReturnType<typeof useRoleReorderController>);
  click({});
  assert.deepEqual([inlineCancelled, cancelled], [1, 0]);
  click({
    priority: {
      inlineOpen: false,
      cancelInline: () => {
        inlineCancelled += 1;
      },
    },
    orderModeActive: true,
  });
  assert.deepEqual([inlineCancelled, cancelled], [1, 1]);
  click({ dirty: true, orderModeActive: true });
  click({ publish: { isRunning: true }, orderModeActive: true });
  assert.deepEqual([inlineCancelled, cancelled], [1, 1]);
  click({ priority: undefined, orderModeActive: undefined, active: true });
  assert.equal(cancelled, 2);
  });
