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

    def test_portable_plugin_suite_and_python310_sync_adapter(self) -> None:
        for workflow, linux, windows in (
            ("ci.yml", "hygiene-and-plugin-tests", "sync-adapter-windows"),
            ("release.yml", "verify", "verify-windows"),
        ):
            raw = (REPO_ROOT / ".github" / "workflows" / workflow).read_text(encoding="utf-8")
            for job in (linux, windows):
                with self.subTest(workflow=workflow, job=job):
                    steps = raw.split(f"\n  {job}:\n", 1)[1]
                    steps = re.split(r"^  [\w-]+:$", steps, maxsplit=1, flags=re.MULTILINE)[0]
                    py312, py310 = steps.split('python-version: "3.10"')
                    self.assertIn('python-version: "3.12"', py312)
                    self.assertIn('-p "test_*.py"', py312)
                    self.assertIn('python -B -m unittest discover -s tests -p "test_sync.py"', py310)
                    if job == windows:
                        self.assertIn('node-version: "22"', steps)
                        self.assertIn("npm --prefix plugin run typecheck", steps)
                        suite = steps.split("node --experimental-strip-types --test", 1)[1].split("\n\n")[0]
                        for name in ("contracts", "fleet-model", "kit-model", "remote-ops", "i18n",
                                     "client-hooks", "frame-codec", "coordinator", "version-check",
                                     "ui-schedule-switch"):
                            self.assertIn(f"plugin/tests/{name}.test.ts", suite.split())

    def test_locked_installs_and_required_archive_compiler(self) -> None:
        for workflow, linux, windows in (
            ("ci.yml", "hygiene-and-plugin-tests", "sync-adapter-windows"),
            ("release.yml", "verify", "verify-windows"),
        ):
            raw = (REPO_ROOT / ".github" / "workflows" / workflow).read_text(encoding="utf-8")
            for job in (linux, windows):
                with self.subTest(workflow=workflow, job=job):
                    steps = raw.split(f"\n  {job}:\n", 1)[1]
                    steps = re.split(r"^  [\w-]+:$", steps, maxsplit=1, flags=re.MULTILINE)[0]
                    self.assertIn("npm --prefix plugin ci --no-audit --no-fund", steps)
                    if job == linux:
                        self.assertRegex(steps, r"uses: actions/cache@[0-9a-f]{40} # v")
                        self.assertIn("PASEO_REQUIRE_COMPILER=1", steps)
                        self.assertIn("git archive --format=tar HEAD", steps)
            if workflow == "release.yml":
                publish = raw.split("\n  publish:\n", 1)[1]
                self.assertNotIn("actions/cache@", publish)
                self.assertNotIn("PASEO_REQUIRE_COMPILER", publish)

    def test_workflows_sha_pinned_python38_ast_and_zero_dead_code(self) -> None:
        uses_re = re.compile(r"^\s*-?\s*uses:\s*([^\s#]+)", re.MULTILINE)
        sha_re = re.compile(r"^[^@]+@[0-9a-f]{40}$")
        workflows_dir = REPO_ROOT / ".github" / "workflows"
        wf_paths = sorted(
            list(workflows_dir.glob("*.yml")) + list(workflows_dir.glob("*.yaml"))
        )
        wf_names = {p.name for p in wf_paths}
        self.assertIn("ci.yml", wf_names, "Missing workflow ci.yml")
        self.assertIn("release.yml", wf_names, "Missing workflow release.yml")
        for wf_path in wf_paths:
            wf_name = wf_path.name
            raw = wf_path.read_text(encoding="utf-8")
            self.assertRegex(raw, r"(?m)^permissions:\s*\n\s+contents:\s*read\b")
            self.assertIn("timeout-minutes:", raw)
            if wf_name in ("ci.yml", "release.yml"):
                self.assertIn(
                    "npm --prefix plugin run typecheck",
                    raw,
                    f"{wf_name} must enforce tsc --noEmit gate",
                )
                self.assertIn(
                    "git archive",
                    raw,
                    f"{wf_name} must enforce git archive export-ignore purity gate",
                )
            if wf_name == "ci.yml":
                self.assertIn(
                    "check_code_health.py verify",
                    raw,
                    "ci.yml must enforce check_code_health.py verify gate",
                )
            if wf_name == "release.yml":
                cancel_vals = re.findall(r"(?mi)^\s*cancel-in-progress:\s*(.+?)\s*$", raw)
                self.assertGreaterEqual(
                    len(cancel_vals),
                    1,
                    "release.yml must explicitly declare cancel-in-progress: false",
                )
                for val in cancel_vals:
                    cleaned = val.split("#", 1)[0].strip().lower()
                    self.assertEqual(
                        cleaned,
                        "false",
                        f"release.yml must never allow cancel-in-progress: {val}",
                    )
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

        # Governance baseline files + Dependabot + .gitattributes export-ignore
        governance_files = (
            "AGENTS.md",
            "CONTRIBUTING.md",
            "SECURITY.md",
            ".editorconfig",
            ".gitattributes",
            ".github/CODEOWNERS",
            ".github/dependabot.yml",
        )
        for rel_gov in governance_files:
            gov_path = REPO_ROOT / rel_gov
            self.assertTrue(gov_path.is_file(), f"Missing governance baseline file: {rel_gov}")
            self.assertGreater(gov_path.stat().st_size, 0, f"Empty governance file: {rel_gov}")
        dependabot_raw = (REPO_ROOT / ".github" / "dependabot.yml").read_text(encoding="utf-8")
        self.assertIn(
            "github-actions",
            dependabot_raw,
            ".github/dependabot.yml must monitor github-actions ecosystem",
        )
        gitattributes_raw = (REPO_ROOT / ".gitattributes").read_text(encoding="utf-8")
        for exported_dev_path in (
            ".editorconfig",
            ".gitattributes",
            ".github",
            ".gitignore",
            "AGENTS.md",
            "CONTRIBUTING.md",
            "code-health.json",
            "release.config.json",
            "scripts",
            "tests",
            "plugin/tests",
            "docs/assets",
        ):
            self.assertRegex(
                gitattributes_raw,
                rf"(?m)^{re.escape(exported_dev_path)}\s+export-ignore\b",
                f".gitattributes must mark {exported_dev_path} export-ignore",
            )

        # Relative Markdown links in governance & README docs must resolve on disk
        repo_resolved = REPO_ROOT.resolve()
        md_link_re = re.compile(r'!?\[[^\]]*\]\(([^)]+)\)|(?:href|src)=["\']([^"\']+)["\']')
        for md_name in ("README.md", "README_zh.md", "AGENTS.md", "CONTRIBUTING.md", "SECURITY.md"):
            md_path = REPO_ROOT / md_name
            md_raw = md_path.read_text(encoding="utf-8")
            md_no_fences = re.sub(r"```[\s\S]*?```", "", md_raw)
            md_no_code = re.sub(r"`[^`\r\n]+`", "", md_no_fences)
            for lm in md_link_re.finditer(md_no_code):
                raw_target = (lm.group(1) or lm.group(2) or "").strip()
                if not raw_target or raw_target.startswith(
                    ("http://", "https://", "mailto:", "data:", "#")
                ):
                    continue
                clean_target = raw_target.split()[0].split("#", 1)[0].split("?", 1)[0].strip()
                if not clean_target:
                    continue
                resolved_target = (md_path.parent / clean_target).resolve()
                self.assertTrue(
                    resolved_target == repo_resolved or repo_resolved in resolved_target.parents,
                    f"Markdown link '{raw_target}' in {md_name} escapes repository root",
                )
                self.assertTrue(
                    resolved_target.exists(),
                    f"Broken relative link '{raw_target}' in {md_name}",
                )

        # docs/index.html symmetric I18N en/zh keys, data-i18n coverage & valid local assets
        index_html_path = REPO_ROOT / "docs" / "index.html"
        self.assertTrue(index_html_path.is_file(), "Missing docs/index.html")
        index_html = index_html_path.read_text(encoding="utf-8")
        i18n_match = re.search(
            r"const\s+I18N\s*=\s*\{\s*en:\s*\{([\s\S]*?)\n\s*\},\s*\n\s*zh:\s*\{([\s\S]*?)\n\s*\},?\s*\n\s*\};",
            index_html,
        )
        self.assertIsNotNone(i18n_match, "Could not parse const I18N in docs/index.html")
        assert i18n_match is not None
        i18n_key_re = re.compile(r"(?m)^\s*([A-Za-z0-9_]+)\s*:")
        en_keys = i18n_key_re.findall(i18n_match.group(1))
        zh_keys = i18n_key_re.findall(i18n_match.group(2))
        self.assertGreater(len(en_keys), 0)
        self.assertEqual(len(en_keys), len(set(en_keys)), "Duplicate keys in docs/index.html I18N.en")
        self.assertEqual(len(zh_keys), len(set(zh_keys)), "Duplicate keys in docs/index.html I18N.zh")
        self.assertEqual(
            set(en_keys),
            set(zh_keys),
            f"Asymmetric I18N en/zh keys in docs/index.html: {set(en_keys) ^ set(zh_keys)}",
        )
        dom_i18n_keys = set(re.findall(r'data-i18n=["\']([A-Za-z0-9_]+)["\']', index_html))
        self.assertEqual(
            dom_i18n_keys - set(en_keys),
            set(),
            f"Missing I18N definitions in docs/index.html: {dom_i18n_keys - set(en_keys)}",
        )
        local_assets = set(re.findall(r'["\']((?:\./)?assets/[^"\'?#]+)["\']', index_html))
        self.assertGreater(len(local_assets), 0, "Expected local assets/... references in docs/index.html")
        docs_dir = (REPO_ROOT / "docs").resolve()
        for asset_ref in sorted(local_assets):
            asset_path = (docs_dir / asset_ref).resolve()
            self.assertIn(docs_dir, asset_path.parents, f"Asset path escapes docs/: {asset_ref}")
            self.assertTrue(
                asset_path.is_file(),
                f"Missing local asset referenced in docs/index.html: {asset_ref}",
            )
            self.assertGreater(asset_path.stat().st_size, 0, f"Empty local asset file: {asset_ref}")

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

    def test_code_health_harness_and_architecture_layers_pass(self) -> None:
        cch_path = REPO_ROOT / "scripts" / "check_code_health.py"
        self.assertTrue(cch_path.is_file(), "Missing scripts/check_code_health.py")
        spec = importlib.util.spec_from_file_location("fleet_code_health", cch_path)
        self.assertIsNotNone(spec)
        assert spec is not None and spec.loader is not None
        cch = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cch)

        report = cch.verify_repository(REPO_ROOT)
        self.assertTrue(report["ok"], f"Code health harness failed: {report['violations']}")


if __name__ == "__main__":
    unittest.main()
