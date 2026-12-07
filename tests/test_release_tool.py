from __future__ import annotations

import ast
import contextlib
import importlib.util
import io
import json
import re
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

    def test_workflows_sha_pinned_python38_ast_and_zero_dead_code(self) -> None:
        uses_re = re.compile(r"^\s*-?\s*uses:\s*([^\s#]+)", re.MULTILINE)
        sha_re = re.compile(r"^[^@]+@[0-9a-f]{40}$")
        for wf_name in ("ci.yml", "release.yml"):
            wf_path = REPO_ROOT / ".github" / "workflows" / wf_name
            self.assertTrue(wf_path.is_file(), f"Missing workflow {wf_name}")
            raw = wf_path.read_text(encoding="utf-8")
            self.assertRegex(raw, r"(?m)^permissions:\s*\n\s+contents:\s*read\b")
            self.assertIn("timeout-minutes:", raw)
            self.assertIn("npm --prefix plugin run typecheck", raw, f"{wf_name} must enforce tsc --noEmit gate")
            matches = list(uses_re.finditer(raw))
            self.assertGreater(len(matches), 0)
            checkout_count = 0
            for m in matches:
                ref = m.group(1).strip().strip("'\"")
                if ref.startswith(("./", "docker://")):
                    continue
                self.assertRegex(ref, sha_re, f"Unpinned Action '{ref}' in {wf_name}")
                if ref.startswith("actions/checkout@"):
                    checkout_count += 1
            self.assertEqual(
                len(re.findall(r"(?m)^\s*persist-credentials:\s*false\b", raw)),
                checkout_count,
                f"Every actions/checkout in {wf_name} must set persist-credentials: false",
            )

        # Python 3.8 AST compatibility + 0 unused imports / 0 dead private helpers
        forbidden_39_attrs = {"removeprefix", "removesuffix", "is_relative_to"}
        forbidden_39_modules = {"tomllib", "zoneinfo", "graphlib"}
        for py in sorted(REPO_ROOT.rglob("*.py")):
            if ".git" in py.parts or "node_modules" in py.parts or "__pycache__" in py.parts:
                continue
            rel = py.relative_to(REPO_ROOT)
            tree = ast.parse(py.read_text(encoding="utf-8"), filename=str(rel), feature_version=(3, 8))
            defined_priv: dict[str, int] = {}
            imported: dict[str, int] = {}
            for node in tree.body:
                if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name.startswith("_"):
                    defined_priv[node.name] = node.lineno
                elif isinstance(node, ast.Import):
                    for a in node.names:
                        mod_root = a.name.split(".")[0]
                        self.assertNotIn(mod_root, forbidden_39_modules, f"Python 3.9+ module in {rel}")
                        imported[a.asname or mod_root] = node.lineno
                elif isinstance(node, ast.ImportFrom) and node.module != "__future__":
                    if node.module:
                        self.assertNotIn(node.module.split(".")[0], forbidden_39_modules, f"Python 3.9+ module in {rel}")
                    for a in node.names:
                        imported[a.asname or a.name] = node.lineno
            used: set[str] = set()
            for node in ast.walk(tree):
                if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Load):
                    used.add(node.id)
                elif isinstance(node, ast.Attribute):
                    self.assertNotIn(node.attr, forbidden_39_attrs, f"Python 3.9+ '.{node.attr}' in {rel}")
            for name, ln in imported.items():
                self.assertIn(name, used, f"Unused Python import '{name}' in {rel}:{ln}")
            for name, ln in defined_priv.items():
                self.assertIn(name, used, f"Unused Python helper '{name}' in {rel}:{ln}")

        # TypeScript 0 unused named imports + 0 completely dead exports
        ts_root = REPO_ROOT / "plugin"
        ts_files = [
            p for p in sorted(ts_root.rglob("*"))
            if p.suffix in (".ts", ".tsx") and "node_modules" not in p.parts
        ]
        all_ts = {p: p.read_text(encoding="utf-8") for p in ts_files}
        entrypoints = {Path("index.client.tsx"), Path("index.server.ts")}
        for p, txt in all_ts.items():
            rel = p.relative_to(ts_root)
            body = re.sub(r'(?m)^import\s+[\s\S]*?from\s+["\'][^"\']+["\'];?\s*$', "", txt)
            for m in re.finditer(r'import\s+(?:type\s+)?\{([^}]+)\}\s+from\s+["\'][^"\']+["\']', txt):
                for sp in (s.strip() for s in m.group(1).split(",") if s.strip()):
                    local = re.split(r"\s+as\s+", re.sub(r"^type\s+", "", sp).strip())[-1].strip()
                    if local:
                        self.assertIsNotNone(
                            re.search(rf"\b{re.escape(local)}\b", body),
                            f"Unused TypeScript import '{local}' in plugin/{rel}",
                        )
            if rel not in entrypoints and "tests" not in p.parts:
                for m in re.finditer(
                    r"(?m)^export\s+(?:async\s+)?(?:function|const|let|type|interface|class)\s+([A-Za-z0-9_]+)\b",
                    txt,
                ):
                    sym = m.group(1)
                    total_hits = sum(len(re.findall(rf"\b{re.escape(sym)}\b", otxt)) for otxt in all_ts.values())
                    self.assertGreater(total_hits, 1, f"Unreferenced dead export '{sym}' in plugin/{rel}")


if __name__ == "__main__":
    unittest.main()
