# Changelog

All notable changes to **Paseo Fleet** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Unreleased

### Changed
- Split the Fleet dashboard, editors, shared protocol, and Hub server into focused modules and tightened types across the client, RPCs, and snapshot transfers.

## 0.2.0 - 2026-12-08

### Added
- **Calm Stable-Release Update Notifications**: Added `PluginVersionChecker` to probe public stable SemVer release tags via non-interactive `git ls-remote --tags --refs` with a `12h` positive / `15m` negative `0600` local cache (`~/.paseo-shared/plugin-update-state.json`), `PASEO_FLEET_DISABLE_UPDATE_CHECK=1` opt-out for air-gapped or zero-egress Hubs, install-channel-aware update command copy (`git:`, npm, or local directory), a subtle navigation rail pill / mobile dot with `0ms` version-scoped dismiss, and a Settings version status card.
- **Non-Blocking Background Device Sync**: Device syncs (`Sync All` and single-host `Sync Now`) now run asynchronously in the background with a live progress indicator in the left navigation rail while you switch tabs, edit roles or skills, or close device detail views.
- **CI Supply-Chain, Architectural Layer & Code-Health Ratchet Gates**: Added `scripts/check_code_health.py` (`code-health.json` enforcing unidirectional `client`/`server`/`shared` layer boundaries, atomic-write side-effect rules, complexity/size budgets, and zero-regression `any`/suppression ratchets), strict TypeScript static typechecking (`tsc --noEmit`), 40-character SHA-pinned GitHub Actions checks with `persist-credentials: false`, Python 3.8 AST compatibility and dead-code/unused-import verification, documentation link & `docs/index.html` bilingual `I18N`/asset integrity gates, and PR-time `git archive` `export-ignore` purity verification.

### Changed
- CI now runs portable TypeScript tests on Windows, checks the sync adapter on Python 3.10, installs locked plugin dependencies, and compiles the release archive with Paseo.
- **Manifest Pre-Release Stamping & Hardened Release/Privacy Tooling**: Switched `release.config.json` to `"prereleaseMode": "manifest"` so `-rc.N` pre-releases stamp all version manifests and automatically notify RC testers when stable `vX.Y.Z` ships, and upgraded `scripts/release_tool.py` and `scripts/check_privacy.py`.
- **Expanded `paseo-engineering` Skill Pack Documentation & Studio Preview**: Updated inherited `paseo-engineering` documentation and the interactive browser Studio preview to cover all 4 upstream engineering skills (`paseo-engineering`, `repo-hardening`, `oss-showcase`, and `release-engineering`).
- **Faster Windows High-RTT Snapshot Push Batching**: Increased Windows ConPTY snapshot push framing (`180`-character chunks batched `4` frames per `terminal.write`) and raised the receiver watchdog timeout to `240s` so expanded upstream skill packs sync reliably over high-latency relays.

### Fixed
- Hub and upstream mirrors now resolve annotated tags with `FETCH_HEAD^{commit}`, avoiding unnecessary resets when refreshing an unchanged tag.
- **Cold-Mount Shared Config Flash & Frame-0 Observation Race**: Eliminated cold-mount UI flashes (`Sync All` button, settings loading skeleton, and false attention banners) when opening Shared Config while initial host observations settle, and closed the Frame-0 unsettled observation race across `Roles` and `Devices`.
- **Cross-Hub & Repository State Isolation**: Isolated `SidebarObserver`, RPC client instances, and policy caches across Hub daemon switches and repository, branch, or locale changes; reset stale state when connecting to unsupported Hubs and pruned deleted hosts cleanly.
- **Clearer Hub Daemon Host Badge**: Relabeled the Hub daemon host badge from `This Device` / `本机` to `Hub` / `中枢` across desktop and mobile views so remote clients clearly identify which host runs the Hub daemon.

## 0.1.1 - 2026-12-07

### Changed
- **UI & Microcopy Slimming**: Streamlined `HostRow` information density (single status dot per row, quiet healthy state, concise local-model count summary, and muted `Last sync incomplete` trace on offline devices), separated private repository and upstream Git revisions in `Sync Settings`, moved Copy-on-Write override/reset controls into `RoleEditView` and `SkillEditorView` headers, and hid clean-state no-op banners.
- **Newcomer Onboarding & Coexistence Guides**: Clarified zero-to-one empty-repository initialization, 1-click Read-Only Trial, and how inherited (`Scrates1/paseo-engineering`), private (`+ Add Role / Skill`), Copy-on-Write overrides, and per-host `host.json` model selections coexist across in-app onboarding hints, `README.md`, `README_zh.md`, and the interactive website.
- **1:1 Native Paseo Website, Demo Video & Chinese Typography**: Rebuilt the 16-second 1080p launch video and interactive browser Studio to match Paseo's native dark UI 1:1, rewrote site copy in plain language, and upgraded Chinese (`zh-CN`) typography with unicode-range sliced `IBM Plex Sans SC`.

### Fixed
- **Sandboxed HTML Preview Compatibility**: Guarded `localStorage` access with safe `try / catch` helpers, added `?lang=zh|en` query parameter support, and provided static fallback rendering in `docs/index.html` for sandboxed preview contexts.

## 0.1.0 - 2026-12-06

### Added
- **Pure Hub-First sync engine**: Install `paseo-fleet` on a single always-on Hub host and stream compressed, SHA-256 verified snapshots in bounded parallel (`concurrency = 4`) over Paseo's E2EE channel to Linux, Windows, and macOS target hosts with zero plugins, zero Git credentials, and zero local cron jobs on target machines.
- **Declarative Upstream Inheritance (`extends`) & Copy-on-Write Overrides**: Thin private overlay repos (`profiles: []`, no `skills/` required) can declaratively inherit roles, skills, prompts, and `skill_targets` from an upstream kit repo (defaulting to `Scrates1/paseo-engineering` with `en` / `zh-CN` auto-matching), enforce `maxDepth = 1` supply-chain boundaries, fall back cleanly to cached upstream mirrors when offline, and convert/freeze/hide/reset any individual role or skill as a Copy-on-Write override while preserving companion scripts and references.
- **Native Bilingual UI (`English` & `简体中文`)**: Full integration with Paseo's official `defineTranslations` / `useTranslation` API across the sidebar observer, Command Center, native Settings screen, and all 4 full-canvas Studio tabs, plus localized `prompt_locale` companion skill directives in `sync.py`.
- **Bundled `sync.py` adapter**: Embedded directly into the plugin server bundle (`plugin/server/embedded-sync-py.ts`) so user config repositories only require `profiles.json` and `skills/<name>/SKILL.md` (legacy repositories containing their own `sync.py` remain supported).
- **Full-canvas visual studio (Desktop & Mobile)**: Left navigation rail (`Roles`, `Skills`, `Devices`, `Settings`), two-stage onboarding with 1-click Read-Only Trial (`en`/`zh-CN`) and 3-preset empty-repo initialization (`hubKitInitRpc`), role creation/editing/duplication/display reordering, prev/next editor switching, full-height Markdown skill editor with desktop split live preview, and conditional policy save bar.
- **Multi-provider model discovery & auto-adaptation**: Automatically probes available providers and models on each managed host, adapts missing models via same-provider family ranking & `fallbackModels` without silently crossing providers, surfaces 1-click suggested local models for cross-provider gaps, and supports per-host overrides stored strictly locally in `$HOME/.paseo-shared/host.json`.
- **Flexible kit extensions**: Optional `append_system_prompt` templates (`{{SKILL_PATH:<name>}}`, `{{SKILLS_DIR}}`), optional multi-runtime `skill_targets` (`paseo`, `antigravity`, `codex`, `agents`) with transactional rollback and local-skill preservation, executable permissions on `scripts/*.{py,sh}`, and automatic filtering of `__pycache__`/`.DS_Store`.
- **CAS optimistic-lock Git publishing & crash safety**: Fast local-mirror staging publish without `--force`, HTTPS low-speed timeouts, OS process locks, immutable skill release directories (`releases/<digest>/`), transactional recovery/rollback (`pending.json`), and strict workspace anchor safety (never silently opens `~` or root directories).
