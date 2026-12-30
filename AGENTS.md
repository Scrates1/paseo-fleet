# AGENTS.md — Engineering & Architecture Guidelines for Paseo Fleet

This document is the single source of truth for AI agents and human contributors working on **Paseo Fleet**.

## Architecture Invariants

1. **Strict Client / Shared / Server Layering**:
   - `plugin/shared/` must depend only on `@getpaseo/plugin`, `zod`, and runtime-agnostic TypeScript/Node primitives. Never import React or UI modules here.
   - `plugin/server/` must never import `@getpaseo/plugin/client` or `plugin/client/*`.
   - `plugin/client/` presentation components outside stateful boundaries (`Dashboard`, `SettingsView`, `SettingsScreen`, `SidebarObserver`, `RoleEditBody`, `SharedPromptEditBody`, `SkillEditorBody`, `DeviceManageBody`, `ModelConfigForm`, `FormSelectRow`, `PublishProgressPanel`, `PluginUpdateRailPill`, `PluginUpdateCompactDot`, `PluginUpdateSettingsCard`, `PluginVersionAboutCard`) must remain stateless (0 React hooks) and preserve hook ordering covered by `plugin/tests/ui-schedule-switch.test.ts`.
2. **Bundled `sync.py` Single Source of Truth**:
   - Edit repo-root `sync.py` only, then immediately run `node scripts/sync-embedded-sync-py.mjs` to regenerate `plugin/server/embedded-sync-py.ts`.
   - Never hand-edit `plugin/server/embedded-sync-py.ts`. CI enforces byte-for-byte parity via `node scripts/sync-embedded-sync-py.mjs --check`.
3. **Security & Workspace Boundaries**:
   - Never bypass Paseo CLI (`paseo daemon config set/unset`) to hand-edit `config.json` directly inside `sync.py`.
   - Never silently mount `~` on an empty remote host without explicit user confirmation, and always reject root paths (`/` or drive roots).
   - Never persist raw credentials, pairing URLs, or arbitrary keys into `ObservationStore`.
4. **Privacy Hygiene**:
   - Never commit real hostnames, user home paths (`/home/<name>/`, `/Users/<name>/`), real Paseo `serverId` values, private RFC 1918 IPv4 addresses, or personal credentials.
   - Use RFC 5737 documentation IPs (`203.0.113.10`, `198.51.100.8`, `192.0.2.17`), `example.invalid` / `*.example.com`, and neutral temp paths (`/var/tmp/...`) in tests and docs.

## Required Local Verification

Run every command from the repository root before opening a PR:

```sh
python3 -B scripts/check_privacy.py --repo . --include-untracked
python3 -B scripts/check_code_health.py verify --repo .
node scripts/sync-embedded-sync-py.mjs --check
python3 -B scripts/release_tool.py verify --repo .
python3 -B -m unittest discover -s tests -p "test_*.py"
npm --prefix plugin run typecheck
node --experimental-strip-types --test plugin/tests/*.test.ts
git diff --check
```

## Release Discipline

- Never push release commits directly to a protected `main` branch or push a `v*` tag before all required CI checks are green on a PR.
- `release.config.json` uses `"prereleaseMode": "manifest"` across all 4 version files (`VERSION`, `plugin/package.json`, `plugin/shared/version.ts`, and `docs/index.html`):
  - **Pre-release / RC (`vX.Y.Z-rc.N`)**: Cut a `release/vX.Y.Z-rc.N` branch, run `python3 scripts/release_tool.py prepare X.Y.Z-rc.N --repo .` (which stamps `PLUGIN_VERSION = "X.Y.Z-rc.N"` so RC testers are automatically notified as soon as stable `vX.Y.Z` ships), fill in `CHANGELOG.md` under `## X.Y.Z` (zero `TODO`/`TBD`), verify via `python3 scripts/release_tool.py verify --repo . --tag vX.Y.Z-rc.N`, merge via PR, then tag `vX.Y.Z-rc.N`.
  - **Stable release (`vX.Y.Z`)**: Cut a `release/vX.Y.Z` branch, run `python3 scripts/release_tool.py prepare X.Y.Z --repo .`, fill in `CHANGELOG.md` (zero `TODO`/`TBD`), verify via `python3 scripts/release_tool.py verify --repo . --tag vX.Y.Z`, merge via PR, then tag `vX.Y.Z`.
