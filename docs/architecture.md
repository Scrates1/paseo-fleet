# Paseo Fleet Architecture (Pure Hub-First)

This document describes the architecture of **Paseo Fleet** (`paseo-fleet`): a single always-on **Hub host** runs the plugin, mirrors your private Git configuration repository, provides a full-canvas visual studio across desktop and mobile Paseo clients, and streams compressed snapshots to all managed devices over Paseo's E2EE channel.

See also: [Plugin Developer Guide](../plugin/README.md) · [Config & RPC Interfaces](interfaces.md) · [Security Policy](../SECURITY.md)

## Design Goals & Boundaries

- **Single source of truth, zero target-host setup**: Maintain shared roles (`profiles.json`) and skills (`skills/<name>/SKILL.md`) in your own private Git repository. Edit either visually inside Paseo Fleet or via regular Git workflows.
- **Bundled sync engine**: `sync.py` is bundled directly inside the plugin (`plugin/server/embedded-sync-py.ts`). User config repositories only need `profiles.json` and `skills/` (legacy repositories that vendor their own `sync.py` remain supported).
- **Zero-Git target hosts**: Linux, Windows, and macOS target hosts only pair via `paseo pair --relay` — no plugin, no Git credentials or Deploy Keys, no `chezmoi`, and no local cron/systemd timers required.
- **Instant new-host auto-align**: When `hubAutoPush` is enabled and a newly paired host comes online, the Hub probes available providers/models via native RPC, applies per-role fallback adaptation where needed, and pushes immediately, followed by periodic reconciliation.
- **Strict local privacy**: Provider credentials, workspaces, source code, chat histories, daemon identities, and local per-host model overrides (`$HOME/.paseo-shared/host.json`) never leave the local machine or enter the shared Git repository.

## Core Components

| Component | Runtime Location | Responsibility |
| --- | --- | --- |
| Private Config Git Repo (`profiles.json`, `skills/`) | Remote Git | Single source of truth for shared roles, skills, and MCP toggle |
| `plugin/server/embedded-sync-py.ts` | Hub server bundle | Byte-for-byte bundled copy of repo-root `sync.py` (CI-verified via `scripts/sync-embedded-sync-py.mjs --check`) |
| `plugin/server/hub-sync.ts` | Hub server | Local Git mirror with dirty-tree self-healing, dynamic multi-skill scanning, asymmetric-TTL write probe, and 9-step isolated CAS publish transaction |
| `plugin/server/hub-manager.ts` | Hub server | Host directory (`list/add/remove`), instant new-host auto-align, read-only RPC inspection, compressed snapshot push, kit read/publish, and background periodic sync |
| `plugin/server/coordinator.ts` | Hub server | Short-lived per-host operation leases and `0600` atomic sanitized `ObservationStore` |
| `plugin/server/version-check.ts` | Hub server | Non-interactive `git ls-remote` stable tag checker with `12h`/`15m` caching, `0600` dismiss state (`~/.paseo-shared/plugin-update-state.json`), install-kind CLI command synthesis, and `PASEO_FLEET_DISABLE_UPDATE_CHECK=1` opt-out |
| `plugin/shared/frame-codec.ts` & `remote-ops.ts` | Hub server / shared | Leased workspace terminal wrapper, native `config`/`providers` RPC discovery & model adaptation, and Gzip + 64-col Base64 + SHA-256 framed push |
| `plugin/client/*` | Paseo client | Modular full-canvas bilingual workspace (`dashboard.tsx`, `workspace-nav-rail.tsx`, `detail-page-layout.tsx`, `roles-view.tsx`, `role-edit-view.tsx`, `role-hosts-section.tsx`, `skills-view.tsx`, `skill-editor-view.tsx`, `devices-view.tsx`, `device-manage-view.tsx`, `settings-view.tsx`, `settings-screen.tsx`, `kit-init-card.tsx`, `plugin-update-banner.tsx`, `sidebar-observer.tsx`, `i18n.ts`, and shared state controllers) |
| `sync.py` | Streamed to target host | Sole target-host config writer: OS process lock, immutable skill releases, field-level Paseo CLI updates, `managed_profile_ids` deletion propagation, and transactional recovery/rollback |

## Data Flow

```mermaid
flowchart LR
  R["Private Config Git Repo\n(profiles.json + skills/)"]
  subgraph HUB["Hub Host (paseo-fleet plugin)"]
    HS["hub-sync.ts\nLocal mirror + isolated CAS publish\n+ embedded sync.py"]
    HM["hub-manager.ts\nDirectory / auto-align / periodic sync"]
    CO["coordinator.ts\nLeases + 0600 sanitized observations"]
    HM <--> HS
    HM <--> CO
  end
  subgraph UI["Any Paseo Client (Desktop / Mobile)"]
    DB["Full-Canvas Workspace\nRoles · Skills · Devices · Settings"]
    SB["Read-Only Sidebar Health Observer"]
  end
  subgraph TARGET["Managed Host (Linux / Windows / macOS)"]
    RPC["Native config & providers RPC"]
    TERM["Leased Ephemeral Terminal (auto-archived)"]
    SYNC["sync.py Adapter\nOS lock + pending.json + immutable releases"]
    CFG["Target Paseo config & skill releases"]
    TERM --> SYNC --> CFG
  end
  R <-->|"Mirror sync / non-force CAS push"| HS
  UI <-->|"14 Typed Zod RPCs"| HM
  HM -->|"E2EE read-only inspect"| RPC
  HM -->|"E2EE compressed snapshot + SHA-256 ACK"| TERM
```

## Key Mechanisms

### 1. Instant New-Host Auto-Align & Workspace Safety
- Adding a host via `HubManager.addHost()` registers it with the Hub daemon. If `hubAutoPush` is enabled and the host is neither paused nor excluded, online hosts are queued for immediate auto-alignment; `connecting` hosts are tracked in `pendingAutoAlignRegs` and aligned as soon as they come online with a real `serverId`.
- Remote terminal anchors follow a strict safety hierarchy: reuse active workspace → create temporary `background: true` workspace on an existing project and `archive()` it immediately after → require explicit user confirmation before opening `~` on a brand-new empty host. Root paths (`/` or drive roots) are always refused.

### 2. Zero-Git Compressed Snapshot Push & Framed Protocol
- The Hub packages `sync.py`, `profiles.json`, all UTF-8 files under `skills/`, and `source_revision` into a Gzip + Base64 + SHA-256 payload streamed into the leased target terminal (staying strictly below the 28,000-character Windows CreateProcess command budget while suppressing POSIX TTY / Windows ConPTY echo).
- Because Paseo tears down terminal buffers on process exit, the remote wrapper atomically persists `$HOME/.paseo-shared/last-run.json`, emits 64-column Base64 sentinel frames with a SHA-256 digest, and waits for `ACK` on stdin after Hub verification before exiting cleanly.

### 3. Transactional Target-Host Apply, Deletion Propagation & Rollback
- `sync.py` acquires an OS process lock (POSIX `flock` / Windows byte-range lock), persists `$PASEO_HOME/shared-config/pending.json` with field-level `before`/`after` values before any mutation, and applies changes exclusively via `paseo daemon config set/unset`.
- Skills are installed into immutable `$PASEO_HOME/shared-config/releases/<digest>/skills/` directories so running agents are never disrupted mid-turn.
- `installed.json` tracks `managed_profile_ids`: deleting a shared role from `profiles.json` removes only that managed role (preserving user-created local roles) and prunes orphan `profile_overrides` in `host.json`.
- Interrupted runs resume cleanly via `--recover` or the next push, and `--rollback` reverts managed fields unless a conflicting manual edit is detected (in which case `sync.py` halts cleanly without overwriting).

### 4. Visual Kit Editing, Layered Inheritance (`extends`) & Isolated CAS Git Publishing
- `hubKitGetRpc` returns cached-first SWR snapshots (zero remote Git I/O on fast open) and probes Git write permissions asynchronously; read-only repos, offline mirrors, direct read-only trials (`TRIAL_UPSTREAM_ONLY`), or non-Hub runtimes degrade cleanly to read-only preview while keeping per-host local overrides editable.
- When a private repo declares `extends: { repository, branch, locale }` in `profiles.json`, `hub-sync.ts` maintains an isolated upstream mirror (`up-<sha256[:12]>`) strictly capped at `maxDepth = 1` (upstream repos cannot chain further `extends`, and `sync.py` is never loaded from upstream). The Hub composes effective profiles and skills in memory using a composite revision (`<privateSha>+<upstreamSha>`) so commits on either repo trigger fleet auto-sync, while gracefully falling back to the cached upstream mirror if the upstream remote is temporarily offline.
- `hubKitPublishRpc` runs a delta-first Copy-on-Write non-force transaction in an isolated staging clone: checks remote `HEAD` against `baseRevision` (`privateRevision`), writes only touched private overrides (`upsertedProfiles`, `deletedProfiles`, `resetProfiles`, `disabledUpstreamProfiles`, `profileOrder`, `upsertedSkills` with full in-memory companion file materialization & `0o755` script permissions, `deletedSkills`, `resetSkills`, `disabledUpstreamSkills`, `extends`, and atomic `materializeOnDisconnect`), falls back to commit identity `Paseo Fleet Hub <hub@paseo-fleet.local>` if Git identity is unset, verifies clean staged scope, pushes without `--force`, and atomically swaps the local mirror.
- The client UI localizes every surface natively via Paseo's `@getpaseo/plugin/client` `defineTranslations` / `useTranslation` API (`en` and `zh-CN`).
