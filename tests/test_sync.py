import copy
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

REPO_ROOT = Path(__file__).resolve().parents[1]
if sys.path[:1] != [str(REPO_ROOT)]:
    if str(REPO_ROOT) in sys.path:
        sys.path.remove(str(REPO_ROOT))
    sys.path.insert(0, str(REPO_ROOT))

import sync


class SyncTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.home = self.root / "paseo"
        self.home.mkdir()
        self.skills = self.root / "skills"
        self.host = {"paseo_home": str(self.home), "skills_dir": str(self.skills),
                     "paseo_cli": "fake-paseo", "expected_server_id": "test-server"}
        self.current = {"version": 1, "daemon": {"listen": "127.0.0.1:6767",
                        "auth": {"password": "test-secret-do-not-print"},
                        "appendSystemPrompt": "Keep my existing instructions.",
                        "mcp": {"customSetting": "preserve"},
                        "agentProfiles": [{"id": "custom", "name": "My own reviewer"}]},
                        "agents": {"providers": {"codex": {"command": ["local-cli"]}}}}
        self.config = self.home / "config.json"
        self.config.write_bytes(sync.json_bytes(self.current))
        self.bundle = {"profiles": [{"id": "shared", "name": "执行", "provider": "codex",
                                      "model": "test-model", "thinkingOptionId": "high"}],
                       "enable_paseo_tools": True,
                       "files": {"paseo-auto-dev/SKILL.md": "new skill\n"}}
        self.reload_count = 0
        self.fail_first_reload = False
        self.fail_verification = False

    def fake_cli(self, cli, home, *args):
        if args == ("daemon", "status"):
            return {"connectedDaemon": "reachable", "home": str(self.home),
                    "serverId": "test-server", "daemonVersion": "0.16.1",
                    "providers": [{"provider": "codex", "available": True}]}
        if args == ("provider", "models", "codex"):
            return [{"id": "test-model", "thinkingOptionIds": ["high", "low"]}]
        if args == ("provider", "ls"):
            return [{"provider": "codex", "status": "available", "enabled": "Enabled"}]
        if args == ("reload",):
            self.reload_count += 1
            if self.fail_first_reload and self.reload_count == 1:
                raise RuntimeError("simulated validation failure")
            return {"appliedPaths": [], "restartRequiredPaths": [], "overrideControlledPaths": []}
        if args == ("daemon", "config", "get", "daemon.agentProfiles"):
            return {"value": [] if self.fail_verification else sync.read_json(self.config)["daemon"]["agentProfiles"]}
        if args[:3] in (("daemon", "config", "set"), ("daemon", "config", "unset")):
            current = sync.read_json(self.config)
            parts = args[3].split(".")
            target = current
            for part in parts[:-1]:
                target = target.setdefault(part, {})
            if args[2] == "set":
                target[parts[-1]] = json.loads(args[4])
            else:
                target.pop(parts[-1], None)
            self.config.write_bytes(sync.json_bytes(current))
            return {"action": "saved", "appliedPaths": [args[3]],
                    "restartRequiredPaths": [], "overrideControlledPaths": []}
        self.fail(f"Unexpected CLI invocation: {args}")

    def snapshot(self):
        return {p.relative_to(self.root).as_posix(): p.read_bytes()
                for p in self.root.rglob("*") if p.is_file() and p.name != "apply.lock"}

    def test_preview_does_not_write_or_expose_credentials(self):
        before = self.snapshot()
        with patch.object(sync, "call_cli", self.fake_cli):
            report = sync.install(self.bundle, self.host)
        self.assertEqual(report["status"], "preview")
        self.assertEqual(self.snapshot(), before)
        self.assertNotIn("test-secret", json.dumps(report))
        self.assertEqual(self.reload_count, 0)

    def test_partial_daemon_status_uses_provider_discovery(self):
        def partial_status(cli, home, *args):
            result = self.fake_cli(cli, home, *args)
            if args == ("daemon", "status"):
                result.pop("providers")
                result["note"] = "Status details unavailable (DAEMON_REQUEST_TIMEOUT)"
            return result

        with patch.object(sync, "call_cli", partial_status):
            report = sync.install(self.bundle, self.host, apply=True)
        self.assertEqual(report["status"], "applied")
        self.assertTrue((self.home / "shared-config/installed.json").is_file())

    def test_provider_discovery_failure_does_not_change_config(self):
        before = self.snapshot()

        def unavailable_provider(cli, home, *args):
            if args == ("provider", "ls"):
                return [{"provider": "codex", "status": "unavailable", "enabled": "Enabled"}]
            return self.fake_cli(cli, home, *args)

        with patch.object(sync, "call_cli", unavailable_provider):
            with self.assertRaisesRegex(RuntimeError, "Provider unavailable: codex"):
                sync.install(self.bundle, self.host, apply=True)
        self.assertEqual(self.snapshot(), before)

    def test_unrelated_plugin_restart_does_not_block_shared_profiles(self):
        def plugin_restart(cli, home, *args):
            result = self.fake_cli(cli, home, *args)
            if args == ("reload",) or args[:3] == ("daemon", "config", "set"):
                result["restartRequiredPaths"] = ["plugins.open-in-terminal.enabled"]
            return result

        with patch.object(sync, "call_cli", plugin_restart):
            report = sync.install(self.bundle, self.host, apply=True)
        self.assertEqual(report["status"], "applied")
        self.assertFalse((self.home / "shared-config/pending.json").exists())

    def test_parent_override_keeps_shared_transaction_pending(self):
        def parent_override(cli, home, *args):
            result = self.fake_cli(cli, home, *args)
            if args[:3] == ("daemon", "config", "set"):
                result["overrideControlledPaths"] = ["daemon"]
            return result

        with patch.object(sync, "call_cli", parent_override):
            with self.assertRaisesRegex(RuntimeError, "deployment overrides"):
                sync.install(self.bundle, self.host, apply=True)
        self.assertTrue((self.home / "shared-config/pending.json").exists())
        self.assertFalse((self.home / "shared-config/installed.json").exists())

    def test_apply_preserves_existing_settings_and_is_idempotent(self):
        with patch.object(sync, "call_cli", self.fake_cli):
            first = sync.install(self.bundle, self.host, apply=True)
            before = self.snapshot()
            second = sync.install(self.bundle, self.host, apply=True)
        self.assertEqual(first["status"], "applied")
        self.assertEqual(second["status"], "unchanged")
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(self.reload_count, 1)
        actual = sync.read_json(self.config)
        self.assertEqual(actual["agents"], self.current["agents"])
        self.assertEqual(actual["daemon"]["auth"], self.current["daemon"]["auth"])
        self.assertEqual(actual["daemon"]["listen"], self.current["daemon"]["listen"])
        self.assertEqual(actual["daemon"]["agentProfiles"][0], self.current["daemon"]["agentProfiles"][0])
        self.assertTrue(actual["daemon"]["mcp"]["injectIntoAgents"])
        self.assertEqual(actual["daemon"]["mcp"]["customSetting"], "preserve")
        self.assertEqual(actual["daemon"]["appendSystemPrompt"].count(sync.START), 1)

    def test_failed_reload_is_pending_and_retry_completes_without_overwriting_old_skill(self):
        skill = self.skills / "paseo-auto-dev/SKILL.md"
        skill.parent.mkdir(parents=True)
        skill.write_bytes(b"old skill")
        old_config = self.config.read_bytes()
        self.fail_first_reload = True
        with patch.object(sync, "call_cli", self.fake_cli), self.assertRaisesRegex(RuntimeError, "validation failure"):
            sync.install(self.bundle, self.host, apply=True)
        self.assertNotEqual(self.config.read_bytes(), old_config)
        self.assertEqual(skill.read_bytes(), b"old skill")
        self.assertFalse((self.home / "shared-config/installed.json").exists())
        self.assertTrue((self.home / "shared-config/pending.json").exists())
        with patch.object(sync, "call_cli", self.fake_cli):
            result = sync.install(self.bundle, self.host, apply=True)
        self.assertEqual(result["status"], "recovered")
        self.assertFalse((self.home / "shared-config/pending.json").exists())
        self.assertEqual(self.reload_count, 2)

    def test_explicit_rollback_restores_fields_after_failed_verification(self):
        before = self.config.read_bytes()
        self.fail_verification = True
        with patch.object(sync, "call_cli", self.fake_cli), self.assertRaisesRegex(RuntimeError, "verification failed"):
            sync.install(self.bundle, self.host, apply=True)
        current = sync.read_json(self.config)
        current["user-added-after-failure"] = "keep"
        self.config.write_bytes(sync.json_bytes(current))
        with patch.object(sync, "call_cli", self.fake_cli):
            result = sync.recover(self.host, rollback=True)
        expected = json.loads(before)
        expected["user-added-after-failure"] = "keep"
        self.assertEqual(sync.read_json(self.config), expected)
        self.assertEqual(result["status"], "rolled_back")
        self.assertFalse((self.home / "shared-config/installed.json").exists())

    def test_missing_model_prevents_all_writes(self):
        before = self.snapshot()
        self.bundle["profiles"][0]["model"] = "not-installed"
        with patch.object(sync, "call_cli", self.fake_cli), self.assertRaisesRegex(RuntimeError, "Model unavailable"):
            sync.install(self.bundle, self.host, apply=True)
        self.assertEqual(self.snapshot(), before)

    def test_wrong_host_prevents_all_writes(self):
        before = self.snapshot()
        self.host["expected_server_id"] = "another-machine"
        with patch.object(sync, "call_cli", self.fake_cli), self.assertRaisesRegex(RuntimeError, "server ID"):
            sync.install(self.bundle, self.host, apply=True)
        self.assertEqual(self.snapshot(), before)

    def test_unknown_override_is_rejected(self):
        self.host["profile_overrides"] = {"typo": {"model": "test-model"}}
        with self.assertRaisesRegex(ValueError, "unknown profile"):
            sync.effective_profiles(self.bundle, self.host)

    def test_override_changes_only_requested_profile_values(self):
        original = copy.deepcopy(self.bundle)
        self.host["profile_overrides"] = {"shared": {"thinkingOptionId": "low"}}
        profiles = sync.effective_profiles(self.bundle, self.host)
        self.assertEqual(profiles[0]["thinkingOptionId"], "low")
        self.assertEqual(profiles[0]["model"], "test-model")
        self.assertEqual(self.bundle, original)

    def test_managed_prompt_moves_to_new_machine_path(self):
        first = sync.merge_prompt("Unrelated rule", Path("old/skills/SKILL.md"))
        second = sync.merge_prompt(first, Path("new/skills/SKILL.md"))
        self.assertIn("Unrelated rule", second)
        self.assertNotIn("old/skills", second)
        self.assertEqual(second.count(sync.START), 1)

    def test_skill_path_cannot_escape(self):
        self.bundle["files"] = {"paseo-auto-dev/../../outside": "bad"}
        with self.assertRaisesRegex(ValueError, "Skill path"):
            sync.plan_install(self.bundle, self.host)

    def test_disabled_tool_sync_preserves_existing_mcp(self):
        merged = sync.merge_config(self.current, self.bundle["profiles"], Path("skill"), False)
        self.assertEqual(merged["daemon"]["mcp"], self.current["daemon"]["mcp"])

    def test_unrelated_configuration_changed_during_checks_is_preserved(self):
        original = self.fake_cli
        changed = sync.json_bytes({**self.current, "new-user-setting": "keep"})

        def concurrent(cli, home, *args):
            if args == ("provider", "models", "codex"):
                self.config.write_bytes(changed)
            return original(cli, home, *args)

        with patch.object(sync, "call_cli", concurrent):
            sync.install(self.bundle, self.host, apply=True)
        self.assertEqual(sync.read_json(self.config)["new-user-setting"], "keep")

    def test_reload_rejects_restart_and_unknown_response(self):
        for result in ({}, {"appliedPaths": [], "restartRequiredPaths": ["daemon.listen"], "overrideControlledPaths": []}):
            with self.subTest(result=result), patch.object(sync, "call_cli", return_value=result), self.assertRaises(RuntimeError):
                sync.reload_checked("fake", self.home)

    def test_cli_selection_is_required(self):
        result = subprocess.run([sys.executable, str(Path(sync.__file__)), "--dry-run"], capture_output=True)
        self.assertNotEqual(result.returncode, 0)

    def test_process_death_before_reload_is_recovered_on_next_apply(self):
        payload = self.root / "payload.json"
        payload.write_bytes(sync.json_bytes({"bundle": self.bundle, "host": self.host}))
        worker = r'''
import json, os, sys
from pathlib import Path
import sync
p = sync.read_json(sys.argv[1])
home = Path(p["host"]["paseo_home"])
def cli(executable, target, *args):
    if args == ("daemon", "status"):
        return {"connectedDaemon": "reachable", "home": str(home), "serverId": "test-server",
                "providers": [{"provider": "codex", "available": True}]}
    if args == ("provider", "models", "codex"):
        return [{"id": "test-model", "thinkingOptionIds": ["high", "low"]}]
    if args == ("provider", "ls"):
        return [{"provider": "codex", "status": "available", "enabled": "Enabled"}]
    if args[:3] == ("daemon", "config", "set"):
        config = sync.read_json(home / "config.json")
        target = config
        parts = args[3].split(".")
        for part in parts[:-1]: target = target.setdefault(part, {})
        target[parts[-1]] = json.loads(args[4])
        (home / "config.json").write_bytes(sync.json_bytes(config))
        return {"appliedPaths": [], "restartRequiredPaths": [], "overrideControlledPaths": []}
    if args == ("reload",): os._exit(23)
    raise AssertionError(args)
sync.call_cli = cli
sync.install(**p, apply=True)
'''
        result = subprocess.run([sys.executable, "-c", worker, str(payload)],
                                cwd=Path(sync.__file__).parent, capture_output=True)
        self.assertEqual(result.returncode, 23, result.stderr.decode())
        with patch.object(sync, "call_cli", self.fake_cli):
            recovered = sync.install(self.bundle, self.host, apply=True)
        self.assertGreater(self.reload_count, 0, "matching files do not prove reload completed")
        self.assertIn(recovered["status"], ("applied", "recovered"))
        self.bundle["profiles"][0]["name"] = "Next release"
        with patch.object(sync, "call_cli", self.fake_cli):
            self.assertEqual(sync.install(self.bundle, self.host, apply=True)["status"], "applied")

    def test_unrelated_ui_edit_after_journal_is_preserved(self):
        original_write = sync.atomic_write
        injected = []

        def write(path, content, mode=None):
            original_write(path, content, mode)
            if path.name in ("manifest.json", "pending.json") and not injected:
                current = sync.read_json(self.config)
                current["new-user-setting"] = "keep"
                self.config.write_bytes(sync.json_bytes(current))
                injected.append(True)

        with patch.object(sync, "atomic_write", write), patch.object(sync, "call_cli", self.fake_cli):
            result = sync.install(self.bundle, self.host, apply=True)
        self.assertTrue(injected)
        self.assertEqual(result["status"], "applied")
        self.assertEqual(sync.read_json(self.config).get("new-user-setting"), "keep")

    def test_same_field_conflict_prevents_recovery_and_rollback(self):
        self.fail_first_reload = True
        with patch.object(sync, "call_cli", self.fake_cli), self.assertRaises(RuntimeError):
            sync.install(self.bundle, self.host, apply=True)
        changed = sync.read_json(self.config)
        changed["daemon"]["appendSystemPrompt"] = "User edited this field after failure"
        self.config.write_bytes(sync.json_bytes(changed))
        for rollback in (False, True):
            with patch.object(sync, "call_cli", self.fake_cli), self.assertRaisesRegex(RuntimeError, "conflict"):
                sync.recover(self.host, rollback=rollback)
            self.assertEqual(sync.read_json(self.config), changed)
        self.assertEqual(sync.install(self.bundle, self.host)["status"], "recovery_required")

    def test_os_lock_rejects_second_process_without_deleting_lock_file(self):
        lock = self.home / "shared-config/apply.lock"
        with sync.process_lock(lock):
            result = subprocess.run([sys.executable, "-c",
                                     "import sync,sys; from pathlib import Path; "
                                     "sync.process_lock(Path(sys.argv[1])).__enter__()", str(lock)],
                                    cwd=Path(sync.__file__).parent, capture_output=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(b"Another configuration update", result.stderr)
        with sync.process_lock(lock):
            self.assertTrue(lock.exists())

    def test_death_after_installed_marker_replays_pending_before_unchanged(self):
        write = sync.atomic_write

        def interrupt(path, content, mode=None):
            write(path, content, mode)
            if path.name == "installed.json":
                raise SystemExit("crash after durable marker")

        with patch.object(sync, "call_cli", self.fake_cli), patch.object(sync, "atomic_write", interrupt):
            with self.assertRaises(SystemExit):
                sync.install(self.bundle, self.host, apply=True)
        self.assertTrue((self.home / "shared-config/pending.json").exists())
        with patch.object(sync, "call_cli", self.fake_cli):
            self.assertEqual(sync.install(self.bundle, self.host, apply=True)["status"], "recovered")
        self.assertEqual(self.reload_count, 2)

    def test_skill_update_keeps_previous_version_readable(self):
        with patch.object(sync, "call_cli", self.fake_cli):
            sync.install(self.bundle, self.host, apply=True)
            first = sync.installation_status(self.host)["installed"]
            self.bundle["files"]["paseo-auto-dev/SKILL.md"] = "version two"
            sync.install(self.bundle, self.host, apply=True)
            second = sync.installation_status(self.host)["installed"]
        self.assertNotEqual(first["skill_path"], second["skill_path"])
        self.assertEqual(Path(first["skill_path"]).read_text(), "new skill\n")
        self.assertEqual(Path(second["skill_path"]).read_text(), "version two")

    def test_digest_is_identical_when_json_keys_are_reordered(self):
        reordered = json.loads(json.dumps(self.bundle, sort_keys=True))
        original = sync.plan_install(self.bundle, self.host)
        rendered = sync.plan_install(reordered, self.host)
        self.assertEqual(original["record"]["digest"], rendered["record"]["digest"])

    def test_manual_preview_preserves_known_revision_for_identical_content(self):
        self.bundle["source_revision"] = "a" * 40
        with patch.object(sync, "call_cli", self.fake_cli):
            sync.install(self.bundle, self.host, apply=True)
            self.bundle.pop("source_revision")
            result = sync.install(self.bundle, self.host)
        self.assertEqual(result["status"], "unchanged")
        self.assertEqual(result["source_revision"], "a" * 40)

    def test_rollback_reports_restored_previous_digest(self):
        with patch.object(sync, "call_cli", self.fake_cli):
            first = sync.install(self.bundle, self.host, apply=True)
        self.bundle["profiles"][0]["name"] = "Broken next release"
        self.reload_count = 0
        self.fail_first_reload = True
        with patch.object(sync, "call_cli", self.fake_cli), self.assertRaises(RuntimeError):
            sync.install(self.bundle, self.host, apply=True)
        with patch.object(sync, "call_cli", self.fake_cli):
            rolled = sync.recover(self.host, rollback=True)
        self.assertEqual(rolled["status"], "rolled_back")
        self.assertEqual(rolled["digest"], first["digest"])

    def test_multi_skill_bundle_and_load_bundle_install_all_skills(self):
        repo = self.root / "multi-repo"
        (repo / "skills/paseo-auto-dev/references").mkdir(parents=True)
        (repo / "skills/code-review/references").mkdir(parents=True)
        (repo / "profiles.json").write_bytes(sync.json_bytes({
            "version": 1,
            "enable_paseo_tools": True,
            "profiles": self.bundle["profiles"],
        }))
        (repo / "skills/paseo-auto-dev/SKILL.md").write_text("primary skill\n", encoding="utf-8")
        (repo / "skills/paseo-auto-dev/references/guide.md").write_text("primary guide\n", encoding="utf-8")
        (repo / "skills/code-review/SKILL.md").write_text("review skill\n", encoding="utf-8")
        (repo / "skills/code-review/references/checklist.md").write_text("review checklist\n", encoding="utf-8")

        loaded = sync.load_bundle(repo)
        self.assertEqual(
            sorted(loaded["files"].keys()),
            [
                "code-review/SKILL.md",
                "code-review/references/checklist.md",
                "paseo-auto-dev/SKILL.md",
                "paseo-auto-dev/references/guide.md",
            ],
        )
        with patch.object(sync, "call_cli", self.fake_cli):
            result = sync.install(loaded, self.host, apply=True)
        self.assertEqual(result["status"], "applied")
        installed = sync.installation_status(self.host)["installed"]
        self.assertEqual(installed["skills"], ["code-review", "paseo-auto-dev"])
        release_dir = Path(installed["skill_path"]).parent.parent
        self.assertEqual((release_dir / "code-review/SKILL.md").read_text(encoding="utf-8"), "review skill\n")
        self.assertEqual(
            (release_dir / "code-review/references/checklist.md").read_text(encoding="utf-8"),
            "review checklist\n",
        )
        prompt = sync.read_json(self.config)["daemon"]["appendSystemPrompt"]
        self.assertIn("paseo-auto-dev/SKILL.md", prompt)
        self.assertIn("可用共享技能", prompt)
        self.assertIn("code-review/SKILL.md", prompt)
        self.assertNotIn("用户明确要求用 Paseo 多 Agent 自动开发", prompt)

        # Invalid skill directory names (leading dot or traversal) must be rejected.
        bad_bundle = {**loaded, "files": {".hidden/SKILL.md": "bad"}}
        with self.assertRaisesRegex(ValueError, "Skill path"):
            sync.plan_install(bad_bundle, self.host)

    def test_null_config_and_override_fields_succeed_cleanly(self):
        def null_safe_cli(cli, home, *args):
            if args[:3] == ("daemon", "config", "set"):
                current = sync.read_json(self.config)
                parts = args[3].split(".")
                target = current
                for part in parts[:-1]:
                    if not isinstance(target.get(part), dict):
                        target[part] = {}
                    target = target[part]
                target[parts[-1]] = json.loads(args[4])
                self.config.write_bytes(sync.json_bytes(current))
                return {"action": "saved", "appliedPaths": [args[3]],
                        "restartRequiredPaths": [], "overrideControlledPaths": []}
            return self.fake_cli(cli, home, *args)

        # Case 1: daemon is explicit JSON null, profile_overrides is explicit JSON null
        null_daemon_cfg = {"version": 1, "daemon": None}
        self.config.write_bytes(sync.json_bytes(null_daemon_cfg))
        host_null_ov = {**self.host, "profile_overrides": None}
        merged_null_daemon = sync.merge_config(
            null_daemon_cfg, self.bundle["profiles"], Path("skills/paseo-auto-dev/SKILL.md"), True
        )
        self.assertEqual(len(merged_null_daemon["daemon"]["agentProfiles"]), 1)
        self.assertTrue(merged_null_daemon["daemon"]["mcp"]["enabled"])
        with patch.object(sync, "call_cli", null_safe_cli):
            res1 = sync.install(self.bundle, host_null_ov, apply=True)
        self.assertEqual(res1["status"], "applied")

        # Case 2: daemon sub-fields (agentProfiles, appendSystemPrompt, mcp) and per-profile override are explicit null
        null_fields_cfg = {
            "version": 1,
            "daemon": {
                "agentProfiles": None,
                "appendSystemPrompt": None,
                "mcp": None,
            },
        }
        self.config.write_bytes(sync.json_bytes(null_fields_cfg))
        (self.home / "shared-config/installed.json").unlink(missing_ok=True)
        host_null_role_ov = {**self.host, "profile_overrides": {"shared": None}}
        merged_null_fields = sync.merge_config(
            null_fields_cfg, self.bundle["profiles"], Path("skills/paseo-auto-dev/SKILL.md"), True
        )
        self.assertEqual(len(merged_null_fields["daemon"]["agentProfiles"]), 1)
        self.assertIn(sync.START, merged_null_fields["daemon"]["appendSystemPrompt"])
        self.assertTrue(merged_null_fields["daemon"]["mcp"]["injectIntoAgents"])
        with patch.object(sync, "call_cli", null_safe_cli):
            res2 = sync.install(self.bundle, host_null_role_ov, apply=True)
        self.assertEqual(res2["status"], "applied")
        actual = sync.read_json(self.config)
        self.assertEqual(actual["daemon"]["agentProfiles"][0]["id"], "shared")
        self.assertTrue(actual["daemon"]["mcp"]["enabled"])
        self.assertTrue(actual["daemon"]["mcp"]["injectIntoAgents"])

    def test_interrupted_rollback_recovered_during_install_returns_recovered(self):
        # 1. Install v1 cleanly
        bundle_v1 = copy.deepcopy(self.bundle)
        with patch.object(sync, "call_cli", self.fake_cli):
            first = sync.install(bundle_v1, self.host, apply=True)
        self.assertEqual(first["status"], "applied")

        # 2. Start installing v2 and fail reload -> leaves pending.json (direction="apply")
        bundle_v2 = copy.deepcopy(self.bundle)
        bundle_v2["profiles"][0]["name"] = "Version 2"
        self.reload_count = 0
        self.fail_first_reload = True
        with patch.object(sync, "call_cli", self.fake_cli), self.assertRaisesRegex(RuntimeError, "validation failure"):
            sync.install(bundle_v2, self.host, apply=True)
        pending_path = self.home / "shared-config/pending.json"
        self.assertTrue(pending_path.exists())
        self.assertEqual(sync.read_json(pending_path)["direction"], "apply")

        # 3. Start explicit --rollback and interrupt its reload -> pending.json now has direction="rollback"
        self.reload_count = 0
        self.fail_first_reload = True
        with patch.object(sync, "call_cli", self.fake_cli), self.assertRaisesRegex(RuntimeError, "validation failure"):
            sync.recover(self.host, rollback=True)
        self.assertTrue(pending_path.exists())
        self.assertEqual(sync.read_json(pending_path)["direction"], "rollback")

        # 4. Subsequent install(bundle_v1, apply=True) finishes the interrupted rollback and MUST return status=="recovered"
        self.fail_first_reload = False
        with patch.object(sync, "call_cli", self.fake_cli):
            res = sync.install(bundle_v1, self.host, apply=True)
        self.assertEqual(res["status"], "recovered")
        self.assertEqual(res.get("recovery"), "rolled_back")
        self.assertEqual(res["digest"], first["digest"])
        self.assertFalse(pending_path.exists())
        self.assertEqual(sync.installation_status(self.host)["installed"]["digest"], first["digest"])
        # Verify status is within the accepted --apply status set
        self.assertIn(res["status"], {"applied", "recovered", "unchanged"})

    def test_concurrent_managed_field_edit_during_check_runtime_is_preserved_without_wedging_pending(self):
        original = self.fake_cli
        mutated = []

        def concurrent_ui_edit(cli, home, *args):
            if args == ("provider", "models", "codex") and not mutated:
                cfg = sync.read_json(self.config)
                cfg["daemon"]["agentProfiles"].append({"id": "user-added-mid-check", "name": "My UI Role"})
                cfg["daemon"]["appendSystemPrompt"] = "User updated instructions during slow check."
                self.config.write_bytes(sync.json_bytes(cfg))
                mutated.append(True)
            return original(cli, home, *args)

        with patch.object(sync, "call_cli", concurrent_ui_edit):
            res = sync.install(self.bundle, self.host, apply=True)
        self.assertTrue(mutated)
        self.assertEqual(res["status"], "applied")
        self.assertFalse((self.home / "shared-config/pending.json").exists())
        final_cfg = sync.read_json(self.config)
        ids = [p["id"] for p in final_cfg["daemon"]["agentProfiles"]]
        self.assertIn("user-added-mid-check", ids)
        self.assertIn("shared", ids)
        self.assertIn("User updated instructions during slow check.", final_cfg["daemon"]["appendSystemPrompt"])

    def test_deleting_managed_role_removes_it_preserves_custom_verifies_readback_and_supports_rollback(self):
        bundle_two = copy.deepcopy(self.bundle)
        bundle_two["profiles"].append({
            "id": "shared_extra",
            "name": "审查",
            "provider": "codex",
            "model": "test-model",
            "thinkingOptionId": "low",
        })
        with patch.object(sync, "call_cli", self.fake_cli):
            first = sync.install(bundle_two, self.host, apply=True)
        self.assertEqual(first["status"], "applied")
        installed_v1 = sync.installation_status(self.host)["installed"]
        self.assertEqual(installed_v1["managed_profile_ids"], ["shared", "shared_extra"])
        self.assertEqual(
            [p["id"] for p in sync.read_json(self.config)["daemon"]["agentProfiles"]],
            ["custom", "shared", "shared_extra"],
        )

        # Delete shared_extra from bundle, simulate daemon read-back still returning lingering shared_extra
        bundle_one = copy.deepcopy(self.bundle)

        def lingering_readback_cli(cli, home, *args):
            res = self.fake_cli(cli, home, *args)
            if args == ("daemon", "config", "get", "daemon.agentProfiles"):
                return {
                    "value": [
                        *res["value"],
                        {"id": "shared_extra", "name": "审查", "provider": "codex", "model": "test-model"},
                    ]
                }
            return res

        with patch.object(sync, "call_cli", lingering_readback_cli), \
             self.assertRaisesRegex(RuntimeError, "Profile removal read-back verification failed"):
            sync.install(bundle_one, self.host, apply=True)
        pending_path = self.home / "shared-config/pending.json"
        self.assertTrue(pending_path.exists())
        self.assertEqual(sync.read_json(pending_path)["removed_profile_ids"], ["shared_extra"])

        # Explicit --rollback must restore deleted shared_extra AND previous installed.json while preserving custom
        with patch.object(sync, "call_cli", self.fake_cli):
            rolled = sync.recover(self.host, rollback=True)
        self.assertEqual(rolled["status"], "rolled_back")
        self.assertEqual(rolled["digest"], first["digest"])
        self.assertFalse(pending_path.exists())
        self.assertEqual(
            [p["id"] for p in sync.read_json(self.config)["daemon"]["agentProfiles"]],
            ["custom", "shared", "shared_extra"],
        )
        self.assertEqual(
            sync.installation_status(self.host)["installed"]["managed_profile_ids"],
            ["shared", "shared_extra"],
        )

        # Normal apply deletes shared_extra, preserves custom + shared, updates managed_profile_ids, and is idempotent
        with patch.object(sync, "call_cli", self.fake_cli):
            deleted = sync.install(bundle_one, self.host, apply=True)
            noop = sync.install(bundle_one, self.host, apply=True)
        self.assertEqual(deleted["status"], "applied")
        self.assertEqual(noop["status"], "unchanged")
        self.assertEqual(
            [p["id"] for p in sync.read_json(self.config)["daemon"]["agentProfiles"]],
            ["custom", "shared"],
        )
        self.assertEqual(sync.installation_status(self.host)["installed"]["managed_profile_ids"], ["shared"])

    def test_legacy_installed_json_without_managed_profile_ids_upgrades_safely_then_tracks_future_deletions(self):
        bundle_two = copy.deepcopy(self.bundle)
        bundle_two["profiles"].append({
            "id": "shared_extra",
            "name": "审查",
            "provider": "codex",
            "model": "test-model",
            "thinkingOptionId": "low",
        })
        # Seed existing config with local custom + unknown legacy profile + both shared profiles
        cfg = sync.read_json(self.config)
        cfg["daemon"]["agentProfiles"].append({"id": "legacy_unknown", "name": "Keep unknown"})
        self.config.write_bytes(sync.json_bytes(cfg))

        # Apply once, then strip managed_profile_ids from installed.json to simulate pre-upgrade host
        with patch.object(sync, "call_cli", self.fake_cli):
            sync.install(bundle_two, self.host, apply=True)
        marker = self.home / "shared-config/installed.json"
        legacy_marker = sync.read_json(marker)
        legacy_marker.pop("managed_profile_ids", None)
        marker.write_bytes(sync.json_bytes(legacy_marker))

        # Upgrade install with bundle_two must keep legacy_unknown & custom, and write managed_profile_ids
        with patch.object(sync, "call_cli", self.fake_cli):
            upgraded = sync.install(bundle_two, self.host, apply=True)
        self.assertEqual(upgraded["status"], "applied")
        self.assertEqual(
            sync.read_json(marker)["managed_profile_ids"],
            ["shared", "shared_extra"],
        )
        self.assertEqual(
            [p["id"] for p in sync.read_json(self.config)["daemon"]["agentProfiles"]],
            ["custom", "legacy_unknown", "shared", "shared_extra"],
        )

        # Future deletion of shared_extra removes ONLY shared_extra, keeping custom and legacy_unknown intact
        with patch.object(sync, "call_cli", self.fake_cli):
            deleted = sync.install(self.bundle, self.host, apply=True)
        self.assertEqual(deleted["status"], "applied")
        self.assertEqual(
            [p["id"] for p in sync.read_json(self.config)["daemon"]["agentProfiles"]],
            ["custom", "legacy_unknown", "shared"],
        )
        self.assertEqual(sync.read_json(marker)["managed_profile_ids"], ["shared"])

    def test_get_cli_falls_back_to_paseo_cli_env_var(self):
        fake_cli = self.root / "custom-bin" / "paseo.cmd"
        fake_cli.parent.mkdir(parents=True, exist_ok=True)
        fake_cli.write_text("@echo off\n", encoding="utf-8")
        with patch.dict(os.environ, {"PASEO_CLI": str(fake_cli)}, clear=False), patch.object(
            sync.shutil, "which", return_value=None
        ):
            self.assertEqual(sync.get_cli({}), str(fake_cli))

    def test_cross_provider_override_clears_feature_values_and_validates_multivendor_runtime(self):
        bundle = copy.deepcopy(self.bundle)
        bundle["profiles"][0]["modeId"] = "auto-review"
        bundle["profiles"][0]["featureValues"] = {"codexOnlyFlag": True}
        host = copy.deepcopy(self.host)
        host["profile_overrides"] = {
            "shared": {
                "provider": "antigravity",
                "model": "claude-opus-5-5-high",
                "thinkingOptionId": None,
                "modeId": "full-access",
            }
        }
        profiles = sync.effective_profiles(bundle, host)
        self.assertEqual(profiles[0]["provider"], "antigravity")
        self.assertEqual(profiles[0]["model"], "claude-opus-5-5-high")
        self.assertEqual(profiles[0]["modeId"], "full-access")
        self.assertNotIn("thinkingOptionId", profiles[0])
        self.assertNotIn("featureValues", profiles[0])

        def multivendor_cli(cli, home, *args):
            if args == ("provider", "ls"):
                return [
                    {"provider": "codex", "status": "available", "enabled": "Enabled"},
                    {"provider": "antigravity", "status": "loading", "enabled": "Enabled"},
                    {"provider": "omp", "status": "available", "enabled": "Disabled"},
                ]
            if args == ("provider", "models", "antigravity"):
                return [{"id": "claude-opus-5-5-high", "thinkingOptionIds": []}]
            return self.fake_cli(cli, home, *args)

        with patch.object(sync, "call_cli", multivendor_cli):
            report = sync.install(bundle, host, apply=True)
        self.assertEqual(report["status"], "applied")
        installed_profile = [
            p for p in sync.read_json(self.config)["daemon"]["agentProfiles"] if p["id"] == "shared"
        ][0]
        self.assertEqual(installed_profile["provider"], "antigravity")
        self.assertEqual(installed_profile["model"], "claude-opus-5-5-high")
        self.assertEqual(installed_profile["modeId"], "full-access")
        self.assertNotIn("thinkingOptionId", installed_profile)
        self.assertNotIn("featureValues", installed_profile)

        # Disabled provider must be rejected even if status says available
        disabled_host = copy.deepcopy(self.host)
        disabled_host["profile_overrides"] = {
            "shared": {"provider": "omp", "model": "omp-1", "thinkingOptionId": None}
        }
        with patch.object(sync, "call_cli", multivendor_cli), self.assertRaisesRegex(
            RuntimeError, "Provider unavailable: omp"
        ):
            sync.install(bundle, disabled_host, apply=True)

    def test_custom_append_system_prompt_expands_placeholders_and_lists_remaining_skills(self):
        bundle = {
            "version": 1,
            "enable_paseo_tools": True,
            "append_system_prompt": "处理任务先读取 {{SKILL_PATH:paseo-engineering}}：主会话专职协调。目录={{SKILLS_DIR}}",
            "profiles": self.bundle["profiles"],
            "files": {
                "paseo-engineering/SKILL.md": "# Paseo Engineering\n",
                "repo-hardening/SKILL.md": "# Repo Hardening\n",
                "release-engineering/SKILL.md": "# Release Engineering\n",
            },
        }
        with patch.object(sync, "call_cli", self.fake_cli):
            report = sync.install(bundle, self.host, apply=True)
        self.assertEqual(report["status"], "applied")
        prompt = sync.read_json(self.config)["daemon"]["appendSystemPrompt"]
        self.assertIn("处理任务先读取 ", prompt)
        self.assertIn("/skills/paseo-engineering/SKILL.md：主会话专职协调。", prompt)
        self.assertIn("目录=", prompt)
        self.assertIn("其他可用共享技能", prompt)
        self.assertIn("repo-hardening/SKILL.md", prompt)
        self.assertIn("release-engineering/SKILL.md", prompt)
        self.assertNotIn("{{SKILL_PATH", prompt)
        self.assertNotIn("{{SKILLS_DIR}}", prompt)

        # Reject unknown skill placeholder and embedded markers
        bad_skill_bundle = {**bundle, "append_system_prompt": "Read {{SKILL_PATH:missing-skill}}"}
        with self.assertRaisesRegex(ValueError, "Unknown skill"):
            sync.plan_install(bad_skill_bundle, self.host)
        bad_marker_bundle = {**bundle, "append_system_prompt": f"bad {sync.START} marker"}
        with self.assertRaisesRegex(ValueError, "markers"):
            sync.plan_install(bad_marker_bundle, self.host)

    def test_skill_targets_sync_preserves_local_skills_prunes_removed_and_rolls_back(self):
        fake_user_home = self.root / "user-home"
        fake_user_home.mkdir()
        host = {**self.host, "user_home": str(fake_user_home)}

        # Seed a user-created local skill in codex that must NEVER be touched
        user_codex_skill = fake_user_home / ".codex/skills/my-local-skill"
        user_codex_skill.mkdir(parents=True)
        (user_codex_skill / "SKILL.md").write_text("# Keep me\n", encoding="utf-8")

        bundle_v1 = {
            "version": 1,
            "enable_paseo_tools": True,
            "skill_targets": ["paseo", "antigravity", "codex", "agents"],
            "profiles": self.bundle["profiles"],
            "files": {
                "paseo-engineering/SKILL.md": "# Eng v1\n",
                "repo-hardening/SKILL.md": "# Hardening v1\n",
            },
        }
        with patch.object(sync, "call_cli", self.fake_cli):
            res1 = sync.install(bundle_v1, host, apply=True)
        self.assertEqual(res1["status"], "applied")

        target_dirs = [
            self.home / "skills",
            fake_user_home / ".gemini/config/skills",
            fake_user_home / ".codex/skills",
            fake_user_home / ".agents/skills",
        ]
        for tdir in target_dirs:
            self.assertTrue((tdir / "paseo-engineering/SKILL.md").is_file())
            self.assertEqual((tdir / "paseo-engineering/SKILL.md").read_text(encoding="utf-8"), "# Eng v1\n")
            self.assertTrue((tdir / "repo-hardening/SKILL.md").is_file())
        self.assertEqual((user_codex_skill / "SKILL.md").read_text(encoding="utf-8"), "# Keep me\n")

        # Removing a skill & target prunes only managed entries and leaves local skills intact
        bundle_v2 = {
            "version": 1,
            "enable_paseo_tools": True,
            "skill_targets": ["paseo", "codex"],
            "profiles": self.bundle["profiles"],
            "files": {
                "paseo-engineering/SKILL.md": "# Eng v2\n",
            },
        }
        with patch.object(sync, "call_cli", self.fake_cli):
            res2 = sync.install(bundle_v2, host, apply=True)
        self.assertEqual(res2["status"], "applied")
        self.assertEqual((self.home / "skills/paseo-engineering/SKILL.md").read_text(encoding="utf-8"), "# Eng v2\n")
        self.assertFalse((self.home / "skills/repo-hardening").exists())
        self.assertFalse((fake_user_home / ".codex/skills/repo-hardening").exists())
        self.assertFalse((fake_user_home / ".gemini/config/skills/paseo-engineering").exists())
        self.assertFalse((fake_user_home / ".agents/skills/paseo-engineering").exists())
        self.assertTrue((user_codex_skill / "SKILL.md").is_file())

        # Deleting a target symlink triggers drift detection and re-syncs cleanly
        codex_eng = fake_user_home / ".codex/skills/paseo-engineering"
        if codex_eng.is_symlink():
            codex_eng.unlink()
        else:
            shutil.rmtree(codex_eng)
        with patch.object(sync, "call_cli", self.fake_cli):
            preview = sync.install(bundle_v2, host, apply=False)
            self.assertEqual(preview["status"], "preview")
            repaired = sync.install(bundle_v2, host, apply=True)
            self.assertEqual(repaired["status"], "applied")
        self.assertTrue((fake_user_home / ".codex/skills/paseo-engineering/SKILL.md").is_file())

        # Reject invalid skill target names
        with self.assertRaisesRegex(ValueError, "Unsupported skill target"):
            sync.plan_install({**bundle_v2, "skill_targets": ["unknown"]}, host)

    def test_executable_skill_scripts_and_ignored_pycache_artifacts(self):
        repo = self.root / "script-repo"
        (repo / "skills/paseo-engineering/scripts/__pycache__").mkdir(parents=True)
        (repo / "skills/paseo-engineering/SKILL.md").write_text("# Eng\n", encoding="utf-8")
        (repo / "skills/paseo-engineering/scripts/flow.py").write_text("#!/usr/bin/env python3\nprint('ok')\n", encoding="utf-8")
        (repo / "skills/paseo-engineering/scripts/__pycache__/flow.cpython-312.pyc").write_bytes(b"\x00\xff\xfe\xfd")
        (repo / "skills/paseo-engineering/.DS_Store").write_bytes(b"\x00\xff\x00")
        (repo / "profiles.json").write_text(
            json.dumps({"version": 1, "enable_paseo_tools": True, "profiles": self.bundle["profiles"]}),
            encoding="utf-8",
        )
        loaded = sync.load_bundle(repo)
        self.assertEqual(
            sorted(loaded["files"].keys()),
            ["paseo-engineering/SKILL.md", "paseo-engineering/scripts/flow.py"],
        )
        with patch.object(sync, "call_cli", self.fake_cli):
            report = sync.install(loaded, self.host, apply=True)
        self.assertEqual(report["status"], "applied")
        flow_path = self.home / "shared-config/releases" / report["digest"] / "skills/paseo-engineering/scripts/flow.py"
        skill_path = self.home / "shared-config/releases" / report["digest"] / "skills/paseo-engineering/SKILL.md"
        self.assertTrue(flow_path.is_file())
        if os.name != "nt":
            self.assertTrue(os.access(flow_path, os.X_OK))
            self.assertFalse(os.access(skill_path, os.X_OK))

    def test_prompt_locale_en_and_zh_localize_default_and_companion_skill_prompts(self):
        # 1. Explicit prompt_locale="en" without custom prompt -> English default skill list
        en_default_bundle = {
            "version": 1,
            "enable_paseo_tools": True,
            "prompt_locale": "en",
            "profiles": [{"id": "coord", "name": "Coordinator", "provider": "codex", "model": "test-model"}],
            "files": {
                "paseo-engineering/SKILL.md": "# Paseo Engineering\n",
                "repo-hardening/SKILL.md": "# Repo Hardening\n",
            },
        }
        with patch.object(sync, "call_cli", self.fake_cli):
            res = sync.install(en_default_bundle, self.host, apply=True)
        self.assertEqual(res["status"], "applied")
        prompt_en_default = sync.read_json(self.config)["daemon"]["appendSystemPrompt"]
        block_start = prompt_en_default.index(sync.START)
        managed_en_default = prompt_en_default[block_start:]
        self.assertIn(
            "Available shared skills (read the corresponding SKILL.md as needed): ",
            managed_en_default,
        )
        self.assertIn("paseo-engineering: ", managed_en_default)
        self.assertIn("; repo-hardening: ", managed_en_default)
        self.assertIsNone(sync.CJK_RE.search(managed_en_default))

        # 2. Explicit prompt_locale="en" with custom prompt -> English companion skill line
        en_custom_bundle = {
            **en_default_bundle,
            "append_system_prompt": "For complex tasks, read {{SKILL_PATH:paseo-engineering}} first.",
            "files": {
                "paseo-engineering/SKILL.md": "# Paseo Engineering\n",
                "repo-hardening/SKILL.md": "# Repo Hardening\n",
                "release-engineering/SKILL.md": "# Release Engineering\n",
            },
        }
        with patch.object(sync, "call_cli", self.fake_cli):
            res2 = sync.install(en_custom_bundle, self.host, apply=True)
        self.assertEqual(res2["status"], "applied")
        prompt_en_custom = sync.read_json(self.config)["daemon"]["appendSystemPrompt"]
        managed_en_custom = prompt_en_custom[prompt_en_custom.index(sync.START):]
        self.assertIn("For complex tasks, read ", managed_en_custom)
        self.assertIn(
            "Additional available shared skills (read the corresponding SKILL.md as needed): ",
            managed_en_custom,
        )
        self.assertIn("release-engineering: ", managed_en_custom)
        self.assertIn("; repo-hardening: ", managed_en_custom)
        self.assertIsNone(sync.CJK_RE.search(managed_en_custom))

        # 3. Legacy bundle without prompt_locale and English custom_prompt infers English
        inferred_en = sync.merge_prompt(
            "",
            None,
            [
                ("paseo-engineering", Path("/h/skills/paseo-engineering/SKILL.md")),
                ("repo-hardening", Path("/h/skills/repo-hardening/SKILL.md")),
            ],
            custom_prompt="Read /h/skills/paseo-engineering/SKILL.md before editing.",
        )
        self.assertIn("Additional available shared skills (read the corresponding SKILL.md as needed): ", inferred_en)
        self.assertIsNone(sync.CJK_RE.search(inferred_en))

        # 4. Explicit prompt_locale="zh-CN" preserves Chinese strings even with ASCII custom prompt
        explicit_zh = sync.merge_prompt(
            "",
            None,
            [
                ("paseo-engineering", Path("/h/skills/paseo-engineering/SKILL.md")),
                ("repo-hardening", Path("/h/skills/repo-hardening/SKILL.md")),
            ],
            custom_prompt="Read /h/skills/paseo-engineering/SKILL.md.",
            prompt_locale="zh-CN",
        )
        self.assertIn("其他可用共享技能（按需读取对应 SKILL.md）：", explicit_zh)

        # 5. Switching prompt_locale produces distinct release digest; unsupported locale rejected
        plan_en = sync.plan_install(en_default_bundle, self.host)
        plan_zh = sync.plan_install({**en_default_bundle, "prompt_locale": "zh-CN"}, self.host)
        self.assertNotEqual(plan_en["record"]["digest"], plan_zh["record"]["digest"])
        with self.assertRaisesRegex(ValueError, "Unsupported prompt_locale"):
            sync.plan_install({**en_default_bundle, "prompt_locale": "fr"}, self.host)

    def _override_payload(self, profiles, intents):
        return {
            "bundle": {"profiles": profiles, "enable_paseo_tools": True, "files": {"s/SKILL.md": "# s\n"}},
            "override_intents": {"protocol": 2, **intents},
        }

    def test_g1_ghost_pin_and_g2_explicit_pin_equal_to_default(self):
        # G1: Kit default moves A -> B; host has no stored override -> converges to B with empty overrides/meta.
        prof_b = [{"id": "r1", "name": "Worker", "provider": "antigravity", "model": "gemini-4-neon"}]
        payload_g1 = self._override_payload(prof_b, {
            "explicit": {},
            "default_ok": {"r1": True},
            "current_ok": {"r1": True},
            "auto": {},
            "base": {"r1": {"provider": "codex", "model": "gpt-6.1-sol"}},
        })
        ov, meta, summary = sync.resolve_host_overrides({}, payload_g1, ["r1"])
        self.assertEqual(ov, {})
        self.assertEqual(meta, {})
        self.assertEqual(summary, {})

        # G2: Explicit pin X equal to today's default keeps source=explicit across auto-push and survives default->Y.
        prof_a = [{"id": "r1", "name": "Worker", "provider": "codex", "model": "gpt-6.1-sol"}]
        pin_payload = self._override_payload(prof_a, {
            "explicit": {"r1": {"provider": "codex", "model": "gpt-6.1-sol"}},
            "default_ok": {"r1": True},
            "current_ok": {"r1": True},
            "auto": {},
            "base": {},
        })
        ov1, meta1, sum1 = sync.resolve_host_overrides({}, pin_payload, ["r1"])
        self.assertEqual(ov1["r1"]["model"], "gpt-6.1-sol")
        self.assertEqual(meta1["r1"]["source"], "explicit")
        self.assertEqual(sum1["r1"]["source"], "explicit")

        stored = {"profile_overrides": ov1, "profile_override_meta": meta1}
        ov2, meta2, sum2 = sync.resolve_host_overrides(stored, payload_g1, ["r1"])
        self.assertEqual(ov2["r1"]["model"], "gpt-6.1-sol")
        self.assertEqual(meta2["r1"]["source"], "explicit")
        self.assertEqual(sum2["r1"]["source"], "explicit")

        # Explicit null clears explicit pin completely.
        clear_payload = self._override_payload(prof_b, {
            "explicit": {"r1": None},
            "default_ok": {"r1": True},
            "current_ok": {"r1": True},
            "auto": {},
            "base": {},
        })
        ov3, meta3, sum3 = sync.resolve_host_overrides(
            {"profile_overrides": ov2, "profile_override_meta": meta2}, clear_payload, ["r1"]
        )
        self.assertEqual(ov3, {})
        self.assertEqual(meta3, {})
        self.assertEqual(sum3, {})

    def test_g3_legacy_preserved_synced_or_broken_cleared(self):
        prof = [{"id": "r1", "name": "Worker", "provider": "antigravity", "model": "gemini-4-neon"}]
        # Working untagged legacy row survives untouched and reports source=legacy.
        stored_working = {"profile_overrides": {"r1": {"provider": "codex", "model": "gpt-5.4-mini"}}}
        p_ok = self._override_payload(prof, {
            "explicit": {}, "default_ok": {"r1": True}, "current_ok": {"r1": True}, "auto": {}, "base": {},
        })
        ov, meta, summary = sync.resolve_host_overrides(stored_working, p_ok, ["r1"])
        self.assertEqual(ov, stored_working["profile_overrides"])
        self.assertEqual(meta, {})
        self.assertEqual(summary["r1"]["source"], "legacy")

        # Synced legacy row matching Kit default clears cleanly.
        stored_matching = {"profile_overrides": {"r1": {"provider": "antigravity", "model": "gemini-4-neon"}}}
        ov_m, meta_m, sum_m = sync.resolve_host_overrides(stored_matching, p_ok, ["r1"])
        self.assertEqual(ov_m, {})
        self.assertEqual(meta_m, {})
        self.assertEqual(sum_m, {})

        # Broken legacy row (!current_ok && default_ok) clears instead of looping Model unavailable (Pre-A B1).
        p_broken = self._override_payload(prof, {
            "explicit": {}, "default_ok": {"r1": True}, "current_ok": {"r1": False}, "auto": {}, "base": {},
        })
        ov_b, meta_b, sum_b = sync.resolve_host_overrides(stored_working, p_broken, ["r1"])
        self.assertEqual(ov_b, {})
        self.assertEqual(meta_b, {})
        self.assertEqual(sum_b, {})

        # Broken legacy row with !default_ok && auto[rid] replaces with auto (Pre-A B2).
        auto_row = {"provider": "codex", "model": "gpt-5.4"}
        p_fallback = self._override_payload(prof, {
            "explicit": {}, "default_ok": {"r1": False}, "current_ok": {"r1": False},
            "auto": {"r1": auto_row}, "base": {},
        })
        ov_f, meta_f, sum_f = sync.resolve_host_overrides(stored_working, p_fallback, ["r1"])
        self.assertEqual(ov_f["r1"], auto_row)
        self.assertEqual(meta_f["r1"]["source"], "auto")
        self.assertEqual(sum_f["r1"]["source"], "auto")

    def test_deepseek_model_is_accepted_for_auto_overrides_and_patch_base(self):
        profiles = [{"id": "r1", "name": "Worker", "provider": "openai", "model": "gpt-5"}]
        deepseek = {"provider": "openai", "model": "deepseek-flash", "thinkingOptionId": "high"}
        manual = {"provider": "codex", "model": "gpt-4"}
        stored = {
            "profile_overrides": {"r1": deepseek},
            "profile_override_meta": {"r1": {
                "source": "auto", "fp": sync.override_fingerprint(deepseek), "suspended": manual,
            }},
        }
        intents = {"default_ok": {"r1": False}, "current_ok": {"r1": True},
                   "auto": {"r1": deepseek}, "base": {"r1": deepseek}}

        def resolve(host, **patch):
            return sync.resolve_host_overrides(host, self._override_payload(profiles, {**intents, **patch}), ["r1"])

        ov, meta, summary = resolve(stored, auto={"r1": deepseek})
        self.assertEqual(ov["r1"], deepseek)
        self.assertEqual(meta["r1"]["source"], "auto")
        self.assertEqual(meta["r1"]["suspended"], manual)
        self.assertEqual(summary["r1"]["source"], "auto")
        self.assertEqual(sync.effective_profiles({"profiles": profiles}, stored)[0]["model"], "deepseek-flash")
        self.assertEqual(resolve({}, explicit={"r1": {"thinkingOptionId": "low"}})[0],
                         {"r1": {**deepseek, "thinkingOptionId": "low"}})
        safe = {"provider": "openai", "model": "gpt-4"}
        ov, meta, _ = resolve(stored, auto={"r1": safe})
        self.assertEqual(ov["r1"], safe)
        self.assertEqual(meta["r1"]["suspended"], manual)
        self.assertEqual(meta["r1"]["source"], "auto")
        ov, meta, _ = resolve(stored, explicit={"r1": deepseek})
        self.assertEqual(meta["r1"]["source"], "explicit")
        explicit = {"profile_overrides": ov, "profile_override_meta": meta}
        self.assertEqual(resolve(explicit, auto={"r1": safe})[0]["r1"], deepseek)
        ov, meta, _ = resolve(explicit, current_ok={"r1": False}, auto={})
        self.assertEqual(ov, {})
        self.assertEqual(meta["r1"]["suspended"], deepseek)
        ov_fb, meta_fb, _ = resolve(explicit, current_ok={"r1": False}, auto={"r1": safe})
        self.assertEqual(ov_fb["r1"], safe)
        self.assertEqual(meta_fb["r1"]["source"], "auto")
        self.assertEqual(meta_fb["r1"]["suspended"], deepseek)

    def test_catalog_exclusions_cover_stored_auto_and_incoming_patch_bases_by_provider(self):
        profiles = [{"id": "r1", "name": "Worker", "provider": "openai", "model": "gpt-5"}]
        alias = {"model": "flash"}
        pin = {"provider": "codex", "model": "gpt-4"}
        stored = {
            "profile_overrides": {"r1": alias},
            "profile_override_meta": {"r1": {
                "source": "auto", "fp": sync.override_fingerprint(alias), "suspended": pin,
            }},
        }
        intents = {
            "auto_exclusions": [["openai", "flash"]], "default_ok": {"r1": False},
            "auto": {"r1": alias}, "base": {"r1": alias},
        }

        def resolve(**patch):
            return sync.resolve_host_overrides(stored, self._override_payload(profiles, {**intents, **patch}), ["r1"])

        ov, meta, _ = resolve()
        self.assertEqual(ov, {})
        self.assertEqual(meta["r1"]["suspended"], pin)
        partial = {"r1": {"modeId": "review"}}
        self.assertEqual(resolve(explicit=partial)[0], partial)
        allowed = {"provider": "gemini", "model": "flash"}
        self.assertEqual(resolve(auto={"r1": allowed})[0], {"r1": allowed})
        self.assertEqual(resolve(explicit={"r1": alias})[0], {"r1": alias})
        with self.assertRaisesRegex(ValueError, "Invalid automatic model exclusions"):
            resolve(auto_exclusions=[["flash"]])

    def test_g4_auto_heal_partial_explicit_patch_and_provider_feature_drop(self):
        prof = [{"id": "r1", "name": "Worker", "provider": "antigravity", "model": "gemini-4-neon"}]
        auto_row = {"provider": "codex", "model": "gpt-5.4-mini", "thinkingOptionId": "high"}
        # Auto row created when default unavailable.
        p_auto = self._override_payload(prof, {
            "explicit": {}, "default_ok": {"r1": False}, "current_ok": {"r1": False},
            "auto": {"r1": auto_row}, "base": {},
        })
        ov, meta, summary = sync.resolve_host_overrides({}, p_auto, ["r1"])
        self.assertEqual(ov["r1"], auto_row)
        self.assertEqual(meta["r1"]["source"], "auto")
        self.assertEqual(summary["r1"]["source"], "auto")

        # Auto-heal when default becomes available.
        p_heal = self._override_payload(prof, {
            "explicit": {}, "default_ok": {"r1": True}, "current_ok": {"r1": True}, "auto": {}, "base": {},
        })
        ov_h, meta_h, sum_h = sync.resolve_host_overrides(
            {"profile_overrides": ov, "profile_override_meta": meta}, p_heal, ["r1"]
        )
        self.assertEqual(ov_h, {})
        self.assertEqual(meta_h, {})
        self.assertEqual(sum_h, {})

        # Partial explicit patch on blocked role merges onto auto[rid] (Pre-A B3).
        p_partial = self._override_payload(prof, {
            "explicit": {"r1": {"thinkingOptionId": "low"}},
            "default_ok": {"r1": False}, "current_ok": {"r1": False},
            "auto": {"r1": auto_row}, "base": {},
        })
        ov_p, meta_p, _ = sync.resolve_host_overrides({}, p_partial, ["r1"])
        self.assertEqual(ov_p["r1"], {"provider": "codex", "model": "gpt-5.4-mini", "thinkingOptionId": "low"})
        self.assertEqual(meta_p["r1"]["source"], "explicit")

        # Full provider replace drops stale featureValues unless explicitly provided.
        stored_feat = {
            "profile_overrides": {"r1": {"provider": "codex", "model": "gpt-5.4", "featureValues": {"a": 1}}},
        }
        p_switch = self._override_payload(prof, {
            "explicit": {"r1": {"provider": "antigravity", "model": "gemini-4-neon"}},
            "default_ok": {"r1": True}, "current_ok": {"r1": True}, "auto": {}, "base": {},
        })
        ov_sw, _, _ = sync.resolve_host_overrides(stored_feat, p_switch, ["r1"])
        self.assertNotIn("featureValues", ov_sw["r1"])

    def test_g5_fingerprint_scope_and_downgrade_degrades_to_legacy(self):
        row = {"provider": "codex", "model": "gpt-5.4", "thinkingOptionId": "high", "modeId": "auto-review"}
        fp = sync.override_fingerprint(row)
        self.assertEqual(fp, sync.override_fingerprint({**row, "notes": "edited", "name": "Renamed"}))

        # Editing Kit name/notes does not invalidate explicit pin fp.
        prof = [{"id": "r1", "name": "New Name", "notes": "New notes", "provider": "antigravity", "model": "neon"}]
        stored = {
            "profile_overrides": {"r1": dict(row)},
            "profile_override_meta": {"r1": {"source": "explicit", "fp": fp, "at": "2026-01-01T00:00:00+00:00"}},
        }
        payload = self._override_payload(prof, {
            "explicit": {}, "default_ok": {"r1": True}, "current_ok": {"r1": True}, "auto": {}, "base": {},
        })
        ov, meta, summary = sync.resolve_host_overrides(stored, payload, ["r1"])
        self.assertEqual(meta["r1"]["source"], "explicit")
        self.assertEqual(summary["r1"]["source"], "explicit")

        # Rewriting profile_overrides without updating meta.fp (downgrade) degrades cleanly to legacy.
        downgraded = {
            "profile_overrides": {"r1": {"provider": "codex", "model": "gpt-5.2"}},
            "profile_override_meta": stored["profile_override_meta"],
        }
        ov_d, meta_d, sum_d = sync.resolve_host_overrides(downgraded, payload, ["r1"])
        self.assertEqual(ov_d["r1"]["model"], "gpt-5.2")
        self.assertEqual(meta_d, {})
        self.assertEqual(sum_d["r1"]["source"], "legacy")

    def test_g6_suspension_survives_auto_transitions_and_g7_pruning(self):
        prof = [{"id": "r1", "name": "Worker", "provider": "antigravity", "model": "gemini-4-neon"}]
        pin = {"provider": "codex", "model": "gpt-old"}
        stored_pin = {
            "profile_overrides": {"r1": dict(pin), "orphan": {"provider": "codex", "model": "x"}},
            "profile_override_meta": {
                "r1": {"source": "explicit", "fp": sync.override_fingerprint(pin), "at": "2026-01-01T00:00:00+00:00"},
                "orphan": {"source": "explicit", "fp": "0" * 64, "at": "2026-01-01T00:00:00+00:00"},
            },
        }
        # G6 + G7: Broken explicit pin while default_ok=False && auto[rid] -> suspends pin, writes auto, prunes orphan!
        auto_row = {"provider": "codex", "model": "gpt-5.4"}
        p_block = self._override_payload(prof, {
            "explicit": {}, "default_ok": {"r1": False}, "current_ok": {"r1": False},
            "auto": {"r1": auto_row}, "base": {},
        })
        ov1, meta1, sum1 = sync.resolve_host_overrides(stored_pin, p_block, ["r1"])
        self.assertNotIn("orphan", ov1)
        self.assertNotIn("orphan", meta1)
        self.assertEqual(ov1["r1"], auto_row)
        self.assertEqual(meta1["r1"]["source"], "auto")
        self.assertEqual(meta1["r1"]["suspended"], pin)
        self.assertEqual(sum1["r1"]["suspended"], pin)

        # Auto-heal while carrying suspended preserves suspended in meta (Pre-A B6(a))!
        p_heal = self._override_payload(prof, {
            "explicit": {}, "default_ok": {"r1": True}, "current_ok": {"r1": True}, "auto": {}, "base": {},
        })
        ov2, meta2, sum2 = sync.resolve_host_overrides(
            {"profile_overrides": ov1, "profile_override_meta": meta1}, p_heal, ["r1"]
        )
        self.assertEqual(ov2, {})
        self.assertEqual(meta2["r1"]["source"], "explicit")
        self.assertEqual(meta2["r1"]["suspended"], pin)
        self.assertEqual(sum2["r1"]["suspended"], pin)

        # Subsequent push with NO explicit intent and a changed Kit default still preserves suspended (sync.py:198-199)!
        prof_v2 = [{"id": "r1", "name": "Worker", "provider": "antigravity", "model": "gemini-4-pro"}]
        p_default_change = self._override_payload(prof_v2, {
            "explicit": {}, "default_ok": {"r1": True}, "current_ok": {"r1": True}, "auto": {}, "base": {},
        })
        ov2b, meta2b, sum2b = sync.resolve_host_overrides(
            {"profile_overrides": ov2, "profile_override_meta": meta2}, p_default_change, ["r1"]
        )
        self.assertEqual(ov2b, {})
        self.assertEqual(meta2b["r1"]["source"], "explicit")
        self.assertEqual(meta2b["r1"]["suspended"], pin)
        self.assertEqual(sum2b["r1"]["suspended"], pin)

        # Legacy row carrying a suspended note preserves suspended on working legacy AND when broken legacy clears!
        legacy_row = {"provider": "codex", "model": "gpt-5.2"}
        stored_legacy_susp = {
            "profile_overrides": {"r1": dict(legacy_row)},
            "profile_override_meta": {"r1": {"source": "explicit", "suspended": dict(pin), "at": "2026-01-01T00:00:00+00:00"}},
        }
        ov_l1, meta_l1, sum_l1 = sync.resolve_host_overrides(stored_legacy_susp, p_default_change, ["r1"])
        self.assertEqual(ov_l1["r1"], legacy_row)
        self.assertEqual(meta_l1["r1"]["suspended"], pin)
        self.assertEqual(sum_l1["r1"]["source"], "legacy")
        self.assertEqual(sum_l1["r1"]["suspended"], pin)

        p_legacy_broken = self._override_payload(prof_v2, {
            "explicit": {}, "default_ok": {"r1": True}, "current_ok": {"r1": False}, "auto": {}, "base": {},
        })
        ov_l2, meta_l2, sum_l2 = sync.resolve_host_overrides(
            {"profile_overrides": ov_l1, "profile_override_meta": meta_l1}, p_legacy_broken, ["r1"]
        )
        self.assertEqual(ov_l2, {})
        self.assertEqual(meta_l2["r1"]["suspended"], pin)
        self.assertEqual(sum_l2["r1"]["suspended"], pin)

        # Explicit null clears suspended too.
        p_clear = self._override_payload(prof, {
            "explicit": {"r1": None}, "default_ok": {"r1": True}, "current_ok": {"r1": True}, "auto": {}, "base": {},
        })
        ov3, meta3, sum3 = sync.resolve_host_overrides(
            {"profile_overrides": ov2b, "profile_override_meta": meta2b}, p_clear, ["r1"]
        )
        self.assertEqual(ov3, {})
        self.assertEqual(meta3, {})
        self.assertEqual(sum3, {})

    def test_p1_single_check_runtime_on_clean_apply_while_recovery_and_preview_verify_runtime(self):
        calls = []

        def counting_cli(cli, home, *args):
            calls.append(args)
            return self.fake_cli(cli, home, *args)

        # 1. Preview (apply=False) runs exactly 1 check_runtime
        with patch.object(sync, "call_cli", counting_cli):
            preview_res = sync.install(self.bundle, self.host, apply=False)
        self.assertEqual(preview_res["status"], "preview")
        self.assertEqual(calls.count(("daemon", "status")), 1)
        self.assertEqual(calls.count(("provider", "ls")), 1)

        # 2. Clean install(..., apply=True) runs check_runtime ONCE (not twice via fresh resume_transaction)
        calls.clear()
        with patch.object(sync, "call_cli", counting_cli):
            apply_res = sync.install(self.bundle, self.host, apply=True)
        self.assertEqual(apply_res["status"], "applied")
        self.assertEqual(calls.count(("daemon", "status")), 1)
        self.assertEqual(calls.count(("provider", "ls")), 1)

        # 3. Crash recovery of pre-existing pending.json still runs its own check_runtime
        bundle_v2 = copy.deepcopy(self.bundle)
        bundle_v2["profiles"][0]["name"] = "UpdatedRole"
        self.reload_count = 0
        self.fail_first_reload = True
        with patch.object(sync, "call_cli", self.fake_cli), self.assertRaisesRegex(RuntimeError, "validation failure"):
            sync.install(bundle_v2, self.host, apply=True)
        self.assertTrue((self.home / "shared-config/pending.json").exists())

        self.fail_first_reload = False
        calls.clear()
        with patch.object(sync, "call_cli", counting_cli):
            recovered_res = sync.install(bundle_v2, self.host, apply=True)
        self.assertEqual(recovered_res["status"], "recovered")
        self.assertEqual(calls.count(("daemon", "status")), 2)
        self.assertEqual(calls.count(("provider", "ls")), 2)

    def test_optional_base_model_presets_skipped_on_unsupported_host_while_personal_agents_required(self):
        bundle = {
            "version": 1,
            "enable_paseo_tools": True,
            "source_revision": "b" * 40,
            "profiles": [
                {
                    "id": "gemini_carbon",
                    "name": "Gemini 4 Carbon",
                    "provider": "antigravity",
                    "model": "gemini-4-carbon",
                    "modeId": "full-access",
                    "thinkingOptionId": "high",
                },
                {
                    "id": "codex_astra",
                    "name": "Codex Astra",
                    "provider": "codex",
                    "model": "test-model",
                    "thinkingOptionId": "high",
                },
                {
                    "id": "fp_critic",
                    "name": "第一性原理审校官",
                    "provider": "antigravity",
                    "model": "gemini-4-carbon",
                    "thinkingOptionId": "high",
                    "systemPrompt": "从根本性原理核实机理。",
                },
                {
                    "id": "product_verifier",
                    "name": "产品实证验收官",
                    "provider": "antigravity",
                    "model": "gemini-4-carbon",
                    "thinkingOptionId": "high",
                    "systemPrompt": "从最终产品入口实测。",
                },
            ],
            "files": {"oss-showcase/SKILL.md": "# Showcase\n"},
        }
        # 1. Without overrides for the two Personal Agents, Codex-only host still rejects missing antigravity.
        with patch.object(sync, "call_cli", self.fake_cli):
            with self.assertRaisesRegex(RuntimeError, "Provider unavailable: antigravity"):
                sync.install(bundle, self.host, apply=True)

        # 2. Once Personal Agents are mapped to Codex, unmapped Gemini base preset is skipped cleanly.
        adapted_host = {
            **self.host,
            "profile_overrides": {
                "fp_critic": {"provider": "codex", "model": "test-model", "thinkingOptionId": "high"},
                "product_verifier": {"provider": "codex", "model": "test-model", "thinkingOptionId": "high"},
            },
        }
        with patch.object(sync, "call_cli", self.fake_cli):
            preview = sync.install(bundle, adapted_host, apply=False)
            self.assertEqual(preview["status"], "preview")
            report = sync.install(bundle, adapted_host, apply=True)
        self.assertEqual(report["status"], "applied")
        cfg = sync.read_json(self.config)
        installed_ids = [p["id"] for p in cfg["daemon"]["agentProfiles"]]
        self.assertEqual(installed_ids, ["custom", "codex_astra", "fp_critic", "product_verifier"])
        marker = sync.read_json(self.home / "shared-config/installed.json")
        self.assertEqual(marker["managed_profile_ids"], ["codex_astra", "fp_critic", "product_verifier"])
        prompt = cfg["daemon"]["appendSystemPrompt"]
        self.assertIn("&第一性原理审校官 (id: fp_critic)", prompt)
        self.assertIn("&产品实证验收官 (id: product_verifier)", prompt)
        self.assertNotIn("gemini_carbon", prompt)

        # 3. If a preset was explicitly overridden and later unpinned on that host, re-sync removes it.
        pinned_host = copy.deepcopy(adapted_host)
        pinned_host["profile_overrides"]["gemini_carbon"] = {
            "provider": "codex",
            "model": "test-model",
            "thinkingOptionId": "high",
        }
        with patch.object(sync, "call_cli", self.fake_cli):
            sync.install(bundle, pinned_host, apply=True)
        self.assertIn(
            "gemini_carbon",
            [p["id"] for p in sync.read_json(self.config)["daemon"]["agentProfiles"]],
        )
        with patch.object(sync, "call_cli", self.fake_cli):
            sync.install(bundle, adapted_host, apply=True)
        self.assertNotIn(
            "gemini_carbon",
            [p["id"] for p in sync.read_json(self.config)["daemon"]["agentProfiles"]],
        )

        # 4. Profiles referenced by active role-routes.json remain mandatory even without systemPrompt.
        routed_bundle = copy.deepcopy(bundle)
        routed_bundle["files"][sync.ROUTE_FILE] = json.dumps(
            {
                "version": 1,
                "roles": {r: ["gemini_carbon"] for r in sync.ROUTE_ROLES},
            }
        )
        with patch.object(sync, "call_cli", self.fake_cli):
            with self.assertRaisesRegex(RuntimeError, "Provider unavailable: antigravity"):
                sync.install(routed_bundle, adapted_host, apply=True)


class RoleRoutesTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.file = self.root / "skills" / sync.ROUTE_FILE
        self.file.parent.mkdir(parents=True)
        self.defaults = {"version": 1, "roles": {role: ["one"] for role in sync.ROUTE_ROLES}}
        self.source = json.dumps(self.defaults) + "\n"
        self.file.write_text(self.source, encoding="utf-8")
        self.routes = copy.deepcopy(self.defaults)
        self.routes["roles"]["worker"] = ["two", "one"]
        self.doc = {"version": 1, "enable_paseo_tools": True, "profiles": [
            {"id": "one", "provider": "codex", "model": "gpt-code"},
            {"id": "two", "provider": "antigravity", "model": "gemini-review"},
        ]}

    def load(self):
        (self.root / "profiles.json").write_text(json.dumps(self.doc), encoding="utf-8")
        return sync.load_bundle(self.root)

    def test_checkout_keeps_defaults_and_compiles_order_into_existing_skill_only(self):
        self.assertEqual(self.load()["files"][sync.ROUTE_FILE], self.source)
        self.doc["role_routes"] = self.routes
        bundle = self.load()
        self.assertEqual(bundle["files"][sync.ROUTE_FILE], json.dumps(self.routes, indent=2) + "\n")
        self.assertNotIn("role_routes", bundle)
        self.assertEqual(bundle["profiles"], self.doc["profiles"])
        self.assertEqual(self.file.read_text(encoding="utf-8"), self.source)
        self.file.unlink()
        with self.assertRaises(ValueError):
            self.load()
        del self.doc["role_routes"]
        self.assertEqual(self.load()["files"], {})

    def test_checkout_rejects_invalid_or_unavailable_candidates(self):
        self.doc["role_routes"] = copy.deepcopy(self.routes)
        for ids in [[], ["two", "two"], ["missing"], ["two", None], list(map(str, range(51)))]:
            self.doc["role_routes"]["roles"]["worker"] = ids
            with self.assertRaises(ValueError):
                self.load()
        self.doc["role_routes"] = self.routes
        profile = self.doc["profiles"][1]
        for changes in [
            {"disabled": True}, {"provider": "acp"}, {"provider": "constructor"},
            {"provider": "__proto__"}, {"provider": "codex\n"}, {"model": "-x"},
            {"model": "foo/:70b"}, {"model": "deepseek\u3000flash"}, {"status": "offline"},
            {"enabled": [True]}, {"archivedAt": "2026-12-01T00:00:00Z"},
        ]:
            self.doc["profiles"][1] = {**profile, **changes}
            with self.assertRaisesRegex(ValueError, "two.*worker"):
                self.load()
        for valid in [
            {"provider": "deepseek", "model": "deepseek-flash"},
            {"provider": "claude", "model": "claude-opus-4-8[1m]"},
            {"provider": "antigravity", "model": "claude-opus-5-5"},
            {"provider": "openrouter", "model": "anthropic/claude-3.7-sonnet"},
            {"provider": "gemini", "model": "auto"},
            {"provider": "antigravity", "model": "gemini-pro-orchestrator-neon"},
        ]:
            self.doc["profiles"][1] = {**profile, **valid}
            self.load()
        self.assertFalse(sync.route_candidate(None))
        self.assertFalse(sync.route_candidate([]))
        for bad in [
            {"id": None, "provider": "codex", "model": "gpt-5"},
            {"id": "__proto__", "provider": "codex", "model": "gpt-5"},
            {"id": "constructor", "provider": "codex", "model": "gpt-5"},
            {"id": "prototype", "provider": "codex", "model": "gpt-5"},
            {"provider": "codex", "model": "gpt-5", "enabled": [True]},
            {"provider": "codex\n", "model": "gpt-5"},
            {"provider": "constructor", "model": "gpt-5"},
            {"provider": "deepseek", "model": "deepseek\u3000flash"},
            {"provider": "deepseek", "model": "-x"},
            {"provider": "deepseek", "model": "foo/:70b"},
            {"provider": "deepseek", "model": "-"},
            {"provider": "deepseek", "model": "/lead"},
            {"provider": "deepseek", "model": "trail/"},
            {"provider": "deepseek", "model": "a//b"},
            {"provider": "deepseek", "model": "a\ufeffb"},
            {"provider": "deepseek", "model": "a\x7fb"},
            {"provider": "deepseek", "model": "a\x85b"},
        ]:
            self.assertFalse(sync.route_candidate(bad), f"Expected invalid candidate: {bad!r}")

    def test_personal_agents_ampersand_roster_synced_only_when_active(self):
        bare_only = sync.merge_config(
            {},
            [{"id": "gemini_carbon", "name": "Gemini Carbon", "provider": "antigravity", "model": "gemini-4-carbon"}],
            Path("/tmp/skills/oss-showcase/SKILL.md"),
            True,
        )
        self.assertNotIn("可用个人 Agent", bare_only["daemon"]["appendSystemPrompt"])

        with_personal_zh = sync.merge_config(
            {},
            [
                {"id": "gemini_carbon", "name": "Gemini Carbon", "provider": "antigravity", "model": "gemini-4-carbon"},
                {
                    "id": "prose_editor",
                    "name": "文章润色官",
                    "provider": "claude",
                    "model": "claude-sonnet-4-6",
                    "systemPrompt": "专注中文技术文章精修。",
                },
            ],
            Path("/tmp/skills/oss-showcase/SKILL.md"),
            True,
        )
        zh_prompt = with_personal_zh["daemon"]["appendSystemPrompt"]
        self.assertIn("&文章润色官 (id: prose_editor)", zh_prompt)
        self.assertIn("settings={modeId, thinkingOptionId, systemPrompt, features: options}", zh_prompt)
        self.assertNotIn("&Gemini Carbon", zh_prompt)

        with_personal_en = sync.merge_config(
            {},
            [
                {
                    "id": "rust_auditor",
                    "name": "Rust Auditor",
                    "provider": "codex",
                    "model": "gpt-5.4",
                    "systemPrompt": "Audit concurrency boundaries.",
                },
            ],
            Path("/tmp/skills/oss-showcase/SKILL.md"),
            True,
            prompt_locale="en",
        )
        en_prompt = with_personal_en["daemon"]["appendSystemPrompt"]
        self.assertIn("&Rust Auditor (id: rust_auditor)", en_prompt)
        self.assertIn("settings={modeId, thinkingOptionId, systemPrompt, features: options}", en_prompt)
        self.assertIsNone(sync.CJK_RE.search(en_prompt))

        after_disable = sync.merge_config(
            with_personal_zh,
            [{"id": "gemini_carbon", "name": "Gemini Carbon", "provider": "antigravity", "model": "gemini-4-carbon"}],
            Path("/tmp/skills/oss-showcase/SKILL.md"),
            True,
            removed_profile_ids=["prose_editor"],
        )
        self.assertNotIn("prose_editor", after_disable["daemon"]["appendSystemPrompt"])
        self.assertNotIn("可用个人 Agent", after_disable["daemon"]["appendSystemPrompt"])

    def test_reconcile_personal_agent_plugin_lifecycle(self):
        plugin_v1 = {
            "paseo-plugin.json": '{"id":"paseo-personal-agents","requirements":{"paseo":">=0.15.2"}}\n',
            "index.client.tsx": "export default function contribute() { return () => {}; }\n",
            "index.server.ts": "export default function contribute() { return () => {}; }\n",
            "shared/contracts-invoke.ts": "export const V = 1;\n",
        }
        bundle_v1 = {"personal_agent_plugin": plugin_v1}
        bundle_v2 = {
            "personal_agent_plugin": {
                **plugin_v1,
                "shared/contracts-invoke.ts": "export const V = 2;\n",
            }
        }
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp) / "paseo-home"
            home.mkdir(parents=True)
            cfg_path = home / "config.json"
            cli_calls = []
            plugin_state = []

            def fake_call_cli(_cli, _home, *args):
                cli_calls.append(args)
                if args == ("plugin", "ls"):
                    return list(plugin_state)
                if len(args) >= 3 and args[:2] == ("plugin", "install"):
                    plugin_state[:] = [
                        {
                            "id": "paseo-personal-agents",
                            "path": args[2],
                            "enabled": True,
                            "status": "running",
                        }
                    ]
                    return plugin_state[0]
                if args == ("plugin", "reload", "paseo-personal-agents"):
                    if plugin_state:
                        plugin_state[0]["status"] = "running"
                    return {"status": "running"}
                if args == ("plugin", "remove", "paseo-personal-agents"):
                    plugin_state.clear()
                    return {"removed": True}
                raise AssertionError(f"Unexpected CLI call: {args}")

            orig_call = sync.call_cli
            sync.call_cli = fake_call_cli
            try:
                # 1. Plugins globally disabled -> never alters config or calls plugin CLI
                cfg_path.write_text(json.dumps({"pluginsEnabled": False}), encoding="utf-8")
                self.assertEqual(
                    sync.reconcile_personal_agent_plugin("paseo", home, bundle_v1),
                    "skipped_plugins_disabled",
                )
                self.assertEqual(cli_calls, [])

                # 2. Fleet Hub machine with active paseo-fleet -> avoids duplicate composer pill & removes stale companion
                cfg_path.write_text(
                    json.dumps(
                        {
                            "pluginsEnabled": True,
                            "plugins": {
                                "paseo-fleet": {"source": "directory", "path": "/hub/plugin", "enabled": True},
                                "paseo-personal-agents": {"source": "directory", "path": "/old", "enabled": True},
                            },
                        }
                    ),
                    encoding="utf-8",
                )
                self.assertEqual(
                    sync.reconcile_personal_agent_plugin("paseo", home, bundle_v1),
                    "removed_on_hub",
                )
                self.assertEqual(cli_calls, [("plugin", "remove", "paseo-personal-agents")])
                cli_calls.clear()

                cfg_path.write_text(
                    json.dumps(
                        {
                            "pluginsEnabled": True,
                            "plugins": {
                                "paseo-fleet": {"source": "directory", "path": "/hub/plugin", "enabled": True}
                            },
                        }
                    ),
                    encoding="utf-8",
                )
                self.assertEqual(
                    sync.reconcile_personal_agent_plugin("paseo", home, bundle_v1),
                    "skipped_hub",
                )
                self.assertEqual(cli_calls, [])

                # 3. Managed host with pluginsEnabled=True -> installs once, stays unchanged on same digest, reloads & prunes old release on update
                cfg_path.write_text(json.dumps({"pluginsEnabled": True, "plugins": {}}), encoding="utf-8")
                self.assertEqual(
                    sync.reconcile_personal_agent_plugin("paseo", home, bundle_v1),
                    "installed",
                )
                stable_dir = home / "shared-config/personal-agents-plugin"
                self.assertTrue((stable_dir / "paseo-plugin.json").is_file())
                cli_calls.clear()

                self.assertEqual(
                    sync.reconcile_personal_agent_plugin("paseo", home, bundle_v1),
                    "unchanged",
                )
                self.assertEqual(cli_calls, [("plugin", "ls")])
                cli_calls.clear()

                self.assertEqual(
                    sync.reconcile_personal_agent_plugin("paseo", home, bundle_v2),
                    "reloaded",
                )
                self.assertIn(("plugin", "reload", "paseo-personal-agents"), cli_calls)
                self.assertIn("V = 2", (stable_dir / "shared/contracts-invoke.ts").read_text(encoding="utf-8"))
                releases_root = home / "shared-config/personal-agents-plugin-releases"
                self.assertEqual(len(list(releases_root.iterdir())), 1)
            finally:
                sync.call_cli = orig_call


if __name__ == "__main__":
    unittest.main()
