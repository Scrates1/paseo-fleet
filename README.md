<div align="center">
  <h1>Paseo Fleet</h1>
  <p><strong>Install once, sync everywhere — Hub-first fleet sync &amp; visual studio for <a href="https://paseo.sh">Paseo</a> agent profiles and multi-runtime skills.</strong></p>
  <p>
    <strong>English</strong> · <a href="README_zh.md">简体中文</a> · <a href="https://scrates1.github.io/paseo-fleet/"><strong>Website &amp; Interactive Studio ↗</strong></a>
  </p>
  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-2563EB?style=flat-square" alt="Apache 2.0 License"></a>
    <a href="https://paseo.sh"><img src="https://img.shields.io/badge/Paseo-%3E%3D0.15.2-6366F1?style=flat-square" alt="Paseo >= 0.15.2"></a>
    <a href="https://github.com/Scrates1/paseo-fleet/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/Scrates1/paseo-fleet/ci.yml?branch=main&style=flat-square&label=CI" alt="CI Status"></a>
    <img src="https://img.shields.io/badge/Platforms-Linux%20%7C%20Windows%20%7C%20macOS-0F766E?style=flat-square" alt="Linux, Windows, macOS">
  </p>
  <br />
  <a href="https://scrates1.github.io/paseo-fleet/">
    <img src="docs/assets/paseo-fleet-demo.webp" alt="Paseo Fleet — Pure Hub-First E2EE Topology, Roles Auto-Adaptation, Split Markdown Skills Studio & Atomic CAS Publish" width="100%" />
  </a>
  <p>
    <sub>
      <a href="https://scrates1.github.io/paseo-fleet/#studio">Try the live interactive Studio in your browser</a> ·
      <a href="https://scrates1.github.io/paseo-fleet/#demo">Watch the 1080p VP9 launch film</a>
    </sub>
  </p>
</div>

---

Maintain your agent profiles (`profiles.json`), system prompt directives, and rich skill packages (`skills/<name>/`) in **one private Git repository** — or **inherit live updates from an upstream skill pack** such as [`Scrates1/paseo-engineering`](https://github.com/Scrates1/paseo-engineering) via declarative `extends` while keeping Copy-on-Write private overrides in your own repo. Install **Paseo Fleet** on a single always-on Hub host and stream updates automatically to every paired Linux, Windows, and macOS machine — including corporate intranet workstations — with **zero plugins, zero Git credentials, zero Deploy Keys, and zero cron jobs on target hosts**.

> [!TIP]
> **Native Bilingual UI (`English` & `简体中文`)**: Paseo Fleet integrates with Paseo's native `defineTranslations` / `useTranslation` API — every screen, sidebar indicator, Command Center entry, and setting automatically follows your Paseo app language in real time.

---

## Why Paseo Fleet?

- **One Hub manages the entire fleet**: Only one host runs `paseo-fleet` and holds Git access to your private config repo. Target hosts pair via `paseo pair --relay` and receive Gzip-compressed, SHA-256 verified snapshots over Paseo's E2EE channel.
- **Declarative Upstream Inheritance (`extends`) + Copy-on-Write Overrides**: Inherit roles, skills, prompts, and `skill_targets` from an upstream repository (defaulting to [`paseo-engineering`](https://github.com/Scrates1/paseo-engineering), auto-matched to `en` or `zh-CN`). Unmodified items stay synced with upstream updates automatically; edit or freeze any role/skill into a **Private Override** (preserving companion scripts & references), **Hide** unwanted upstream items, or **Reset to Upstream** in one click — with `maxDepth = 1` supply-chain isolation and offline cached-mirror fallback.
- **Multi-runtime skill fan-out (`skill_targets`)**: Sync full skill packages (`SKILL.md`, `references/*.md`, and executable `scripts/*.py` / `*.sh`) once and mirror them simultaneously into **Paseo** (`~/.paseo/skills`), **Antigravity** (`~/.gemini/config/skills`), **Codex** (`~/.codex/skills`), and **`.agents`** (`~/.agents/skills`) — without touching user-created local skills.
- **Per-host model discovery & auto-adaptation**: Different machines often have different model catalogs or provider logins. The Hub probes each host via native RPC, adapts missing models automatically via same-provider family ranking & `fallbackModels` (never silently crossing providers; surfacing 1-click suggested local models when a provider is absent), and keeps local overrides strictly in `$HOME/.paseo-shared/host.json`.
- **Full-canvas bilingual visual studio (Desktop & Mobile)**: Create, edit, duplicate, freeze, reset, hide, and reorder profiles; author skills in a full-height editor with live desktop split Markdown preview; publish changes to Git with delta-first CAS optimistic locking (never `push --force`) and push to online hosts in one click.
- **Crash-safe & non-destructive**: Modifies Paseo config strictly via `paseo daemon config set/unset` under an OS process lock, installs skills into immutable `releases/<digest>/` directories so running agents never break mid-turn, and supports transactional `--recover` / `--rollback`.

### How It Compares

| Capability | Manual Copy | Dotfiles / `chezmoi` + Cron | **Paseo Fleet** |
| :--- | :---: | :---: | :---: |
| Works on intranet machines without Git / Deploy Keys | No | No | **Yes (E2EE snapshot push)** |
| Auto-adapts missing models per machine without polluting Git | No | No | **Yes (`fallbackModels` + local `host.json`)** |
| Multi-runtime skill sync (`paseo` / `antigravity` / `codex` / `.agents`) | Manual | Custom scripts | **Built-in (`skill_targets`)** |
| Desktop & mobile visual editor with CAS Git publish | No | No | **Yes (Full-canvas studio)** |
| Atomic rollback & immutable releases (safe for running agents) | No | Partial | **Yes (`pending.json` + `releases/<digest>`)** |

---

## How It Works

```mermaid
flowchart LR
  REPO["Your Private Git Repo\n(profiles.json + skills/)"]
  HUB["Hub Host\n(Only host running paseo-fleet\n+ bundled sync.py engine)"]
  UI["Paseo Clients\n(Desktop & Mobile Visual Studio)"]
  T1["Linux / Intranet Host\n(No plugin · No Git · No cron)"]
  T2["Windows / macOS Host\n(No plugin · No Git · No cron)"]

  REPO <-->|"Mirror sync & non-force CAS publish"| HUB
  UI <-->|"Typed RPCs"| HUB
  HUB -->|"E2EE RPC inspect + compressed snapshot push"| T1
  HUB -->|"E2EE RPC inspect + compressed snapshot push"| T2
```

Deep-dive technical documentation: [Architecture](docs/architecture.md) · [Config & RPC Interfaces](docs/interfaces.md) · [Plugin Developer Guide](plugin/README.md) · [Security Policy](SECURITY.md)

---

## Prerequisites

| Role | Requirements |
| :--- | :--- |
| **Hub Host** *(install on **1** host only)* | **Paseo `>= 0.15.2`**, **`git`** configured with SSH key or Git credential helper (credentials embedded in HTTPS URLs are rejected), and **`Python >= 3.10`** if the Hub itself is also synced. |
| **Target Hosts** *(Linux / Windows / macOS)* | **Paseo `>= 0.15.2`** paired via `paseo pair --relay` + **`Python >= 3.10`** (stdlib only, zero `pip` packages). On Windows, install standard Python from python.org / winget — Microsoft Store `WindowsApps` alias stubs are ignored. |

> [!IMPORTANT]
> Install `paseo-fleet` on **one** Hub host only. Do not install it on multiple hosts managing the same fleet, or they will compete on scheduled pushes.

---

## Quick Start

### 1. Choose how to start (empty repo or 1-click read-only trial!)

- **Recommended — Empty private repo + Inherit `paseo-engineering`**: Create an **empty private** Git repo on GitHub (`github.com/new`), GitLab, Gitee, or your corporate Git server. After installing Paseo Fleet in Step 2 and pasting the URL into **Sync Settings**, click **Initialize Repository** — it defaults to **Inherit Paseo Engineering** (auto-matched to your Paseo language `en` or `zh-CN`), writing a clean thin `profiles.json` with `"extends"` so upstream updates flow automatically while your custom edits save cleanly as Copy-on-Write **Private Overrides**. Offline/intranet hosts can select **Minimal Standalone** or an internal mirror URL in one click.
- **Instant 5-second test drive (zero repo needed)**: Click **Try Paseo Engineering (Read-Only)** right on the welcome screen to sync all 8 roles and 3 engineering skills to your fleet immediately (including per-device local model overrides in `host.json`), then bind your own private repo whenever you're ready to customize.
- **Manual starter template**: Or copy [`examples/starter-config/`](examples/starter-config/) into your private repo and push to `main` (see [`examples/starter-config/README.md`](examples/starter-config/README.md)).

```text
my-paseo-config/
├── profiles.json
└── skills/
    └── auto-dev/
        └── SKILL.md
```

> You do **not** need to copy `sync.py` into your config repository — `paseo-fleet` bundles the sync engine inside the plugin (legacy repositories that vendor their own `sync.py` remain supported).

**Minimal `profiles.json`** *(check available model IDs on your host via `paseo provider models <provider>`)*:

```json
{
  "version": 1,
  "enable_paseo_tools": true,
  "profiles": [
    {
      "id": "coder",
      "name": "Coder",
      "provider": "codex",
      "model": "gpt-5.4",
      "modeId": "auto-review",
      "thinkingOptionId": "high",
      "fallbackModels": ["gpt-5.3-codex", "gpt-5.2"],
      "notes": "Implement changes cleanly and report verification evidence."
    }
  ]
}
```

<details>
<summary>Full-featured <code>profiles.json</code> (with <code>append_system_prompt</code> templates &amp; multi-runtime <code>skill_targets</code>)</summary>

```json
{
  "version": 1,
  "enable_paseo_tools": true,
  "append_system_prompt": "For multi-agent engineering tasks, read {{SKILL_PATH:paseo-engineering}} first (all skills live under {{SKILLS_DIR}}).",
  "skill_targets": ["paseo", "antigravity", "codex", "agents"],
  "profiles": [
    {
      "id": "coordinator",
      "name": "Coordinator",
      "provider": "codex",
      "model": "gpt-5.4",
      "modeId": "auto-review",
      "thinkingOptionId": "high",
      "fallbackModels": ["gpt-5.3-codex", "gpt-5.2"],
      "notes": "Break down tasks, delegate to agents, and verify final delivery."
    }
  ]
}
```

- `append_system_prompt` expands `{{SKILL_PATH:<name>}}`, `{{SKILL_PATH}}`, and `{{SKILLS_DIR}}`, appends any remaining unmentioned skills automatically, and is **preserved intact** when you edit roles or skills in the UI.
- `skill_targets` mirrors managed skills into `$PASEO_HOME/skills`, `~/.gemini/config/skills`, `~/.codex/skills`, and `~/.agents/skills` (POSIX symlinks; managed copies on Windows) while leaving user-created local skills untouched.

</details>

### 2. Install `paseo-fleet` on your Hub host

```sh
paseo plugin install git:https://github.com/Scrates1/paseo-fleet.git:plugin
paseo plugin ls
```

To upgrade later:

```sh
paseo plugin update paseo-fleet --yes
```

### 3. Connect your config repo & pair devices

1. Open Paseo (desktop or mobile) and click **Shared Config (`共享配置`)** in the sidebar footer, or open Command Center and search **`Paseo Fleet`**.
2. Go to **Settings (`同步设置`)**, paste your private Git repository URL (`https://...` or `git@...`) and branch (`main`), and save. Background auto-sync defaults to every **15 minutes** (configurable from `1` to `1440` minutes).
3. On each target machine, run:
   ```sh
   paseo pair --relay
   ```
4. Open **Devices (`同步设备`) → + Add Device (`+ 添加设备`)** and paste the pairing link. Once online, the Hub probes available models and pushes immediately.
   - *Brand-new empty machine?* For workspace safety, Paseo Fleet never silently opens `~`. The UI will prompt you to click **Initialize Directory (`初始化目录`)** to confirm opening `~` once before pushing.

---

## Works Great With

Looking for a battle-tested skill & role pack to sync right away? **[Paseo Engineering](https://github.com/Scrates1/paseo-engineering)** — a multi-agent root-cause diagnosis, isolated worktree development, and cross-model review workflow (`paseo-engineering` + `repo-hardening` + `release-engineering` with `scripts/flow.py` and `references/`) — is built in as Paseo Fleet's default upstream template (`extends`). Initialize an empty private repo in 1 click (auto-matched to English or Simplified Chinese), or preview it immediately in Read-Only Trial mode; unmodified items stay synced with upstream automatically while any edits stay isolated as Copy-on-Write Private Overrides.

---

## Security & Local State Boundaries

- **Shared in your private Git repo**: `profiles.json` (roles, default/fallback models, notes, optional `append_system_prompt`, optional `skill_targets`, MCP toggle) and `skills/<name>/`.
- **Strictly local on each host (never uploaded to Git)**:
  - Provider API keys / OAuth logins, project source code, and conversation histories
  - `$HOME/.paseo-shared/host.json` (`expected_server_id` pinning + local `profile_overrides`)
  - `$HOME/.paseo-shared/last-run.json` (last Hub push summary)
  - `$PASEO_HOME/shared-config/` *(default `$PASEO_HOME` is `~/.paseo`)*: `installed.json`, `pending.json`, and immutable `releases/<digest>/skills/`
- **Workspace safety**: Remote pushes reuse an active workspace or create a temporary background workspace and `archive()` it immediately after. Paseo Fleet never silently opens `~` as a workspace and always refuses root paths (`/` or drive roots).

See [SECURITY.md](SECURITY.md) for the full security model and private vulnerability reporting.

---

## FAQ & Troubleshooting

<details>
<summary><strong>Why does the UI say Read-Only Mode (只读模式)?</strong></summary>

Paseo Fleet probes Git write access from the Hub daemon process. Read-only mode still syncs all your devices normally — it only disables in-UI editing/publishing. To enable editing, ensure the Hub daemon user has push access via an SSH key (`git@...`) or Git credential helper (embedded credentials in HTTPS URLs like `https://token@...` are blocked by design) and that your target branch is not push-protected.

</details>

<details>
<summary><strong>Why does a brand-new empty host pause and ask to confirm <code>~</code>?</strong></summary>

To stream a snapshot without Git, Paseo Fleet opens an ephemeral terminal inside an existing workspace or project on the target host. If the host has zero workspaces and zero projects, Paseo Fleet refuses to silently open your home directory `~` until you explicitly confirm via **Initialize Directory (`初始化目录`)** in the Devices view.

</details>

<details>
<summary><strong>What if two machines have different providers or models available?</strong></summary>

Add same-provider candidates to `fallbackModels` on a role for automatic adaptation, or open **Devices (`同步设备`)** → select the host → override any role's provider/model/mode locally. Overrides are written only to that machine's `$HOME/.paseo-shared/host.json` and never touch your Git repository.

</details>

<details>
<summary><strong>Target host reports <code>PYTHON_MISSING</code></strong></summary>

Target hosts need Python 3.10+ (`python3` on Linux/macOS, `py -3` or `python` on Windows). On Windows, Microsoft Store's empty `WindowsApps\python.exe` alias is automatically skipped — install standard Python from python.org or `winget install Python.Python.3.12`.

</details>

<details>
<summary><strong>Can I still edit my config repo with normal <code>git push</code> alongside the visual UI?</strong></summary>

Yes! Paseo Fleet is fully Git-native. Local pushes are picked up on the next refresh or periodic sync tick. If you and the UI edit concurrently, CAS optimistic locking rejects stale writes without `--force`, preserves 100% of your UI draft, and lets you copy a backup or reload remote changes cleanly.

</details>

---

## Roadmap

- [x] **Native English / Simplified Chinese UI (`defineTranslations` / `useTranslation`)** — live language switching following Paseo
- [x] **Declarative upstream inheritance (`extends`) & Copy-on-Write private overrides** — default `paseo-engineering` upstream with live updates, freeze/reset/hide, and offline cache fallback
- [ ] **Visual editors for `skill_targets` & `append_system_prompt`** inside Sync Settings
- [ ] **Host tags / groups** for targeted fleet rollouts

---

## Development & Testing

```sh
# 1. Privacy & secret leak scan
python3 scripts/check_privacy.py --repo . --include-untracked

# 2. Verify bundled sync.py matches repo-root sync.py
node scripts/sync-embedded-sync-py.mjs --check

# 3. Run Python target-host adapter tests
python3 -B -m unittest discover -s tests -p "test_*.py" -v

# 4. Run TypeScript plugin tests (Node >= 22.6)
#    Uses local Paseo runtime automatically when installed;
#    otherwise run `npm --prefix plugin install --no-save zod@^4.0.0 esbuild` first.
node --experimental-strip-types --test plugin/tests/*.test.ts

# 5. Hygiene check
git diff --check
```

See [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md) for architecture invariants and PR/release workflow.

---

## License

Licensed under the [Apache License, Version 2.0](LICENSE). Copyright 2026 Scrates1. See [NOTICE](NOTICE).
