# Starter Configuration Repository Template

Copy the contents of this directory (`profiles.json` and `skills/`) into a new **private** Git repository of your own, push it to `main`, and paste the repository URL into **Paseo Fleet → Settings (`同步设置`)**.

You do **not** need to copy `sync.py` into your config repository — `paseo-fleet` bundles the sync engine automatically.

## Minimal Structure

```text
my-paseo-config/
├── profiles.json
└── skills/
    └── auto-dev/
        └── SKILL.md
```

## Quick Setup Commands

```sh
mkdir my-paseo-config && cd my-paseo-config
cp -R /path/to/paseo-fleet/examples/starter-config/profiles.json .
cp -R /path/to/paseo-fleet/examples/starter-config/skills .
git init -b main && git add . && git commit -m "init paseo config"
git remote add origin git@github.com:<your-name>/my-paseo-config.git
git push -u origin main
```

## Customization Notes
- Run `paseo provider models <provider>` on your host to confirm exact model IDs, then edit `profiles.json` to match the providers and default models you actually use (`codex`, `claude`, `antigravity`, `gemini`, etc.).
- Add per-role `fallbackModels` so devices that do not offer the primary model automatically adapt to the next available same-provider candidate.
- Optional top-level fields in `profiles.json`:
  - `append_system_prompt`: custom system prompt template supporting `{{SKILL_PATH:<skill-name>}}`, `{{SKILL_PATH}}`, and `{{SKILLS_DIR}}` (preserved across UI edits).
  - `skill_targets`: e.g. `["paseo", "antigravity", "codex", "agents"]` to mirror managed skills into all local agent CLI discovery directories simultaneously (while leaving user-created local skills untouched).
- Any additional `skills/<skill-name>/SKILL.md` (plus optional companion UTF-8 files like `references/` and `scripts/*.py`) will be packaged and mounted automatically across all managed hosts (`scripts/*.py` and `scripts/*.sh` are automatically marked executable on POSIX).
- Once connected with write access on your Hub host, you can create, edit, duplicate, reorder, and publish both profiles and skills directly inside Paseo Fleet's visual UI.
