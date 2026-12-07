from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
RELEASE_TOOL_PATH = REPO_ROOT / "scripts" / "release_tool.py"

_SPEC = importlib.util.spec_from_file_location("release_tool", RELEASE_TOOL_PATH)
assert _SPEC is not None and _SPEC.loader is not None
release_tool = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(release_tool)


def _seed_fleet_like_repo(root: Path, initial_version: str = "0.1.1") -> None:
    (root / "plugin" / "shared").mkdir(parents=True, exist_ok=True)
    (root / "docs").mkdir(parents=True, exist_ok=True)

    real_cfg = json.loads((REPO_ROOT / "release.config.json").read_text(encoding="utf-8"))
    (root / "release.config.json").write_text(
        json.dumps(real_cfg, indent=2) + "\n",
        encoding="utf-8",
    )
    (root / "VERSION").write_text(f"{initial_version}\n", encoding="utf-8")
    (root / "plugin" / "package.json").write_text(
        json.dumps({"name": "paseo-fleet", "private": True, "version": initial_version}, indent=2)
        + "\n",
        encoding="utf-8",
    )
    (root / "plugin" / "shared" / "version.ts").write_text(
        f'export const PLUGIN_VERSION = "{initial_version}";\n',
        encoding="utf-8",
    )
    (root / "docs" / "index.html").write_text(
        f'<!doctype html><html><body><span class="brand-ver">v{initial_version}</span></body></html>\n',
        encoding="utf-8",
    )
    (root / "CHANGELOG.md").write_text(
        "# Changelog\n\n"
        f"## [{initial_version}] - 2026-12-07\n\n"
        "- Initial verified baseline release.\n",
        encoding="utf-8",
    )


class ReleaseToolTests(unittest.TestCase):
    def test_real_repository_config_uses_manifest_prerelease_mode_and_verifies(self) -> None:
        cfg = json.loads((REPO_ROOT / "release.config.json").read_text(encoding="utf-8"))
        self.assertEqual(cfg.get("prereleaseMode"), "manifest")

        current_ver = (REPO_ROOT / "VERSION").read_text(encoding="utf-8").strip()
        result = release_tool.verify_release_metadata(REPO_ROOT, tag=f"v{current_ver}")
        self.assertTrue(result["ok"], f"Expected repo verify to pass, got: {result['errors']}")
        self.assertEqual(result["version"], current_ver)
        self.assertEqual(result["config"]["prereleaseMode"], "manifest")

    def test_inspect_detects_repo_structure_and_version_files(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            _seed_fleet_like_repo(repo, "0.1.1")
            report = release_tool.inspect_repository(repo)
            self.assertEqual(report["detectedPrimaryVersion"], "0.1.1")
            discovered_paths = {entry["path"] for entry in report["versionFiles"]}
            self.assertIn("VERSION", discovered_paths)
            self.assertIn("plugin/package.json", discovered_paths)

            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                rc = release_tool.main(["inspect", "--repo", str(repo), "--json"])
            self.assertEqual(rc, 0)
            self.assertEqual(json.loads(buf.getvalue())["detectedPrimaryVersion"], "0.1.1")

    def test_manifest_mode_rc_and_stable_prepare_verify_notes_and_github_env(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            _seed_fleet_like_repo(repo, "0.1.1")

            # 1. Prepare RC pre-release 0.2.0-rc.1 in manifest mode -> stamps 0.2.0-rc.1 in all 4 version files + CHANGELOG.md
            prep_rc = release_tool.prepare_release_files(
                repo,
                "0.2.0-rc.1",
                date_str="2026-12-08",
            )
            self.assertEqual(
                set(prep_rc["updatedFiles"]),
                {
                    "VERSION",
                    "plugin/package.json",
                    "plugin/shared/version.ts",
                    "docs/index.html",
                    "CHANGELOG.md",
                },
            )
            self.assertEqual((repo / "VERSION").read_text(encoding="utf-8").strip(), "0.2.0-rc.1")
            self.assertEqual(
                json.loads((repo / "plugin" / "package.json").read_text(encoding="utf-8"))[
                    "version"
                ],
                "0.2.0-rc.1",
            )
            self.assertIn(
                'export const PLUGIN_VERSION = "0.2.0-rc.1";',
                (repo / "plugin" / "shared" / "version.ts").read_text(encoding="utf-8"),
            )
            self.assertIn(
                '<span class="brand-ver">v0.2.0-rc.1</span>',
                (repo / "docs" / "index.html").read_text(encoding="utf-8"),
            )

            # Verify fails while TODO placeholder remains in CHANGELOG.md
            todo_verify = release_tool.verify_release_metadata(repo, tag="v0.2.0-rc.1")
            self.assertFalse(todo_verify["ok"])
            self.assertTrue(any("TODO" in err for err in todo_verify["errors"]))

            # Fill in real CHANGELOG.md highlights under ## [0.2.0]
            cl_text = (repo / "CHANGELOG.md").read_text(encoding="utf-8")
            cl_filled = cl_text.replace(
                release_tool.CHANGELOG_PLACEHOLDER,
                "Added RC manifest version stamping and hardened update checks.",
            )
            (repo / "CHANGELOG.md").write_text(cl_filled, encoding="utf-8")

            rc_notes_path = repo / "rc-notes.md"
            rc_env_path = repo / "rc.env"
            with contextlib.redirect_stdout(io.StringIO()):
                exit_rc = release_tool.main(
                    [
                        "verify",
                        "--repo",
                        str(repo),
                        "--tag",
                        "v0.2.0-rc.1",
                        "--write-notes",
                        str(rc_notes_path),
                        "--github-env",
                        str(rc_env_path),
                    ]
                )
            self.assertEqual(exit_rc, 0)
            rc_notes = rc_notes_path.read_text(encoding="utf-8")
            self.assertIn("pre-release candidate", rc_notes)
            self.assertIn("v0.2.0-rc.1", rc_notes)
            self.assertIn("paseo-fleet-0.2.0-rc.1.zip.sha256", rc_notes)

            rc_env = dict(
                line.split("=", 1)
                for line in rc_env_path.read_text(encoding="utf-8").splitlines()
                if "=" in line
            )
            self.assertEqual(rc_env["BASE_VERSION"], "0.2.0")
            self.assertEqual(rc_env["RELEASE_VERSION"], "0.2.0-rc.1")
            self.assertEqual(rc_env["IS_PRERELEASE"], "true")
            self.assertEqual(rc_env["PRERELEASE_MODE"], "manifest")
            self.assertEqual(rc_env["PRERELEASE_CHANNEL"], "rc")

            # Mismatched stable tag v0.2.0 against 0.2.0-rc.1 manifest must fail verification
            mismatch = release_tool.verify_release_metadata(repo, tag="v0.2.0")
            self.assertFalse(mismatch["ok"])

            # 2. Promote to stable 0.2.0 -> stamps 0.2.0 across all 4 files while preserving CHANGELOG.md
            release_tool.prepare_release_files(repo, "0.2.0", date_str="2026-12-09")
            self.assertEqual((repo / "VERSION").read_text(encoding="utf-8").strip(), "0.2.0")
            self.assertIn(
                'export const PLUGIN_VERSION = "0.2.0";',
                (repo / "plugin" / "shared" / "version.ts").read_text(encoding="utf-8"),
            )

            stable_notes_path = repo / "stable-notes.md"
            stable_env_path = repo / "stable.env"
            with contextlib.redirect_stdout(io.StringIO()):
                exit_stable = release_tool.main(
                    [
                        "verify",
                        "--repo",
                        str(repo),
                        "--tag",
                        "v0.2.0",
                        "--write-notes",
                        str(stable_notes_path),
                        "--github-env",
                        str(stable_env_path),
                    ]
                )
            self.assertEqual(exit_stable, 0)
            stable_notes = stable_notes_path.read_text(encoding="utf-8")
            self.assertNotIn("pre-release candidate", stable_notes)
            self.assertIn("What's Changed in 0.2.0", stable_notes)

            stable_env = dict(
                line.split("=", 1)
                for line in stable_env_path.read_text(encoding="utf-8").splitlines()
                if "=" in line
            )
            self.assertEqual(stable_env["BASE_VERSION"], "0.2.0")
            self.assertEqual(stable_env["RELEASE_VERSION"], "0.2.0")
            self.assertEqual(stable_env["IS_PRERELEASE"], "false")
            self.assertEqual(stable_env["PRERELEASE_CHANNEL"], "stable")


if __name__ == "__main__":
    unittest.main()
