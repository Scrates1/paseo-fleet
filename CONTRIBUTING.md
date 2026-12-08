# Contributing to Paseo Fleet

Thank you for your interest in contributing to **Paseo Fleet**! Please read [AGENTS.md](AGENTS.md) for core architecture invariants before making structural changes.

## Repository Layout

| Path | Purpose |
| --- | --- |
| `sync.py` | Canonical target-host local config adapter (OS lock, transactional apply/recover/rollback, immutable skill releases, `skill_targets`). |
| `scripts/sync-embedded-sync-py.mjs` | Syncs `sync.py` into `plugin/server/embedded-sync-py.ts` so the compiled plugin bundles the sync engine with zero external path dependencies. |
| `scripts/check_privacy.py` | Cross-platform repository privacy & secret leak scanner (enforced in CI). |
| `scripts/check_code_health.py` | Architectural layer DAG, complexity/size budgets, anti-bypass & `any` ratchet verifier (`code-health.json`). |
| `scripts/release_tool.py` | Config-driven multi-file version sync and `CHANGELOG.md` validator (`release.config.json`). |
| `plugin/shared/` | Shared contracts, Zod schemas, frame codec, and remote RPC/push helpers (must stay host-agnostic). |
| `plugin/server/` | Hub control plane (`hub-sync.ts`, `hub-manager.ts`, `coordinator.ts`, `embedded-sync-py.ts`). Never import client UI packages here. |
| `plugin/client/` | Full-canvas desktop & mobile React Native Web UI components and state hooks. |
| `tests/` & `plugin/tests/` | Python and Node test suites. |
| `examples/starter-config/` | Minimal template repository for end users (`profiles.json` + `skills/`). |

## Development Workflow

1. **Whenever you modify `sync.py`**, regenerate the embedded copy:
   ```sh
   node scripts/sync-embedded-sync-py.mjs
   ```
2. **Run all required checks before opening a PR**:
   ```sh
   python3 -B scripts/check_privacy.py --repo . --include-untracked
   python3 -B scripts/check_code_health.py verify --repo .
   node scripts/sync-embedded-sync-py.mjs --check
   python3 -B scripts/release_tool.py verify --repo .
   python3 -B -m unittest discover -s tests -p "test_*.py" -v
   node --experimental-strip-types --test plugin/tests/*.test.ts
   npm --prefix plugin install --no-save --no-package-lock
   npm --prefix plugin run typecheck
   git diff --check
   ```
   > `node --experimental-strip-types --test plugin/tests/*.test.ts` reuses a local Paseo runtime zero-install (including Paseo's real `compileDirectoryPlugin()` esbuild check). Running `npm --prefix plugin run typecheck` (`tsc --noEmit`), or running tests in clean environments without Paseo installed, requires running `npm --prefix plugin install --no-save --no-package-lock` once.

3. **Keep client/server boundaries clean**:
   - `plugin/shared/` must only depend on `@getpaseo/plugin`, `zod`, and pure TypeScript/Node-safe logic.
   - `plugin/server/` must never import `@getpaseo/plugin/client` or `plugin/client/*`.
   - `plugin/client/` must preserve stateless presentation components and clean hook ordering (covered by `plugin/tests/ui-schedule-switch.test.ts`).

## Release Process

Releases follow a PR-first workflow via `release/vX.Y.Z` branches, `scripts/release_tool.py`, `CHANGELOG.md`, and `.github/workflows/release.yml` (with SLSA build provenance and automatic `-rc.N` pre-release routing). See [AGENTS.md](AGENTS.md#release-discipline).

## License

By submitting a contribution, you agree that your contribution will be licensed under the [Apache License, Version 2.0](LICENSE).
