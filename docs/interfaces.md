# Configuration & Interface Reference

## 1. Shared Configuration Repository Format

A minimal Paseo Fleet config repository only needs `profiles.json` and at least one `skills/<name>/SKILL.md` (`sync.py` is bundled in the plugin):

### `profiles.json`

```json
{
  "version": 1,
  "enable_paseo_tools": true,
  "append_system_prompt": "For complex engineering tasks, read {{SKILL_PATH:auto-dev}} first.",
  "skill_targets": ["paseo", "antigravity", "codex", "agents"],
  "profiles": [
    {
      "id": "auto_dev_coordinator",
      "name": "Auto Dev · Coordinator",
      "provider": "codex",
      "model": "gpt-5.4",
      "modeId": "auto-review",
      "thinkingOptionId": "high",
      "fallbackModels": ["gpt-5.3-codex", "gpt-5.2"],
      "notes": "Coordinate tasks across Paseo agents and verify final delivery."
    }
  ]
}
```

- `extends` (optional): `{ "repository": "https://github.com/Scrates1/paseo-engineering.git", "branch": "main", "locale": "en" | "zh-CN" }` — declaratively inherits roles, skills, `append_system_prompt`, and `skill_targets` from a single upstream kit repository (`maxDepth = 1`; `sync.py` is never loaded from upstream). When `extends` is set, a thin private overlay repo may start with `"profiles": []` and no `skills/` directory; editing or freezing an inherited item materializes only that item as a Copy-on-Write override.
- `disabled_upstream_profiles` / `disabled_upstream_skills` (optional): arrays of upstream role IDs or skill slugs hidden from active sync (restorable anytime).
- `profile_order` (optional): explicit display order across inherited and private roles without detaching untouched upstream roles.
- `append_system_prompt` (optional): custom system prompt template injected inside the `<!-- paseo-shared:start/end -->` block. Supports `{{SKILL_PATH:<name>}}`, `{{SKILL_PATH}}`, and `{{SKILLS_DIR}}` placeholders; any remaining skills in `skills/` not explicitly referenced in the custom text are automatically listed on a companion line. Preserved intact when editing profiles or skills from the UI.
- `skill_targets` (optional): array drawn from `["paseo", "antigravity", "codex", "agents"]` to also symlink (or copy on Windows) managed skills into `$PASEO_HOME/skills`, `~/.gemini/config/skills`, `~/.codex/skills`, and `~/.agents/skills`. Only managed entries tracked in `installed.json` are pruned on removal; unrelated user-created skills are never touched.
- `fallbackModels` (optional): ordered list of same-provider fallback model IDs used when a target host does not offer the primary `model`.
- `skills/<skill_name>/SKILL.md` plus any nested UTF-8 companion files (such as `references/*.md` or `scripts/*.py`) are scanned and bundled dynamically (`__pycache__`, `*.pyc`, `*.pyo`, and `.DS_Store` are ignored; `scripts/*.py` and `scripts/*.sh` receive owner-executable permissions on POSIX hosts). Symlinks, path traversal, and non-UTF-8 files are rejected.
- If a repository also includes a custom `sync.py` at its root, Paseo Fleet validates and uses it; otherwise it uses the plugin's bundled `sync.py`.

### Local Per-Host Config `$HOME/.paseo-shared/host.json`

```json
{
  "paseo_cli": "/path/to/paseo",
  "paseo_home": "$HOME/.paseo",
  "expected_server_id": "srv_XXXXXXXXXXXX",
  "profile_overrides": {
    "auto_dev_reviewer": {
      "provider": "codex",
      "model": "gpt-5.4-mini",
      "thinkingOptionId": null
    }
  }
}
```

- `expected_server_id` pins the local Paseo instance identity so mismatched environments cannot write to the wrong instance.
- `profile_overrides` stays strictly local to each host; orphan entries for deleted shared roles are automatically pruned after a successful sync.
- On the Hub host, `~/.paseo-shared/plugin-update-state.json` (`0600` atomic JSON, symlink-protected) caches the latest stable plugin release tag (`12h` TTL) and any dismissed version. Set `PASEO_FLEET_DISABLE_UPDATE_CHECK=1` in the Hub daemon environment to disable all plugin update checks.

## 2. Target-Host Local Adapter CLI (`sync.py`)

```text
python3 sync.py --local --host-config <path> [--bundle <path>] [--dry-run]
python3 sync.py --local --host-config <path> --bundle <path> --apply
python3 sync.py --local --host-config <path> --status
python3 sync.py --local --host-config <path> --recover
python3 sync.py --local --host-config <path> --rollback
```

- Defaults to `--dry-run` (read-only preview).
- `--status` inspects `installed.json` and `pending.json`; `--recover` / `--rollback` resolve interrupted transactions without reading a new bundle.
- Emits a single-line JSON report on stdout (`0` = success, `1` = runtime error, `2` = argument error) with statuses `preview`, `unchanged`, `applied`, `recovered`, `rolled_back`, `recovery_required`, or `failed`. Never prints credentials or full config contents.

## 3. Plugin Typed RPC Contracts (`plugin/shared/contracts.ts`)

All 14 RPC contracts validate inputs and outputs strictly with Zod:

| RPC Method | Direction & Purpose |
| --- | --- |
| `paseoshared.lease.claim` | Claim a short-lived per-host operation lease |
| `paseoshared.lease.renew` | Renew an active host lease |
| `paseoshared.lease.release` | Release a host lease |
| `paseoshared.observation.list` | Read sanitized fleet observation summaries from the Hub store |
| `paseoshared.observation.record` | Persist a domain-scoped (`rpc` or `remote`) sanitized observation |
| `paseoshared.hub.hosts.list` | List Hub + paired hosts and current Git source summary (supports `refreshSnapshot: true` and triggers pending auto-align) |
| `paseoshared.hub.hosts.add` | Register a host via pairing URL/connection string (triggers instant auto-align when `hubAutoPush` is enabled) |
| `paseoshared.hub.hosts.remove` | Remove a registered host and delete its observation record |
| `paseoshared.hub.inspect` | Run read-only native `config`/`providers` RPC inspection and fallback model matching on a target host |
| `paseoshared.hub.push` | Stream a compressed snapshot to a target host (supports `forceRefresh`, `fallbackAnchorPath: "~"`, `profileOverrides`, `autoAdaptModels`) |
| `paseoshared.hub.kit.get` | Fetch full composed shared kit (`cache_first` SWR or `refresh`), provenance (`private` / `upstream` / `override`), upstream metadata, disabled upstream items, `baseRevision` / `effectiveRevision`, `needsInit`, and write-access probe (`readOnlyCode`) |
| `paseoshared.hub.kit.publish` | Publish delta-first Copy-on-Write changes (`upsertedProfiles`, `deletedProfiles`, `resetProfiles`, `profileOrder`, `upsertedSkills`, `deletedSkills`, `resetSkills`, `disabledUpstream*`, `extends`, `materializeOnDisconnect`, or legacy full `profiles`) via CAS optimistic locking in an isolated staging clone without `--force` |
| `paseoshared.hub.kit.init` | One-click initialize an empty or uninitialized Git repository (`mode: "extends" | "minimal"`, `locale: "en" | "zh-CN"`, optional custom upstream URL/branch) without `--force` |
| `paseoshared.hub.plugin.version` | Check current vs. latest stable plugin release tag (`12h` positive cache, `15m` offline negative cooldown, `dismissVersion` persistence, tailored `updateCommand`, and `checkDisabled` reporting when `PASEO_FLEET_DISABLE_UPDATE_CHECK=1`) |

## 4. Framed Result Protocol

After executing on a target host, the push wrapper emits 64-character-wide Base64 sentinel frames over stdout:

```text
@@PASEO_SHARED_BEGIN:<request_id>:<total_chunks>:<sha256>@@
@@PASEO_SHARED_CHUNK:0:<base64>@@
@@PASEO_SHARED_CHUNK:1:<base64>@@
@@PASEO_SHARED_END:<request_id>@@
```

- Payload is canonical UTF-8 JSON (`ensure_ascii=False, sort_keys=True, separators=(",", ":")`) with `sha256` computed over the raw UTF-8 bytes.
- `request_id` matches `[A-Za-z0-9_.-]{1,128}`.
- The Hub decoder ignores surrounding terminal noise, validates frame uniqueness, chunk order, Base64 integrity, and SHA-256 checksum, then sends `ACK` (`ACK\r\n` on Windows) so the target process exits cleanly.
