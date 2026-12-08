# Paseo Fleet Plugin (`paseo-fleet`)

Plugin ID: `paseo-fleet` (requires Paseo `>=0.15.2`).

Install **only on your single Hub host**:

```sh
paseo plugin install git:https://github.com/Scrates1/paseo-fleet.git:plugin
# Or from a local checkout:
paseo plugin install /path/to/paseo-fleet/plugin

paseo plugin ls
paseo plugin update paseo-fleet --yes
```

## Module Layout

### `plugin/shared/` (host-agnostic shared layer)
- `settings.ts`: Zod `PolicySchema` (`repository` defaults to `""` until configured, `branch`, `locale`, `hubAutoPush`, `intervalMinutes`, `hubAutoPushPausedServerIds`, `excludedServerIds`) + `isRepositoryConfigured()`.
- `contracts.ts`: 14 strongly typed Zod RPC contracts (10 client-facing Hub RPCs + 4 server/lease/observation contracts), profile/skill/UTF-16/prototype-pollution validators, and sanitized observation schema.
- `frame-codec.ts`: 64-column Base64 + SHA-256 sentinel frame codec and Gzip push launcher (Windows 28K CreateProcess budget + TTY/ConPTY echo suppression).
- `remote-ops.ts`: Leased anchor terminal helper (`withLeasedAnchorTerminal`), native RPC provider/model discovery and auto-adaptation (`inspectHostViaRpc`), and streaming snapshot push (`executeHubSnapshotPush`).
- `manifest.ts`: Neutral fallback constants (`DEFAULT_SHARED_PROFILES = []`, `ROLE_FALLBACK_MODELS = {}`).
- `version.ts`: Single-source `PLUGIN_VERSION`, SemVer parser/comparator (including RC -> stable §11 precedence), and release URL helpers.

### `plugin/server/` (Hub server only — never imports client UI)
- `embedded-sync-py.ts`: Auto-generated UTF-8 export of repo-root `sync.py` (bundled by Paseo's esbuild compiler; checked by `node scripts/sync-embedded-sync-py.mjs --check`).
- `hub-sync.ts`: Local Git mirror with dirty-tree self-healing, `extends` upstream mirror (`maxDepth = 1`), dynamic multi-skill scanning, `sync.py` fallback to `EMBEDDED_SYNC_PY`, write-access probing, and isolated CAS non-force publish/init transactions.
- `hub-manager.ts`: Host directory management, unconfigured-repo safe handling, instant new-host auto-align, read-only RPC inspection, compressed push orchestration, kit read/publish/init, and periodic auto-sync.
- `coordinator.ts`: Short-lived lease coordinator and `0600` atomic `ObservationStore` with symlink protection and corrupt-JSON auto-recovery.
- `version-check.ts`: Quiet stable release tag checker (`git ls-remote --tags --refs`, `12h` positive cache, `15m` offline negative cooldown, `0600` dismiss state, install-kind command synthesis, and `PASEO_FLEET_DISABLE_UPDATE_CHECK=1` opt-out).
- `index.server.ts` (`plugin/index.server.ts`): Wires all 14 RPC handlers and daemon lifecycle hooks (`workspace.create.after`, `agent.create.after`).

### `plugin/client/` (Full-canvas Paseo client UI)
- **Workspace shell, i18n & navigation**: `dashboard.tsx`, `workspace-nav-rail.tsx`, `detail-page-layout.tsx`, `sidebar-observer.tsx`, `plugin-update-banner.tsx`, `ui-primitives.tsx`, `i18n.ts`, `i18n-resources.ts`.
- **Shared state controllers**: `use-fleet-controller.ts`, `use-kit-publish.ts`, `use-policy-draft.ts`, `use-role-reorder.ts`, `use-hidden-upstream.ts`, `kit-store.ts`, `use-manager-rpc.ts`, `observer-state.ts`, `kit-publish-runner.ts`.
- **Pure client models**: `fleet-model.ts`, `kit-model.ts`.
- **Views**:
  - Roles: `roles-view.tsx`, `role-edit-view.tsx`, `role-hosts-section.tsx`, `model-config-form.tsx`, `form-select-row.tsx`
  - Skills: `skills-view.tsx`, `skill-editor-view.tsx`
  - Devices: `devices-view.tsx`, `device-manage-view.tsx`, `host-row.tsx`, `host-modals.tsx`
  - Settings & Onboarding: `settings-view.tsx`, `settings-screen.tsx`, `kit-init-card.tsx`
  - Shared publish progress: `publish-progress-panel.tsx`

## Running Tests

From the repository root:

```sh
node scripts/sync-embedded-sync-py.mjs --check
python3 -B -m unittest discover -s tests -p "test_*.py"
node --experimental-strip-types --test plugin/tests/*.test.ts
npm --prefix plugin install --no-save --no-package-lock
npm --prefix plugin run typecheck
git diff --check
```

- When Paseo runtime is installed locally, `node --experimental-strip-types --test plugin/tests/*.test.ts` runs zero-install (`plugin/tests/setup.ts` resolves `zod` and `@getpaseo/plugin` from the local runtime, and `plugin/tests/plugin-compiler.test.ts` runs Paseo's real `compileDirectoryPlugin()` esbuild check).
- Static typechecking via `npm --prefix plugin run typecheck` (`tsc --noEmit`), or running tests in clean CI environments without Paseo installed, requires running `npm --prefix plugin install --no-save --no-package-lock` once (`setup.ts` falls back to local `zod` + a lightweight SDK shim and skips only the local runtime compiler test when Paseo is absent).
