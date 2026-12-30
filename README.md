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
- **Declarative Upstream Inheritance (`extends`) + Copy-on-Write Overrides**: Inherit roles, skills, prompts, and `skill_targets` from an upstream repository (defaulting to [`paseo-engineering`](https://github.com/Scrates1/paseo-engineering) — 8 multi-agent roles and 4 engineering skills, auto-matched to `en` or `zh-CN`). Unmodified items stay synced with upstream updates automatically; edit or freeze any role/skill into a **Private Override** (preserving companion scripts & references), **Hide** unwanted upstream items, or **Reset to Upstream** in one click — with `maxDepth = 1` supply-chain isolation and offline cached-mirror fallback.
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

## Quick Start (Inherit Upstream + Add Your Own Customizations)

### Step 1: Install Paseo Fleet on one Hub host

Pick the single Paseo machine that has Git access to your private repositories and run:

```sh
paseo plugin install git:https://github.com/Scrates1/paseo-fleet.git:plugin
paseo plugin ls
```

Open Paseo (desktop or mobile) and click **Shared Config (`共享配置`)** at the bottom of the left sidebar (or search **`Paseo Fleet`** in Command Center). *(Upgrade anytime using the exact command shown in **Sync Settings**, e.g. `paseo plugin update paseo-fleet --ref vX.Y.Z` for Git installs or `paseo plugin update paseo-fleet --yes`.)*

### Step 2: Bootstrap in one click (zero hand-edited JSON)

Choose either zero-friction path on the welcome screen:

- **Recommended — Empty private Git repo + Inherit [`paseo-engineering`](https://github.com/Scrates1/paseo-engineering)**:
  1. Create an **empty private** Git repository on GitHub (`github.com/new`), GitLab, Gitee, or your internal Git server (no files needed).
  2. Paste the repository URL (`git@...` or `https://...`) into **Sync Settings**, save, and click **Initialize Config Repository**.
  3. Leave **Inherit from Paseo Engineering (Recommended)** selected (auto-matched to `en` or `zh-CN`). In one click you get all 8 multi-agent roles and 4 engineering skills (`paseo-engineering`, `repo-hardening`, `oss-showcase`, and `release-engineering`, including `scripts/flow.py`). *(Air-gapped/intranet fleets can choose **Minimal Standalone** or an internal mirror URL instead.)*
- **5-second zero-repo test drive**: Not ready to create a Git repo yet? Click **Try Paseo Engineering (Read-Only)** on the welcome card to use all 8 roles and 4 skills immediately (with per-device model selection), then connect a private repo whenever you want to customize.

### Step 3: How inherited items & your own custom roles/skills work together

Inheriting an upstream kit never locks you into read-only templates — your private repository acts as a clean customization layer on top of `paseo-engineering`:

| What you want to do | How to do it in the UI | Where it lives & what happens when upstream updates |
| :--- | :--- | :--- |
| **Use inherited roles / skills as-is** | Do nothing (badged **`Inherited`**) | Zero copies in your private repo — **auto-updates across your fleet whenever `paseo-engineering` updates** |
| **Add your own custom roles / skills** | Click **`+ Add Role`** or **`+ Add Skill`** (badged **`Private`**) | Stored in your private Git repo alongside inherited items — **never overwritten by upstream updates** |
| **Customize one inherited role / skill** | Open it, edit its prompt/model or `SKILL.md`, and save (badged **`Private Override`**) | Only **that 1 modified item** is saved into your private repo (companion `scripts/` & `references/` preserved automatically); **all other untouched items continue auto-updating with upstream**, and you can click **`Reset to Upstream`** anytime |
| **Hide an upstream item you don't need** | Open the item and click **`Hide Upstream Item`** in the footer | Recorded in your private repo so it stops syncing to your devices; restore anytime from the bottom of the list |
| **Use a different model on one machine** | Pick a local model under **`Running On Devices`** or **`Synced Devices`** | Saved strictly in that machine's local `~/.paseo-shared/host.json` — **never modifies Git and never detaches from upstream updates** |

### Step 4: Pair & sync your other machines

1. On each target machine (Linux / Windows / macOS / intranet box — **no plugin and no Git required**), run:
   ```sh
   paseo pair --relay
   ```
2. On your Hub, open **Synced Devices → `+ Add Device`** and paste the pairing link. Once online, the Hub probes available models and syncs automatically (background checks run every **15 minutes** by default, configurable `1–1440` min).
   - *Brand-new empty machine?* For workspace safety, Paseo Fleet never silently opens `~`; click **Initialize Folder** once when prompted to confirm.

<details>
<summary>Advanced reference: What does <code>profiles.json</code> look like under the hood? (No manual editing needed)</summary>

When you initialize an empty repo with **Inherit from Paseo Engineering**, Paseo Fleet commits a tiny `profiles.json` pointer (no `sync.py` needed in your repo — the sync engine is bundled inside the plugin):

```json
{
  "version": 1,
  "extends": {
    "repository": "https://github.com/Scrates1/paseo-engineering.git",
    "branch": "main",
    "locale": "en"
  },
  "enable_paseo_tools": true,
  "profiles": []
}
```

Only custom roles/skills you add or upstream items you explicitly override are written into `profiles` and `skills/<name>/SKILL.md`. You can also run completely standalone without `extends` (or start from [`examples/starter-config/`](examples/starter-config/)):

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

- `append_system_prompt` expands `{{SKILL_PATH:<name>}}`, `{{SKILL_PATH}}`, and `{{SKILLS_DIR}}`, can be viewed, edited, overridden, or reset to upstream directly from the **Shared System Prompt** card at the top of **Agent Roles** (with a 1:1 live preview of the managed `<!-- paseo-shared:start/end -->` block), and is **preserved intact** when you edit roles or skills.
- `skill_targets` mirrors managed skills into `$PASEO_HOME/skills`, `~/.gemini/config/skills`, `~/.codex/skills`, and `~/.agents/skills` (POSIX symlinks; managed copies on Windows) while leaving user-created local skills untouched.

</details>

---

## Works Great With

Looking for a battle-tested skill & role pack to sync right away? **[Paseo Engineering](https://github.com/Scrates1/paseo-engineering)** — a 4-skill pack covering multi-agent root-cause diagnosis & isolated worktree development (`paseo-engineering` with `scripts/flow.py`), repository & CI supply-chain hardening (`repo-hardening`), plain-language bilingual READMEs, interactive GitHub Pages websites & 1080p product videos (`oss-showcase`), and PR-first verified releases (`release-engineering`) — is built in as Paseo Fleet's default upstream template (`extends`). Initialize an empty private repo in 1 click (auto-matched to English or Simplified Chinese), or preview it immediately in Read-Only Trial mode; unmodified items stay synced with upstream automatically while any edits stay isolated as Copy-on-Write Private Overrides.

---

## Security & Local State Boundaries

- **Shared in your private Git repo**: `profiles.json` (roles, default/fallback models, notes, optional `append_system_prompt`, optional `skill_targets`, MCP toggle) and `skills/<name>/`.
- **Strictly local on each host (never uploaded to Git)**:
  - Provider API keys / OAuth logins, project source code, and conversation histories
  - `$HOME/.paseo-shared/host.json` (`expected_server_id` pinning + local `profile_overrides`)
  - `$HOME/.paseo-shared/last-run.json` (last Hub push summary)
  - `$HOME/.paseo-shared/plugin-update-state.json` (Hub-local `0600` stable release tag cache and dismissed-version state; set `PASEO_FLEET_DISABLE_UPDATE_CHECK=1` on the Hub daemon to disable plugin update checks completely)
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
<summary><strong>How do I check quota pools and DeepSeek balance on one device?</strong></summary>

Open **Devices → Manage → Device quota pools** on a connected device with the managed `paseo-engineering` skill and an existing workspace. **View cache** reads that device’s cached quota snapshot. **Refresh online** asks the installed `quota_status.py` to refresh provider quota pools and the optional local DeepSeek balance. The DeepSeek balance status comes from the official `GET /user/balance` field `is_available`. Fleet receives only the pool status and timestamps, without balance amounts or account details. Missing credentials, older scripts without a pool, expired data, and failed reads show **Unknown**.

Dispatch follows the ordered role priority lists across any active, enabled, unarchived profile on the target device, skipping only **Exhausted** quota pools while **Unknown** never blocks selection.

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
- [x] **Visual Shared System Prompt (`append_system_prompt`) viewer, live 1:1 block preview & Copy-on-Write editor** inside Agent Roles
- [ ] **Visual editor for `skill_targets`** inside Sync Settings
- [ ] **Host tags / groups** for targeted fleet rollouts

---

## Development & Testing

```sh
# 1. Privacy, secret leak & architectural code-health ratchet checks
python3 -B scripts/check_privacy.py --repo . --include-untracked
python3 -B scripts/check_code_health.py verify --repo .

# 2. Verify bundled sync.py matches repo-root sync.py
node scripts/sync-embedded-sync-py.mjs --check

# 3. Verify multi-file release metadata & CHANGELOG.md consistency
python3 -B scripts/release_tool.py verify --repo .

# 4. Run Python target-host adapter & repository hygiene tests
python3 -B -m unittest discover -s tests -p "test_*.py" -v

# 5. Run plugin tests & strict TypeScript static typecheck (Node >= 22.6)
#    `node --experimental-strip-types --test` reuses a local Paseo runtime zero-install;
#    `npm --prefix plugin run typecheck` (`tsc --noEmit`) requires running
#    `npm --prefix plugin install --no-save --no-package-lock` once.
node --experimental-strip-types --test plugin/tests/*.test.ts
npm --prefix plugin install --no-save --no-package-lock
npm --prefix plugin run typecheck

# 6. Hygiene check
git diff --check
```

See [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md) for architecture invariants and PR/release workflow.

---

## License

Licensed under the [Apache License, Version 2.0](LICENSE). Copyright 2026 Scrates1. See [NOTICE](NOTICE).
