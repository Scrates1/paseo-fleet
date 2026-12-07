# Security Policy

## Security Boundaries of Paseo Fleet

Paseo Fleet is designed around strict isolation between shared configuration and machine-local secrets:

1. **Zero secrets in shared Git repositories**:
   - Provider API keys, OAuth tokens, pairing URLs, project source code, and conversation histories are never written to your shared configuration repository.
   - `ObservationStore` (`~/.paseo-shared/manager-observations.json`) enforces a strict schema whitelist, recursively rejects sensitive keys (`password`, `token`, `secret`, `privateKey`, `authorization`, `cookie`, `env`), writes atomically with `0600` permissions + `fsync`, and refuses symlinks.
   - `PluginVersionChecker` (`~/.paseo-shared/plugin-update-state.json`) stores only the cached latest stable SemVer tag, check timestamp, and dismissed version (`0600` atomic write + `lstat` symlink/dangling-symlink rejection). Update checks probe public release tags via non-interactive `git ls-remote --tags --refs` with zero telemetry and can be disabled completely on air-gapped or zero-egress Hubs via `PASEO_FLEET_DISABLE_UPDATE_CHECK=1`.
2. **Safe Git operations**:
   - Repository URLs reject embedded credentials (`https://user:pass@...`).
   - Online kit publishing runs in an isolated temporary working copy, verifies remote `HEAD` via CAS optimistic locking, stages strictly `profiles.json` and `skills/`, and pushes strictly without `--force`.
3. **Safe remote execution & workspace anchoring**:
   - Remote snapshot pushes stream SHA-256 verified, fixed-width Base64 sentinel frames over Paseo's E2EE channel while suppressing TTY/ConPTY echo.
   - Target-host terminals reuse existing workspaces or archive temporary background workspaces immediately after completion. Empty hosts require explicit user confirmation before opening `~`, and root directories (`/` or drive roots) are always refused.
   - `sync.py` modifies Paseo config exclusively via `paseo daemon config set/unset`, locks per-host state via OS file locks, and halts without overwriting if a conflicting manual edit is detected during crash recovery.

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for suspected security vulnerabilities.

Instead, report vulnerabilities privately via GitHub Security Advisories on [Scrates1/paseo-fleet](https://github.com/Scrates1/paseo-fleet/security/advisories/new) with reproduction steps and impact assessment. We will acknowledge reports promptly and coordinate a fix before public disclosure.
