import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { createRequire, registerHooks } from 'node:module';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import './setup.ts';
import { createStaticTranslator, resolveFromResources } from '../client/i18n-resources.ts';

const runtimeApp =
  process.env.PASEO_RUNTIME_APP ?? join(homedir(), '.local/share/paseo-runtime/app');
const runtimeCompilerEsbuild = resolve(
  join(runtimeApp, 'node_modules/@getpaseo/server/dist/server/server/plugins/compiler-esbuild.js'),
);
const pluginRootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
let esbuild: any;
if (existsSync(runtimeCompilerEsbuild)) {
  const { loadEsbuild } = await import(pathToFileURL(runtimeCompilerEsbuild).href);
  esbuild = loadEsbuild();
} else {
  const localRequire = createRequire(join(pluginRootDir, 'package.json'));
  esbuild = localRequire('esbuild');
}

let states: any[] = [],
  stateCursor = 0,
  hookOrderLog: string[] = [],
  expectedHookOrder: string[] | null = null,
  effectCallbacks: Array<() => any> = [],
  settingsState: any,
  rpcCalls: any[] = [],
  rpcHandler: ((name: string, data: any) => any) | null = null;

// Stateful boundary components stopped during shallow parent expansion so hook slots remain isolated.
const STATEFUL_BOUNDARIES = new Set([
  'SettingsScreen',
  'RoleEditBody',
  'SharedPromptEditBody',
  'SkillEditorBody',
  'DeviceManageBody',
  'SettingsView',
  'ModelConfigForm',
  'FormSelectRow',
  'PublishProgressPanel',
  'PluginUpdateRailPill',
  'PluginUpdateCompactDot',
  'PluginUpdateSettingsCard',
  'PluginVersionAboutCard',
]);

function expandCustomTree(node: any, stopAt?: Set<string>): any {
  const boundaries = stopAt ?? STATEFUL_BOUNDARIES;
  if (!node) return node;
  if (Array.isArray(node)) return node.map((item) => expandCustomTree(item, boundaries));
  if (typeof node === 'object') {
    if (
      typeof node.type === 'function' &&
      node.type.displayName !== 'Modal' &&
      !boundaries.has(node.type.name)
    ) {
      return expandCustomTree(node.type(node.props ?? {}), boundaries);
    }
    return {
      ...node,
      props: {
        ...(node.props ?? {}),
        trailing: expandCustomTree(node.props?.trailing, boundaries),
        children: expandCustomTree(node.props?.children, boundaries),
        mcpSlot: expandCustomTree(node.props?.mcpSlot, boundaries),
        gitStatusSlot: expandCustomTree(node.props?.gitStatusSlot, boundaries),
      },
    };
  }
  return node;
}

function render(Component: any, props: any = {}, stopAt?: Set<string>) {
  stateCursor = 0;
  hookOrderLog = [];
  effectCallbacks = [];
  const raw = Component(props);
  if (expectedHookOrder) {
    assert.deepEqual(
      hookOrderLog,
      expectedHookOrder,
      'React hook call order must remain identical across state transitions',
    );
  }
  return expandCustomTree(raw, stopAt);
}

function collect(node: any, predicate: (el: any) => boolean, out: any[] = []): any[] {
  if (!node) return out;
  if (Array.isArray(node)) {
    for (const item of node) collect(item, predicate, out);
    return out;
  }
  if (typeof node === 'object') {
    if (predicate(node)) out.push(node);
    collect(node.props?.trailing, predicate, out);
    collect(node.props?.children, predicate, out);
    collect(node.props?.mcpSlot, predicate, out);
    collect(node.props?.gitStatusSlot, predicate, out);
  }
  return out;
}

function textOf(node: any): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  if (typeof node === 'object') {
    const parts: string[] = [];
    for (const k of ['label', 'hint', 'error', 'actionLabel', 'title', 'text', 'placeholder']) {
      if (typeof node.props?.[k] === 'string') parts.push(node.props[k]);
    }
    if (node.props?.trailing) parts.push(textOf(node.props.trailing));
    if (node.props?.children) parts.push(textOf(node.props.children));
    if (node.props?.mcpSlot) parts.push(textOf(node.props.mcpSlot));
    if (node.props?.gitStatusSlot) parts.push(textOf(node.props.gitStatusSlot));
    return parts.join(' ');
  }
  return '';
}

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'react')
      return {
        url:
          'data:text/javascript,' +
          encodeURIComponent(`
   export default {Fragment:'Fragment',createElement:(type,props,...children)=>({type,props:{...(props||{}),children:children.length<=1?children[0]:children}})};
   export const Fragment='Fragment';
   export function useState(init){globalThis.__uiHook.hooks.push('useState');const idx=globalThis.__uiHook.cursor++;const slots=globalThis.__uiHook.states;if(!(idx in slots))slots[idx]=typeof init==='function'?init():init;return [slots[idx],v=>{slots[idx]=typeof v==='function'?v(slots[idx]):v;}];}
   export function useRef(init){globalThis.__uiHook.hooks.push('useRef');const idx=globalThis.__uiHook.cursor++;if(!(idx in globalThis.__uiHook.states))globalThis.__uiHook.states[idx]={current:init};return globalThis.__uiHook.states[idx];}
   export function useEffect(fn){globalThis.__uiHook.hooks.push('useEffect');if(typeof fn==='function')globalThis.__uiHook.effects.push(fn);}
   export function useMemo(fn){globalThis.__uiHook.hooks.push('useMemo');return fn();}
   export function useCallback(fn){globalThis.__uiHook.hooks.push('useCallback');return fn;}
  `),
        shortCircuit: true,
      };
    if (specifier === 'react/jsx-runtime')
      return {
        url:
          'data:text/javascript,' +
          encodeURIComponent(`
   export const Fragment='Fragment';
   export function jsx(type,props,key){return {type,key,props:props||{}};}
   export const jsxs=jsx;
  `),
        shortCircuit: true,
      };
    if (specifier === 'react-native')
      return {
        url:
          'data:text/javascript,' +
          encodeURIComponent(
            `export const Text='Text';export const View='View';export const Pressable='Pressable';export const ActivityIndicator='ActivityIndicator';`,
          ),
        shortCircuit: true,
      };
    if (specifier === '@getpaseo/plugin/client')
      return {
        url:
          'data:text/javascript,' +
          encodeURIComponent(`
   export function useWorkspaceLayout(id){return globalThis.__uiHook.workspaceLayout?.(id);}
   export function useComposers(){return globalThis.__uiHook.composers;}
   export function useSettings(){return globalThis.__uiHook.settings();}
   export function useRpc(c){return input=>globalThis.__uiHook.rpc(c,input);}
   export function defineTranslations(definition){
     const resources = definition?.resources ?? {};
     return {
       resources,
       message(key, options){
         return Object.freeze({ __paseoMessage: true, resources, key, options });
       },
     };
   }
   export function useTranslation(messages){
     const locale = globalThis.__uiHook.locale ?? 'zh-CN';
     const t = (key, options) => globalThis.__uiHook.resolveTranslation(messages, key, options, locale);
     return { locale, t };
   }
  `),
        shortCircuit: true,
      };
    if (specifier === '@getpaseo/plugin/client/ui')
      return {
        url:
          'data:text/javascript,' +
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
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.endsWith('.tsx')) {
      const { code } = esbuild.transformSync(readFileSync(fileURLToPath(url), 'utf8'), {
        loader: 'tsx',
        jsx: 'automatic',
      });
      return { format: 'module', source: code, shortCircuit: true };
    }
    return next(url, context);
  },
});

const toasts: Array<[string, string]> = [];
const copiedTexts: string[] = [];

const uiHook = {
  composers: [] as unknown[],
  workspaceLayout: undefined as undefined | ((id: string) => { open(input: unknown): unknown }),
  locale: 'zh-CN',
  resolveTranslation: (messages: any, key: string, options: any, locale?: string) =>
    resolveFromResources(messages?.resources ?? {}, key, options, locale),
  get cursor() {
    return stateCursor;
  },
  set cursor(v: number) {
    stateCursor = v;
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
  settings: () => settingsState,
  rpc: async (c: any, input: any) => {
    const parsed = c?.input?.safeParse ? c.input.safeParse(input) : { success: true, data: input };
    if (!parsed.success) {
      throw Error(`Invalid RPC input for ${c?.name}: ${parsed.error?.message}`);
    }
    rpcCalls.push([c.name, parsed.data]);
    return rpcHandler ? rpcHandler(c.name, parsed.data) : parsed.data;
  },
};

(globalThis as any).__uiHook = uiHook;

const { SettingsScreen } = await import('../client/settings-screen.tsx');
const { Dashboard } = await import('../client/dashboard.tsx');
const { SidebarObserver } = await import('../client/sidebar-observer.tsx');
const {
  clearSharedInspections,
  publishHubDirectoryUpdate,
  publishSharedInspection,
  updateObserverStatus,
} = await import('../client/observer-state.ts');
const { initialHostDraftForRole } = await import('../client/role-hosts-section.tsx');
const { executeHostPushQueue } = await import('../client/kit-publish-runner.ts');
const { usePolicyDraft } = await import('../client/use-policy-draft.ts');
const { DetailPageLayout } = await import('../client/detail-page-layout.tsx');
const { PolicySchema } = await import('../shared/settings.ts');
const TEST_REPO = 'https://example.invalid/acme/paseo-config.git';
const { FALLBACK_COLORS } = await import('../client/ui-primitives.tsx');
const { FormSelectRow } = await import('../client/form-select-row.tsx');
const {
  ModelConfigForm,
  buildFleetProviderCatalog,
  buildHostProviderCatalog,
  cascadeModelConfigChange,
} = await import('../client/model-config-form.tsx');
const { RoleEditBody } = await import('../client/role-edit-view.tsx');
const { RolesView } = await import('../client/roles-view.tsx');
const { SkillsView } = await import('../client/skills-view.tsx');
const { SkillEditorBody } = await import('../client/skill-editor-view.tsx');
const { DeviceManageBody } = await import('../client/device-manage-view.tsx');
const { DevicesView } = await import('../client/devices-view.tsx');
const { SettingsView } = await import('../client/settings-view.tsx');
const { KitInitCard, useKitInitDraft } = await import('../client/kit-init-card.tsx');
const { useHiddenUpstreamController } = await import('../client/use-hidden-upstream.ts');
const { DEFAULT_UPSTREAM_REPOSITORY, DEFAULT_UPSTREAM_BRANCH } = await import('../shared/settings.ts');
const { clearKitClientCache, useKitStore } = await import('../client/kit-store.ts');
const { useFleetTranslation } = await import('../client/i18n.ts');
const { default: contributeClient } = await import('../index.client.tsx');
const { deriveHostViewModel } = await import('../client/fleet-model.ts');
const { PublishProgressPanel } = await import('../client/publish-progress-panel.tsx');
const { HostRow } = await import('../client/host-row.tsx');
const { AnchorPromptModal } = await import('../client/host-modals.tsx');
const { useRoleReorderController } = await import('../client/use-role-reorder.ts');
const { useFleetController } = await import('../client/use-fleet-controller.ts');
const { fetchHubSnapshot, publishHubKit, clearHubSnapshotCache } = await import('../server/hub-sync.ts');

function findHubSlot(): number {
  const idx = states.findIndex(
    (s) => s && typeof s === 'object' && 'supported' in s && Array.isArray(s.hosts),
  );
  assert.ok(idx >= 0, 'expected hubDirectory state slot');
  return idx;
}


function routeFixture() {
  const profiles = [
    { id: 'coder', name: 'Builder', provider: 'codex', model: 'gpt-5', modeId: 'auto-review', thinkingOptionId: 'high' },
    { id: 'review', name: 'Auditor', provider: 'antigravity', model: 'gemini-pro', thinkingOptionId: 'medium' },
    { id: 'backup', name: 'Alternative', provider: 'gemini', model: 'gemini-lab' },
    { id: 'unsupported', name: 'Excluded', provider: 'acp', model: 'gpt-auto' },
    { id: 'not an id', name: 'Invalid', provider: 'codex', model: 'gpt-5' },
  ];
  const roles = {
    coordinator: ['review'], triage: ['review'], explorer: ['review'], redteam: ['coder'],
    worker: ['coder', 'review'], reviewer: ['review', 'coder'],
  };
  return makeSampleKit({
    profiles, roleRoutes: { version: 1, roles }, roleRoutesOverridden: true,
    effectiveRevision: 'a'.repeat(40) + '+' + 'e'.repeat(40),
  });
}

test('Dispatch priorities preserve ordered references through conflicts, commit only a delta and reset via null', async () => {
  const kit = routeFixture();
  const original = structuredClone(kit);
  const payloads: Record<string, unknown>[] = [];
  let conflict = true;
  let remoteChanged = false;
  let ctrl: ReturnType<typeof useRoleReorderController>;
  function Harness() {
    ctrl = useRoleReorderController({
      kit, writable: kit.writable, hostModels: [], remoteChanged,
      rpc: (command, data) => uiHook.rpc(command, data),
      onPublishBusyChange: () => {}, onGitPublished: () => {},
      onPushHost: async () => ({ ok: true, message: 'ok' }),
      toast: { show: () => {}, error: () => {} },
    });
    return null;
  }
  rpcHandler = (name, data) => {
    assert.equal(name, 'paseoshared.hub.kit.publish');
    payloads.push(data);
    return conflict ? { ok: false, code: 'CONFLICT', message: 'Changed' } : {
      ok: true, previousRevision: kit.baseRevision, newRevision: 'b'.repeat(40), kit,
      hubSource: { repository: kit.repository, branch: kit.branch, sourceRevision: kit.effectiveRevision },
    };
  };
  states = [];
  expectedHookOrder = null;
  try {
    const redraw = () => render(Harness);
    redraw();
    expectedHookOrder = [...hookOrderLog];
    assert.equal(ctrl!.active, false);
    assert.equal(ctrl!.dirty, false);
    ctrl!.priority.change({ type: 'move', id: 'review', delta: -1 });
    redraw();
    assert.equal(ctrl!.active, true);
    ctrl!.priority.change({ type: 'add', id: 'backup' });
    redraw();
    ctrl!.priority.change({ type: 'add', id: 'backup' });
    ctrl!.priority.change({ type: 'add', id: 'unsupported' });
    ctrl!.priority.change({ type: 'add', id: 'missing' });
    redraw();
    assert.deepEqual(ctrl!.priority.draft?.routes.roles.worker, ['review', 'coder', 'backup']);
    assert.equal(ctrl!.dirty, true);
    assert.deepEqual(kit, original);
    await ctrl!.save(false);
    redraw();
    assert.equal(ctrl!.publish.state.gitError?.code, 'CONFLICT');
    assert.equal(ctrl!.dirty, true);
    ctrl!.publish.reset();
    redraw();
    assert.deepEqual(ctrl!.priority.draft?.routes.roles.worker, ['review', 'coder', 'backup']);
    const delta = payloads[0];
    assert.equal(delta.roleRoutesBaseRevision, original.effectiveRevision);
    assert.equal(delta.profileOrder, undefined);
    assert.equal(delta.profiles, undefined);
    assert.equal(delta.upsertedProfiles, undefined);
    assert.deepEqual(delta.roleRoutes, { version: 1, roles: { ...original.roleRoutes.roles, worker: ['review', 'coder', 'backup'] } });
    kit.effectiveRevision = 'c'.repeat(40);
    redraw();
    await ctrl!.save(false);
    kit.effectiveRevision = original.effectiveRevision;
    remoteChanged = true;
    redraw();
    await ctrl!.save(false);
    remoteChanged = false;
    kit.stale = true;
    redraw();
    await ctrl!.save(false);
    kit.stale = false;
    kit.writable = false;
    redraw();
    await ctrl!.save(false);
    assert.equal(payloads.length, 1);
    kit.writable = true;
    redraw();
    ctrl!.priority.change({ type: 'select', role: 'triage' });
    redraw();
    ctrl!.priority.change({ type: 'remove', id: 'review' });
    redraw();
    assert.deepEqual(ctrl!.priority.draft?.routes.roles.triage, ['review']);
    ctrl!.priority.change({ type: 'reset' });
    redraw();
    conflict = false;
    await ctrl!.save(false);
    redraw();
    assert.equal(ctrl!.active, false);
    assert.equal(payloads[1].roleRoutes, null);
    assert.equal(payloads[1].roleRoutesBaseRevision, original.effectiveRevision);
  } finally {
    rpcHandler = null;
    states = [];
    expectedHookOrder = null;
  }
});

test('Workflow dispatch priorities offer only eligible IDs, support node navigation, repair broken references, and respect read-only state', async () => {
  const { SkillWorkflowCard } = await import('../client/skill-workflow-card.tsx');
  const kit = routeFixture();
  const routes = kit.roleRoutes;
  let compact = false;
  let edited = '';
  let selectedStageId = 'build';
  const previous = uiHook.locale;
  const wf = {
    version: 1 as const,
    skill: 'paseo-engineering',
    roles: [
      { id: 'worker', writable: true, name: { en: 'Isolated Worker', 'zh-CN': '隔离执行员' }, summary: 'Builds' },
      { id: 'triage', writable: false, name: { en: 'Essence Triage', 'zh-CN': '本质分流官' }, summary: 'Triages' },
    ],
    modes: [
      {
        id: 'gear-1',
        name: 'Gear 1',
        stages: [
          { id: 'triage', name: { en: 'Root Triage', 'zh-CN': '本质分流' }, role: 'triage' },
          { id: 'build', name: { en: 'Build', 'zh-CN': '隔离实现' }, role: 'worker' },
        ],
      },
    ],
  };
  function RolesOnlyHarness() {
    const reorder = useRoleReorderController({
      kit, writable: kit.writable, hostModels: [], rpc: uiHook.rpc,
      onPublishBusyChange: () => {}, onGitPublished: () => {},
      onPushHost: async () => ({ ok: true, message: 'ok' }),
      toast: { show: () => {}, error: () => {} },
    });
    return RolesView({
      ...useFleetTranslation(),
      kit, writable: kit.writable, profiles: kit.profiles, loading: false, revalidating: false,
      loadError: null, isCheckingWritable: false, hubSupported: true, hostModels: [],
      fleetCatalog: makeSampleFleetCatalog(), remoteUpdateNotice: null, syncableTargetsCount: 2,
      reorder, compact, colors: FALLBACK_COLORS, onOpenCreatePreset: () => {}, onOpenCreatePersonalAgent: () => {},
      onOpenEditRole: (id) => { edited = id; }, onDuplicateRole: () => {}, onRetryLoad: () => {},
      onApplyRemoteUpdate: () => {}, onDismissRemoteUpdate: () => {}, onReloadKit: async () => true,
    });
  }
  function WorkflowHarness() {
    const locale = uiHook.locale === 'zh-CN' ? 'zh-CN' : 'en';
    const reorder = useRoleReorderController({
      kit, writable: kit.writable, hostModels: [], rpc: uiHook.rpc,
      onPublishBusyChange: () => {}, onGitPublished: () => {},
      onPushHost: async () => ({ ok: true, message: 'ok' }),
      toast: { show: () => {}, error: () => {} },
    });
    const { flow } = useHiddenUpstreamController({
      onRequestLatest: unexpectedWorkflowConflict,
      kit, priority: reorder.priority, writable: kit.writable, hostModels: [], rpc: uiHook.rpc,
      onPublishBusyChange: () => {}, onGitPublished: () => {},
      onPushHost: async () => ({ ok: true, message: 'ok' }),
      toast: { show: () => {}, error: () => {} }, t: createStaticTranslator(locale),
    });
    return SkillWorkflowCard({
      flow,
      skillName: 'paseo-engineering',
      workflow: wf,
      skillEnabled: true,
      kit,
      reorder,
      fleetCatalog: makeSampleFleetCatalog(),
      hostModels: [],
      writable: kit.writable,
      busy: false,
      syncableTargetsCount: 2,
      selectedStageId,
      onSelectStage: (id) => { selectedStageId = id; },
      onSelectDuty: (duty) => reorder.priority.selectRole(duty),
      onOpenEditRole: (id) => { edited = id; },
      locale,
      compact,
      colors: FALLBACK_COLORS,
      t: createStaticTranslator(locale),
    });
  }
  states = [];
  expectedHookOrder = null;
  uiHook.locale = 'en';
  try {
    // RolesView never renders skill-internal candidate panels even when roleRoutes is present!
    assert.doesNotMatch(textOf(render(RolesOnlyHarness)), /Add Candidate/);
    assert.match(textOf(render(RolesOnlyHarness)), /Builder.*Codex · gpt-5/);

    states = [];
    expectedHookOrder = null;
    const button = (name: string) => {
      const item = collect(render(WorkflowHarness), (el) => el.type === 'Pressable' && el.props.accessibilityLabel === name);
      assert.equal(item.length, 1, 'Expected a unique button for ' + name);
      return item[0].props;
    };
    const press = (name: string) => {
      const item = button(name);
      assert.ok(!item.disabled, name);
      item.onPress();
    };
    kit.roleRoutes = routes;
    const initial = textOf(render(WorkflowHarness));
    expectedHookOrder = [...hookOrderLog];
    assert.deepEqual(kit.roleRoutes.roles.worker, ['coder', 'review']);
    assert.match(initial, /Model priority \(Isolated Worker\)/);
    assert.match(initial, /gpt-5/);
    assert.doesNotMatch(initial, /[\u4e00-\u9fff]/);
    assert.ok(button('Move up coder').disabled);
    // Inline add reuses only selectable existing profiles not already in this duty.
    press('+ Add Candidate');
    const [picker] = collect(render(WorkflowHarness), (el) => el.type === FormSelectRow);
    assert.deepEqual(picker.props.options.map((option: {value: string}) => option.value), ['backup']);
    picker.props.onSelect('backup');
    assert.match(textOf(render(WorkflowHarness)), /gemini-lab/);
    press('Move up backup');
    const panel = collect(render(WorkflowHarness), (el) => el.props?.testID === 'workflow-inspector-candidates')[0];
    assert.ok(textOf(panel).indexOf('gemini-lab') < textOf(panel).indexOf('gemini-pro'));
    press('Remove backup from this priority list');
    // Click triage node on flowchart -> switches inspector to Essence Triage (1 candidate, remove disabled)
    const triageNode = collect(render(WorkflowHarness), (el) => el.props?.testID === 'workflow-stage-node-triage')[0];
    triageNode.props.onPress();
    assert.ok(button('Remove review from this priority list').disabled);
    compact = true;
    uiHook.locale = 'zh-CN';
    const buildNode = collect(render(WorkflowHarness), (el) => el.props?.testID === 'workflow-stage-node-build')[0];
    buildNode.props.onPress();
    press('上移角色 review');
    assert.ok(!button('保存').disabled);
    press('放弃修改');
    uiHook.locale = 'en';
    press('Change model for candidate #1');
    assert.equal(collect(render(WorkflowHarness), (el) => el.type === ModelConfigForm).length, 1);
    press('Cancel');
    press('Edit role coder');
    assert.equal(edited, 'coder');
    // A new upstream skill may reference a profile hidden in the overlay before this editor existed.
    kit.roleRoutesOverridden = false;
    kit.roleRoutes = { ...routes, roles: { ...routes.roles, worker: ['hidden', 'coder', 'review'] } };
    assert.match(textOf(render(WorkflowHarness)), /Missing or ineligible configuration \(hidden\)/);
    press('Remove hidden from this priority list');
    assert.doesNotMatch(textOf(render(WorkflowHarness)), /Missing or ineligible configuration/);
    assert.ok(!button('Save').disabled);
    press('Discard');
    kit.roleRoutes = routes;
    kit.roleRoutesOverridden = true;
    uiHook.locale = 'zh-CN';
    kit.writable = false;
    assert.ok(button('上移角色 review').disabled);
    assert.ok(button('+ 添加备选模型').disabled);
  } finally {
    uiHook.locale = previous;
    states = [];
    expectedHookOrder = null;
  }
});

test('Dispatch priorities protect referenced shared profiles against deletion while allowing removal of other profiles', () => {
  const kit = routeFixture();
  const previous = uiHook.locale;
  uiHook.locale = 'en';
  function edit(roleId: string) {
    states = [];
    expectedHookOrder = null;
    return textOf(render(RoleEditBody, {
      open: true, kit, roleId, writable: true, isCheckingWritable: false, hostModels: [],
      fleetCatalog: makeSampleFleetCatalog(), rpc: uiHook.rpc, compact: true, colors: FALLBACK_COLORS,
      closeHandlerRef: { current: null }, onClose: () => {}, onPublishBusyChange: () => {},
      onGitPublished: () => {}, onPushHost: async () => ({ ok: true, message: 'ok' }),
      onClearHostRoleOverride: () => {}, onReloadKit: async () => true,
      toast: { show: () => {}, error: () => {} },
    }));
  }
  try {
    assert.match(edit('review'), /Remove this configuration from dispatch priorities first/);
    assert.doesNotMatch(edit('backup'), /Remove this configuration from dispatch priorities first/);
  } finally {
    uiHook.locale = previous;
    states = [];
    expectedHookOrder = null;
  }
});

test('Dispatch priorities sync once to eligible hosts and lock changes during publish', async () => {
  const kit = routeFixture();
  kit.roleRoutesOverridden = false;
  const hosts = [
    { serverId: 'active', label: 'Online', online: true },
    { serverId: 'paused', label: 'Paused', online: true, paused: true },
    { serverId: 'excluded', label: 'Excluded', online: true, excluded: true },
    { serverId: 'offline', label: 'Offline', online: false },
  ].map(makeHostModel);
  let ctrl: ReturnType<typeof useRoleReorderController>;
  const pushed: string[] = [];
  let writes = 0;
  const gate = Promise.withResolvers<void>();
  rpcHandler = async () => {
    writes++;
    await gate.promise;
    return {
      ok: true, previousRevision: kit.baseRevision, newRevision: 'b'.repeat(40), kit,
      hubSource: { repository: kit.repository, branch: kit.branch, sourceRevision: kit.effectiveRevision },
    };
  };
  function Harness() {
    ctrl = useRoleReorderController({
      kit, writable: true, hostModels: hosts, rpc: uiHook.rpc,
      onPublishBusyChange: () => {}, onGitPublished: () => {},
      onPushHost: async (id) => {
        pushed.push(id);
        return { ok: true, message: 'ok' };
      },
      toast: { show: () => {}, error: () => {} },
    });
    return null;
  }
  expectedHookOrder = null;
  states = [];
  try {
    render(Harness);
    ctrl!.priority.change({ type: 'reset' });
    render(Harness);
    assert.equal(ctrl!.dirty, false);
    ctrl!.priority.change({ type: 'add', id: 'backup' });
    render(Harness);
    const pending = ctrl!.save(true);
    render(Harness);
    assert.equal(ctrl!.publish.isRunning, true);
    ctrl!.priority.change({ type: 'remove', id: 'backup' });
    ctrl!.cancel();
    await ctrl!.save(true);
    render(Harness);
    assert.deepEqual(ctrl!.priority.draft?.routes.roles.worker, ['coder', 'review', 'backup']);
    assert.deepEqual(pushed, []);
    gate.resolve();
    await pending;
    render(Harness);
    assert.deepEqual(pushed, ['active']);
    assert.equal(writes, 1);
    assert.equal(ctrl!.active, false);
  } finally {
    gate.resolve();
    rpcHandler = null;
    states = [];
    expectedHookOrder = null;
  }
});

function makeSampleKit(overrides: Partial<any> = {}): any {
  const rev = overrides.baseRevision ?? 'a'.repeat(40);
  return {
    repository: 'https://example.invalid/acme/paseo-config.git',
    branch: 'main',
    baseRevision: rev,
    fetchedAt: '2026-12-04T09:00:00Z',
    enablePaseoTools: true,
    profiles: [
      {
        id: 'paseo_auto_dev_coordinator',
        name: '自动开发·协调',
        provider: 'codex',
        model: 'gpt-5.4-mini',
        modeId: 'auto-review',
        thinkingOptionId: 'high',
        notes: '协调任务拆分',
      },
      {
        id: 'paseo_auto_dev_worker',
        name: '自动开发·执行',
        provider: 'codex',
        model: 'gpt-5.4-mini',
        modeId: 'full-access',
        thinkingOptionId: 'medium',
        notes: '负责实现',
      },
    ],
    skills: [
      {
        name: 'paseo-auto-dev',
        skillMd: '---\nname: paseo-auto-dev\ndescription: 自动化协作流程\n---\n\n# Auto Dev\n',
        companionFiles: ['checklist.md'],
        sizeBytes: 72,
      },
      {
        name: 'code-review',
        skillMd: '---\nname: code-review\ndescription: 代码审查\n---\n\n# Review\n',
        companionFiles: [],
        sizeBytes: 54,
      },
    ],
    writable: true,
    writableStatus: 'ready',
    fromCache: false,
    readOnlyReason: null,
    gitIdentityFallback: false,
    ...overrides,
  };
}

function makeSampleFleetCatalog(): any {
  return {
    providers: ['antigravity', 'codex'],
    inspectedHostCount: 2,
    providerDetails: {
      antigravity: {
        id: 'antigravity',
        label: 'Antigravity',
        availableHostCount: 2,
        totalHostCount: 2,
        defaultModeId: 'full-access',
        modes: [{ id: 'full-access', label: 'Full access' }],
        modelCount: 12,
      },
      codex: {
        id: 'codex',
        label: 'Codex',
        availableHostCount: 2,
        totalHostCount: 2,
        defaultModeId: 'auto-review',
        modes: [
          { id: 'default', label: 'Default Permissions' },
          { id: 'auto-review', label: 'Auto-review' },
          { id: 'full-access', label: 'Full Access' },
        ],
        modelCount: 2,
      },
      claude: {
        id: 'claude',
        label: 'Claude',
        availableHostCount: 0,
        totalHostCount: 2,
        defaultModeId: 'auto',
        modes: [{ id: 'auto', label: 'Auto' }],
        modelCount: 0,
      },
    },
    modelsByProvider: {
      codex: [
        {
          id: 'gpt-5.4-mini',
          label: 'GPT-5.4 Mini',
          isDefault: true,
          defaultThinkingOptionId: 'high',
          thinkingOptions: [
            { id: 'low', label: 'Low' },
            { id: 'medium', label: 'Medium' },
            { id: 'high', label: 'High' },
          ],
        },
        {
          id: 'gpt-5.5-mini',
          label: 'GPT-5.5 Mini',
          defaultThinkingOptionId: 'high',
          thinkingOptions: [
            { id: 'low', label: 'Low' },
            { id: 'high', label: 'High' },
          ],
        },
      ],
      antigravity: [
        { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', isDefault: true, thinkingOptions: [] },
        { id: 'gemini-3.5-pro', label: 'Gemini 3.5 Pro', thinkingOptions: [] },
        { id: 'gemini-3.5-flash', label: 'Gemini 3.5 Flash', thinkingOptions: [] },
        { id: 'gemini-3-ultra', label: 'Gemini 3 Ultra', thinkingOptions: [] },
        { id: 'gemini-3-mini', label: 'Gemini 3 Mini', thinkingOptions: [] },
        { id: 'claude-opus-4-6', label: 'Claude Opus 4.6', thinkingOptions: [] },
        { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', thinkingOptions: [] },
        { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5', thinkingOptions: [] },
        { id: 'claude-opus-4-5', label: 'Claude Opus 4.5', thinkingOptions: [] },
        { id: 'claude-sonnet-4-5', label: 'Claude Sonnet 4.5', thinkingOptions: [] },
        { id: 'gpt-5.4-codex', label: 'GPT 5.4 Codex', thinkingOptions: [{ id: 'high', label: 'High' }] },
        { id: 'deepseek-r1', label: 'DeepSeek R1', thinkingOptions: [] },
      ],
    },
  };
}

function makeHostModel(opts: {
  serverId: string;
  label: string;
  isSelf?: boolean;
  online?: boolean;
  excluded?: boolean;
  paused?: boolean;
  roleStatuses?: any[];
  catalog?: Record<string, any[]>;
  providers?: any[];
  blockers?: any[];
}): any {
  const rev = 'a'.repeat(40);
  const policy = PolicySchema.parse({
    repository: TEST_REPO,
    excludedServerIds: opts.excluded ? [opts.serverId] : [],
    hubAutoPushPausedServerIds: opts.paused ? [opts.serverId] : [],
  });
  return deriveHostViewModel({
    host: {
      registrationId: opts.isSelf ? null : `reg_${opts.serverId}`,
      serverId: opts.serverId,
      label: opts.label,
      status: opts.online === false ? 'offline' : 'online',
      enabled: true,
      isSelf: Boolean(opts.isSelf),
      hasRealServerId: true,
      targetDescription: opts.isSelf ? 'Hub 本机' : `relay://${opts.serverId}`,
      lastOnlineAt: '2026-12-04T09:00:00Z',
      errorMessage: null,
    },
    observation: {
      serverId: opts.serverId,
      installedDigest: 'd1',
      sourceRevision: rev,
      targetRevision: rev,
      lastSyncAt: '2026-12-04T09:00:00Z',
      syncMode: 'hub_push',
    },
    live:
      opts.online === false
        ? undefined
        : {
            inspectedAt: '2026-12-04T09:00:00Z',
            installedDigest: 'd1',
            skillMounted: true,
            mcpEnabled: true,
            roleStatuses: opts.roleStatuses ?? [],
            detectedOverrides: {},
            blockers: opts.blockers ?? [],
            catalog: opts.catalog ?? {},
            providers: opts.providers ?? [],
          },
    inspectState: { state: 'ready' },
    policy,
    hubProfilesCount: 2,
    expectedMcpEnabled: true,
    fleetTargetRevision: rev,
    fleetTargetObservedAt: '2026-12-04T09:00:00Z',
  });
}

// =========================================================================
// 1. Preserved SettingsScreen & SidebarObserver tests
// =========================================================================

test('SettingsScreen buffers draft edits, avoids interval-disable dead-end, remounts on reset, and guards external CAS', async () => {
  let saveCalls = 0;
  let savedValues: any = null;
  let savedRevisionArg = '';
  settingsState = {
    status: 'ready',
    values: PolicySchema.parse({}),
    revision: 'rev-1',
    saving: false,
    saveError: null,
    save: async (v: any, rev: string) => {
      saveCalls++;
      savedValues = v;
      savedRevisionArg = rev;
      settingsState = { ...settingsState, values: v, revision: 'rev-2' };
      return true;
    },
    reload: async () => {
      settingsState = { ...settingsState, revision: 'rev-3' };
    },
    reset: async () => true,
  };
  states = [];
  expectedHookOrder = null;

  let tree = render(SettingsScreen, { embedded: true });
  states[1] = 'rev-1';
  tree = render(SettingsScreen, { embedded: true });

  const intervalInput = collect(tree, (el) => el.type === 'SettingsInput' && /间隔/.test(el.props.label))[0];
  assert.ok(intervalInput);
  intervalInput.props.onChangeText('abc');
  tree = render(SettingsScreen, { embedded: true });
  assert.equal(saveCalls, 0);

  // Turning auto-push off avoids invalid-interval dead-end
  const autoSwitch = collect(tree, (el) => el.type === 'SettingsSwitch')[0];
  autoSwitch.props.onValueChange(false);
  tree = render(SettingsScreen, { embedded: true });
  const saveAction = collect(tree, (el) => el.type === 'SettingsAction' && el.props.actionLabel === '保存更改')[0];
  assert.equal(saveAction.props.disabled, false);

  saveAction.props.onPress();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(saveCalls, 1);
  assert.equal(savedRevisionArg, 'rev-1');
  assert.equal(savedValues.hubAutoPush, false);
  assert.equal(savedValues.intervalMinutes, 15);
});

test('SettingsScreen pure Hub mode renders zero legacy controls, and failed save does not shadow state.saveError', async () => {
  settingsState = {
    status: 'ready',
    values: PolicySchema.parse({ hubAutoPush: true }),
    revision: 'rev-1',
    saving: false,
    saveError: null,
    save: async () => {
      settingsState = { ...settingsState, saveError: '服务端拒绝：revision mismatch' };
      return false;
    },
    reload: async () => {},
    reset: async () => true,
  };
  states = [];
  expectedHookOrder = null;

  let tree = render(SettingsScreen, { embedded: true });
  states[1] = 'rev-1';
  tree = render(SettingsScreen, { embedded: true });

  assert.equal(collect(tree, (el) => el.type === 'SettingsSelect').length, 0);
  const autoSwitch = collect(tree, (el) => el.type === 'SettingsSwitch')[0];
  autoSwitch.props.onValueChange(false);
  tree = render(SettingsScreen, { embedded: true });
  collect(tree, (el) => el.type === 'SettingsAction' && el.props.actionLabel === '保存更改')[0].props.onPress();
  await new Promise((r) => setTimeout(r, 10));
  tree = render(SettingsScreen, { embedded: true });
  const saveAction = collect(tree, (el) => el.type === 'SettingsAction' && el.props.actionLabel === '保存更改')[0];
  assert.equal(saveAction.props.error, '服务端拒绝：revision mismatch');
});

test('SidebarObserver detects new Git commits via computeFleetTargetRevision and never fires client-side hubPushRpc', async () => {
  const revOld = 'a'.repeat(40);
  const revNew = 'b'.repeat(40);

  const renderSidebarWith = (opts: {
    policy?: any;
    hubHosts: any[];
    hubSource: any;
    obsCache: Record<string, any>;
    lastScan?: string | null;
  }) => {
    updateObserverStatus({ active: false, scanning: false, lastScan: opts.lastScan ?? '2026-12-01T10:00:00Z' });
    settingsState = {
      status: 'ready',
      values: PolicySchema.parse({ repository: TEST_REPO, ...(opts.policy ?? {}) }),
      revision: 'r1',
      saving: false,
      saveError: null,
      save: async () => true,
      reload: async () => {},
    };
    states = [
      opts.lastScan ?? '2026-12-01T10:00:00Z',
      opts.obsCache,
      { supported: true, self: { serverId: 'srv_hub', label: 'hub' }, hosts: opts.hubHosts, hubSource: opts.hubSource },
    ];
    expectedHookOrder = null;
    const t = render(SidebarObserver, { currentScreen: { screenId: 'other' }, openScreen: () => {} });
    return collect(t, (el) => el.type === 'SidebarRow')[0].props.label as string;
  };

  assert.match(
    renderSidebarWith({
      hubHosts: [{ registrationId: null, serverId: 'srv_hub', label: 'hub', status: 'online', enabled: true, isSelf: true }],
      hubSource: { repository: 'r', branch: 'main', sourceRevision: revNew, fetchedAt: '2026-12-01T10:05:00Z', error: null },
      obsCache: {
        srv_hub: { serverId: 'srv_hub', installedDigest: 'd1', sourceRevision: revOld, targetRevision: revOld, lastObservedAt: '2026-12-01T10:00:00Z', syncMode: 'hub_push' },
      },
    }),
    /共享配置 · 1 台需处理/,
  );

  assert.match(
    renderSidebarWith({
      hubHosts: [
        { registrationId: null, serverId: 'srv_hub', label: 'hub', status: 'online', enabled: true, isSelf: true },
        { registrationId: 'reg_2', serverId: 'srv_peer', label: 'peer', status: 'online', enabled: true, isSelf: false },
      ],
      hubSource: { repository: 'r', branch: 'main', sourceRevision: revNew, fetchedAt: '2026-12-01T10:05:00Z', error: null },
      obsCache: {
        srv_hub: { serverId: 'srv_hub', installedDigest: 'd1', sourceRevision: revNew, targetRevision: revNew, lastObservedAt: '2026-12-01T10:05:00Z', syncMode: 'hub_push' },
        srv_peer: { serverId: 'srv_peer', installedDigest: 'd1', sourceRevision: revNew, targetRevision: revNew, lastObservedAt: '2026-12-01T10:05:00Z', syncMode: 'hub_push' },
      },
    }),
    /共享配置 · 2\/2 已同步/,
  );
});

// =========================================================================
// 2. Dashboard Left-Nav Workspace (Desktop Rail + Mobile Compact + Hook Invariance)
// =========================================================================

test('Dashboard renders Lody-style left navigation rail on desktop, defaults to Agent 角色, switches cleanly across all 4 tabs with constant hook order, and collapses to top bar on compact mobile', () => {
  clearKitClientCache();
  settingsState = { status: 'loading' };
  states = [];
  expectedHookOrder = null;

  // Loading -> Ready transition must keep identical React hook order!
  render(Dashboard, { layout: { compact: false, platform: 'web' } });
  expectedHookOrder = [...hookOrderLog];

  settingsState = {
    status: 'ready',
    values: PolicySchema.parse({ repository: TEST_REPO }),
    revision: 'r1',
    saving: false,
    saveError: null,
    save: async () => true,
    reload: async () => {},
  };

  let tree = render(Dashboard, { layout: { compact: false, platform: 'web' } });
  const hubSlot = findHubSlot();
  const rev = 'a'.repeat(40);
  assert.equal(hubSlot >= 0, true);
  states[hubSlot] = {
    supported: true,
    self: { serverId: 'srv_hub', label: 'hub-linux' },
    hosts: [
      { registrationId: null, serverId: 'srv_hub', label: 'hub-linux', status: 'online', enabled: true, isSelf: true },
      { registrationId: 'reg_win', serverId: 'srv_win', label: 'workstation-win', status: 'online', enabled: true, isSelf: false },
    ],
    hubSource: {
      repository: 'https://example.invalid/acme/paseo-config.git',
      branch: 'main',
      sourceRevision: rev,
      fetchedAt: '2026-12-04T09:00:00Z',
      error: null,
      profiles: makeSampleKit().profiles,
      skills: ['paseo-auto-dev', 'code-review'],
      enablePaseoTools: true,
    },
  };
  // Mark hubLoaded=true & hydrate kitStore.kit cleanly so RolesView displays live roles instead of cold-boot spinner
  const hubLoadedSlot = hubSlot + 1;
  states[hubLoadedSlot] = true;
  const kitSlot = states.findIndex(
    (s, i) => i > hubSlot + 12 && s === null && states[i + 1] === false && states[i + 2] === false,
  );
  assert.ok(kitSlot >= 0, 'expected useKitStore kit slot');
  states[kitSlot] = makeSampleKit();

  tree = render(Dashboard, { layout: { compact: false, platform: 'web' } });
  const fullDesktopText = textOf(tree);
  assert.match(fullDesktopText, /工作区/);
  assert.match(fullDesktopText, /Agent 角色/);
  assert.match(fullDesktopText, /共享技能/);
  assert.match(fullDesktopText, /同步设备/);
  assert.match(fullDesktopText, /同步设置/);
  // Default active tab is 'roles' -> shows role list with permission mode & friendly short thinking!
  assert.match(fullDesktopText, /自动开发·协调/);
  assert.match(fullDesktopText, /Auto-review/);
  assert.match(fullDesktopText, /思考 高/);
  assert.doesNotMatch(fullDesktopText, /paseo_auto_dev_coordinator/);

  // Switch to 'devices' via left rail tab
  const devicesTab = collect(
    tree,
    (el) => el.type === 'Pressable' && el.props.accessibilityRole === 'tab' && el.props.accessibilityLabel === '同步设备',
  )[0];
  assert.ok(devicesTab);
  devicesTab.props.onPress();
  tree = render(Dashboard, { layout: { compact: false, platform: 'web' } });
  assert.match(textOf(tree), /workstation-win/);
  assert.match(textOf(tree), /hub-linux/);

  // Switch to 'skills' via left rail tab -> renders stateless SkillsView list directly
  const skillsTab = collect(
    tree,
    (el) => el.type === 'Pressable' && el.props.accessibilityRole === 'tab' && el.props.accessibilityLabel === '共享技能',
  )[0];
  skillsTab.props.onPress();
  tree = render(Dashboard, { layout: { compact: false, platform: 'web' } });
  assert.match(textOf(tree), /paseo-auto-dev/);

  // Switch to 'settings' via left rail tab
  const settingsTab = collect(
    tree,
    (el) => el.type === 'Pressable' && el.props.accessibilityRole === 'tab' && el.props.accessibilityLabel === '同步设置',
  )[0];
  settingsTab.props.onPress();
  tree = render(Dashboard, { layout: { compact: false, platform: 'web' } });
  assert.equal(collect(tree, (el) => el.type === SettingsView).length, 1);

  // Compact mobile renders horizontal top bar without left rail group label '工作区'
  const mobileTree = render(Dashboard, { layout: { compact: true, platform: 'ios' } });
  assert.doesNotMatch(textOf(mobileTree), /工作区/);
  assert.match(textOf(mobileTree), /共享配置/);
  expectedHookOrder = null;
});

test('Dashboard nav-switch dirty guard blocks accidental discard when full-canvas SkillEditorBody is dirty and allows confirm discard', () => {
  clearKitClientCache();
  settingsState = {
    status: 'ready',
    values: PolicySchema.parse({}),
    revision: 'r1',
    saving: false,
    saveError: null,
    save: async () => true,
    reload: async () => {},
  };
  states = [];
  expectedHookOrder = null;

  let tree = render(Dashboard);
  const hubSlot = findHubSlot();
  states[hubSlot + 1] = true;
  const kitSlot = states.findIndex(
    (s, i) => i > hubSlot + 12 && s === null && states[i + 1] === false && states[i + 2] === false,
  );
  assert.ok(kitSlot >= 0);
  states[kitSlot] = makeSampleKit();
  tree = render(Dashboard);

  // Switch to skills tab & click paseo-auto-dev -> mounts full-height SkillEditorBody!
  collect(
    tree,
    (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '共享技能',
  )[0].props.onPress();
  tree = render(Dashboard);
  collect(
    tree,
    (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '编辑技能 paseo-auto-dev',
  )[0].props.onPress();
  tree = render(Dashboard);

  const skillEditorNode = collect(tree, (el) => el.type === SkillEditorBody)[0];
  assert.ok(skillEditorNode, 'expected SkillEditorBody mounted inline on right canvas');
  // Simulate SkillEditorBody marking draft dirty
  skillEditorNode.props.onDirtyChange(true);
  tree = render(Dashboard);

  // Attempt to switch to devices -> blocked by inline confirmation banner!
  collect(
    tree,
    (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '同步设备',
  )[0].props.onPress();
  tree = render(Dashboard);
  assert.match(textOf(tree), /当前页面有未保存修改/);
  assert.equal(collect(tree, (el) => el.type === SkillEditorBody).length, 1);

  // Confirm discard & switch -> lands on devices
  collect(
    tree,
    (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '确认放弃并切换页面',
  )[0].props.onPress();
  tree = render(Dashboard);
  assert.match(textOf(tree), /同步设备/);
  assert.equal(collect(tree, (el) => el.type === SkillEditorBody).length, 0);
});

// =========================================================================
// 3. FormSelectRow & ModelConfigForm (Zero Truncation, Auto Search, Family Chips, Custom Escape)
// =========================================================================

test('FormSelectRow auto-shows search & smart family pills for >10 options and supports custom value entry with zero SettingsSelect', () => {
  states = [];
  expectedHookOrder = null;
  let selected = 'gemini-2.5-flash';
  const fleetCatalog = makeSampleFleetCatalog();
  const catalog = buildFleetProviderCatalog(fleetCatalog);
  const agModels = catalog.providers.find((p) => p.id === 'antigravity')!.models;
  const options = agModels.map((m) => ({
    value: m.id,
    label: m.label || m.id,
    sublabel: m.id,
    family: m.id.startsWith('claude') ? 'Claude' : m.id.startsWith('gemini') ? 'Gemini' : m.id.startsWith('gpt') ? 'GPT' : 'DeepSeek',
  }));

  let tree = render(FormSelectRow, {
    label: '模型',
    value: selected,
    options,
    open: true,
    onToggle: () => {},
    onSelect: (v: string) => {
      selected = v;
    },
    allowCustom: true,
    enableFamilyFilter: true,
    compact: false,
    colors: FALLBACK_COLORS,
  });

  // Zero SettingsSelect anywhere!
  assert.equal(collect(tree, (el) => el.type === 'SettingsSelect').length, 0);
  const txt = textOf(tree);
  // Trigger shows full clean model name (no [id] truncation)
  assert.match(txt, /Gemini 2.5 Flash/);
  // Auto search input + smart family filter pills rendered
  assert.match(txt, /全部 \(12\)/);
  assert.match(txt, /Gemini \(5\)/);
  assert.match(txt, /Claude \(5\)/);
  // Search for a non-existent custom model -> 1-tap escape hatch appears!
  const searchInput = collect(tree, (el) => el.type === 'TextInput')[0];
  assert.ok(searchInput);
  assertNoInputOutlines(tree);
  searchInput.props.onChangeText('my-next-model');
  tree = render(FormSelectRow, {
    label: '模型',
    value: selected,
    options,
    open: true,
    onToggle: () => {},
    onSelect: (v: string) => {
      selected = v;
    },
    allowCustom: true,
    enableFamilyFilter: true,
    compact: false,
    colors: FALLBACK_COLORS,
  });
  assert.match(textOf(tree), /使用自定义「my-next-model」/);
  const customBtn = collect(
    tree,
    (el) => el.type === 'Pressable' && /使用自定义「my-next-model」/.test(textOf(el)),
  )[0];
  customBtn.props.onPress();
  assert.equal(selected, 'my-next-model');
});

test('cascadeModelConfigChange aligns provider -> model -> mode -> thinking cleanly and ModelConfigForm hides thinking dropdown when unsupported', () => {
  const catalog = buildFleetProviderCatalog(makeSampleFleetCatalog());
  const next = cascadeModelConfigChange(
    { provider: 'codex', model: 'gpt-5.4-mini', modeId: 'auto-review', thinkingOptionId: 'high' },
    'provider',
    'antigravity',
    catalog,
  );
  assert.equal(next.provider, 'antigravity');
  assert.equal(next.model, 'gemini-2.5-flash');
  assert.equal(next.modeId, 'full-access');
  assert.equal(next.thinkingOptionId, '');

  // ModelConfigForm renders muted read-only notice for unsupported thinking
  states = [];
  expectedHookOrder = null;
  const tree = render(
    ModelConfigForm,
    {
      value: next,
      catalog,
      onChange: () => {},
      allowCustom: true,
      compact: false,
      colors: FALLBACK_COLORS,
    },
    new Set(['SettingsScreen']), // allow FormSelectRow expansion
  );
  assert.match(textOf(tree), /当前模型不支持调节思考强度/);
  assert.equal(collect(tree, (el) => el.type === 'SettingsSelect').length, 0);
});

// =========================================================================
// 4. RoleEditBody — 3-Mode Smart Save, Chinese Auto-ID, Follow-Default Null Propagation, Read-Only Host Overrides, Conflict & Anchor Retry
// =========================================================================

test('RoleEditBody create mode auto-generates valid ID from pure Chinese name, hides 运行在, and saves + syncs in 1 click', async () => {
  states = [];
  expectedHookOrder = null;
  rpcCalls = [];
  toasts.length = 0;

  const kit = makeSampleKit();
  const hostA = makeHostModel({ serverId: 'srv_a', label: 'hub-linux', isSelf: true, online: true });
  let closed = false;
  const pushedHosts: Array<{ serverId: string; opts: any }> = [];
  let publishedArgs: any = null;

  rpcHandler = (name, data) => {
    if (name === 'paseoshared.hub.kit.publish') {
      publishedArgs = data;
      const upserted = data.upsertedProfiles ?? [];
      const nextProfiles = [...kit.profiles];
      for (const p of upserted) {
        const idx = nextProfiles.findIndex((x: any) => x.id === p.id);
        if (idx >= 0) nextProfiles[idx] = p;
        else nextProfiles.push(p);
      }
      return {
        ok: true,
        unchanged: false,
        previousRevision: kit.baseRevision,
        newRevision: 'b'.repeat(40),
        commitShortSha: 'bbbbbbb',
        kit: { ...kit, baseRevision: 'b'.repeat(40), profiles: nextProfiles },
        hubSource: {
          repository: kit.repository,
          branch: kit.branch,
          sourceRevision: 'b'.repeat(40),
          fetchedAt: '2026-12-04T09:05:00Z',
          error: null,
          profiles: nextProfiles,
          skills: kit.skills.map((s: any) => s.name),
          enablePaseoTools: true,
        },
      };
    }
    return data;
  };

  const baseProps = {
    open: true,
    roleId: null,
    kit,
    writable: true,
    isCheckingWritable: false,
    hostModels: [hostA],
    fleetCatalog: makeSampleFleetCatalog(),
    rpc: (c: any, inp: any) => (globalThis as any).__uiHook.rpc(c, inp),
    compact: false,
    colors: FALLBACK_COLORS,
    closeHandlerRef: { current: null },
    onClose: () => {
      closed = true;
    },
    onPublishBusyChange: () => {},
    onGitPublished: () => {},
    onPushHost: async (sid: string, opts?: any) => {
      pushedHosts.push({ serverId: sid, opts });
      return { ok: true, message: '已同步最新配置' };
    },
    onClearHostRoleOverride: () => {},
    onReloadKit: async () => true,
    toast: { show: (m: string) => toasts.push(['show', m]), error: (m: string) => toasts.push(['error', m]) },
  };

  let tree = render(RoleEditBody, baseProps);
  // Create mode hides 运行在 and exposes zero raw ID input by default!
  assert.doesNotMatch(textOf(tree), /运行在/);
  assert.doesNotMatch(textOf(tree), /原始 ID/);

  // Enter pure Chinese role name
  const nameInput = collect(tree, (el) => el.type === 'TextInput' && /资深架构师/.test(el.props.placeholder ?? ''))[0];
  assert.ok(nameInput);
  assertNoInputOutlines(tree);
  nameInput.props.onChangeText('资深架构师');
  tree = render(RoleEditBody, baseProps);

  // Click single-step 保存并同步
  const saveBtn = collect(tree, (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '保存并同步角色')[0];
  assert.ok(saveBtn);
  assert.equal(saveBtn.props.disabled, false);
  saveBtn.props.onPress();
  await new Promise((r) => setTimeout(r, 15));

  assert.ok(publishedArgs, 'expected hubKitPublishRpc call');
  assert.equal(publishedArgs.profiles, undefined, 'delta-first CoW must omit full profiles array');
  const addedRole = publishedArgs.upsertedProfiles?.find((p: any) => p.name === '资深架构师');
  assert.ok(addedRole);
  assert.equal('origin' in addedRole, false, 'role payload must not contain transient origin');
  assert.match(addedRole.id, /^role_[a-z0-9]{6}$/);
  assert.equal(pushedHosts.length, 1);
  assert.equal(pushedHosts[0].serverId, 'srv_a');
  assert.equal(closed, true);
  rpcHandler = null;
});

test('RoleEditBody edit mode propagates follow-default null ONLY to previously-synced compatible hosts and preserves adapted hosts', async () => {
  states = [];
  expectedHookOrder = null;
  rpcCalls = [];

  const kit = makeSampleKit();
  const fullCatalog = {
    codex: [
      { id: 'gpt-5.4-mini', label: 'GPT-5.4 Mini', thinkingOptions: [{ id: 'high', label: 'High' }] },
      { id: 'gpt-5.5-mini', label: 'GPT-5.5 Mini', thinkingOptions: [{ id: 'high', label: 'High' }] },
    ],
    antigravity: [{ id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', thinkingOptions: [] }],
  };
  const providersAll = [
    { id: 'codex', label: 'Codex', available: true, defaultModeId: 'auto-review', modes: [{ id: 'auto-review', label: 'Auto-review' }] },
    { id: 'antigravity', label: 'Antigravity', available: true, defaultModeId: 'full-access', modes: [{ id: 'full-access', label: 'Full access' }] },
  ];

  // Host 1: was synced & supports new gpt-5.5-mini -> MUST receive overridePatch: { [roleId]: null }!
  const hostSynced = makeHostModel({
    serverId: 'srv_synced',
    label: 'host-synced',
    online: true,
    catalog: fullCatalog,
    providers: providersAll,
    roleStatuses: [
      { id: 'paseo_auto_dev_coordinator', name: '自动开发·协调', state: 'synced', expectedProvider: 'codex', expectedModel: 'gpt-5.4-mini', actualProvider: 'codex', actualModel: 'gpt-5.4-mini', installed: true, defaultAvailable: true },
    ],
  });
  // Host 2: intentionally adapted to antigravity -> MUST NOT receive null!
  const hostAdapted = makeHostModel({
    serverId: 'srv_adapted',
    label: 'host-adapted',
    online: true,
    catalog: fullCatalog,
    providers: providersAll,
    roleStatuses: [
      { id: 'paseo_auto_dev_coordinator', name: '自动开发·协调', state: 'adapted', expectedProvider: 'codex', expectedModel: 'gpt-5.4-mini', actualProvider: 'antigravity', actualModel: 'gemini-2.5-flash', installed: true, defaultAvailable: true },
    ],
  });
  // Host 3: was synced, but lacks gpt-5.5-mini -> MUST NOT receive null (would throw)!
  const hostOldOnly = makeHostModel({
    serverId: 'srv_old',
    label: 'host-old',
    online: true,
    catalog: { codex: [{ id: 'gpt-5.4-mini', label: 'GPT-5.4 Mini', thinkingOptions: [{ id: 'high', label: 'High' }] }] },
    providers: [providersAll[0]],
    roleStatuses: [
      { id: 'paseo_auto_dev_coordinator', name: '自动开发·协调', state: 'synced', expectedProvider: 'codex', expectedModel: 'gpt-5.4-mini', actualProvider: 'codex', actualModel: 'gpt-5.4-mini', installed: true, defaultAvailable: true },
    ],
  });

  const pushedByHost = new Map<string, any>();
  let publishedEditArgs: any = null;
  rpcHandler = (name, data) => {
    if (name === 'paseoshared.hub.kit.publish') {
      publishedEditArgs = data;
      const upserted = data.upsertedProfiles ?? [];
      const nextProfiles = kit.profiles.map((p: any) => upserted.find((u: any) => u.id === p.id) ?? p);
      return {
        ok: true,
        unchanged: false,
        previousRevision: kit.baseRevision,
        newRevision: 'c'.repeat(40),
        commitShortSha: 'ccccccc',
        kit: { ...kit, baseRevision: 'c'.repeat(40), profiles: nextProfiles },
        hubSource: {
          repository: kit.repository,
          branch: kit.branch,
          sourceRevision: 'c'.repeat(40),
          fetchedAt: '2026-12-04T09:05:00Z',
          error: null,
          profiles: nextProfiles,
          skills: kit.skills.map((s: any) => s.name),
          enablePaseoTools: true,
        },
      };
    }
    return data;
  };

  const baseProps = {
    open: true,
    roleId: 'paseo_auto_dev_coordinator',
    kit,
    writable: true,
    isCheckingWritable: false,
    hostModels: [hostSynced, hostAdapted, hostOldOnly],
    fleetCatalog: makeSampleFleetCatalog(),
    rpc: (c: any, inp: any) => (globalThis as any).__uiHook.rpc(c, inp),
    compact: false,
    colors: FALLBACK_COLORS,
    closeHandlerRef: { current: null },
    onClose: () => {},
    onPublishBusyChange: () => {},
    onGitPublished: () => {},
    onPushHost: async (sid: string, opts?: any) => {
      pushedByHost.set(sid, opts);
      return { ok: true, message: '已同步' };
    },
    onClearHostRoleOverride: () => {},
    onReloadKit: async () => {},
    toast: { show: () => {}, error: () => {} },
  };

  let tree = render(RoleEditBody, baseProps);
  const defaultModelForm = collect(tree, (el) => el.type === ModelConfigForm && el.props.fieldPrefix === '默认')[0];
  assert.ok(defaultModelForm);
  defaultModelForm.props.onChange({
    provider: 'codex',
    model: 'gpt-5.5-mini',
    modeId: 'auto-review',
    thinkingOptionId: 'high',
  });
  tree = render(RoleEditBody, baseProps);

  const saveBtn = collect(tree, (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '保存并同步角色')[0];
  saveBtn.props.onPress();
  await new Promise((r) => setTimeout(r, 15));

  assert.equal(publishedEditArgs?.profiles, undefined, 'edit publish must use delta upsertedProfiles');
  assert.equal(publishedEditArgs?.upsertedProfiles?.length, 1);
  assert.deepEqual(pushedByHost.get('srv_synced')?.overridePatch, { paseo_auto_dev_coordinator: null });
  assert.equal(pushedByHost.get('srv_adapted')?.overridePatch, undefined);
  assert.equal(pushedByHost.get('srv_old')?.overridePatch, undefined);
  rpcHandler = null;
});

test('RoleEditBody host-only override under 运行在 works even when Git is read-only (!writable) with ZERO Git commit, and supports inline anchor retry', async () => {
  states = [];
  expectedHookOrder = null;
  rpcCalls = [];

  const kit = makeSampleKit({ writable: false, readOnlyReason: '当前配置仓库为只读预览' });
  const hostWin = makeHostModel({
    serverId: 'srv_win',
    label: 'workstation-win',
    online: true,
    catalog: {
      antigravity: [{ id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', thinkingOptions: [] }],
    },
    providers: [
      { id: 'antigravity', label: 'Antigravity', available: true, defaultModeId: 'full-access', modes: [{ id: 'full-access', label: 'Full access' }] },
    ],
    roleStatuses: [
      {
        id: 'paseo_auto_dev_coordinator',
        name: '自动开发·协调',
        state: 'blocked',
        expectedProvider: 'codex',
        expectedModel: 'gpt-5.4-mini',
        installed: false,
        defaultAvailable: false,
        blocker: { code: 'MODEL_OVERRIDE_REQUIRED', profileId: 'paseo_auto_dev_coordinator', profileName: '自动开发·协调', provider: 'codex', candidates: [] },
      },
    ],
  });

  const closeHandlerRef: { current: (() => void) | null } = { current: null };
  let closed = false;
  let pushCalls = 0;
  let lastPushOpts: any = null;
  const baseProps = {
    open: true,
    roleId: 'paseo_auto_dev_coordinator',
    kit,
    writable: false,
    isCheckingWritable: false,
    hostModels: [hostWin],
    fleetCatalog: makeSampleFleetCatalog(),
    rpc: (c: any, inp: any) => (globalThis as any).__uiHook.rpc(c, inp),
    compact: false,
    colors: FALLBACK_COLORS,
    closeHandlerRef,
    onClose: () => {
      closed = true;
    },
    onPublishBusyChange: () => {},
    onGitPublished: () => {},
    onPushHost: async (_sid: string, opts?: any) => {
      pushCalls++;
      lastPushOpts = opts;
      if (pushCalls === 1) {
        return { ok: false, message: '需初始化工作目录', needsAnchor: true };
      }
      return { ok: true, message: '已同步' };
    },
    onClearHostRoleOverride: () => {},
    onReloadKit: async () => true,
    toast: { show: () => {}, error: () => {} },
  };

  let tree = render(RoleEditBody, baseProps);
  for (const eff of effectCallbacks) eff();
  // Blocked host is auto-expanded, yet untouched on mount -> ZERO false unsaved warning on close!
  const hostForm = collect(tree, (el) => el.type === ModelConfigForm && el.props.fieldPrefix === 'workstation-win')[0];
  assert.ok(hostForm, 'blocked host should auto-expand under 运行在');
  closeHandlerRef.current?.();
  assert.equal(closed, true, 'untouched blocked host must NOT trigger false unsaved discard warning');
  closed = false;

  // Clicking 采用推荐模型 workstation-win explicitly stages the host override!
  const adoptBtn = collect(
    tree,
    (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '采用推荐模型 workstation-win',
  )[0];
  assert.ok(adoptBtn);
  adoptBtn.props.onPress();
  tree = render(RoleEditBody, baseProps);

  // Primary CTA shows 应用到 1 台设备 (host-only push even while Git is read-only!)
  const applyBtn = collect(tree, (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '保存并同步角色')[0];
  assert.ok(applyBtn);
  assert.match(textOf(applyBtn), /应用到 1 台设备/);
  applyBtn.props.onPress();
  await new Promise((r) => setTimeout(r, 15));

  // ZERO hubKitPublishRpc called!
  assert.equal(rpcCalls.filter(([name]) => name === 'paseoshared.hub.kit.publish').length, 0);
  assert.equal(pushCalls, 1);
  assert.deepEqual(lastPushOpts?.overridePatch?.paseo_auto_dev_coordinator, {
    provider: 'antigravity',
    model: 'gemini-2.5-flash',
    thinkingOptionId: null,
    modeId: 'full-access',
  });

  // Render progress view -> inline anchor retry button appears (zero nested Modal!)
  tree = render(RoleEditBody, baseProps, new Set(['SettingsScreen']));
  const anchorRetryBtn = collect(
    tree,
    (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '初始化并重试 workstation-win',
  )[0];
  assert.ok(anchorRetryBtn, 'expected inline anchor retry button on failed host row');
  anchorRetryBtn.props.onPress();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(pushCalls, 2);
  assert.equal(lastPushOpts?.allowHomeAnchor, true);
  assert.equal(lastPushOpts?.overridePatch?.paseo_auto_dev_coordinator?.model, 'gemini-2.5-flash');
});

test('RoleEditBody CAS conflict preserves edits, copies JSON backup, and blocks deleting last remaining role', async () => {
  states = [];
  expectedHookOrder = null;
  copiedTexts.length = 0;

  const kitSingle = makeSampleKit({
    profiles: [makeSampleKit().profiles[0]],
  });

  rpcHandler = (name) => {
    if (name === 'paseoshared.hub.kit.publish') {
      return {
        ok: false,
        code: 'CONFLICT',
        message: '远端仓库已有新提交',
        remoteRevision: 'd'.repeat(40),
      };
    }
    return {};
  };

  const baseProps = {
    open: true,
    roleId: 'paseo_auto_dev_coordinator',
    kit: kitSingle,
    writable: true,
    isCheckingWritable: false,
    hostModels: [],
    fleetCatalog: makeSampleFleetCatalog(),
    rpc: (c: any, inp: any) => (globalThis as any).__uiHook.rpc(c, inp),
    compact: false,
    colors: FALLBACK_COLORS,
    closeHandlerRef: { current: null },
    onClose: () => {},
    onPublishBusyChange: () => {},
    onGitPublished: () => {},
    onPushHost: async () => ({ ok: true, message: 'ok' }),
    onClearHostRoleOverride: () => {},
    onReloadKit: async () => {},
    toast: { show: () => {}, error: () => {} },
  };

  let tree = render(RoleEditBody, baseProps);
  // Delete button must be disabled when only 1 role remains
  const delBtn = collect(tree, (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '删除角色 paseo_auto_dev_coordinator')[0];
  assert.equal(delBtn.props.disabled, true);

  // Edit role name -> save -> hits CAS CONFLICT
  const nameInput = collect(tree, (el) => el.type === 'TextInput' && el.props.value === '自动开发·协调')[0];
  nameInput.props.onChangeText('自动开发·总控');
  tree = render(RoleEditBody, baseProps);

  const saveBtn = collect(tree, (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '保存并同步角色')[0];
  saveBtn.props.onPress();
  await new Promise((r) => setTimeout(r, 15));
  tree = render(RoleEditBody, baseProps, new Set(['SettingsScreen']));
  assert.match(textOf(tree), /仓库已有更新/);

  // Copy backup preserves the user's edited name!
  const copyBtn = collect(tree, (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '复制当前草稿')[0];
  assert.ok(copyBtn);
  copyBtn.props.onPress();
  assert.equal(copiedTexts.length, 1);
  assert.match(copiedTexts[0], /自动开发·总控/);
  rpcHandler = null;
});

// =========================================================================
// 5. SkillsView & SkillEditorBody — Truthful Ready Status + Full-Height Split Preview Editor
// =========================================================================

test('SkillsView shows truthful 待同步 when host is versionBehind despite skillMounted, and SkillEditorBody supports [编辑|分屏|预览] live preview + 1-click save', async () => {
  states = [];
  expectedHookOrder = null;
  rpcCalls = [];

  const kit = makeSampleKit();
  // Host has old revision (versionBehind = true) even though skillMounted = true!
  const behindHost = deriveHostViewModel({
    host: {
      registrationId: null,
      serverId: 'srv_behind',
      label: 'hub',
      status: 'online',
      enabled: true,
      isSelf: true,
      hasRealServerId: true,
      targetDescription: 'Hub 本机',
    },
    observation: {
      serverId: 'srv_behind',
      installedDigest: 'd_old',
      sourceRevision: '1'.repeat(40),
      targetRevision: '2'.repeat(40),
      lastSyncAt: '2026-12-04T08:00:00Z',
      syncMode: 'hub_push',
    },
    live: {
      inspectedAt: '2026-12-04T09:00:00Z',
      installedDigest: 'd_old',
      skillMounted: true,
      mcpEnabled: true,
      roleStatuses: [],
      detectedOverrides: {},
      blockers: [],
      catalog: {},
      providers: [],
    },
    inspectState: { state: 'ready' },
    policy: PolicySchema.parse({}),
    hubProfilesCount: 2,
    expectedMcpEnabled: true,
    fleetTargetRevision: '2'.repeat(40),
    fleetTargetObservedAt: '2026-12-04T09:00:00Z',
  });

  let openedSkill: string | null = null;
  const listTree = render(SkillsView, {
    ...useFleetTranslation(),
    kit,
    skills: kit.skills,
    loading: false,
    revalidating: false,
    loadError: null,
    writable: true,
    isCheckingWritable: false,
    hubSupported: true,
    hostModels: [behindHost],
    remoteUpdateNotice: null,
    compact: false,
    colors: FALLBACK_COLORS,
    onOpenCreateSkill: () => {},
    onOpenEditSkill: (name: string) => {
      openedSkill = name;
    },
    onRetryLoad: () => {},
    onApplyRemoteUpdate: () => {},
    onDismissRemoteUpdate: () => {},
  });
  const listTxt = textOf(listTree);
  assert.match(listTxt, /paseo-auto-dev/);
  assert.match(listTxt, /待同步/, 'unsynced host with old skillMounted MUST show 待同步');
  assert.doesNotMatch(listTxt, /全部 1 台已就绪/);

  const skillRow = collect(
    listTree,
    (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '编辑技能 paseo-auto-dev',
  )[0];
  assert.ok(skillRow);
  skillRow.props.onPress();
  assert.equal(openedSkill, 'paseo-auto-dev');

  // Now render full-height SkillEditorBody on wide desktop (1100px -> defaults to 分屏 mode with BOTH TextInput AND live Markdown!)
  let publishedSkills: any = null;
  rpcHandler = (name, data) => {
    if (name === 'paseoshared.hub.kit.publish') {
      publishedSkills = data.upsertedSkills;
      return {
        ok: true,
        unchanged: false,
        previousRevision: kit.baseRevision,
        newRevision: 'e'.repeat(40),
        commitShortSha: 'eeeeeee',
        kit: { ...kit, baseRevision: 'e'.repeat(40) },
        hubSource: {
          repository: kit.repository,
          branch: kit.branch,
          sourceRevision: 'e'.repeat(40),
          fetchedAt: '2026-12-04T09:10:00Z',
          error: null,
          profiles: kit.profiles,
          skills: kit.skills.map((s: any) => s.name),
          enablePaseoTools: true,
        },
      };
    }
    return data;
  };

  let editorDirtyReport = false;
  let editorClosed = false;
  const editorProps = {
    originalName: 'paseo-auto-dev',
    kit,
    skills: kit.skills,
    writable: true,
    hostModels: [makeHostModel({ serverId: 'srv_a', label: 'hub', isSelf: true, online: true })],
    remoteUpdateNotice: null,
    rpc: (c: any, inp: any) => (globalThis as any).__uiHook.rpc(c, inp),
    compact: false,
    canvasWidth: 1100,
    colors: FALLBACK_COLORS,
    closeHandlerRef: { current: null },
    onClose: () => {
      editorClosed = true;
    },
    onDirtyChange: (dirty: boolean) => {
      editorDirtyReport = dirty;
    },
    onPublishBusyChange: () => {},
    onGitPublished: () => {},
    onPushHost: async () => ({ ok: true, message: '已同步' }),
    onReloadKit: async () => true,
    onApplyRemoteUpdate: () => {},
    onDismissRemoteUpdate: () => {},
    toast: { show: () => {}, error: () => {} },
  };

  let tree = render(SkillEditorBody, editorProps);
  assert.match(textOf(tree), /分屏/);
  assert.equal(collect(tree, (el) => el.type === 'TextInput' && el.props.multiline).length, 1);
  assert.equal(collect(tree, (el) => el.type === 'Markdown').length, 1);

  // Narrow width (< 900px) degrades gracefully to [编辑|预览] without 分屏
  const narrowTree = render(SkillEditorBody, { ...editorProps, canvasWidth: 700 });
  assert.doesNotMatch(textOf(narrowTree), /分屏/);

  assertNoInputOutlines(tree);
  const mdInput = collect(tree, (el) => el.type === 'TextInput' && el.props.multiline)[0];
  mdInput.props.onChangeText('---\nname: paseo-auto-dev\n---\n\n# Updated Skill\n');
  tree = render(SkillEditorBody, editorProps);
  for (const eff of effectCallbacks) eff();
  assert.equal(editorDirtyReport, true);

  // Direct 1-click 保存并同步
  const saveBtn = collect(tree, (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '保存并同步技能')[0];
  saveBtn.props.onPress();
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(publishedSkills);
  assert.equal(publishedSkills[0].name, 'paseo-auto-dev');
  assert.match(publishedSkills[0].skillMd, /# Updated Skill/);
  assert.equal(editorClosed, true);
  rpcHandler = null;
});

// =========================================================================
// 6. DeviceManageBody — Collapsible Healthy Roles, Auto-Expanded Blocker, Shared ModelConfigForm, Collapsed Tech Details
// =========================================================================

test('DeviceManageBody collapses healthy roles, auto-expands blocked roles with shared ModelConfigForm, and hides technical diagnostics behind collapsible toggle', () => {
  states = [];
  expectedHookOrder = null;

  const model = makeHostModel({
    serverId: 'srv_win',
    label: 'workstation-win',
    online: true,
    catalog: {
      antigravity: [{ id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', thinkingOptions: [] }],
      codex: [{ id: 'gpt-5.4-mini', label: 'GPT-5.4 Mini', thinkingOptions: [{ id: 'high', label: 'High' }] }],
    },
    providers: [
      { id: 'antigravity', label: 'Antigravity', available: true, defaultModeId: 'full-access', modes: [{ id: 'full-access', label: 'Full access' }] },
      { id: 'codex', label: 'Codex', available: true, defaultModeId: 'auto-review', modes: [{ id: 'auto-review', label: 'Auto-review' }] },
      { id: 'claude', label: 'Claude', available: false, defaultModeId: 'auto', modes: [] },
    ],
    roleStatuses: [
      { id: 'r_ok', name: '自动开发·执行', state: 'synced', expectedProvider: 'codex', expectedModel: 'gpt-5.4-mini', actualProvider: 'codex', actualModel: 'gpt-5.4-mini', installed: true, defaultAvailable: true },
      { id: 'r_bad', name: '自动开发·审查', state: 'blocked', expectedProvider: 'claude', expectedModel: 'claude-opus-4-6', installed: false, defaultAvailable: false, blocker: { code: 'MODEL_OVERRIDE_REQUIRED', profileId: 'r_bad', profileName: '自动开发·审查', provider: 'claude', candidates: [] } },
    ],
  });

  const baseProps = {
    open: true,
    initialTab: 'models' as const,
    model,
    compact: false,
    colors: FALLBACK_COLORS,
    policy: PolicySchema.parse({}),
    policySaving: false,
    kitSkills: ['paseo-auto-dev'],
    expectedMcpEnabled: true,
    busyThis: undefined,
    batchBusy: false,
    note: undefined,
    hostOverrides: undefined,
    anchorPrompt: null,
    closeHandlerRef: { current: null },
    onClose: () => {},
    onPush: () => {},
    onInspect: () => {},
    onToggleHubPush: () => {},
    onToggleExclude: () => {},
    onRemoveHubHost: () => {},
    onSetRoleOverride: () => {},
    onStageRestoreRoleDefault: () => {},
    onClearRoleOverride: () => {},
    onApplyModelOverrides: () => {},
    onDiscardModelOverrides: () => {},
    onConfirmAnchor: () => {},
    onCancelAnchor: () => {},
    toast: { show: () => {}, error: () => {} },
  };

  let tree = render(DeviceManageBody, baseProps);
  // Only the blocked role ('r_bad') renders an expanded ModelConfigForm; healthy 'r_ok' stays collapsed to 1 line!
  const modelForms = collect(tree, (el) => el.type === ModelConfigForm);
  assert.equal(modelForms.length, 1);
  assert.equal(modelForms[0].props.fieldPrefix, '自动开发·审查');
  assert.equal(modelForms[0].props.allowCustom, false);
  // Unavailable provider collapsed behind 另有 1 家未启用
  assert.match(textOf(tree), /另有 1 家未启用/);

  // Switch to 设备设置 tab -> technical details (Server ID) hidden until expanded!
  const manageTab = collect(
    tree,
    (el) => el.type === 'Pressable' && el.props.accessibilityRole === 'tab' && /设备设置/.test(textOf(el)),
  )[0];
  manageTab.props.onPress();
  tree = render(DeviceManageBody, baseProps);
  assert.doesNotMatch(textOf(tree), /srv_win/);
  assert.match(textOf(tree), /技术详情与诊断/);
});

// =========================================================================
// 7. SettingsView — Buffered MCP Toggle + Git Connectivity Card
// =========================================================================

test('SettingsView uses unified HairlineList (zero legacy SettingsCard), hides policy save bar when clean, buffers MCP toggle, and saves policy changes cleanly', async () => {
  states = [];
  expectedHookOrder = null;
  rpcCalls = [];
  let savedPolicyPayload: any = null;
  settingsState = {
    status: 'ready',
    values: PolicySchema.parse({ repository: TEST_REPO, intervalMinutes: 15 }),
    revision: 'rev-1',
    saving: false,
    saveError: null,
    save: async (v: any) => {
      savedPolicyPayload = v;
      settingsState = { ...settingsState, values: v, revision: 'rev-2' };
      return true;
    },
    reload: async () => {},
    reset: async () => true,
  };

  const kit = makeSampleKit({ enablePaseoTools: true });
  let publishedTools: boolean | null = null;
  rpcHandler = (name, data) => {
    if (name === 'paseoshared.hub.kit.publish') {
      publishedTools = data.enablePaseoTools;
      return {
        ok: true,
        unchanged: false,
        previousRevision: kit.baseRevision,
        newRevision: 'f'.repeat(40),
        commitShortSha: 'fffffff',
        kit: { ...kit, baseRevision: 'f'.repeat(40), enablePaseoTools: data.enablePaseoTools },
        hubSource: {
          repository: kit.repository,
          branch: kit.branch,
          sourceRevision: 'f'.repeat(40),
          fetchedAt: '2026-12-04T09:15:00Z',
          error: null,
          profiles: kit.profiles,
          skills: kit.skills.map((s: any) => s.name),
          enablePaseoTools: data.enablePaseoTools,
        },
      };
    }
    return data;
  };

  let mcpDirtyState = false;
  const baseProps = {
    kit,
    loading: false,
    loadError: null as string | null,
    writable: true,
    isCheckingWritable: false,
    revalidating: false,
    hostModels: [makeHostModel({ serverId: 'srv_a', label: 'hub', isSelf: true, online: true })],
    sourceEpoch: 0,
    rpc: (c: any, inp: any) => (globalThis as any).__uiHook.rpc(c, inp),
    compact: false,
    colors: FALLBACK_COLORS,
    onMcpDirtyChange: (d: boolean) => {
      mcpDirtyState = d;
    },
    onPolicyDirtyChange: () => {},
    onPublishBusyChange: () => {},
    onGitPublished: () => {},
    onPushHost: async () => ({ ok: true, message: '已同步' }),
    onTestAndRefreshGit: () => {},
    onReloadKit: async () => true,
    onPolicySaved: () => {},
    toast: { show: () => {}, error: () => {} },
  };

  let tree = render(SettingsView, baseProps);
  // Unified HairlineList: ZERO legacy SettingsCard / SettingsSection, and NO dead save bar when clean!
  assert.equal(collect(tree, (el) => el.type === 'SettingsCard').length, 0);
  assert.doesNotMatch(textOf(tree), /有未保存的策略更改/);

  // Editing interval reveals conditional save bar, reverting hides it, editing again saves!
  const intervalInput = collect(tree, (el) => el.type === 'TextInput' && el.props.accessibilityLabel === '检查间隔（分钟）')[0];
  assert.ok(intervalInput);
  assertNoInputOutlines(tree);
  intervalInput.props.onChangeText('30');
  tree = render(SettingsView, baseProps);
  assert.match(textOf(tree), /有未保存的策略更改/);
  intervalInput.props.onChangeText('15');
  tree = render(SettingsView, baseProps);
  assert.doesNotMatch(textOf(tree), /有未保存的策略更改/, 'reverting to saved value hides save bar');
  intervalInput.props.onChangeText('25');
  tree = render(SettingsView, baseProps);
  collect(tree, (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '保存同步策略')[0].props.onPress();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(savedPolicyPayload?.intervalMinutes, 25);

  const mcpSwitch = collect(
    tree,
    (el) => el.type === 'Pressable' && el.props.accessibilityRole === 'switch',
  )[0];
  assert.ok(mcpSwitch);
  mcpSwitch.props.onPress();
  tree = render(SettingsView, baseProps);
  for (const eff of effectCallbacks) eff();
  assert.equal(mcpDirtyState, true);
  // Flipping switch alone MUST NOT fire Git commit!
  assert.equal(rpcCalls.length, 0);

  // Confirm via 保存并同步
  const saveMcpBtn = collect(
    tree,
    (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '保存并同步 MCP 工具开关',
  )[0];
  assert.ok(saveMcpBtn);
  saveMcpBtn.props.onPress();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(publishedTools, false);
  rpcHandler = null;
});

// =========================================================================
// 8. QA Regression Tests (P0-1, P0-3, P1-3, P1-4, P1-5, P1-9, P2-4)
// =========================================================================

test('QA P0-1 & P1-4: Deleting role with online hosts keeps PublishProgressPanel alive after Git removes role and hides 返回编辑 on partial host failure', async () => {
  states = [];
  expectedHookOrder = null;
  let currentKit = makeSampleKit();

  let deletedPublishArgs: any = null;
  rpcHandler = (name, data) => {
    if (name === 'paseoshared.hub.kit.publish') {
      deletedPublishArgs = data;
      const deletedSet = new Set(data.deletedProfiles ?? []);
      const nextProfiles = currentKit.profiles.filter((p: any) => !deletedSet.has(p.id));
      const nextKit = { ...currentKit, baseRevision: '9'.repeat(40), profiles: nextProfiles };
      return {
        ok: true,
        unchanged: false,
        previousRevision: currentKit.baseRevision,
        newRevision: '9'.repeat(40),
        commitShortSha: '9999999',
        kit: nextKit,
        hubSource: {
          repository: currentKit.repository,
          branch: currentKit.branch,
          sourceRevision: '9'.repeat(40),
          fetchedAt: '2026-12-04T09:20:00Z',
          error: null,
          profiles: nextProfiles,
          skills: currentKit.skills.map((s: any) => s.name),
          enablePaseoTools: true,
        },
      };
    }
    return data;
  };

  const makeProps = () => ({
    open: true,
    roleId: 'paseo_auto_dev_worker',
    kit: currentKit,
    writable: true,
    isCheckingWritable: false,
    hostModels: [makeHostModel({ serverId: 'srv_fail', label: 'workstation-win', online: true })],
    fleetCatalog: makeSampleFleetCatalog(),
    rpc: (c: any, inp: any) => (globalThis as any).__uiHook.rpc(c, inp),
    compact: false,
    colors: FALLBACK_COLORS,
    closeHandlerRef: { current: null },
    onClose: () => {},
    onPublishBusyChange: () => {},
    onGitPublished: (nextKit: any) => {
      // Immediately removes the deleted role from kit.profiles BEFORE Phase 2 finishes!
      currentKit = nextKit;
    },
    onPushHost: async () => ({ ok: false, message: '设备暂时超时' }),
    onClearHostRoleOverride: () => {},
    onReloadKit: async () => true,
    toast: { show: () => {}, error: () => {} },
  });

  let tree = render(RoleEditBody, makeProps());
  collect(tree, (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '删除角色 paseo_auto_dev_worker')[0].props.onPress();
  tree = render(RoleEditBody, makeProps());
  collect(tree, (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '确认删除角色 paseo_auto_dev_worker')[0].props.onPress();
  await new Promise((r) => setTimeout(r, 15));

  // Role is now gone from currentKit.profiles, yet PublishProgressPanel MUST remain mounted with retry!
  assert.equal(deletedPublishArgs?.profiles, undefined, 'delete must use delta deletedProfiles');
  assert.deepEqual(deletedPublishArgs?.deletedProfiles, ['paseo_auto_dev_worker']);
  assert.equal(currentKit.profiles.some((p: any) => p.id === 'paseo_auto_dev_worker'), false);
  tree = render(RoleEditBody, makeProps(), new Set(['SettingsScreen']));
  const txt = textOf(tree);
  assert.doesNotMatch(txt, /该角色不存在/);
  assert.match(txt, /设备暂时超时/);
  assert.match(txt, /重试失败设备/);
  // P1-4: Because Git already committed, 返回编辑 MUST NOT appear!
  assert.doesNotMatch(txt, /返回编辑/);
  rpcHandler = null;
});

test('QA P0-3 & P1-5: DeviceManageBody renders blocked role as 需选模型 (never 跟随默认), prevents adapted mode snap-back, and restores default on drifted role', () => {
  states = [];
  expectedHookOrder = null;

  const stagedOverrides: Record<string, any> = {};
  const model = makeHostModel({
    serverId: 'srv_win',
    label: 'workstation-win',
    online: true,
    catalog: {
      codex: [
        { id: 'gpt-5.4-mini', label: 'GPT-5.4 Mini', thinkingOptions: [{ id: 'high', label: 'High' }] },
        { id: 'gpt-5.5-mini', label: 'GPT-5.5 Mini', thinkingOptions: [{ id: 'high', label: 'High' }] },
      ],
      antigravity: [
        { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', thinkingOptions: [] },
      ],
    },
    providers: [
      {
        id: 'codex',
        label: 'Codex',
        available: true,
        defaultModeId: 'auto-review',
        modes: [
          { id: 'auto-review', label: 'Auto-review' },
          { id: 'full-access', label: 'Full Access' },
        ],
      },
      {
        id: 'antigravity',
        label: 'Antigravity',
        available: true,
        defaultModeId: 'full-access',
        modes: [
          { id: 'full-access', label: 'Full access' },
          { id: 'auto-review', label: 'Auto-review' },
        ],
      },
    ],
    roleStatuses: [
      // Note: real RoleInspection has NO `.blocker` field! Only `state: "blocked"`.
      {
        id: 'r_blocked',
        name: '阻塞角色',
        state: 'blocked',
        expectedProvider: 'claude',
        expectedModel: 'claude-opus-4-6',
        installed: false,
        defaultAvailable: false,
      },
      // Note: cross-provider adapted role (antigravity vs shared default codex) exposes showModeField=true!
      {
        id: 'r_adapted',
        name: '适配角色',
        state: 'adapted',
        expectedProvider: 'codex',
        expectedModel: 'gpt-5.4-mini',
        expectedModeId: 'auto-review',
        expectedThinking: 'high',
        actualProvider: 'antigravity',
        actualModel: 'gemini-2.5-flash',
        actualModeId: 'full-access',
        actualThinking: null,
        installed: true,
        defaultAvailable: true,
      },
      {
        id: 'r_drifted',
        name: '失效角色',
        state: 'drifted',
        expectedProvider: 'codex',
        expectedModel: 'gpt-5.4-mini',
        expectedModeId: 'auto-review',
        expectedThinking: 'high',
        actualProvider: 'codex',
        actualModel: 'retired-model',
        installed: true,
        defaultAvailable: true,
      },
    ],
  });

  const makeProps = () => ({
    open: true,
    initialTab: 'models' as const,
    model,
    compact: false,
    colors: FALLBACK_COLORS,
    policy: PolicySchema.parse({}),
    policySaving: false,
    kitSkills: ['paseo-auto-dev'],
    expectedMcpEnabled: true,
    busyThis: undefined,
    batchBusy: false,
    note: undefined,
    hostOverrides: Object.keys(stagedOverrides).length > 0 ? { ...stagedOverrides } : undefined,
    anchorPrompt: null,
    closeHandlerRef: { current: null },
    onClose: () => {},
    onPush: () => {},
    onInspect: () => {},
    onToggleHubPush: () => {},
    onToggleExclude: () => {},
    onRemoveHubHost: () => {},
    onSetRoleOverride: (id: string, patch: any) => {
      stagedOverrides[id] = patch;
    },
    onStageRestoreRoleDefault: (id: string) => {
      stagedOverrides[id] = null;
    },
    onClearRoleOverride: (id: string) => {
      delete stagedOverrides[id];
    },
    onApplyModelOverrides: () => {},
    onDiscardModelOverrides: () => {},
    onConfirmAnchor: () => {},
    onCancelAnchor: () => {},
    toast: { show: () => {}, error: () => {} },
  });

  let tree = render(DeviceManageBody, makeProps());
  const txt = textOf(tree);
  // P0-3: blocked role renders 需选模型 (never 跟随默认)
  assert.match(txt, /阻塞角色/);
  assert.match(txt, /需选模型/);

  // P1-5a: expand cross-provider 适配角色 -> showModeField is true, switching modeId persists without snap-back, AND collapsing an edited role works cleanly!
  collect(tree, (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '展开角色 适配角色 模型配置')[0].props.onPress();
  tree = render(DeviceManageBody, makeProps());
  const adaptedForm = collect(tree, (el) => el.type === ModelConfigForm && el.props.fieldPrefix === '适配角色')[0];
  assert.ok(adaptedForm);
  assert.equal(adaptedForm.props.showModeField, true);
  adaptedForm.props.onChange({
    provider: 'antigravity',
    model: 'gemini-2.5-flash',
    modeId: 'auto-review',
    thinkingOptionId: '',
  });
  assert.equal(stagedOverrides.r_adapted?.modeId, 'auto-review');
  tree = render(DeviceManageBody, makeProps());
  const adaptedFormAfter = collect(tree, (el) => el.type === ModelConfigForm && el.props.fieldPrefix === '适配角色')[0];
  assert.equal(adaptedFormAfter.props.value.modeId, 'auto-review');
  // Collapsing an edited role row actually collapses it!
  collect(tree, (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '展开角色 适配角色 模型配置')[0].props.onPress();
  tree = render(DeviceManageBody, makeProps());
  assert.equal(collect(tree, (el) => el.type === ModelConfigForm && el.props.fieldPrefix === '适配角色').length, 0);

  // Same-provider compatible drifted role hides per-host modeId picker to match backend semantics!
  const driftedForm = collect(tree, (el) => el.type === ModelConfigForm && el.props.fieldPrefix === '失效角色')[0];
  assert.ok(driftedForm);
  assert.equal(driftedForm.props.showModeField, false);
  driftedForm.props.onChange({
    provider: 'codex',
    model: 'gpt-5.4-mini',
    modeId: 'auto-review',
    thinkingOptionId: 'high',
  });
  assert.equal(stagedOverrides.r_drifted, null);
});

test('QA P1-3 & P1-9: RoleEditBody guards close during CONFLICT error and keeps draft open when reload fails', async () => {
  states = [];
  expectedHookOrder = null;
  const kit = makeSampleKit();
  let closed = false;
  const closeHandlerRef: { current: (() => void) | null } = { current: null };

  rpcHandler = (name) => {
    if (name === 'paseoshared.hub.kit.publish') {
      return { ok: false, code: 'CONFLICT', message: '远端已有新提交', remoteRevision: '8'.repeat(40) };
    }
    return {};
  };

  const baseProps = {
    open: true,
    roleId: 'paseo_auto_dev_coordinator',
    kit,
    writable: true,
    isCheckingWritable: false,
    hostModels: [],
    fleetCatalog: makeSampleFleetCatalog(),
    rpc: (c: any, inp: any) => (globalThis as any).__uiHook.rpc(c, inp),
    compact: false,
    colors: FALLBACK_COLORS,
    closeHandlerRef,
    onClose: () => {
      closed = true;
    },
    onPublishBusyChange: () => {},
    onGitPublished: () => {},
    onPushHost: async () => ({ ok: true, message: 'ok' }),
    onClearHostRoleOverride: () => {},
    onReloadKit: async () => false, // Simulate network failure during reload!
    toast: { show: () => {}, error: () => {} },
  };

  let tree = render(RoleEditBody, baseProps);
  collect(tree, (el) => el.type === 'TextInput' && el.props.value === '自动开发·协调')[0].props.onChangeText('改名测试');
  tree = render(RoleEditBody, baseProps);
  collect(tree, (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '保存并同步角色')[0].props.onPress();
  await new Promise((r) => setTimeout(r, 15));
  tree = render(RoleEditBody, baseProps);
  for (const eff of effectCallbacks) eff();

  // P1-3: Attempting to close during CONFLICT error MUST show discard confirm instead of nuking draft!
  closeHandlerRef.current?.();
  assert.equal(closed, false);
  tree = render(RoleEditBody, baseProps);
  assert.match(textOf(tree), /确定放弃并返回列表吗/);

  // P1-9: Reload fails (returns false) -> modal MUST stay open so user draft is preserved!
  tree = render(RoleEditBody, baseProps, new Set(['SettingsScreen']));
  collect(tree, (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '重新加载最新版本')[0].props.onPress();
  tree = render(RoleEditBody, baseProps, new Set(['SettingsScreen']));
  collect(tree, (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '确认重新加载远端版本')[0].props.onPress();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(closed, false, 'failed reload must NOT close modal or discard draft');
  rpcHandler = null;
});

test('QA Pass-2 regressions: SkillEditorBody guards ← 返回技能列表 after Git CONFLICT error & RoleEditBody clicking already-selected 为此设备单独配置 is a no-op', async () => {
  // 1. SkillEditorBody CONFLICT -> clicking ← 返回技能列表 shows discard confirm instead of wiping edits
  states = [];
  expectedHookOrder = null;
  const kit = makeSampleKit();
  rpcHandler = (name) => {
    if (name === 'paseoshared.hub.kit.publish') {
      return { ok: false, code: 'CONFLICT', message: '远端仓库已有更新', remoteRevision: '7'.repeat(40) };
    }
    return {};
  };
  const skillProps = {
    originalName: 'paseo-auto-dev',
    kit,
    skills: kit.skills,
    writable: true,
    hostModels: [],
    remoteUpdateNotice: null,
    rpc: (c: any, inp: any) => (globalThis as any).__uiHook.rpc(c, inp),
    compact: false,
    canvasWidth: 1100,
    colors: FALLBACK_COLORS,
    closeHandlerRef: { current: null },
    onClose: () => {},
    onDirtyChange: () => {},
    onPublishBusyChange: () => {},
    onGitPublished: () => {},
    onPushHost: async () => ({ ok: true, message: 'ok' }),
    onReloadKit: async () => false,
    onApplyRemoteUpdate: () => {},
    onDismissRemoteUpdate: () => {},
    toast: { show: () => {}, error: () => {} },
  };
  let tree = render(SkillEditorBody, skillProps);
  collect(tree, (el) => el.type === 'TextInput' && el.props.multiline)[0].props.onChangeText('# Modified Markdown');
  tree = render(SkillEditorBody, skillProps);
  collect(tree, (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '保存并同步技能')[0].props.onPress();
  await new Promise((r) => setTimeout(r, 15));
  tree = render(SkillEditorBody, skillProps);
  // Click ← 返回技能列表 during CONFLICT error -> MUST show discard confirmation banner!
  collect(tree, (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '返回技能列表')[0].props.onPress();
  tree = render(SkillEditorBody, skillProps);
  assert.match(textOf(tree), /当前技能有未保存修改/);
  rpcHandler = null;

  // 2. RoleEditBody clicking already-selected 为此设备单独配置 must NOT clobber adapted custom model
  states = [];
  expectedHookOrder = null;
  const hostAdapted = makeHostModel({
    serverId: 'srv_ad',
    label: 'adapted-box',
    online: true,
    catalog: {
      antigravity: [
        { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', isDefault: true, thinkingOptions: [] },
        { id: 'claude-opus-4-6', label: 'Claude Opus 4.6', thinkingOptions: [] },
      ],
    },
    providers: [
      { id: 'antigravity', label: 'Antigravity', available: true, defaultModeId: 'full-access', modes: [{ id: 'full-access', label: 'Full access' }] },
    ],
    roleStatuses: [
      {
        id: 'paseo_auto_dev_coordinator',
        name: '自动开发·协调',
        state: 'adapted',
        expectedProvider: 'codex',
        expectedModel: 'gpt-5.4-mini',
        actualProvider: 'antigravity',
        actualModel: 'claude-opus-4-6',
        actualModeId: 'full-access',
        installed: true,
        defaultAvailable: false,
      },
    ],
  });
  const roleProps = {
    open: true,
    roleId: 'paseo_auto_dev_coordinator',
    kit,
    writable: true,
    isCheckingWritable: false,
    hostModels: [hostAdapted],
    fleetCatalog: makeSampleFleetCatalog(),
    rpc: (c: any, inp: any) => (globalThis as any).__uiHook.rpc(c, inp),
    compact: false,
    colors: FALLBACK_COLORS,
    closeHandlerRef: { current: null },
    onClose: () => {},
    onPublishBusyChange: () => {},
    onGitPublished: () => {},
    onPushHost: async () => ({ ok: true, message: 'ok' }),
    onClearHostRoleOverride: () => {},
    onReloadKit: async () => true,
    toast: { show: () => {}, error: () => {} },
  };
  tree = render(RoleEditBody, roleProps);
  // Expand adapted-box
  collect(tree, (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '展开设备 adapted-box 配置')[0].props.onPress();
  tree = render(RoleEditBody, roleProps);
  const customToggle = collect(
    tree,
    (el) => el.type === 'Pressable' && /为此设备单独配置/.test(textOf(el)),
  )[0];
  assert.ok(customToggle);
  customToggle.props.onPress(); // Already selected!
  tree = render(RoleEditBody, roleProps);
  const hostForm = collect(tree, (el) => el.type === ModelConfigForm && el.props.fieldPrefix === 'adapted-box')[0];
  assert.equal(hostForm.props.value.model, 'claude-opus-4-6', 'clicking active custom toggle must NOT overwrite model');
});

test('Full-canvas inline workspace: Dashboard opens RoleEditBody, DeviceManageBody, and Add-Host card inline with ZERO cramped Modal and guards dirty rail navigation', async () => {
  clearKitClientCache();
  settingsState = {
    status: 'ready',
    values: PolicySchema.parse({}),
    revision: 'r1',
    saving: false,
    saveError: null,
    save: async () => true,
    reload: async () => {},
  };
  states = [];
  expectedHookOrder = null;

  let tree = render(Dashboard, { layout: { compact: false, platform: 'web' } });
  const hubSlot = findHubSlot();
  const rev = 'a'.repeat(40);
  states[hubSlot] = {
    supported: true,
    self: { serverId: 'srv_hub', label: 'hub-linux' },
    hosts: [
      { registrationId: null, serverId: 'srv_hub', label: 'hub-linux', status: 'online', enabled: true, isSelf: true },
      { registrationId: 'reg_win', serverId: 'srv_win', label: 'workstation-win', status: 'online', enabled: true, isSelf: false },
    ],
    hubSource: {
      repository: 'https://example.invalid/acme/paseo-config.git',
      branch: 'main',
      sourceRevision: rev,
      fetchedAt: '2026-12-04T09:00:00Z',
      error: null,
      profiles: makeSampleKit().profiles,
      skills: ['paseo-auto-dev', 'code-review'],
      enablePaseoTools: true,
    },
  };
  states[hubSlot + 1] = true; // hubLoaded
  // Hydrate useKitStore's `kit` slot (specifically find the kit state slot after Dashboard's own states)
  const kitStateSlot = states.findIndex(
    (s, i) => i > hubSlot + 12 && s === null && states[i + 1] === false && states[i + 2] === false,
  );
  assert.ok(kitStateSlot >= 0, 'expected useKitStore kit slot');
  states[kitStateSlot] = makeSampleKit();

  tree = render(Dashboard, { layout: { compact: false, platform: 'web' } });

  // 1. Click a role row -> mounts RoleEditBody INLINE (zero Modal for role editing!)
  const roleRow = collect(
    tree,
    (el) => el.type === 'Pressable' && /编辑角色 自动开发·协调/.test(el.props.accessibilityLabel ?? ''),
  )[0];
  assert.ok(roleRow);
  roleRow.props.onPress();
  tree = render(Dashboard, { layout: { compact: false, platform: 'web' } });
  const roleBody = collect(tree, (el) => el.type === RoleEditBody)[0];
  assert.ok(roleBody, 'expected RoleEditBody mounted inline on right workspace canvas');
  const beforeRefresh = rpcCalls.length;
  const oldHandler = rpcHandler;
  try {
    rpcHandler = () => { throw Error('Device unreachable'); };
    await roleBody.props.onRefreshFleetModels('codex');
    const calls = rpcCalls.slice(beforeRefresh);
    assert.deepEqual(calls.map(([, data]) => data.targetServerId).sort(), ['srv_hub', 'srv_win']);
    for (const [name, data] of calls) {
      assert.equal(name, 'paseoshared.hub.inspect');
      assert.deepEqual(data.refreshProviders, ['codex']);
    }
  } finally {
    rpcHandler = oldHandler;
  }
  // Only AnchorPromptModal (closed) should exist as a Modal in Dashboard!
  const openModals = collect(tree, (el) => el.type?.displayName === 'Modal' && el.props.open);
  assert.equal(openModals.length, 0, 'role editing must NOT open a popup Modal');

  // 2. Mark role dirty -> clicking 同步设备 triggers inline pendingNav guard -> 放弃并切换 closes role & navigates!
  roleBody.props.onDirtyChange(true);
  tree = render(Dashboard, { layout: { compact: false, platform: 'web' } });
  collect(
    tree,
    (el) => el.type === 'Pressable' && el.props.accessibilityRole === 'tab' && el.props.accessibilityLabel === '同步设备',
  )[0].props.onPress();
  tree = render(Dashboard, { layout: { compact: false, platform: 'web' } });
  assert.match(textOf(tree), /当前页面有未保存修改/);
  assert.equal(collect(tree, (el) => el.type === RoleEditBody).length, 1);

  collect(
    tree,
    (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '确认放弃并切换页面',
  )[0].props.onPress();
  tree = render(Dashboard, { layout: { compact: false, platform: 'web' } });
  assert.equal(collect(tree, (el) => el.type === RoleEditBody).length, 0);
  assert.match(textOf(tree), /同步设备/);

  // 3. Clicking + 添加设备 opens inline full-width 连接新设备 card (zero Modal!)
  const addHostBtn = collect(
    tree,
    (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '添加设备',
  )[0];
  assert.ok(addHostBtn);
  addHostBtn.props.onPress();
  tree = render(Dashboard, { layout: { compact: false, platform: 'web' } });
  assert.match(textOf(tree), /连接新设备/);
  assert.equal(collect(tree, (el) => el.type?.displayName === 'Modal' && el.props.open).length, 0);

  // 4. Clicking a device row mounts DeviceManageBody INLINE (zero Modal!)
  const devRow = collect(
    tree,
    (el) => el.type === 'Pressable' && /管理设备 workstation-win/.test(el.props.accessibilityLabel ?? ''),
  )[0];
  assert.ok(devRow);
  devRow.props.onPress();
  tree = render(Dashboard, { layout: { compact: false, platform: 'web' } });
  const devBody = collect(tree, (el) => el.type === DeviceManageBody)[0];
  assert.ok(devBody, 'expected DeviceManageBody mounted inline on right workspace canvas');
  assert.equal(typeof devBody.props.onRefreshHostModels, 'function');
  assert.ok(devBody.props.fleetCatalog);
  assert.equal(collect(tree, (el) => el.type?.displayName === 'Modal' && el.props.open).length, 0);
});

test('Responsive 2-column layout in RoleEditBody and DeviceManageBody switches cleanly at 860px canvas width threshold', () => {
  states = [];
  expectedHookOrder = null;
  const kit = makeSampleKit();
  const hostA = makeHostModel({ serverId: 'srv_a', label: 'hub-linux', isSelf: true, online: true });

  const rolePropsBase = {
    open: true,
    roleId: 'paseo_auto_dev_coordinator',
    kit,
    writable: true,
    isCheckingWritable: false,
    hostModels: [hostA],
    fleetCatalog: makeSampleFleetCatalog(),
    rpc: (c: any, inp: any) => (globalThis as any).__uiHook.rpc(c, inp),
    compact: false,
    colors: FALLBACK_COLORS,
    closeHandlerRef: { current: null },
    onClose: () => {},
    onPublishBusyChange: () => {},
    onGitPublished: () => {},
    onPushHost: async () => ({ ok: true, message: 'ok' }),
    onClearHostRoleOverride: () => {},
    onReloadKit: async () => true,
    toast: { show: () => {}, error: () => {} },
  };

  // Wide canvas (1100px) -> 2-column horizontal split with gap: 24
  const wideRoleTree = render(RoleEditBody, { ...rolePropsBase, canvasWidth: 1100 });
  const wideSplitRows = collect(
    wideRoleTree,
    (el) =>
      el.type === 'View' &&
      el.props.style?.flexDirection === 'row' &&
      el.props.style?.gap === 24,
  );
  assert.equal(wideSplitRows.length, 1, 'wide desktop RoleEditBody should render 2-column row');

  // Narrow desktop pane (680px) -> single-column stacked (zero gap: 24 row)
  const narrowRoleTree = render(RoleEditBody, { ...rolePropsBase, canvasWidth: 680 });
  const narrowSplitRows = collect(
    narrowRoleTree,
    (el) =>
      el.type === 'View' &&
      el.props.style?.flexDirection === 'row' &&
      el.props.style?.gap === 24,
  );
  assert.equal(narrowSplitRows.length, 0, 'narrow desktop RoleEditBody should stack to single column');

  // Same check for DeviceManageBody
  states = [];
  const devModel = makeHostModel({
    serverId: 'srv_a',
    label: 'hub-linux',
    isSelf: true,
    online: true,
    roleStatuses: [
      { id: 'r1', name: '自动开发·协调', state: 'synced', expectedProvider: 'codex', expectedModel: 'gpt-5.4-mini', actualProvider: 'codex', actualModel: 'gpt-5.4-mini', installed: true, defaultAvailable: true },
    ],
  });
  const devPropsBase = {
    open: true,
    initialTab: 'models' as const,
    model: devModel,
    compact: false,
    colors: FALLBACK_COLORS,
    policy: PolicySchema.parse({}),
    policySaving: false,
    kitSkills: ['paseo-auto-dev'],
    expectedMcpEnabled: true,
    busyThis: undefined,
    batchBusy: false,
    note: undefined,
    hostOverrides: undefined,
    anchorPrompt: null,
    closeHandlerRef: { current: null },
    onClose: () => {},
    onPush: () => {},
    onInspect: () => {},
    onToggleHubPush: () => {},
    onToggleExclude: () => {},
    onRemoveHubHost: () => {},
    onSetRoleOverride: () => {},
    onStageRestoreRoleDefault: () => {},
    onClearRoleOverride: () => {},
    onApplyModelOverrides: () => {},
    onDiscardModelOverrides: () => {},
    onConfirmAnchor: () => {},
    onCancelAnchor: () => {},
    toast: { show: () => {}, error: () => {} },
  };
  const wideDevTree = render(DeviceManageBody, { ...devPropsBase, canvasWidth: 1100 });
  assert.equal(
    collect(wideDevTree, (el) => el.type === 'View' && el.props.style?.flexDirection === 'row' && el.props.style?.gap === 24).length,
    1,
    'wide desktop DeviceManageBody should render 2-column row',
  );
  const narrowDevTree = render(DeviceManageBody, { ...devPropsBase, canvasWidth: 680 });
  assert.equal(
    collect(narrowDevTree, (el) => el.type === 'View' && el.props.style?.flexDirection === 'row' && el.props.style?.gap === 24).length,
    0,
    'narrow desktop DeviceManageBody should stack cleanly',
  );
});

// =========================================================================
// 9. PM UX Polish Suite (Roles Duplicate/Reorder/Prev-Next, Live Impact & Offline Hint,
//    Model Picker Bilingual/Auto-Open, Devices Copy/Anchor Guidance, Cold-Boot Counts & params.tab)
// =========================================================================

test('Dashboard supports reactive params.tab, omits cold-boot fake role count badge, clones role on 复制, and reorders roles via hubKitPublishRpc', async () => {
  clearKitClientCache();
  rpcCalls = [];
  settingsState = {
    status: 'ready',
    values: PolicySchema.parse({}),
    revision: 'r1',
    saving: false,
    saveError: null,
    save: async () => true,
    reload: async () => {},
  };
  states = [];
  expectedHookOrder = null;

  // Cold boot before kit or hubSource arrives: left rail MUST NOT display fake "3" role count!
  let tree = render(Dashboard, { layout: { compact: false, platform: 'web' } });
  const rolesTabCold = collect(
    tree,
    (el) => el.type === 'Pressable' && el.props.accessibilityRole === 'tab' && el.props.accessibilityLabel === 'Agent 角色',
  )[0];
  assert.doesNotMatch(textOf(rolesTabCold), /\b3\b/, 'cold boot must not flash fallback count 3');

  // Hydrate hub & kit
  const hubSlot = findHubSlot();
  const kit = makeSampleKit();
  states[hubSlot] = {
    supported: true,
    self: { serverId: 'srv_hub', label: 'hub-linux' },
    hosts: [{ registrationId: null, serverId: 'srv_hub', label: 'hub-linux', status: 'online', enabled: true, isSelf: true }],
    hubSource: {
      repository: kit.repository,
      branch: kit.branch,
      sourceRevision: kit.baseRevision,
      fetchedAt: '2026-12-04T09:00:00Z',
      error: null,
      profiles: kit.profiles,
      skills: kit.skills.map((s: any) => s.name),
      enablePaseoTools: true,
    },
  };
  states[hubSlot + 1] = true;
  const kitSlot = states.findIndex(
    (s, i) => i > hubSlot + 12 && s === null && states[i + 1] === false && states[i + 2] === false,
  );
  assert.ok(kitSlot >= 0);
  states[kitSlot] = kit;
  tree = render(Dashboard, { layout: { compact: false, platform: 'web' } });

  // 1. Click 复制 on role 1 -> opens RoleEditBody in create mode with prefilled 副本 draft!
  const dupBtn = collect(
    tree,
    (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '复制角色 paseo_auto_dev_coordinator',
  )[0];
  assert.ok(dupBtn);
  dupBtn.props.onPress();
  tree = render(Dashboard, { layout: { compact: false, platform: 'web' } });
  const clonedBody = collect(tree, (el) => el.type === RoleEditBody)[0];
  assert.ok(clonedBody);
  assert.equal(clonedBody.props.roleId, null);
  assert.equal(clonedBody.props.initialDraft?.name, '自动开发·协调 副本');
  assert.equal(clonedBody.props.initialDraft?.model, 'gpt-5.4-mini');
  clonedBody.props.onClose();
  tree = render(Dashboard, { layout: { compact: false, platform: 'web' } });

  // 2. Enter 调整顺序 -> move role 2 up -> publish delta-first profileOrder (never materializing profiles)!
  let reorderedIds: string[] = [];
  let publishedProfilesField: unknown = 'unset';
  rpcHandler = (name, data) => {
    if (name === 'paseoshared.hub.kit.publish') {
      publishedProfilesField = data.profiles;
      reorderedIds = Array.isArray(data.profileOrder) ? data.profileOrder : [];
      const byId = new Map(kit.profiles.map((p: any) => [p.id, p]));
      const nextProfiles = reorderedIds.map((id) => byId.get(id)).filter(Boolean);
      return {
        ok: true,
        unchanged: false,
        previousRevision: kit.baseRevision,
        newRevision: '5'.repeat(40),
        commitShortSha: '5555555',
        kit: { ...kit, baseRevision: '5'.repeat(40), profiles: nextProfiles },
        hubSource: {
          repository: kit.repository,
          branch: kit.branch,
          sourceRevision: '5'.repeat(40),
          fetchedAt: '2026-12-04T09:30:00Z',
          error: null,
          profiles: nextProfiles,
          skills: kit.skills.map((s: any) => s.name),
          enablePaseoTools: true,
        },
      };
    }
    return data;
  };
  collect(tree, (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '调整角色顺序')[0].props.onPress();
  tree = render(Dashboard, { layout: { compact: false, platform: 'web' } });
  collect(tree, (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '上移角色 paseo_auto_dev_worker')[0].props.onPress();
  tree = render(Dashboard, { layout: { compact: false, platform: 'web' } });
  collect(tree, (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '保存角色顺序')[0].props.onPress();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(publishedProfilesField, undefined, 'reorder must use delta-first profileOrder without full profiles');
  assert.deepEqual(reorderedIds, ['paseo_auto_dev_worker', 'paseo_auto_dev_coordinator']);
  rpcHandler = null;

  // 3. Reactive params.tab="settings" while Dashboard is already mounted switches cleanly to SettingsView!
  tree = render(Dashboard, { layout: { compact: false, platform: 'web' }, params: { tab: 'settings' } });
  const cleanups = effectCallbacks
    .map((eff) => eff())
    .filter((fn): fn is () => void => typeof fn === 'function');
  for (const cleanup of cleanups) cleanup();
  tree = render(Dashboard, { layout: { compact: false, platform: 'web' }, params: { tab: 'settings' } });
  assert.equal(collect(tree, (el) => el.type === SettingsView).length, 1);
});

test('RoleEditBody shows prev/next switcher with dirty guard, live default-change impact (将同步为新默认 & incompatible banner), and offline auto-sync reassurance', () => {
  states = [];
  expectedHookOrder = null;
  const kit = makeSampleKit();
  const hostCompat = makeHostModel({
    serverId: 'srv_compat',
    label: 'compat-box',
    online: true,
    catalog: {
      codex: [
        { id: 'gpt-5.4-mini', label: 'GPT-5.4 Mini', thinkingOptions: [{ id: 'high', label: 'High' }] },
        { id: 'gpt-5.5-mini', label: 'GPT-5.5 Mini', thinkingOptions: [{ id: 'high', label: 'High' }] },
      ],
    },
    providers: [
      { id: 'codex', label: 'Codex', available: true, defaultModeId: 'auto-review', modes: [{ id: 'auto-review', label: 'Auto-review' }] },
    ],
    roleStatuses: [
      { id: 'paseo_auto_dev_coordinator', name: '自动开发·协调', state: 'synced', expectedProvider: 'codex', expectedModel: 'gpt-5.4-mini', actualProvider: 'codex', actualModel: 'gpt-5.4-mini', installed: true, defaultAvailable: true },
    ],
  });
  const hostIncompat = makeHostModel({
    serverId: 'srv_incompat',
    label: 'old-box',
    online: true,
    catalog: {
      codex: [{ id: 'gpt-5.4-mini', label: 'GPT-5.4 Mini', thinkingOptions: [{ id: 'high', label: 'High' }] }],
    },
    providers: [
      { id: 'codex', label: 'Codex', available: true, defaultModeId: 'auto-review', modes: [{ id: 'auto-review', label: 'Auto-review' }] },
    ],
    roleStatuses: [
      { id: 'paseo_auto_dev_coordinator', name: '自动开发·协调', state: 'synced', expectedProvider: 'codex', expectedModel: 'gpt-5.4-mini', actualProvider: 'codex', actualModel: 'gpt-5.4-mini', installed: true, defaultAvailable: true },
    ],
  });
  const hostOffline = makeHostModel({
    serverId: 'srv_off',
    label: 'intranet-1',
    online: false,
  });

  let switchedTo: string | null = null;
  const props = {
    open: true,
    roleId: 'paseo_auto_dev_coordinator',
    kit,
    writable: true,
    isCheckingWritable: false,
    hubAutoPush: true,
    hostModels: [hostCompat, hostIncompat, hostOffline],
    fleetCatalog: makeSampleFleetCatalog(),
    rpc: (c: any, inp: any) => (globalThis as any).__uiHook.rpc(c, inp),
    compact: false,
    canvasWidth: 1100,
    colors: FALLBACK_COLORS,
    closeHandlerRef: { current: null },
    onClose: () => {},
    onSwitchRole: (id: string) => {
      switchedTo = id;
    },
    onPublishBusyChange: () => {},
    onGitPublished: () => {},
    onPushHost: async () => ({ ok: true, message: 'ok' }),
    onClearHostRoleOverride: () => {},
    onReloadKit: async () => true,
    toast: { show: () => {}, error: () => {} },
  };

  let tree = render(RoleEditBody, props);
  // Offline reassurance caption shown when hubAutoPush=true & offline host exists
  assert.match(textOf(tree), /离线设备重新上线后将自动同步最新配置/);
  assert.match(textOf(tree), /1\/2/);

  // Clean click › switches straight to role 2
  collect(tree, (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '下一个角色')[0].props.onPress();
  assert.equal(switchedTo, 'paseo_auto_dev_worker');
  switchedTo = null;

  // Change default model to gpt-5.5-mini -> compat-box shows 将同步为新默认, old-box triggers warning banner!
  const defaultForm = collect(tree, (el) => el.type === ModelConfigForm && el.props.fieldPrefix === '默认')[0];
  defaultForm.props.onChange({
    provider: 'codex',
    model: 'gpt-5.5-mini',
    modeId: 'auto-review',
    thinkingOptionId: 'high',
  });
  tree = render(RoleEditBody, props);
  const txt = textOf(tree);
  assert.match(txt, /将同步为新默认/);
  assert.match(txt, /1 台设备暂不支持新默认模型/);
  assert.match(txt, /展开受影响设备/);

  // Clicking › while dirty prompts confirmation banner instead of losing edits!
  collect(tree, (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '下一个角色')[0].props.onPress();
  assert.equal(switchedTo, null);
  tree = render(RoleEditBody, props);
  assert.match(textOf(tree), /确定放弃并切换到「自动开发·执行」/);
});

test('ModelConfigForm renders bilingual mode sublabels & thinking labels and auto-opens model picker when provider switch leaves model empty', () => {
  states = [];
  expectedHookOrder = null;
  const fleet = makeSampleFleetCatalog();
  // Add an unconfigured provider with empty models so switching to it leaves model=""
  const catalog = buildFleetProviderCatalog(fleet);
  let val = { provider: 'codex', model: 'gpt-5.4-mini', modeId: 'auto-review', thinkingOptionId: 'high' };

  let tree = render(
    ModelConfigForm,
    {
      value: val,
      catalog,
      onChange: (next: any) => {
        val = next;
      },
      allowCustom: true,
      compact: false,
      colors: FALLBACK_COLORS,
    },
    new Set(['SettingsScreen']),
  );
  // Trigger shows unified bilingual thinking label 高 (High)
  assert.match(textOf(tree), /高 \(High\)/);

  // Open 权限模式 dropdown -> shows Chinese sublabels
  collect(tree, (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '选择权限模式')[0].props.onPress();
  tree = render(
    ModelConfigForm,
    {
      value: val,
      catalog,
      onChange: (next: any) => {
        val = next;
      },
      allowCustom: true,
      compact: false,
      colors: FALLBACK_COLORS,
    },
    new Set(['SettingsScreen']),
  );
  assert.match(textOf(tree), /自动审查并执行/);
  assert.match(textOf(tree), /完全自主执行/);

  // Switch provider to claude (0 cached models) -> model becomes "" and ModelConfigForm auto-opens 模型 picker!
  collect(tree, (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '选择 AI 服务商')[0].props.onPress();
  tree = render(
    ModelConfigForm,
    {
      value: val,
      catalog,
      onChange: (next: any) => {
        val = next;
      },
      allowCustom: true,
      compact: false,
      colors: FALLBACK_COLORS,
    },
    new Set(['SettingsScreen']),
  );
  const claudeOpt = collect(
    tree,
    (el) => el.type === 'Pressable' && /\bClaude\b/.test(textOf(el)) && !/选择/.test(el.props.accessibilityLabel ?? ''),
  )[0];
  assert.ok(claudeOpt);
  claudeOpt.props.onPress();
  assert.equal(val.provider, 'claude');
  assert.equal(val.model, '');
  tree = render(
    ModelConfigForm,
    {
      value: val,
      catalog,
      onChange: (next: any) => {
        val = next;
      },
      allowCustom: true,
      compact: false,
      colors: FALLBACK_COLORS,
    },
    new Set(['SettingsScreen']),
  );
  const modelTrigger = collect(tree, (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '选择模型')[0];
  assert.equal(modelTrigger.props.accessibilityState?.expanded, true, 'empty model after provider switch should auto-open model picker');
});

test('DevicesView exposes 1-click 复制配对命令 and batch outcome anchorNeededServerIds guidance', () => {
  states = [];
  expectedHookOrder = null;
  let copiedCmd = false;
  let pushedAnchorHost: string | null = null;
  const anchorHost = makeHostModel({
    serverId: 'srv_empty',
    label: 'fresh-box',
    online: true,
    roleStatuses: [],
  });
  // Override isConfirmedSynced=false so anchorHost still shows as active anchor-needed
  anchorHost.isConfirmedSynced = false;

  const tree = render(DevicesView, {
    ...useFleetTranslation(),
    hubSupported: true,
    hubLoaded: true,
    hubLoadError: null,
    hostModels: [anchorHost],
    visibleModels: [anchorHost],
    syncableTargetsCount: 1,
    batchPushUrgent: true,
    attentionCount: 1,
    syncedCount: 0,
    unconfirmedCount: 0,
    offlineOrExcludedCount: 0,
    filter: 'all' as const,
    search: '',
    anyBusy: false,
    batchBusy: false,
    refreshing: false,
    policySaving: false,
    busyMap: {},
    lastHostNote: {},
    batchProgress: null,
    batchOutcome: {
      finishedAt: '2026-12-04T09:00:00Z',
      total: 1,
      succeeded: 0,
      failedServerIds: ['srv_empty'],
      anchorNeededServerIds: ['srv_empty'],
    },
    retryableFailedIds: ['srv_empty'],
    addHostOpen: true,
    addHostLabel: '',
    addHostConnection: '',
    addHostSaving: false,
    addHostError: null,
    hubAutoPush: true,
    compact: false,
    colors: FALLBACK_COLORS,
    onChangeFilter: () => {},
    onChangeSearch: () => {},
    onBatchPush: () => {},
    onDismissBatchOutcome: () => {},
    onOpenAddHost: () => {},
    onCloseAddHost: () => {},
    onChangeAddHostLabel: () => {},
    onChangeAddHostConnection: () => {},
    onSubmitAddHost: () => {},
    onCopyPairCommand: () => {
      copiedCmd = true;
    },
    onRetryHubConnect: () => {},
    onOpenManage: () => {},
    onPushHost: (sid: string) => {
      pushedAnchorHost = sid;
    },
    onInspectHost: () => {},
    onToggleExclude: () => {},
  });

  assertNoInputOutlines(tree);
  const copyBtn = collect(tree, (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '复制配对命令')[0];
  assert.ok(copyBtn);
  copyBtn.props.onPress();
  assert.equal(copiedCmd, true);

  assert.match(textOf(tree), /其中 1 台设备尚未打开工作目录/);
  const initBtn = collect(tree, (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '批量结果初始化目录')[0];
  assert.ok(initBtn);
  initBtn.props.onPress();
  assert.equal(pushedAnchorHost, 'srv_empty');
});

test('Audit P1/P2 regressions: RoleEditBody dirty duplicate CTA says 放弃并复制, SkillEditorBody upgrades preview -> split on writable flip, and Dashboard honors repeated params.tab deep link', () => {
  // 1. RoleEditBody dirty duplicate CTA
  states = [];
  expectedHookOrder = null;
  const kit = makeSampleKit();
  let dupCalled = false;
  const roleProps = {
    open: true,
    roleId: 'paseo_auto_dev_coordinator',
    kit,
    writable: true,
    isCheckingWritable: false,
    hostModels: [],
    fleetCatalog: makeSampleFleetCatalog(),
    rpc: (c: any, inp: any) => (globalThis as any).__uiHook.rpc(c, inp),
    compact: false,
    canvasWidth: 1100,
    colors: FALLBACK_COLORS,
    closeHandlerRef: { current: null },
    onClose: () => {},
    onDuplicateRole: () => {
      dupCalled = true;
    },
    onPublishBusyChange: () => {},
    onGitPublished: () => {},
    onPushHost: async () => ({ ok: true, message: 'ok' }),
    onClearHostRoleOverride: () => {},
    onReloadKit: async () => true,
    toast: { show: () => {}, error: () => {} },
  };
  let tree = render(RoleEditBody, roleProps);
  collect(tree, (el) => el.type === 'TextInput' && el.props.value === '自动开发·协调')[0].props.onChangeText('改名');
  tree = render(RoleEditBody, roleProps);
  collect(tree, (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '复制当前角色 paseo_auto_dev_coordinator')[0].props.onPress();
  tree = render(RoleEditBody, roleProps);
  assert.match(textOf(tree), /放弃并复制/);
  collect(tree, (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '确认放弃未保存修改')[0].props.onPress();
  assert.equal(dupCalled, true);

  // 2. SkillEditorBody opened while writable=false (SWR check) auto-upgrades to split once writable=true
  states = [];
  const skillPropsBase = {
    originalName: 'paseo-auto-dev',
    kit,
    skills: kit.skills,
    writable: false,
    hostModels: [],
    remoteUpdateNotice: null,
    rpc: (c: any, inp: any) => (globalThis as any).__uiHook.rpc(c, inp),
    compact: false,
    canvasWidth: 1100,
    colors: FALLBACK_COLORS,
    closeHandlerRef: { current: null },
    onClose: () => {},
    onPublishBusyChange: () => {},
    onGitPublished: () => {},
    onPushHost: async () => ({ ok: true, message: 'ok' }),
    onReloadKit: async () => true,
    onApplyRemoteUpdate: () => {},
    onDismissRemoteUpdate: () => {},
    toast: { show: () => {}, error: () => {} },
  };
  tree = render(SkillEditorBody, skillPropsBase);
  assert.equal(collect(tree, (el) => el.type === 'TextInput' && el.props.multiline).length, 0);
  tree = render(SkillEditorBody, { ...skillPropsBase, writable: true });
  for (const eff of effectCallbacks) eff();
  tree = render(SkillEditorBody, { ...skillPropsBase, writable: true });
  assert.equal(collect(tree, (el) => el.type === 'TextInput' && el.props.multiline).length, 1);
  assert.equal(collect(tree, (el) => el.type === 'Markdown').length, 1);

  // 3. Dashboard honors repeated same-tab deep link ({ tab: 'settings' } -> user clicks roles -> new { tab: 'settings' })
  clearKitClientCache();
  states = [];
  settingsState = {
    status: 'ready',
    values: PolicySchema.parse({}),
    revision: 'r1',
    saving: false,
    saveError: null,
    save: async () => true,
    reload: async () => {},
  };
  tree = render(Dashboard, { layout: { compact: false, platform: 'web' }, params: { tab: 'settings' } });
  assert.equal(collect(tree, (el) => el.type === SettingsView).length, 1);
  // User manually clicks Agent 角色
  collect(tree, (el) => el.type === 'Pressable' && el.props.accessibilityRole === 'tab' && el.props.accessibilityLabel === 'Agent 角色')[0].props.onPress();
  tree = render(Dashboard, { layout: { compact: false, platform: 'web' }, params: { tab: 'settings' } });
  assert.equal(collect(tree, (el) => el.type === SettingsView).length, 0);
  // Command Center re-opens with a fresh { tab: 'settings' } object -> switches back to SettingsView!
  tree = render(Dashboard, { layout: { compact: false, platform: 'web' }, params: { tab: 'settings' } });
  const cleanups = effectCallbacks
    .map((eff) => eff())
    .filter((fn): fn is () => void => typeof fn === 'function');
  for (const cleanup of cleanups) cleanup();
  tree = render(Dashboard, { layout: { compact: false, platform: 'web' }, params: { tab: 'settings' } });
  assert.equal(collect(tree, (el) => el.type === SettingsView).length, 1);
});

test('Unconfigured empty repository shows 待配置仓库 in SidebarObserver and welcoming onboarding banner in Dashboard', () => {
  clearKitClientCache();
  updateObserverStatus({ active: false, scanning: false, lastScan: '2026-12-04T10:00:00Z' });
  settingsState = {
    status: 'ready',
    values: PolicySchema.parse({}),
    revision: 'r1',
    saving: false,
    saveError: null,
    save: async () => true,
    reload: async () => {},
  };
  states = [
    '2026-12-04T10:00:00Z',
    {},
    {
      supported: true,
      self: { serverId: 'srv_hub', label: 'hub-linux' },
      hosts: [{ registrationId: null, serverId: 'srv_hub', label: 'hub-linux', status: 'online', enabled: true, isSelf: true }],
      hubSource: { repository: '', branch: 'main', sourceRevision: null, fetchedAt: null, error: null },
    },
  ];
  expectedHookOrder = null;
  const sidebarTree = render(SidebarObserver, { currentScreen: { screenId: 'other' }, openScreen: () => {} });
  const sidebarLabel = collect(sidebarTree, (el) => el.type === 'SidebarRow')[0].props.label as string;
  assert.equal(sidebarLabel, '共享配置 · 待配置仓库');

  states = [];
  expectedHookOrder = null;
  let dashTree = render(Dashboard, { layout: { compact: false, platform: 'web' } });
  const hubSlot = findHubSlot();
  states[hubSlot] = {
    supported: true,
    self: { serverId: 'srv_hub', label: 'hub-linux' },
    hosts: [{ registrationId: null, serverId: 'srv_hub', label: 'hub-linux', status: 'online', enabled: true, isSelf: true }],
    hubSource: { repository: '', branch: 'main', sourceRevision: null, fetchedAt: null, error: null },
  };
  states[hubSlot + 1] = true;
  dashTree = render(Dashboard, { layout: { compact: false, platform: 'web' } });
  const dashText = textOf(dashTree);
  assert.match(dashText, /欢迎使用 Paseo Fleet/);
  assert.match(dashText, /待配置仓库/);

  // Clicking 前往配置仓库 navigates directly to SettingsView!
  const goBtn = collect(
    dashTree,
    (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '前往配置 Git 仓库',
  )[0];
  assert.ok(goBtn);
  goBtn.props.onPress();
  dashTree = render(Dashboard, { layout: { compact: false, platform: 'web' } });
  const settingsEl = collect(dashTree, (el) => el.type === SettingsView)[0];
  assert.ok(settingsEl);
  assert.equal(settingsEl.props.highlightRepo, true);

  // SettingsView puts highlighted 配置仓库（Git） FIRST at the top with 2-step guide when unconfigured!
  states = [];
  expectedHookOrder = null;
  const settingsTree = render(SettingsView, {
    ...settingsEl.props,
    kit: null,
    loading: false,
    loadError: null,
    writable: false,
    isCheckingWritable: false,
    revalidating: false,
    needsInit: false,
    highlightRepo: true,
    onInitRepo: () => {},
  });
  const settingsText = textOf(settingsTree);
  assert.match(settingsText, /第 1 步 · 绑定你的 Git 配置仓库/);
  assert.match(settingsText, /首次使用？2 步即可开始/);
  assert.ok(
    settingsText.indexOf('第 1 步 · 绑定你的 Git 配置仓库') < settingsText.indexOf('自动同步到在线设备'),
    'unconfigured repo card must appear BEFORE auto-sync and MCP cards',
  );

  // When repo is configured & needsInit=true, SettingsView exposes 1-click 一键初始化配置仓库 CTA!
  let initClicked = 0;
  settingsState = {
    ...settingsState,
    values: PolicySchema.parse({ repository: TEST_REPO }),
  };
  states = [];
  expectedHookOrder = null;
  const initTree = render(SettingsView, {
    ...settingsEl.props,
    kit: {
      repository: TEST_REPO,
      branch: 'main',
      baseRevision: null,
      fetchedAt: null,
      enablePaseoTools: true,
      profiles: [],
      skills: [],
      writable: true,
      needsInit: true,
      initKind: 'empty_repo',
      readOnlyReason: null,
      error: null,
    },
    loading: false,
    loadError: null,
    writable: false,
    isCheckingWritable: false,
    revalidating: false,
    needsInit: true,
    initKind: 'empty_repo',
    initBusy: false,
    initError: null,
    highlightRepo: false,
    onInitRepo: () => {
      initClicked++;
    },
  });
  assert.match(textOf(initTree), /空仓库已连通，等待初始化/);
  const initBtn = collect(
    initTree,
    (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '一键初始化配置仓库',
  )[0];
  assert.ok(initBtn);
  initBtn.props.onPress();
  assert.equal(initClicked, 1);
});

test('Phase 4A: useFleetTranslation is slot-safe across locales, index.client.tsx registers message() labels, and useKitStore tracks composite effectiveRevision, layered provenance, and initKitRepo options', async () => {
  // 1. Slot-safe useTranslation / useFleetTranslation
  states = [];
  expectedHookOrder = null;
  stateCursor = 0;
  hookOrderLog = [];
  (globalThis as any).__uiHook.locale = 'en';
  const enTr = useFleetTranslation();
  assert.equal(enTr.locale, 'en');
  assert.equal(enTr.isZh, false);
  assert.equal(enTr.upstreamLocale, 'en');
  assert.equal(enTr.t('nav.roles'), 'Agent Roles');
  assert.equal(enTr.t('roles.count', { count: 1 }), '1 role');
  assert.equal(stateCursor, 0, 'useTranslation must not mutate stateCursor');
  assert.equal(states.length, 0, 'useTranslation must not mutate states[]');
  assert.equal(hookOrderLog.length, 0, 'useTranslation must not pollute hookOrderLog');

  (globalThis as any).__uiHook.locale = 'zh-CN';
  const zhTr = useFleetTranslation();
  assert.equal(zhTr.isZh, true);
  assert.equal(zhTr.t('nav.roles'), 'Agent 角色');

  // 2. index.client.tsx registers all 5 contributed titles via messages.message()
  const registered: Array<{ kind: string; id: string; title: any }> = [];
  const fakeClient: any = {
    addScreen: (cfg: any) => { registered.push({ kind: 'screen', id: cfg.id, title: cfg.title }); return () => {}; },
    addSettingsScreen: (cfg: any) => { registered.push({ kind: 'settings', id: cfg.id, title: cfg.title }); return () => {}; },
    addSidebarFooterItem: (cfg: any) => { registered.push({ kind: 'sidebar', id: cfg.id, title: cfg.title }); return () => {}; },
    addCommandCenterItem: (cfg: any) => { registered.push({ kind: 'command', id: cfg.id, title: cfg.title }); return () => {}; },
  };
  const cleanup = contributeClient(fakeClient);
  assert.equal(registered.length, 5);
  for (const item of registered) {
    assert.equal(item.title?.__paseoMessage, true, `expected messages.message() for ${item.kind}:${item.id}`);
  }
  cleanup();

  // 3. useKitStore composite effectiveRevision + layered provenance pass-through + initKitRepo(options)
  clearKitClientCache();
  states = [];
  expectedHookOrder = null;
  rpcCalls = [];
  const privRev = '1'.repeat(40);
  const upRev1 = '2'.repeat(40);
  const upRev2 = '3'.repeat(40);
  const sampleExtends = {
    repository: 'https://github.com/Scrates1/paseo-engineering.git',
    branch: 'main',
    locale: 'en' as const,
  };
  const makeLayeredKit = (upRev: string) => ({
    repository: TEST_REPO,
    branch: 'main',
    baseRevision: privRev,
    effectiveRevision: `${privRev}+${upRev}`,
    fetchedAt: '2026-12-05T10:00:00Z',
    enablePaseoTools: true,
    profiles: [{ id: 'architect', name: 'Architect', provider: 'codex', model: 'gpt-5.4' }],
    profileOrigins: { architect: 'upstream' as const },
    skills: [{ name: 'paseo-eng', skillMd: '# Eng\n', companionFiles: [], sizeBytes: 6, origin: 'upstream' as const }],
    extends: sampleExtends,
    upstream: {
      repository: sampleExtends.repository,
      branch: 'main',
      locale: 'en' as const,
      revision: upRev,
      fetchedAt: '2026-12-05T10:00:00Z',
    },
    disabledUpstreamProfiles: [{ id: 'hidden_r', name: 'Hidden', provider: 'codex', model: 'gpt-5.4' }],
    disabledUpstreamSkills: [{ name: 'hidden-s', companionFiles: [] }],
    writable: true,
    writableStatus: 'ready' as const,
    readOnlyReason: null,
    readOnlyCode: null,
  });

  const isDraftActiveRef = { current: false };
  const publishInFlightRef = { current: false };
  const hubSources: any[] = [];
  let kitGetCount = 0;
  let capturedInitInput: any = null;
  rpcHandler = (name, data) => {
    if (name === 'paseoshared.hub.kit.get') {
      kitGetCount++;
      return kitGetCount === 1 ? makeLayeredKit(upRev1) : makeLayeredKit(upRev2);
    }
    if (name === 'paseoshared.hub.kit.init') {
      capturedInitInput = data;
      const initialized = makeLayeredKit(upRev2);
      return {
        ok: true,
        newRevision: privRev,
        commitShortSha: privRev.slice(0, 7),
        kit: initialized,
        hubSource: {
          repository: TEST_REPO,
          branch: 'main',
          sourceRevision: `${privRev}+${upRev2}`,
          privateRevision: privRev,
          fetchedAt: initialized.fetchedAt,
          error: null,
          profiles: initialized.profiles,
          skills: ['paseo-eng'],
          enablePaseoTools: true,
          extends: sampleExtends,
          upstream: initialized.upstream,
        },
      };
    }
    return data;
  };

  let storeSnapshot: any = null;
  function StoreHarness() {
    storeSnapshot = useKitStore({
      rpc: (c, input) => (globalThis as any).__uiHook.rpc(c, input),
      enabled: true,
      sourceKey: `${TEST_REPO}|main|1`,
      isDraftActiveRef,
      publishInFlightRef,
      onHubSourceUpdated: (hs) => hubSources.push(hs),
      toast: { show: () => {}, error: () => {} },
      t: enTr.t,
    });
    return null;
  }

  render(StoreHarness);
  // Trigger initial bootstrap + wait
  for (const eff of effectCallbacks) eff();
  await new Promise((r) => setTimeout(r, 15));
  render(StoreHarness);

  assert.equal(storeSnapshot.kit.baseRevision, privRev, 'baseRevision stays private CAS token');
  assert.equal(storeSnapshot.effectiveRevision, `${privRev}+${upRev1}`);
  assert.deepEqual(storeSnapshot.profileOrigins, { architect: 'upstream' });
  assert.deepEqual(storeSnapshot.extends, sampleExtends);
  assert.equal(storeSnapshot.upstream?.revision, upRev1);
  assert.equal(storeSnapshot.disabledUpstreamProfiles.length, 1);
  assert.equal(storeSnapshot.disabledUpstreamSkills.length, 1);
  assert.equal(storeSnapshot.readOnlyCode, null);

  // While draft is active, upstream-only revision change (same baseRevision, new effectiveRevision) raises remoteUpdateNotice!
  isDraftActiveRef.current = true;
  await storeSnapshot.refreshKit({ forceRefresh: true });
  render(StoreHarness);
  assert.equal(storeSnapshot.remoteUpdateNotice?.revision, `${privRev}+${upRev2}`);

  // Applying remote update updates hubSource with composite sourceRevision
  storeSnapshot.applyRemoteUpdate();
  render(StoreHarness);
  assert.equal(hubSources.at(-1)?.sourceRevision, `${privRev}+${upRev2}`);
  assert.equal(hubSources.at(-1)?.privateRevision, privRev);

  // initKitRepo forwards explicit mode/locale/upstreamRepository/upstreamBranch options to hubKitInitRpc
  const okInit = await storeSnapshot.initKitRepo({
    mode: 'extends',
    locale: 'en',
    upstreamRepository: 'https://github.com/Scrates1/paseo-engineering.git',
    upstreamBranch: 'main',
  });
  assert.equal(okInit, true);
  assert.deepEqual(capturedInitInput, {
    mode: 'extends',
    locale: 'en',
    upstreamRepository: 'https://github.com/Scrates1/paseo-engineering.git',
    upstreamBranch: 'main',
  });

  rpcHandler = null;
  (globalThis as any).__uiHook.locale = 'zh-CN';
});

// =========================================================================
// 11. Phase 4B — Full Native Bilingual UI + Layered Inheritance UX Tests
// =========================================================================

function makeLayeredEnKit(overrides: Partial<any> = {}): any {
  const privRev = '1'.repeat(40);
  const upRev = '2'.repeat(40);
  return {
    repository: TEST_REPO,
    branch: 'main',
    baseRevision: privRev,
    effectiveRevision: `${privRev}+${upRev}`,
    fetchedAt: '2026-12-05T10:00:00Z',
    enablePaseoTools: true,
    extends: {
      repository: DEFAULT_UPSTREAM_REPOSITORY,
      branch: DEFAULT_UPSTREAM_BRANCH,
      locale: 'en',
    },
    upstream: {
      repository: DEFAULT_UPSTREAM_REPOSITORY,
      branch: DEFAULT_UPSTREAM_BRANCH,
      locale: 'en',
      revision: upRev,
      fetchedAt: '2026-12-05T10:00:00Z',
      stale: false,
      warningCode: null,
      warning: null,
    },
    profiles: [
      {
        id: 'upstream_arch',
        name: 'System Architect',
        provider: 'codex',
        model: 'gpt-5.4-mini',
        modeId: 'auto-review',
        thinkingOptionId: 'high',
        notes: 'Plans technical architecture.',
        origin: 'upstream',
      },
      {
        id: 'override_worker',
        name: 'Implementation Engineer',
        provider: 'codex',
        model: 'gpt-5.4-mini',
        modeId: 'full-access',
        thinkingOptionId: 'medium',
        notes: 'Customized locally.',
        origin: 'override',
      },
      {
        id: 'private_qa',
        name: 'Team QA Specialist',
        provider: 'antigravity',
        model: 'gemini-2.5-flash',
        modeId: 'full-access',
        notes: 'Private team role.',
        origin: 'private',
      },
    ],
    profileOrigins: {
      upstream_arch: 'upstream',
      override_worker: 'override',
      private_qa: 'private',
    },
    disabledUpstreamProfiles: [
      {
        id: 'hidden_reviewer',
        name: 'Hidden Reviewer',
        provider: 'codex',
        model: 'gpt-5.4-mini',
      },
    ],
    skills: [
      {
        name: 'upstream-eng',
        skillMd: '---\nname: upstream-eng\ndescription: Core engineering workflow\n---\n\n# Engineering\n',
        companionFiles: ['checklist.md'],
        sizeBytes: 82,
        origin: 'upstream',
      },
      {
        name: 'override-review',
        skillMd: '---\nname: override-review\ndescription: Team customized review\n---\n\n# Review\n',
        companionFiles: [],
        sizeBytes: 74,
        origin: 'override',
      },
      {
        name: 'private-release',
        skillMd: '---\nname: private-release\ndescription: Internal release checklist\n---\n\n# Release\n',
        companionFiles: [],
        sizeBytes: 76,
        origin: 'private',
      },
    ],
    disabledUpstreamSkills: [
      {
        name: 'hidden-triage',
        description: 'Hidden triage playbook',
        companionFiles: [],
      },
    ],
    writable: true,
    writableStatus: 'ready',
    fromCache: false,
    readOnlyReason: null,
    readOnlyCode: null,
    gitIdentityFallback: false,
    ...overrides,
  };
}

test('Phase 4B (i18n): Switching locale to "en" translates ALL client views with zero CJK leakage', () => {
  const prevLocale = (globalThis as any).__uiHook.locale;
  (globalThis as any).__uiHook.locale = 'en';
  try {
    const CJK_RE = /[\u4e00-\u9fff]/;
    const enKit = makeLayeredEnKit();
    const enHost = makeHostModel({
      serverId: 'srv_en',
      label: 'workstation-en',
      isSelf: true,
      online: true,
      roleStatuses: [
        {
          id: 'upstream_arch',
          name: 'System Architect',
          state: 'synced',
          expectedProvider: 'codex',
          expectedModel: 'gpt-5.4-mini',
          actualProvider: 'codex',
          actualModel: 'gpt-5.4-mini',
          installed: true,
          defaultAvailable: true,
        },
      ],
    });

    // 1. SidebarObserver
    states = [];
    expectedHookOrder = null;
    settingsState = {
      status: 'ready',
      values: PolicySchema.parse({ repository: TEST_REPO }),
      revision: 'rev_en_1',
      saving: false,
      saveError: null,
      save: async () => ({ ok: true }),
      reset: async () => ({ ok: true }),
      reload: async () => {},
    };
    let obsTree = render(SidebarObserver, { openPanel: () => {} });
    let obsTxt = textOf(obsTree);
    assert.match(obsTxt, /Shared Config/);
    assert.doesNotMatch(obsTxt, CJK_RE, `SidebarObserver leaked CJK in en: ${obsTxt}`);

    // 2. SettingsScreen
    states = [];
    expectedHookOrder = null;
    const screenTxt = textOf(render(SettingsScreen, {}));
    assert.match(screenTxt, /Config Repository \(Git\)/);
    assert.doesNotMatch(screenTxt, CJK_RE, `SettingsScreen leaked CJK in en: ${screenTxt}`);

    // 3. RolesView
    states = [];
    expectedHookOrder = null;
    const rolesTxt = textOf(
      render(RolesView, {
        ...useFleetTranslation(),
        kit: enKit,
        profiles: enKit.profiles,
        loading: false,
        revalidating: false,
        loadError: null,
        writable: true,
        isCheckingWritable: false,
        hubSupported: true,
        hostModels: [enHost],
        fleetCatalog: makeSampleFleetCatalog(),
        remoteUpdateNotice: null,
        reorder: {
          active: false,
          draftIds: [],
          dirty: false,
          busy: false,
          error: null,
          start: () => {},
          cancel: () => {},
          move: () => {},
          save: async () => {},
        },
        compact: false,
        colors: FALLBACK_COLORS,
        onOpenCreatePreset: () => {}, onOpenCreatePersonalAgent: () => {},
        onOpenEditRole: () => {},
        onDuplicateRole: () => {},
        onRetryLoad: () => {},
        onApplyRemoteUpdate: () => {},
        onDismissRemoteUpdate: () => {},
        onReloadKit: async () => true,
      }),
    );
    assert.match(rolesTxt, /Agent Roles/);
    assert.match(rolesTxt, /Inherited/);
    assert.match(rolesTxt, /Private Override/);
    assert.match(rolesTxt, /Private/);
    assert.doesNotMatch(rolesTxt, CJK_RE, `RolesView leaked CJK in en: ${rolesTxt}`);

    // 4. SkillsView
    states = [];
    expectedHookOrder = null;
    const skillsTxt = textOf(
      render(SkillsView, {
        ...useFleetTranslation(),
        kit: enKit,
        skills: enKit.skills,
        loading: false,
        revalidating: false,
        loadError: null,
        writable: true,
        isCheckingWritable: false,
        hubSupported: true,
        hostModels: [enHost],
        remoteUpdateNotice: null,
        compact: false,
        colors: FALLBACK_COLORS,
        onOpenCreateSkill: () => {},
        onOpenEditSkill: () => {},
        onRetryLoad: () => {},
        onApplyRemoteUpdate: () => {},
        onDismissRemoteUpdate: () => {},
        onReloadKit: async () => true,
      }),
    );
    assert.match(skillsTxt, /Shared Skills/);
    assert.match(skillsTxt, /Inherited/);
    assert.doesNotMatch(skillsTxt, CJK_RE, `SkillsView leaked CJK in en: ${skillsTxt}`);

    // 5. DevicesView
    states = [];
    expectedHookOrder = null;
    const devicesTxt = textOf(
      render(DevicesView, {
        ...useFleetTranslation(),
        hubSupported: true,
        hubLoaded: true,
        hubLoadError: null,
        hostModels: [enHost],
        visibleModels: [enHost],
        syncableTargetsCount: 1,
        batchPushUrgent: false,
        attentionCount: 0,
        syncedCount: 1,
        unconfirmedCount: 0,
        offlineOrExcludedCount: 0,
        filter: 'all',
        search: '',
        anyBusy: false,
        batchBusy: false,
        refreshing: false,
        policySaving: false,
        busyMap: {},
        lastHostNote: {},
        batchProgress: null,
        batchOutcome: null,
        retryableFailedIds: [],
        addHostOpen: false,
        addHostLabel: '',
        addHostConnection: '',
        addHostSaving: false,
        addHostError: null,
        hubAutoPush: true,
        compact: false,
        colors: FALLBACK_COLORS,
        onChangeFilter: () => {},
        onChangeSearch: () => {},
        onBatchPush: () => {},
        onDismissBatchOutcome: () => {},
        onOpenAddHost: () => {},
        onCloseAddHost: () => {},
        onChangeAddHostLabel: () => {},
        onChangeAddHostConnection: () => {},
        onSubmitAddHost: () => {},
        onCopyPairCommand: () => {},
        onRetryHubConnect: () => {},
        onOpenManage: () => {},
        onPushHost: () => {},
        onToggleExclude: () => {},
      }),
    );
    assert.match(devicesTxt, /Synced Devices/);
    assert.doesNotMatch(devicesTxt, CJK_RE, `DevicesView leaked CJK in en: ${devicesTxt}`);

    // 6. RoleEditBody
    states = [];
    expectedHookOrder = null;
    const roleEditTxt = textOf(
      render(RoleEditBody, {
        roleId: 'upstream_arch',
        kit: enKit,
        writable: true,
        isCheckingWritable: false,
        hostModels: [enHost],
        fleetCatalog: makeSampleFleetCatalog(),
        rpc: (c: any, inp: any) => (globalThis as any).__uiHook.rpc(c, inp),
        compact: false,
        colors: FALLBACK_COLORS,
        closeHandlerRef: { current: null },
        onClose: () => {},
        onPublishBusyChange: () => {},
        onGitPublished: () => {},
        onPushHost: async () => ({ ok: true, message: 'Synced' }),
        onClearHostRoleOverride: () => {},
        onReloadKit: async () => true,
        toast: { show: () => {}, error: () => {} },
      }),
    );
    assert.match(roleEditTxt, /Convert to Private Override/);
    assert.match(roleEditTxt, /Hide Upstream Item/);
    assert.doesNotMatch(roleEditTxt, CJK_RE, `RoleEditBody leaked CJK in en: ${roleEditTxt}`);

    // 7. SkillEditorBody
    states = [];
    expectedHookOrder = null;
    const skillEditTxt = textOf(
      render(SkillEditorBody, {
        originalName: 'upstream-eng',
        kit: enKit,
        skills: enKit.skills,
        writable: true,
        isCheckingWritable: false,
        hostModels: [enHost],
        rpc: (c: any, inp: any) => (globalThis as any).__uiHook.rpc(c, inp),
        compact: false,
        colors: FALLBACK_COLORS,
        closeHandlerRef: { current: null },
        onClose: () => {},
        onPublishBusyChange: () => {},
        onGitPublished: () => {},
        onPushHost: async () => ({ ok: true, message: 'Synced' }),
        onReloadKit: async () => true,
        toast: { show: () => {}, error: () => {} },
      }),
    );
    assert.match(skillEditTxt, /Edit as Private Override/);
    assert.match(skillEditTxt, /Hide Upstream Item/);
    assert.doesNotMatch(skillEditTxt, CJK_RE, `SkillEditorBody leaked CJK in en: ${skillEditTxt}`);

    // 8. DeviceManageBody
    states = [];
    expectedHookOrder = null;
    const devManageTxt = textOf(
      render(DeviceManageBody, {
        initialTab: 'models',
        model: enHost,
        kitSkills: enKit.skills,
        expectedMcpEnabled: true,
        policy: PolicySchema.parse({ repository: TEST_REPO }),
        policySaving: false,
        busyThis: false,
        batchBusy: false,
        note: null,
        hostOverrides: {},
        anchorPrompt: null,
        closeHandlerRef: { current: null },
        compact: false,
        colors: FALLBACK_COLORS,
        onClose: () => {},
        onPush: () => {},
        onInspect: () => {},
        onToggleHubPush: () => {},
        onToggleExclude: () => {},
        onRemoveHubHost: () => {},
        onSetRoleOverride: () => {},
        onStageRestoreRoleDefault: () => {},
        onClearRoleOverride: () => {},
        onApplyModelOverrides: () => {},
        onDiscardModelOverrides: () => {},
        onConfirmAnchor: () => {},
        onCancelAnchor: () => {},
        toast: { show: () => {}, error: () => {} },
      }),
    );
    assert.match(devManageTxt, /Role Models \(1\)/);
    assert.match(devManageTxt, /System Architect/);
    assert.doesNotMatch(devManageTxt, CJK_RE, `DeviceManageBody leaked CJK in en: ${devManageTxt}`);

    // 9. SettingsView
    states = [];
    expectedHookOrder = null;
    const settingsViewTxt = textOf(
      render(SettingsView, {
        kit: enKit,
        loading: false,
        revalidating: false,
        loadError: null,
        writable: true,
        isCheckingWritable: false,
        hostModels: [enHost],
        hubSupported: true,
        rpc: (c: any, inp: any) => (globalThis as any).__uiHook.rpc(c, inp),
        compact: false,
        colors: FALLBACK_COLORS,
        onPublishBusyChange: () => {},
        onGitPublished: () => {},
        onPushHost: async () => ({ ok: true, message: 'Synced' }),
        onReloadKit: async () => true,
        onTestAndRefreshGit: () => {},
        toast: { show: () => {}, error: () => {} },
      }),
    );
    assert.match(settingsViewTxt, /Upstream Inheritance/);
    assert.match(settingsViewTxt, /Config Repository/);
    assert.doesNotMatch(settingsViewTxt, CJK_RE, `SettingsView leaked CJK in en: ${settingsViewTxt}`);
  } finally {
    (globalThis as any).__uiHook.locale = prevLocale;
  }
});

test('Phase 4B (Stage A & Trial): Welcome Setup Card suppresses empty lists, 1-click Try Paseo Engineering saves default upstream, and TRIAL_UPSTREAM_ONLY shows Connect Private Repo banner', async () => {
  const prevLocale = (globalThis as any).__uiHook.locale;
  (globalThis as any).__uiHook.locale = 'en';
  try {
    states = [];
    expectedHookOrder = null;
    let savedPolicyValues: any = null;
    settingsState = {
      status: 'ready',
      values: PolicySchema.parse({ repository: '' }),
      revision: 'rev_stage_a',
      saving: false,
      saveError: null,
      save: async (vals: any) => {
        savedPolicyValues = vals;
        return { ok: true };
      },
      reset: async () => ({ ok: true }),
      reload: async () => {},
    };

    const tree = render(Dashboard, {});
    const txt = textOf(tree);
    assert.match(txt, /Welcome to Paseo Fleet/);
    assert.match(txt, /Connect Private Repo/);
    assert.match(txt, /Try Paseo Engineering \(Read-Only\)/);
    // Empty roles list is suppressed during Stage A when no kit is loaded
    assert.doesNotMatch(txt, /No shared roles yet/);

    const tryBtn = collect(
      tree,
      (el) => el.type === 'Pressable' && el.props.accessibilityLabel === 'Start read-only trial with Paseo Engineering',
    )[0];
    assert.ok(tryBtn, 'expected 1-click Try Paseo Engineering button');
    tryBtn.props.onPress();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(savedPolicyValues?.repository, DEFAULT_UPSTREAM_REPOSITORY);
    assert.equal(savedPolicyValues?.branch, DEFAULT_UPSTREAM_BRANCH);

    // Direct Read-Only Trial banner on RolesView, SkillsView, and RoleEditBody
    let connectClicks = 0;
    const trialKit = makeLayeredEnKit({
      repository: DEFAULT_UPSTREAM_REPOSITORY,
      writable: false,
      readOnlyCode: 'TRIAL_UPSTREAM_ONLY',
      readOnlyReason: 'Direct read-only trial of upstream repository',
    });
    const hostA = makeHostModel({ serverId: 'srv_t', label: 'trial-host', online: true });

    states = [];
    expectedHookOrder = null;
    const rolesTrial = render(RolesView, {
      ...useFleetTranslation(),
      kit: trialKit,
      profiles: trialKit.profiles,
      loading: false,
      revalidating: false,
      loadError: null,
      writable: false,
      isCheckingWritable: false,
      hubSupported: true,
      hostModels: [hostA],
      fleetCatalog: makeSampleFleetCatalog(),
      remoteUpdateNotice: null,
      reorder: {
        active: false,
        draftIds: [],
        dirty: false,
        busy: false,
        error: null,
        start: () => {},
        cancel: () => {},
        move: () => {},
        save: async () => {},
      },
      compact: false,
      colors: FALLBACK_COLORS,
      onOpenCreatePreset: () => {}, onOpenCreatePersonalAgent: () => {},
      onOpenEditRole: () => {},
      onDuplicateRole: () => {},
      onConnectPrivateRepo: () => {
        connectClicks++;
      },
      onRetryLoad: () => {},
      onApplyRemoteUpdate: () => {},
      onDismissRemoteUpdate: () => {},
      onReloadKit: async () => true,
    });
    assert.match(textOf(rolesTrial), /Read-Only Trial/);
    const connectBtn = collect(
      rolesTrial,
      (el) => el.type === 'Pressable' && textOf(el).includes('Connect Private Repo'),
    )[0];
    assert.ok(connectBtn);
    connectBtn.props.onPress();
    assert.equal(connectClicks, 1);

    states = [];
    expectedHookOrder = null;
    const skillsTrial = render(SkillsView, {
      ...useFleetTranslation(),
      kit: trialKit,
      skills: trialKit.skills,
      loading: false,
      revalidating: false,
      loadError: null,
      writable: false,
      isCheckingWritable: false,
      hubSupported: true,
      hostModels: [hostA],
      remoteUpdateNotice: null,
      compact: false,
      colors: FALLBACK_COLORS,
      onOpenCreateSkill: () => {},
      onOpenEditSkill: () => {},
      onConnectPrivateRepo: () => {
        connectClicks++;
      },
      onRetryLoad: () => {},
      onApplyRemoteUpdate: () => {},
      onDismissRemoteUpdate: () => {},
      onReloadKit: async () => true,
    });
    assert.match(textOf(skillsTrial), /Read-Only Trial/);

    states = [];
    expectedHookOrder = null;
    const roleEditTrial = render(RoleEditBody, {
      roleId: 'upstream_arch',
      kit: trialKit,
      writable: false,
      isCheckingWritable: false,
      hostModels: [hostA],
      fleetCatalog: makeSampleFleetCatalog(),
      rpc: (c: any, inp: any) => (globalThis as any).__uiHook.rpc(c, inp),
      compact: false,
      colors: FALLBACK_COLORS,
      closeHandlerRef: { current: null },
      onClose: () => {},
      onConnectPrivateRepo: () => {
        connectClicks++;
      },
      onPublishBusyChange: () => {},
      onGitPublished: () => {},
      onPushHost: async () => ({ ok: true, message: 'Synced' }),
      onClearHostRoleOverride: () => {},
      onReloadKit: async () => true,
      toast: { show: () => {}, error: () => {} },
    });
    const roleEditTrialTxt = textOf(roleEditTrial);
    assert.match(roleEditTrialTxt, /Read-Only Trial/);
    // Right-hand Running On Devices host controls remain present in read-only trial mode
    assert.match(roleEditTrialTxt, /Running On Devices/);
  } finally {
    (globalThis as any).__uiHook.locale = prevLocale;
  }
});

test('Phase 4B (Stage B KitInitCard): 3 presets default to paseo_engineering and offline fallback offers Minimal Standalone, Mirror URL, and Retry', async () => {
  const prevLocale = (globalThis as any).__uiHook.locale;
  (globalThis as any).__uiHook.locale = 'en';
  try {
    states = [];
    expectedHookOrder = null;
    const initCalls: any[] = [];
    let currentInitError: string | null = null;
    let currentInitErrorCode: any = null;

    function InitHarness() {
      const draft = useKitInitDraft('en');
      return KitInitCard({
        ...useFleetTranslation(),
        initKind: 'empty_repo',
        initBusy: false,
        initError: currentInitError,
        initErrorCode: currentInitErrorCode,
        draft,
        compact: false,
        colors: FALLBACK_COLORS,
        onInitRepo: async (opts) => {
          initCalls.push(opts);
          return true;
        },
      });
    }

    let tree = render(InitHarness, {});
    const txt = textOf(tree);
    assert.match(txt, /Inherit from Paseo Engineering \(Recommended\)/);
    assert.match(txt, /Minimal Standalone \(Offline \/ Intranet\)/);
    assert.match(txt, /Custom Upstream Repository/);

    // Default submit initializes paseo_engineering extends
    const primaryBtn = collect(
      tree,
      (el) => el.type === 'Pressable' && el.props.accessibilityLabel === 'Initialize config repository',
    )[0];
    assert.ok(primaryBtn);
    primaryBtn.props.onPress();
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(initCalls[0], {
      mode: 'extends',
      locale: 'en',
    });

    // Private-repo errors (AUTH_FAILED / PROTECTED_BRANCH / NETWORK_ERROR) MUST NOT falsely blame upstream!
    for (const privCode of ['AUTH_FAILED', 'PROTECTED_BRANCH', 'NETWORK_ERROR'] as const) {
      currentInitError = `Private repo failure (${privCode})`;
      currentInitErrorCode = privCode;
      tree = render(InitHarness, {});
      const privErrTxt = textOf(tree);
      assert.match(privErrTxt, new RegExp(privCode));
      assert.doesNotMatch(
        privErrTxt,
        /Could not reach upstream repository|Initialize Minimal Standalone|Use Internal Mirror URL/,
        `${privCode} must not blame upstream`,
      );
    }

    // UPSTREAM_UNREACHABLE error shows 3 actionable fallbacks
    currentInitError = 'fatal: unable to access upstream repository (network unreachable)';
    currentInitErrorCode = 'UPSTREAM_UNREACHABLE';
    tree = render(InitHarness, {});
    const errTxt = textOf(tree);
    assert.match(errTxt, /Initialize Minimal Standalone/);
    assert.match(errTxt, /Use Internal Mirror URL/);
    assert.match(errTxt, /Retry/);

    // Clicking "Initialize Minimal Standalone" falls back immediately to minimal mode
    const fallbackMinimalBtn = collect(
      tree,
      (el) => el.type === 'Pressable' && textOf(el).trim() === 'Initialize Minimal Standalone',
    )[0];
    assert.ok(fallbackMinimalBtn);
    fallbackMinimalBtn.props.onPress();
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(initCalls[1], { mode: 'minimal', locale: 'en' });

    // Clicking "Use Internal Mirror URL" switches preset to custom and reveals URL input
    const mirrorBtn = collect(
      tree,
      (el) => el.type === 'Pressable' && textOf(el).trim() === 'Use Internal Mirror URL',
    )[0];
    assert.ok(mirrorBtn);
    mirrorBtn.props.onPress();
    tree = render(InitHarness, {});
    const urlInput = collect(
      tree,
      (el) => el.type === 'TextInput' && /paseo-kit/.test(el.props.placeholder ?? ''),
    )[0];
    assert.ok(urlInput, 'expected custom upstream URL input after mirror fallback');
    urlInput.props.onChangeText('https://mirror.example.invalid/team/paseo-upstream.git');
    tree = render(InitHarness, {});
    const customSubmit = collect(
      tree,
      (el) => el.type === 'Pressable' && el.props.accessibilityLabel === 'Initialize config repository',
    )[0];
    customSubmit.props.onPress();
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(initCalls[2], {
      mode: 'extends',
      locale: 'en',
      upstreamRepository: 'https://mirror.example.invalid/team/paseo-upstream.git',
      upstreamBranch: 'main',
    });
  } finally {
    (globalThis as any).__uiHook.locale = prevLocale;
  }
});

test('Phase 4B (Provenance & Hidden Upstream): Suppresses tags in standalone mode, shows collapsible hidden section in layered mode, and restores via delta publish without profiles', async () => {
  const prevLocale = (globalThis as any).__uiHook.locale;
  (globalThis as any).__uiHook.locale = 'en';
  try {
    // Standalone kit has NO provenance tags
    states = [];
    expectedHookOrder = null;
    const standaloneKit = makeSampleKit();
    const standaloneTxt = textOf(
      render(RolesView, {
        ...useFleetTranslation(),
        kit: standaloneKit,
        profiles: standaloneKit.profiles,
        loading: false,
        revalidating: false,
        loadError: null,
        writable: true,
        isCheckingWritable: false,
        hubSupported: true,
        hostModels: [],
        fleetCatalog: makeSampleFleetCatalog(),
        remoteUpdateNotice: null,
        reorder: {
          active: false,
          draftIds: [],
          dirty: false,
          busy: false,
          error: null,
          start: () => {},
          cancel: () => {},
          move: () => {},
          save: async () => {},
        },
        compact: false,
        colors: FALLBACK_COLORS,
        onOpenCreatePreset: () => {}, onOpenCreatePersonalAgent: () => {},
        onOpenEditRole: () => {},
        onDuplicateRole: () => {},
        onRetryLoad: () => {},
        onApplyRemoteUpdate: () => {},
        onDismissRemoteUpdate: () => {},
        onReloadKit: async () => true,
      }),
    );
    assert.doesNotMatch(standaloneTxt, /\bInherited\b/);
    assert.doesNotMatch(standaloneTxt, /\bPrivate Override\b/);

    // Layered kit with real useHiddenUpstreamController
    states = [];
    expectedHookOrder = null;
    const layeredKit = makeLayeredEnKit();
    const publishPayloads: any[] = [];
    rpcHandler = (name, data) => {
      if (name === 'paseoshared.hub.kit.publish') {
        publishPayloads.push(data);
        return {
          ok: true,
          unchanged: false,
          previousRevision: layeredKit.baseRevision,
          newRevision: '5'.repeat(40),
          commitShortSha: '5555555',
          kit: { ...layeredKit, baseRevision: '5'.repeat(40), disabledUpstreamProfiles: [] },
          hubSource: {
            repository: layeredKit.repository,
            branch: layeredKit.branch,
            sourceRevision: `${'5'.repeat(40)}+${'2'.repeat(40)}`,
            fetchedAt: '2026-12-05T10:10:00Z',
            error: null,
            profiles: layeredKit.profiles,
            skills: layeredKit.skills.map((s: any) => s.name),
            enablePaseoTools: true,
          },
        };
      }
      return data;
    };

    function RolesHiddenHarness() {
      const hiddenRestore = useHiddenUpstreamController({
        onRequestLatest: unexpectedWorkflowConflict,
        kit: layeredKit,
        writable: true,
        hostModels: [],
        rpc: (c, inp) => (globalThis as any).__uiHook.rpc(c, inp),
        onGitPublished: () => {},
        onPushHost: async () => ({ ok: true, message: 'Synced' }),
        onPublishBusyChange: () => {},
        toast: { show: () => {}, error: () => {} },
        t: createStaticTranslator('en'),
      });
      return RolesView({
        ...useFleetTranslation(),
        kit: layeredKit,
        profiles: layeredKit.profiles,
        loading: false,
        revalidating: false,
        loadError: null,
        writable: true,
        isCheckingWritable: false,
        hubSupported: true,
        hostModels: [],
        fleetCatalog: makeSampleFleetCatalog(),
        remoteUpdateNotice: null,
        reorder: {
          active: false,
          draftIds: [],
          dirty: false,
          busy: false,
          error: null,
          start: () => {},
          cancel: () => {},
          move: () => {},
          save: async () => {},
        },
        hiddenRestore,
        syncableTargetsCount: 0,
        compact: false,
        colors: FALLBACK_COLORS,
        onOpenCreatePreset: () => {}, onOpenCreatePersonalAgent: () => {},
        onOpenEditRole: () => {},
        onDuplicateRole: () => {},
        onRetryLoad: () => {},
        onApplyRemoteUpdate: () => {},
        onDismissRemoteUpdate: () => {},
        onReloadKit: async () => true,
      });
    }

    let tree = render(RolesHiddenHarness, {});
    const toggleBtn = collect(
      tree,
      (el) => el.type === 'Pressable' && textOf(el).includes('Hidden Upstream Roles'),
    )[0];
    assert.match(textOf(tree), /Hidden Upstream Roles \(1\)/);
    assert.doesNotMatch(textOf(tree), /Hidden Reviewer/);

    // Expand collapsed section
    toggleBtn.props.onPress();
    tree = render(RolesHiddenHarness, {});
    assert.match(textOf(tree), /Hidden Reviewer/);
    assert.match(textOf(tree), /Hidden/);

    // Click Restore -> inline confirm -> confirm restore
    const restoreBtn = collect(
      tree,
      (el) => el.type === 'Pressable' && textOf(el).trim() === 'Restore',
    )[0];
    assert.ok(restoreBtn);
    restoreBtn.props.onPress();
    tree = render(RolesHiddenHarness, {});
    const confirmRestoreBtn = collect(
      tree,
      (el) => el.type === 'Pressable' && textOf(el).trim() === 'Restore',
    )[0];
    assert.ok(confirmRestoreBtn);
    confirmRestoreBtn.props.onPress();
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(publishPayloads.length, 1);
    assert.equal(publishPayloads[0].profiles, undefined, 'restore must omit full profiles');
    assert.deepEqual(publishPayloads[0].disabledUpstreamProfiles, []);
  } finally {
    rpcHandler = null;
    (globalThis as any).__uiHook.locale = prevLocale;
  }
});

test('Phase 4B (RoleEditBody CoW): Discard Shared Changes preserves Runs On edits, host-only edits never detach upstream, and Reset/Hide send delta payloads', async () => {
  const prevLocale = (globalThis as any).__uiHook.locale;
  (globalThis as any).__uiHook.locale = 'en';
  try {
    const layeredKit = makeLayeredEnKit();
    const hostA = makeHostModel({
      serverId: 'srv_cow',
      label: 'mac-dev',
      online: true,
      catalog: {
        codex: [{ id: 'gpt-5.4-mini', label: 'GPT-5.4 Mini', thinkingOptions: [{ id: 'high', label: 'High' }] }],
        antigravity: [{ id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', thinkingOptions: [] }],
      },
      providers: [
        { id: 'codex', label: 'Codex', available: true, defaultModeId: 'auto-review', modes: [{ id: 'auto-review', label: 'Auto-review' }] },
        { id: 'antigravity', label: 'Antigravity', available: true, defaultModeId: 'full-access', modes: [{ id: 'full-access', label: 'Full access' }] },
      ],
      roleStatuses: [
        {
          id: 'upstream_arch',
          name: 'System Architect',
          state: 'synced',
          expectedProvider: 'codex',
          expectedModel: 'gpt-5.4-mini',
          actualProvider: 'codex',
          actualModel: 'gpt-5.4-mini',
          installed: true,
          defaultAvailable: true,
        },
      ],
    });

    const payloads: any[] = [];
    const pushedHosts: any[] = [];
    let closedCount = 0;
    rpcHandler = (name, data) => {
      if (name === 'paseoshared.hub.kit.publish') {
        payloads.push(data);
        return {
          ok: true,
          unchanged: false,
          previousRevision: layeredKit.baseRevision,
          newRevision: '7'.repeat(40),
          commitShortSha: '7777777',
          kit: { ...layeredKit, baseRevision: '7'.repeat(40) },
          hubSource: {
            repository: layeredKit.repository,
            branch: layeredKit.branch,
            sourceRevision: `${'7'.repeat(40)}+${'2'.repeat(40)}`,
            fetchedAt: '2026-12-05T10:15:00Z',
            error: null,
            profiles: layeredKit.profiles,
            skills: layeredKit.skills.map((s: any) => s.name),
            enablePaseoTools: true,
          },
        };
      }
      return data;
    };

    const makeRoleProps = (roleId: string) => ({
      roleId,
      kit: layeredKit,
      writable: true,
      isCheckingWritable: false,
      hostModels: [hostA],
      fleetCatalog: makeSampleFleetCatalog(),
      rpc: (c: any, inp: any) => (globalThis as any).__uiHook.rpc(c, inp),
      compact: false,
      colors: FALLBACK_COLORS,
      closeHandlerRef: { current: null },
      onClose: () => {
        closedCount++;
      },
      onPublishBusyChange: () => {},
      onGitPublished: () => {},
      onPushHost: async (sid: string, opts?: any) => {
        pushedHosts.push({ sid, opts });
        return { ok: true, message: 'Applied' };
      },
      onClearHostRoleOverride: () => {},
      onReloadKit: async () => true,
      toast: { show: () => {}, error: () => {} },
    });

    // 1. Inherited role: edit BOTH shared name AND Runs On host override, then Discard Shared Changes
    states = [];
    expectedHookOrder = null;
    let tree = render(RoleEditBody, makeRoleProps('upstream_arch'));
    assert.match(textOf(tree), /Convert to Private Override/);

    // Expand host row and switch to Custom for This Device
    const hostToggle = collect(
      tree,
      (el) => el.type === 'Pressable' && el.props.accessibilityLabel === 'Expand device mac-dev configuration',
    )[0];
    hostToggle.props.onPress();
    tree = render(RoleEditBody, makeRoleProps('upstream_arch'));
    const customModeBtn = collect(
      tree,
      (el) => el.type === 'Pressable' && textOf(el).trim() === 'Configure Separately for This Device',
    )[0];
    customModeBtn.props.onPress();
    tree = render(RoleEditBody, makeRoleProps('upstream_arch'));
    // Change host model to antigravity/gemini-2.5-flash
    const hostModelForm = collect(tree, (el) => el.type === ModelConfigForm && el.props.fieldPrefix !== 'Default')[0];
    assert.ok(hostModelForm);
    hostModelForm.props.onChange({
      provider: 'antigravity',
      model: 'gemini-2.5-flash',
      modeId: 'full-access',
      thinkingOptionId: '',
    });
    // Also edit shared name -> upgrades banner to Will save as Private Override
    const nameInput = collect(tree, (el) => el.type === 'TextInput' && el.props.value === 'System Architect')[0];
    nameInput.props.onChangeText('System Architect Custom');
    tree = render(RoleEditBody, makeRoleProps('upstream_arch'));
    assert.match(textOf(tree), /Will save as Private Override/);

    // Discard Shared Changes -> shared name reverts, Runs On host edit stays dirty!
    const discardSharedBtn = collect(
      tree,
      (el) => el.type === 'Pressable' && textOf(el).trim() === 'Discard Shared Changes',
    )[0];
    discardSharedBtn.props.onPress();
    tree = render(RoleEditBody, makeRoleProps('upstream_arch'));
    assert.match(textOf(tree), /Apply to 1 Device/);
    // Clicking Apply to 1 Device pushes host override with ZERO Git commit!
    const applyHostBtn = collect(
      tree,
      (el) => el.type === 'Pressable' && el.props.accessibilityLabel === 'Save and sync role',
    )[0];
    applyHostBtn.props.onPress();
    for (let i = 0; i < 40 && closedCount < 1; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(payloads.length, 0, 'Runs On host-only override must never trigger Git commit or detach upstream');
    assert.equal(pushedHosts.length, 1);
    assert.equal(closedCount, 1);

    // 2. Hide Upstream Item sends delta disabledUpstreamProfiles without profiles
    states = [];
    expectedHookOrder = null;
    tree = render(RoleEditBody, makeRoleProps('upstream_arch'));
    const hideBtn = collect(
      tree,
      (el) => el.type === 'Pressable' && el.props.accessibilityLabel === 'Hide Upstream Item upstream_arch',
    )[0];
    assert.ok(hideBtn, 'expected Hide Upstream Item button');
    hideBtn.props.onPress();
    tree = render(RoleEditBody, makeRoleProps('upstream_arch'));
    const confirmHideBtn = collect(
      tree,
      (el) => el.type === 'Pressable' && textOf(el).trim() === 'Hide in Repo Only',
    )[0];
    confirmHideBtn.props.onPress();
    for (let i = 0; i < 40 && payloads.length < 1; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(payloads.length, 1);
    assert.equal(payloads[0].profiles, undefined);
    assert.deepEqual(payloads[0].disabledUpstreamProfiles, ['hidden_reviewer', 'upstream_arch']);

    // 3. Overridden role: Reset to Upstream sends delta resetProfiles without profiles
    states = [];
    expectedHookOrder = null;
    tree = render(RoleEditBody, makeRoleProps('override_worker'));
    const resetBtn = collect(
      tree,
      (el) => el.type === 'Pressable' && textOf(el).trim() === 'Reset to Upstream',
    )[0];
    assert.ok(resetBtn);
    resetBtn.props.onPress();
    tree = render(RoleEditBody, makeRoleProps('override_worker'));
    const confirmResetBtn = collect(
      tree,
      (el) => el.type === 'Pressable' && textOf(el).trim() === 'Reset in Repo Only',
    )[0];
    confirmResetBtn.props.onPress();
    for (let i = 0; i < 40 && payloads.length < 2; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(payloads.length, 2);
    assert.equal(payloads[1].profiles, undefined);
    assert.deepEqual(payloads[1].resetProfiles, ['override_worker']);
  } finally {
    rpcHandler = null;
    (globalThis as any).__uiHook.locale = prevLocale;
  }
});

test('Phase 4B (SkillEditorBody CoW): Inherited skill defaults to preview, Edit as Private Override / Reset / Hide all omit profiles', async () => {
  const prevLocale = (globalThis as any).__uiHook.locale;
  (globalThis as any).__uiHook.locale = 'en';
  try {
    const layeredKit = makeLayeredEnKit();
    const payloads: any[] = [];
    rpcHandler = (name, data) => {
      if (name === 'paseoshared.hub.kit.publish') {
        payloads.push(data);
        return {
          ok: true,
          unchanged: false,
          previousRevision: layeredKit.baseRevision,
          newRevision: '8'.repeat(40),
          commitShortSha: '8888888',
          kit: { ...layeredKit, baseRevision: '8'.repeat(40) },
          hubSource: {
            repository: layeredKit.repository,
            branch: layeredKit.branch,
            sourceRevision: `${'8'.repeat(40)}+${'2'.repeat(40)}`,
            fetchedAt: '2026-12-05T10:20:00Z',
            error: null,
            profiles: layeredKit.profiles,
            skills: layeredKit.skills.map((s: any) => s.name),
            enablePaseoTools: true,
          },
        };
      }
      return data;
    };

    const makeSkillProps = (originalName: string) => ({
      originalName,
      kit: layeredKit,
      skills: layeredKit.skills,
      writable: true,
      isCheckingWritable: false,
      hostModels: [],
      rpc: (c: any, inp: any) => (globalThis as any).__uiHook.rpc(c, inp),
      compact: false,
      colors: FALLBACK_COLORS,
      closeHandlerRef: { current: null },
      onClose: () => {},
      onPublishBusyChange: () => {},
      onGitPublished: () => {},
      onPushHost: async () => ({ ok: true, message: 'Synced' }),
      onReloadKit: async () => true,
      toast: { show: () => {}, error: () => {} },
    });

    // 1. Inherited skill opens in preview mode by default
    states = [];
    expectedHookOrder = null;
    let tree = render(SkillEditorBody, makeSkillProps('upstream-eng'));
    const previewTab = collect(
      tree,
      (el) => el.type === 'Pressable' && el.props.accessibilityRole === 'tab' && textOf(el).trim() === 'Preview',
    )[0];
    assert.equal(previewTab?.props.accessibilityState?.selected, true, 'inherited skill must open in preview mode');
    assert.match(textOf(tree), /Edit as Private Override/);

    // Click Edit as Private Override -> switches to split mode and reveals Markdown editor
    const editOverrideBtn = collect(
      tree,
      (el) => el.type === 'Pressable' && textOf(el).trim() === 'Edit as Private Override',
    )[0];
    editOverrideBtn.props.onPress();
    tree = render(SkillEditorBody, makeSkillProps('upstream-eng'));
    const mdInput = collect(tree, (el) => el.type === 'TextInput' && el.props.multiline === true)[0];
    assert.ok(mdInput, 'expected Markdown TextInput after clicking Edit as Private Override');
    mdInput.props.onChangeText('---\nname: upstream-eng\ndescription: Customized\n---\n\n# Custom\n');
    tree = render(SkillEditorBody, makeSkillProps('upstream-eng'));
    assert.match(textOf(tree), /Will save as Private Override/);
    const saveBtn = collect(
      tree,
      (el) => el.type === 'Pressable' && el.props.accessibilityLabel === 'Save and sync skill',
    )[0];
    saveBtn.props.onPress();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(payloads.length, 1);
    assert.equal(payloads[0].profiles, undefined, 'skill override must omit profiles');
    assert.equal(payloads[0].upsertedSkills?.[0]?.name, 'upstream-eng');

    // 2. Overridden skill Reset to Upstream -> sends resetSkills and omits profiles
    states = [];
    expectedHookOrder = null;
    tree = render(SkillEditorBody, makeSkillProps('override-review'));
    const resetBtn = collect(
      tree,
      (el) => el.type === 'Pressable' && textOf(el).trim() === 'Reset to Upstream',
    )[0];
    resetBtn.props.onPress();
    tree = render(SkillEditorBody, makeSkillProps('override-review'));
    const confirmReset = collect(
      tree,
      (el) => el.type === 'Pressable' && textOf(el).trim() === 'Reset to Upstream',
    ).at(-1);
    confirmReset.props.onPress();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(payloads.length, 2);
    assert.equal(payloads[1].profiles, undefined);
    assert.deepEqual(payloads[1].resetSkills, ['override-review']);
  } finally {
    rpcHandler = null;
    (globalThis as any).__uiHook.locale = prevLocale;
  }
});

test('Phase 4B (SettingsView Upstream Card + DeviceManageBody Suggested Models): Upstream language/disconnect/connect omit profiles, drop guard works, and 1-click Apply Suggested Models stages overrides', async () => {
  const prevLocale = (globalThis as any).__uiHook.locale;
  (globalThis as any).__uiHook.locale = 'en';
  try {
    const payloads: any[] = [];
    rpcHandler = (name, data) => {
      if (name === 'paseoshared.hub.kit.publish') {
        payloads.push(data);
        return {
          ok: true,
          unchanged: false,
          previousRevision: data.baseRevision,
          newRevision: '9'.repeat(40),
          commitShortSha: '9999999',
          kit: makeLayeredEnKit({ baseRevision: '9'.repeat(40) }),
          hubSource: {
            repository: TEST_REPO,
            branch: 'main',
            sourceRevision: `${'9'.repeat(40)}+${'2'.repeat(40)}`,
            fetchedAt: '2026-12-05T10:25:00Z',
            error: null,
            profiles: [],
            skills: [],
            enablePaseoTools: true,
          },
        };
      }
      return data;
    };

    settingsState = {
      status: 'ready',
      values: PolicySchema.parse({ repository: TEST_REPO }),
      revision: 'rev_up_1',
      saving: false,
      saveError: null,
      save: async () => ({ ok: true }),
      reset: async () => ({ ok: true }),
      reload: async () => {},
    };

    // 1. Connected upstream with 0 private/override roles -> Disconnect & Drop MUST be disabled!
    const upstreamOnlyKit = makeLayeredEnKit({
      profiles: [
        { id: 'upstream_arch', name: 'System Architect', provider: 'codex', model: 'gpt-5.4-mini', origin: 'upstream' },
      ],
      profileOrigins: { upstream_arch: 'upstream' },
      upstream: {
        repository: DEFAULT_UPSTREAM_REPOSITORY,
        branch: DEFAULT_UPSTREAM_BRANCH,
        locale: 'en',
        revision: '2'.repeat(40),
        stale: true,
        warningCode: 'UPSTREAM_FETCH_FAILED_USING_CACHE',
        warning: 'Using cached upstream',
      },
    });
    let upstreamDirtyVal = false;
    const settingsProps = {
      kit: upstreamOnlyKit,
      loading: false,
      revalidating: false,
      loadError: null,
      writable: true,
      isCheckingWritable: false,
      hostModels: [],
      hubSupported: true,
      rpc: (c: any, inp: any) => (globalThis as any).__uiHook.rpc(c, inp),
      compact: false,
      colors: FALLBACK_COLORS,
      onMcpDirtyChange: () => {},
      onUpstreamDirtyChange: (d: boolean) => {
        upstreamDirtyVal = d;
      },
      onPublishBusyChange: () => {},
      onGitPublished: () => {},
      onPushHost: async () => ({ ok: true, message: 'Synced' }),
      onReloadKit: async () => true,
      onTestAndRefreshGit: () => {},
      toast: { show: () => {}, error: () => {} },
    };

    states = [];
    expectedHookOrder = null;
    let tree = render(SettingsView, settingsProps);
    assert.match(textOf(tree), /Cached · Offline/);
    assert.match(textOf(tree), /using the cached upstream snapshot/);
    assert.match(textOf(tree), /Retry Fetch/);
    assert.match(textOf(tree), /github\.com\/Scrates1\/paseo-engineering/);

    // Switch Upstream Language to Simplified Chinese (zh-CN) -> triggers upstreamDirty
    const zhLangBtn = collect(tree, (el) => el.type === 'Pressable' && textOf(el).trim() === 'Simplified Chinese (zh-CN)')[0];
    assert.ok(zhLangBtn);
    zhLangBtn.props.onPress();
    tree = render(SettingsView, settingsProps);
    for (const eff of effectCallbacks) eff();
    assert.equal(upstreamDirtyVal, true);

    // Open Disconnect Upstream confirmation -> verify Keep vs Drop (Drop must be disabled!)
    const disconnectBtn = collect(
      tree,
      (el) => el.type === 'Pressable' && textOf(el).trim() === 'Disconnect Upstream',
    )[0];
    disconnectBtn.props.onPress();
    tree = render(SettingsView, settingsProps);
    const keepBtn = collect(
      tree,
      (el) => el.type === 'Pressable' && textOf(el).trim() === 'Keep & Copy All to Private Repo',
    )[0];
    const dropBtn = collect(
      tree,
      (el) => el.type === 'Pressable' && textOf(el).trim() === 'Disconnect & Drop Inherited Items',
    )[0];
    assert.equal(keepBtn?.props.disabled, false);
    assert.equal(dropBtn?.props.disabled, true, 'Drop must be disabled when private+override roles < 1');

    keepBtn.props.onPress();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(payloads.length, 1);
    assert.equal(payloads[0].profiles, undefined, 'disconnect must omit profiles');
    assert.equal(payloads[0].extends, null);
    assert.equal(payloads[0].materializeOnDisconnect, true);

    // 2. Standalone kit -> Connect Paseo Engineering 1-click button
    const standaloneProps = {
      ...settingsProps,
      kit: makeSampleKit(),
    };
    states = [];
    expectedHookOrder = null;
    tree = render(SettingsView, standaloneProps);
    const connectPeBtn = collect(
      tree,
      (el) => el.type === 'Pressable' && textOf(el).trim() === 'Connect Paseo Engineering',
    )[0];
    assert.ok(connectPeBtn);
    connectPeBtn.props.onPress();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(payloads.length, 2);
    assert.equal(payloads[1].profiles, undefined);
    assert.deepEqual(payloads[1].extends, {
      repository: DEFAULT_UPSTREAM_REPOSITORY,
      branch: DEFAULT_UPSTREAM_BRANCH,
      locale: 'en',
    });

    // 3. DeviceManageBody 1-click Apply Suggested Models
    states = [];
    expectedHookOrder = null;
    const stagedOverrides: Record<string, any> = {};
    const blockedModel = makeHostModel({
      serverId: 'srv_sug',
      label: 'win-suggested',
      online: true,
      catalog: {
        antigravity: [{ id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', thinkingOptions: [] }],
      },
      providers: [
        { id: 'antigravity', label: 'Antigravity', available: true, defaultModeId: 'full-access', modes: [{ id: 'full-access', label: 'Full access' }] },
      ],
      roleStatuses: [
        {
          id: 'upstream_arch',
          name: 'System Architect',
          state: 'blocked',
          expectedProvider: 'codex',
          expectedModel: 'gpt-5.4-mini',
          installed: false,
          defaultAvailable: false,
          suggestedMatch: { provider: 'antigravity', model: 'gemini-2.5-flash' },
          blocker: {
            code: 'MODEL_OVERRIDE_REQUIRED',
            profileId: 'upstream_arch',
            profileName: 'System Architect',
            provider: 'codex',
            candidates: [],
          },
        },
      ],
    });

    tree = render(DeviceManageBody, {
      initialTab: 'models',
      model: blockedModel,
      kitSkills: makeLayeredEnKit().skills,
      expectedMcpEnabled: true,
      policy: PolicySchema.parse({ repository: TEST_REPO }),
      policySaving: false,
      busyThis: false,
      batchBusy: false,
      note: null,
      hostOverrides: stagedOverrides,
      anchorPrompt: null,
      closeHandlerRef: { current: null },
      compact: false,
      colors: FALLBACK_COLORS,
      onClose: () => {},
      onPush: () => {},
      onInspect: () => {},
      onToggleHubPush: () => {},
      onToggleExclude: () => {},
      onRemoveHubHost: () => {},
      onSetRoleOverride: (profileId: string, patch: any) => {
        stagedOverrides[profileId] = patch;
      },
      onStageRestoreRoleDefault: () => {},
      onClearRoleOverride: () => {},
      onApplyModelOverrides: () => {},
      onDiscardModelOverrides: () => {},
      onConfirmAnchor: () => {},
      onCancelAnchor: () => {},
      toast: { show: () => {}, error: () => {} },
    });
    const applySugBtn = collect(
      tree,
      (el) => el.type === 'Pressable' && textOf(el).trim() === 'Apply Suggested Models',
    )[0];
    assert.ok(applySugBtn, 'expected 1-click Apply Suggested Models button');
    applySugBtn.props.onPress();
    assert.equal(stagedOverrides.upstream_arch?.provider, 'antigravity');
    assert.equal(stagedOverrides.upstream_arch?.model, 'gemini-2.5-flash');
  } finally {
    rpcHandler = null;
    (globalThis as any).__uiHook.locale = prevLocale;
  }
});

// =========================================================================
// 7. Adversarial QA Regressions: Suspect #1 (Freeze/Convert without edits),
//    Suspect #3 (English-Mode Error Localization & Zero CJK),
//    Suspect #4 (Edge Cases, Dirty Guards & Full-Lifecycle Hook Invariance)
// =========================================================================

test('QA Suspect #1 (UI + real publishHubKit): Convert to Private Override (RoleEditBody) and Freeze as Private Override (SkillEditorBody) without editing fields commit real overrides and preserve companions', async () => {
  const prevLocale = (globalThis as any).__uiHook.locale;
  (globalThis as any).__uiHook.locale = 'en';
  const work = mkdtempSync(join(tmpdir(), 'paseo-ui-freeze-'));
  const cacheDir = join(work, 'cache');
  const upstreamBare = join(work, 'upstream.git');
  const privateBare = join(work, 'private.git');
  const seedUp = join(work, 'seed-up');
  const seedPriv = join(work, 'seed-priv');
  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'QA Bot',
    GIT_AUTHOR_EMAIL: 'qa@example.invalid',
    GIT_COMMITTER_NAME: 'QA Bot',
    GIT_COMMITTER_EMAIL: 'qa@example.invalid',
  };
  const runGit = (args: string[], cwd: string) =>
    execFileSync('git', args, { cwd, env: gitEnv, stdio: 'pipe', encoding: 'utf8' }).trim();

  try {
    mkdirSync(upstreamBare, { recursive: true });
    mkdirSync(privateBare, { recursive: true });
    mkdirSync(seedUp, { recursive: true });
    mkdirSync(seedPriv, { recursive: true });
    runGit(['init', '--bare', '--initial-branch=main'], upstreamBare);
    runGit(['init', '--bare', '--initial-branch=main'], privateBare);

    // Seed upstream with 2 roles + 1 skill containing executable companion script & reference doc
    runGit(['init', '--initial-branch=main'], seedUp);
    writeFileSync(
      join(seedUp, 'profiles.json'),
      JSON.stringify(
        {
          version: 1,
          enable_paseo_tools: true,
          profiles: [
            {
              id: 'upstream_arch',
              name: 'System Architect',
              provider: 'codex',
              model: 'gpt-5.4-mini',
              modeId: 'auto-review',
              thinkingOptionId: 'high',
              notes: 'Architecture role',
            },
            {
              id: 'upstream_impl',
              name: 'Implementer',
              provider: 'codex',
              model: 'gpt-5.4-mini',
              modeId: 'full-access',
              thinkingOptionId: 'medium',
              notes: 'Implementation role',
            },
          ],
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );
    mkdirSync(join(seedUp, 'skills', 'upstream-eng', 'scripts'), { recursive: true });
    mkdirSync(join(seedUp, 'skills', 'upstream-eng', 'references'), { recursive: true });
    writeFileSync(
      join(seedUp, 'skills', 'upstream-eng', 'SKILL.md'),
      '---\nname: upstream-eng\ndescription: Upstream Engineering\n---\n\n# Upstream Engineering\n',
      'utf8',
    );
    const flowPath = join(seedUp, 'skills', 'upstream-eng', 'scripts', 'flow.py');
    writeFileSync(flowPath, '#!/usr/bin/env python3\nprint("ok")\n', 'utf8');
    chmodSync(flowPath, 0o755);
    writeFileSync(
      join(seedUp, 'skills', 'upstream-eng', 'references', 'guide.md'),
      '# Guide\n',
      'utf8',
    );
    runGit(['add', '-A'], seedUp);
    runGit(['commit', '-m', 'seed upstream'], seedUp);
    runGit(['remote', 'add', 'origin', upstreamBare], seedUp);
    runGit(['push', '-u', 'origin', 'main'], seedUp);

    // Seed thin overlay private repo (profiles: [], no skills/)
    runGit(['init', '--initial-branch=main'], seedPriv);
    writeFileSync(
      join(seedPriv, 'profiles.json'),
      JSON.stringify(
        {
          version: 1,
          extends: { repository: upstreamBare, branch: 'main', locale: 'en' },
          enable_paseo_tools: true,
          profiles: [],
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );
    runGit(['add', '-A'], seedPriv);
    runGit(['commit', '-m', 'seed thin private overlay'], seedPriv);
    runGit(['remote', 'add', 'origin', privateBare], seedPriv);
    runGit(['push', '-u', 'origin', 'main'], seedPriv);

    clearHubSnapshotCache();
    const toKit = async () => {
      const snap = await fetchHubSnapshot({
        repository: privateBare,
        branch: 'main',
        mirrorRoot: cacheDir,
        forceRefresh: true,
        allowLocalForTesting: true,
      });
      const bundleFiles = snap.bundle.files ?? {};
      return {
        repository: privateBare,
        branch: 'main',
        baseRevision: snap.privateRevision ?? snap.sourceRevision,
        effectiveRevision: snap.sourceRevision,
        fetchedAt: snap.fetchedAt,
        enablePaseoTools: snap.bundle.enable_paseo_tools,
        profiles: snap.bundle.profiles.map((p: any) => ({
          ...p,
          origin: snap.profileOrigins?.[p.id] ?? 'private',
        })),
        skills: snap.skills.map((name) => {
          const prefix = `${name}/`;
          const skillMd = bundleFiles[`${prefix}SKILL.md`] ?? '';
          const companionFiles = Object.keys(bundleFiles)
            .filter((k) => k.startsWith(prefix) && k !== `${prefix}SKILL.md`)
            .map((k) => k.slice(prefix.length))
            .sort();
          return {
            name,
            skillMd,
            companionFiles,
            sizeBytes: Buffer.byteLength(skillMd, 'utf8'),
            origin: snap.skillOrigins?.[name] ?? 'private',
          };
        }),
        extends: snap.extends ?? null,
        upstream: snap.upstream ?? null,
        profileOrigins: snap.profileOrigins ?? {},
        skillOrigins: snap.skillOrigins ?? {},
        disabledUpstreamProfiles: snap.disabledUpstreamProfiles ?? [],
        disabledUpstreamSkills: snap.disabledUpstreamSkills ?? [],
        writable: true,
        writableStatus: 'ready',
        fromCache: false,
        readOnlyReason: null,
        gitIdentityFallback: false,
      };
    };

    let currentKit: any = await toKit();
    assert.equal(currentKit.profileOrigins.upstream_arch, 'upstream');
    assert.equal(currentKit.skillOrigins['upstream-eng'], 'upstream');

    const publishPayloads: any[] = [];
    const publishResults: any[] = [];
    rpcHandler = async (name, data) => {
      if (name === 'paseoshared.hub.kit.publish') {
        publishPayloads.push(data);
        const res = await publishHubKit({
          ...data,
          repository: privateBare,
          branch: 'main',
          mirrorRoot: cacheDir,
          allowLocalForTesting: true,
        });
        publishResults.push(res);
        assert.equal(res.ok, true, `publishHubKit failed: ${JSON.stringify(res)}`);
        currentKit = await toKit();
        return {
          ok: true,
          unchanged: res.unchanged,
          previousRevision: res.previousRevision,
          newRevision: res.newRevision,
          commitShortSha: res.newRevision.slice(0, 7),
          kit: currentKit,
          hubSource: {
            repository: privateBare,
            branch: 'main',
            sourceRevision: currentKit.effectiveRevision,
            fetchedAt: currentKit.fetchedAt,
            error: null,
            profiles: currentKit.profiles,
            skills: currentKit.skills.map((s: any) => s.name),
            enablePaseoTools: currentKit.enablePaseoTools,
          },
        };
      }
      return data;
    };

    // 1. RoleEditBody: click "Convert to Private Override" WITHOUT modifying any field
    states = [];
    expectedHookOrder = null;
    let roleClosed = 0;
    let roleTree = render(RoleEditBody, {
      roleId: 'upstream_arch',
      kit: currentKit,
      writable: true,
      isCheckingWritable: false,
      hostModels: [],
      fleetCatalog: makeSampleFleetCatalog(),
      rpc: (c: any, inp: any) => (globalThis as any).__uiHook.rpc(c, inp),
      compact: false,
      colors: FALLBACK_COLORS,
      closeHandlerRef: { current: null },
      onClose: () => {
        roleClosed++;
      },
      onPublishBusyChange: () => {},
      onGitPublished: (k: any) => {
        currentKit = k;
      },
      onPushHost: async () => ({ ok: true, message: 'Synced' }),
      onClearHostRoleOverride: () => {},
      onReloadKit: async () => true,
      toast: { show: () => {}, error: () => {} },
    });
    const convertBtn = collect(
      roleTree,
      (el) => el.type === 'Pressable' && textOf(el).trim() === 'Convert to Private Override',
    )[0];
    assert.ok(convertBtn, 'expected Convert to Private Override button on unmodified inherited role');
    convertBtn.props.onPress();
    for (let i = 0; i < 600 && roleClosed < 1; i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(roleClosed, 1);
    assert.equal(publishPayloads.length, 1);
    assert.equal(publishPayloads[0].profiles, undefined, 'Convert to Private Override must use delta upsertedProfiles');
    assert.equal(publishPayloads[0].upsertedProfiles?.[0]?.id, 'upstream_arch');
    assert.equal(publishResults[0].unchanged, false, 'Convert to Private Override MUST commit even when unmodified');
    assert.equal(currentKit.profileOrigins.upstream_arch, 'override');
    assert.equal(currentKit.profileOrigins.upstream_impl, 'upstream', 'untouched upstream role must stay upstream');
    const privateProfilesRaw = JSON.parse(runGit(['show', 'main:profiles.json'], privateBare));
    assert.deepEqual(
      privateProfilesRaw.profiles.map((p: any) => p.id),
      ['upstream_arch'],
      'private profiles.json must contain ONLY the pinned override role, never untouched upstream roles',
    );

    // 2. SkillEditorBody: click "Edit as Private Override" then "Freeze as Private Override" WITHOUT editing Markdown
    states = [];
    expectedHookOrder = null;
    let skillClosed = 0;
    const makeSkillProps = () => ({
      originalName: 'upstream-eng',
      kit: currentKit,
      skills: currentKit.skills,
      writable: true,
      isCheckingWritable: false,
      hostModels: [],
      rpc: (c: any, inp: any) => (globalThis as any).__uiHook.rpc(c, inp),
      compact: false,
      colors: FALLBACK_COLORS,
      closeHandlerRef: { current: null },
      onClose: () => {
        skillClosed++;
      },
      onPublishBusyChange: () => {},
      onGitPublished: (k: any) => {
        currentKit = k;
      },
      onPushHost: async () => ({ ok: true, message: 'Synced' }),
      onReloadKit: async () => true,
      toast: { show: () => {}, error: () => {} },
    });
    let skillTree = render(SkillEditorBody, makeSkillProps());
    const editAsOverrideBtn = collect(
      skillTree,
      (el) => el.type === 'Pressable' && textOf(el).trim() === 'Edit as Private Override',
    )[0];
    assert.ok(editAsOverrideBtn, 'expected Edit as Private Override button in preview mode');
    editAsOverrideBtn.props.onPress();
    skillTree = render(SkillEditorBody, makeSkillProps());
    const freezeBtn = collect(
      skillTree,
      (el) => el.type === 'Pressable' && textOf(el).trim() === 'Freeze as Private Override',
    )[0];
    assert.ok(freezeBtn, 'expected Freeze as Private Override button when unmodified in edit/split mode');
    freezeBtn.props.onPress();
    for (let i = 0; i < 600 && skillClosed < 1; i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(skillClosed, 1);
    assert.equal(publishPayloads.length, 2);
    assert.equal(publishPayloads[1].profiles, undefined, 'Freeze skill must omit profiles');
    assert.equal(publishPayloads[1].upsertedSkills?.[0]?.name, 'upstream-eng');
    assert.equal(publishResults[1].unchanged, false, 'Freeze as Private Override MUST commit even when Markdown is unmodified');
    assert.equal(currentKit.skillOrigins['upstream-eng'], 'override');
    const lsTree = runGit(['ls-tree', '-r', 'main', 'skills/upstream-eng'], privateBare);
    const scriptEntry = lsTree.split(/\r?\n/).find((entry) => entry.endsWith('\tskills/upstream-eng/scripts/flow.py'));
    assert.match(scriptEntry ?? '', process.platform === 'win32' ? /^100(?:644|755) blob / : /^100755 blob /);
    assert.match(lsTree, /skills\/upstream-eng\/references\/guide\.md/);
    assert.match(lsTree, /skills\/upstream-eng\/SKILL\.md/);
  } finally {
    rpcHandler = null;
    clearHubSnapshotCache();
    (globalThis as any).__uiHook.locale = prevLocale;
    rmSync(work, { recursive: true, force: true });
  }
});

test('QA Suspect #3 (Full English Mode CJK Leak & Error Localization): PublishProgressPanel, KitStore init, HostRow, DeviceManageBody Hub self, useFleetController, SidebarObserver, DevicesView, SettingsScreen, and AnchorPromptModal leak zero CJK', async () => {
  const prevLocale = (globalThis as any).__uiHook.locale;
  (globalThis as any).__uiHook.locale = 'en';
  const CJK_RE = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/;
  try {
    // 1. PublishProgressPanel with raw Chinese server messages across all structured error codes
    const errorCodes = [
      'CONFLICT',
      'AUTH_FAILED',
      'PROTECTED_BRANCH',
      'NETWORK_ERROR',
      'VALIDATION_ERROR',
      'READ_ONLY',
      'PUSH_FAILED',
    ] as const;
    for (const code of errorCodes) {
      states = [];
      expectedHookOrder = null;
      const panelTxt = textOf(
        render(PublishProgressPanel, {
          state: {
            phase: 'error',
            withGit: true,
            withFleetPush: false,
            gitStatus: 'error',
            gitError: {
              code,
              message: '服务端返回的中文错误信息：推送失败',
              remoteRevision: 'c'.repeat(40),
            },
            hostResults: [],
          },
          colors: FALLBACK_COLORS,
          compact: false,
          onRetryAllFailed: () => {},
          onRetryHostWithAnchor: () => {},
          onRetryGit: () => {},
          onCopyBackup: () => {},
          onReloadRemote: () => {},
          onBackToEdit: () => {},
        }),
      );
      assert.doesNotMatch(panelTxt, CJK_RE, `PublishProgressPanel leaked CJK for code=${code}: ${panelTxt}`);
    }

    // 2. useKitStore.initKitRepo translating Chinese server init errors in "en" mode
    clearKitClientCache();
    states = [];
    expectedHookOrder = null;
    const initToasts: string[] = [];
    let nextInitResp: any = {
      ok: false,
      code: 'CONFLICT',
      message: '远端仓库已有更新，请刷新后重试。',
    };
    rpcHandler = (name) => {
      if (name === 'paseoshared.hub.kit.init') return nextInitResp;
      return {};
    };
    let latestStore: any = null;
    function KitStoreHarness() {
      const { t } = useFleetTranslation();
      latestStore = useKitStore({
        enabled: true,
        sourceKey: `${TEST_REPO}#main`,
        isDraftActiveRef: { current: false },
        publishInFlightRef: { current: false },
        rpc: (c, inp) => (globalThis as any).__uiHook.rpc(c, inp),
        toast: { show: (m) => initToasts.push(m), error: (m) => initToasts.push(m) },
        t,
      });
      return null;
    }
    render(KitStoreHarness, {});
    const okConflict = await latestStore.initKitRepo({ mode: 'extends', locale: 'en' });
    assert.equal(okConflict, false);
    render(KitStoreHarness, {});
    assert.ok(latestStore.initError);
    assert.doesNotMatch(latestStore.initError, CJK_RE, `initError leaked CJK (CONFLICT): ${latestStore.initError}`);

    nextInitResp = {
      ok: false,
      code: 'NETWORK_ERROR',
      message: '无法连接上游仓库，请检查网络设置。',
    };
    const okNet = await latestStore.initKitRepo({ mode: 'extends', locale: 'en' });
    assert.equal(okNet, false);
    render(KitStoreHarness, {});
    assert.ok(latestStore.initError);
    assert.doesNotMatch(latestStore.initError, CJK_RE, `initError leaked CJK (NETWORK_ERROR): ${latestStore.initError}`);
    for (const msg of initToasts) {
      assert.doesNotMatch(msg, CJK_RE, `initKitRepo toast leaked CJK: ${msg}`);
    }

    // 3. HostRow with Chinese ANCHOR_CONFIRMATION_HINT lastError & DeviceManageBody Diagnostics tab on Hub self
    const rev = 'a'.repeat(40);
    const hubSelfWithAnchorErr = deriveHostViewModel({
      host: {
        registrationId: null,
        serverId: 'srv_hub_en',
        label: 'hub-self-box',
        status: 'online',
        enabled: true,
        isSelf: true,
        hasRealServerId: true,
        targetDescription: 'Hub 本机',
        lastOnlineAt: '2026-12-05T10:00:00Z',
        errorMessage: null,
      },
      observation: {
        serverId: 'srv_hub_en',
        installedDigest: 'd1',
        sourceRevision: rev,
        targetRevision: rev,
        lastSyncAt: '2026-12-05T10:00:00Z',
        lastStatus: 'failed',
        lastError: '空设备首次推送需点「中枢推送接入」确认以 ~ 初始化工作区',
        syncMode: 'hub_push',
      },
      live: {
        inspectedAt: '2026-12-05T10:00:00Z',
        installedDigest: 'd1',
        skillMounted: true,
        mcpEnabled: true,
        roleStatuses: [],
        detectedOverrides: {},
        blockers: [],
        catalog: {},
        providers: [],
      },
      inspectState: { state: 'ready' },
      policy: PolicySchema.parse({ repository: TEST_REPO }),
      hubProfilesCount: 2,
      expectedMcpEnabled: true,
      fleetTargetRevision: rev,
      fleetTargetObservedAt: '2026-12-05T10:00:00Z',
    });

    states = [];
    expectedHookOrder = null;
    const hostRowTxt = textOf(
      render(HostRow, {
        ...useFleetTranslation(),
        model: hubSelfWithAnchorErr,
        index: 0,
        compact: false,
        colors: FALLBACK_COLORS,
        policySaving: false,
        busyThis: undefined,
        batchBusy: false,
        note: undefined,
        onOpenManage: () => {},
        onPush: () => {},
        onInspect: () => {},
        onToggleExclude: () => {},
      }),
    );
    assert.doesNotMatch(hostRowTxt, CJK_RE, `HostRow leaked CJK on anchor lastError: ${hostRowTxt}`);
    assert.match(hostRowTxt, /home directory|workspace/i);

    states = [];
    expectedHookOrder = null;
    const diagProps = {
      initialTab: 'manage' as const,
      model: hubSelfWithAnchorErr,
      kitSkills: makeLayeredEnKit().skills,
      expectedMcpEnabled: true,
      policy: PolicySchema.parse({ repository: TEST_REPO }),
      policySaving: false,
      busyThis: false,
      batchBusy: false,
      note: null,
      hostOverrides: {},
      anchorPrompt: null,
      closeHandlerRef: { current: null },
      compact: false,
      colors: FALLBACK_COLORS,
      onClose: () => {},
      onPush: () => {},
      onInspect: () => {},
      onToggleHubPush: () => {},
      onToggleExclude: () => {},
      onRemoveHubHost: () => {},
      onSetRoleOverride: () => {},
      onStageRestoreRoleDefault: () => {},
      onClearRoleOverride: () => {},
      onApplyModelOverrides: () => {},
      onDiscardModelOverrides: () => {},
      onConfirmAnchor: () => {},
      onCancelAnchor: () => {},
      toast: { show: () => {}, error: () => {} },
    };
    let devDiagTree = render(DeviceManageBody, diagProps);
    const diagToggle = collect(
      devDiagTree,
      (el) => el.type === 'Pressable' && /Diagnostics/i.test(textOf(el)),
    )[0];
    assert.ok(diagToggle, 'expected collapsible Technical Diagnostics toggle');
    diagToggle.props.onPress();
    devDiagTree = render(DeviceManageBody, diagProps);
    const devDiagTxt = textOf(devDiagTree);
    assert.match(devDiagTxt, /Address: Hub/);
    assert.doesNotMatch(devDiagTxt, /Hub 本机/);
    assert.doesNotMatch(devDiagTxt, CJK_RE, `DeviceManageBody diagnostics leaked CJK: ${devDiagTxt}`);

    // 4. useFleetController pushHostDetailed success + Chinese server error in "en" mode
    states = [];
    expectedHookOrder = null;
    const fleetToasts: string[] = [];
    let pushShouldThrow = false;
    rpcHandler = (name, data) => {
      if (name === 'paseoshared.hub.push.start') {
        if (pushShouldThrow) {
          throw new Error('远端目标设备 Python 不可用，请先安装 Python 3。');
        }
        return {
          jobId: 'job_en_1',
          targetServerId: data.targetServerId,
          status: 'running',
          startedAt: '2026-12-05T10:05:00Z',
        };
      }
      if (name === 'paseoshared.hub.push.status') {
        return {
          found: true,
          jobId: data.jobId,
          targetServerId: data.targetServerId,
          status: 'succeeded',
          updatedAt: '2026-12-05T10:05:01Z',
          result: {
            sourceRevision: rev,
            appliedOverrides: {},
            inspection: null,
            hubSource: null,
            observation: {
              serverId: 'srv_hub_en',
              installedDigest: 'd1',
              sourceRevision: rev,
              targetRevision: rev,
              lastSyncAt: '2026-12-05T10:05:00Z',
              status: 'applied',
              syncMode: 'hub_push',
            },
          },
        };
      }
      return {};
    };
    let fleetCtrl: any = null;
    function FleetCtrlHarness() {
      const { t } = useFleetTranslation();
      fleetCtrl = useFleetController({
        rpc: (c, inp) => (globalThis as any).__uiHook.rpc(c, inp),
        policy: {
          status: 'ready',
          values: PolicySchema.parse({ repository: TEST_REPO }),
          revision: 'r1',
          saving: false,
          saveError: null,
          save: async () => true,
          reload: async () => {},
        },
        toast: { show: (m) => fleetToasts.push(m), error: (m) => fleetToasts.push(m) },
        t,
      });
      return null;
    }
    render(FleetCtrlHarness, {});
    const hubDirSlot = findHubSlot();
    states[hubDirSlot] = {
      supported: true,
      self: { serverId: 'srv_hub_en', label: 'hub-self-box' },
      hosts: [
        {
          registrationId: null,
          serverId: 'srv_hub_en',
          label: 'hub-self-box',
          status: 'online',
          enabled: true,
          isSelf: true,
          hasRealServerId: true,
          targetDescription: 'Hub 本机',
        },
      ],
      hubSource: null,
    };
    render(FleetCtrlHarness, {});
    const okRes = await fleetCtrl.pushHostDetailed('srv_hub_en');
    assert.equal(okRes.ok, true);
    assert.doesNotMatch(okRes.message, CJK_RE);

    pushShouldThrow = true;
    const errRes = await fleetCtrl.pushHostDetailed('srv_hub_en');
    assert.equal(errRes.ok, false);
    assert.doesNotMatch(errRes.message, CJK_RE, `pushHostDetailed error leaked CJK: ${errRes.message}`);
    for (const msg of fleetToasts) {
      assert.doesNotMatch(msg, CJK_RE, `useFleetController toast leaked CJK (check fullwidth colon): ${msg}`);
    }
    assert.ok(fleetToasts.some((m) => m.includes('hub-self-box: ')), 'expected ASCII colon separator in en toast');

    // 5. Smoke render SidebarObserver, DevicesView, SettingsScreen, AnchorPromptModal in "en"
    updateObserverStatus({ active: false, scanning: false, lastScan: '2026-12-05T10:00:00Z' });
    settingsState = {
      status: 'ready',
      values: PolicySchema.parse({ repository: TEST_REPO }),
      revision: 'r1',
      saving: false,
      saveError: null,
      save: async () => true,
      reload: async () => {},
      reset: async () => true,
    };
    states = [
      '2026-12-05T10:00:00Z',
      { srv_hub_en: { serverId: 'srv_hub_en', installedDigest: 'd1', sourceRevision: rev, targetRevision: rev, lastObservedAt: '2026-12-05T10:00:00Z', syncMode: 'hub_push' } },
      {
        supported: true,
        self: { serverId: 'srv_hub_en', label: 'hub-self-box' },
        hosts: [{ registrationId: null, serverId: 'srv_hub_en', label: 'hub-self-box', status: 'online', enabled: true, isSelf: true }],
        hubSource: { repository: TEST_REPO, branch: 'main', sourceRevision: rev, fetchedAt: '2026-12-05T10:00:00Z', error: null },
      },
    ];
    expectedHookOrder = null;
    const sidebarEnTxt = textOf(render(SidebarObserver, { currentScreen: { screenId: 'other' }, openScreen: () => {} }));
    assert.doesNotMatch(sidebarEnTxt, CJK_RE, `SidebarObserver leaked CJK: ${sidebarEnTxt}`);

    states = [];
    expectedHookOrder = null;
    const devicesEnTxt = textOf(
      render(DevicesView, {
        ...useFleetTranslation(),
        hubSupported: true,
        hubLoaded: true,
        hubLoadError: null,
        hostModels: [hubSelfWithAnchorErr],
        visibleModels: [hubSelfWithAnchorErr],
        syncableTargetsCount: 1,
        batchPushUrgent: true,
        attentionCount: 1,
        syncedCount: 0,
        unconfirmedCount: 0,
        offlineOrExcludedCount: 0,
        filter: 'all',
        search: '',
        anyBusy: false,
        batchBusy: false,
        refreshing: false,
        policySaving: false,
        busyMap: {},
        lastHostNote: {},
        batchProgress: null,
        batchOutcome: null,
        retryableFailedIds: [],
        addHostOpen: false,
        addHostLabel: '',
        addHostConnection: '',
        addHostSaving: false,
        addHostError: null,
        hubAutoPush: true,
        compact: false,
        colors: FALLBACK_COLORS,
        onChangeFilter: () => {},
        onChangeSearch: () => {},
        onBatchPush: () => {},
        onDismissBatchOutcome: () => {},
        onOpenAddHost: () => {},
        onCloseAddHost: () => {},
        onChangeAddHostLabel: () => {},
        onChangeAddHostConnection: () => {},
        onSubmitAddHost: () => {},
        onCopyPairCommand: () => {},
        onRetryHubConnect: () => {},
        onOpenManage: () => {},
        onPushHost: () => {},
        onInspectHost: () => {},
        onToggleExclude: () => {},
      }),
    );
    assert.doesNotMatch(devicesEnTxt, CJK_RE, `DevicesView leaked CJK: ${devicesEnTxt}`);

    states = [];
    expectedHookOrder = null;
    const settingsScreenEnTxt = textOf(render(SettingsScreen, { embedded: true }));
    assert.doesNotMatch(settingsScreenEnTxt, CJK_RE, `SettingsScreen leaked CJK: ${settingsScreenEnTxt}`);

    states = [];
    expectedHookOrder = null;
    const modalEnTxt = textOf(
      render(AnchorPromptModal, {
        ...useFleetTranslation(),
        anchorPrompt: { serverId: 'srv_hub_en', hostLabel: 'hub-self-box' },
        busy: false,
        onConfirm: () => {},
        onCancel: () => {},
      }),
    );
    assert.doesNotMatch(modalEnTxt, CJK_RE, `AnchorPromptModal leaked CJK: ${modalEnTxt}`);
  } finally {
    rpcHandler = null;
    (globalThis as any).__uiHook.locale = prevLocale;
  }
});

test('QA Suspect #4 (Edge Cases & State Safety): RoleEditBody dirty switcher guard, SkillEditorBody last-skill hide guard, interleaved reorder omits profiles, Dashboard openConnectPrivateRepo dirty guard, and full-lifecycle hook order stability', async () => {
  const prevLocale = (globalThis as any).__uiHook.locale;
  (globalThis as any).__uiHook.locale = 'en';
  try {
    const layeredKit = makeLayeredEnKit();

    // 1. RoleEditBody: edit inherited role and click next role (›) -> triggers dirty-leave confirm banner
    states = [];
    expectedHookOrder = null;
    let switchedToId: string | null = null;
    const roleSwitchProps = {
      roleId: 'upstream_arch',
      kit: layeredKit,
      writable: true,
      isCheckingWritable: false,
      hostModels: [],
      fleetCatalog: makeSampleFleetCatalog(),
      rpc: (c: any, inp: any) => (globalThis as any).__uiHook.rpc(c, inp),
      compact: false,
      colors: FALLBACK_COLORS,
      closeHandlerRef: { current: null },
      onClose: () => {},
      onSwitchRole: (nextId: string) => {
        switchedToId = nextId;
      },
      onPublishBusyChange: () => {},
      onGitPublished: () => {},
      onPushHost: async () => ({ ok: true, message: 'Synced' }),
      onClearHostRoleOverride: () => {},
      onReloadKit: async () => true,
      toast: { show: () => {}, error: () => {} },
    };
    let tree = render(RoleEditBody, roleSwitchProps);
    const nameInput = collect(tree, (el) => el.type === 'TextInput' && el.props.value === 'System Architect')[0];
    assert.ok(nameInput);
    nameInput.props.onChangeText('System Architect Dirty');
    tree = render(RoleEditBody, roleSwitchProps);
    const nextRoleBtn = collect(
      tree,
      (el) => el.type === 'Pressable' && /Next role/i.test(el.props.accessibilityLabel ?? ''),
    )[0];
    assert.ok(nextRoleBtn, 'expected Next role switcher button');
    nextRoleBtn.props.onPress();
    tree = render(RoleEditBody, roleSwitchProps);
    assert.equal(switchedToId, null, 'dirty edit must block immediate role switch');
    assert.match(textOf(tree), /unsaved changes|Discard & Switch/i);

    // 2. SkillEditorBody: hiding the last remaining active skill is blocked (skills.length <= 1)
    states = [];
    expectedHookOrder = null;
    const singleSkillKit = makeLayeredEnKit({
      skills: [layeredKit.skills[0]],
      skillOrigins: { [layeredKit.skills[0].name]: 'upstream' },
    });
    const singleSkillTree = render(SkillEditorBody, {
      originalName: singleSkillKit.skills[0].name,
      kit: singleSkillKit,
      skills: singleSkillKit.skills,
      writable: true,
      isCheckingWritable: false,
      hostModels: [],
      rpc: (c: any, inp: any) => (globalThis as any).__uiHook.rpc(c, inp),
      compact: false,
      colors: FALLBACK_COLORS,
      closeHandlerRef: { current: null },
      onClose: () => {},
      onPublishBusyChange: () => {},
      onGitPublished: () => {},
      onPushHost: async () => ({ ok: true, message: 'Synced' }),
      onReloadKit: async () => true,
      toast: { show: () => {}, error: () => {} },
    });
    assert.match(textOf(singleSkillTree), /At least 1 required/);
    const hideDisabledBtn = collect(
      singleSkillTree,
      (el) => el.type === 'Pressable' && el.props.accessibilityLabel === `Hide Upstream Item ${singleSkillKit.skills[0].name}`,
    )[0];
    assert.equal(hideDisabledBtn?.props.disabled, true, 'last active skill must disable Hide Upstream Item');

    // 3. useRoleReorderController: interleaving inherited + private roles sends ONLY profileOrder (no profiles / upsertedProfiles)
    states = [];
    expectedHookOrder = null;
    const reorderPayloads: any[] = [];
    rpcHandler = (name, data) => {
      if (name === 'paseoshared.hub.kit.publish') {
        reorderPayloads.push(data);
        return {
          ok: true,
          unchanged: false,
          previousRevision: layeredKit.baseRevision,
          newRevision: '6'.repeat(40),
          commitShortSha: '6666666',
          kit: { ...layeredKit, baseRevision: '6'.repeat(40) },
          hubSource: {
            repository: layeredKit.repository,
            branch: layeredKit.branch,
            sourceRevision: `${'6'.repeat(40)}+${'2'.repeat(40)}`,
            fetchedAt: '2026-12-05T10:30:00Z',
            error: null,
            profiles: layeredKit.profiles,
            skills: layeredKit.skills.map((s: any) => s.name),
            enablePaseoTools: true,
          },
        };
      }
      return data;
    };
    let reorderCtrl: any = null;
    function ReorderHarness() {
      const { t } = useFleetTranslation();
      reorderCtrl = useRoleReorderController({
        kit: layeredKit,
        writable: true,
        hostModels: [],
        rpc: (c, inp) => (globalThis as any).__uiHook.rpc(c, inp),
        onPublishBusyChange: () => {},
        onGitPublished: () => {},
        onPushHost: async () => ({ ok: true, message: 'Synced' }),
        toast: { show: () => {}, error: () => {} },
        t,
      });
      return null;
    }
    render(ReorderHarness, {});
    reorderCtrl.enter();
    render(ReorderHarness, {});
    // Move first inherited role down past override/private role
    reorderCtrl.move(0, 1);
    render(ReorderHarness, {});
    assert.equal(reorderCtrl.dirty, true);
    await reorderCtrl.save(false);
    assert.equal(reorderPayloads.length, 1);
    assert.equal(reorderPayloads[0].profiles, undefined, 'reorder must omit full profiles');
    assert.equal(reorderPayloads[0].upsertedProfiles, undefined, 'reorder must omit upsertedProfiles');
    assert.deepEqual(reorderPayloads[0].profileOrder, ['override_worker', 'upstream_arch', 'private_qa']);

    // 4. Dashboard: openConnectPrivateRepo dirty guard + hook order invariance across ALL 5 lifecycle transitions
    clearKitClientCache();
    states = [];
    expectedHookOrder = null;

    // State 0: loading
    settingsState = { status: 'loading' };
    render(Dashboard, { layout: { compact: false, platform: 'web' } });
    expectedHookOrder = [...hookOrderLog];

    // State 1: !repoConfigured (Stage A Welcome)
    settingsState = {
      status: 'ready',
      values: PolicySchema.parse({ repository: '' }),
      revision: 'r1',
      saving: false,
      saveError: null,
      save: async () => true,
      reload: async () => {},
    };
    let dashTree = render(Dashboard, { layout: { compact: false, platform: 'web' } });
    assert.match(textOf(dashTree), /Welcome to Paseo Fleet/);

    // State 2: needsInit (Stage B)
    const hubSlot = findHubSlot();
    states[hubSlot + 1] = true; // hubLoaded
    const kitSlot = states.findIndex(
      (s, i) => i > hubSlot + 12 && s === null && states[i + 1] === false && states[i + 2] === false,
    );
    assert.ok(kitSlot >= 0);
    settingsState = {
      ...settingsState,
      values: PolicySchema.parse({ repository: TEST_REPO }),
      revision: 'r2',
    };
    states[kitSlot] = makeLayeredEnKit({
      needsInit: true,
      initKind: 'empty_repo',
      baseRevision: null,
      profiles: [],
      skills: [],
      writable: false,
      readOnlyCode: 'NOT_INITIALIZED',
    });
    dashTree = render(Dashboard, { layout: { compact: false, platform: 'web' } });
    assert.match(textOf(dashTree), /Inherit from Paseo Engineering/);

    // State 3: TRIAL_UPSTREAM_ONLY + openConnectPrivateRepo dirty guard inside RoleEditBody
    settingsState = {
      ...settingsState,
      values: PolicySchema.parse({ repository: DEFAULT_UPSTREAM_REPOSITORY }),
      revision: 'r3',
    };
    states[kitSlot] = makeLayeredEnKit({
      repository: DEFAULT_UPSTREAM_REPOSITORY,
      writable: false,
      readOnlyCode: 'TRIAL_UPSTREAM_ONLY',
      readOnlyReason: 'Direct read-only trial of upstream repository',
    });
    dashTree = render(Dashboard, { layout: { compact: false, platform: 'web' } });
    assert.match(textOf(dashTree), /Read-Only Trial/);

    // Open role detail in trial mode, mark RoleEditBody dirty (simulating Runs On edit), trigger onConnectPrivateRepo
    const roleRowBtn = collect(
      dashTree,
      (el) => el.type === 'Pressable' && /System Architect/.test(el.props.accessibilityLabel ?? textOf(el)),
    )[0];
    assert.ok(roleRowBtn);
    roleRowBtn.props.onPress();
    dashTree = render(Dashboard, { layout: { compact: false, platform: 'web' } });
    const roleEditNode = collect(dashTree, (el) => el.type === RoleEditBody)[0];
    assert.ok(roleEditNode, 'expected RoleEditBody mounted in trial mode');
    roleEditNode.props.onDirtyChange(true);
    dashTree = render(Dashboard, { layout: { compact: false, platform: 'web' } });

    // Calling onConnectPrivateRepo while dirty MUST keep RoleEditBody open & trigger dirty-nav guard!
    collect(dashTree, (el) => el.type === RoleEditBody)[0].props.onConnectPrivateRepo();
    dashTree = render(Dashboard, { layout: { compact: false, platform: 'web' } });
    assert.equal(collect(dashTree, (el) => el.type === RoleEditBody).length, 1, 'dirty RoleEditBody must stay mounted on Connect Private Repo');
    assert.match(textOf(dashTree), /unsaved changes/i);

    // Confirm discard & switch -> lands on Settings with highlightRepo=true
    const confirmDiscardBtn = collect(
      dashTree,
      (el) => el.type === 'Pressable' && /Confirm discard and switch/i.test(el.props.accessibilityLabel ?? ''),
    )[0];
    assert.ok(confirmDiscardBtn, 'expected confirm discard button on dirty-nav banner');
    confirmDiscardBtn.props.onPress();
    dashTree = render(Dashboard, { layout: { compact: false, platform: 'web' } });
    const settingsNode = collect(dashTree, (el) => el.type === SettingsView)[0];
    assert.ok(settingsNode, 'expected SettingsView after confirming discard');
    assert.equal(settingsNode.props.highlightRepo, true);

    // State 4: layered extends
    settingsState = {
      ...settingsState,
      values: PolicySchema.parse({ repository: TEST_REPO }),
      revision: 'r4',
    };
    states[kitSlot] = makeLayeredEnKit();
    render(Dashboard, { layout: { compact: false, platform: 'web' } });

    // State 5: standalone
    states[kitSlot] = makeSampleKit();
    render(Dashboard, { layout: { compact: false, platform: 'web' } });
    expectedHookOrder = null;
  } finally {
    rpcHandler = null;
    expectedHookOrder = null;
    (globalThis as any).__uiHook.locale = prevLocale;
  }
});

// =========================================================================
// 8. Wave 2 Customer Simulation Audit Regressions (P0-1..P0-7, P1-2..P1-10)
// =========================================================================

test('Wave 2 P0-1: Read-Only Trial saves locale, exposes 1-click English/zh-CN toggle in trial banner, and clears locale when connecting a private repo', async () => {
  const prevLocale = (globalThis as any).__uiHook.locale;
  (globalThis as any).__uiHook.locale = 'zh-CN';
  try {
    // 1. Starting trial from Dashboard in zh-CN saves locale: "zh-CN"
    states = [];
    expectedHookOrder = null;
    const savedPolicies: any[] = [];
    settingsState = {
      status: 'ready',
      values: PolicySchema.parse({ repository: '' }),
      revision: 'rev_w2_1',
      saving: false,
      saveError: null,
      save: async (vals: any) => {
        savedPolicies.push(vals);
        settingsState = { ...settingsState, values: vals, revision: `rev_w2_${savedPolicies.length + 1}` };
        return true;
      },
      reset: async () => true,
      reload: async () => {},
    };
    let tree = render(Dashboard, {});
    const tryBtn = collect(
      tree,
      (el) => el.type === 'Pressable' && /体验 Paseo Engineering/.test(el.props.accessibilityLabel ?? ''),
    )[0];
    assert.ok(tryBtn, 'expected trial button on Welcome card');
    tryBtn.props.onPress();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(savedPolicies.length, 1);
    assert.equal(savedPolicies[0].repository, DEFAULT_UPSTREAM_REPOSITORY);
    assert.equal(savedPolicies[0].branch, DEFAULT_UPSTREAM_BRANCH);
    assert.equal(savedPolicies[0].locale, 'zh-CN');

    // 2. Starting trial from SettingsView also saves locale: "en" when UI is in English
    (globalThis as any).__uiHook.locale = 'en';
    settingsState = {
      ...settingsState,
      values: PolicySchema.parse({ repository: '' }),
      revision: 'rev_w2_s1',
    };
    states = [];
    expectedHookOrder = null;
    let navigatedTab: string | null = null;
    const settingsTrialProps = {
      kit: null,
      loading: false,
      loadError: null,
      writable: false,
      isCheckingWritable: false,
      revalidating: false,
      needsInit: false,
      initKind: null,
      initBusy: false,
      initError: null,
      hostModels: [],
      sourceEpoch: 0,
      rpc: (c: any, inp: any) => (globalThis as any).__uiHook.rpc(c, inp),
      compact: false,
      colors: FALLBACK_COLORS,
      onMcpDirtyChange: () => {},
      onPolicyDirtyChange: () => {},
      onPublishBusyChange: () => {},
      onGitPublished: () => {},
      onPushHost: async () => ({ ok: true, message: 'ok' }),
      onTestAndRefreshGit: () => {},
      onReloadKit: async () => true,
      onPolicySaved: () => {},
      onNavigateTab: (tab: string) => {
        navigatedTab = tab;
      },
      toast: { show: () => {}, error: () => {} },
    };
    tree = render(SettingsView, settingsTrialProps);
    const settingsTryBtn = collect(
      tree,
      (el) => el.type === 'Pressable' && el.props.accessibilityLabel === 'Start read-only trial with Paseo Engineering',
    )[0];
    assert.ok(settingsTryBtn);
    settingsTryBtn.props.onPress();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(savedPolicies.length, 2);
    assert.equal(savedPolicies[1].locale, 'en');

    // Post-trial CTA banner in SettingsView offers View Roles & Sync Devices
    tree = render(SettingsView, { ...settingsTrialProps, kit: makeLayeredEnKit() });
    const viewRolesBtn = collect(
      tree,
      (el) => el.type === 'Pressable' && /View Roles \(3\)/.test(textOf(el)),
    )[0];
    assert.ok(viewRolesBtn, 'expected View Roles (3) CTA after starting trial from SettingsView');
    viewRolesBtn.props.onPress();
    assert.equal(navigatedTab, 'roles');

    // 3. TRIAL_UPSTREAM_ONLY banner exposes 1-click English | Chinese (zh-CN) toggle
    let switchedLocale: string | null = null;
    const trialKit = makeLayeredEnKit({
      repository: DEFAULT_UPSTREAM_REPOSITORY,
      writable: false,
      readOnlyCode: 'TRIAL_UPSTREAM_ONLY',
    });
    states = [];
    expectedHookOrder = null;
    const rolesTrial = render(RolesView, {
      ...useFleetTranslation(),
      kit: trialKit,
      profiles: trialKit.profiles,
      loading: false,
      revalidating: false,
      loadError: null,
      writable: false,
      isCheckingWritable: false,
      hubSupported: true,
      hostModels: [],
      fleetCatalog: makeSampleFleetCatalog(),
      remoteUpdateNotice: null,
      reorder: {
        active: false,
        orderedProfiles: [],
        dirty: false,
        publish: { isActive: false, isRunning: false, state: {} } as any,
        enter: () => {},
        cancel: () => {},
        move: () => {},
        save: async () => {},
      },
      syncableTargetsCount: 0,
      compact: false,
      colors: FALLBACK_COLORS,
      trialLocale: 'en',
      onSwitchTrialLocale: (loc: string) => {
        switchedLocale = loc;
      },
      onOpenCreatePreset: () => {}, onOpenCreatePersonalAgent: () => {},
      onOpenEditRole: () => {},
      onDuplicateRole: () => {},
      onConnectPrivateRepo: () => {},
      onRetryLoad: () => {},
      onApplyRemoteUpdate: () => {},
      onDismissRemoteUpdate: () => {},
      onReloadKit: async () => true,
    });
    const zhToggle = collect(
      rolesTrial,
      (el) => el.type === 'Pressable' && /Switch Read-Only Trial language to Chinese/.test(el.props.accessibilityLabel ?? ''),
    )[0];
    assert.ok(zhToggle, 'expected 1-click trial locale toggle in RolesView TRIAL_UPSTREAM_ONLY banner');
    zhToggle.props.onPress();
    assert.equal(switchedLocale, 'zh-CN');

    // 4. usePolicyDraft preserves locale on trial repo, clears locale when switching to private repo
    settingsState = {
      status: 'ready',
      values: PolicySchema.parse({
        repository: DEFAULT_UPSTREAM_REPOSITORY,
        branch: DEFAULT_UPSTREAM_BRANCH,
        locale: 'zh-CN',
        intervalMinutes: 15,
      }),
      revision: 'rev_pol_1',
      saving: false,
      saveError: null,
      save: async (vals: any) => {
        savedPolicies.push(vals);
        settingsState = { ...settingsState, values: vals, revision: `rev_pol_${savedPolicies.length}` };
        return true;
      },
      reset: async () => true,
      reload: async () => {},
    };
    let polDraft: any = null;
    function PolHarness() {
      polDraft = usePolicyDraft({ t: createStaticTranslator('en') });
      return null;
    }
    states = [];
    expectedHookOrder = null;
    render(PolHarness, {});
    // Edit interval only while staying on trial repo -> locale MUST be preserved!
    polDraft.patchDraft({ intervalText: '30' });
    render(PolHarness, {});
    await polDraft.saveChanges();
    assert.equal(savedPolicies.at(-1).locale, 'zh-CN');

    // Switch to private repo -> locale MUST be cleared to undefined!
    polDraft.patchDraft({ repository: TEST_REPO });
    render(PolHarness, {});
    await polDraft.saveChanges();
    assert.equal(savedPolicies.at(-1).locale, undefined);
  } finally {
    (globalThis as any).__uiHook.locale = prevLocale;
  }
});

test('Wave 2 P0-2: handleHubSourceFromKit schedules background re-inspection when revision or profile list changes without infinite loops', async () => {
  clearSharedInspections();
  states = [];
  expectedHookOrder = null;
  const inspectedIds: string[] = [];
  rpcHandler = (name, data) => {
    if (name === 'paseoshared.hub.inspect') {
      inspectedIds.push(data.targetServerId);
      return {
        inspectedAt: '2026-12-06T02:00:00Z',
        skillMounted: true,
        mcpEnabled: true,
        roleStatuses: [{ id: 'architect', name: 'Architect', state: 'synced', expectedProvider: 'codex', expectedModel: 'gpt-5.4', installed: true, actualProvider: 'codex', actualModel: 'gpt-5.4', actualThinking: null, expectedThinking: null, defaultAvailable: true }],
        detectedOverrides: {},
        autoMatchedOverrides: {},
        blockers: [],
        catalog: {},
      };
    }
    return {};
  };
  try {
    let ctrl: any = null;
    function Harness() {
      ctrl = useFleetController({
        rpc: (c, inp) => (globalThis as any).__uiHook.rpc(c, inp),
        policy: {
          status: 'ready',
          values: PolicySchema.parse({ repository: TEST_REPO }),
          revision: 'r1',
          saving: false,
          saveError: null,
          save: async () => true,
          reset: async () => true,
          reload: async () => {},
        },
        toast: { show: () => {}, error: () => {} },
        t: createStaticTranslator('en'),
      });
      return null;
    }
    render(Harness, {});
    const hubSlot = findHubSlot();
    states[hubSlot] = {
      supported: true,
      self: { serverId: 'srv_hub', label: 'hub-box' },
      hosts: [
        { registrationId: null, serverId: 'srv_hub', label: 'hub-box', status: 'online', enabled: true, isSelf: true },
        { registrationId: 'r2', serverId: 'srv_peer', label: 'peer-box', status: 'online', enabled: true, isSelf: false },
      ],
      hubSource: { repository: TEST_REPO, branch: 'main', sourceRevision: null, fetchedAt: null, error: null, profiles: [] },
    };
    render(Harness, {});

    // Simulate initKitRepo / Save to Repo Only updating hubSource with new revision & profiles
    const nextHubSource = {
      repository: TEST_REPO,
      branch: 'main',
      sourceRevision: 'a'.repeat(40),
      fetchedAt: '2026-12-06T02:00:00Z',
      error: null,
      profiles: [{ id: 'architect', name: 'Architect', provider: 'codex', model: 'gpt-5.4' }],
      skills: ['paseo-engineering'],
      enablePaseoTools: true,
    };
    ctrl.handleHubSourceFromKit(nextHubSource);
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual([...inspectedIds].sort(), ['srv_hub', 'srv_peer']);

    // Calling handleHubSourceFromKit again with identical signature MUST NOT re-trigger inspections (loop guard)
    ctrl.handleHubSourceFromKit({ ...nextHubSource });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(inspectedIds.length, 2, 'identical hubSource signature must not cause duplicate inspections');
  } finally {
    rpcHandler = null;
    clearSharedInspections();
  }
});

test('Wave 2 P0-3: initialHostDraftForRole prefers suggestedMatch and RoleEditBody resolves multi-blocked host in 1 click or jumps to DeviceManage', async () => {
  const prevLocale = (globalThis as any).__uiHook.locale;
  (globalThis as any).__uiHook.locale = 'en';
  try {
    const kit = makeLayeredEnKit();
    const multiBlockedHost = makeHostModel({
      serverId: 'srv_multi',
      label: 'claude-only-win',
      online: true,
      catalog: {
        antigravity: [{ id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', thinkingOptions: [] }],
        claude: [{ id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', thinkingOptions: [{ id: 'high', label: 'High' }] }],
      },
      providers: [
        { id: 'antigravity', label: 'Antigravity', available: true, defaultModeId: 'full-access', modes: [{ id: 'full-access', label: 'Full access' }] },
        { id: 'claude', label: 'Claude', available: true, defaultModeId: 'auto', modes: [{ id: 'auto', label: 'Auto' }] },
      ],
      roleStatuses: [
        {
          id: 'upstream_arch',
          name: 'System Architect',
          state: 'blocked',
          expectedProvider: 'codex',
          expectedModel: 'gpt-5.4-mini',
          installed: false,
          defaultAvailable: false,
          autoMatch: null,
          suggestedMatch: { provider: 'claude', model: 'claude-sonnet-4-6', modeId: 'auto', thinkingOptionId: 'high' },
        },
        {
          id: 'override_worker',
          name: 'Override Worker',
          state: 'blocked',
          expectedProvider: 'codex',
          expectedModel: 'gpt-5.4-mini',
          installed: false,
          defaultAvailable: false,
          autoMatch: null,
          suggestedMatch: { provider: 'claude', model: 'claude-sonnet-4-6', modeId: 'auto', thinkingOptionId: 'high' },
        },
        {
          id: 'private_qa',
          name: 'Private QA',
          state: 'blocked',
          expectedProvider: 'codex',
          expectedModel: 'gpt-5.4-mini',
          installed: false,
          defaultAvailable: false,
          autoMatch: null,
          suggestedMatch: { provider: 'antigravity', model: 'gemini-2.5-flash' },
        },
      ],
    });

    // 1. initialHostDraftForRole MUST prefer suggestedMatch (claude/claude-sonnet-4-6) over providers[0] (antigravity)
    const initialDraft = initialHostDraftForRole(multiBlockedHost, kit.profiles[0]);
    assert.equal(initialDraft.mode, 'custom');
    if (initialDraft.mode === 'custom') {
      assert.equal(initialDraft.config.provider, 'claude');
      assert.equal(initialDraft.config.model, 'claude-sonnet-4-6');
      assert.equal(initialDraft.config.modeId, 'auto');
      assert.equal(initialDraft.config.thinkingOptionId, 'high');
    }

    // 2. RoleEditBody renders notice + BOTH escape hatches; Auto-fill merges ALL 3 roles into one overridePatch
    states = [];
    expectedHookOrder = null;
    const pushedCalls: Array<{ serverId: string; opts: any }> = [];
    let openedDeviceId: string | null = null;
    let closedCount = 0;

    const props = {
      roleId: 'upstream_arch',
      kit,
      writable: true,
      isCheckingWritable: false,
      hostModels: [multiBlockedHost],
      fleetCatalog: makeSampleFleetCatalog(),
      rpc: (c: any, inp: any) => (globalThis as any).__uiHook.rpc(c, inp),
      compact: false,
      colors: FALLBACK_COLORS,
      closeHandlerRef: { current: null },
      onClose: () => {
        closedCount++;
      },
      onOpenDeviceManage: (sid: string) => {
        openedDeviceId = sid;
      },
      onPublishBusyChange: () => {},
      onGitPublished: () => {},
      onPushHost: async (sid: string, opts?: any) => {
        pushedCalls.push({ serverId: sid, opts });
        return { ok: true, message: 'Synced all roles' };
      },
      onClearHostRoleOverride: () => {},
      onReloadKit: async () => true,
      toast: { show: () => {}, error: () => {} },
    };

    const tree = render(RoleEditBody, props);
    const txt = textOf(tree);
    assert.match(txt, /also needs models for 2 other roles/);
    const configureAllBtn = collect(
      tree,
      (el) => el.type === 'Pressable' && textOf(el).trim() === 'Configure all on Device →',
    )[0];
    assert.ok(configureAllBtn, 'expected Configure all on Device button');
    configureAllBtn.props.onPress();
    assert.equal(openedDeviceId, 'srv_multi');

    const autoFillBtn = collect(
      tree,
      (el) => el.type === 'Pressable' && /Auto-fill remaining 2 roles & Apply/.test(textOf(el)),
    )[0];
    assert.ok(autoFillBtn, 'expected Auto-fill remaining 2 roles & Apply button');
    autoFillBtn.props.onPress();
    for (let i = 0; i < 40 && closedCount < 1; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(pushedCalls.length, 1);
    assert.equal(pushedCalls[0].serverId, 'srv_multi');
    assert.equal(pushedCalls[0].opts?.overridePatch?.upstream_arch?.provider, 'claude');
    assert.equal(pushedCalls[0].opts?.overridePatch?.override_worker?.provider, 'claude');
    assert.equal(pushedCalls[0].opts?.overridePatch?.private_qa?.provider, 'antigravity');
    assert.equal(closedCount, 1);
  } finally {
    (globalThis as any).__uiHook.locale = prevLocale;
  }
});

test('Wave 2 P0-4 & P2-3: Restoring last hidden upstream item keeps PublishProgressPanel mounted after list drops 1 -> 0 and activates Dashboard draft guard', async () => {
  const prevLocale = (globalThis as any).__uiHook.locale;
  (globalThis as any).__uiHook.locale = 'en';
  try {
    let activeKit = makeLayeredEnKit();
    const onlineHost = makeHostModel({ serverId: 'srv_fail_restore', label: 'anchor-box', online: true });
    rpcHandler = (name, data) => {
      if (name === 'paseoshared.hub.kit.publish') {
        // Git publish removes the LAST hidden role (disabledUpstreamProfiles: 1 -> 0)
        const updatedKit = { ...activeKit, baseRevision: '5'.repeat(40), disabledUpstreamProfiles: [] };
        activeKit = updatedKit;
        return {
          ok: true,
          unchanged: false,
          previousRevision: data.baseRevision,
          newRevision: '5'.repeat(40),
          commitShortSha: '5555555',
          kit: updatedKit,
          hubSource: {
            repository: updatedKit.repository,
            branch: updatedKit.branch,
            sourceRevision: `${'5'.repeat(40)}+${'2'.repeat(40)}`,
            fetchedAt: '2026-12-06T02:00:00Z',
            error: null,
            profiles: updatedKit.profiles,
            skills: updatedKit.skills.map((s: any) => s.name),
            enablePaseoTools: true,
          },
        };
      }
      return data;
    };

    states = [];
    expectedHookOrder = null;
    let latestHiddenCtrl: any = null;
    function RestoreLastHarness() {
      latestHiddenCtrl = useHiddenUpstreamController({
        onRequestLatest: unexpectedWorkflowConflict,
        kit: activeKit,
        writable: true,
        hostModels: [onlineHost],
        rpc: (c, inp) => (globalThis as any).__uiHook.rpc(c, inp),
        onGitPublished: (nextKit) => {
          activeKit = nextKit;
        },
        onPushHost: async () => ({ ok: false, message: 'Needs ~ init', needsAnchor: true }),
        onPublishBusyChange: () => {},
        toast: { show: () => {}, error: () => {} },
        t: createStaticTranslator('en'),
      });
      return RolesView({
        ...useFleetTranslation(),
        kit: activeKit,
        profiles: activeKit.profiles,
        loading: false,
        revalidating: false,
        loadError: null,
        writable: true,
        isCheckingWritable: false,
        hubSupported: true,
        hostModels: [onlineHost],
        fleetCatalog: makeSampleFleetCatalog(),
        remoteUpdateNotice: null,
        reorder: {
          active: false,
          orderedProfiles: [],
          dirty: false,
          publish: { isActive: false, isRunning: false, state: {} } as any,
          enter: () => {},
          cancel: () => {},
          move: () => {},
          save: async () => {},
        },
        hiddenRestore: latestHiddenCtrl,
        syncableTargetsCount: 1,
        compact: false,
        colors: FALLBACK_COLORS,
        onOpenCreatePreset: () => {}, onOpenCreatePersonalAgent: () => {},
        onOpenEditRole: () => {},
        onDuplicateRole: () => {},
        onRetryLoad: () => {},
        onApplyRemoteUpdate: () => {},
        onDismissRemoteUpdate: () => {},
        onReloadKit: async () => true,
      });
    }

    render(RestoreLastHarness, {});
    await latestHiddenCtrl.restoreRole('hidden_reviewer', 'Hidden Reviewer', true);
    assert.equal(activeKit.disabledUpstreamProfiles.length, 0, 'last hidden role was removed from disabled list');

    // Re-render RolesView now that hiddenProfiles.length === 0 -> PublishProgressPanel MUST STILL BE MOUNTED!
    const afterTree = render(RestoreLastHarness, {});
    const panelNodes = collect(afterTree, (el) => el.type === PublishProgressPanel);
    assert.equal(panelNodes.length, 1, 'PublishProgressPanel must remain mounted when last hidden role is restored');
    assert.equal(latestHiddenCtrl.activeKind, 'role');

    // SkillsView must NOT show role's PublishProgressPanel
    const skillsTree = render(SkillsView, {
      ...useFleetTranslation(),
      kit: activeKit,
      skills: activeKit.skills,
      loading: false,
      revalidating: false,
      loadError: null,
      writable: true,
      isCheckingWritable: false,
      hubSupported: true,
      hostModels: [onlineHost],
      remoteUpdateNotice: null,
      hiddenRestore: latestHiddenCtrl,
      syncableTargetsCount: 1,
      compact: false,
      colors: FALLBACK_COLORS,
      onOpenCreateSkill: () => {},
      onOpenEditSkill: () => {},
      onRetryLoad: () => {},
      onApplyRemoteUpdate: () => {},
      onDismissRemoteUpdate: () => {},
      onReloadKit: async () => true,
    });
    assert.equal(
      collect(skillsTree, (el) => el.type === PublishProgressPanel).length,
      0,
      'SkillsView must not render a role restore PublishProgressPanel',
    );

    // Clicking Done dismisses panel and clears activeKind
    panelNodes[0].props.onDoneClose();
    const afterDismiss = render(RestoreLastHarness, {});
    assert.equal(collect(afterDismiss, (el) => el.type === PublishProgressPanel).length, 0);
    assert.equal(latestHiddenCtrl.activeKind, null);

    // Same for restoring the LAST hidden skill ("hidden-triage", 1 -> 0) -> SkillsView keeps PublishProgressPanel mounted!
    rpcHandler = (name, data) => {
      if (name === 'paseoshared.hub.kit.publish') {
        const updatedKit = { ...activeKit, baseRevision: '6'.repeat(40), disabledUpstreamSkills: [] };
        activeKit = updatedKit;
        return {
          ok: true,
          unchanged: false,
          previousRevision: data.baseRevision,
          newRevision: '6'.repeat(40),
          commitShortSha: '6666666',
          kit: updatedKit,
          hubSource: {
            repository: updatedKit.repository,
            branch: updatedKit.branch,
            sourceRevision: `${'6'.repeat(40)}+${'2'.repeat(40)}`,
            fetchedAt: '2026-12-06T02:01:00Z',
            error: null,
            profiles: updatedKit.profiles,
            skills: updatedKit.skills.map((s: any) => s.name),
            enablePaseoTools: true,
          },
        };
      }
      return data;
    };
    render(RestoreLastHarness, {});
    await latestHiddenCtrl.restoreSkill('hidden-triage', true);
    render(RestoreLastHarness, {});
    assert.equal(activeKit.disabledUpstreamSkills.length, 0);
    assert.equal(latestHiddenCtrl.activeKind, 'skill');
    const skillsAfterLastRestore = render(SkillsView, {
      ...useFleetTranslation(),
      kit: activeKit,
      skills: activeKit.skills,
      loading: false,
      revalidating: false,
      loadError: null,
      writable: true,
      isCheckingWritable: false,
      hubSupported: true,
      hostModels: [onlineHost],
      remoteUpdateNotice: null,
      hiddenRestore: latestHiddenCtrl,
      syncableTargetsCount: 1,
      compact: false,
      colors: FALLBACK_COLORS,
      onOpenCreateSkill: () => {},
      onOpenEditSkill: () => {},
      onRetryLoad: () => {},
      onApplyRemoteUpdate: () => {},
      onDismissRemoteUpdate: () => {},
      onReloadKit: async () => true,
    });
    assert.equal(
      collect(skillsAfterLastRestore, (el) => el.type === PublishProgressPanel).length,
      1,
      'SkillsView must keep PublishProgressPanel mounted when last hidden skill is restored',
    );
  } finally {
    rpcHandler = null;
    (globalThis as any).__uiHook.locale = prevLocale;
  }
});

test('Wave 2 P0-6 & P0-7: useKitStore exposes initErrorCode and create forms reject hidden upstream duplicate IDs/slugs with clear hints', async () => {
  const prevLocale = (globalThis as any).__uiHook.locale;
  (globalThis as any).__uiHook.locale = 'en';
  try {
    // 1. useKitStore records initErrorCode accurately
    clearKitClientCache();
    states = [];
    expectedHookOrder = null;
    let initResp: any = { ok: false, code: 'UPSTREAM_UNREACHABLE', message: 'upstream timeout' };
    rpcHandler = (name) => (name === 'paseoshared.hub.kit.init' ? initResp : {});
    let store: any = null;
    function StoreHarness() {
      store = useKitStore({
        enabled: true,
        sourceKey: `${TEST_REPO}|main`,
        isDraftActiveRef: { current: false },
        publishInFlightRef: { current: false },
        rpc: (c, inp) => (globalThis as any).__uiHook.rpc(c, inp),
        toast: { show: () => {}, error: () => {} },
        t: createStaticTranslator('en'),
      });
      return null;
    }
    render(StoreHarness, {});
    await store.initKitRepo({ mode: 'extends', locale: 'en' });
    render(StoreHarness, {});
    assert.equal(store.initErrorCode, 'UPSTREAM_UNREACHABLE');

    initResp = { ok: false, code: 'AUTH_FAILED', message: 'permission denied' };
    await store.initKitRepo({ mode: 'extends', locale: 'en' });
    render(StoreHarness, {});
    assert.equal(store.initErrorCode, 'AUTH_FAILED');

    // 2. RoleEditBody create mode blocks hidden upstream role ID ("hidden_reviewer")
    const layeredKit = makeLayeredEnKit();
    states = [];
    expectedHookOrder = null;
    const roleCreateProps = {
      roleId: null,
      kit: layeredKit,
      writable: true,
      isCheckingWritable: false,
      hostModels: [],
      fleetCatalog: makeSampleFleetCatalog(),
      rpc: (c: any, inp: any) => (globalThis as any).__uiHook.rpc(c, inp),
      compact: false,
      colors: FALLBACK_COLORS,
      closeHandlerRef: { current: null },
      onClose: () => {},
      onPublishBusyChange: () => {},
      onGitPublished: () => {},
      onPushHost: async () => ({ ok: true, message: 'ok' }),
      onClearHostRoleOverride: () => {},
      onReloadKit: async () => true,
      toast: { show: () => {}, error: () => {} },
    };
    let roleTree = render(RoleEditBody, roleCreateProps);
    // Open Advanced Options to set explicit ID = hidden_reviewer
    const advBtn = collect(roleTree, (el) => el.type === 'Pressable' && /Advanced Options/.test(textOf(el)))[0];
    advBtn.props.onPress();
    roleTree = render(RoleEditBody, roleCreateProps);
    const nameInput = collect(roleTree, (el) => el.type === 'TextInput' && /Principal Architect/.test(el.props.placeholder ?? ''))[0];
    nameInput.props.onChangeText('Hidden Reviewer Clone');
    const idInput = collect(roleTree, (el) => el.type === 'TextInput' && el.props.autoCapitalize === 'none')[0];
    idInput.props.onChangeText('hidden_reviewer');
    roleTree = render(RoleEditBody, roleCreateProps);
    const saveRoleBtn = collect(
      roleTree,
      (el) => el.type === 'Pressable' && el.props.accessibilityLabel === 'Save and sync role',
    )[0];
    saveRoleBtn.props.onPress();
    roleTree = render(RoleEditBody, roleCreateProps);
    assert.match(textOf(roleTree), /belongs to a hidden upstream role/);

    // 3. SkillEditorBody create mode blocks hidden upstream skill slug ("hidden-triage")
    states = [];
    expectedHookOrder = null;
    const skillCreateProps = {
      originalName: null,
      kit: layeredKit,
      skills: layeredKit.skills,
      writable: true,
      hostModels: [],
      remoteUpdateNotice: null,
      rpc: (c: any, inp: any) => (globalThis as any).__uiHook.rpc(c, inp),
      compact: false,
      colors: FALLBACK_COLORS,
      closeHandlerRef: { current: null },
      onClose: () => {},
      onPublishBusyChange: () => {},
      onGitPublished: () => {},
      onPushHost: async () => ({ ok: true, message: 'ok' }),
      onReloadKit: async () => true,
      onApplyRemoteUpdate: () => {},
      onDismissRemoteUpdate: () => {},
      toast: { show: () => {}, error: () => {} },
    };
    let skillTree = render(SkillEditorBody, skillCreateProps);
    const slugInput = collect(skillTree, (el) => el.type === 'TextInput' && /code-review/.test(el.props.placeholder ?? ''))[0];
    slugInput.props.onChangeText('hidden-triage');
    skillTree = render(SkillEditorBody, skillCreateProps);
    const saveSkillBtn = collect(
      skillTree,
      (el) => el.type === 'Pressable' && el.props.accessibilityLabel === 'Save and sync skill',
    )[0];
    saveSkillBtn.props.onPress();
    skillTree = render(SkillEditorBody, skillCreateProps);
    assert.match(textOf(skillTree), /belongs to a hidden upstream skill/);
  } finally {
    rpcHandler = null;
    (globalThis as any).__uiHook.locale = prevLocale;
  }
});

test('Wave 2 P1-2, P1-3 & P1-4: Bounded parallel E2EE push (concurrency=4), single Git fetch on refreshAllNow, and 15s shared inspection cache skip cold-mount duplicate RPCs', async () => {
  clearSharedInspections();
  try {
    // 1. executeHostPushQueue runs with concurrency=4 and preserves deterministic order
    let inFlight = 0;
    let peakInFlight = 0;
    const targets = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].map((id) => ({ serverId: id, label: id }));
    const finalState = await executeHostPushQueue({
      targets,
      baseState: {
        phase: 'running',
        withGit: false,
        withFleetPush: true,
        gitStatus: 'idle',
        hostResults: [],
      },
      onPushHost: async (sid) => {
        inFlight++;
        peakInFlight = Math.max(peakInFlight, inFlight);
        // Deliberately finish later IDs faster to test deterministic ordering!
        const delay = sid === 'h1' ? 35 : sid === 'h2' ? 25 : 10;
        await new Promise((r) => setTimeout(r, delay));
        inFlight--;
        return { ok: sid !== 'h3', message: sid === 'h3' ? 'fail' : 'ok' };
      },
      onStateChange: () => {},
      t: createStaticTranslator('en'),
    });
    assert.equal(peakInFlight, 4, `expected bounded concurrency=4, got peak=${peakInFlight}`);
    assert.deepEqual(
      finalState.hostResults.map((x) => x.serverId),
      ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'],
      'hostResults must preserve deterministic target order',
    );
    assert.equal(finalState.hostResults[2].status, 'failed');

    // 1b. useFleetController.runBatchPush also runs bounded parallel pushes (concurrency=4) with deterministic failedServerIds order
    let batchInFlight = 0;
    let batchPeak = 0;
    const batchTargets = ['b1', 'b2', 'b3', 'b4', 'b5', 'b6'].map((id) =>
      makeHostModel({ serverId: id, label: id, online: true }),
    );
    rpcHandler = async (name, data) => {
      if (name === 'paseoshared.hub.hosts.list') {
        return {
          supported: true,
          self: { serverId: 'b1', label: 'b1' },
          hosts: batchTargets.map((m, idx) => ({
            registrationId: idx === 0 ? null : `reg_${m.host.serverId}`,
            serverId: m.host.serverId,
            label: m.host.label,
            status: 'online',
            enabled: true,
            isSelf: idx === 0,
          })),
          hubSource: { repository: TEST_REPO, branch: 'main', sourceRevision: 'd'.repeat(40), fetchedAt: '2026-12-06T02:00:00Z', error: null },
        };
      }
      if (name === 'paseoshared.hub.push.start') {
        return {
          jobId: `job_${data.targetServerId}`,
          targetServerId: data.targetServerId,
          status: 'running',
          startedAt: '2026-12-06T02:00:00Z',
        };
      }
      if (name === 'paseoshared.hub.push.status') {
        batchInFlight++;
        batchPeak = Math.max(batchPeak, batchInFlight);
        await new Promise((r) => setTimeout(r, data.targetServerId === 'b1' ? 30 : 12));
        batchInFlight--;
        const failed = data.targetServerId === 'b2' || data.targetServerId === 'b5';
        return {
          found: true,
          jobId: data.jobId,
          targetServerId: data.targetServerId,
          status: 'succeeded',
          updatedAt: '2026-12-06T02:00:01Z',
          result: {
            sourceRevision: 'd'.repeat(40),
            appliedOverrides: {},
            hubSource: null,
            observation: {
              serverId: data.targetServerId,
              status: failed ? 'failed' : 'applied',
              lastError: failed ? 'dial tcp timeout' : null,
              sourceRevision: 'd'.repeat(40),
              targetRevision: 'd'.repeat(40),
              lastSyncAt: '2026-12-06T02:00:00Z',
            },
            inspection: {
              inspectedAt: '2026-12-06T02:00:00Z',
              skillMounted: true,
              mcpEnabled: true,
              roleStatuses: [],
              detectedOverrides: {},
              autoMatchedOverrides: {},
              blockers: [],
              catalog: {},
            },
          },
        };
      }
      return {};
    };
    states = [];
    expectedHookOrder = null;
    let batchCtrl: any = null;
    function BatchHarness() {
      batchCtrl = useFleetController({
        rpc: (c, inp) => (globalThis as any).__uiHook.rpc(c, inp),
        policy: {
          status: 'ready',
          values: PolicySchema.parse({ repository: TEST_REPO }),
          revision: 'r1',
          saving: false,
          saveError: null,
          save: async () => true,
          reset: async () => true,
          reload: async () => {},
        },
        toast: { show: () => {}, error: () => {} },
        t: createStaticTranslator('en'),
      });
      return null;
    }
    render(BatchHarness, {});
    await batchCtrl.runBatchPush(batchTargets);
    render(BatchHarness, {});
    assert.equal(batchPeak, 4, `expected runBatchPush concurrency=4, got peak=${batchPeak}`);
    assert.deepEqual(
      batchCtrl.batchOutcome?.failedServerIds,
      ['b2', 'b5'],
      'runBatchPush must report failedServerIds in deterministic target order',
    );

    // 2. refreshAllNow awaits refreshKitFn first, then calls hubHostsListRpc({ refreshSnapshot: false }) (1 Git fetch, not 2!)
    const callOrder: string[] = [];
    rpcHandler = (name, data) => {
      if (name === 'paseoshared.hub.hosts.list') {
        callOrder.push(`hosts.list:refresh=${Boolean(data?.refreshSnapshot)}`);
        return {
          supported: true,
          self: { serverId: 'srv_1', label: 'hub' },
          hosts: [{ registrationId: null, serverId: 'srv_1', label: 'hub', status: 'online', enabled: true, isSelf: true }],
          hubSource: { repository: TEST_REPO, branch: 'main', sourceRevision: 'a'.repeat(40), fetchedAt: '2026-12-06T02:00:00Z', error: null },
        };
      }
      if (name === 'paseoshared.observation.list') return [];
      if (name === 'paseoshared.hub.inspect') {
        callOrder.push(`inspect:${data.targetServerId}`);
        return { inspectedAt: '2026-12-06T02:00:00Z', skillMounted: true, mcpEnabled: true, roleStatuses: [], detectedOverrides: {}, autoMatchedOverrides: {}, blockers: [], catalog: {} };
      }
      return {};
    };
    states = [];
    expectedHookOrder = null;
    let ctrl: any = null;
    function FleetHarness() {
      ctrl = useFleetController({
        rpc: (c, inp) => (globalThis as any).__uiHook.rpc(c, inp),
        policy: {
          status: 'ready',
          values: PolicySchema.parse({ repository: TEST_REPO }),
          revision: 'r1',
          saving: false,
          saveError: null,
          save: async () => true,
          reset: async () => true,
          reload: async () => {},
        },
        toast: { show: () => {}, error: () => {} },
        t: createStaticTranslator('en'),
      });
      return null;
    }
    render(FleetHarness, {});
    await ctrl.refreshAllNow(async () => {
      callOrder.push('kit.refresh');
      return makeSampleKit();
    });
    assert.equal(callOrder[0], 'kit.refresh');
    assert.equal(callOrder[1], 'hosts.list:refresh=false', 'refreshAllNow must not trigger a second Git fetch');

    // 3. P1-4: Fresh shared inspection published by SidebarObserver hydrates useFleetController and skips cold-mount duplicate hubInspectRpc
    const rev = 'b'.repeat(40);
    publishHubDirectoryUpdate({
      supported: true,
      self: { serverId: 'srv_cached', label: 'cached-box' },
      hosts: [{ registrationId: null, serverId: 'srv_cached', label: 'cached-box', status: 'online', enabled: true, isSelf: true }],
      hubSource: { repository: TEST_REPO, branch: 'main', sourceRevision: rev, fetchedAt: '2026-12-06T02:00:00Z', error: null },
    });
    publishSharedInspection(
      'srv_cached',
      {
        inspectedAt: '2026-12-06T02:00:00Z',
        skillMounted: true,
        mcpEnabled: true,
        roleStatuses: [{ id: 'r1', name: 'R1', state: 'synced', expectedProvider: 'codex', expectedModel: 'gpt-5.4', expectedThinking: null, installed: true, actualProvider: 'codex', actualModel: 'gpt-5.4', actualThinking: null, defaultAvailable: true }],
        detectedOverrides: {},
        autoMatchedOverrides: {},
        blockers: [],
        catalog: {},
      },
      rev,
    );
    const coldInspects: string[] = [];
    rpcHandler = (name, data) => {
      if (name === 'paseoshared.hub.inspect') {
        coldInspects.push(data.targetServerId);
      }
      return name === 'paseoshared.observation.list' ? [] : {};
    };
    states = [];
    expectedHookOrder = null;
    render(FleetHarness, {});
    assert.ok(ctrl.inspection.srv_cached, 'useFleetController must hydrate fresh inspection from observer-state');
    // Run effects (hydrates sharedHubDirectory -> hostSignature effect runs)
    for (const eff of effectCallbacks) eff();
    render(FleetHarness, {});
    for (const eff of effectCallbacks) eff();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(coldInspects.length, 0, 'cold-mount must skip redundant hubInspectRpc for freshly cached host');
  } finally {
    rpcHandler = null;
    clearSharedInspections();
  }
});

test('Wave 2 P1-7, P1-8, P1-9 & P1-10: Native SettingsScreen Studio CTA, DeviceManage 1-click Apply+Sync & calm >2 accordion, in-viewport footer Delete/Hide confirm, and SettingsView Upstream polish', async () => {
  const prevLocale = (globalThis as any).__uiHook.locale;
  (globalThis as any).__uiHook.locale = 'en';
  try {
    // 1. P1-7: index.client.tsx wires client.openScreen -> SettingsScreen Open Fleet Studio button
    let openedScreen: any = null;
    let RegisteredSettingsComp: any = null;
    contributeClient({
      addScreen: () => () => {},
      addSettingsScreen: (cfg: any) => {
        RegisteredSettingsComp = cfg.Component;
        return () => {};
      },
      addSidebarFooterItem: () => () => {},
      addCommandCenterItem: () => () => {},
      openScreen: (input: any) => {
        openedScreen = input;
      },
    } as any);
    settingsState = {
      status: 'ready',
      values: PolicySchema.parse({ repository: TEST_REPO }),
      revision: 'r1',
      saving: false,
      saveError: null,
      save: async () => true,
      reset: async () => true,
      reload: async () => {},
    };
    states = [];
    expectedHookOrder = null;
    const nativeSettingsTree = render(
      (p: any) => RegisteredSettingsComp(p),
      {},
      new Set([]), // allow SettingsScreen expansion inside wrapper
    );
    const openStudioAction = collect(
      nativeSettingsTree,
      (el) => el.type === 'SettingsAction' && el.props.actionLabel === 'Open Fleet Studio',
    )[0];
    assert.ok(openStudioAction, 'expected Open Fleet Studio CTA on native SettingsScreen');
    openStudioAction.props.onPress();
    assert.deepEqual(openedScreen, { screenId: 'manager' });

    // 2. P1-8: DeviceManageBody collapses >2 suggested blocked roles with compact summary,
    //    and primary Apply Suggested Models both stages AND triggers onApplyModelOverrides(patch) in 1 click!
    const threeSuggestedRoles = ['r1', 'r2', 'r3'].map((id) => ({
      id,
      name: `Role ${id.toUpperCase()}`,
      state: 'blocked',
      expectedProvider: 'codex',
      expectedModel: 'gpt-5.4-mini',
      installed: false,
      defaultAvailable: false,
      suggestedMatch: { provider: 'claude', model: 'claude-sonnet-4-6' },
    }));
    const calmBlockedModel = makeHostModel({
      serverId: 'srv_calm',
      label: 'win-3-blocked',
      online: true,
      catalog: { claude: [{ id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', thinkingOptions: [] }] },
      providers: [{ id: 'claude', label: 'Claude', available: true, defaultModeId: 'auto', modes: [{ id: 'auto', label: 'Auto' }] }],
      roleStatuses: threeSuggestedRoles,
    });
    const staged: Record<string, any> = {};
    let appliedPatchArg: any = undefined;
    let applyCalls = 0;
    states = [];
    expectedHookOrder = null;
    const devTree = render(DeviceManageBody, {
      initialTab: 'models',
      model: calmBlockedModel,
      kitSkills: ['paseo-engineering'],
      expectedMcpEnabled: true,
      policy: PolicySchema.parse({ repository: TEST_REPO }),
      policySaving: false,
      busyThis: undefined,
      batchBusy: false,
      note: undefined,
      hostOverrides: staged,
      anchorPrompt: null,
      closeHandlerRef: { current: null },
      compact: false,
      colors: FALLBACK_COLORS,
      onClose: () => {},
      onPush: () => {},
      onInspect: () => {},
      onToggleHubPush: () => {},
      onToggleExclude: () => {},
      onRemoveHubHost: () => {},
      onSetRoleOverride: (pid: string, patch: any) => {
        staged[pid] = patch;
      },
      onStageRestoreRoleDefault: () => {},
      onClearRoleOverride: () => {},
      onApplyModelOverrides: (patch?: any) => {
        applyCalls++;
        appliedPatchArg = patch;
      },
      onDiscardModelOverrides: () => {},
      onConfirmAnchor: () => {},
      onCancelAnchor: () => {},
      toast: { show: () => {}, error: () => {} },
    });
    // Calm accordion: >2 suggested blocked roles MUST be collapsed by default (0 ModelConfigForm expanded!)
    assert.equal(
      collect(devTree, (el) => el.type === ModelConfigForm).length,
      0,
      'must keep >2 suggested blocked roles collapsed by default',
    );
    assert.match(textOf(devTree), /Suggested: Claude · Claude Sonnet 4\.6/);

    // Secondary "Fill to Review" ONLY stages without calling onApplyModelOverrides
    const fillReviewBtn = collect(
      devTree,
      (el) => el.type === 'Pressable' && textOf(el).trim() === 'Fill to Review',
    )[0];
    assert.ok(fillReviewBtn);
    fillReviewBtn.props.onPress();
    assert.equal(Object.keys(staged).length, 3);
    assert.equal(applyCalls, 0);

    // Primary "Apply Suggested Models" stages AND calls onApplyModelOverrides(patch) in 1 click!
    const applyNowBtn = collect(
      devTree,
      (el) => el.type === 'Pressable' && textOf(el).trim() === 'Apply Suggested Models',
    )[0];
    assert.ok(applyNowBtn);
    applyNowBtn.props.onPress();
    assert.equal(applyCalls, 1);
    assert.equal(appliedPatchArg?.r1?.provider, 'claude');
    assert.equal(appliedPatchArg?.r3?.model, 'claude-sonnet-4-6');

    // 3. P1-9: RoleEditBody & SkillEditorBody render Delete/Hide confirm banner INSIDE sticky DetailPageLayout.footer with (count)
    const layeredKit = makeLayeredEnKit();
    const onlineHost = makeHostModel({ serverId: 'srv_f', label: 'box-1', online: true });
    states = [];
    expectedHookOrder = null;
    const roleDelProps = {
      roleId: 'private_qa',
      kit: layeredKit,
      writable: true,
      isCheckingWritable: false,
      hostModels: [onlineHost],
      fleetCatalog: makeSampleFleetCatalog(),
      rpc: (c: any, inp: any) => (globalThis as any).__uiHook.rpc(c, inp),
      compact: false,
      colors: FALLBACK_COLORS,
      closeHandlerRef: { current: null },
      onClose: () => {},
      onPublishBusyChange: () => {},
      onGitPublished: () => {},
      onPushHost: async () => ({ ok: true, message: 'ok' }),
      onClearHostRoleOverride: () => {},
      onReloadKit: async () => true,
      toast: { show: () => {}, error: () => {} },
    };
    let roleTree = render(RoleEditBody, roleDelProps, new Set(['DetailPageLayout', 'SettingsScreen', 'ModelConfigForm', 'FormSelectRow', 'PublishProgressPanel']));
    const delRoleBtn = collect(
      roleTree,
      (el) => el.type === 'Pressable' && el.props.accessibilityLabel === 'Delete role private_qa',
    )[0];
    // DetailPageLayout is stopped, so look inside layout.props.footer!
    let layoutNode = collect(roleTree, (el) => el.type === DetailPageLayout)[0];
    const footerDelBtn = collect(
      expandCustomTree(layoutNode.props.footer),
      (el) => el.type === 'Pressable' && el.props.accessibilityLabel === 'Delete role private_qa',
    )[0];
    assert.ok(footerDelBtn || delRoleBtn);
    (footerDelBtn ?? delRoleBtn).props.onPress();
    roleTree = render(RoleEditBody, roleDelProps, new Set(['DetailPageLayout', 'SettingsScreen', 'ModelConfigForm', 'FormSelectRow', 'PublishProgressPanel']));
    layoutNode = collect(roleTree, (el) => el.type === DetailPageLayout)[0];
    const roleFooterTxt = textOf(expandCustomTree(layoutNode.props.footer));
    assert.match(roleFooterTxt, /Delete role "Team QA Specialist"\?/, 'Delete confirm banner must render inside sticky footer');
    assert.match(roleFooterTxt, /Delete & Sync \(1\)/, 'Delete & Sync button must include device count');

    // Same for SkillEditorBody Hide confirm banner inside sticky footer
    states = [];
    expectedHookOrder = null;
    const skillHideProps = {
      originalName: 'upstream-eng',
      kit: layeredKit,
      skills: layeredKit.skills,
      writable: true,
      hostModels: [onlineHost],
      remoteUpdateNotice: null,
      rpc: (c: any, inp: any) => (globalThis as any).__uiHook.rpc(c, inp),
      compact: false,
      colors: FALLBACK_COLORS,
      closeHandlerRef: { current: null },
      onClose: () => {},
      onPublishBusyChange: () => {},
      onGitPublished: () => {},
      onPushHost: async () => ({ ok: true, message: 'ok' }),
      onReloadKit: async () => true,
      onApplyRemoteUpdate: () => {},
      onDismissRemoteUpdate: () => {},
      toast: { show: () => {}, error: () => {} },
    };
    let skillTree = render(SkillEditorBody, skillHideProps, new Set(['DetailPageLayout', 'SettingsScreen', 'PublishProgressPanel']));
    let skillLayout = collect(skillTree, (el) => el.type === DetailPageLayout)[0];
    const skillHideBtn = collect(
      expandCustomTree(skillLayout.props.footer),
      (el) => el.type === 'Pressable' && el.props.accessibilityLabel === 'Hide Upstream Item upstream-eng',
    )[0];
    assert.ok(skillHideBtn);
    skillHideBtn.props.onPress();
    skillTree = render(SkillEditorBody, skillHideProps, new Set(['DetailPageLayout', 'SettingsScreen', 'PublishProgressPanel']));
    skillLayout = collect(skillTree, (el) => el.type === DetailPageLayout)[0];
    const skillFooterTxt = textOf(expandCustomTree(skillLayout.props.footer));
    assert.match(skillFooterTxt, /Hide Upstream Item\?/, 'Hide confirm banner must render inside sticky footer');
    assert.match(skillFooterTxt, /Hide & Sync \(1\)/);

    // 4. P1-10: SettingsView Switch Upstream stays clean until values differ, and Disconnect offers Save to Repo Only
    let upstreamDirty = false;
    const settingsPayloads: any[] = [];
    rpcHandler = (name, data) => {
      if (name === 'paseoshared.hub.kit.publish') {
        settingsPayloads.push(data);
        return {
          ok: true,
          unchanged: false,
          previousRevision: data.baseRevision,
          newRevision: '9'.repeat(40),
          commitShortSha: '9999999',
          kit: layeredKit,
          hubSource: {
            repository: TEST_REPO,
            branch: 'main',
            sourceRevision: '9'.repeat(40),
            fetchedAt: '2026-12-06T02:00:00Z',
            error: null,
            profiles: layeredKit.profiles,
            skills: layeredKit.skills.map((s: any) => s.name),
            enablePaseoTools: true,
          },
        };
      }
      return data;
    };
    let pushedToHost = 0;
    const sProps = {
      kit: layeredKit,
      loading: false,
      loadError: null,
      writable: true,
      isCheckingWritable: false,
      revalidating: false,
      hostModels: [onlineHost],
      sourceEpoch: 0,
      rpc: (c: any, inp: any) => (globalThis as any).__uiHook.rpc(c, inp),
      compact: false,
      colors: FALLBACK_COLORS,
      onMcpDirtyChange: () => {},
      onUpstreamDirtyChange: (d: boolean) => {
        upstreamDirty = d;
      },
      onPolicyDirtyChange: () => {},
      onPublishBusyChange: () => {},
      onGitPublished: () => {},
      onPushHost: async () => {
        pushedToHost++;
        return { ok: true, message: 'ok' };
      },
      onTestAndRefreshGit: () => {},
      onReloadKit: async () => true,
      onPolicySaved: () => {},
      toast: { show: () => {}, error: () => {} },
    };
    states = [];
    expectedHookOrder = null;
    let sTree = render(SettingsView, sProps);
    const switchBtn = collect(
      sTree,
      (el) => el.type === 'Pressable' && textOf(el).trim() === 'Switch Upstream…',
    )[0];
    assert.ok(switchBtn);
    switchBtn.props.onPress();
    sTree = render(SettingsView, sProps);
    for (const eff of effectCallbacks) eff();
    assert.equal(upstreamDirty, false, 'merely opening Switch Upstream must NOT set activeUpstreamDirty');

    // Editing upstream repo URL marks upstreamDirty=true
    const upRepoInput = collect(
      sTree,
      (el) => el.type === 'TextInput' && el.props.accessibilityLabel === 'Upstream Repository',
    )[0];
    assert.ok(upRepoInput);
    upRepoInput.props.onChangeText('https://mirror.example.invalid/custom/kit.git');
    sTree = render(SettingsView, sProps);
    for (const eff of effectCallbacks) eff();
    assert.equal(upstreamDirty, true, 'changing Switch Upstream URL must set activeUpstreamDirty');

    // Close switch form and open Disconnect Upstream -> offers Keep & Save to Repo Only AND Drop & Save to Repo Only!
    const cancelSwitchBtn = collect(
      sTree,
      (el) => el.type === 'Pressable' && textOf(el).trim() === 'Cancel',
    )[0];
    cancelSwitchBtn.props.onPress();
    sTree = render(SettingsView, sProps);
    const discBtn = collect(
      sTree,
      (el) => el.type === 'Pressable' && textOf(el).trim() === 'Disconnect Upstream',
    )[0];
    discBtn.props.onPress();
    sTree = render(SettingsView, sProps);
    const keepRepoOnlyBtn = collect(
      sTree,
      (el) => el.type === 'Pressable' && textOf(el).trim() === 'Keep & Save to Repo Only',
    )[0];
    const dropRepoOnlyBtn = collect(
      sTree,
      (el) => el.type === 'Pressable' && textOf(el).trim() === 'Drop & Save to Repo Only',
    )[0];
    assert.ok(keepRepoOnlyBtn, 'expected Keep & Save to Repo Only when online hosts exist');
    assert.ok(dropRepoOnlyBtn, 'expected Drop & Save to Repo Only when online hosts exist and drop is allowed');
    keepRepoOnlyBtn.props.onPress();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(settingsPayloads.length, 1);
    assert.equal(settingsPayloads[0].extends, null);
    assert.equal(settingsPayloads[0].materializeOnDisconnect, true);
    assert.equal(pushedToHost, 0, 'Save to Repo Only disconnect must not push to hosts');
  } finally {
    rpcHandler = null;
    (globalThis as any).__uiHook.locale = prevLocale;
  }
});

test('UX Information Density: HostRow hides composite SHA, keeps healthy rows quiet, summarizes custom models cleanly, and shows muted trace on offline failure', () => {
  const compositeRev = `${'5ac449d'.padEnd(40, '0')}+${'28b3680'.padEnd(40, '0')}`;
  const policy = PolicySchema.parse({ repository: TEST_REPO });
  const makeRoleStatus = (id: string, adapted = false) => ({
    id,
    name: `Role ${id}`,
    expectedProvider: 'codex',
    expectedModel: 'gpt-5.4',
    installed: true,
    actualProvider: adapted ? 'antigravity' : 'codex',
    actualModel: adapted ? 'gemini-2.5-pro' : 'gpt-5.4',
    state: adapted ? ('adapted' as const) : ('synced' as const),
    defaultAvailable: true,
    autoMatch: null,
  });

  // 1. Healthy all-default host: single status dot, no composite SHA, no "角色就绪 · 全部默认"
  const healthyDefaultVm = deriveHostViewModel({
    host: { serverId: 'srv_ok', hasRealServerId: true, label: 'mac-studio', status: 'online', isSelf: false, registrationId: 'r_ok' },
    observation: {
      serverId: 'srv_ok',
      installedDigest: 'd1',
      sourceRevision: compositeRev,
      targetRevision: compositeRev,
      syncMode: 'hub_push',
      status: 'applied',
      lastSyncAt: '2026-12-06T15:00:00Z',
    },
    live: {
      inspectedAt: '2026-12-06T15:00:05Z',
      installedDigest: 'd1',
      skillMounted: true,
      mcpEnabled: true,
      roleStatuses: [makeRoleStatus('r1'), makeRoleStatus('r2')],
      detectedOverrides: {},
      blockers: [],
      catalog: {},
    },
    inspectState: { state: 'ready' },
    policy,
    hubProfilesCount: 2,
    fleetTargetRevision: compositeRev,
    fleetTargetObservedAt: '2026-12-06T15:00:00Z',
  });
  states = [];
  expectedHookOrder = null;
  const okTree = render(HostRow, {
    ...useFleetTranslation(),
    model: healthyDefaultVm,
    index: 0,
    compact: false,
    colors: FALLBACK_COLORS,
    policySaving: false,
    busyThis: undefined,
    batchBusy: false,
    note: undefined,
    onOpenManage: () => {},
    onPush: () => {},
    onInspect: () => {},
    onToggleExclude: () => {},
  });
  const okTxt = textOf(okTree);
  const okDots = collect(okTree, (el) => el.type === 'View' && el.props?.style?.borderRadius === 999);
  assert.equal(okDots.length, 1, 'HostRow must render only a single status dot');
  assert.match(okTxt, /已同步/);
  assert.doesNotMatch(okTxt, /5ac449d|28b3680/, 'HostRow must not leak composite SHA');
  assert.doesNotMatch(okTxt, /角色就绪|全部默认/);
  assert.match(okTxt, /上次同步/);

  // 2. Healthy host with custom overrides: concise count summary without repeating tag or role->model dump
  const adaptedVm = deriveHostViewModel({
    host: { serverId: 'srv_ad', hasRealServerId: true, label: 'win-box', status: 'online', isSelf: false, registrationId: 'r_ad' },
    observation: {
      serverId: 'srv_ad',
      installedDigest: 'd1',
      sourceRevision: compositeRev,
      targetRevision: compositeRev,
      syncMode: 'hub_push',
      status: 'applied',
      lastSyncAt: '2026-12-06T15:00:00Z',
    },
    live: {
      inspectedAt: '2026-12-06T15:00:05Z',
      installedDigest: 'd1',
      skillMounted: true,
      mcpEnabled: true,
      roleStatuses: [makeRoleStatus('r1', true), makeRoleStatus('r2', true)],
      detectedOverrides: {},
      blockers: [],
      catalog: {},
    },
    inspectState: { state: 'ready' },
    policy,
    hubProfilesCount: 2,
    fleetTargetRevision: compositeRev,
    fleetTargetObservedAt: '2026-12-06T15:00:00Z',
  });
  const adaptedTxt = textOf(
    render(HostRow, {
      ...useFleetTranslation(),
      model: adaptedVm,
      index: 1,
      compact: false,
      colors: FALLBACK_COLORS,
      policySaving: false,
      busyThis: undefined,
      batchBusy: false,
      note: undefined,
      onOpenManage: () => {},
      onPush: () => {},
      onInspect: () => {},
      onToggleExclude: () => {},
    }),
  );
  assert.match(adaptedTxt, /2 个角色使用本机模型/);
  assert.doesNotMatch(adaptedTxt, /gemini-2\.5-pro|项独立配置/);

  // 3. Offline host with stale historical lastError: shows muted "上次同步未完成" without stale error wall
  const offlineFailedVm = deriveHostViewModel({
    host: { serverId: 'srv_off', hasRealServerId: true, label: 'old-node', status: 'offline', isSelf: false, registrationId: 'r_off' },
    observation: {
      serverId: 'srv_off',
      installedDigest: 'd0',
      sourceRevision: 'da5a043'.padEnd(40, '0'),
      targetRevision: 'da5a043'.padEnd(40, '0'),
      syncMode: 'hub_push',
      status: 'failed',
      lastError: '目标设备缺少可用模型（旧角色A、旧角色B），请先检查该设备的 Provider 登录状态',
      lastSyncAt: '2026-12-03T02:19:00Z',
    },
    live: undefined,
    inspectState: undefined,
    policy,
    hubProfilesCount: 2,
    fleetTargetRevision: compositeRev,
    fleetTargetObservedAt: '2026-12-06T15:00:00Z',
  });
  const offlineTxt = textOf(
    render(HostRow, {
      ...useFleetTranslation(),
      model: offlineFailedVm,
      index: 2,
      compact: false,
      colors: FALLBACK_COLORS,
      policySaving: false,
      busyThis: undefined,
      batchBusy: false,
      note: undefined,
      onOpenManage: () => {},
      onPush: () => {},
      onInspect: () => {},
      onToggleExclude: () => {},
    }),
  );
  assert.match(offlineTxt, /离线/);
  assert.match(offlineTxt, /上次同步未完成/);
  assert.doesNotMatch(offlineTxt, /旧角色A|Provider 登录状态|da5a043/);
});

test('Background Sync Non-Blocking Navigation: single-device push and batch sync run in background while switching tabs or closing DeviceManageBody', async () => {
  const prevLocale = (globalThis as any).__uiHook.locale;
  (globalThis as any).__uiHook.locale = 'zh-CN';
  const revNew = '9'.repeat(40);
  const revOld = '1'.repeat(40);
  let resolvePush1: ((v: any) => void) | null = null;
  const cleanups: Array<() => void> = [];

  try {
    states = [];
    expectedHookOrder = null;
    toasts.length = 0;
    settingsState = {
      status: 'ready',
      values: PolicySchema.parse({ repository: TEST_REPO }),
      revision: 'rev_bg_nav',
      saving: false,
      save: async () => true,
      reload: async () => {},
    };
    rpcHandler = (name: string, data: Record<string, unknown>) => {
      if (name === 'paseoshared.hub.hosts.list') {
        return {
          supported: true,
          self: { serverId: 'srv_self', label: 'hub-host' },
          hosts: [
            { registrationId: 'r1', serverId: 'srv_self', label: 'hub-host', status: 'online', isSelf: true },
          ],
          hubSource: {
            repository: TEST_REPO,
            branch: 'main',
            sourceRevision: revNew,
            profiles: [{ id: 'role_a', name: 'Role A', provider: 'codex', model: 'gpt-5.4' }],
            skills: ['paseo-engineering'],
            enablePaseoTools: true,
          },
        };
      }
      if (name === 'paseoshared.observation.list') {
        return [
          {
            serverId: 'srv_self',
            installedDigest: 'd_old',
            sourceRevision: revOld,
            targetRevision: revNew,
            syncMode: 'hub_push',
            status: 'applied',
            lastSyncAt: '2026-12-06T12:00:00Z',
          },
        ];
      }
      if (name === 'paseoshared.hub.inspect') {
        return {
          inspectedAt: '2026-12-07T04:00:00Z',
          installedDigest: 'd_old',
          skillMounted: true,
          mcpEnabled: true,
          roleStatuses: [
            {
              id: 'role_a',
              name: 'Role A',
              expectedProvider: 'codex',
              expectedModel: 'gpt-5.4',
              installed: true,
              actualProvider: 'codex',
              actualModel: 'gpt-5.4',
              state: 'synced',
              defaultAvailable: true,
              autoMatch: null,
            },
          ],
          detectedOverrides: {},
          blockers: [],
          catalog: { codex: ['gpt-5.4'] },
        };
      }
      if (name === 'paseoshared.hub.kit.get') {
        return {
          ok: true,
          repository: TEST_REPO,
          branch: 'main',
          baseRevision: revNew,
          effectiveRevision: revNew,
          writable: true,
          writableStatus: 'writable',
          enablePaseoTools: true,
          profiles: [{ id: 'role_a', name: 'Role A', provider: 'codex', model: 'gpt-5.4' }],
          skills: [{ name: 'paseo-engineering', skillMd: '# Eng\n', companionFiles: [] }],
        };
      }
      if (name === 'paseoshared.hub.push.start') {
        return {
          jobId: 'job_bg_1',
          targetServerId: data.targetServerId,
          status: 'running',
          startedAt: '2026-12-06T12:00:00Z',
        };
      }
      if (name === 'paseoshared.hub.push.status') {
        return new Promise((resolve) => {
          resolvePush1 = resolve;
        }).then((res) => ({
          found: true,
          jobId: data.jobId,
          targetServerId: data.targetServerId,
          status: 'succeeded',
          updatedAt: '2026-12-06T12:00:01Z',
          result: {
            sourceRevision: revNew,
            appliedOverrides: {},
            inspection: null,
            hubSource: null,
            ...(res && typeof res === 'object' ? res : {}),
          },
        }));
      }
      return {};
    };

    // Mount Dashboard on devices tab and let initial effects load hosts + observations
    let tree = render(Dashboard, { params: { tab: 'devices' } });
    for (const eff of [...effectCallbacks]) {
      const fn = eff();
      if (typeof fn === 'function') cleanups.push(fn);
    }
    await new Promise((r) => setTimeout(r, 20));
    tree = render(Dashboard, { params: { tab: 'devices' } });

    // Open DeviceManageBody for hub-host
    const openManageBtn = collect(
      tree,
      (el) => el.type === 'Pressable' && /管理|hub-host/.test(textOf(el)),
    )[0];
    assert.ok(openManageBtn, 'expected device row pressable');
    openManageBtn.props.onPress();
    tree = render(Dashboard, { params: { tab: 'devices' } });

    const detailEl = collect(tree, (el) => el.type?.name === 'DeviceManageBody')[0];
    assert.ok(detailEl, 'expected DeviceManageBody open');

    // Trigger single-device push (stays in-flight in background until resolvePush1 is called!)
    detailEl.props.onPush();
    await new Promise((r) => setTimeout(r, 5));
    tree = render(Dashboard, { params: { tab: 'devices' } });
    assert.ok(resolvePush1, 'hubPushRpc should be in-flight');

    // Left rail must immediately show live background sync status ("后台同步中")
    assert.match(textOf(tree), /后台同步中/);

    // DeviceManageBody requestClose must NOT reject with busyCloseError while push runs in background!
    let closedCalled = false;
    const dmCheckStates = states;
    states = [];
    const dmTree = render(
      DeviceManageBody,
      {
        ...detailEl.props,
        busyThis: { operation: 'hub_push', label: '同步中' },
        onClose: () => {
          closedCalled = true;
        },
      },
      new Set(['DetailPageLayout', 'ModelConfigForm']),
    );
    const detailLayout = collect(dmTree, (el) => el.type?.name === 'DetailPageLayout')[0];
    assert.equal(
      detailLayout.props.backDisabled,
      false,
      'DeviceManageBody top-left Back button must NOT be disabled while hub_push runs in background',
    );
    detailLayout.props.onBack();
    assert.equal(closedCalled, true, 'DeviceManageBody back button must close immediately while push continues in background');
    states = dmCheckStates;

    // Switching left-rail tab to "同步设置" while push is still in-flight MUST SUCCEED with zero busySwitchError!
    toasts.length = 0;
    const settingsTabBtn = collect(
      tree,
      (el) => el.type === 'Pressable' && el.props.accessibilityLabel === '同步设置',
    )[0];
    assert.ok(settingsTabBtn, 'expected 同步设置 tab in rail');
    settingsTabBtn.props.onPress();
    tree = render(Dashboard, { params: { tab: 'devices' } });

    assert.equal(
      toasts.filter(([kind]) => kind === 'error').length,
      0,
      `switching tabs during background sync must emit zero error toasts, got: ${JSON.stringify(toasts)}`,
    );
    assert.equal(
      collect(tree, (el) => el.type?.name === 'SettingsView').length,
      1,
      'Dashboard must switch to SettingsView immediately while device sync runs in background',
    );
    assert.match(textOf(tree), /后台同步中/, 'SettingsView rail must continue showing background sync indicator');

    // Finish background push -> emits completion toast cleanly even after user switched to SettingsView!
    const resolveFn = resolvePush1 as any;
    resolvePush1 = null;
    resolveFn({
      observation: {
        serverId: 'srv_self',
        installedDigest: 'd_new',
        sourceRevision: revNew,
        targetRevision: revNew,
        syncMode: 'hub_push',
        status: 'applied',
        lastSyncAt: '2026-12-07T04:01:00Z',
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(
      toasts.some(([kind, msg]) => kind === 'show' && /hub-host/.test(msg)),
      `expected background completion toast for hub-host, got: ${JSON.stringify(toasts)}`,
    );
  } finally {
    for (const fn of cleanups) fn();
    if (resolvePush1) (resolvePush1 as any)({ observation: { serverId: 'srv_self', status: 'applied' } });
    rpcHandler = null;
    (globalThis as any).__uiHook.locale = prevLocale;
  }
});

test('plugin stable-release update notifier: zero sidebar noise, rail pill & mobile dot, copy/release-notes/0ms-dismiss, onboarding sink priority, and zero CJK in English', async () => {
  const { SidebarObserver } = await import('../client/sidebar-observer.tsx');
  const { SettingsScreen } = await import('../client/settings-screen.tsx');
  const { SettingsView } = await import('../client/settings-view.tsx');
  const { WorkspaceNavRail, WorkspaceCompactBar } = await import('../client/workspace-nav-rail.tsx');
  const {
    clearPluginUpdateClientCache,
    PluginUpdateRailPill,
    PluginUpdateSettingsCard,
    PluginVersionAboutCard,
    resolveSafeReleaseUrl,
  } = await import('../client/plugin-update-banner.tsx');
  const { FALLBACK_COLORS } = await import('../client/ui-primitives.tsx');

  const prevLocale = (globalThis as any).__uiHook.locale;
  const expandUpdateBoundaries = new Set([
    'RoleEditBody',
    'SkillEditorBody',
    'DeviceManageBody',
    'ModelConfigForm',
    'FormSelectRow',
    'PublishProgressPanel',
    'KitInitCard',
  ]);

  let mockVersionResponse: any = {
    currentVersion: '0.1.1',
    latestStableVersion: '0.1.1',
    updateAvailable: false,
    dismissedVersion: null,
    shouldNotify: false,
    checkedAt: '2026-12-07T08:00:00.000Z',
    fromCache: false,
    pluginId: 'paseo-fleet',
    installKind: 'managed_git',
    updateCommand: 'paseo plugin update paseo-fleet --ref v0.1.1',
    releaseUrl: 'https://github.com/Scrates1/paseo-fleet/releases',
    error: null,
  };
  const dismissCalls: Array<string | null> = [];
  const cleanups: Array<() => void> = [];
  const flushEffects = () => {
    for (const fn of [...effectCallbacks]) {
      const cleanup = fn();
      if (typeof cleanup === 'function') cleanups.push(cleanup);
    }
  };

  try {
    (globalThis as any).__uiHook.locale = 'zh-CN';
    clearPluginUpdateClientCache();
    states = [];
    expectedHookOrder = null;
    toasts.length = 0;
    copiedTexts.length = 0;

    settingsState = {
      status: 'ready',
      revision: 'r1',
      values: {
        repository: 'https://github.com/acme/shared-kit.git',
        branch: 'main',
        hubAutoPush: true,
        intervalMinutes: 15,
        excludedServerIds: [],
        hubPushPausedServerIds: [],
        locale: 'zh-CN',
      },
      save: async () => true,
      reload: async () => {},
      reset: async () => true,
    };

    rpcHandler = (name, data) => {
      if (name === 'paseoshared.hub.plugin.version') {
        if (data && 'dismissVersion' in data) {
          dismissCalls.push(data.dismissVersion);
          mockVersionResponse = {
            ...mockVersionResponse,
            dismissedVersion: data.dismissVersion,
            shouldNotify:
              Boolean(mockVersionResponse.updateAvailable) &&
              mockVersionResponse.latestStableVersion !== data.dismissVersion,
          };
        }
        return mockVersionResponse;
      }
      if (name === 'paseoshared.observation.list') return { items: [] };
      if (name === 'paseoshared.hub.hosts.list') {
        return {
          supported: true,
          hosts: [{ registrationId: null, serverId: 'srv_1', label: 'hub', status: 'online', enabled: true, isSelf: true }],
          source: { repository: 'https://github.com/acme/shared-kit.git', branch: 'main', sourceRevision: 'a'.repeat(40), fetchedAt: '2026-12-07T08:00:00Z', error: null },
        };
      }
      return {};
    };

    const rpc = (c: any, input: any) => (globalThis as any).__uiHook.rpc(c, input);

    // 1. Up-to-date (0.1.1 == 0.1.1): rail pill renders nothing!
    states = [];
    let pillTree = render(
      PluginUpdateRailPill,
      { rpc, colors: FALLBACK_COLORS, onOpenSettings: () => {} },
      expandUpdateBoundaries,
    );
    flushEffects();
    await new Promise((r) => setTimeout(r, 10));
    pillTree = render(
      PluginUpdateRailPill,
      { rpc, colors: FALLBACK_COLORS, onOpenSettings: () => {} },
      expandUpdateBoundaries,
    );
    assert.equal(pillTree, null, 'rail pill must render null when already on latest stable version');

    // 2. Global Paseo SidebarObserver & native SettingsScreen remain 100% free of plugin update prompts even when v0.1.2 is available!
    mockVersionResponse = {
      currentVersion: '0.1.1',
      latestStableVersion: '0.1.2',
      updateAvailable: true,
      dismissedVersion: null,
      shouldNotify: true,
      checkedAt: '2026-12-07T08:05:00.000Z',
      fromCache: false,
      pluginId: 'paseo-fleet',
      installKind: 'managed_git',
      updateCommand: 'paseo plugin update paseo-fleet --ref v0.1.2',
      releaseUrl: 'https://github.com/Scrates1/paseo-fleet/releases/tag/v0.1.2',
      error: null,
    };
    clearPluginUpdateClientCache();

    states = [];
    const sidebarTree = render(SidebarObserver, { openScreen: () => {} }, expandUpdateBoundaries);
    flushEffects();
    await new Promise((r) => setTimeout(r, 10));
    assert.doesNotMatch(textOf(sidebarTree), /v0\.1\.2|新版本|plugin update/i);

    states = [];
    const nativeSettingsTree = render(SettingsScreen, { openScreen: () => {} }, expandUpdateBoundaries);
    assert.doesNotMatch(textOf(nativeSettingsTree), /v0\.1\.2|新版本|plugin update/i);

    // 3. Desktop WorkspaceNavRail renders quiet accent pill (NOT danger red) and navigates to settings on click
    const navItems = [
      { id: 'roles', label: 'Agent 角色', compactLabel: '角色', icon: 'Users', group: 'workspace' },
      { id: 'settings', label: '同步设置', compactLabel: '设置', icon: 'Settings', group: 'config' },
    ] as const;
    let selectedNav: string | null = null;

    clearPluginUpdateClientCache();
    states = [];
    let railTree = render(
      WorkspaceNavRail,
      {
        ...useFleetTranslation(),
        ...useFleetTranslation(),
        activeNav: 'roles',
        navItems,
        fleetHealthSummary: { text: '1/1 已同步', tone: 'success', quiet: true },
        syncableTargetsCount: 0,
        batchPushUrgent: false,
        anyBusy: false,
        refreshing: false,
        rpc,
        colors: FALLBACK_COLORS,
        onSelectNav: (next: string) => {
          selectedNav = next;
        },
        onRefreshAll: () => {},
        onBatchPush: () => {},
      },
      expandUpdateBoundaries,
    );
    flushEffects();
    await new Promise((r) => setTimeout(r, 10));
    railTree = render(
      WorkspaceNavRail,
      {
        ...useFleetTranslation(),
        ...useFleetTranslation(),
        activeNav: 'roles',
        navItems,
        fleetHealthSummary: { text: '1/1 已同步', tone: 'success', quiet: true },
        syncableTargetsCount: 0,
        batchPushUrgent: false,
        anyBusy: false,
        refreshing: false,
        rpc,
        colors: FALLBACK_COLORS,
        onSelectNav: (next: string) => {
          selectedNav = next;
        },
        onRefreshAll: () => {},
        onBatchPush: () => {},
      },
      expandUpdateBoundaries,
    );
    assert.match(textOf(railTree), /有新版本 v0\.1\.2/);
    const railPillBtn = collect(
      railTree,
      (el) => el.type === 'Pressable' && /有新版本 v0\.1\.2/.test(textOf(el)),
    )[0];
    assert.ok(railPillBtn, 'expected desktop rail update pill button');
    const pillDots = collect(
      railPillBtn,
      (el) => el.type === 'View' && el.props?.style?.width === 6 && el.props?.style?.height === 6,
    );
    assert.equal(pillDots.length, 1);
    assert.equal(pillDots[0].props.style.backgroundColor, FALLBACK_COLORS.accent);
    assert.notEqual(pillDots[0].props.style.backgroundColor, FALLBACK_COLORS.statusDanger);
    railPillBtn.props.onPress();
    assert.equal(selectedNav, 'settings');

    // 4. Mobile WorkspaceCompactBar renders ONLY a 6px accent dot on the Settings tab (zero extra words)
    states = [];
    const compactTree = render(
      WorkspaceCompactBar,
      {
        ...useFleetTranslation(),
        ...useFleetTranslation(),
        activeNav: 'roles',
        navItems,
        fleetHealthSummary: { text: '1/1 已同步', tone: 'success', quiet: true },
        anyBusy: false,
        refreshing: false,
        rpc,
        colors: FALLBACK_COLORS,
        onSelectNav: () => {},
        onRefreshAll: () => {},
      },
      expandUpdateBoundaries,
    );
    const settingsCompactTab = collect(
      compactTree,
      (el) => el.type === 'Pressable' && el.props?.accessibilityLabel === '同步设置',
    )[0];
    assert.ok(settingsCompactTab);
    assert.equal(textOf(settingsCompactTab).trim(), '设置');
    const compactDots = collect(
      settingsCompactTab,
      (el) => el.type === 'View' && el.props?.accessibilityLabel === '有可用的插件更新',
    );
    assert.equal(compactDots.length, 1);
    assert.equal(compactDots[0].props.style.backgroundColor, FALLBACK_COLORS.accent);

    // 5. Onboarding sink rule: when needsInit === true, KitInitCard renders BEFORE PluginUpdateSettingsCard!
    const baseSettingsProps = {
      kit: null,
      loading: false,
      loadError: null,
      writable: true,
      isCheckingWritable: false,
      revalidating: false,
      needsInit: true,
      initKind: 'empty_repo' as const,
      hostModels: [],
      sourceEpoch: 1,
      rpc,
      compact: false,
      colors: FALLBACK_COLORS,
      onMcpDirtyChange: () => {},
      onPolicyDirtyChange: () => {},
      onPublishBusyChange: () => {},
      onGitPublished: () => {},
      onPushHost: async () => ({ ok: true }),
      onTestAndRefreshGit: () => {},
      onInitRepo: async () => true,
      onReloadKit: async () => true,
      onPolicySaved: () => {},
      toast: {
        show: (m: string) => toasts.push(['show', m]),
        error: (m: string) => toasts.push(['error', m]),
      },
    };
    states = [];
    const onboardingSettingsTree = render(SettingsView, baseSettingsProps, expandUpdateBoundaries);
    const orderedNodes = collect(
      onboardingSettingsTree,
      (el) =>
        el.type?.name === 'KitInitCard' ||
        (el.type === 'Text' && typeof el.props?.children === 'string' && /Paseo Fleet v0\.1\.2 已发布/.test(el.props.children)),
    );
    assert.equal(orderedNodes.length, 2);
    assert.equal(
      orderedNodes[0].type?.name,
      'KitInitCard',
      'Onboarding KitInitCard must appear above PluginUpdateSettingsCard during newcomer setup',
    );

    // 6. Actionable Settings card: Copy Command + ExternalLink + 0ms optimistic Dismiss + preserved in bottom About row
    states = [];
    copiedTexts.length = 0;
    toasts.length = 0;
    let cardTree = render(
      PluginUpdateSettingsCard,
      { rpc, compact: false, colors: FALLBACK_COLORS, toast: baseSettingsProps.toast },
      expandUpdateBoundaries,
    );
    assert.match(textOf(cardTree), /Paseo Fleet v0\.1\.2 已发布/);
    assert.match(textOf(cardTree), /当前 v0\.1\.1/);
    assert.match(textOf(cardTree), /paseo plugin update paseo-fleet --ref v0\.1\.2/);

    const extLink = collect(cardTree, (el) => el.type === 'ExternalLink')[0];
    assert.ok(extLink, 'expected ExternalLink for Release Notes');
    assert.equal(extLink.props.href, 'https://github.com/Scrates1/paseo-fleet/releases/tag/v0.1.2');

    const copyBtn = collect(
      cardTree,
      (el) => el.type === 'Pressable' && el.props?.accessibilityLabel === '复制插件更新命令',
    )[0];
    assert.ok(copyBtn, 'expected Copy Command button');
    copyBtn.props.onPress();
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(copiedTexts, ['paseo plugin update paseo-fleet --ref v0.1.2']);
    cardTree = render(
      PluginUpdateSettingsCard,
      { rpc, compact: false, colors: FALLBACK_COLORS, toast: baseSettingsProps.toast },
      expandUpdateBoundaries,
    );
    assert.match(textOf(cardTree), /已复制 ✓/);

    const dismissBtn = collect(
      cardTree,
      (el) => el.type === 'Pressable' && el.props?.accessibilityLabel === '忽略 v0.1.2 更新提醒',
    )[0];
    assert.ok(dismissBtn, 'expected Skip This Version button');
    dismissBtn.props.onPress();

    // 0ms optimistic hide before awaiting RPC!
    cardTree = render(
      PluginUpdateSettingsCard,
      { rpc, compact: false, colors: FALLBACK_COLORS, toast: baseSettingsProps.toast },
      expandUpdateBoundaries,
    );
    assert.equal(cardTree, null, 'PluginUpdateSettingsCard must vanish in 0ms upon dismissal');
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(dismissCalls, ['0.1.2']);

    // Bottom About card STILL keeps the upgrade command & Release Notes reachable after dismissal!
    states = [];
    const aboutAfterDismiss = render(
      PluginVersionAboutCard,
      { rpc, compact: false, colors: FALLBACK_COLORS, toast: baseSettingsProps.toast },
      expandUpdateBoundaries,
    );
    assert.match(textOf(aboutAfterDismiss), /最新正式版为 v0\.1\.2/);
    assert.match(textOf(aboutAfterDismiss), /paseo plugin update paseo-fleet --ref v0\.1\.2/);

    // 7. Releasing v0.1.3 automatically re-notifies even though v0.1.2 was dismissed, and English locale has ZERO CJK!
    (globalThis as any).__uiHook.locale = 'en';
    mockVersionResponse = {
      ...mockVersionResponse,
      latestStableVersion: '0.1.3',
      dismissedVersion: '0.1.2',
      shouldNotify: true,
      updateCommand: 'paseo plugin update paseo-fleet --ref v0.1.3',
      releaseUrl: 'https://github.com/Scrates1/paseo-fleet/releases/tag/v0.1.3',
    };
    clearPluginUpdateClientCache();
    states = [];
    let enCardTree = render(
      PluginUpdateSettingsCard,
      { rpc, compact: false, colors: FALLBACK_COLORS, toast: baseSettingsProps.toast },
      expandUpdateBoundaries,
    );
    flushEffects();
    await new Promise((r) => setTimeout(r, 10));
    enCardTree = render(
      PluginUpdateSettingsCard,
      { rpc, compact: false, colors: FALLBACK_COLORS, toast: baseSettingsProps.toast },
      expandUpdateBoundaries,
    );
    const enText = textOf(enCardTree);
    assert.match(enText, /Paseo Fleet v0\.1\.3 Available/);
    assert.doesNotMatch(enText, /[\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/);

    // 8. Audit regressions: strict URL prefix boundary + offline manual Check for Updates with cached update toasts offline error (never false positive)
    assert.equal(
      resolveSafeReleaseUrl('https://github.com/Scrates1/paseo-fleet/releases@evil.com', '0.1.3'),
      'https://github.com/Scrates1/paseo-fleet/releases/tag/v0.1.3',
    );
    assert.equal(
      resolveSafeReleaseUrl('https://github.com/Scrates1/paseo-fleet/releases-evil/tag/v0.1.3', '0.1.3'),
      'https://github.com/Scrates1/paseo-fleet/releases/tag/v0.1.3',
    );

    mockVersionResponse = {
      ...mockVersionResponse,
      latestStableVersion: '0.1.3',
      updateAvailable: true,
      shouldNotify: true,
      fromCache: true,
      error: 'Remote tag check failed',
    };
    toasts.length = 0;
    states = [];
    const aboutOfflineTree = render(
      PluginVersionAboutCard,
      { rpc, compact: false, colors: FALLBACK_COLORS, toast: baseSettingsProps.toast },
      expandUpdateBoundaries,
    );
    const checkBtn = collect(
      aboutOfflineTree,
      (el) => el.type === 'Pressable' && el.props?.accessibilityLabel === 'Check for Paseo Fleet plugin updates',
    )[0];
    assert.ok(checkBtn, 'expected Check for Updates button');
    checkBtn.props.onPress();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0][0], 'error');
    assert.match(toasts[0][1], /Could not reach GitHub/i);
  } finally {
    for (const fn of cleanups) fn();
    clearPluginUpdateClientCache();
    rpcHandler = null;
    (globalThis as any).__uiHook.locale = prevLocale;
  }
});

test('Zero-flash Dashboard mount from SidebarObserver: Frame-0 renders 3/4 在线已同步 with zero SettingsCard skeleton, zero false attention banner, zero 同步全部 (3) flash, and zero 同步最新 header jitter', async () => {
  const { writeKitClientCache } = await import('../client/kit-store.ts');
  const prevLocale = (globalThis as any).__uiHook.locale;
  const cleanups: Array<() => void> = [];
  const flushEffects = () => {
    for (const fn of [...effectCallbacks]) {
      const cleanup = fn();
      if (typeof cleanup === 'function') cleanups.push(cleanup);
    }
  };

  try {
    (globalThis as any).__uiHook.locale = 'zh-CN';
    clearKitClientCache();
    const rev = 'c'.repeat(40);
    const sampleKit = makeSampleKit({ baseRevision: rev });

    const hosts = [
      { registrationId: null, serverId: 'srv_1', label: 'hub-1', status: 'online', enabled: true, isSelf: true },
      { registrationId: 'r2', serverId: 'srv_2', label: 'node-2', status: 'online', enabled: true, isSelf: false },
      { registrationId: 'r3', serverId: 'srv_3', label: 'node-3', status: 'online', enabled: true, isSelf: false },
      { registrationId: 'r4', serverId: 'srv_4', label: 'node-4', status: 'offline', enabled: true, isSelf: false },
    ];
    const syncedObs = ['srv_1', 'srv_2', 'srv_3', 'srv_4'].map((sid) => ({
      serverId: sid,
      installedDigest: 'dig_ok',
      sourceRevision: rev,
      targetRevision: rev,
      syncMode: 'hub_push',
      status: 'applied',
      lastSyncAt: '2026-12-07T09:00:00Z',
      lastObservedAt: '2026-12-07T09:00:00Z',
    }));

    settingsState = {
      status: 'ready',
      revision: 'r1',
      values: PolicySchema.parse({ repository: TEST_REPO }),
      save: async () => true,
      reload: async () => {},
      reset: async () => true,
    };

    rpcHandler = (name) => {
      if (name === 'paseoshared.hub.hosts.list') {
        return {
          supported: true,
          self: { serverId: 'srv_1', label: 'hub-1' },
          hosts,
          hubSource: {
            repository: TEST_REPO,
            branch: 'main',
            sourceRevision: rev,
            fetchedAt: '2026-12-07T09:00:00Z',
            error: null,
            profiles: sampleKit.profiles,
            skills: ['paseo-auto-dev', 'code-review'],
            enablePaseoTools: true,
          },
        };
      }
      if (name === 'paseoshared.observation.list') {
        return syncedObs;
      }
      if (name === 'paseoshared.hub.inspect') {
        return {
          inspectedAt: '2026-12-07T09:00:01Z',
          installedDigest: 'dig_ok',
          skillMounted: true,
          mcpEnabled: true,
          roleStatuses: sampleKit.profiles.map((p: any) => ({
            id: p.id,
            name: p.name,
            state: 'synced',
            expectedProvider: p.provider,
            expectedModel: p.model,
            expectedThinking: p.thinkingOptionId ?? null,
            installed: true,
            actualProvider: p.provider,
            actualModel: p.model,
            actualThinking: p.thinkingOptionId ?? null,
            defaultAvailable: true,
          })),
          detectedOverrides: {},
          autoMatchedOverrides: {},
          blockers: [],
          catalog: {},
        };
      }
      if (name === 'paseoshared.hub.kit.get') {
        return sampleKit;
      }
      return {};
    };

    // 1. SidebarObserver runs in background while Dashboard is closed
    states = [];
    expectedHookOrder = null;
    render(SidebarObserver, { openScreen: () => {} });
    flushEffects();
    await new Promise((r) => setTimeout(r, 25));

    // Pre-populate kitClientCache as if opened previously in session
    const sourceKey = `${TEST_REPO}|main||1`;
    writeKitClientCache(sourceKey, sampleKit);

    // 2. User clicks "共享配置" -> Dashboard mounts fresh!
    // Even if useSettings(policySettings) starts in { status: 'loading' } on Frame 0 AND observationListRpc is delayed:
    settingsState = { status: 'loading' };
    let delayedObsResolve: ((v: any) => void) | null = null;
    rpcHandler = (name) => {
      if (name === 'paseoshared.observation.list') {
        return new Promise((r) => {
          delayedObsResolve = r;
        });
      }
      if (name === 'paseoshared.hub.kit.get') {
        return sampleKit;
      }
      return {};
    };

    states = [];
    const frame0Tree = render(Dashboard, { layout: { compact: false, platform: 'web' } });
    const frame0Text = textOf(frame0Tree);

    // Frame 0 MUST immediately show the full synced workspace with ZERO transient flashes:
    assert.doesNotMatch(frame0Text, /正在加载共享配置与设备状态/, 'must not flash SettingsCard loading skeleton');
    assert.doesNotMatch(frame0Text, /需要处理/, 'must not flash false middle needsAttention warning banner');
    assert.doesNotMatch(frame0Text, /同步全部/, 'must not flash 同步全部 (3) button at bottom-left when devices are already synced');
    assert.doesNotMatch(frame0Text, /同步最新/, 'must not flash 同步最新… next to Agent 角色 on background SWR');
    assert.match(frame0Text, /3\/4 在线已同步/, 'Frame 0 must immediately display green 3/4 在线已同步');
    assert.match(frame0Text, /自动开发·协调/, 'Frame 0 must immediately display cached roles');

    if (delayedObsResolve) (delayedObsResolve as any)(syncedObs);
  } finally {
    for (const fn of cleanups) fn();
    clearKitClientCache();
    rpcHandler = null;
    (globalThis as any).__uiHook.locale = prevLocale;
  }
});

test('Holistic audit regressions [P0-1], [P1-1], [P1-2], [P1-4] & [P2-2]: rpc/policy cache isolation, unsupported Hub reset, deleted-host pruning, Frame-0 unsettled race gate (Roles + Devices), checkDisabled manual toast, fresh Stage-2 refs, stable rail footer, and active Roles click during background sync', async () => {
  const {
    clearSharedObserverState,
    ensureObserverRpcBound,
    getFreshSharedInspections,
    getSharedHubDirectory,
    getSharedObservations,
    publishObservationSnapshot,
    publishObservationUpdate,
    publishSharedPolicy,
  } = await import('../client/observer-state.ts');
  const { readKitClientCache, writeKitClientCache } = await import('../client/kit-store.ts');
  const {
    PluginVersionAboutCard,
    clearPluginUpdateClientCache,
  } = await import('../client/plugin-update-banner.tsx');
  const { WorkspaceNavRail } = await import('../client/workspace-nav-rail.tsx');
  const { useKitPublishController } = await import('../client/use-kit-publish.ts');

  const prevLocale = (globalThis as any).__uiHook.locale;
  const prevRpcIdentity = (globalThis as any).__uiHook.rpcIdentity;
  const cleanups: Array<() => void> = [];
  const flushEffects = () => {
    for (const fn of [...effectCallbacks]) {
      const cleanup = fn();
      if (typeof cleanup === 'function') cleanups.push(cleanup);
    }
  };

  try {
    (globalThis as any).__uiHook.locale = 'zh-CN';
    clearKitClientCache();
    clearPluginUpdateClientCache();

    // 1. [P0-1a] Rpc identity switch clears observer-state AND kitClientCache
    const rpcHubA: any = async () => ({});
    const rpcHubB: any = async () => ({});
    const revA = '1'.repeat(40);
    const kitA = makeSampleKit({ baseRevision: revA });

    ensureObserverRpcBound(rpcHubA);
    writeKitClientCache(`${TEST_REPO}|main||1`, kitA);
    publishHubDirectoryUpdate({
      supported: true,
      self: { serverId: 'srv_a1', label: 'hub-a' },
      hosts: [{ registrationId: null, serverId: 'srv_a1', label: 'hub-a', status: 'online', enabled: true, isSelf: true }],
      hubSource: { repository: TEST_REPO, branch: 'main', sourceRevision: revA, fetchedAt: '2026-12-07T10:00:00Z', error: null },
    });
    publishSharedInspection(
      'srv_a1',
      {
        inspectedAt: '2026-12-07T10:00:00Z',
        skillMounted: true,
        mcpEnabled: true,
        roleStatuses: [],
        detectedOverrides: {},
        autoMatchedOverrides: {},
        blockers: [],
        catalog: {},
      },
      revA,
    );
    publishObservationSnapshot([{ serverId: 'srv_a1', status: 'applied', sourceRevision: revA }]);

    assert.ok(readKitClientCache(`${TEST_REPO}|main||1`));
    assert.ok(getSharedHubDirectory()?.supported);
    assert.ok(getFreshSharedInspections()[`srv_a1`]);
    assert.equal(getSharedObservations().loaded, true);

    const switched = ensureObserverRpcBound(rpcHubB);
    assert.equal(switched, true, 'switching rpc identity must trigger observer + kit reset');
    assert.equal(readKitClientCache(`${TEST_REPO}|main||1`), null, 'kitClientCache must be cleared on rpc switch');
    assert.equal(getSharedHubDirectory(), null, 'sharedHubDirectory must be cleared on rpc switch');
    assert.deepEqual(getFreshSharedInspections(), {}, 'sharedInspections must be cleared on rpc switch');
    assert.equal(getSharedObservations().loaded, false, 'sharedObservations must reset on rpc switch');
    assert.deepEqual(getSharedObservations().records, {});

    // 2. [P0-1b] publishSharedPolicy invalidates stale Repo A directory/inspections/kitCache when repository/branch/locale changes
    const repoB = 'https://example.invalid/acme/repo-b.git';
    publishSharedPolicy(PolicySchema.parse({ repository: TEST_REPO, branch: 'main' }));
    writeKitClientCache(`${TEST_REPO}|main||1`, kitA);
    publishHubDirectoryUpdate({
      supported: true,
      self: { serverId: 'srv_a1', label: 'hub-a' },
      hosts: [{ registrationId: null, serverId: 'srv_a1', label: 'hub-a', status: 'online', enabled: true, isSelf: true }],
      hubSource: { repository: TEST_REPO, branch: 'main', sourceRevision: revA, fetchedAt: '2026-12-07T10:00:00Z', error: null },
    });
    publishSharedInspection(
      'srv_a1',
      {
        inspectedAt: '2026-12-07T10:00:00Z',
        skillMounted: true,
        mcpEnabled: true,
        roleStatuses: [],
        detectedOverrides: {},
        autoMatchedOverrides: {},
        blockers: [],
        catalog: {},
      },
      revA,
    );
    const invalidated = publishSharedPolicy(PolicySchema.parse({ repository: repoB, branch: 'main' }));
    assert.equal(invalidated, true);
    assert.equal(getSharedHubDirectory(), null, 'Repo A sharedHubDirectory must be cleared when policy switches to Repo B');
    assert.deepEqual(getFreshSharedInspections(), {}, 'Repo A inspections must be cleared when policy switches to Repo B');
    assert.equal(readKitClientCache(`${TEST_REPO}|main||1`), null, 'Repo A kit cache must be cleared on policy switch');

    // 3. [P0-1c] publishHubDirectoryUpdate({ supported: false }) clears supported Hub A fleet state instead of returning early
    publishHubDirectoryUpdate({
      supported: true,
      self: { serverId: 'srv_a1', label: 'hub-a' },
      hosts: [{ registrationId: null, serverId: 'srv_a1', label: 'hub-a', status: 'online', enabled: true, isSelf: true }],
      hubSource: { repository: repoB, branch: 'main', sourceRevision: revA, fetchedAt: '2026-12-07T10:00:00Z', error: null },
    });
    publishObservationSnapshot([{ serverId: 'srv_a1', status: 'applied' }]);
    publishHubDirectoryUpdate({ supported: false, self: null, hosts: [], hubSource: null });
    assert.equal(getSharedHubDirectory()?.supported, false);
    assert.deepEqual(getFreshSharedInspections(), {});
    assert.deepEqual(getSharedObservations().records, {});
    assert.equal(getSharedObservations().loaded, true);

    // 4. [P0-1d] publishObservationSnapshot never resurrects deleted hosts & respects validIds.size === 0
    publishObservationUpdate({ serverId: 'srv_deleted', status: 'applied', lastObservedAt: '2026-12-07T10:00:00Z' });
    publishObservationUpdate({ serverId: 'srv_alive', status: 'applied', lastObservedAt: '2026-12-07T10:05:00Z' });
    publishObservationSnapshot([
      { serverId: 'srv_alive', status: 'applied', lastObservedAt: '2026-12-07T10:01:00Z' },
    ]);
    assert.equal('srv_deleted' in getSharedObservations().records, false, 'deleted host omitted from observationListRpc must be pruned');
    assert.equal(
      getSharedObservations().records.srv_alive?.lastObservedAt,
      '2026-12-07T10:05:00Z',
      'monotonic newer timestamp for surviving host must be preserved',
    );
    publishObservationSnapshot(
      [{ serverId: 'srv_alive', status: 'applied', lastObservedAt: '2026-12-07T10:06:00Z' }],
      new Set<string>(),
    );
    assert.deepEqual(
      getSharedObservations().records,
      {},
      'empty validIds set (0 hosts remaining) must prune all stale observations',
    );

    // 5. [P1-1] Frame-0 race window when sharedHubDirectory (supported: true) settles 20ms BEFORE observationListRpc:
    //    BOTH Roles tab AND Synced Devices tab must render zero red dot, zero yellow banner, zero 同步全部 (3), and zero 待首次同步 flash!
    clearSharedObserverState();
    clearKitClientCache();
    const raceHosts = [
      { registrationId: null, serverId: 'srv_1', label: 'hub-1', status: 'online', enabled: true, isSelf: true },
      { registrationId: 'r2', serverId: 'srv_2', label: 'node-2', status: 'online', enabled: true, isSelf: false },
      { registrationId: 'r3', serverId: 'srv_3', label: 'node-3', status: 'online', enabled: true, isSelf: false },
    ];
    settingsState = {
      status: 'ready',
      revision: 'r1',
      values: PolicySchema.parse({ repository: TEST_REPO }),
      saving: false,
      saveError: null,
      save: async () => true,
      reload: async () => {},
      reset: async () => true,
    };
    publishSharedPolicy(settingsState.values);
    publishHubDirectoryUpdate({
      supported: true,
      self: { serverId: 'srv_1', label: 'hub-1' },
      hosts: raceHosts,
      hubSource: {
        repository: TEST_REPO,
        branch: 'main',
        sourceRevision: revA,
        fetchedAt: '2026-12-07T10:10:00Z',
        error: null,
        profiles: kitA.profiles,
        skills: ['paseo-auto-dev', 'code-review'],
        enablePaseoTools: true,
      },
    });
    writeKitClientCache(`${TEST_REPO}|main||1`, kitA);
    assert.equal(getSharedObservations().loaded, false, 'precondition: hubDirectory ready before observationListRpc');

    let resolveRaceObs: ((rows: any[]) => void) | null = null;
    rpcHandler = (name) => {
      if (name === 'paseoshared.observation.list') {
        return new Promise((r) => {
          resolveRaceObs = r;
        });
      }
      if (name === 'paseoshared.hub.hosts.list') {
        return getSharedHubDirectory();
      }
      if (name === 'paseoshared.hub.kit.get') {
        return kitA;
      }
      if (name === 'paseoshared.hub.inspect') {
        return {
          inspectedAt: '2026-12-07T10:10:01Z',
          installedDigest: 'dig_ok',
          skillMounted: true,
          mcpEnabled: true,
          roleStatuses: kitA.profiles.map((p: any) => ({
            id: p.id,
            name: p.name,
            state: 'synced',
            expectedProvider: p.provider,
            expectedModel: p.model,
            expectedThinking: p.thinkingOptionId ?? null,
            installed: true,
            actualProvider: p.provider,
            actualModel: p.model,
            actualThinking: p.thinkingOptionId ?? null,
            defaultAvailable: true,
          })),
          detectedOverrides: {},
          autoMatchedOverrides: {},
          blockers: [],
          catalog: {},
        };
      }
      return {};
    };

    // 5a. Frame 0 on default Roles tab
    states = [];
    expectedHookOrder = null;
    const raceRolesFrame0 = render(Dashboard, { layout: { compact: false, platform: 'web' } });
    const raceRolesText = textOf(raceRolesFrame0);
    assert.match(raceRolesText, /检查中…/, 'Frame 0 must show calm 检查中… while observations are still in-flight');
    assert.doesNotMatch(raceRolesText, /需处理|需要处理/, 'Frame 0 must not flash false Needs Attention count or banner');
    assert.doesNotMatch(raceRolesText, /同步全部/, 'Frame 0 must not flash 同步全部 (3) button');

    // 5b. Frame 0 opening directly on Synced Devices tab (`params: { tab: 'devices' }`)
    states = [];
    const raceDevicesFrame0 = render(Dashboard, {
      layout: { compact: false, platform: 'web' },
      params: { tab: 'devices' },
    });
    const raceDevicesText = textOf(raceDevicesFrame0);
    assert.match(raceDevicesText, /hub-1/);
    assert.doesNotMatch(raceDevicesText, /待首次同步|首次同步|同步全部|需处理/, 'DevicesView Frame 0 must be 100% zero-flash while observations settle');

    // Once observationListRpc resolves, Dashboard transitions directly to 3/3 已同步!
    flushEffects();
    assert.ok(resolveRaceObs);
    (resolveRaceObs as (rows: any[]) => void)(
      ['srv_1', 'srv_2', 'srv_3'].map((sid) => ({
        serverId: sid,
        installedDigest: 'dig_ok',
        sourceRevision: revA,
        targetRevision: revA,
        syncMode: 'hub_push',
        status: 'applied',
        lastSyncAt: '2026-12-07T10:10:00Z',
        lastObservedAt: '2026-12-07T10:10:00Z',
      })),
    );
    await new Promise((r) => setTimeout(r, 15));
    const settledDevicesTree = render(Dashboard, {
      layout: { compact: false, platform: 'web' },
      params: { tab: 'devices' },
    });
    assert.match(textOf(settledDevicesTree), /3\/3 已同步/);

    // 6. [P1-2] Manual Check for Updates when PASEO_FLEET_DISABLE_UPDATE_CHECK=1 shows honest checkDisabledToast
    clearPluginUpdateClientCache();
    toasts.length = 0;
    const disabledUpdateRpc: any = async (contract: any) => {
      if (contract.name === 'paseoshared.hub.plugin.version') {
        return {
          currentVersion: '0.1.1',
          latestStableVersion: null,
          updateAvailable: false,
          dismissedVersion: null,
          shouldNotify: false,
          checkedAt: null,
          fromCache: false,
          pluginId: 'paseo-fleet',
          installKind: 'managed_git',
          updateCommand: 'paseo plugin update paseo-fleet --yes',
          releaseUrl: 'https://github.com/Scrates1/paseo-fleet/releases',
          error: null,
          checkDisabled: true,
        };
      }
      return {};
    };
    const expandAbout = new Set(
      [...STATEFUL_BOUNDARIES].filter((name) => name !== 'PluginVersionAboutCard'),
    );
    states = [];
    const aboutTree = render(
      PluginVersionAboutCard,
      {
        rpc: disabledUpdateRpc,
        compact: false,
        colors: FALLBACK_COLORS,
        toast: {
          show: (m: string) => toasts.push(['show', m]),
          error: (m: string) => toasts.push(['error', m]),
        },
      },
      expandAbout,
    );
    const manualCheckBtn = collect(
      aboutTree,
      (el) => el.type === 'Pressable' && el.props?.accessibilityLabel === '检查 Paseo Fleet 插件更新',
    )[0];
    assert.ok(manualCheckBtn);
    manualCheckBtn.props.onPress();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0][0], 'show');
    assert.match(toasts[0][1], /PASEO_FLEET_DISABLE_UPDATE_CHECK=1/);
    assert.doesNotMatch(toasts[0][1], /已是最新正式版/);

    // 7. [P1-4a] useFleetController.pushHostDetailed waiting behind prevInFlight reads fresh confirmedAnchorsRef & overridesRef
    clearKitClientCache();
    let releaseFirstPush: (() => void) | null = null;
    const pushInputs: any[] = [];
    const pushTestRpc: any = async (contract: any, input: any) => {
      if (contract.name === 'paseoshared.hub.push.start') {
        pushInputs.push(input);
        const idx = pushInputs.length;
        return {
          jobId: `job_wait_${idx}`,
          targetServerId: input.targetServerId,
          status: 'running',
          startedAt: '2026-12-07T10:20:00Z',
        };
      }
      if (contract.name === 'paseoshared.hub.push.status') {
        if (input.jobId === 'job_wait_1') {
          await new Promise<void>((r) => {
            releaseFirstPush = r;
          });
        }
        return {
          found: true,
          jobId: input.jobId,
          targetServerId: input.targetServerId,
          status: 'succeeded',
          updatedAt: '2026-12-07T10:20:01Z',
          result: {
            sourceRevision: revA,
            appliedOverrides: {},
            hubSource: null,
            observation: {
              serverId: input.targetServerId,
              status: 'applied',
              sourceRevision: revA,
              lastSyncAt: '2026-12-07T10:20:00Z',
              lastObservedAt: '2026-12-07T10:20:00Z',
            },
            inspection: {
              inspectedAt: '2026-12-07T10:20:00Z',
              skillMounted: true,
              mcpEnabled: true,
              roleStatuses: [],
              detectedOverrides: {},
              autoMatchedOverrides: {},
              blockers: [],
              catalog: {},
            },
          },
        };
      }
      return {};
    };
    states = [];
    let liveFleetCtrl: any = null;
    function StaleClosureFleetHarness() {
      liveFleetCtrl = useFleetController({
        rpc: pushTestRpc,
        policy: settingsState,
        toast: { show: () => {}, error: () => {} },
        t: createStaticTranslator('en'),
      });
      return null;
    }
    render(StaleClosureFleetHarness, {});
    const stalePushFnFromRender1 = liveFleetCtrl.pushHostDetailed;

    // Start Push #1 (without home anchor) and hold it in flight
    const p1 = stalePushFnFromRender1('srv_wait', false, true, false, undefined, true, false);
    // Start Push #2 from Render-1's closure with waitIfPushing=true BEFORE mutating overrides/anchors!
    const p2 = stalePushFnFromRender1('srv_wait', false, true, false, undefined, true, true);

    // While Push #1 is in flight, user stages an override AND confirms home anchor on a newer render!
    liveFleetCtrl.setOverrides({
      srv_wait: { coordinator: { provider: 'codex', model: 'gpt-5.4-mini' } },
    });
    // Confirming anchor on srv_wait while Push #1 is busy updates confirmedAnchorsRef synchronously (even though confirmAnchorTarget's immediate pushHost returns busy)
    liveFleetCtrl.confirmAnchorTarget({ serverId: 'srv_wait', hostLabel: 'wait-node' });
    render(StaleClosureFleetHarness, {});
    await new Promise((r) => setTimeout(r, 0));
    assert.ok(releaseFirstPush);
    (releaseFirstPush as () => void)();
    await Promise.all([p1, p2]);
    assert.equal(pushInputs.length, 2);
    assert.equal(pushInputs[0].fallbackAnchorPath, undefined);
    assert.equal(
      pushInputs[1].fallbackAnchorPath,
      '~',
      'queued Stage-2 push must read fresh confirmedAnchorsRef.current updated while Push #1 was in flight',
    );
    assert.deepEqual(
      pushInputs[1].profileOverrides,
      { coordinator: { provider: 'codex', model: 'gpt-5.4-mini' } },
      'queued Stage-2 push must read fresh overridesRef.current updated while Push #1 was in flight',
    );

    // 8. [P1-4b] useKitPublishController invokes the freshest onPushHost callback after re-render between Stage-1 and Stage-2
    let releaseGitPublish: (() => void) | null = null;
    const invokedCallbackVersions: string[] = [];
    let currentCallbackTag = 'v1_stale';
    const publishRpc: any = async (contract: any) => {
      if (contract.name === 'paseoshared.hub.kit.publish') {
        await new Promise<void>((r) => {
          releaseGitPublish = r;
        });
        return {
          ok: true,
          unchanged: false,
          previousRevision: revA,
          newRevision: '2'.repeat(40),
          commitShortSha: '2222222',
          hubSource: { repository: TEST_REPO, branch: 'main', sourceRevision: '2'.repeat(40), fetchedAt: '2026-12-07T10:25:00Z', error: null },
          kit: kitA,
        };
      }
      return {};
    };
    states = [];
    let pubCtrl: any = null;
    function PublishRefHarness() {
      const tag = currentCallbackTag;
      pubCtrl = useKitPublishController({
        rpc: publishRpc,
        onPublishBusyChange: () => {},
        onGitPublished: () => {},
        onPushHost: async (sid) => {
          invokedCallbackVersions.push(`${tag}:${sid}`);
          return { ok: true, message: 'ok' };
        },
        toast: { show: () => {}, error: () => {} },
        t: createStaticTranslator('en'),
      });
      return null;
    }
    render(PublishRefHarness, {});
    const runTask = pubCtrl.run({
      publishInput: {
        baseRevision: revA,
        enablePaseoTools: true,
        upsertedSkills: [],
        deletedSkills: [],
        commitMessage: 'chore(kit): test fresh push ref',
      },
      targets: [{ serverId: 'srv_fresh', label: 'fresh-node' }],
    });
    // Re-render with updated onPushHost callback while Stage-1 Git publish is still awaiting
    currentCallbackTag = 'v2_fresh';
    render(PublishRefHarness, {});
    assert.ok(releaseGitPublish);
    (releaseGitPublish as () => void)();
    await runTask;
    assert.deepEqual(
      invokedCallbackVersions,
      ['v2_fresh:srv_fresh'],
      'Stage-2 host push must invoke freshest onPushHostRef.current rather than stale render-1 closure',
    );

    // 9. [P2-2a] WorkspaceNavRail keeps one stable footer <View> container with PluginUpdateRailPill at child[0] across backgroundSyncing toggles
    const sampleNavItems = [
      { id: 'roles' as const, label: 'Agent 角色', compactLabel: '角色', icon: 'Users', group: 'workspace' as const },
      { id: 'settings' as const, label: '同步设置', compactLabel: '设置', icon: 'Settings', group: 'config' as const },
    ];
    const railIdle = WorkspaceNavRail({
      ...useFleetTranslation(),
      activeNav: 'roles',
      navItems: sampleNavItems,
      fleetHealthSummary: { text: '1/1 已同步', tone: 'success', quiet: true },
      syncableTargetsCount: 1,
      batchPushUrgent: false,
      backgroundSyncing: false,
      anyBusy: false,
      refreshing: false,
      rpc: disabledUpdateRpc,
      colors: FALLBACK_COLORS,
      onSelectNav: () => {},
      onRefreshAll: () => {},
      onBatchPush: () => {},
    });
    const railSyncing = WorkspaceNavRail({
      ...useFleetTranslation(),
      activeNav: 'roles',
      navItems: sampleNavItems,
      fleetHealthSummary: { text: '后台同步 1 台…', tone: 'accent', quiet: false, spinning: true },
      syncableTargetsCount: 1,
      batchPushUrgent: false,
      backgroundSyncing: true,
      anyBusy: true,
      refreshing: false,
      rpc: disabledUpdateRpc,
      colors: FALLBACK_COLORS,
      onSelectNav: () => {},
      onRefreshAll: () => {},
      onBatchPush: () => {},
    });
    const idleFooter = railIdle.props.children[1];
    const syncingFooter = railSyncing.props.children[1];
    assert.equal(idleFooter.type, 'View');
    assert.equal(syncingFooter.type, 'View');
    assert.equal(idleFooter.props.children[0].type.name, 'PluginUpdateRailPill');
    assert.equal(syncingFooter.props.children[0].type.name, 'PluginUpdateRailPill');

    // 10. [P2-2b] Clicking the already-active Roles tab during roleReorder Stage-2 background sync does NOT pop reorderBusyError or pendingNav
    clearKitClientCache();
    writeKitClientCache(`${TEST_REPO}|main||1`, kitA);
    publishHubDirectoryUpdate({
      supported: true,
      self: { serverId: 'srv_1', label: 'hub-1' },
      hosts: [{ registrationId: null, serverId: 'srv_1', label: 'hub-1', status: 'online', enabled: true, isSelf: true }],
      hubSource: {
        repository: TEST_REPO,
        branch: 'main',
        sourceRevision: revA,
        fetchedAt: '2026-12-07T10:30:00Z',
        error: null,
        profiles: kitA.profiles,
        skills: ['paseo-auto-dev'],
        enablePaseoTools: true,
      },
    });
    publishObservationSnapshot([
      { serverId: 'srv_1', installedDigest: 'd1', sourceRevision: revA, status: 'applied', lastSyncAt: '2026-12-07T10:30:00Z', lastObservedAt: '2026-12-07T10:30:00Z' },
    ]);
    let releaseReorderHostPush: (() => void) | null = null;
    rpcHandler = async (name) => {
      if (name === 'paseoshared.hub.kit.publish') {
        return {
          ok: true,
          unchanged: false,
          previousRevision: revA,
          newRevision: '3'.repeat(40),
          commitShortSha: '3333333',
          hubSource: { repository: TEST_REPO, branch: 'main', sourceRevision: '3'.repeat(40), fetchedAt: '2026-12-07T10:31:00Z', error: null, profiles: [...kitA.profiles].reverse(), skills: ['paseo-auto-dev'], enablePaseoTools: true },
          kit: { ...kitA, baseRevision: '3'.repeat(40), profiles: [...kitA.profiles].reverse() },
        };
      }
      if (name === 'paseoshared.hub.push.start') {
        return {
          jobId: 'job_reorder_1',
          targetServerId: data.targetServerId,
          status: 'running',
          startedAt: '2026-12-07T10:31:00Z',
        };
      }
      if (name === 'paseoshared.hub.push.status') {
        await new Promise<void>((r) => {
          releaseReorderHostPush = r;
        });
        return {
          found: true,
          jobId: data.jobId,
          targetServerId: data.targetServerId,
          status: 'succeeded',
          updatedAt: '2026-12-07T10:31:01Z',
          result: {
            sourceRevision: '3'.repeat(40),
            appliedOverrides: {},
            inspection: null,
            hubSource: null,
            observation: { serverId: 'srv_1', status: 'applied', sourceRevision: '3'.repeat(40), lastSyncAt: '2026-12-07T10:31:01Z', lastObservedAt: '2026-12-07T10:31:01Z' },
          },
        };
      }
      return {};
    };
    states = [];
    toasts.length = 0;
    let dashReorderTree = render(Dashboard, { layout: { compact: false, platform: 'web' } });
    const enterReorderBtn = collect(
      dashReorderTree,
      (el) => el.type === 'Pressable' && el.props?.accessibilityLabel === '调整角色顺序',
    )[0];
    assert.ok(enterReorderBtn, 'expected enter role reorder button');
    enterReorderBtn.props.onPress();
    dashReorderTree = render(Dashboard, { layout: { compact: false, platform: 'web' } });

    const moveDownBtn = collect(
      dashReorderTree,
      (el) => el.type === 'Pressable' && /下移/.test(el.props?.accessibilityLabel ?? ''),
    )[0];
    assert.ok(moveDownBtn, 'expected move down button in role reorder');
    moveDownBtn.props.onPress();
    dashReorderTree = render(Dashboard, { layout: { compact: false, platform: 'web' } });

    // Click already-active Roles tab while roleReorder is dirty -> must NOT show dirtySwitchBanner!
    const activeRolesTab1 = collect(
      dashReorderTree,
      (el) => el.type === 'Pressable' && el.props?.accessibilityRole === 'tab' && el.props?.accessibilityLabel === 'Agent 角色',
    )[0];
    activeRolesTab1.props.onPress();
    dashReorderTree = render(Dashboard, { layout: { compact: false, platform: 'web' } });
    assert.doesNotMatch(textOf(dashReorderTree), /放弃并切换/, 'clicking already-active Roles tab while dirty must not open pendingNav banner');

    // Trigger Save & Sync on roleReorder so Stage-1 finishes and Stage-2 host push is running in background
    const saveOrderBtn = collect(
      dashReorderTree,
      (el) => el.type === 'Pressable' && el.props?.accessibilityLabel === '保存角色顺序',
    )[0];
    assert.ok(saveOrderBtn, 'expected save role order button');
    saveOrderBtn.props.onPress();
    await new Promise((r) => setTimeout(r, 15));
    dashReorderTree = render(Dashboard, { layout: { compact: false, platform: 'web' } });
    toasts.length = 0;

    // Click already-active Roles tab during Stage-2 background sync -> ZERO error toast!
    const activeRolesTab2 = collect(
      dashReorderTree,
      (el) => el.type === 'Pressable' && el.props?.accessibilityRole === 'tab' && el.props?.accessibilityLabel === 'Agent 角色',
    )[0];
    activeRolesTab2.props.onPress();
    assert.equal(
      toasts.filter(([kind]) => kind === 'error').length,
      0,
      'clicking already-active Roles tab during Stage-2 background sync must not pop reorderBusyError toast',
    );
    if (releaseReorderHostPush) (releaseReorderHostPush as () => void)();
    await new Promise((r) => setTimeout(r, 15));
  } finally {
    for (const fn of cleanups) fn();
    clearKitClientCache();
    clearPluginUpdateClientCache();
    rpcHandler = null;
    (globalThis as any).__uiHook.locale = prevLocale;
    (globalThis as any).__uiHook.rpcIdentity = prevRpcIdentity;
  }
});

test('Override provenance UI: isRoleFollowingDefault, auto-heal baseline draft, stateless provenance badges & 1-click Follow Kit default (0 hooks, 0 CJK in en)', async () => {
  const { isRoleFollowingDefault } = await import('../client/role-edit-model.ts');
  const { baselineHostDraftForRole, initialHostDraftForRole } = await import('../client/role-hosts-section.tsx');
  const {
    DeviceFollowDefaultStrip,
    OverrideProvenanceBadges,
    RoleHostFollowDefaultStrip,
  } = await import('../client/role-override-badges.tsx');

  const baseRole = {
    id: 'r1',
    name: 'Worker',
    expectedProvider: 'antigravity',
    expectedModel: 'gemini-4-neon',
    expectedThinking: 'high',
    installed: true,
    actualProvider: 'codex',
    actualModel: 'gpt-6.1-sol',
    actualThinking: 'high',
    state: 'adapted' as const,
    defaultAvailable: true,
  };

  assert.equal(isRoleFollowingDefault({ ...baseRole, overrideSource: 'auto' }), true);
  assert.equal(isRoleFollowingDefault({ ...baseRole, overrideSource: null }), true);
  assert.equal(isRoleFollowingDefault({ ...baseRole, overrideSource: 'legacy' }), false);
  assert.equal(isRoleFollowingDefault({ ...baseRole, overrideSource: 'explicit' }), false);
  assert.equal(
    isRoleFollowingDefault({
      ...baseRole,
      state: 'synced',
      overrideSource: 'explicit',
      suspendedOverride: { provider: 'codex', model: 'old' },
    }),
    false,
    'suspendedOverride must NOT emit automatic null on default change',
  );

  const autoHost = makeHostModel({
    serverId: 'srv_auto',
    label: 'auto-host',
    online: true,
    catalog: { antigravity: [{ id: 'gemini-4-neon', label: 'Gemini 4 Neon', thinkingOptions: [] }] },
    providers: [{ id: 'antigravity', label: 'Antigravity', available: true, status: 'ready', enabled: true, defaultModeId: null, modes: [], modelCount: 1 }],
    roleStatuses: [{ ...baseRole, overrideSource: 'auto', defaultAvailable: true }],
  });
  const kitRole = { id: 'r1', name: 'Worker', provider: 'antigravity', model: 'gemini-4-neon' };
  assert.deepEqual(baselineHostDraftForRole(autoHost, kitRole), { mode: 'default' });
  assert.deepEqual(initialHostDraftForRole(autoHost, kitRole), { mode: 'default' });

  const tEn = createStaticTranslator('en');
  const badgeText = textOf(
    render(OverrideProvenanceBadges, {
      role: { ...baseRole, overrideSource: 'legacy', suspendedOverride: { provider: 'codex', model: 'old' } },
      t: tEn,
      colors: FALLBACK_COLORS,
    }),
  );
  assert.match(badgeText, /Legacy override/);
  assert.match(badgeText, /Suspended pin/);
  assert.doesNotMatch(badgeText, /[\u4e00-\u9fff]/);

  let unpinned = false;
  const deviceStripTree = render(DeviceFollowDefaultStrip, {
    role: { ...baseRole, overrideSource: 'legacy' },
    canRestoreDefault: true,
    expanded: false,
    disabled: false,
    compact: false,
    t: tEn,
    colors: FALLBACK_COLORS,
    onFollowDefault: () => {
      unpinned = true;
    },
  });
  const followBtn = collect(deviceStripTree, (el) => el.type === 'Pressable')[0];
  assert.ok(followBtn);
  followBtn.props.onPress();
  assert.equal(unpinned, true);

  let hostUnpinned = false;
  const hostStripTree = render(RoleHostFollowDefaultStrip, {
    role: { ...baseRole, overrideSource: 'legacy' },
    editableHost: true,
    defaultAvailable: true,
    draftMode: 'custom',
    compact: false,
    hostLabel: 'node-1',
    t: tEn,
    colors: FALLBACK_COLORS,
    onFollowDefault: () => {
      hostUnpinned = true;
    },
  });
  const hostFollowBtn = collect(hostStripTree, (el) => el.type === 'Pressable')[0];
  assert.ok(hostFollowBtn);
  hostFollowBtn.props.onPress();
  assert.equal(hostUnpinned, true);
});

const catalogCjk = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/;

function catalogButton(tree: unknown, label: string) {
  const buttons = collect(tree, (el) => el.type === 'Pressable' && el.props.accessibilityLabel === label);
  assert.equal(buttons.length, 1, label);
  return buttons[0].props;
}

function catalogRoleProps() {
  const profile = { id: 'reviewer', name: 'Reviewer', provider: 'codex', model: 'gpt-5.4-mini' };
  return {
    roleId: profile.id,
    kit: makeSampleKit({ profiles: [profile] }),
    writable: true,
    isCheckingWritable: false,
    hostModels: [],
    fleetCatalog: makeSampleFleetCatalog(),
    rpc: uiHook.rpc,
    compact: false,
    colors: FALLBACK_COLORS,
    closeHandlerRef: { current: null },
    onClose: () => {},
    onPublishBusyChange: () => {},
    onGitPublished: () => {},
    onPushHost: async () => ({ ok: true, message: 'Synced' }),
    onClearHostRoleOverride: () => {},
    onReloadKit: async () => true,
    toast: { show: () => {}, error: () => {} },
  };
}

test('Catalog picker keeps the shared draft and open search through refresh, then saves an unlisted model', async (ctx) => {
  const previous = uiHook.locale;
  const oldHandler = rpcHandler;
  ctx.after(() => {
    uiHook.locale = previous;
    rpcHandler = oldHandler;
    expectedHookOrder = null;
  });
  uiHook.locale = 'en';
  states = [];
  expectedHookOrder = null;
  const calls: string[] = [];
  const props = {
    ...catalogRoleProps(),
    onRefreshFleetModels: async (providerId: string) => {
      calls.push(providerId);
      return { providerId, total: 5, refreshed: 2, failed: 1, timedOut: 1, snapshotOnly: 1, offlineCount: 0 };
    },
  };
  const fleet = props.fleetCatalog;
  fleet.providerDetails.codex.latestFetchedAt = new Date(Date.now() - 125000).toISOString();
  fleet.providerDetails.codex.latestInspectedAt = new Date().toISOString();
  Object.assign(fleet.modelsByProvider.codex[0], { availableHostCount: 1, observedHostCount: 3 });
  render(RoleEditBody, props);
  expectedHookOrder = [...hookOrderLog];
  const draw = () => expandCustomTree(render(RoleEditBody, props), new Set(['FormSelectRow']));
  const modelRow = (tree: unknown) => collect(tree, (el) => el.type === FormSelectRow && el.props.label === 'Model')[0].props;
  let tree = draw();
  assert.match(textOf(tree), /Checked 2 min ago/);
  assert.match(textOf(tree), /Listed on 1 of 3 devices/);
  assert.equal(modelRow(tree).searchThreshold, 0);
  assert.equal(modelRow(tree).allowCustom, true);
  assert.match(modelRow(tree).options[0].sublabel, /1\/3/);
  const originalOptions = modelRow(tree).options;
  collect(tree, (el) => el.type === 'TextInput' && el.props.value === 'Reviewer')[0].props.onChangeText('Draft name');
  modelRow(tree).onToggle();
  tree = draw();
  const pending = catalogButton(tree, 'Refresh models').onPress();
  assert.deepEqual(calls, ['codex']);
  tree = draw();
  assert.equal(catalogButton(tree, 'Checking models…').disabled, true);
  assert.equal(modelRow(tree).open, true);
  await pending;
  tree = draw();
  assert.equal(modelRow(tree).open, true);
  assert.deepEqual(modelRow(tree).options, originalOptions);
  assert.match(textOf(tree), /Checked 2 devices · 1 failed · 1 timed out · 1 snapshot only\. Showing previous results\./);
  assert.doesNotMatch(textOf(tree), catalogCjk);

  const retry = catalogButton(tree, 'Refresh models').onPress();
  assert.doesNotMatch(textOf(draw()), /Showing previous results/);
  const providerRow = (node: unknown) => collect(node, (el) => el.type === FormSelectRow && el.props.label === 'AI Provider')[0].props;
  providerRow(draw()).onSelect('claude');
  assert.equal(modelRow(draw()).options.length, 0);
  providerRow(draw()).onSelect('codex');
  await retry;
  tree = draw();
  assert.doesNotMatch(textOf(tree), /Showing previous results|Checking models/);
  modelRow(tree).onSelect('custom-exact-id');
  tree = draw();
  assert.match(textOf(tree), /Unverified/);
  assert.match(textOf(tree), /You can save this model now\. Device compatibility is unverified\./);
  assert.doesNotMatch(textOf(tree), catalogCjk);
  const save = catalogButton(tree, 'Save and sync role');
  assert.equal(save.disabled, false);
  const beforeSave = rpcCalls.length;
  rpcHandler = () => ({ ok: true, kit: props.kit, hubSource: {}, unchanged: false });
  save.onPress();
  await new Promise((resolve) => setImmediate(resolve));
  const publish = rpcCalls.slice(beforeSave).find(([name]) => name === 'paseoshared.hub.kit.publish');
  assert.ok(publish);
  assert.equal(publish[1].upsertedProfiles[0].model, 'custom-exact-id');
  assert.equal(publish[1].upsertedProfiles[0].name, 'Draft name');
});

test('Catalog picker exposes one-tap exact ID search for a small list and only manual entry for zero models', (ctx) => {
  const previous = uiHook.locale;
  ctx.after(() => { uiHook.locale = previous; });
  uiHook.locale = 'en';
  states = [];
  expectedHookOrder = null;
  const props = {
    value: { provider: 'codex', model: '', modeId: '', thinkingOptionId: '' },
    catalog: buildFleetProviderCatalog(makeSampleFleetCatalog(), createStaticTranslator('en')),
    allowCustom: true,
    compact: false,
    colors: FALLBACK_COLORS,
    onChange: (next: import('../client/model-config-form.tsx').ModelConfigValue) => { props.value = next; },
  };
  const draw = () => render(ModelConfigForm, props, new Set());
  catalogButton(draw(), 'Select model').onPress();
  let tree = draw();
  assert.doesNotMatch(textOf(tree), catalogCjk);
  collect(tree, (el) => el.type === 'TextInput' && el.props.placeholder === 'Search 2 models…')[0].props.onChangeText('exact-id');
  tree = draw();
  collect(tree, (el) => el.type === 'Pressable' && /Use custom "exact-id"/.test(textOf(el)))[0].props.onPress();
  assert.equal(props.value.model, 'exact-id');

  states = [];
  props.value = { ...props.value, provider: 'claude', model: '' };
  catalogButton(draw(), 'Select model').onPress();
  tree = draw();
  assert.equal(collect(tree, (el) => el.type === 'TextInput').length, 0);
  assert.doesNotMatch(textOf(tree), /Search 0 models/);
  assert.match(textOf(tree), /Enter custom model ID…/);
});

function catalogDeviceProps(model: ReturnType<typeof makeHostModel>) {
  return {
    model, initialTab: 'models', kitSkills: [], expectedMcpEnabled: true,
    policy: PolicySchema.parse({}), policySaving: false, batchBusy: false, hostOverrides: {},
    closeHandlerRef: { current: null }, compact: false, colors: FALLBACK_COLORS,
    onClose: () => {}, onPush: () => {}, onInspect: () => {}, onToggleHubPush: () => {},
    onToggleExclude: () => {}, onRemoveHubHost: () => {}, onSetRoleOverride: () => {},
    onStageRestoreRoleDefault: () => {}, onClearRoleOverride: () => {}, onApplyModelOverrides: () => {},
    onDiscardModelOverrides: () => {}, onConfirmAnchor: () => {}, onCancelAnchor: () => {},
    toast: { show: () => {}, error: () => {} },
  };
}

test('Catalog picker keeps models seen elsewhere read-only in both host override editors', async (ctx) => {
  const previous = uiHook.locale;
  ctx.after(() => { uiHook.locale = previous; });
  uiHook.locale = 'en';
  expectedHookOrder = null;
  const model = makeHostModel({
    serverId: 'srv_local',
    label: 'Local',
    catalog: { codex: [{ id: 'local-id', thinkingOptions: [] }] },
    providers: [{ id: 'codex', available: true, label: 'Codex', modes: [], modelCount: 1 }],
    roleStatuses: [{
      id: 'reviewer', name: 'Reviewer', state: 'blocked', installed: false,
      expectedProvider: 'codex', expectedModel: 'remote-1', defaultAvailable: false,
    }],
  });
  const fleetCatalog = makeSampleFleetCatalog();
  fleetCatalog.modelsByProvider.codex = [
    { id: 'local-id', thinkingOptions: [] },
    { id: 'stale-local', availableHostIds: ['srv_local'], thinkingOptions: [] },
    ...Array.from({ length: 6 }, (_, i) => ({
      id: 'remote-' + (i + 1), availableHostIds: ['srv_a', 'srv_b'], thinkingOptions: [],
    })),
  ];
  const calls: string[][] = [];
  const shared = {
    fleetCatalog,
    onRefreshHostModels: async (sid: string, providerId: string) => {
      calls.push([sid, providerId]);
      return { providerId, total: 1, refreshed: 0, failed: 0, timedOut: 1, snapshotOnly: 0, offlineCount: 0 };
    },
  };
  const roleProps = { ...catalogRoleProps(), hostModels: [model], ...shared };
  const deviceProps = { ...catalogDeviceProps(model), ...shared };
  for (const draw of [() => render(RoleEditBody, roleProps), () => render(DeviceManageBody, deviceProps)]) {
    states = [];
    const tree = draw();
    const txt = textOf(tree);
    assert.match(txt, /Seen on other devices/);
    assert.match(txt, /remote-1 · 2 devices/);
    assert.match(txt, /remote-4 · 2 devices/);
    assert.match(txt, /\+2/);
    assert.doesNotMatch(txt, /stale-local|remote-5|Update required/i);
    assert.match(txt, /This device hasn't reported this model yet\. Check CLI version, sign-in, or account access—or enter the exact model ID in the shared role\./);
    assert.doesNotMatch(txt, catalogCjk);
    assert.equal(collect(tree, (el) => el.type === 'Pressable' && /remote-2/.test(textOf(el))).length, 0);
    await catalogButton(tree, 'Refresh this device').onPress();
    assert.match(textOf(draw()), /1 timed out\. Showing previous results\./);
    const hostForm = collect(tree, (el) => el.type === ModelConfigForm && el.props.allowCustom === false)[0];
    assert.ok(hostForm);
    states = [];
    const picker = render(ModelConfigForm, hostForm.props);
    const row = collect(picker, (el) => el.type === FormSelectRow && el.props.label === 'Model')[0].props;
    assert.equal(row.allowCustom, false);
    assert.equal(row.searchThreshold, 8);
    assert.deepEqual(row.options.map((m: { value: string }) => m.value), ['local-id']);
  }
  assert.deepEqual(calls, [['srv_local', 'codex'], ['srv_local', 'codex']]);
});

test('Catalog hints stay hook-free and localize empty catalog freshness and coverage', async () => {
  const { ModelCatalogHeaderBar, SelectedModelCoverageHint, OtherDevicesModelsHint } =
    await import('../client/model-catalog-hints.tsx');
  states = [];
  expectedHookOrder = null;
  const t = createStaticTranslator('zh-CN');
  const ago = new Date(Date.now() - 125000).toISOString();
  const host = makeHostModel({
    serverId: 'srv_empty', label: 'Empty', catalog: { codex: [] },
    providers: [{ id: 'codex', available: true, fetchedAt: ago }],
  });
  const catalog = buildHostProviderCatalog(host.live, t);
  assert.equal(catalog.providers.length, 0);
  const props = { catalog, provider: 'codex', colors: FALLBACK_COLORS, t };
  const hints = render(OtherDevicesModelsHint, {
    ...props, fleetCatalog: makeSampleFleetCatalog(), serverId: 'srv_empty', onRefreshHostModels: () => {},
  });
  assert.deepEqual(hookOrderLog, []);
  assert.match(textOf(hints), /2 分钟前检查/);
  assert.match(textOf(hints), /其他设备已列出/);
  assert.match(textOf(hints), /刷新此设备/);
  assert.match(textOf(hints), /此设备尚未返回该模型。请检查 CLI 版本、登录状态或账号权限，或在共享角色中直接输入完整模型 ID。/);

  const empty = { providers: [], inspectedHostCount: 0 };
  assert.equal(render(ModelCatalogHeaderBar, { ...props, catalog: empty }), null);
  const invalid = { ...empty, fetchedAt: 'invalid', inspectedAt: 'invalid' };
  assert.equal(render(OtherDevicesModelsHint, { ...props, catalog: invalid }), null);
  const future = new Date(Date.now() + 3600000).toISOString();
  const skewed = render(OtherDevicesModelsHint, {
    ...props, catalog: { ...empty, fetchedAt: future }, t: createStaticTranslator('en'),
  });
  assert.equal(textOf(skewed).trim(), 'Checked just now');
  assert.match(textOf(render(ModelCatalogHeaderBar, {
    ...props, catalog: { ...invalid, inspectedAt: ago },
  })), /2 分钟前检查/);
  const fallback = render(ModelCatalogHeaderBar, { ...props, catalog: { ...empty, inspectedAt: ago } });
  assert.match(textOf(fallback), /2 分钟前检查/);
  assert.deepEqual(hookOrderLog, []);
  const selection = { ...props, model: 'custom', catalog: empty };
  assert.equal(render(SelectedModelCoverageHint, selection), null);
  const fleet = makeSampleFleetCatalog();
  const selected = { ...selection, catalog: buildFleetProviderCatalog(fleet, t) };
  assert.match(textOf(render(SelectedModelCoverageHint, selected)), /待验证.*可先保存此模型/);
  assert.deepEqual(hookOrderLog, []);
  const entry = fleet.modelsByProvider.codex[0];
  const coverage = () => render(SelectedModelCoverageHint, { ...selected, model: entry.id });
  Object.assign(entry, { availableHostCount: 0, observedHostCount: 2 });
  assert.match(textOf(coverage()), /待验证/);
  entry.availableHostCount = 1;
  assert.match(textOf(coverage()), /2 台设备中有 1 台已列出/);
  entry.availableHostCount = 2;
  assert.equal(coverage(), null);
});

test('Catalog refresh reports snapshots and offline devices without implying a failed refresh', async (ctx) => {
  const previous = uiHook.locale;
  ctx.after(() => { uiHook.locale = previous; });
  const base = { providerId: 'codex', total: 1, refreshed: 0, failed: 0, timedOut: 0, snapshotOnly: 0, offlineCount: 0 };
  for (const [locale, label] of [['en', 'Refresh models'], ['zh-CN', '刷新模型列表']]) {
    states = [];
    expectedHookOrder = null;
    uiHook.locale = locale;
    const props = catalogRoleProps();
    const check = async (changes: Partial<typeof base>) => {
      const draw = () => render(RoleEditBody, {
        ...props, onRefreshFleetModels: async () => ({ ...base, ...changes }),
      });
      await catalogButton(draw(), label).onPress();
      const text = textOf(draw());
      if (locale === 'en') assert.doesNotMatch(text, catalogCjk);
      assert.doesNotMatch(text, /Showing previous results|当前显示上次结果/);
      return text;
    };
    const en = locale === 'en';
    assert.match(await check({ snapshotOnly: 1 }), en ? /1 snapshot only/ : /1 台仅返回快照/);
    assert.match(await check({ refreshed: 1, offlineCount: 2 }), en ? /Checked 1 device · 2 offline/ : /已检查 1 台设备 · 2 台离线/);
    assert.match(await check({ total: 0, offlineCount: 1 }), en ? /1 device is offline\./ : /全部 1 台设备当前离线。/);
    assert.match(await check({ total: 0, offlineCount: 3 }), en ? /All 3 devices are offline\./ : /全部 3 台设备当前离线。/);
  }
});

function catalogRefreshHost(twoRoles = false) {
  const role = {
    id: 'reviewer', name: 'Reviewer', state: 'blocked', installed: false,
    expectedProvider: 'codex', expectedModel: 'remote', defaultAvailable: false,
  };
  return makeHostModel({
    serverId: 'srv_local', label: 'Local',
    catalog: {
      codex: [{ id: 'local', thinkingOptions: [] }],
      other: [{ id: 'different', thinkingOptions: [] }],
    },
    roleStatuses: twoRoles ? [role, { ...role, id: 'writer', name: 'Writer', expectedProvider: 'other' }] : [role],
  });
}

test('Catalog refresh isolates fleet and host rejections, retries and provider changes', async (ctx) => {
  const previous = uiHook.locale;
  ctx.after(() => { uiHook.locale = previous; expectedHookOrder = null; });
  uiHook.locale = 'en';
  states = [];
  expectedHookOrder = null;
  const fleet = Promise.withResolvers<never>();
  const host = Promise.withResolvers<never>();
  const props = {
    ...catalogRoleProps(),
    hostModels: [catalogRefreshHost()],
    onRefreshFleetModels: () => fleet.promise,
    onRefreshHostModels: () => host.promise,
  };
  const draw = () => render(RoleEditBody, props);
  const checking = () => collect(draw(), (el) => el.type === 'Pressable' && el.props.accessibilityLabel === 'Checking models…');
  const errors = () => textOf(draw()).match(/Couldn't check models\./g)?.length ?? 0;
  const change = (shared: boolean, provider: string) => {
    const form = collect(draw(), (el) => el.type === ModelConfigForm && el.props.allowCustom === shared)[0].props;
    form.onChange({ ...form.value, provider, model: provider === 'codex' ? 'local' : 'different' });
  };
  const tree = draw();
  expectedHookOrder = [...hookOrderLog];
  const fleetCheck = catalogButton(tree, 'Refresh models').onPress();
  const hostCheck = catalogButton(tree, 'Refresh this device').onPress();
  assert.equal(checking().length, 2);
  host.reject(Error('host unavailable'));
  await hostCheck;
  assert.equal(errors(), 1);
  assert.equal(checking().length, 1);
  assert.equal(catalogButton(draw(), 'Refresh this device').disabled, false);
  fleet.reject(Error('fleet unavailable'));
  await fleetCheck;
  assert.equal(checking().length, 0);
  assert.equal(errors(), 2);
  assert.equal(catalogButton(draw(), 'Refresh models').disabled, false);
  assert.doesNotMatch(textOf(draw()), catalogCjk);

  change(true, 'other');
  change(true, 'codex');
  assert.equal(errors(), 1, 'switching the shared provider only clears the fleet result');
  const retry = catalogButton(draw(), 'Refresh models').onPress();
  change(false, 'other');
  change(false, 'codex');
  assert.equal(checking().length, 1, 'switching the host provider preserves the fleet request');
  await retry;
  assert.equal(errors(), 1);
  change(true, 'other');
  assert.equal(errors(), 0);
  await catalogButton(draw(), 'Refresh models').onPress();
  assert.equal(errors(), 1);
  const nextRole = { ...props.kit.profiles[0], id: 'writer', provider: 'other' };
  props.kit = makeSampleKit({ profiles: [nextRole] });
  props.roleId = nextRole.id;
  draw();
  for (const effect of effectCallbacks) effect();
  assert.equal(errors(), 0, 'a new role does not inherit refresh feedback');
});

test('Catalog refresh keeps separate pending checks for two providers on one device', async (ctx) => {
  const previous = uiHook.locale;
  ctx.after(() => { uiHook.locale = previous; expectedHookOrder = null; });
  uiHook.locale = 'en';
  states = [];
  expectedHookOrder = null;
  const model = catalogRefreshHost(true);
  const props = {
    ...catalogDeviceProps(model),
    onRefreshHostModels: async (_sid: string, providerId: string) => ({
      providerId, total: 1, refreshed: 0, failed: 0, offlineCount: 0,
      timedOut: providerId === 'codex' ? 1 : 0, snapshotOnly: providerId === 'other' ? 1 : 0,
    }),
  };
  const draw = () => render(DeviceManageBody, props);
  const buttons = collect(draw(), (el) => el.type === 'Pressable' && el.props.accessibilityLabel === 'Refresh this device');
  expectedHookOrder = [...hookOrderLog];
  assert.equal(buttons.length, 2);
  const checks = buttons.map((button) => button.props.onPress());
  assert.equal(textOf(draw()).match(/Checking models…/g)?.length, 2);
  const codex = collect(draw(), (el) => el.type === ModelConfigForm && el.props.value.provider === 'codex')[0].props;
  codex.onChange({ ...codex.value, provider: 'other', model: 'different' });
  await Promise.all(checks);
  assert.doesNotMatch(textOf(draw()), /Checking models|timed out/);
  assert.match(textOf(draw()), /1 snapshot only/);
  props.model = { ...model, host: { ...model.host, serverId: 'srv_next' } };
  draw();
  for (const effect of effectCallbacks) effect();
  props.model = model;
  assert.doesNotMatch(textOf(draw()), /snapshot only/, 'changing devices clears the refresh map');
});

test('Quota actions are explicit and discard late or mismatched device responses', async () => {
  const { useDeviceQuota } = await import('../client/device-quota.tsx');
  const inputs: unknown[] = [];
  let finish!: (result: unknown) => void;
  const rpc: import('../shared/remote-api.ts').Rpc = async (contract, input) => {
    assert.equal(contract.name, 'paseoshared.hub.quota');
    inputs.push(input);
    return contract.output.parse(await new Promise(resolve => { finish = resolve; }));
  };
  let quota!: ReturnType<typeof useDeviceQuota>;
  function draw(serverId: string) {
    const model = makeHostModel({ serverId, label: serverId });
    render(() => { quota = useDeviceQuota({ rpc, model }); });
    return quota;
  }
  const response = (serverId: string) => ({ serverId, projection: { version: 1, pools: [{
    source: 'codex', pool: 'codex', state: 'available',
    fetchedAt: new Date(Date.now() - 1000).toISOString(), expiresAt: new Date(Date.now() + 60000).toISOString(),
  }] } });
  states = [];
  expectedHookOrder = null;
  try {
    draw('one');
    expectedHookOrder = [...hookOrderLog];
    assert.deepEqual(inputs, []);
    const first = quota.read(false);
    const late = finish;
    const second = draw('two').read(true);
    finish(response('two'));
    await second;
    late(response('one'));
    await first;
    assert.deepEqual(inputs, [{ targetServerId: 'one', refresh: false }, { targetServerId: 'two', refresh: true }]);
    assert.equal(draw('two').active?.pools[0].state, 'available');
    assert.equal(draw('one').active, null);
    const wrong = draw('two').read(false);
    finish(response('one'));
    await wrong;
    assert.deepEqual(draw('two').active?.pools, []);
  } finally {
    states = [];
    expectedHookOrder = null;
  }
});

test('role editor fallback pre-selects DeepSeek default models cleanly', () => {
  const role = { id: 'worker', name: 'Worker', provider: 'openai', model: 'gpt-5' };
  const catalog = { openai: [
    { id: 'flash', label: 'DeepSeek Flash', isDefault: true, thinkingOptions: [] },
    { id: 'gpt-4', thinkingOptions: [] },
  ] };
  const host = makeHostModel({
    serverId: 'srv_pending', label: 'device', catalog,
    providers: [{ id: 'openai', available: true, status: 'ready', modes: [] }],
    roleStatuses: [{ id: 'worker', state: 'blocked', expectedProvider: 'openai', expectedModel: 'gpt-5' }],
  });
  const draft = initialHostDraftForRole(host, role);
  assert.equal(draft.mode, 'custom');
  assert.equal(draft.config.model, 'flash');
  assert.equal(catalog.openai.length, 2);
});

test('SkillWorkflowCard candidate picker offers DeepSeek and Claude profiles and saves cleanly', async () => {
  const { SkillWorkflowCard } = await import('../client/skill-workflow-card.tsx');
  const baseKit = routeFixture();
  const kit = makeSampleKit({
    ...baseKit,
    profiles: [
      ...baseKit.profiles,
      { id: 'ds_worker', name: 'DeepSeek Worker', provider: 'deepseek', model: 'deepseek-flash', thinkingOptionId: 'high' },
      { id: 'claude_rev', name: 'Claude Reviewer', provider: 'claude', model: 'claude-opus-4-8[1m]' },
    ],
  });
  const wf = {
    version: 1 as const,
    skill: 'paseo-engineering',
    roles: [{ id: 'worker', writable: true, name: 'Isolated Worker', summary: 'Builds' }],
    modes: [{ id: 'gear-1', name: 'Gear 1', stages: [{ id: 'build', name: 'Build', role: 'worker' }] }],
  };
  const payloads: Record<string, unknown>[] = [];
  let ctrl!: ReturnType<typeof useRoleReorderController>;
  function Harness() {
    ctrl = useRoleReorderController({
      kit, writable: kit.writable, hostModels: [],
      rpc: (command, data) => uiHook.rpc(command, data),
      onPublishBusyChange: () => {}, onGitPublished: () => {},
      onPushHost: async () => ({ ok: true, message: 'ok' }),
      toast: { show: () => {}, error: () => {} },
    });
    return SkillWorkflowCard({
      skillName: 'paseo-engineering',
      workflow: wf,
      skillEnabled: true,
      kit,
      reorder: ctrl,
      fleetCatalog: makeSampleFleetCatalog(),
      hostModels: [],
      writable: kit.writable,
      busy: false,
      syncableTargetsCount: 0,
      locale: 'en',
      compact: false,
      colors: FALLBACK_COLORS,
      t: createStaticTranslator('en'),
    });
  }
  rpcHandler = (name, data) => {
    assert.equal(name, 'paseoshared.hub.kit.publish');
    payloads.push(data);
    return {
      ok: true, previousRevision: kit.baseRevision, newRevision: 'b'.repeat(40), kit,
      hubSource: { repository: kit.repository, branch: kit.branch, sourceRevision: kit.effectiveRevision },
    };
  };
  states = [];
  expectedHookOrder = null;
  const previousLocale = uiHook.locale;
  uiHook.locale = 'en';
  try {
    render(Harness);
    ctrl.priority.startAdd('worker');
    const [picker] = collect(render(Harness), (el) => el.type === FormSelectRow);
    const values = picker.props.options.map((option: { value: string }) => option.value);
    assert.deepEqual(values, ['backup', 'ds_worker', 'claude_rev']);
    picker.props.onSelect('ds_worker');
    render(Harness);
    ctrl.priority.startAdd('worker');
    const [picker2] = collect(render(Harness), (el) => el.type === FormSelectRow);
    picker2.props.onSelect('claude_rev');
    render(Harness);
    await ctrl.save(false);
    assert.equal(payloads.length, 1);
    const saved = payloads[0].roleRoutes as { roles: { worker: string[] } };
    assert.deepEqual(saved.roles.worker, ['coder', 'review', 'ds_worker', 'claude_rev']);
  } finally {
    rpcHandler = null;
    uiHook.locale = previousLocale;
    states = [];
    expectedHookOrder = null;
  }
});

test('DeviceQuota displays DeepSeek balance alongside dynamic provider pools without hardcoded catalog rows', async (ctx) => {
  const { DeviceQuota, useDeviceQuota } = await import('../client/device-quota.tsx');
  states = [];
  expectedHookOrder = null;
  ctx.after(() => { states = []; expectedHookOrder = null; });
  const serverId = 'sample';
  const model = makeHostModel({ serverId, label: serverId });
  const row = {
    source: 'deepseek', pool: 'deepseek', state: 'available',
    fetchedAt: new Date(Date.now() - 60000).toISOString(), expiresAt: new Date(Date.now() + 60000).toISOString(),
  };
  const claudeRow = { ...row, source: 'claude', pool: 'claude', state: 'available' };
  const copilotRow = { ...row, source: 'copilot', pool: 'copilot', state: 'exhausted' };
  let pools: unknown[] = [row, claudeRow, copilotRow];
  const inputs: unknown[] = [];
  const rpc: import('../shared/remote-api.ts').Rpc = async (contract, input) => {
    inputs.push(input);
    return contract.output.parse({ serverId, projection: { version: 1, pools } });
  };
  let quota!: ReturnType<typeof useDeviceQuota>;
  function draw(locale: 'en' | 'zh-CN' = 'en') {
    return textOf(render(() => {
      quota = useDeviceQuota({ model, rpc });
      return DeviceQuota({ quota, t: createStaticTranslator(locale), colors: FALLBACK_COLORS, locked: false });
    })).replace(/\s+/g, ' ');
  }
  const before = draw();
  assert.doesNotMatch(before, /deepseek-flash/);
  assert.match(before, /Dispatch skips only Exhausted pools.*DeepSeek balance Unknown/);
  expectedHookOrder = [...hookOrderLog];
  assert.deepEqual(inputs, []);
  await quota.read(false);
  const zhOut = draw('zh-CN');
  assert.doesNotMatch(zhOut, /deepseek-flash/);
  assert.match(zhOut, /DeepSeek 余额 可用 获取时间 .*过期时间 .*claude \/ claude 可用 .*copilot \/ copilot 已耗尽/);
  pools = [{ ...row, state: 'exhausted' }];
  const refresh = quota.read(true);
  assert.doesNotMatch(draw(), /balance Available/);
  await refresh;
  assert.match(draw(), /DeepSeek balance Exhausted/);
  assert.deepEqual(inputs, [{ targetServerId: serverId, refresh: false }, { targetServerId: serverId, refresh: true }]);
  for (pools of [[], [{ ...row, expiresAt: row.fetchedAt }], [{ ...row, state: 'unknown', fetchedAt: null, expiresAt: null }],
    [{ ...row, account: 'private' }], [row, row]]) {
    await quota.read(true);
    assert.match(draw(), /DeepSeek balance Unknown/);
  }
  pools = [row];
  await quota.read(false);
  assert.match(draw(), /balance Available/);
  model.online = false;
  assert.match(draw(), /DeepSeek balance Unknown/);
  assert.equal(quota.enabled, false);
});

test('RolesView and SkillsView render Personal Agents, disabled-skill Agent Flow Diagram, and 1-click enable/disable switches with clean publish reset', async (ctx) => {
  const { useHiddenUpstreamController } = await import('../client/use-hidden-upstream.ts');
  states = [];
  expectedHookOrder = null;
  const previousLocale = uiHook.locale;
  ctx.after(() => {
    uiHook.locale = previousLocale;
    rpcHandler = null;
    states = [];
    expectedHookOrder = null;
  });

  const publishedPayloads: Record<string, unknown>[] = [];
  const sampleWorkflow = {
    version: 1 as const,
    skill: 'paseo-engineering',
    roles: [
      {
        id: 'coordinator',
        tag: '[Coordinator]',
        writable: false,
        name: { en: 'Coordinator', 'zh-CN': '总诊·协调官' },
        summary: { en: 'Aligns architecture and merges', 'zh-CN': '主导方案对齐与合入' },
      },
      {
        id: 'worker',
        tag: '[Worker]',
        writable: true,
        name: { en: 'Isolated Worker', 'zh-CN': '隔离执行员' },
        summary: { en: 'Implements in isolated worktree', 'zh-CN': '在隔离工作树完成实现' },
      },
    ],
    modes: [
      {
        id: 'gear-1',
        name: { en: 'Gear 1 · Fast Fix', 'zh-CN': 'Gear 1 · 快速修复' },
        stages: [
          { id: 'implement', name: { en: 'Isolated Fix', 'zh-CN': '隔离实现' }, role: 'worker', count: '1' },
          { id: 'integrate', name: { en: 'Merge', 'zh-CN': '合入' }, role: 'coordinator', count: '1' },
        ],
      },
      {
        id: 'gear-2',
        name: { en: 'Gear 2 · Deep Solve', 'zh-CN': 'Gear 2 · 深度攻坚' },
        stages: [
          { id: 'align', name: { en: 'User Align', 'zh-CN': '方案对齐' }, role: 'coordinator', count: '1', humanStop: true },
          { id: 'implement', name: { en: 'Isolated Build', 'zh-CN': '隔离实现' }, role: 'worker', count: '1..2', parallel: true },
        ],
      },
    ],
  };

  const kit = {
    ...makeSampleKit(),
    baseRevision: 'a'.repeat(40),
    effectiveRevision: `${'a'.repeat(40)}+${'b'.repeat(40)}`,
    writable: true,
    roleRoutes: undefined,
    profiles: [
      { id: 'gemini_carbon', name: 'Gemini 4 Carbon', provider: 'antigravity', model: 'gemini-4-carbon', modeId: 'full-access', thinkingOptionId: 'high' },
      { id: 'my_architect', name: 'Root Architect', provider: 'antigravity', model: 'gemini-4-carbon', systemPrompt: 'Think from root invariants.' },
    ],
    skills: [
      { name: 'article-publisher', skillMd: '---\nname: article-publisher\ndescription: Publish posts\n---\n# Article\n', companionFiles: [], sizeBytes: 64, origin: 'private' as const },
      { name: 'oss-showcase', skillMd: '---\nname: oss-showcase\ndescription: Showcase\n---\n# OSS\n', companionFiles: [], sizeBytes: 48, origin: 'upstream' as const },
    ],
    disabledUpstreamSkills: [
      { name: 'paseo-engineering', description: 'Disabled workflow', companionFiles: ['workflow.json'] },
    ],
    skillWorkflows: {
      'paseo-engineering': sampleWorkflow,
    },
    unmanagedProfiles: [
      { id: 'local_coder', name: 'Local Coder', provider: 'codex', model: 'gpt-6.3-astra', systemPrompt: 'Local prompt' },
    ],
  };

  rpcHandler = (name, data) => {
    assert.equal(name, 'paseoshared.hub.kit.publish');
    publishedPayloads.push(data);
    return {
      ok: true,
      unchanged: false,
      previousRevision: kit.baseRevision,
      newRevision: 'c'.repeat(40),
      commitShortSha: 'ccccccc',
      kit,
      hubSource: { repository: kit.repository, branch: kit.branch, sourceRevision: 'c'.repeat(40) },
    };
  };

  let hiddenCtrl!: ReturnType<typeof useHiddenUpstreamController>;
  function RolesHarness() {
    const reorder = useRoleReorderController({
      kit,
      writable: true,
      hostModels: [],
      rpc: uiHook.rpc,
      onPublishBusyChange: () => {},
      onGitPublished: () => {},
      onPushHost: async () => ({ ok: true, message: 'ok' }),
      toast: { show: () => {}, error: () => {} },
    });
    hiddenCtrl = useHiddenUpstreamController({
      onRequestLatest: unexpectedWorkflowConflict,
      kit,
      writable: true,
      hostModels: [],
      rpc: uiHook.rpc,
      onPublishBusyChange: () => {},
      onGitPublished: () => {},
      onPushHost: async () => ({ ok: true, message: 'ok' }),
      toast: { show: () => {}, error: () => {} },
    });
    return RolesView({
      ...useFleetTranslation(),
      kit,
      profiles: kit.profiles,
      loading: false,
      revalidating: false,
      loadError: null,
      writable: true,
      isCheckingWritable: false,
      hubSupported: true,
      hostModels: [],
      fleetCatalog: makeSampleFleetCatalog(),
      remoteUpdateNotice: null,
      reorder,
      hiddenRestore: hiddenCtrl,
      syncableTargetsCount: 0,
      compact: false,
      colors: FALLBACK_COLORS,
      onOpenCreatePreset: () => {}, onOpenCreatePersonalAgent: () => {},
      onOpenEditRole: () => {},
      onDuplicateRole: () => {},
      onRetryLoad: () => {},
      onApplyRemoteUpdate: () => {},
      onDismissRemoteUpdate: () => {},
      onReloadKit: async () => true,
    });
  }

  uiHook.locale = 'en';
  const enTree = render(RolesHarness);
  expectedHookOrder = [...hookOrderLog];
  const enText = textOf(enTree);
  assert.doesNotMatch(enText, /[\u4e00-\u9fff]/, 'Zero CJK leaks in English RolesView');
  assert.match(enText, /Personal Agents.*Root Architect.*Think from root invariants/);
  assert.match(enText, /Type & in a chat.*New chat.*model menu at bottom-left/);
  uiHook.locale = 'zh-CN';
  assert.match(textOf(render(RolesHarness)), /已有对话输入 & 点名派活.*新会话.*左下角模型菜单/);
  uiHook.locale = 'en';
  assert.match(enText, /Model Presets.*Gemini 4 Carbon/);
  assert.match(enText, /Import Local Paseo Profiles.*Local Coder/);
  assert.doesNotMatch(enText, /Isolated Worker/, 'RolesView must not leak disabled skill workflows');

  // Toggle Personal Agent OFF via CompactSwitch -> publishes enabled:false and cleanly resets publish.isActive
  const toggleAgentSwitch = collect(
    render(RolesHarness),
    (el) => el.type === 'Pressable' && el.props.accessibilityRole === 'switch' && el.props.accessibilityLabel === 'Toggle agent Root Architect',
  )[0];
  assert.ok(toggleAgentSwitch);
  toggleAgentSwitch.props.onPress();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(publishedPayloads.length, 1);
  assert.deepEqual(publishedPayloads[0].upsertedProfiles, [
    {
      id: 'my_architect',
      name: 'Root Architect',
      provider: 'antigravity',
      model: 'gemini-4-carbon',
      systemPrompt: 'Think from root invariants.',
      enabled: false,
    },
  ]);
  assert.equal(hiddenCtrl.publish.isActive, false, 'publish controller must reset cleanly after toggle');
  publishedPayloads.length = 0;

  // Verify SkillsView hosts the expandable Skill Workflow Studio (under collapsed Hidden Upstream Skills when disabled) and toggles private skills OFF
  states = [];
  expectedHookOrder = null;
  uiHook.locale = 'en';
  function SkillsHarness() {
    const reorder = useRoleReorderController({
      kit,
      writable: true,
      hostModels: [],
      rpc: uiHook.rpc,
      onPublishBusyChange: () => {},
      onGitPublished: () => {},
      onPushHost: async () => ({ ok: true, message: 'ok' }),
      toast: { show: () => {}, error: () => {} },
    });
    hiddenCtrl = useHiddenUpstreamController({
      onRequestLatest: unexpectedWorkflowConflict,
      kit,
      writable: true,
      hostModels: [],
      rpc: uiHook.rpc,
      onPublishBusyChange: () => {},
      onGitPublished: () => {},
      onPushHost: async () => ({ ok: true, message: 'ok' }),
      toast: { show: () => {}, error: () => {} },
    });
    return SkillsView({
      ...useFleetTranslation(),
      kit,
      skills: kit.skills,
      loading: false,
      revalidating: false,
      loadError: null,
      writable: true,
      isCheckingWritable: false,
      hubSupported: true,
      hostModels: [],
      fleetCatalog: makeSampleFleetCatalog(),
      reorder,
      remoteUpdateNotice: null,
      hiddenRestore: hiddenCtrl,
      syncableTargetsCount: 0,
      compact: false,
      colors: FALLBACK_COLORS,
      onOpenCreateSkill: () => {},
      onOpenEditSkill: () => {},
      onRetryLoad: () => {},
      onApplyRemoteUpdate: () => {},
      onDismissRemoteUpdate: () => {},
      onReloadKit: async () => true,
    });
  }
  const initialSkillsTree = render(SkillsHarness);
  expectedHookOrder = [...hookOrderLog];
  assert.doesNotMatch(textOf(initialSkillsTree), /Isolated Worker/, 'Hidden disabled skill workflow stays collapsed initially');

  // Expand Hidden Upstream Skills (1) -> click Agent Flow (2) on paseo-engineering
  const hiddenSectionToggle = collect(
    initialSkillsTree,
    (el) => el.type === 'Pressable' && textOf(el).includes('Hidden Upstream Skills'),
  )[0];
  assert.ok(hiddenSectionToggle);
  hiddenSectionToggle.props.onPress();
  const expandedHiddenTree = render(SkillsHarness);
  const openFlowBtn = collect(
    expandedHiddenTree,
    (el) => el.type === 'Pressable' && el.props.accessibilityLabel === 'Toggle agent flow diagram for paseo-engineering',
  )[0];
  assert.ok(openFlowBtn);
  openFlowBtn.props.onPress();
  const flowTree = render(SkillsHarness);
  assert.match(textOf(flowTree), /Disabled.*Isolated Worker.*Writable/);

  const svgIcons = collect(flowTree, (el) => typeof el.props?.icon?.svg === 'string');
  assert.ok(svgIcons.length >= 1, 'Expected vertical Bézier workflow SVG connector icon in SkillsView');
  assert.match(String(svgIcons[0].props.icon.svg), /\bC\s+\d+/);

  const gear2Btn = collect(flowTree, (el) => el.type === 'Pressable' && el.props.accessibilityLabel === 'Gear 2 · Deep Solve')[0];
  assert.ok(gear2Btn);
  gear2Btn.props.onPress();
  const gear2Tree = render(SkillsHarness);
  assert.match(textOf(gear2Tree), /Selected Node.*1\. User Align.*Human Gate/);

  const buildNode = collect(
    gear2Tree,
    (el) => el.type === 'Pressable' && el.props.testID === 'workflow-stage-node-implement',
  )[0];
  assert.ok(buildNode);
  buildNode.props.onPress();
  const afterStageSelectTree = render(SkillsHarness);
  assert.match(textOf(afterStageSelectTree), /Selected Node.*2\. Isolated Build.*Parallel/);

  const editNodeBtn = collect(
    afterStageSelectTree,
    (el) => el.type === 'Pressable' && el.props.accessibilityLabel === 'Edit Node Text',
  )[0];
  assert.equal(editNodeBtn, undefined);
  const editingNodeTree = render(SkillsHarness);
  const nameInput = collect(
    editingNodeTree,
    (el) => el.type === 'TextInput' && el.props.accessibilityLabel === 'Node Name',
  )[0];
  assert.ok(nameInput);
  nameInput.props.onChangeText('Worktree Build v2');
  const saveNodeTree = render(SkillsHarness);
  const saveNodeBtn = collect(
    saveNodeTree,
    (el) => el.type === 'Pressable' && el.props.accessibilityLabel === 'Save',
  )[0];
  assert.ok(saveNodeBtn);
  saveNodeBtn.props.onPress();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(publishedPayloads.length, 1);
  assert.equal(publishedPayloads[0].upsertedSkills[0].name, 'paseo-engineering');
  assert.equal(publishedPayloads[0].upsertedSkills[0].preserveDisabled, true);
  assert.equal(
    publishedPayloads[0].upsertedSkills[0].workflow.modes[1].stages[1].name.en,
    'Worktree Build v2',
  );

  // Toggle private skill OFF via CompactSwitch
  uiHook.locale = 'zh-CN';
  const skillsTree = render(SkillsHarness);
  const toggleSkillSwitch = collect(
    skillsTree,
    (el) => el.type === 'Pressable' && el.props.accessibilityRole === 'switch' && el.props.accessibilityLabel === '切换技能 article-publisher 启用状态',
  )[0];
  assert.ok(toggleSkillSwitch);
  toggleSkillSwitch.props.onPress();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(publishedPayloads.length, 2);
  assert.deepEqual(publishedPayloads[1].disabledSkills, ['article-publisher']);
  assert.deepEqual(publishedPayloads[1].deletedSkills, []);
  assert.equal(hiddenCtrl.publish.isActive, false);
});

function beginRedesignTest(ctx: import('node:test').TestContext) {
  const previous = { locale: uiHook.locale, settingsState, rpcHandler };
  states = [];
  expectedHookOrder = null;
  uiHook.locale = 'zh-CN';
  ctx.after(() => {
    uiHook.composers = [];
    uiHook.locale = previous.locale;
    settingsState = previous.settingsState;
    rpcHandler = previous.rpcHandler;
    states = [];
    expectedHookOrder = null;
    clearKitClientCache();
  });
}

function unexpectedWorkflowConflict() {
  assert.fail('Unexpected workflow conflict');
}

function flowKit() {
  const kit = routeFixture();
  const workflow = {
    version: 1 as const,
    roles: [
      { id: 'worker', writable: true, name: '执行', summary: '实现功能' },
      { id: 'triage', writable: false, name: '分流', summary: '明确范围' },
    ],
    modes: ['日常', '深入'].map((name, i) => ({
      id: 'gear' + i, name, stages: [
        { id: 'plan', name: '计划', role: 'triage' },
        { id: 'build', name: { en: 'Build', 'zh-CN': '实现' }, role: 'worker', count: '1' },
      ],
    })),
  };
  kit.skillWorkflows = { 'code-review': workflow };
  return { kit, workflow };
}

function flowDashboard(devices: string[] = []) {
  clearKitClientCache();
  settingsState = {
    status: 'ready', values: PolicySchema.parse({ repository: TEST_REPO }),
    revision: 'r1', saving: false, save: async () => true, reload: async () => {},
  };
  const draw = () => render(Dashboard, { layout: { compact: false, platform: 'web' } });
  draw();
  assert.equal(stateCursor, 117);
  const hub = findHubSlot();
  const slot = states.findIndex((s, i) => i > hub + 12 && s === null && states[i + 1] === false && states[i + 2] === false);
  assert.ok(slot > 0);
  const { kit } = flowKit();
  const hosts = devices.map((id) => ({
    registrationId: 'reg_' + id, serverId: id, label: id, status: 'online', enabled: true, isSelf: false,
  }));
  states[hub] = { supported: true, self: null, hosts, hubSource: null };
  states[hub + 1] = true;
  states[slot] = kit;
  expectedHookOrder = [...hookOrderLog];
  const press = (label: string) => {
    const action = catalogButton(draw(), label);
    assert.ok(!action.disabled, label);
    action.onPress();
  };
  const select = (stage: string) => collect(draw(), (el) => el.props?.testID === 'workflow-stage-node-' + stage)[0].props.onPress();
  return { draw, press, select, kit, slot };
}

function assertNoInputOutlines(tree: unknown) {
  const inputs = collect(tree, (el) => el.type === 'TextInput');
  assert.ok(inputs.length > 0);
  for (const { props } of inputs) {
    const label = props.accessibilityLabel ?? props.placeholder;
    assert.equal(props.style.outlineWidth, 0, label);
    assert.equal(props.style.outlineColor, 'transparent', label);
  }
}

function field(tree: unknown, label: string) {
  const inputs = collect(tree, (el) => el.type === 'TextInput' && el.props.accessibilityLabel === label);
  assert.equal(inputs.length, 1, label);
  return inputs[0].props;
}

const flowToggle = '切换技能 code-review 的 Agent 流程图';

test('Flow keeps node drafts across gears and collapse, restores discarded changes, and guards navigation', (ctx) => {
  beginRedesignTest(ctx);
  const { draw, press, select } = flowDashboard();
  press('共享技能');
  press(flowToggle);
  assert.doesNotMatch(textOf(draw()), /编辑节点属性|处未保存/);
  assertNoInputOutlines(draw());
  field(draw(), '节点名称').onChangeText('计划甲');
  select('build');
  field(draw(), '并发实例数').onChangeText('2..1');
  assert.match(textOf(draw()), /请写数字/);
  assert.match(textOf(draw()), /还差：并发实例数格式/);
  assert.equal(catalogButton(draw(), '保存').disabled, true);
  field(draw(), '并发实例数').onChangeText('1..N');
  assert.ok(!catalogButton(draw(), '保存').disabled);
  press('深入');
  select('build');
  assert.equal(field(draw(), '并发实例数').value, '1');
  field(draw(), '节点名称').onChangeText('深入实现');
  assert.match(textOf(draw()), /● 3 处未保存/);
  press(flowToggle);
  assert.match(textOf(draw()), /● 3 处未保存/);
  press('同步设备');
  assert.match(textOf(draw()), /流程图还有 3 处修改没保存/);
  press('回去看看');
  assert.equal(field(draw(), '节点名称').value, '计划甲');
  select('build');
  assert.equal(field(draw(), '并发实例数').value, '1..N');
  field(draw(), '并发实例数').onChangeText('1');
  assert.match(textOf(draw()), /● 2 处未保存/);
  press('放弃修改');
  assert.match(textOf(draw()), /已放弃 2 处修改/);
  press('撤销');
  press('深入');
  select('build');
  assert.equal(field(draw(), '节点名称').value, '深入实现');
  press('编辑 SKILL.md');
  assert.match(textOf(draw()), /流程图还有 2 处修改没保存/);
  press('放弃并离开');
  const editor = collect(draw(), (el) => el.type === SkillEditorBody)[0];
  assert.equal(editor.props.originalName, 'code-review');
  editor.props.onClose();
  assert.doesNotMatch(textOf(draw()), /处未保存/);
});

test('Candidate role opens in Shared Skills, same-tab back goes through the editor and only a save flashes the row', (ctx) => {
  beginRedesignTest(ctx);
  ctx.mock.timers.enable({ apis: ['setTimeout'] });
  const { draw, press, select } = flowDashboard();
  press('共享技能');
  press(flowToggle);
  press('深入');
  select('build');
  field(draw(), '节点名称').onChangeText('实现草稿');
  press('上移角色 review');
  press('编辑角色 coder');
  assert.match(textOf(draw()), /先保存或放弃执行模型优先级的修改，再去编辑角色。/);
  assert.equal(collect(draw(), (el) => el.type === RoleEditBody).length, 0);
  press('上移角色 coder');
  press('编辑角色 coder');
  const editor = collect(draw(), (el) => el.type === RoleEditBody)[0].props;
  assert.deepEqual(editor.returnTo, { nav: 'skills', skillName: 'code-review', modeId: 'gear1', stageId: 'build', sourceEpoch: 0 });
  assert.equal(editor.stageName, '实现草稿');
  assert.equal(editor.usageCount, 2);
  assert.equal(catalogButton(draw(), '共享技能').accessibilityState.selected, true);
  let requested = false;
  editor.closeHandlerRef.current = () => { requested = true; };
  press('共享技能');
  assert.ok(requested);
  editor.onClose();
  assert.equal(field(draw(), '节点名称').value, '实现草稿');
  assert.doesNotMatch(textOf(draw()), /已保存/);
  press('编辑角色 coder');
  collect(draw(), (el) => el.type === RoleEditBody)[0].props.onSaved();
  assert.match(textOf(draw()), /已保存/);
  ctx.mock.timers.tick(2000);
  assert.doesNotMatch(textOf(draw()), /已保存/);
  assert.equal(field(draw(), '节点名称').value, '实现草稿');
});

test('Role creation intents, explicit conversions, prompt validation and return banner keep their hook order', (ctx) => {
  beginRedesignTest(ctx);
  const { draw, press } = flowDashboard();
  assert.doesNotMatch(textOf(draw()), /添加角色|我的角色|systemPrompt/);
  for (const [label, intent] of [['新建个人 Agent', 'personal'], ['新建模型预设', 'preset']]) {
    press(label);
    const editor = collect(draw(), (el) => el.type === RoleEditBody)[0].props;
    assert.equal(editor.intent, intent);
    editor.onClose();
  }
  states = [];
  expectedHookOrder = null;
  const base = catalogRoleProps();
  const create = () => render(RoleEditBody, { ...base, roleId: null, intent: 'preset' });
  assert.match(textOf(create()), /新建模型预设/);
  assert.equal(stateCursor, 20);
  expectedHookOrder = [...hookOrderLog];
  assert.equal(collect(create(), (el) => el.type === 'TextInput' && el.props.multiline).length, 0);
  field(create(), '名称').onChangeText('代码 审阅');
  const model = collect(create(), (el) => el.type === ModelConfigForm)[0].props.value;
  collect(create(), (el) => el.type === 'Pressable' && /改建个人 Agent/.test(textOf(el)))[0].props.onPress();
  assert.match(textOf(create()), /新建个人 Agent.*在对话里输入 &「代码 审阅」 召唤它。/);
  assert.deepEqual(collect(create(), (el) => el.type === ModelConfigForm)[0].props.value, model);
  assert.match(textOf(create()), /还差：系统提示词/);
  assert.equal(catalogButton(create(), '保存并同步角色').disabled, true);
  field(create(), '系统提示词').onChangeText('核对变更。');
  assert.ok(!catalogButton(create(), '保存并同步角色').disabled);
  states = [];
  const kit = makeSampleKit({ profiles: [{ ...base.kit.profiles[0], systemPrompt: 'Review' }] });
  const edit = () => render(RoleEditBody, {
    ...base, kit, usageCount: 2, stageName: '检查', returnTo: { skillName: 'code-review' },
  });
  assert.match(textOf(edit()), /共享技能 \/ code-review \/ 检查.*修改会影响所有用到「Reviewer」的地方：2 个节点/);
  field(edit(), '系统提示词').onChangeText(' ');
  assert.equal(catalogButton(edit(), '保存并同步角色').disabled, true);
  catalogButton(edit(), '← 返回流程图').onPress();
  assert.match(textOf(edit()), /继续编辑.*放弃并返回/);
  catalogButton(edit(), '继续编辑').onPress();
  catalogButton(edit(), '转为模型预设').onPress();
  assert.match(textOf(edit()), /编辑模型预设/);
  assert.ok(!catalogButton(edit(), '保存并同步角色').disabled);
});

test('Workflow save retains drafts on Git failure, clears them at Git success and retries only failed devices', async (ctx) => {
  beginRedesignTest(ctx);
  const { SkillWorkflowCard } = await import('../client/skill-workflow-card.tsx');
  const { kit, workflow } = flowKit();
  const writes: Record<string, unknown>[] = [];
  const pushes: string[] = [];
  const gate = Promise.withResolvers<void>();
  const hosts = ['alpha', 'beta'].map((label) => makeHostModel({ label, serverId: label }));
  let hidden!: ReturnType<typeof useHiddenUpstreamController>;
  const options = {
    kit, writable: true, hostModels: hosts, t: createStaticTranslator('zh-CN'), rpc: uiHook.rpc,
    onRequestLatest: unexpectedWorkflowConflict,
    onPublishBusyChange: () => {}, onGitPublished: () => {},
    onPushHost: async (id: string) => {
      pushes.push(id);
      await gate.promise;
      if (id === 'beta' && pushes.length === 2) return { ok: false, message: 'offline' };
      return { ok: true, message: 'ok' };
    },
    toast: { show: () => {}, error: () => {} },
  };
  rpcHandler = (_name, input) => {
    writes.push(input);
    if (writes.length === 1) return { ok: false, code: 'PUSH_FAILED', message: 'Unavailable' };
    return { ok: true, kit, newRevision: 'b'.repeat(40), hubSource: {} };
  };
  function Harness() {
    const reorder = useRoleReorderController(options);
    hidden = useHiddenUpstreamController({ ...options, priority: reorder.priority });
    return SkillWorkflowCard({
      skillName: 'code-review', workflow, skillEnabled: true, kit, reorder, flow: hidden.flow,
      fleetCatalog: makeSampleFleetCatalog(), hostModels: hosts, writable: true, busy: hidden.publish.isActive,
      selectedStageId: 'build', locale: 'zh-CN', compact: false, colors: FALLBACK_COLORS, t: options.t,
    });
  }
  const draw = () => render(Harness);
  const press = (label: string) => {
    const button = catalogButton(draw(), label);
    assert.ok(!button.disabled, label);
    button.onPress();
  };
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  field(draw(), '节点名称').onChangeText('构建');
  expectedHookOrder = [...hookOrderLog];
  press('上移角色 review');
  const dirty = /● 2 处未保存：节点设置 · 执行模型优先级（同时用于 2 个节点）/;
  assert.match(textOf(draw()), dirty);
  press('放弃修改');
  assert.match(textOf(draw()), /已放弃 2 处修改/);
  assert.equal(hidden.flow.count, 0);
  press('撤销');
  assert.match(textOf(draw()), dirty);
  press('保存并同步到 2 台设备');
  assert.match(textOf(draw()), /正在保存到配置仓库/);
  assert.equal(collect(draw(), (el) => el.type === 'TextInput').length, 0);
  await flush();
  assert.equal(writes.length, 1);
  const saved = writes[0] as { upsertedSkills: { workflow: typeof workflow }[]; roleRoutes: { roles: { worker: string[] } } };
  assert.deepEqual(saved.upsertedSkills[0].workflow.modes[0].stages[1].name, { en: 'Build', 'zh-CN': '构建' });
  assert.deepEqual(saved.roleRoutes.roles.worker, ['review', 'coder']);
  assert.match(textOf(draw()), /没保存成功.*你的修改还在/);
  assert.equal(hidden.flow.count, 2);
  press('重试');
  await flush();
  assert.match(textOf(draw()), /正在同步 0\/2 台设备.*alpha.*beta/);
  assert.equal(hidden.flow.count, 0);
  assert.equal(hidden.flow.priorityDirty, false);
  assert.equal(hidden.flow.ui.priorityOrigin, undefined);
  assert.deepEqual(hidden.flow.ui.nodeDrafts, {});
  assert.doesNotMatch(textOf(draw()), /完成|处未保存/);
  gate.resolve();
  await flush();
  assert.match(textOf(draw()), /1\/2 台已同步。「beta」失败：offline/);
  assert.equal(hidden.flow.count, 0);
  assert.ok(!catalogButton(draw(), '完成').disabled);
  press('详情 ▾');
  assert.match(textOf(draw()), /重试此设备/);
  press('重试失败的设备');
  await flush();
  assert.match(textOf(draw()), /已同步到 2 台设备 ✓/);
  assert.equal(hidden.flow.count, 0);
  assert.deepEqual(pushes, ['alpha', 'beta', 'beta']);
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[0], writes[1]);
});

test('Workflow conflict confirms replacement, preserves drafts on failed reload and saves against the refreshed revision', async (ctx) => {
  beginRedesignTest(ctx);
  const { draw, press, select, kit, slot } = flowDashboard();
  const writes: Record<string, unknown>[] = [];
  const reads: Record<string, unknown>[] = [];
  const latest = structuredClone(kit);
  latest.baseRevision = 'b'.repeat(40);
  latest.effectiveRevision = latest.baseRevision + '+' + 'e'.repeat(40);
  latest.skillWorkflows['code-review'].modes[0].stages[1].name['zh-CN'] = '远端名称';
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  rpcHandler = (name, input) => {
    if (name === 'paseoshared.hub.kit.get') {
      reads.push(input);
      if (reads.length === 1) throw Error('Offline');
      return latest;
    }
    if (name === 'paseoshared.hub.kit.publish') {
      writes.push(input);
      if (writes.length === 1) return { ok: false, code: 'CONFLICT', message: 'Changed', remoteRevision: latest.baseRevision };
      return { ok: true, kit: latest, newRevision: latest.baseRevision, hubSource: {} };
    }
    throw Error(name);
  };
  press('共享技能');
  press(flowToggle);
  select('build');
  field(draw(), '节点名称').onChangeText('本地草稿');
  press('上移角色 review');
  press('保存');
  await flush();
  assert.match(textOf(draw()), /没保存成功.*继续编辑.*加载最新/);
  assert.doesNotMatch(textOf(draw()), /重试/);
  press('加载最新');
  assert.match(textOf(draw()), /加载最新会覆盖流程图的 2 处未保存修改/);
  press('回去看看');
  assert.equal(states[slot], kit);
  assert.equal(reads.length, 0);
  press('加载最新');
  press('放弃并离开');
  await flush();
  assert.equal(reads.length, 1);
  assert.equal(states[slot], kit);
  assert.match(textOf(draw()), /本地草稿.*没保存成功/s);
  press('加载最新');
  assert.match(textOf(draw()), /加载最新会覆盖流程图的 2 处未保存修改/);
  press('放弃并离开');
  await flush();
  assert.equal(writes.length, 1);
  assert.deepEqual(reads, Array(2).fill({ mode: 'refresh', forceRefresh: true, checkWritable: true }));
  assert.equal(states[slot], latest);
  assert.equal(field(draw(), '节点名称').value, '远端名称');
  assert.doesNotMatch(textOf(draw()), /处未保存|没保存成功|加载最新会覆盖/);
  field(draw(), '节点名称').onChangeText('重新编辑');
  press('上移角色 review');
  press('保存');
  await flush();
  assert.equal(writes.length, 2);
  assert.equal(writes[1].baseRevision, latest.baseRevision);
  assert.equal(writes[1].roleRoutesBaseRevision, latest.effectiveRevision);
  assert.match(textOf(draw()), /已保存/);
});

test('A stale or uninitialized conflict reload keeps the original workflow accessible for continued editing', async (ctx) => {
  beginRedesignTest(ctx);
  const { draw, press, kit, slot } = flowDashboard();
  const gate = Promise.withResolvers<unknown>();
  let reads = 0;
  rpcHandler = (name) => {
    if (name === 'paseoshared.hub.kit.publish') return { ok: false, code: 'CONFLICT', message: 'Changed' };
    if (name === 'paseoshared.hub.kit.get') {
      reads++;
      if (reads === 1) return gate.promise;
      return { ...kit, stale: true, fromCache: true, writable: false };
    }
    throw Error(name);
  };
  press('共享技能');
  press(flowToggle);
  field(draw(), '节点名称').onChangeText('保留草稿');
  press('保存');
  await new Promise((resolve) => setImmediate(resolve));
  press('加载最新');
  press('放弃并离开');
  assert.match(textOf(draw()), /刷新中/);
  assert.doesNotMatch(textOf(draw()), /放弃并离开|继续编辑|重试/);
  gate.resolve({ ...kit, needsInit: true, baseRevision: null, effectiveRevision: null, skills: [], skillWorkflows: {} });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(states[slot], kit);
  press('加载最新');
  press('放弃并离开');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(reads, 2);
  press('继续编辑');
  assert.equal(field(draw(), '节点名称').value, '保留草稿');
  assert.match(textOf(draw()), /● 1 处未保存/);
});

test('Completing a failed device sync unlocks editing and toggles without discarding the published kit or re-publishing', async (ctx) => {
  beginRedesignTest(ctx);
  const { draw, press, kit, slot } = flowDashboard(['alpha', 'beta']);
  const saved = structuredClone(kit);
  saved.baseRevision = 'b'.repeat(40);
  saved.skillWorkflows['code-review'].modes[0].stages[0].name = '仓库已写入';
  let writes = 0;
  const pushes: unknown[] = [];
  rpcHandler = (name, input) => {
    if (name === 'paseoshared.hub.kit.publish') {
      writes++;
      return { ok: true, kit: saved, newRevision: saved.baseRevision, hubSource: {} };
    }
    if (name === 'paseoshared.hub.push.start') {
      pushes.push(input.targetServerId);
      if (input.targetServerId === 'beta') throw Error('Offline');
      return { jobId: 'job_alpha', targetServerId: 'alpha', status: 'running' };
    }
    if (name === 'paseoshared.hub.push.status') {
      return {
        found: true, jobId: 'job_alpha', targetServerId: 'alpha', status: 'succeeded',
        result: {
          sourceRevision: saved.baseRevision, appliedOverrides: {}, inspection: null, hubSource: null,
          observation: { serverId: 'alpha', sourceRevision: saved.baseRevision, status: 'applied' },
        },
      };
    }
    return {};
  };
  press('共享技能');
  press(flowToggle);
  field(draw(), '节点名称').onChangeText('仓库已写入');
  press('保存并同步到 2 台设备');
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(textOf(draw()), /1\/2 台已同步。「beta」失败/);
  assert.equal(states[slot], saved);
  press('同步设备');
  assert.doesNotMatch(textOf(draw()), /流程图还有.*没保存/);
  assert.equal(catalogButton(draw(), '同步设备').accessibilityState.selected, true);
  press('去处理');
  assert.match(textOf(draw()), /重试此设备/);
  press('完成');
  assert.doesNotMatch(textOf(draw()), /失败|处未保存|重试此设备|去处理/);
  assert.equal(field(draw(), '节点名称').value, '仓库已写入');
  assert.ok(!catalogButton(draw(), '切换技能 code-review 启用状态').disabled);
  field(draw(), '节点名称').onChangeText('再次修改');
  assert.ok(!catalogButton(draw(), '保存并同步到 2 台设备').disabled);
  assert.equal(writes, 1);
  assert.deepEqual(pushes.sort(), ['alpha', 'beta']);
});

test('Legacy instance counts survive unrelated edits, but changed invalid counts still block saving', async (ctx) => {
  beginRedesignTest(ctx);
  const { draw, press, kit } = flowDashboard();
  kit.skillWorkflows['code-review'].modes[0].stages[0].count = 'auto';
  const writes: Record<string, unknown>[] = [];
  rpcHandler = (_name, input) => {
    writes.push(input);
    return { ok: true, kit, newRevision: 'b'.repeat(40), hubSource: {} };
  };
  press('共享技能');
  press(flowToggle);
  field(draw(), '节点名称').onChangeText('本地名称');
  assert.doesNotMatch(textOf(draw()), /请写数字|还差：并发实例数格式/);
  assert.ok(!catalogButton(draw(), '保存').disabled);
  field(draw(), '并发实例数').onChangeText('2..1');
  assert.match(textOf(draw()), /请写数字.*还差：并发实例数格式/);
  assert.equal(catalogButton(draw(), '保存').disabled, true);
  field(draw(), '并发实例数').onChangeText('auto');
  assert.doesNotMatch(textOf(draw()), /请写数字|还差：并发实例数格式/);
  press('保存');
  await new Promise((resolve) => setImmediate(resolve));
  const skills = writes[0].upsertedSkills as { workflow: ReturnType<typeof flowKit>['workflow'] }[];
  assert.equal(skills[0].workflow.modes[0].stages[0].count, 'auto');
  assert.equal(skills[0].workflow.modes[0].stages[0].name, '本地名称');
});

const settlePicker = () => new Promise<void>((resolve) => setImmediate(resolve));

async function setupPicker(ctx: import('node:test').TestContext, prompt: string, compact = false) {
  beginRedesignTest(ctx);
  const { registerPersonalAgentComposer } = await import('../client/composer-personal-agent.tsx');
  let pill!: (props: object) => unknown;
  let popup!: (props: object) => unknown;
  let cleaned = false;
  const events = { opened: 0, closed: 0, screen: null as unknown };
  const focused: unknown[] = [];
  const panels: unknown[] = [];
  const calls: unknown[] = [];
  async function focus(options?: unknown) { focused.push(options); }
  function setPrompt(value: string) {
    composer = Object.freeze({ prompt: value, setPrompt, focus });
    uiHook.composers = [composer];
  }
  let composer = Object.freeze({ prompt, setPrompt, focus });
  const props = {
    workspaceId: 'demo', agentId: 'current', theme: { colors: FALLBACK_COLORS }, layout: { compact },
    openPopover(component: typeof popup) { popup = component; events.opened++; },
    openScreen(input: unknown) { events.screen = input; },
    close() { events.closed++; },
  };
  const client = {
    i18n: { locale: 'zh-CN' },
    composers: undefined as undefined | ((selector: { agentId: string }) => readonly unknown[]),
    addSlashCommand() { assert.fail('Unexpected command registration'); },
    addComposerPillItem(item: { id: string; Component: typeof pill }) {
      assert.equal(item.id, 'personal-agent');
      pill = item.Component;
      return () => { cleaned = true; };
    },
    workspaceLayout(id: string) {
      assert.equal(id, 'demo');
      return { open(panel: unknown) { panels.push(panel); } };
    },
  };
  function install(canOpenStudio: boolean) {
    const cleanups = registerPersonalAgentComposer(client as never, { canOpenStudio });
    assert.equal(cleanups.length, 1);
    ctx.after(() => { cleanups[0](); assert.ok(cleaned); });
  }
  ctx.after(() => { uiHook.workspaceLayout = undefined; });
  const profile = { id: 'check', name: 'Code Review', provider: 'codex', model: 'sample', systemPrompt: 'One\nline' };
  const host = {
    profiles: [profile, { ...profile, id: 'second', name: 'Writer' }],
    invoke: (): unknown => ({ ok: true, childAgentId: 'child', profileId: 'check', profileName: 'Code Review' }),
  };
  rpcHandler = (name, input) => {
    if (name === 'paseoshared.personal.list') return { profiles: host.profiles };
    assert.equal(name, 'paseoshared.personal.invoke');
    calls.push(input);
    return host.invoke();
  };
  install(true);
  const pillSlots = states;
  function drawPill() {
    states = pillSlots;
    const tree = render(() => pill(props));
    effectCallbacks[0]();
    return tree;
  }
  assert.equal(drawPill(), null);
  uiHook.composers = [composer];
  const manual = () => collect(drawPill(), (el) => el.type === 'Pressable')[0].props.onPress();
  let pickerHooks: string[] | undefined;
  function draw() {
    const tree = render(() => popup(props));
    pickerHooks ??= [...hookOrderLog];
    assert.deepEqual(hookOrderLog, pickerHooks, 'Picker hook order must stay constant across result and focus changes');
    return tree;
  }
  let cleanups: Array<() => void> = [];
  function unmount() {
    for (const cleanup of cleanups) cleanup();
    cleanups = [];
  }
  async function load(inputHandle?: object) {
    unmount();
    states = [];
    const tree = draw();
    if (inputHandle) field(tree, '召唤名或 ID').ref.current = inputHandle;
    cleanups = effectCallbacks.map((run) => run()).filter((fn) => typeof fn === 'function');
    await settlePicker();
    return draw();
  }
  const search = () => field(draw(), '召唤名或 ID');
  function key(key: string, modifiers = {}) {
    let prevented = false;
    const input = search();
    input.onKeyPress({ nativeEvent: { key, ...modifiers }, preventDefault() { prevented = true; } });
    if (key === 'Enter') input.onSubmitEditing();
    return prevented;
  }
  return {
    host, client, drawPill, manual, draw, load, unmount, search, key, events, focused, panels, calls, install,
    get composer() { return composer; },
  };
}

function mockPickerFocus(ctx: import('node:test').TestContext) {
  const frames = new Map<number, FrameRequestCallback>();
  let nextId = 0;
  const { requestAnimationFrame, cancelAnimationFrame } = globalThis;
  globalThis.requestAnimationFrame = (callback) => {
    frames.set(++nextId, callback);
    return nextId;
  };
  globalThis.cancelAnimationFrame = (id) => { frames.delete(id); };
  ctx.after(() => {
    if (requestAnimationFrame) globalThis.requestAnimationFrame = requestAnimationFrame;
    else Reflect.deleteProperty(globalThis, 'requestAnimationFrame');
    if (cancelAnimationFrame) globalThis.cancelAnimationFrame = cancelAnimationFrame;
    else Reflect.deleteProperty(globalThis, 'cancelAnimationFrame');
  });
  const ownerDocument = Object.assign(new EventTarget(), { activeElement: null as unknown, body: {}, documentElement: {} });
  class SearchInput extends EventTarget {
    ownerDocument = ownerDocument;
    focus = ctx.mock.fn(() => {
      ownerDocument.activeElement = this;
      this.dispatchEvent(new Event('focus'));
    });
    blur() {
      if (ownerDocument.activeElement !== this) return;
      ownerDocument.activeElement = ownerDocument.body;
      this.dispatchEvent(new Event('blur'));
      this.dispatchEvent(new Event('focusout'));
    }
    setSelectionRange = ctx.mock.fn((_start: number, _end: number) => {});
  }
  const input = new SearchInput();
  function frame() {
    for (const [id, run] of [...frames]) {
      frames.delete(id);
      run(16);
    }
  }
  return { input, ownerDocument, frames, frame };
}

for (const open of ['trigger', 'pill']) {
  test('Desktop picker keeps focus through all three host dismissals via ' + open, async (ctx) => {
    ctx.mock.timers.enable({ apis: ['setTimeout'] });
    const { input, ownerDocument, frame } = mockPickerFocus(ctx);
    const p = await setupPicker(ctx, open === 'trigger' ? '&Co' : '');
    if (open === 'trigger') p.drawPill();
    else p.manual();
    const onBlur = ctx.mock.fn(() => p.search().onBlur());
    input.addEventListener('focus', () => p.search().onFocus());
    input.addEventListener('blur', onBlur);
    await p.load(input);
    const dismiss = () => input.blur();
    dismiss();
    assert.equal(ownerDocument.activeElement, input);
    requestAnimationFrame(dismiss);
    setTimeout(dismiss, 150);
    frame();
    assert.equal(ownerDocument.activeElement, input);
    frame();
    ctx.mock.timers.tick(100);
    if (open === 'pill') {
      ownerDocument.dispatchEvent(Object.defineProperty(new Event('pointerdown'), 'target', { value: input }));
    }
    ctx.mock.timers.tick(51);
    assert.equal(ownerDocument.activeElement, input);
    assert.equal(onBlur.mock.callCount(), 0);
    assert.equal(input.focus.mock.callCount(), 1);
    assert.equal(p.draw().props.children[0].props.children[0].props.style.color, FALLBACK_COLORS.accent);
    const typed = open === 'trigger' ? 'Code' : '写作';
    p.search().onChangeText(typed);
    assert.equal(p.search().value, typed);
    ctx.mock.timers.tick(150);
    assert.equal(Object.hasOwn(input, 'blur'), false);
    input.blur();
    await Promise.resolve();
    assert.equal(ownerDocument.activeElement, ownerDocument.body);
    assert.equal(onBlur.mock.callCount(), 1);
    p.unmount();
  });
}

test('Desktop picker recovers lost focus after positioning but leaves another focused control alone', async (ctx) => {
  const { input, ownerDocument, frame } = mockPickerFocus(ctx);
  const p = await setupPicker(ctx, '&');
  p.drawPill();
  await p.load(input);
  frame();
  frame();
  for (const target of [null, ownerDocument.body, ownerDocument.documentElement]) {
    ownerDocument.activeElement = target;
    input.dispatchEvent(new Event(target ? 'focusout' : 'blur'));
    await Promise.resolve();
    assert.equal(ownerDocument.activeElement, input);
  }
  input.dispatchEvent(new Event('blur'));
  ownerDocument.activeElement = 'another control';
  await Promise.resolve();
  assert.equal(ownerDocument.activeElement, 'another control');
  p.unmount();
});

test('Desktop picker unmount restores the exact blur descriptor and cancels pending recovery', async (ctx) => {
  const { input, ownerDocument, frames } = mockPickerFocus(ctx);
  const p = await setupPicker(ctx, '');
  p.manual();
  Object.defineProperty(input, 'blur', { value: input.blur.bind(input), configurable: true });
  const original = Object.getOwnPropertyDescriptor(input, 'blur');
  await p.load(input);
  input.blur();
  assert.equal(ownerDocument.activeElement, input);
  input.dispatchEvent(new Event('blur'));
  p.unmount();
  assert.deepEqual(Object.getOwnPropertyDescriptor(input, 'blur'), original);
  assert.equal(frames.size, 0);
  for (const name of ['keydown', 'pointerdown']) assert.equal(getEventListeners(ownerDocument, name).length, 0);
  for (const name of ['blur', 'focusout']) assert.equal(getEventListeners(input, name).length, 0);
  input.blur();
  await Promise.resolve();
  assert.equal(ownerDocument.activeElement, ownerDocument.body);
});

test('Desktop picker recovers from backdrop focus and delayed positioning across two frames', async (ctx) => {
  const { input, ownerDocument, frame, frames } = mockPickerFocus(ctx);
  const p = await setupPicker(ctx, '&Co');
  p.drawPill();
  const backdrop = { role: 'button', tabIndex: 0 };
  requestAnimationFrame(() => { ownerDocument.activeElement = backdrop; });
  const loading = p.load(input);
  assert.equal(ownerDocument.activeElement, input);
  assert.deepEqual(input.setSelectionRange.mock.calls.map((call) => call.arguments), [[2, 2]]);
  frame();
  assert.equal(ownerDocument.activeElement, input);
  assert.equal(input.focus.mock.callCount(), 2);
  ownerDocument.activeElement = backdrop;
  p.search().onBlur();
  frame();
  assert.equal(ownerDocument.activeElement, input);
  assert.equal(input.focus.mock.callCount(), 3);
  assert.equal(frames.size, 0);
  assert.equal(input.setSelectionRange.mock.callCount(), 1);
  await loading;
  const prefix = () => p.draw().props.children[0].props.children[0];
  assert.equal(textOf(prefix()), '&');
  p.search().onFocus();
  assert.equal(prefix().props.style.color, FALLBACK_COLORS.accent);
  p.search().onBlur();
  assert.equal(prefix().props.style.color, FALLBACK_COLORS.foregroundMuted);
});

test('Picker skips redundant focus and cancels pending frames on unmount', async (ctx) => {
  const { input, frames, frame } = mockPickerFocus(ctx);
  const p = await setupPicker(ctx, '');
  p.manual();
  await p.load(input);
  frame();
  assert.equal(input.focus.mock.callCount(), 1);
  assert.equal(input.setSelectionRange.mock.callCount(), 0);
  assert.equal(frames.size, 1);
  p.unmount();
  assert.equal(frames.size, 0);
  await p.load(input);
  assert.equal(frames.size, 1);
  p.unmount();
  assert.equal(frames.size, 0);
});

for (const gesture of ['pointerdown', 'Tab', 'Escape']) {
  test('Picker respects intentional focus changes between frames via ' + gesture, async (ctx) => {
    const { input, ownerDocument, frame } = mockPickerFocus(ctx);
    const p = await setupPicker(ctx, '&');
    p.drawPill();
    await p.load(input);
    frame();
    ownerDocument.dispatchEvent(gesture === 'pointerdown'
      ? new Event('pointerdown')
      : Object.assign(new Event('keydown'), { key: gesture }));
    input.blur();
    assert.equal(ownerDocument.activeElement, ownerDocument.body);
    ownerDocument.activeElement = 'another control';
    p.search().onBlur();
    frame();
    assert.equal(ownerDocument.activeElement, 'another control');
    assert.equal(input.focus.mock.callCount(), 1);
  });
}

test('Picker merges a late composer prefix with rapid search input exactly once', async (ctx) => {
  const p = await setupPicker(ctx, '&');
  p.drawPill();
  await p.load();
  p.search().onChangeText('p');
  p.composer.setPrompt('&f');
  assert.equal(p.search().value, 'fp');
  for (const run of effectCallbacks) run();
  assert.equal(p.search().value, 'fp');
  p.unmount();
  await settlePicker();
  assert.equal(p.composer.prompt, '&fp');
  assert.deepEqual(p.focused, [{ selection: { start: 3, end: 3 } }]);
});

test('Picker follows a delayed composer query and moves the untouched caret to its end', async (ctx) => {
  const { input } = mockPickerFocus(ctx);
  const p = await setupPicker(ctx, '&');
  p.drawPill();
  await p.load(input);
  p.composer.setPrompt('&fp');
  assert.equal(p.search().value, 'fp');
  for (const run of effectCallbacks) run();
  assert.deepEqual(input.setSelectionRange.mock.calls.map((call) => call.arguments), [[2, 2]]);
});

test('Opening Studio from an empty automatic picker leaves focus in settings', async (ctx) => {
  const p = await setupPicker(ctx, '&');
  p.host.profiles = [];
  p.drawPill();
  const empty = await p.load();
  catalogButton(empty, '去新建个人 Agent').onPress();
  p.unmount();
  await settlePicker();
  assert.deepEqual(p.events.screen, { screenId: 'manager', params: { tab: 'roles', create: 'personal' } });
  assert.deepEqual(p.focused, []);
});

test('Compact picker leaves focus on the composer', async (ctx) => {
  const { input, frames } = mockPickerFocus(ctx);
  const compact = await setupPicker(ctx, '&', true);
  compact.drawPill();
  await compact.load(input);
  assert.equal(frames.size, 0);
  assert.equal(input.focus.mock.callCount(), 0);
});

test('Without animation frames the picker retries focus once and cancels the timer on unmount', async (ctx) => {
  ctx.mock.timers.enable({ apis: ['setTimeout'] });
  const p = await setupPicker(ctx, '');
  const input = { focus: ctx.mock.fn() };
  p.manual();
  await p.load(input);
  assert.equal(input.focus.mock.callCount(), 1);
  ctx.mock.timers.tick(0);
  assert.equal(input.focus.mock.callCount(), 2);
  await p.load(input);
  p.unmount();
  ctx.mock.timers.tick(0);
  assert.equal(input.focus.mock.callCount(), 3);
});

test('Host-captured Escape preserves the last keystroke and restores the composer after the trigger', async (ctx) => {
  const p = await setupPicker(ctx, '&');
  let active = 'search';
  p.client.composers = () => [{
    ...p.composer,
    focus(options: unknown) {
      active = 'composer';
      return p.composer.focus(options);
    },
  }];
  p.drawPill();
  await p.load();
  p.search().onChangeText('第');
  p.search().onChangeText('第一');
  // The host bypasses onKeyPress and unmounts before React renders the last change.
  p.unmount();
  active = 'trigger';
  assert.deepEqual(p.focused, []);
  await settlePicker();
  assert.equal(active, 'composer');
  assert.equal(p.composer.prompt, '&第一');
  assert.deepEqual(p.focused, [{ selection: { start: 3, end: 3 } }]);
});

test('Backdrop dismissal uses the live composer and never overwrites a replacement draft', async (ctx) => {
  const p = await setupPicker(ctx, '&');
  p.drawPill();
  await p.load();
  p.search().onChangeText('第一');
  const liveFocus = ctx.mock.fn(async (_options: unknown) => {});
  p.client.composers = ({ agentId }) => {
    assert.equal(agentId, 'current');
    return [{ prompt: '新草稿', setPrompt: () => assert.fail('Draft replaced'), focus: liveFocus }];
  };
  p.unmount();
  await settlePicker();
  assert.deepEqual(liveFocus.mock.calls.map((call) => call.arguments), [[{ selection: { start: 3, end: 3 } }]]);
  assert.deepEqual(p.focused, []);
});

test('Untouched automatic picker keeps the original trigger and restores the end selection', async (ctx) => {
  const p = await setupPicker(ctx, ' ＆Co');
  p.drawPill();
  await p.load();
  p.unmount();
  await settlePicker();
  assert.equal(p.composer.prompt, ' ＆Co');
  assert.deepEqual(p.focused, [{ selection: { start: 4, end: 4 } }]);
});

test('New chat closes the automatic picker without returning focus to the old composer', async (ctx) => {
  const p = await setupPicker(ctx, '&');
  p.drawPill();
  await p.load();
  p.search().onChangeText('Co');
  collect(p.draw(), (el) => el.type === 'Pressable' && textOf(el) === '新会话')[0].props.onPress();
  await settlePicker();
  assert.equal(p.events.closed, 1);
  assert.deepEqual(p.panels, [{ panelId: 'paseo/agent', params: { agentId: 'child' } }]);
  p.unmount();
  await settlePicker();
  assert.equal(p.composer.prompt, '');
  assert.deepEqual(p.focused, []);
});

test('Composer auto-opens once per trigger, restores edits on Escape and deletes an empty trigger on Backspace', async (ctx) => {
  const p = await setupPicker(ctx, '＆');
  assert.match(textOf(p.drawPill()), /& 个人 Agent/);
  p.composer.setPrompt('＆Co');
  p.drawPill();
  assert.equal(p.events.opened, 1);
  const tree = await p.load();
  assert.match(textOf(tree), /Code Review.*sample\s+· One line/);
  assert.doesNotMatch(textOf(tree), /召唤个人 Agent|codex/);
  assert.equal(p.search().autoFocus, true);
  assert.equal(p.search().value, 'Co');
  assert.equal(p.key('Backspace'), false);
  p.search().onChangeText('missing');
  assert.match(textOf(p.draw()), /没有叫「missing」的个人 Agent/);
  assert.ok(p.key('Enter'));
  assert.equal(p.events.closed, 0);
  assert.equal(p.composer.prompt, '＆Co');
  assert.ok(p.key('Escape'));
  assert.equal(p.composer.prompt, '&missing');
  p.drawPill();
  assert.equal(p.events.opened, 1);
  p.composer.setPrompt('');
  p.drawPill();
  p.composer.setPrompt('&');
  p.drawPill();
  assert.equal(p.events.opened, 2);
  await p.load();
  assert.ok(p.key('Backspace'));
  p.unmount();
  await settlePicker();
  assert.equal(p.composer.prompt, '');
  assert.equal(p.events.closed, 2);
  assert.deepEqual(p.focused, [undefined, undefined]);
  assert.deepEqual(p.calls, []);
});

test('Flush picker search clears the filter, resets selection and returns focus without editing the draft', async (ctx) => {
  const p = await setupPicker(ctx, '草稿');
  p.manual();
  const tree = await p.load();
  assert.deepEqual(tree.props.style, { width: 360, maxWidth: '100%', padding: 0 });
  const header = tree.props.children[0];
  assert.equal(header.props.style.height, 42);
  assert.equal(header.props.style.borderBottomWidth, 1);
  assert.equal(header.props.style.borderBottomColor, FALLBACK_COLORS.border);
  assert.equal(header.props.style.borderWidth, undefined);
  assert.equal(header.props.style.borderColor, undefined);
  assertNoInputOutlines(header);
  assert.equal(p.search().style.height, 36);
  assert.equal(p.search().style.borderWidth, 0);
  const focus = ctx.mock.fn();
  const scrollTo = ctx.mock.fn();
  p.search().ref.current = { focus };
  collect(tree, (el) => el.type === 'ScrollView')[0].props.ref.current = { scrollTo };
  p.search().onChangeText('＆Writer');
  assert.ok(catalogButton(p.draw(), '&Writer').accessibilityState.selected);
  const clear = catalogButton(p.draw(), '清空搜索');
  assert.equal(textOf(clear.children), '×');
  assert.equal(clear.style({ pressed: true }).opacity, 0.7);
  assert.equal(clear.style({ pressed: false }).outlineWidth, 0);
  scrollTo.mock.resetCalls();
  clear.onPress();
  assert.equal(p.search().value, '');
  assert.equal(focus.mock.callCount(), 1);
  assert.deepEqual(scrollTo.mock.calls[0].arguments, [{ y: 0, animated: false }]);
  assert.ok(catalogButton(p.draw(), '&Code Review').accessibilityState.selected);
  assert.equal(collect(p.draw(), (el) => el.props?.accessibilityLabel === '清空搜索').length, 0);
  assert.equal(p.composer.prompt, '草稿');
  assert.equal(p.events.closed, 0);
});

for (const [platform, shortcut] of [['Linux', 'Ctrl+↵'], ['MacIntel', '⌘↵']]) {
  test('Desktop picker renders separate shortcut keycaps on ' + platform, async (ctx) => {
    const p = await setupPicker(ctx, '');
    ctx.mock.getter(globalThis.navigator, 'platform', () => platform);
    p.manual();
    const tree = await p.load();
    const footer = tree.props.children.at(-1);
    assert.equal(footer.props.style.borderTopWidth, 1);
    assert.equal(footer.props.style.flexWrap, 'wrap');
    const caps = collect(footer, (el) => el.type === 'View' && el.props.style.height === 18);
    assert.deepEqual(caps.map(textOf), ['↵', shortcut, 'Esc']);
    assert.deepEqual(collect(footer, (el) => el.type === 'Text').map(textOf),
      ['↵', '填入 &召唤名', shortcut, '新会话', 'Esc', '收起']);
    p.composer.setPrompt('check this');
    uiHook.locale = 'en';
    assert.deepEqual(collect(p.draw().props.children.at(-1), (el) => el.type === 'Text').map(textOf),
      ['↵', 'Insert &name', shortcut, 'New chat with text', 'Esc', 'Close']);
  });
}

test('Picker arrows, hover, filter, Enter and submit fallback share one selection and never send', async (ctx) => {
  const p = await setupPicker(ctx, '帮我审一下');
  p.manual();
  const tree = await p.load();
  assert.match(textOf(tree), /带草稿新会话/);
  assert.equal(collect(tree, (el) => el.type === 'Pressable' && textOf(el) === '新会话').length, 1);
  const active = () => collect(p.draw(), (el) => el.props?.accessibilityState?.selected).map((el) => el.props.accessibilityLabel);
  assert.deepEqual(active(), ['&Code Review']);
  assert.ok(p.key('ArrowUp'));
  assert.deepEqual(active(), ['&Writer']);
  assert.ok(p.key('ArrowDown'));
  assert.deepEqual(active(), ['&Code Review']);
  catalogButton(p.draw(), '&Writer').onHoverIn();
  assert.deepEqual(active(), ['&Writer']);
  p.search().onChangeText('check');
  assert.deepEqual(active(), ['&Code Review']);
  p.search().onChangeText('');
  assert.equal(p.key('Backspace'), false);
  p.key('ArrowDown');
  assert.ok(p.key('Enter'));
  assert.equal(p.composer.prompt, '&Writer 帮我审一下');
  const end = p.composer.prompt.length;
  assert.deepEqual(p.focused, [{ selection: { start: end, end } }]);
  assert.equal(p.events.closed, 1);
  p.manual();
  await p.load();
  p.search().onSubmitEditing();
  assert.equal(p.composer.prompt, '&「Code Review」 帮我审一下');
  assert.equal(p.events.closed, 2);
  assert.deepEqual(p.calls, []);
});

test('Keyboard selection scrolls beyond five rows and search resets to the first result', async (ctx) => {
  const p = await setupPicker(ctx, '');
  p.host.profiles[1].systemPrompt = '  ';
  for (let n = 3; n <= 7; n++) {
    p.host.profiles.push({ ...p.host.profiles[0], id: 'id' + n, name: 'Name' + n });
  }
  p.manual();
  const tree = await p.load();
  const list = collect(tree, (el) => el.type === 'ScrollView')[0].props;
  assert.equal(list.style.maxHeight, 272);
  assert.equal(list.contentContainerStyle.padding, 6);
  assert.equal(list.keyboardShouldPersistTaps, 'handled');
  const [first, second] = list.children;
  for (const row of list.children) {
    assert.equal(row.props.style.height, 52);
    assert.equal(row.props.style.borderRadius, 6);
    assert.equal(row.props.style.borderLeftWidth, undefined);
    assert.equal(row.props.style.borderLeftColor, undefined);
  }
  assert.equal(first.props.style.backgroundColor, FALLBACK_COLORS.surface2);
  assert.equal(second.props.style.backgroundColor, 'transparent');
  assert.doesNotMatch(textOf(second), /·/);
  const [main, newChat] = first.props.children;
  assert.equal(main.props.style({ pressed: true }).opacity, 0.82);
  assert.equal(newChat.props.style({ pressed: false }).height, 26);
  assert.equal(newChat.props.style({ pressed: false }).outlineWidth, 0);
  const offsets: number[] = [];
  list.ref.current = { scrollTo({ y }: { y: number }) { offsets.push(y); } };
  p.key('ArrowUp');
  assert.deepEqual(offsets, [104]);
  assert.ok(catalogButton(p.draw(), '&Name7').accessibilityState.selected);
  list.onScroll({ nativeEvent: { contentOffset: { y: 104 } } });
  for (let i = 0; i < 4; i++) p.key('ArrowUp');
  assert.deepEqual(offsets, [104]);
  p.key('ArrowUp');
  assert.deepEqual(offsets, [104, 52]);
  list.onScroll({ nativeEvent: { contentOffset: { y: 52 } } });
  p.search().onChangeText('Name');
  assert.deepEqual(offsets, [104, 52, 0]);
  assert.ok(catalogButton(p.draw(), '&Name3').accessibilityState.selected);
  p.key('Escape');
  assert.equal(p.composer.prompt, '');
  assert.deepEqual(p.focused, [undefined]);
});

test('Ctrl+Enter opens a blank chat once, Meta+Enter sends the draft and prefers the layout hook', async (ctx) => {
  const p = await setupPicker(ctx, '&Co');
  p.drawPill();
  await p.load();
  assert.ok(p.key('Enter', { ctrlKey: true }));
  assert.match(textOf(p.draw()), /正在开…/);
  assert.equal(p.search().editable, false);
  assert.equal(collect(p.draw(), (el) => el.props?.accessibilityLabel === '清空搜索').length, 0);
  p.key('Enter', { ctrlKey: true });
  assert.equal(p.composer.prompt, '&Co');
  await settlePicker();
  assert.deepEqual(p.calls, [{ workspaceId: 'demo', profileId: 'check' }]);
  assert.equal(p.composer.prompt, '');
  assert.equal(p.events.closed, 1);
  const panel = { panelId: 'paseo/agent', params: { agentId: 'child' } };
  assert.deepEqual(p.panels, [panel]);
  const hookPanels: unknown[] = [];
  uiHook.workspaceLayout = (id) => {
    assert.equal(id, 'demo');
    return { open(input) {
      assert.equal(p.events.closed, 2);
      assert.equal(p.composer.prompt, '');
      hookPanels.push(input);
    } };
  };
  p.composer.setPrompt('&「Code Review」 检查');
  p.manual();
  await p.load();
  p.key('ArrowDown');
  assert.ok(p.key('Enter', { metaKey: true }));
  await settlePicker();
  assert.deepEqual(p.calls[1], { workspaceId: 'demo', profileId: 'second', task: '检查' });
  assert.deepEqual(hookPanels, [panel]);
  assert.deepEqual(p.panels, [panel]);
  assert.deepEqual(p.focused, []);
});

test('Opening a chat preserves edits made in the main composer while the RPC is pending', async (ctx) => {
  const p = await setupPicker(ctx, '原来的任务');
  const request = Promise.withResolvers<unknown>();
  const success = p.host.invoke;
  p.host.invoke = () => request.promise;
  p.manual();
  await p.load();
  p.key('Enter', { ctrlKey: true });
  const original = p.composer;
  original.setPrompt('后来写的草稿');
  assert.ok(Object.isFrozen(original));
  assert.notEqual(original, p.composer);
  assert.equal(original.prompt, '原来的任务');
  p.draw();
  request.resolve(success());
  await settlePicker();
  assert.deepEqual(p.calls, [{ workspaceId: 'demo', profileId: 'check', task: '原来的任务' }]);
  assert.equal(p.panels.length, 1);
  assert.equal(p.composer.prompt, '后来写的草稿');
});

for (const [lookup, draft, expected] of [
  ['live', '新草稿', '新草稿'],
  ['live', '原任务', ''],
  ['missing', '原任务', '原任务'],
  ['empty', '新草稿', '新草稿'],
  ['throws', '新草稿', '新草稿'],
] as const) {
  test('After picker unmount only a current, unchanged snapshot can be cleared: ' + lookup + '/' + draft, async (ctx) => {
    const p = await setupPicker(ctx, '原任务');
    if (lookup !== 'missing') {
      p.client.composers = ({ agentId }) => {
        if (lookup === 'throws') throw Error('Composer unavailable');
        return lookup === 'live' && agentId === 'current' ? [p.composer] : [];
      };
    }
    p.manual();
    await p.load();
    p.key('Enter', { ctrlKey: true });
    p.unmount();
    p.composer.setPrompt(draft);
    await settlePicker();
    assert.equal(p.composer.prompt, expected);
    assert.equal(p.panels.length, 1);
  });
}

test('IME confirmation including WebKit keyCode 229 leaves the picker and composer untouched', async (ctx) => {
  const p = await setupPicker(ctx, '&');
  p.drawPill();
  await p.load();
  assert.equal(p.key('Enter', { isComposing: true }), false);
  assert.equal(p.key('Enter', { isComposing: false, keyCode: 229 }), false);
  assert.equal(p.key('Enter', { metaKey: true, keyCode: 229 }), false);
  assert.deepEqual(p.calls, []);
  assert.equal(p.events.closed, 0);
  assert.equal(p.composer.prompt, '&');
  assert.ok(p.key('Enter'));
  p.unmount();
  await settlePicker();
  assert.equal(p.composer.prompt, '&「Code Review」 ');
  assert.equal(p.focused.length, 1);
});

test('Compact picker keeps draft and stays open on failure, then supports retry and navigation fallback', async (ctx) => {
  const p = await setupPicker(ctx, '保留任务', true);
  const before = toasts.length;
  uiHook.workspaceLayout = () => ({ open() { throw Error('Navigation unavailable'); } });
  p.manual();
  const tree = await p.load();
  assert.equal(p.search().autoFocus, false);
  assert.match(textOf(tree), /点一行填入 &召唤名/);
  assert.doesNotMatch(textOf(tree), /↵|Esc/);
  const buttons = () => collect(p.draw(), (el) => el.type === 'Pressable' && textOf(el) === '新会话');
  assert.equal(buttons().length, 2);
  const success = p.host.invoke;
  p.host.invoke = () => ({ ok: false, code: 'LAUNCH_FAILED', message: 'Host busy' });
  buttons()[1].props.onPress();
  await settlePicker();
  const banner = p.draw().props.children[1];
  assert.match(textOf(banner), /没开成：Host busy/);
  assert.equal(banner.props.style.backgroundColor, FALLBACK_COLORS.surface0);
  assert.equal(banner.props.children.props.style.color, FALLBACK_COLORS.statusDanger);
  assert.equal(p.events.closed, 0);
  assert.equal(p.composer.prompt, '保留任务');
  assert.deepEqual(p.calls, [{ workspaceId: 'demo', profileId: 'second', task: '保留任务' }]);
  p.host.invoke = () => { throw Error('Offline'); };
  buttons()[0].props.onPress();
  await settlePicker();
  assert.match(textOf(p.draw()), /没开成：Offline/);
  assert.equal(p.composer.prompt, '保留任务');
  assert.equal(p.events.closed, 0);
  assert.equal(toasts.length, before);
  p.host.invoke = success;
  buttons()[0].props.onPress();
  await settlePicker();
  assert.equal(p.composer.prompt, '');
  assert.equal(p.events.closed, 1);
  assert.match(toasts[before][1], /会话列表最上面/);
  uiHook.workspaceLayout = () => ({ open: async () => { throw Error('Unsupported'); } });
  p.manual();
  await p.load();
  buttons()[0].props.onPress();
  await settlePicker();
  assert.match(toasts[before + 1][1], /会话列表最上面/);
  toasts.length = before;
});

test('Picker follows the main composer, supports row presses and distinguishes managed empty states', async (ctx) => {
  const p = await setupPicker(ctx, '&');
  p.drawPill();
  await p.load();
  p.composer.setPrompt('&Rev');
  assert.equal(p.search().value, 'Rev');
  catalogButton(p.draw(), '&Code Review').onPress();
  assert.equal(p.composer.prompt, '&「Code Review」 ');
  assert.equal(p.focused.length, 1);
  p.composer.setPrompt('');
  p.draw();
  for (const run of effectCallbacks) run();
  assert.equal(p.events.closed, 2);
  p.host.profiles = [];
  p.manual();
  const empty = await p.load();
  catalogButton(empty, '去新建个人 Agent').onPress();
  assert.deepEqual(p.events.screen, { screenId: 'manager', params: { tab: 'roles', create: 'personal' } });
  p.install(false);
  p.manual();
  const managed = await p.load();
  assert.match(textOf(managed), /主控设备.*共享配置 › Agent 角色/);
  assert.doesNotMatch(textOf(managed), /Paseo Fleet|去新建个人 Agent/);
});

test('Loading latest requires an explicit discard, and undo expires after five seconds', (ctx) => {
  beginRedesignTest(ctx);
  ctx.mock.timers.enable({ apis: ['setTimeout'] });
  const { draw, press, slot, kit } = flowDashboard();
  press('共享技能');
  press(flowToggle);
  field(draw(), '节点名称').onChangeText('待撤销');
  press('放弃修改');
  ctx.mock.timers.tick(4999);
  assert.match(textOf(draw()), /已放弃 1 处修改/);
  ctx.mock.timers.tick(1);
  assert.doesNotMatch(textOf(draw()), /已放弃|撤销/);
  field(draw(), '节点名称').onChangeText('本地修改');
  const remote = { ...kit, baseRevision: 'b'.repeat(40) };
  states[slot + 4] = { revision: remote.baseRevision, data: remote };
  press('加载最新');
  assert.match(textOf(draw()), /加载最新会覆盖流程图的 1 处未保存修改/);
  assert.equal(states[slot], kit);
  press('回去看看');
  assert.equal(field(draw(), '节点名称').value, '本地修改');
  press('加载最新');
  press('放弃并离开');
  assert.equal(states[slot], remote);
  assert.equal(field(draw(), '节点名称').value, '计划');
  assert.doesNotMatch(textOf(draw()), /处未保存|回去看看/);
});

test('A background failure offers a persistent return to the originating skill, gear, node and retry', async (ctx) => {
  beginRedesignTest(ctx);
  const { draw, press, select } = flowDashboard();
  const gate = Promise.withResolvers<unknown>();
  rpcHandler = () => gate.promise;
  press('共享技能');
  press(flowToggle);
  press('深入');
  select('build');
  field(draw(), '节点名称').onChangeText('恢复草稿');
  press('保存');
  assert.match(textOf(draw()), /正在保存到配置仓库/);
  press('同步设备');
  assert.equal(catalogButton(draw(), '同步设备').accessibilityState.selected, true);
  gate.resolve({ ok: false, code: 'PUSH_FAILED', message: 'Unavailable' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(textOf(draw()), /「code-review」同步失败/);
  press('去处理');
  assert.equal(catalogButton(draw(), '共享技能').accessibilityState.selected, true);
  assert.match(textOf(draw()), /没保存成功.*你的修改还在/);
  press('继续编辑');
  assert.equal(field(draw(), '节点名称').value, '恢复草稿');
  assert.match(textOf(draw()), /● 1 处未保存/);
});

test('Saving a different skill preserves the pending priority and advances its revision only for an unchanged route base', async (ctx) => {
  beginRedesignTest(ctx);
  const { kit, workflow } = flowKit();
  const { createNodeDraft } = await import('../client/workflow-node-draft.ts');
  const first = { skillName: 'code-review', modeId: 'gear0', stageId: 'build' };
  const other = { ...first, skillName: 'test-plan' };
  kit.skillWorkflows[other.skillName] = workflow;
  let current = kit;
  const writes: Record<string, unknown>[] = [];
  const revision = 'b'.repeat(40);
  const effective = revision + '+' + 'e'.repeat(40);
  const options = {
    writable: true, hostModels: [makeHostModel({ serverId: 'beta', label: 'beta' })], rpc: uiHook.rpc,
    onRequestLatest: unexpectedWorkflowConflict,
    onPublishBusyChange: () => {},
    onGitPublished: (next: typeof kit) => { current = next; },
    onPushHost: async () => writes.length > 1
      ? { ok: true, message: 'ok' }
      : { ok: false, message: 'offline' },
    toast: { show: () => {}, error: () => {} },
  };
  rpcHandler = (_name, input) => {
    writes.push(input);
    return {
      ok: true, newRevision: revision, hubSource: {},
      kit: { ...kit, baseRevision: revision, effectiveRevision: effective },
    };
  };
  let hidden!: ReturnType<typeof useHiddenUpstreamController>;
  let roles!: ReturnType<typeof useRoleReorderController>;
  function draw() {
    render(() => {
      roles = useRoleReorderController({ ...options, kit: current });
      hidden = useHiddenUpstreamController({ ...options, kit: current, priority: roles.priority });
      return null;
    });
    return hidden.flow;
  }
  draw().atNode(roles.priority, first).change({ type: 'move', id: 'review', role: 'worker', delta: -1 });
  draw().patch(createNodeDraft(first, workflow, 'en'), { name: 'Review' });
  draw().patch(createNodeDraft(other, workflow, 'en'), { name: 'Test' });
  assert.equal(draw().count, 3);
  await draw().save(other, workflow, true);
  assert.equal(writes[0].roleRoutes, undefined);
  assert.equal(draw().failed, true);
  assert.equal(draw().summary(other.skillName).count, 0);
  assert.equal(draw().summary(first.skillName).count, 2);
  draw().reportVisibility(false);
  draw().toggleDetails();
  assert.equal(draw().ui.offscreen, true);
  assert.equal(draw().ui.details, true);
  draw().closeProgress();
  assert.equal(draw().ui.source, undefined);
  assert.equal(draw().ui.offscreen, false);
  assert.equal(draw().ui.details, false);
  assert.equal(draw().publish.isActive, false);
  assert.equal(draw().summary(first.skillName).drafts[0].name, 'Review');
  assert.equal(roles.priority.stale, false);
  assert.equal(draw().summary(first.skillName).affected.length, 2);
  draw().patch(createNodeDraft(first, workflow, 'en'), { name: 'Build' });
  assert.equal(draw().count, 1);
  await draw().save(first, workflow, true);
  assert.equal(writes[1].roleRoutesBaseRevision, effective);
  assert.deepEqual(writes[1].upsertedSkills, []);
  assert.equal(draw().count, 0);
});

test('SharedPromptSection covers all 6 product states, hides during reorder mode, copies prompt/preview, and navigates from Settings upstream warning', async (ctx) => {
  beginRedesignTest(ctx);
  const { SharedPromptEditBody } = await import('../client/shared-prompt-edit-view.tsx');
  const { draw, press, kit, slot } = flowDashboard(['dev_alpha']);

  // State 4: No custom prompt configured -> shows 仅自动注入 & 复制预览
  assert.match(textOf(draw()), /共享系统提示词/);
  assert.match(textOf(draw()), /仅自动注入/);
  const copiedBefore = copiedTexts.length;
  press('复制预览');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(copiedTexts.length, copiedBefore + 1);
  assert.match(copiedTexts[copiedBefore], /<!-- paseo-shared:start -->/);

  // Entering reorder mode hides SharedPromptSection automatically
  press('调整角色顺序');
  assert.doesNotMatch(textOf(draw()), /全局系统指令/);
  press('取消调整角色顺序');
  assert.match(textOf(draw()), /全局系统指令/);

  // State 2: Inherited from upstream
  states[slot] = {
    ...kit,
    extends: { repository: DEFAULT_UPSTREAM_REPOSITORY, branch: 'main', locale: 'zh-CN' as const },
    appendSystemPrompt: '处理工程任务先读 {{SKILL_PATH:code-review}}。\n第二行规则。',
    appendSystemPromptOrigin: 'upstream' as const,
    upstreamAppendSystemPrompt: '处理工程任务先读 {{SKILL_PATH:code-review}}。\n第二行规则。',
  };
  assert.match(textOf(draw()), /继承/);
  assert.match(textOf(draw()), /处理工程任务先读.*· 第二行规则/);

  // State 3: Private override
  states[slot] = {
    ...states[slot],
    appendSystemPrompt: '私有覆写全局规则。',
    appendSystemPromptOrigin: 'override' as const,
  };
  assert.match(textOf(draw()), /私有覆写/);

  // State 1: Private prompt alongside upstream
  states[slot] = {
    ...kit,
    extends: { repository: DEFAULT_UPSTREAM_REPOSITORY, branch: 'main', locale: 'zh-CN' as const },
    appendSystemPrompt: '独立私有规则。',
    appendSystemPromptOrigin: 'private' as const,
  };
  assert.match(textOf(draw()), /私有/);

  // State 6: Read-only trial mode appends 只读 tag & switches CTA to 查看
  states[slot] = {
    ...states[slot],
    writable: false,
    readOnlyCode: 'TRIAL_UPSTREAM_ONLY' as const,
    readOnlyReason: 'trial',
  };
  assert.match(textOf(draw()), /只读/);
  assert.ok(catalogButton(draw(), '查看'));

  // State 5: Upstream prompt dropped because referenced skill is disabled + SettingsView jump button
  states[slot] = {
    ...kit,
    writable: true,
    extends: { repository: DEFAULT_UPSTREAM_REPOSITORY, branch: 'main', locale: 'zh-CN' as const },
    upstream: {
      repository: DEFAULT_UPSTREAM_REPOSITORY,
      branch: 'main',
      locale: 'zh-CN' as const,
      revision: 'c'.repeat(40),
      fetchedAt: '2026-12-30T00:00:00Z',
      stale: false,
      warning: '已停用上游技能（paseo-engineering）',
      warningCode: 'UPSTREAM_PROMPT_DROPPED_SKILL_DISABLED' as const,
    },
    disabledUpstreamSkills: [{ name: 'paseo-engineering', companionFiles: [] }],
    upstreamAppendSystemPrompt: '先读 {{SKILL_PATH:paseo-engineering}}。',
  };
  assert.match(textOf(draw()), /依赖技能已停用/);
  assert.match(textOf(draw()), /paseo-engineering/);

  // Clicking card opens full-height SharedPromptEditBody while keeping Dashboard hook order invariant!
  press('去处理');
  const detailNodes = collect(draw(), (el) => el.type === SharedPromptEditBody);
  assert.equal(detailNodes.length, 1);

  // Dirty guard on Dashboard rail navigation when SharedPromptEditBody reports dirty
  detailNodes[0].props.onDirtyChange(true);
  press('共享技能');
  assert.match(textOf(draw()), /未保存修改/);
  press('继续编辑');
  assert.equal(collect(draw(), (el) => el.type === SharedPromptEditBody).length, 1);
  press('共享技能');
  press('确认放弃并切换页面');
  assert.equal(collect(draw(), (el) => el.type === SharedPromptEditBody).length, 0);

  // SettingsView upstream warning banner offers 1-click jump to SharedPromptEditBody
  const warningKit = states[slot];
  states = [];
  expectedHookOrder = null;
  const settingsSubtree = render(SettingsView, {
    kit: warningKit,
    loading: false,
    loadError: null,
    writable: true,
    isCheckingWritable: false,
    revalidating: false,
    hostModels: [],
    sourceEpoch: 0,
    rpc: uiHook.rpc,
    compact: false,
    colors: FALLBACK_COLORS,
    onMcpDirtyChange: () => {},
    onPolicyDirtyChange: () => {},
    onPublishBusyChange: () => {},
    onGitPublished: () => {},
    onPushHost: async () => ({ ok: true, message: 'ok' }),
    onTestAndRefreshGit: () => {},
    onReloadKit: async () => true,
    onPolicySaved: () => {},
    onOpenSharedPrompt: () => detailNodes[0].props.onClose(),
    toast: { show: () => {}, error: () => {} },
  });
  assert.ok(catalogButton(settingsSubtree, '处理共享提示词 →'));
});

test('SharedPromptEditBody enforces NO_FOCUS_RING_STYLE, constant hook order, variable insertion, 0ms inline validation, 3-segment live preview, override diff/reset, and publish sync', async (ctx) => {
  beginRedesignTest(ctx);
  const { SharedPromptEditBody } = await import('../client/shared-prompt-edit-view.tsx');
  const { kit } = flowKit();
  const baseKit = {
    ...kit,
    enablePaseoTools: true,
    profiles: [
      {
        id: 'arch_agent',
        name: '首席架构师',
        provider: 'codex',
        model: 'gpt-5.4',
        systemPrompt: '专注架构边界。',
      },
      {
        id: 'plain_preset',
        name: '纯模型预设',
        provider: 'codex',
        model: 'gpt-5.4-mini',
      },
    ],
    skills: [
      { name: 'code-review', skillMd: '# Review\n', companionFiles: [], sizeBytes: 9 },
      { name: 'repo-hardening', skillMd: '# Harden\n', companionFiles: [], sizeBytes: 9 },
    ],
    disabledUpstreamSkills: [{ name: 'oss-showcase', companionFiles: [] }],
    extends: { repository: DEFAULT_UPSTREAM_REPOSITORY, branch: 'main', locale: 'zh-CN' as const },
    appendSystemPrompt: '私有覆写初始规则。',
    appendSystemPromptOrigin: 'override' as const,
    upstreamAppendSystemPrompt: '上游原始规则：先读 {{SKILL_PATH:code-review}}。',
  };

  let currentKit = baseKit;
  let dirtyFlag = false;
  let closedCount = 0;
  const closeRef = { current: null as (() => void) | null };
  const publishedInputs: Array<Record<string, unknown>> = [];
  const pushedHosts: string[] = [];

  rpcHandler = (_name, input) => {
    publishedInputs.push(input);
    const nextPrompt =
      input.appendSystemPrompt === null
        ? currentKit.upstreamAppendSystemPrompt
        : (input.appendSystemPrompt ?? currentKit.appendSystemPrompt);
    const nextOrigin = input.appendSystemPrompt === null ? ('upstream' as const) : ('override' as const);
    currentKit = {
      ...currentKit,
      baseRevision: 'd'.repeat(40),
      appendSystemPrompt: nextPrompt,
      appendSystemPromptOrigin: nextOrigin,
    };
    return {
      ok: true,
      unchanged: false,
      previousRevision: baseKit.baseRevision,
      newRevision: currentKit.baseRevision,
      commitShortSha: 'ddddddd',
      hubSource: {
        repository: currentKit.repository,
        branch: currentKit.branch,
        sourceRevision: currentKit.baseRevision,
        fetchedAt: '2026-12-30T00:00:00Z',
        error: null,
      },
      kit: currentKit,
    };
  };

  const drawEditor = () =>
    render(SharedPromptEditBody, {
      kit: currentKit,
      profiles: currentKit.profiles,
      writable: true,
      hostModels: [makeHostModel({ serverId: 'srv_alpha', label: 'alpha-box' })],
      remoteUpdateNotice: null,
      rpc: uiHook.rpc,
      compact: false,
      colors: FALLBACK_COLORS,
      closeHandlerRef: closeRef,
      onClose: () => {
        closedCount += 1;
      },
      onDirtyChange: (d: boolean) => {
        dirtyFlag = d;
      },
      onPublishBusyChange: () => {},
      onGitPublished: () => {},
      onPushHost: async (sid: string) => {
        pushedHosts.push(sid);
        return { ok: true, message: 'synced' };
      },
      onReloadKit: async () => true,
      onApplyRemoteUpdate: () => {},
      onDismissRemoteUpdate: () => {},
      toast: { show: (m: string) => toasts.push(['show', m]), error: (m: string) => toasts.push(['error', m]) },
    });

  let tree = drawEditor();
  expectedHookOrder = [...hookOrderLog];
  assertNoInputOutlines(tree);
  for (const run of effectCallbacks) run();
  assert.equal(dirtyFlag, false);

  // Override diff inspection & loading upstream raw into editor
  catalogButton(tree, '查看上游原文').onPress();
  tree = drawEditor();
  assert.match(textOf(tree), /上游原始规则：先读/);
  catalogButton(tree, '填入编辑器').onPress();
  tree = drawEditor();
  for (const run of effectCallbacks) run();
  assert.equal(dirtyFlag, true);

  // Live 3-segment preview deduplicates inlined code-review while listing remaining repo-hardening & &首席架构师
  const previewText = textOf(tree);
  assert.match(previewText, /<!-- paseo-shared:start -->/);
  assert.match(previewText, /skills\/code-review\/SKILL\.md/);
  assert.match(previewText, /其他可用共享技能（按需读取对应 SKILL\.md）：repo-hardening:/);
  assert.match(previewText, /&首席架构师 \(id: arch_agent\)/);
  assert.doesNotMatch(previewText, /plain_preset/);

  // Insert variable chip appends cleanly
  catalogButton(tree, '+ {{SKILLS_DIR}}').onPress();
  tree = drawEditor();
  const editorInput = collect(tree, (el) => el.type === 'TextInput')[0];
  assert.match(editorInput.props.value, /\{\{SKILLS_DIR\}\}/);

  // 0ms client validation blocks save on disabled skill reference, malformed variable, and reserved marker
  editorInput.props.onChangeText('引用已停用 {{SKILL_PATH:oss-showcase}}');
  tree = drawEditor();
  assert.match(textOf(tree), /处于停用状态：oss-showcase/);
  assert.equal(catalogButton(tree, '应用到 1 台设备').disabled, true);

  collect(tree, (el) => el.type === 'TextInput')[0].props.onChangeText('坏语法 {{SKILL_PATH:bad slug}}');
  tree = drawEditor();
  assert.match(textOf(tree), /语法格式有误/);
  assert.equal(catalogButton(tree, '应用到 1 台设备').disabled, true);

  collect(tree, (el) => el.type === 'TextInput')[0].props.onChangeText('保留标记 <!-- paseo-shared:start -->');
  tree = drawEditor();
  assert.match(textOf(tree), /系统保留/);
  assert.equal(catalogButton(tree, '应用到 1 台设备').disabled, true);

  // Unsaved back guard prompts confirmation before closing
  catalogButton(tree, '返回 Agent 角色').onPress();
  tree = drawEditor();
  assert.equal(closedCount, 0);
  assert.match(textOf(tree), /确定放弃并返回角色列表吗/);
  catalogButton(tree, '继续编辑').onPress();

  // Valid edit -> Apply to 1 device publishes delta appendSystemPrompt & pushes host
  collect(tree, (el) => el.type === 'TextInput')[0].props.onChangeText(
    '先读 {{SKILL_PATH:code-review}} 与目录 {{SKILLS_DIR}}。',
  );
  tree = drawEditor();
  const applyBtn = catalogButton(tree, '应用到 1 台设备');
  assert.equal(applyBtn.disabled, false);
  applyBtn.onPress();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(publishedInputs.length, 1);
  assert.equal(
    publishedInputs[0].appendSystemPrompt,
    '先读 {{SKILL_PATH:code-review}} 与目录 {{SKILLS_DIR}}。',
  );
  assert.deepEqual(pushedHosts, ['srv_alpha']);

  // Reset to upstream confirmation flow sends appendSystemPrompt: null
  states = [];
  expectedHookOrder = null;
  tree = drawEditor();
  expectedHookOrder = [...hookOrderLog];
  catalogButton(tree, '恢复跟随上游').onPress();
  tree = drawEditor();
  assert.match(textOf(tree), /确定恢复跟随上游提示词/);
  catalogButton(tree, '仅在仓库恢复').onPress();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(publishedInputs.length, 2);
  assert.equal(publishedInputs[1].appendSystemPrompt, null);
  assert.equal(currentKit.appendSystemPromptOrigin, 'upstream');
});
