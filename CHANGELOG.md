# Changelog

All notable changes to **Paseo Fleet** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Unreleased

## 0.1.0 - 2026-12-04

### Added
- **Pure Hub-First sync engine**: Install `paseo-fleet` on a single always-on Hub host and stream compressed, SHA-256 verified snapshots over Paseo's E2EE channel to Linux, Windows, and macOS target hosts with zero plugins, zero Git credentials, and zero local cron jobs on target machines.
- **Bundled `sync.py` adapter**: Embedded directly into the plugin server bundle (`plugin/server/embedded-sync-py.ts`) so user config repositories only require `profiles.json` and `skills/<name>/SKILL.md` (legacy repositories containing their own `sync.py` remain supported).
- **Full-canvas visual studio (Desktop & Mobile)**: Left navigation rail (`Roles`, `Skills`, `Devices`, `Settings`), highlighted first-run repository setup with one-click empty-repo initialization (`hubKitInitRpc`, auto-detecting an available Hub provider/model), role creation/editing/duplication/display reordering, prev/next editor switching, full-height Markdown skill editor with desktop split live preview, and conditional policy save bar.
- **Multi-provider model discovery & auto-adaptation**: Automatically probes available providers and models on each managed host, adapts missing models via per-role `fallbackModels` without silently crossing providers, and supports per-host overrides stored strictly locally in `$HOME/.paseo-shared/host.json`.
- **Flexible kit extensions**: Optional `append_system_prompt` templates (`{{SKILL_PATH:<name>}}`, `{{SKILLS_DIR}}`), optional multi-runtime `skill_targets` (`paseo`, `antigravity`, `codex`, `agents`) with transactional rollback and local-skill preservation, executable permissions on `scripts/*.{py,sh}`, and automatic filtering of `__pycache__`/`.DS_Store`.
- **CAS optimistic-lock Git publishing & crash safety**: 9-step isolated staging publish without `--force`, OS process locks, immutable skill release directories (`releases/<digest>/`), transactional recovery/rollback (`pending.json`), and strict workspace anchor safety (never silently opens `~` or root directories).
