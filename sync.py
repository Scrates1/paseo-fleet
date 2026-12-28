#!/usr/bin/env python3
"""Preview or apply shared Paseo profiles and a skill; Python 3.10+, stdlib only."""

import argparse
import copy
from contextlib import contextmanager
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import sys
import tempfile

START = "<!-- paseo-shared:start -->"
END = "<!-- paseo-shared:end -->"
CONFIG_FIELDS = ("daemon.agentProfiles", "daemon.appendSystemPrompt",
                 "daemon.mcp.enabled", "daemon.mcp.injectIntoAgents")
ALLOWED_SKILL_TARGETS = ("paseo", "antigravity", "codex", "agents")
IGNORED_SKILL_DIRS = frozenset({"__pycache__"})
IGNORED_SKILL_FILES = frozenset({".DS_Store"})
IGNORED_SKILL_SUFFIXES = (".pyc", ".pyo")
MANAGED_COPY_MARKER = ".paseo-fleet-managed"
PERSONAL_AGENT_PLUGIN_ID = "paseo-personal-agents"
HUB_PLUGIN_ID = "paseo-fleet"
ALLOWED_PLUGIN_ROOT_FILES = frozenset({"paseo-plugin.json", "index.client.tsx", "index.server.ts"})
ALLOWED_PLUGIN_SUBDIRS = frozenset({"client", "server", "shared"})
SKILL_PLACEHOLDER_RE = re.compile(r"\{\{SKILL_PATH:([A-Za-z0-9][A-Za-z0-9._-]{0,63})\}\}")
CJK_RE = re.compile(r"[\u4e00-\u9fff]")


def json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, indent=2) + "\n").encode("utf-8")


def read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8-sig"))


def _auto_exclusions(intents):
    pairs = intents.get("auto_exclusions", [])
    if not isinstance(pairs, list) or not all(
        isinstance(pair, list) and len(pair) == 2 and all(isinstance(v, str) and v for v in pair)
        for pair in pairs
    ):
        raise ValueError("Invalid automatic model exclusions")
    return {tuple(pair) for pair in pairs}


def _automatic_override(row, profile, exclusions=frozenset()):
    """Exclude explicitly listed provider/model pairs from automatic overrides or patch bases."""
    if not isinstance(row, dict):
        return None
    pair = tuple(row.get(key) or (profile or {}).get(key) for key in ("provider", "model"))
    if not all(isinstance(v, str) and v for v in pair):
        return None
    if pair in exclusions:
        return None
    return row


def _normalize_profile_system_prompt(raw):
    if raw is None:
        return None
    if not isinstance(raw, str) or "\0" in raw:
        raise ValueError("Profile systemPrompt must be a string without NUL bytes")
    normalized = raw.replace("\r\n", "\n").replace("\r", "\n").strip()
    if not normalized:
        return None
    if len(normalized) > 16384:
        raise ValueError("Profile systemPrompt exceeds 16384 characters")
    return normalized


def _finalize_effective_profile(profile):
    for key in ("id", "name", "provider", "model"):
        if not isinstance(profile.get(key), str) or not profile[key].strip():
            raise ValueError(f"Profile requires a nonempty {key}")
    for opt_key in ("modeId", "thinkingOptionId"):
        if opt_key in profile and (
            not isinstance(profile[opt_key], str) or not profile[opt_key].strip()
        ):
            raise ValueError(f"Profile {opt_key} must be a nonempty string")
    if "systemPrompt" in profile:
        norm_prompt = _normalize_profile_system_prompt(profile.get("systemPrompt"))
        if norm_prompt is None:
            profile.pop("systemPrompt", None)
        else:
            profile["systemPrompt"] = norm_prompt


def effective_profiles(bundle, host):
    raw_profiles = copy.deepcopy(bundle["profiles"])
    if not raw_profiles or not isinstance(raw_profiles, list):
        raise ValueError("profiles must be a nonempty list")
    profiles = [p for p in raw_profiles if not (isinstance(p, dict) and p.get("enabled") is False)]
    if not profiles:
        raise ValueError("profiles must contain at least one enabled profile")
    ids = [p["id"] for p in profiles]
    if len(set(ids)) != len(ids):
        raise ValueError("Duplicate profile IDs")
    overrides = host.get("profile_overrides")
    if overrides is None:
        overrides = {}
    if not isinstance(overrides, dict):
        raise ValueError("profile_overrides must be an object")
    if set(overrides) - set(ids):
        raise ValueError("Override refers to an unknown profile ID")
    for profile in profiles:
        profile.pop("notes", None)
        profile.pop("enabled", None)
        orig_provider = profile.get("provider")
        changes = overrides.get(profile["id"])
        if changes is None:
            changes = {}
        if not isinstance(changes, dict):
            raise ValueError("A host override must be an object")
        if "id" in changes:
            raise ValueError("A host override cannot change a profile ID")
        meta = host.get("profile_override_meta")
        if isinstance(meta, dict) and _classify_stored_override(profile["id"], overrides, meta)[1] == "auto":
            changes = _automatic_override(changes, profile) or {}
        if (
            isinstance(changes.get("provider"), str)
            and changes["provider"].strip()
            and changes["provider"] != orig_provider
            and "featureValues" not in changes
        ):
            profile.pop("featureValues", None)
        for key, value in changes.items():
            if value is None:
                profile.pop(key, None)
            elif key == "featureValues":
                if not isinstance(value, dict):
                    raise ValueError("featureValues override must be an object")
                profile[key] = {**(profile.get(key) or {}), **value}
            else:
                profile[key] = value
        _finalize_effective_profile(profile)
    return profiles


OVERRIDE_CANONICAL_KEYS = ("provider", "model", "thinkingOptionId", "modeId")


def override_fingerprint(row):
    if not isinstance(row, dict):
        return None
    canonical = {k: row.get(k) for k in OVERRIDE_CANONICAL_KEYS}
    raw = json.dumps(canonical, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def _compact_override_view(row):
    return {k: row[k] for k in OVERRIDE_CANONICAL_KEYS if k in row}


def _row_matches_profile(row, profile):
    if not isinstance(row, dict) or not isinstance(profile, dict):
        return False
    row_provider = row.get("provider") or profile.get("provider")
    row_model = row.get("model") or profile.get("model")
    row_thinking = row["thinkingOptionId"] if "thinkingOptionId" in row else profile.get("thinkingOptionId")
    row_mode = row["modeId"] if "modeId" in row else profile.get("modeId")
    return (row_provider, row_model, row_thinking or None, row_mode or None) == (
        profile.get("provider"),
        profile.get("model"),
        profile.get("thinkingOptionId") or None,
        profile.get("modeId") or None,
    )


def _apply_override_patch(patch, base_row):
    row = dict(base_row) if isinstance(base_row, dict) else {}
    has_provider = isinstance(patch.get("provider"), str) and bool(patch["provider"].strip())
    has_model = isinstance(patch.get("model"), str) and bool(patch["model"].strip())
    if has_provider and row.get("provider") and row["provider"] != patch["provider"] and "featureValues" not in patch:
        row.pop("featureValues", None)
    if has_provider and has_model:
        for key in OVERRIDE_CANONICAL_KEYS:
            row.pop(key, None)
    for key, value in patch.items():
        if key == "id":
            continue
        row[key] = None if value is None else value
    return row


def _classify_stored_override(rid, cur_ov, cur_meta):
    existing = dict(cur_ov[rid]) if isinstance(cur_ov.get(rid), dict) else None
    raw_meta = cur_meta.get(rid) if isinstance(cur_meta.get(rid), dict) else None
    prev_suspended = dict(raw_meta["suspended"]) if raw_meta and isinstance(raw_meta.get("suspended"), dict) else None
    prev_at = raw_meta.get("at") if raw_meta and isinstance(raw_meta.get("at"), str) else None
    if existing is None:
        return None, None, prev_suspended, prev_at
    meta_source = raw_meta.get("source") if raw_meta else None
    meta_fp = raw_meta.get("fp") if raw_meta else None
    if meta_source in ("explicit", "auto") and isinstance(meta_fp, str) and meta_fp == override_fingerprint(existing):
        return existing, meta_source, prev_suspended, prev_at
    return existing, "legacy", prev_suspended, prev_at


def _make_auto_entry(auto_row, now, suspended=None):
    row = dict(auto_row)
    meta = {"source": "auto", "fp": override_fingerprint(row), "at": now}
    if isinstance(suspended, dict):
        meta["suspended"] = dict(suspended)
    return row, meta


def _make_suspended_meta(suspended, at_val):
    return {"source": "explicit", "suspended": dict(suspended), "at": at_val}


def _resolve_implicit_override(rid, state, ctx, auto_row):
    existing, source, prev_suspended, prev_at = state
    def_ok = ctx["default_ok"].get(rid)
    cur_ok = ctx["current_ok"].get(rid)
    has_auto = isinstance(auto_row, dict)
    now = ctx["now"]

    if source == "explicit":
        if cur_ok is not False:
            return existing, {"source": "explicit", "fp": override_fingerprint(existing), "at": prev_at or now}
        if def_ok is True:
            return None, _make_suspended_meta(existing, now)
        if has_auto:
            return _make_auto_entry(auto_row, now, suspended=existing)
        return None, _make_suspended_meta(existing, now)

    if source == "auto":
        if def_ok is True:
            return None, (_make_suspended_meta(prev_suspended, prev_at or now) if prev_suspended else None)
        if has_auto:
            return _make_auto_entry(auto_row, now, suspended=prev_suspended)
        meta = {"source": "auto", "fp": override_fingerprint(existing), "at": prev_at or now}
        if prev_suspended:
            meta["suspended"] = dict(prev_suspended)
        return existing, meta

    if source == "legacy":
        prof = ctx["bundle_by_id"].get(rid)
        if def_ok is True and (cur_ok is False or _row_matches_profile(existing, prof)):
            return None, (_make_suspended_meta(prev_suspended, prev_at or now) if prev_suspended else None)
        if def_ok is False and cur_ok is False and has_auto:
            return _make_auto_entry(auto_row, now, suspended=prev_suspended)
        return existing, (_make_suspended_meta(prev_suspended, prev_at or now) if prev_suspended else None)

    if def_ok is False and has_auto:
        return _make_auto_entry(auto_row, now, suspended=prev_suspended)
    if prev_suspended:
        return None, _make_suspended_meta(prev_suspended, prev_at or now)
    return None, None


def _resolve_role_override(rid, ctx):
    profile = ctx["bundle_by_id"].get(rid)
    state = _classify_stored_override(rid, ctx["cur_ov"], ctx["cur_meta"])
    existing, source, suspended, at = state
    exclusions = ctx["auto_exclusions"]
    auto_row = _automatic_override(ctx["auto_map"].get(rid), profile, exclusions)
    if source == "auto" and _automatic_override(existing, profile, exclusions) is None:
        # Discard the old automatic selection without losing a suspended manual pin.
        existing = None
        state = (None, None, suspended, at)
    explicit = ctx["explicit"]
    if rid in explicit:
        patch = explicit[rid]
        if patch is None:
            return None, None
        if isinstance(patch, dict):
            merge_base = existing or auto_row or _automatic_override(ctx["base_map"].get(rid), profile, exclusions)
            row = _apply_override_patch(patch, merge_base)
            return row, {"source": "explicit", "fp": override_fingerprint(row), "at": ctx["now"]}
    return _resolve_implicit_override(rid, state, ctx, auto_row)


def resolve_host_overrides(stored_host, payload, valid_ids):
    stored = stored_host if isinstance(stored_host, dict) else {}
    cur_ov = stored.get("profile_overrides") if isinstance(stored.get("profile_overrides"), dict) else {}
    cur_meta = stored.get("profile_override_meta") if isinstance(stored.get("profile_override_meta"), dict) else {}
    intents = payload.get("override_intents") if isinstance(payload, dict) else None
    intents = intents if isinstance(intents, dict) else {}
    bundle = payload.get("bundle") if isinstance(payload, dict) and isinstance(payload.get("bundle"), dict) else {}
    bundle_by_id = {p["id"]: p for p in (bundle.get("profiles") or []) if isinstance(p, dict) and p.get("id")}
    ctx = {
        "auto_exclusions": _auto_exclusions(intents),
        "cur_ov": cur_ov,
        "cur_meta": cur_meta,
        "explicit": intents.get("explicit") if isinstance(intents.get("explicit"), dict) else {},
        "default_ok": intents.get("default_ok") if isinstance(intents.get("default_ok"), dict) else {},
        "current_ok": intents.get("current_ok") if isinstance(intents.get("current_ok"), dict) else {},
        "auto_map": intents.get("auto") if isinstance(intents.get("auto"), dict) else {},
        "base_map": intents.get("base") if isinstance(intents.get("base"), dict) else {},
        "bundle_by_id": bundle_by_id,
        "now": datetime.now(timezone.utc).isoformat(),
    }
    next_overrides = {}
    next_meta = {}
    summary = {}
    for rid in sorted({vid for vid in (valid_ids or ()) if isinstance(vid, str) and vid}):
        row, meta = _resolve_role_override(rid, ctx)
        if row is not None:
            next_overrides[rid] = row
        if isinstance(meta, dict) and (row is not None or isinstance(meta.get("suspended"), dict)):
            next_meta[rid] = meta
        if row is not None:
            src = (
                meta["source"]
                if isinstance(meta, dict)
                and meta.get("source") in ("explicit", "auto")
                and meta.get("fp") == override_fingerprint(row)
                else "legacy"
            )
            item = {"source": src, "override": _compact_override_view(row)}
            if isinstance(meta, dict) and isinstance(meta.get("suspended"), dict):
                item["suspended"] = _compact_override_view(meta["suspended"])
            summary[rid] = item
        elif isinstance(meta, dict) and isinstance(meta.get("suspended"), dict):
            summary[rid] = {"source": "explicit", "suspended": _compact_override_view(meta["suspended"])}
    return next_overrides, next_meta, summary


def normalize_skill_targets(raw):
    if raw is None:
        return []
    if not isinstance(raw, list):
        raise ValueError("skill_targets must be a list of target names")
    seen = set()
    targets = []
    for item in raw:
        if not isinstance(item, str) or item not in ALLOWED_SKILL_TARGETS:
            raise ValueError(f"Unsupported skill target: {item!r}")
        if item not in seen:
            seen.add(item)
            targets.append(item)
    return targets


def normalize_custom_prompt(raw):
    if raw is None:
        return None
    if not isinstance(raw, str):
        raise ValueError("append_system_prompt must be a string")
    if START in raw or END in raw:
        raise ValueError("append_system_prompt must not include paseo-shared markers")
    stripped = raw.strip()
    return stripped if stripped else None


def normalize_prompt_locale(raw):
    if raw is None:
        return None
    if not isinstance(raw, str):
        raise ValueError("prompt_locale must be a string")
    stripped = raw.strip()
    if not stripped:
        return None
    if stripped not in ("en", "zh-CN"):
        raise ValueError(f"Unsupported prompt_locale: {raw!r}")
    return stripped


def is_executable_skill_script(relative):
    rel = PurePosixPath(relative)
    return (
        len(rel.parts) >= 3
        and "scripts" in rel.parts[1:-1]
        and rel.suffix.lower() in (".py", ".sh")
    )


def skill_file_mode(relative):
    return 0o700 if (os.name != "nt" and is_executable_skill_script(relative)) else 0o600


def render_custom_prompt(template, release, skill_entries):
    by_name = {name: path for name, path in skill_entries}

    def replace_named(match):
        name = match.group(1)
        if name not in by_name:
            raise ValueError(f"Unknown skill in append_system_prompt: {name}")
        return by_name[name].as_posix()

    rendered = SKILL_PLACEHOLDER_RE.sub(replace_named, template)
    rendered = rendered.replace("{{SKILLS_DIR}}", (release / "skills").as_posix())
    if "{{SKILL_PATH}}" in rendered:
        if not skill_entries:
            raise ValueError("Cannot expand {{SKILL_PATH}} without skills")
        rendered = rendered.replace("{{SKILL_PATH}}", skill_entries[0][1].as_posix())
    return rendered.strip()


def _format_personal_agents_line(personal_agents, effective_locale):
    if not personal_agents:
        return ""
    entries = []
    seen_ids = set()
    for item in personal_agents:
        if not isinstance(item, dict) or item.get("enabled") is False:
            continue
        pid = item.get("id")
        sp = item.get("systemPrompt")
        if not isinstance(pid, str) or not pid.strip() or pid in seen_ids:
            continue
        if not isinstance(sp, str) or not sp.strip():
            continue
        seen_ids.add(pid)
        raw_name = item.get("name")
        label = raw_name.strip() if isinstance(raw_name, str) and raw_name.strip() else pid.strip()
        entries.append((pid.strip(), label))
    if not entries:
        return ""
    if effective_locale == "en":
        roster = "; ".join(f"&{label} (id: {pid})" for pid, label in entries)
        return (
            "Available personal agents (ONLY when the user explicitly summons one with &Name or &id, "
            "call list_profiles to read its profile and call create_agent with provider='<provider>/<model>', "
            "notifyOnFinish=true, and settings={modeId, thinkingOptionId, systemPrompt, features: options} "
            f"to delegate in background and report back; never trigger without an explicit & mention): {roster}"
        )
    roster = "、".join(f"&{label} (id: {pid})" for pid, label in entries)
    return (
        "可用个人 Agent（仅当用户消息显式以 &名称 或 &ID 点名召唤时，调用 list_profiles 读取对应配置，并以 "
        "provider='<provider>/<model>'、notifyOnFinish=true、settings={modeId, thinkingOptionId, systemPrompt, features: options} "
        f"调用 create_agent 派生后台子 Agent 执行后回传；未以 & 点名时绝不自动触发）：{roster}"
    )


def merge_prompt(
    prompt,
    skill_path=None,
    extra_skills=None,
    custom_prompt=None,
    prompt_locale=None,
    *,
    personal_agents=None,
):
    if prompt.count(START) != prompt.count(END) or prompt.count(START) > 1:
        raise ValueError("Malformed paseo-shared prompt markers")
    if START in prompt:
        if prompt.index(START) > prompt.index(END):
            raise ValueError("Reversed paseo-shared prompt markers")
        prompt = prompt[:prompt.index(START)] + prompt[prompt.index(END) + len(END):]
    prompt = prompt.strip()
    skills_list = []
    seen_paths = set()
    if skill_path is not None:
        name = skill_path.parent.name or "shared"
        skills_list.append((name, skill_path))
        seen_paths.add(skill_path.as_posix())
    if extra_skills:
        for name, path in extra_skills:
            if path.as_posix() not in seen_paths:
                skills_list.append((name, path))
                seen_paths.add(path.as_posix())
    effective_locale = normalize_prompt_locale(prompt_locale)
    if effective_locale is None:
        if custom_prompt and custom_prompt.strip():
            effective_locale = "zh-CN" if CJK_RE.search(custom_prompt) else "en"
        else:
            effective_locale = "zh-CN"
    lines = []
    if custom_prompt and custom_prompt.strip():
        custom_text = custom_prompt.strip()
        lines.append(custom_text)
        remaining = [(n, p) for n, p in skills_list if p.as_posix() not in custom_text]
        if remaining:
            if effective_locale == "en":
                listed = "; ".join(f"{name}: {path.as_posix()}" for name, path in remaining)
                lines.append(f"Additional available shared skills (read the corresponding SKILL.md as needed): {listed}")
            else:
                listed = "；".join(f"{name}: {path.as_posix()}" for name, path in remaining)
                lines.append(f"其他可用共享技能（按需读取对应 SKILL.md）：{listed}")
    elif skills_list:
        if effective_locale == "en":
            listed = "; ".join(f"{name}: {path.as_posix()}" for name, path in skills_list)
            lines.append(f"Available shared skills (read the corresponding SKILL.md as needed): {listed}")
        else:
            listed = "；".join(f"{name}: {path.as_posix()}" for name, path in skills_list)
            lines.append(f"可用共享技能（按需读取对应 SKILL.md）：{listed}")
    roster_line = _format_personal_agents_line(personal_agents, effective_locale)
    if roster_line:
        lines.append(roster_line)
    block = f"{START}\n" + "\n".join(lines) + f"\n{END}"
    return f"{prompt}\n\n{block}" if prompt else block


def merge_config(
    current,
    profiles,
    skill_path,
    enable_tools,
    extra_skills=None,
    removed_profile_ids=None,
    custom_prompt=None,
    prompt_locale=None,
):
    merged = copy.deepcopy(current)
    if not isinstance(merged, dict):
        raise ValueError("Existing config must be a JSON object")
    if merged.get("daemon") is None:
        merged["daemon"] = {}
    daemon = merged["daemon"]
    if not isinstance(daemon, dict):
        raise ValueError("Existing config daemon field must be an object")
    existing = [] if daemon.get("agentProfiles") is None else daemon["agentProfiles"]
    if not isinstance(existing, list):
        raise ValueError("Existing config daemon.agentProfiles must be a list")
    existing_ids = [p["id"] for p in existing]
    if len(set(existing_ids)) != len(existing_ids):
        raise ValueError("Existing config has duplicate profile IDs")
    replacements = {p["id"]: p for p in profiles}
    removed = set(removed_profile_ids or ()) - set(replacements)
    kept_existing = [p for p in existing if p["id"] not in removed]
    kept_ids = {p["id"] for p in kept_existing}
    daemon["agentProfiles"] = [replacements.get(p["id"], p) for p in kept_existing]
    daemon["agentProfiles"].extend(p for p in profiles if p["id"] not in kept_ids)
    prompt_val = "" if daemon.get("appendSystemPrompt") is None else daemon["appendSystemPrompt"]
    if not isinstance(prompt_val, str):
        raise ValueError("Existing config daemon.appendSystemPrompt must be a string")
    daemon["appendSystemPrompt"] = merge_prompt(
        prompt_val,
        skill_path,
        extra_skills,
        custom_prompt=custom_prompt,
        prompt_locale=prompt_locale,
        personal_agents=daemon["agentProfiles"] if enable_tools else None,
    )
    if enable_tools:
        if daemon.get("mcp") is None:
            daemon["mcp"] = {}
        if not isinstance(daemon["mcp"], dict):
            raise ValueError("Existing config daemon.mcp must be an object")
        daemon["mcp"].update(enabled=True, injectIntoAgents=True)
    return merged


def cli_command(cli):
    """Use Electron's executable directly for the bundled Windows CLI."""
    cli = Path(cli)
    env = os.environ.copy()
    env.pop("PASEO_HOST", None)
    if os.name == "nt" and cli.name.lower() == "paseo.cmd":
        resources = cli.parent.parent
        executable = resources.parent / "Paseo.exe"
        runner = resources / "app.asar.unpacked/dist/daemon/node-entrypoint-runner.js"
        if executable.is_file() and runner.is_file():
            env.update(ELECTRON_RUN_AS_NODE="1", PASEO_NODE_ENV="production",
                       PASEO_DESKTOP_MANAGED="1", PASEO_CLI=str(cli))
            return [str(executable), "--disable-warning=DEP0040", str(runner),
                    "node-script", str(resources / "app.asar/node_modules/@getpaseo/cli/dist/index.js")], env
    return [str(cli)], env


def call_cli(cli, home, *args):
    command, env = cli_command(cli)
    arguments = [*args, "--home", str(home), "--json"]
    if command[0].lower().endswith((".bat", ".cmd")) and any(
        re.search(r'[&|<>^%!\r\n"]', part) for part in [command[0], *arguments]
    ):
        raise ValueError("Unsafe batch-wrapper argument; use a native CLI executable")
    result = subprocess.run(command + arguments, capture_output=True, text=True,
                            encoding="utf-8", timeout=60, env=env, check=False)
    if result.returncode:
        # Provider diagnostics can contain sensitive configuration; don't echo them.
        raise RuntimeError(f"Paseo {' '.join(args[:3])} failed (exit {result.returncode})")
    try:
        return json.loads(result.stdout)
    except ValueError as exc:
        raise RuntimeError("Paseo returned non-JSON output; check CLI compatibility") from exc


def _is_personal_agent_profile(profile):
    return (
        isinstance(profile, dict)
        and profile.get("enabled") is not False
        and isinstance(profile.get("systemPrompt"), str)
        and bool(profile["systemPrompt"].strip())
    )


def _optional_preset_ids(bundle):
    raw_profiles = bundle.get("profiles") if isinstance(bundle, dict) else None
    if not isinstance(raw_profiles, list):
        return frozenset()
    active = [p for p in raw_profiles if isinstance(p, dict) and p.get("enabled") is not False]
    if not any(_is_personal_agent_profile(p) for p in active):
        return frozenset()
    routed = set()
    files = bundle.get("files") if isinstance(bundle.get("files"), dict) else {}
    raw_routes = bundle.get("role_routes")
    if raw_routes is None and isinstance(files.get(ROUTE_FILE), str):
        try:
            raw_routes = json.loads(files[ROUTE_FILE])
        except ValueError:
            raw_routes = None
    if isinstance(raw_routes, dict) and isinstance(raw_routes.get("roles"), dict):
        for ids in raw_routes["roles"].values():
            if isinstance(ids, list):
                routed.update(pid for pid in ids if isinstance(pid, str))
    return frozenset(
        p["id"]
        for p in active
        if isinstance(p.get("id"), str)
        and not _is_personal_agent_profile(p)
        and p["id"] not in routed
    )


def _check_runtime_and_filter(cli, home, host, profiles, *, optional_ids=frozenset()):
    status = call_cli(cli, home, "daemon", "status")
    if status.get("connectedDaemon") != "reachable":
        raise RuntimeError("Target daemon is not reachable")
    if Path(status.get("home", "")).resolve() != home.resolve():
        raise RuntimeError("CLI resolved a different Paseo home")
    expected = host.get("expected_server_id")
    if expected and status.get("serverId") != expected:
        raise RuntimeError("Target server ID does not match expected_server_id")
    # Daemon status can retain identity while its optional details time out.
    # Query the provider endpoint instead of treating omitted details as failure.
    providers = call_cli(cli, home, "provider", "ls")
    available = {
        p["provider"]
        for p in providers
        if p.get("status") in ("available", "ready", "loading")
        and p.get("enabled") is not False
        and str(p.get("enabled", "")).lower() != "disabled"
    }
    skipped_ids = set()
    for provider in sorted({p["provider"] for p in profiles}):
        prov_profiles = [p for p in profiles if p["provider"] == provider]
        if provider not in available:
            if any(p["id"] not in optional_ids for p in prov_profiles):
                raise RuntimeError(f"Provider unavailable: {provider}")
            skipped_ids.update(p["id"] for p in prov_profiles)
            continue
        models = {m["id"]: m for m in call_cli(cli, home, "provider", "models", provider)}
        for profile in prov_profiles:
            model = models.get(profile["model"])
            if model is None:
                if profile["id"] in optional_ids:
                    skipped_ids.add(profile["id"])
                    continue
                raise RuntimeError(f"Model unavailable: {provider}/{profile['model']}")
            thinking = profile.get("thinkingOptionId")
            if thinking and thinking not in model.get("thinkingOptionIds", []):
                if profile["id"] in optional_ids:
                    skipped_ids.add(profile["id"])
                    continue
                raise RuntimeError(f"Thinking option unavailable for {profile['id']}: {thinking}")
    kept = [p for p in profiles if p["id"] not in skipped_ids]
    if profiles and not kept:
        raise RuntimeError("No supported profiles available on target host")
    return {"serverId": status.get("serverId"), "version": status.get("daemonVersion")}, kept


def check_runtime(cli, home, host, profiles):
    runtime, _ = _check_runtime_and_filter(cli, home, host, profiles)
    return runtime


def atomic_write(path, content, mode=None):
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.is_symlink():
        raise ValueError(f"Refusing to replace a symlink: {path}")
    permissions = mode if mode is not None else (path.stat().st_mode & 0o777 if path.exists() else 0o600)
    fd, temp_name = tempfile.mkstemp(prefix=".paseo-shared-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(temp_name, permissions)
        os.replace(temp_name, path)
        if os.name != "nt":
            directory = os.open(path.parent, os.O_RDONLY)
            try:
                os.fsync(directory)
            finally:
                os.close(directory)
    finally:
        if os.path.exists(temp_name):
            os.unlink(temp_name)


def host_home(host):
    return Path(host.get("paseo_home") or os.environ.get("PASEO_HOME") or Path.home() / ".paseo").expanduser().resolve()


def host_user_home(host):
    return Path(host.get("user_home") or Path.home()).expanduser().resolve()


def resolve_skill_target_dir(target, home, user_home):
    if target == "paseo":
        return home / "skills"
    if target == "antigravity":
        return user_home / ".gemini" / "config" / "skills"
    if target == "codex":
        return user_home / ".codex" / "skills"
    if target == "agents":
        return user_home / ".agents" / "skills"
    raise ValueError(f"Unsupported skill target: {target!r}")


def is_managed_target_entry(dst, releases_root):
    if dst.is_symlink():
        try:
            raw_target = Path(os.readlink(dst))
            resolved = (dst.parent / raw_target).resolve() if not raw_target.is_absolute() else raw_target.resolve()
            resolved.relative_to(releases_root.resolve())
            return True
        except (OSError, ValueError):
            return False
    if dst.is_dir():
        return (dst / MANAGED_COPY_MARKER).is_file()
    return False


def skill_target_in_sync(dst, src, digest):
    if dst.is_symlink():
        try:
            return dst.resolve() == src.resolve()
        except OSError:
            return False
    if dst.is_dir():
        marker = dst / MANAGED_COPY_MARKER
        try:
            return marker.is_file() and marker.read_text(encoding="utf-8").strip() == digest
        except OSError:
            return False
    return False


def check_skill_targets_need_sync(home, host, digest, desired_targets, prev_managed_targets):
    user_home = host_user_home(host)
    releases_root = home / "shared-config/releases"
    release_skills = releases_root / digest / "skills"
    for target, skills in desired_targets.items():
        target_dir = resolve_skill_target_dir(target, home, user_home)
        for skill_name in skills:
            if not skill_target_in_sync(target_dir / skill_name, release_skills / skill_name, digest):
                return True
    for target, prev_skills in (prev_managed_targets or {}).items():
        keep = set(desired_targets.get(target, ()))
        target_dir = resolve_skill_target_dir(target, home, user_home)
        for skill_name in prev_skills:
            if skill_name not in keep and is_managed_target_entry(target_dir / skill_name, releases_root):
                return True
    return False


def sync_skill_targets(home, host, digest, desired_targets, prev_managed_targets):
    user_home = host_user_home(host)
    releases_root = home / "shared-config/releases"
    release_skills = releases_root / digest / "skills" if digest else None

    for target, skills in (desired_targets or {}).items():
        if not release_skills:
            continue
        target_dir = resolve_skill_target_dir(target, home, user_home)
        if target_dir.is_symlink():
            raise ValueError(f"Refusing symlink skill target directory: {target_dir}")
        target_dir.mkdir(parents=True, exist_ok=True)
        for skill_name in skills:
            src = release_skills / skill_name
            if not src.is_dir():
                raise RuntimeError(f"Missing release skill directory: {src}")
            dst = target_dir / skill_name
            if skill_target_in_sync(dst, src, digest):
                continue
            if dst.exists() and not dst.is_symlink() and not dst.is_dir():
                raise ValueError(f"Refusing to overwrite non-directory skill target entry: {dst}")
            if os.name != "nt":
                tmp_link = target_dir / f".paseo-fleet-link-{os.getpid()}-{skill_name}"
                try:
                    tmp_link.unlink(missing_ok=True)
                    tmp_link.symlink_to(src, target_is_directory=True)
                    if dst.is_dir() and not dst.is_symlink():
                        shutil.rmtree(dst)
                    os.replace(tmp_link, dst)
                    continue
                except OSError:
                    tmp_link.unlink(missing_ok=True)
            # Windows or symlink-unavailable fallback: clean atomic-ish directory copy with managed marker.
            tmp_dir = Path(tempfile.mkdtemp(prefix=f".paseo-fleet-copy-{skill_name}-", dir=target_dir))
            try:
                shutil.copytree(src, tmp_dir, dirs_exist_ok=True)
                (tmp_dir / MANAGED_COPY_MARKER).write_text(f"{digest}\n", encoding="utf-8")
                if dst.is_symlink() or dst.is_file():
                    dst.unlink()
                elif dst.is_dir():
                    shutil.rmtree(dst)
                os.replace(tmp_dir, dst)
            except Exception:
                shutil.rmtree(tmp_dir, ignore_errors=True)
                raise

    for target, prev_skills in (prev_managed_targets or {}).items():
        if target not in ALLOWED_SKILL_TARGETS:
            continue
        keep = set((desired_targets or {}).get(target, ()))
        target_dir = resolve_skill_target_dir(target, home, user_home)
        if target_dir.is_symlink() or not target_dir.is_dir():
            continue
        for skill_name in prev_skills:
            if skill_name in keep:
                continue
            dst = target_dir / skill_name
            if not is_managed_target_entry(dst, releases_root):
                continue
            if dst.is_symlink():
                dst.unlink()
            elif dst.is_dir():
                shutil.rmtree(dst)


@contextmanager
def process_lock(path):
    """OS-owned locks survive neither process death nor reboot; never unlink them."""
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    if path.is_symlink():
        raise ValueError("Refusing a symlink lock file")
    with path.open("a+b") as stream:
        if path.stat().st_size == 0:
            stream.write(b"\0")
            stream.flush()
        stream.seek(0)
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(stream.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            raise RuntimeError("Another configuration update is running") from error
        try:
            yield
        finally:
            stream.seek(0)
            if os.name == "nt":
                msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(stream.fileno(), fcntl.LOCK_UN)


def field_value(config, path):
    value = config
    for part in path.split("."):
        if not isinstance(value, dict) or part not in value:
            return {"set": False}
        value = value[part]
    return {"set": True, "value": value}


def load_config(home):
    path = home / "config.json"
    if path.is_symlink() or not path.is_file():
        raise ValueError("Existing regular Paseo config.json required")
    return read_json(path)


def _resolve_planned_profiles(bundle, host, profiles):
    return effective_profiles(bundle, host) if profiles is None else copy.deepcopy(profiles)


def plan_install(bundle, host, *, profiles=None):
    home = host_home(host)
    profiles = _resolve_planned_profiles(bundle, host, profiles)
    if not isinstance(bundle.get("enable_paseo_tools"), bool):
        raise ValueError("enable_paseo_tools must be boolean")
    if not isinstance(bundle.get("files"), dict):
        raise ValueError("Bundle requires a files object")
    custom_prompt_tpl = normalize_custom_prompt(bundle.get("append_system_prompt"))
    prompt_locale = normalize_prompt_locale(bundle.get("prompt_locale"))
    skill_targets = normalize_skill_targets(bundle.get("skill_targets"))
    digest_payload = {
        "profiles": profiles,
        "files": bundle["files"],
        "enable_paseo_tools": bundle["enable_paseo_tools"],
    }
    if custom_prompt_tpl is not None:
        digest_payload["append_system_prompt"] = custom_prompt_tpl
    if prompt_locale is not None:
        digest_payload["prompt_locale"] = prompt_locale
    if skill_targets:
        digest_payload["skill_targets"] = skill_targets
    digest = hashlib.sha256(json_bytes(digest_payload)).hexdigest()
    release = home / "shared-config/releases" / digest
    files = {}
    file_modes = {}
    for relative, content in bundle["files"].items():
        rel = PurePosixPath(relative)
        if (not rel.parts or rel.is_absolute() or ".." in rel.parts or "\\" in relative
                or ":" in relative or len(rel.parts) < 2
                or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}", rel.parts[0])
                or not isinstance(content, str)):
            raise ValueError("Skill path must stay inside a valid skill directory")
        path = release / "skills" / rel
        for parent in (path, *path.parents):
            if parent == home:
                break
            if parent.is_symlink():
                raise ValueError("Symlinks are not allowed in a skill release")
        if path.exists() and path.read_bytes() != content.encode("utf-8"):
            raise RuntimeError("Immutable skill release was modified; restore or investigate it")
        mode = skill_file_mode(relative)
        if not path.exists():
            files[path] = content.encode("utf-8")
            file_modes[path] = mode
        elif os.name != "nt" and is_executable_skill_script(relative) and not os.access(path, os.X_OK):
            files[path] = content.encode("utf-8")
            file_modes[path] = mode
    skill_mds = sorted(
        PurePosixPath(p).parts[0]
        for p in bundle["files"]
        if len(PurePosixPath(p).parts) == 2 and PurePosixPath(p).parts[1] == "SKILL.md"
    )
    if not skill_mds:
        raise ValueError("Bundle requires at least one <skill>/SKILL.md")
    skill_entries = [(name, release / "skills" / name / "SKILL.md") for name in skill_mds]
    rendered_custom_prompt = (
        render_custom_prompt(custom_prompt_tpl, release, skill_entries)
        if custom_prompt_tpl is not None
        else None
    )
    marker = home / "shared-config/installed.json"
    installed = read_json(marker) if marker.exists() else None
    prev_managed_raw = installed.get("managed_profile_ids") if isinstance(installed, dict) else None
    prev_managed = {
        pid for pid in (prev_managed_raw if isinstance(prev_managed_raw, list) else [])
        if isinstance(pid, str) and pid
    }
    prev_managed_targets = (
        installed.get("managed_skill_targets")
        if isinstance(installed, dict) and isinstance(installed.get("managed_skill_targets"), dict)
        else {}
    )
    desired_targets = {target: list(skill_mds) for target in skill_targets}
    current_ids = [p["id"] for p in profiles]
    removed_profile_ids = sorted(prev_managed - set(current_ids))
    current = load_config(home)
    merged = merge_config(
        current,
        profiles,
        None,
        bundle["enable_paseo_tools"],
        skill_entries,
        removed_profile_ids=removed_profile_ids,
        custom_prompt=rendered_custom_prompt,
        prompt_locale=prompt_locale,
    )
    entries = [{"path": path, "before": field_value(current, path), "after": field_value(merged, path)}
               for path in CONFIG_FIELDS if field_value(current, path) != field_value(merged, path)]
    record = {
        "version": 2,
        "digest": digest,
        "source_revision": bundle.get("source_revision"),
        "skill_path": str(skill_entries[0][1]),
        "managed_profile_ids": current_ids,
        "skills": skill_mds,
        **({"managed_skill_targets": desired_targets} if desired_targets else {}),
    }
    if record["source_revision"] is None and isinstance(installed, dict):
        if installed.get("digest") == digest:
            record["source_revision"] = installed.get("source_revision")
    needs_target_sync = check_skill_targets_need_sync(
        home, host, digest, desired_targets, prev_managed_targets
    )
    return {
        "home": home,
        "profiles": profiles,
        "removed_profile_ids": removed_profile_ids,
        "files": files,
        "file_modes": file_modes,
        "entries": entries,
        "record": record,
        "desired_targets": desired_targets,
        "prev_managed_targets": prev_managed_targets,
        "needs_target_sync": needs_target_sync,
    }


def check_reload_result(result, managed_paths=None):
    # Unknown successful response formats are rejected, rather than misreported as applied.
    if not isinstance(result, dict) or any(not isinstance(result.get(key), list) for key in (
        "appliedPaths", "restartRequiredPaths", "overrideControlledPaths"
    )):
        raise RuntimeError("Unrecognized Paseo reload response; check CLI compatibility")
    blocked = result["restartRequiredPaths"] + result["overrideControlledPaths"]
    if managed_paths is not None:
        # Reload reports daemon-wide pending changes, including unrelated plugins.
        # Parent and child paths still conflict with fields owned by this transaction.
        blocked = [path for path in blocked if any(
            path == managed or path.startswith(managed + ".") or managed.startswith(path + ".")
            for managed in managed_paths
        )]
    if blocked:
        raise RuntimeError("Reload requires a restart or has deployment overrides; no automatic restart")
    if result.get("success") is False or result.get("ok") is False:
        raise RuntimeError("Paseo rejected reload")
    return result


def reload_checked(cli, home, managed_paths=None):
    return check_reload_result(call_cli(cli, home, "reload"), managed_paths)


def get_cli(host):
    env_cli = os.environ.get("PASEO_CLI")
    cli = (
        host.get("paseo_cli")
        or (shutil.which(env_cli) if env_cli else None)
        or (env_cli if env_cli and Path(env_cli).is_file() else None)
        or shutil.which("paseo")
    )
    if not cli:
        raise RuntimeError("Paseo CLI not found; set paseo_cli for this Host")
    return cli


def installation_status(host):
    state = host_home(host) / "shared-config"
    pending = read_json(state / "pending.json") if (state / "pending.json").exists() else None
    installed = read_json(state / "installed.json") if (state / "installed.json").exists() else None
    return {"status": "recovery_required" if pending else "unchanged", "installed": installed,
            "pending_digest": pending["record"]["digest"] if pending else None}


def set_field(cli, home, path, value):
    if path not in CONFIG_FIELDS:
        raise ValueError("Journal contains an unmanaged field")
    if value["set"]:
        result = call_cli(cli, home, "daemon", "config", "set", path,
                          json.dumps(value["value"], ensure_ascii=False))
    else:
        result = call_cli(cli, home, "daemon", "config", "unset", path)
    check_reload_result(result, [path])


def _resolve_transaction_runtime(cli, home, pinned_host, pending, *, rolling_back=False, verified_runtime=None):
    if not rolling_back and verified_runtime is not None:
        return verified_runtime
    return check_runtime(cli, home, pinned_host, [] if rolling_back else pending["profiles"])


def resume_transaction(cli, home, host, rollback=False, *, verified_runtime=None):
    state_dir = home / "shared-config"
    pending_path = state_dir / "pending.json"
    if not pending_path.exists():
        return {"status": "unchanged"}
    pending = read_json(pending_path)
    if pending.get("version") != 2:
        raise ValueError("Unsupported pending journal version")
    pinned_host = {**host, "expected_server_id": pending["server_id"]}
    if host.get("expected_server_id") and host["expected_server_id"] != pending["server_id"]:
        raise RuntimeError("Pending transaction belongs to another server ID")
    rolling_back = rollback or pending.get("direction") == "rollback"
    runtime = _resolve_transaction_runtime(
        cli,
        home,
        pinned_host,
        pending,
        rolling_back=rolling_back,
        verified_runtime=verified_runtime,
    )
    entries = pending["entries"]
    for entry in entries:
        if entry["path"] not in CONFIG_FIELDS:
            raise ValueError("Journal contains an unmanaged field")
        current = field_value(load_config(home), entry["path"])
        if current not in (entry["before"], entry["after"]):
            raise RuntimeError(f"Config conflict at {entry['path']}; pending journal retained")
    if rolling_back and pending.get("direction") != "rollback":
        pending["direction"] = "rollback"
        atomic_write(pending_path, json_bytes(pending))
    desired = "before" if rolling_back else "after"
    for entry in reversed(entries) if rolling_back else entries:
        current = field_value(load_config(home), entry["path"])
        if current == entry[desired]:
            continue
        if current not in (entry["before"], entry["after"]):
            raise RuntimeError(f"Config conflict at {entry['path']}; pending journal retained")
        set_field(cli, home, entry["path"], entry[desired])
    reload_checked(cli, home, [entry["path"] for entry in entries])
    actual = load_config(home)
    if any(field_value(actual, e["path"]) != e[desired] for e in entries):
        raise RuntimeError("Config read-back verification failed; pending journal retained")
    if not rolling_back:
        effective = call_cli(cli, home, "daemon", "config", "get", "daemon.agentProfiles")
        profiles = {p["id"]: p for p in (effective.get("value") or [])}
        if any(profiles.get(p["id"]) != p for p in pending["profiles"]):
            raise RuntimeError("Profile read-back verification failed; pending journal retained")
        removed_ids = set(pending.get("removed_profile_ids") or ())
        if any(pid in profiles for pid in removed_ids):
            raise RuntimeError("Profile removal read-back verification failed; pending journal retained")
        for relative, expected in pending["skill_hashes"].items():
            path = home / "shared-config/releases" / pending["record"]["digest"] / "skills" / relative
            if not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest() != expected:
                raise RuntimeError("Skill release verification failed; pending journal retained")
    installed = pending["previous_installed"] if rolling_back else pending["record"]
    prev_targets = (
        pending["previous_installed"].get("managed_skill_targets")
        if isinstance(pending.get("previous_installed"), dict)
        and isinstance(pending["previous_installed"].get("managed_skill_targets"), dict)
        else {}
    )
    next_targets = (
        pending["record"].get("managed_skill_targets")
        if isinstance(pending.get("record"), dict)
        and isinstance(pending["record"].get("managed_skill_targets"), dict)
        else {}
    )
    if rolling_back:
        prev_digest = (
            pending["previous_installed"].get("digest")
            if isinstance(pending.get("previous_installed"), dict)
            else None
        )
        sync_skill_targets(home, host, prev_digest, prev_targets, next_targets)
    else:
        sync_skill_targets(home, host, pending["record"]["digest"], next_targets, prev_targets)
    marker = state_dir / "installed.json"
    if installed is None:
        marker.unlink(missing_ok=True)
    else:
        atomic_write(marker, json_bytes(installed))
    pending_path.unlink()
    return {"status": "rolled_back" if rolling_back else "recovered", "runtime": runtime,
            "digest": (installed.get("digest") if installed else None) if rolling_back else pending["record"]["digest"]}


def _validate_personal_agent_plugin_files(raw_files):
    if not isinstance(raw_files, dict) or not raw_files:
        return None
    cleaned = {}
    for relative, content in raw_files.items():
        if not isinstance(relative, str) or not isinstance(content, str) or "\0" in content:
            raise ValueError("Invalid personal_agent_plugin entry")
        rel = PurePosixPath(relative)
        is_root = len(rel.parts) == 1 and rel.parts[0] in ALLOWED_PLUGIN_ROOT_FILES
        is_sub = (
            len(rel.parts) == 2
            and rel.parts[0] in ALLOWED_PLUGIN_SUBDIRS
            and rel.parts[1].endswith((".ts", ".tsx"))
            and bool(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,95}", rel.parts[1]))
        )
        if (rel.is_absolute() or ".." in rel.parts or "\\" in relative or ":" in relative
                or not (is_root or is_sub)):
            raise ValueError(f"Disallowed personal_agent_plugin path: {relative}")
        cleaned[relative] = content
    if "paseo-plugin.json" not in cleaned:
        raise ValueError("personal_agent_plugin missing paseo-plugin.json")
    return cleaned, hashlib.sha256(json_bytes(cleaned)).hexdigest()


def _stage_personal_agent_plugin_release(home, plugin_files, plugin_digest):
    state_dir = home / "shared-config"
    releases_root = state_dir / "personal-agents-plugin-releases"
    if state_dir.is_symlink() or (releases_root.exists() and releases_root.is_symlink()):
        raise ValueError("Refusing symlink shared-config directory for personal agent plugin")
    version_dir = releases_root / plugin_digest
    for relative, content in plugin_files.items():
        target = version_dir / PurePosixPath(relative)
        for parent in (target, *target.parents):
            if parent == home:
                break
            if parent.is_symlink():
                raise ValueError("Refusing symlink inside personal agent plugin release")
        encoded = content.encode("utf-8")
        if target.exists():
            if target.read_bytes() != encoded:
                raise RuntimeError("Immutable personal agent plugin release was modified")
        else:
            atomic_write(target, encoded, mode=0o600)

    stable_dir = state_dir / "personal-agents-plugin"
    in_sync = skill_target_in_sync(stable_dir, version_dir, plugin_digest)
    if not in_sync:
        if os.name != "nt":
            tmp_link = state_dir / f".paseo-personal-plugin-link-{os.getpid()}"
            tmp_link.unlink(missing_ok=True)
            try:
                tmp_link.symlink_to(version_dir, target_is_directory=True)
                if stable_dir.is_dir() and not stable_dir.is_symlink():
                    shutil.rmtree(stable_dir)
                os.replace(tmp_link, stable_dir)
                in_sync = True
            except OSError:
                tmp_link.unlink(missing_ok=True)
        if not in_sync:
            tmp_dir = Path(tempfile.mkdtemp(prefix=".paseo-personal-plugin-copy-", dir=state_dir))
            try:
                shutil.copytree(version_dir, tmp_dir, dirs_exist_ok=True)
                (tmp_dir / MANAGED_COPY_MARKER).write_text(f"{plugin_digest}\n", encoding="utf-8")
                if stable_dir.is_symlink() or stable_dir.is_file():
                    stable_dir.unlink()
                elif stable_dir.is_dir():
                    shutil.rmtree(stable_dir)
                os.replace(tmp_dir, stable_dir)
            except Exception:
                shutil.rmtree(tmp_dir, ignore_errors=True)
                raise
        switched = True
    else:
        switched = False

    if releases_root.is_dir():
        for child in releases_root.iterdir():
            if child.name == plugin_digest:
                continue
            if child.is_symlink() or child.is_file():
                child.unlink()
            elif child.is_dir():
                shutil.rmtree(child, ignore_errors=True)
    return stable_dir, switched


def reconcile_personal_agent_plugin(cli, home, bundle):
    validated = _validate_personal_agent_plugin_files(
        bundle.get("personal_agent_plugin") if isinstance(bundle, dict) else None
    )
    if validated is None:
        return None
    current_cfg = load_config(home)
    if current_cfg.get("pluginsEnabled") is not True:
        return "skipped_plugins_disabled"
    raw_plugins = current_cfg.get("plugins") if isinstance(current_cfg.get("plugins"), dict) else {}
    hub_cfg = raw_plugins.get(HUB_PLUGIN_ID)
    if isinstance(hub_cfg, dict) and hub_cfg.get("enabled") is not False:
        if PERSONAL_AGENT_PLUGIN_ID in raw_plugins:
            call_cli(cli, home, "plugin", "remove", PERSONAL_AGENT_PLUGIN_ID)
            return "removed_on_hub"
        return "skipped_hub"

    plugin_files, plugin_digest = validated
    stable_dir, switched = _stage_personal_agent_plugin_release(home, plugin_files, plugin_digest)
    listed = call_cli(cli, home, "plugin", "ls")
    items = listed if isinstance(listed, list) else []
    entry = next(
        (it for it in items if isinstance(it, dict) and it.get("id") == PERSONAL_AGENT_PLUGIN_ID),
        None,
    )
    expected_paths = {os.path.abspath(str(stable_dir)), str(stable_dir.resolve())}
    if entry is None:
        call_cli(cli, home, "plugin", "install", str(stable_dir), "--id", PERSONAL_AGENT_PLUGIN_ID)
        return "installed"
    if entry.get("path") not in expected_paths:
        call_cli(cli, home, "plugin", "remove", PERSONAL_AGENT_PLUGIN_ID)
        call_cli(cli, home, "plugin", "install", str(stable_dir), "--id", PERSONAL_AGENT_PLUGIN_ID)
        return "reinstalled"
    if entry.get("enabled") is False:
        call_cli(cli, home, "plugin", "enable", PERSONAL_AGENT_PLUGIN_ID)
        call_cli(cli, home, "plugin", "reload", PERSONAL_AGENT_PLUGIN_ID)
        return "enabled"
    if switched or entry.get("status") != "running":
        call_cli(cli, home, "plugin", "reload", PERSONAL_AGENT_PLUGIN_ID)
        return "reloaded"
    return "unchanged"


def recover(host, rollback=False):
    home = host_home(host)
    cli = get_cli(host)
    with process_lock(home / "shared-config/apply.lock"):
        return resume_transaction(cli, home, host, rollback)


def install(bundle, host, apply=False):
    home = host_home(host)
    cli = get_cli(host)
    state = home / "shared-config"
    raw_overrides = host.get("profile_overrides")
    overridden_ids = set(raw_overrides) if isinstance(raw_overrides, dict) else set()
    optional_ids = _optional_preset_ids(bundle) - overridden_ids
    if not apply:
        if (state / "pending.json").exists():
            return installation_status(host)
        profiles = effective_profiles(bundle, host)
        runtime, supported = _check_runtime_and_filter(
            cli, home, host, profiles, optional_ids=optional_ids
        )
        plan = plan_install(bundle, host, profiles=supported)
        marker = state / "installed.json"
        previous = read_json(marker) if marker.exists() else None
        changed = bool(plan["files"] or plan["entries"] or plan["needs_target_sync"] or previous != plan["record"])
        return {"status": "preview" if changed else "unchanged", "runtime": runtime,
                "digest": plan["record"]["digest"], "source_revision": plan["record"]["source_revision"],
                "config_fields": [e["path"] for e in plan["entries"]],
                "files": [str(p) for p in plan["files"]]}
    with process_lock(state / "apply.lock"):
        recovery = None
        if (state / "pending.json").exists():
            recovery = resume_transaction(cli, home, host)
        profiles = effective_profiles(bundle, host)
        runtime, supported = _check_runtime_and_filter(
            cli, home, host, profiles, optional_ids=optional_ids
        )
        # Re-plan after slow provider checks so concurrent UI edits are preserved cleanly without wedging pending.json.
        plan = plan_install(bundle, host, profiles=supported)
        marker = state / "installed.json"
        previous = read_json(marker) if marker.exists() else None
        report = {"status": "applied", "runtime": runtime,
                  "digest": plan["record"]["digest"], "source_revision": plan["record"]["source_revision"],
                  "config_fields": [e["path"] for e in plan["entries"]],
                  "files": [str(p) for p in plan["files"]]}
        if not plan["files"] and not plan["entries"] and not plan["needs_target_sync"] and previous == plan["record"]:
            plugin_action = reconcile_personal_agent_plugin(cli, home, bundle)
            extra = {"personal_agent_plugin": plugin_action} if plugin_action else {}
            if recovery is not None:
                return {
                    **report,
                    **recovery,
                    **extra,
                    "status": "recovered",
                    **({"recovery": "rolled_back"} if recovery.get("status") == "rolled_back" else {}),
                }
            unchanged_plugin = plugin_action in (
                None,
                "unchanged",
                "skipped_hub",
                "skipped_plugins_disabled",
            )
            return {**report, **extra, "status": "unchanged" if unchanged_plugin else "applied"}
        for path, content in plan["files"].items():
            atomic_write(path, content, mode=plan["file_modes"].get(path))
        pending = {"version": 2, "direction": "apply", "server_id": runtime["serverId"],
                   "record": plan["record"], "previous_installed": previous,
                   "profiles": plan["profiles"], "removed_profile_ids": plan["removed_profile_ids"],
                   "entries": plan["entries"],
                   "skill_hashes": {p: hashlib.sha256(s.encode("utf-8")).hexdigest()
                                   for p, s in bundle["files"].items()}}
        atomic_write(state / "pending.json", json_bytes(pending))
        resume_transaction(cli, home, host, verified_runtime=runtime)
        plugin_action = reconcile_personal_agent_plugin(cli, home, bundle)
        if plugin_action:
            report["personal_agent_plugin"] = plugin_action
        return report


ROUTE_FILE = "paseo-engineering/role-routes.json"
ROUTE_ROLES = ("coordinator", "triage", "explorer", "redteam", "worker", "reviewer")


def route_candidate(profile):
    # Mirror the Hub's static model checks. Dispatch rechecks live device settings.
    if not isinstance(profile, dict):
        return False
    if "id" in profile:
        pid = profile["id"]
        if (not isinstance(pid, str)
                or not re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9._-]{0,127}", pid, re.ASCII)
                or pid in ("__proto__", "constructor", "prototype")):
            return False
    if profile.get("disabled", False) is not False:
        return False
    if profile.get("archivedAt") is not None or profile.get("archived", False) is not False:
        return False
    enabled = profile.get("enabled", True)
    if not (enabled is True or (isinstance(enabled, str) and enabled.lower() in ("enabled", "true"))):
        return False
    if profile.get("status", "available") != "available":
        return False
    source, model = profile.get("provider"), profile.get("model")
    if (not isinstance(source, str)
            or not re.fullmatch(r"[a-z0-9][a-z0-9._-]{0,63}", source, re.ASCII)
            or source in ("acp", "__proto__", "constructor", "prototype")):
        return False
    if (not isinstance(model, str) or not 1 <= len(model) <= 256 or model == "-"
            or model.startswith("/") or model.endswith("/") or "//" in model
            or any(ch.isspace() or ord(ch) < 32 or 0x7f <= ord(ch) <= 0x9f or ch == "\ufeff" for ch in model)):
        return False
    tail = model.rsplit("/", 1)[-1]
    return bool(re.split(r"[-:@\[]", tail, maxsplit=1)[0].strip("._"))


def ordered_routes(raw):
    if (not isinstance(raw, dict) or set(raw) != {"version", "roles"}
            or type(raw["version"]) is not int or raw["version"] != 1
            or not isinstance(raw["roles"], dict) or set(raw["roles"]) != set(ROUTE_ROLES)):
        raise ValueError("Invalid engineering role routes")
    roles = {name: raw["roles"][name] for name in ROUTE_ROLES}
    for role, ids in roles.items():
        if (not isinstance(ids, list) or not 1 <= len(ids) <= 50
                or not all(isinstance(pid, str) and re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9._-]{0,127}", pid)
                           for pid in ids) or len(set(ids)) != len(ids)):
            raise ValueError(f"Invalid candidate list for {role}")
    return {"version": 1, "roles": roles}


def compose_local_routes(bundle, files):
    # A Hub --bundle is already composed. A standalone checkout must preserve the same priority order.
    if ROUTE_FILE not in files:
        if "role_routes" in bundle:
            raise ValueError("No engineering role-routes.json in this checkout. Use the composed Hub bundle.")
        return
    defaults = ordered_routes(json.loads(files[ROUTE_FILE]))
    if "role_routes" in bundle:
        routes = ordered_routes(bundle.pop("role_routes"))
        files[ROUTE_FILE] = json.dumps(routes, ensure_ascii=False, indent=2) + "\n"
    else:
        routes = defaults
    profiles = {p["id"]: p for p in bundle["profiles"]}
    if len(profiles) != len(bundle["profiles"]):
        raise ValueError("Duplicate profile IDs")
    for role, ids in routes["roles"].items():
        for pid in ids:
            if pid not in profiles or not route_candidate(profiles[pid]):
                raise ValueError(f"Invalid candidate {pid} for {role}")


def load_bundle(root):
    bundle = read_json(root / "profiles.json")
    if bundle.get("version") != 1 or not isinstance(bundle.get("enable_paseo_tools"), bool):
        raise ValueError("Unsupported profiles.json version or missing enable_paseo_tools")
    disabled_skills_raw = bundle.pop("disabled_skills", None)
    if disabled_skills_raw is not None and (
        not isinstance(disabled_skills_raw, list) or not all(isinstance(s, str) for s in disabled_skills_raw)
    ):
        raise ValueError("Invalid disabled_skills in profiles.json")
    disabled_skills = set(disabled_skills_raw or ())
    if isinstance(bundle.get("profiles"), list):
        active_profiles = []
        for prof in bundle["profiles"]:
            if isinstance(prof, dict) and prof.get("enabled") is False:
                continue
            if isinstance(prof, dict):
                cleaned_prof = dict(prof)
                cleaned_prof.pop("notes", None)
                if cleaned_prof.get("enabled") is True:
                    cleaned_prof.pop("enabled", None)
                active_profiles.append(cleaned_prof)
            else:
                active_profiles.append(prof)
        bundle["profiles"] = active_profiles
    skills_root = root / "skills"
    if not skills_root.is_dir() or skills_root.is_symlink():
        raise ValueError("Missing skills directory")
    files = {}
    for dirpath, dirnames, filenames in os.walk(skills_root):
        dirnames[:] = sorted(
            d for d in dirnames
            if d not in IGNORED_SKILL_DIRS and not (Path(dirpath) == skills_root and d in disabled_skills)
        )
        filenames.sort()
        current = Path(dirpath)
        if current.is_symlink():
            raise ValueError("Symlinks are not allowed in skills")
        for d in list(dirnames):
            if (current / d).is_symlink():
                raise ValueError("Symlinks are not allowed in skills")
        for fname in filenames:
            if fname in IGNORED_SKILL_FILES or fname.endswith(IGNORED_SKILL_SUFFIXES):
                continue
            full = current / fname
            if full.is_symlink() or not full.is_file():
                raise ValueError("Symlinks are not allowed in skills")
            rel = full.relative_to(skills_root).as_posix()
            files[rel] = full.read_text(encoding="utf-8")
    compose_local_routes(bundle, files)
    bundle["files"] = files
    return bundle


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    action = parser.add_mutually_exclusive_group()
    action.add_argument("--apply", action="store_true", help="Write files and reload; default is preview only")
    action.add_argument("--dry-run", action="store_true", help="Explicit preview (the default)")
    action.add_argument("--status", action="store_true", help="Read installation status")
    action.add_argument("--recover", action="store_true", help="Resume an interrupted transaction")
    action.add_argument("--rollback", action="store_true", help="Roll back an interrupted transaction without overwriting conflicts")
    parser.add_argument("--host-config", type=Path, required=True, help="Local Host JSON path")
    parser.add_argument("--bundle", type=Path, help="Published configuration bundle")
    args = parser.parse_args()
    root = Path(__file__).resolve().parent
    host = read_json(args.host_config)
    if not host.get("expected_server_id"):
        raise ValueError("Local sync requires expected_server_id")
    if args.status:
        report = installation_status(host)
    elif args.recover or args.rollback:
        report = recover(host, args.rollback)
    else:
        report = install(read_json(args.bundle) if args.bundle else load_bundle(root), host, args.apply)
    print(json.dumps(report, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    try:
        sys.exit(main())
    except Exception as error:
        print(json.dumps({"status": "failed", "error": str(error)}, ensure_ascii=False))
        sys.exit(1)
