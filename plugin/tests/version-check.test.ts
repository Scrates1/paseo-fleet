import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import "./setup.ts";
const {
  buildReleaseTagUrl,
  compareSemverToStable,
  compareStableSemver,
  parseAnySemver,
  parseStableSemver,
  PLUGIN_VERSION,
} = await import("../shared/version.ts");
const {
  assertSafePrivateFileTarget,
  buildGitLsRemoteEnv,
  buildPluginUpdateCommand,
  DEFAULT_POSITIVE_CACHE_TTL_MS,
  detectPluginInstallation,
  parseLatestStableTagFromLsRemote,
  PluginVersionChecker,
} = await import("../server/version-check.ts");

const pluginDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(pluginDir, "..");

function createFileSymlink(target: string, path: string): boolean {
  try {
    symlinkSync(target, path, "file");
    return true;
  } catch (error) {
    if (process.platform === "win32" && (error as NodeJS.ErrnoException).code === "EPERM") return false;
    throw error;
  }
}

test("PLUGIN_VERSION matches VERSION, plugin/package.json, docs/index.html, and release.config.json", () => {
  const rootVersion = readFileSync(join(repoRoot, "VERSION"), "utf8").trim();
  const pkgJson = JSON.parse(readFileSync(join(pluginDir, "package.json"), "utf8"));
  const releaseConfig = JSON.parse(readFileSync(join(repoRoot, "release.config.json"), "utf8"));
  const docsHtml = readFileSync(join(repoRoot, "docs", "index.html"), "utf8");

  assert.equal(PLUGIN_VERSION, rootVersion);
  assert.equal(pkgJson.version, rootVersion);
  assert.ok(
    Array.isArray(releaseConfig.versionFiles) &&
      releaseConfig.versionFiles.some((f: any) => f.path === "plugin/shared/version.ts"),
    "release.config.json must synchronize plugin/shared/version.ts on every release",
  );
  assert.ok(
    docsHtml.includes(`>v${rootVersion}<`),
    `docs/index.html must display current release badge v${rootVersion}`,
  );
});

test("parseLatestStableTagFromLsRemote and compareStableSemver sort numerically and ignore pre-releases", () => {
  assert.equal(compareStableSemver("0.10.0", "0.9.9"), 1);
  assert.equal(compareStableSemver("0.1.1", "0.1.2"), -1);
  assert.equal(compareStableSemver("v1.2.3", "1.2.3"), 0);
  assert.equal(parseStableSemver("0.1.2-rc.1"), null);
  assert.equal(parseStableSemver("01.2.3"), null);

  const sampleStdout = [
    "1111111111111111111111111111111111111111\trefs/tags/v0.1.1",
    "2222222222222222222222222222222222222222\trefs/tags/v0.9.0",
    "3333333333333333333333333333333333333333\trefs/tags/v0.10.0",
    "4444444444444444444444444444444444444444\trefs/tags/v0.11.0-rc.1",
    "5555555555555555555555555555555555555555\trefs/tags/v0.11.0-beta.2",
    "6666666666666666666666666666666666666666\trefs/tags/v0.12.0^{}",
    "7777777777777777777777777777777777777777\trefs/tags/nightly",
  ].join("\n");

  assert.equal(parseLatestStableTagFromLsRemote(sampleStdout), "0.10.0");
  assert.equal(parseLatestStableTagFromLsRemote(""), null);
  assert.equal(
    buildReleaseTagUrl("0.10.0"),
    "https://github.com/Scrates1/paseo-fleet/releases/tag/v0.10.0",
  );
});

test("detectPluginInstallation and buildPluginUpdateCommand classify git, registry, npm, custom-id, and local_dir accurately", async () => {
  const work = mkdtempSync(join(tmpdir(), "qa-plugin-install-detect-"));
  try {
    const paseoHome = join(work, "paseo-home");
    mkdirSync(join(paseoHome, "plugins"), { recursive: true });

    // 1. Direct Git install with custom --id matched via remote URL
    writeFileSync(
      join(paseoHome, "plugins", "sources.json"),
      JSON.stringify({
        "team-fleet": {
          kind: "git",
          remote: "https://github.com/Scrates1/paseo-fleet.git",
        },
      }),
    );
    const gitDetected = await detectPluginInstallation(
      {
        config: {
          get: async () => ({
            config: {
              plugins: {
                "team-fleet": { path: join(paseoHome, "plugins", "team-fleet"), enabled: true },
              },
            },
          }),
        },
      },
      { paseoHome },
    );
    assert.deepEqual(gitDetected, { pluginId: "team-fleet", installKind: "managed_git" });
    assert.equal(
      buildPluginUpdateCommand(gitDetected.pluginId, gitDetected.installKind, "0.1.2"),
      "paseo plugin update team-fleet --ref v0.1.2",
    );

    // 2. Registry install
    writeFileSync(
      join(paseoHome, "plugins", "sources.json"),
      JSON.stringify({
        "paseo-fleet": {
          kind: "git",
          remote: "https://github.com/Scrates1/paseo-fleet.git",
          registry: { url: "https://registry.paseo.sh", id: "paseo-fleet" },
        },
      }),
    );
    const regDetected = await detectPluginInstallation(
      {
        config: {
          get: async () => ({
            config: { plugins: { "paseo-fleet": { path: "/managed", enabled: true } } },
          }),
        },
      },
      { paseoHome },
    );
    assert.deepEqual(regDetected, { pluginId: "paseo-fleet", installKind: "managed_registry" });
    assert.equal(
      buildPluginUpdateCommand(regDetected.pluginId, regDetected.installKind, "0.1.2"),
      "paseo plugin update paseo-fleet --yes",
    );

    // 3. Direct npm install
    writeFileSync(
      join(paseoHome, "plugins", "sources.json"),
      JSON.stringify({
        "paseo-fleet": { kind: "npm" },
      }),
    );
    const npmDetected = await detectPluginInstallation({}, { paseoHome });
    assert.deepEqual(npmDetected, { pluginId: "paseo-fleet", installKind: "managed_npm" });
    assert.equal(
      buildPluginUpdateCommand(npmDetected.pluginId, npmDetected.installKind, "0.1.2"),
      "paseo plugin update paseo-fleet --version 0.1.2",
    );

    // 4. Local directory install (in config.plugins, absent from sources.json)
    writeFileSync(join(paseoHome, "plugins", "sources.json"), JSON.stringify({}));
    const localPluginDir = join(work, "dev-checkout", "plugin");
    mkdirSync(localPluginDir, { recursive: true });
    writeFileSync(
      join(localPluginDir, "paseo-plugin.json"),
      JSON.stringify({ id: "paseo-fleet", name: "Paseo Fleet" }),
    );
    const localDetected = await detectPluginInstallation(
      {
        config: {
          get: async () => ({
            config: {
              plugins: {
                "dev-fleet": { path: localPluginDir, enabled: true },
              },
            },
          }),
        },
      },
      { paseoHome },
    );
    assert.deepEqual(localDetected, { pluginId: "dev-fleet", installKind: "local_dir" });
    assert.equal(
      buildPluginUpdateCommand(localDetected.pluginId, localDetected.installKind, "0.1.2"),
      "paseo plugin reload dev-fleet",
    );

    // 5. Command-injection defense on malformed plugin ID
    assert.equal(
      buildPluginUpdateCommand("bad; rm -rf /", "managed_git", "0.1.2"),
      "paseo plugin update paseo-fleet --ref v0.1.2",
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("PluginVersionChecker runs real git ls-remote against bare repo, caches 12h, persists 0600 dismiss state, and silences local_dir", async () => {
  const work = mkdtempSync(join(tmpdir(), "qa-version-checker-git-"));
  try {
    const bareRepo = join(work, "remote.git");
    const seedRepo = join(work, "seed");
    const stateFile = join(work, "state-dir", "plugin-update-state.json");

    mkdirSync(seedRepo, { recursive: true });
    execFileSync("git", ["init", "--bare", bareRepo], { stdio: "ignore" });
    execFileSync("git", ["init", "-b", "main"], { cwd: seedRepo, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "Test Bot"], { cwd: seedRepo, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "bot@example.com"], {
      cwd: seedRepo,
      stdio: "ignore",
    });
    writeFileSync(join(seedRepo, "README.md"), "# test\n");
    execFileSync("git", ["add", "README.md"], { cwd: seedRepo, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "init"], { cwd: seedRepo, stdio: "ignore" });
    execFileSync("git", ["remote", "add", "origin", bareRepo], { cwd: seedRepo, stdio: "ignore" });
    execFileSync("git", ["tag", "v0.1.1"], { cwd: seedRepo, stdio: "ignore" });
    execFileSync("git", ["tag", "v0.1.2-rc.1"], { cwd: seedRepo, stdio: "ignore" });
    execFileSync("git", ["push", "origin", "main", "--tags"], { cwd: seedRepo, stdio: "ignore" });

    let clockMs = Date.parse("2026-12-07T08:00:00.000Z");
    let currentInstallKind: "managed_git" | "local_dir" = "managed_git";

    const checker = new PluginVersionChecker({
      currentVersion: "0.1.1",
      remoteUrl: bareRepo,
      stateFilePath: stateFile,
      now: () => clockMs,
      detectInstall: async () => ({
        pluginId: "paseo-fleet",
        installKind: currentInstallKind,
      }),
    });

    // Only v0.1.1 + v0.1.2-rc.1 exist -> RC is ignored, no update available!
    const initial = await checker.check({});
    assert.equal(initial.latestStableVersion, "0.1.1");
    assert.equal(initial.updateAvailable, false);
    assert.equal(initial.shouldNotify, false);
    assert.equal(initial.fromCache, false);

    // Publish stable v0.1.2 tag to bare repo
    writeFileSync(join(seedRepo, "README.md"), "# v0.1.2\n");
    execFileSync("git", ["commit", "-am", "release 0.1.2"], { cwd: seedRepo, stdio: "ignore" });
    execFileSync("git", ["tag", "v0.1.2"], { cwd: seedRepo, stdio: "ignore" });
    execFileSync("git", ["push", "origin", "main", "--tags"], { cwd: seedRepo, stdio: "ignore" });

    // Within 12h positive TTL -> returns cached 0.1.1 without re-probing
    clockMs += 60_000;
    const cached = await checker.check({});
    assert.equal(cached.fromCache, true);
    assert.equal(cached.latestStableVersion, "0.1.1");

    // Advance past 12h TTL -> automatically re-probes and discovers v0.1.2!
    clockMs += DEFAULT_POSITIVE_CACHE_TTL_MS;
    const found = await checker.check({});
    assert.equal(found.fromCache, false);
    assert.equal(found.latestStableVersion, "0.1.2");
    assert.equal(found.updateAvailable, true);
    assert.equal(found.shouldNotify, true);
    assert.equal(found.updateCommand, "paseo plugin update paseo-fleet --ref v0.1.2");

    // Local directory install mutes `shouldNotify` while keeping `updateAvailable === true`
    currentInstallKind = "local_dir";
    const localMuted = await checker.check({});
    assert.equal(localMuted.updateAvailable, true);
    assert.equal(localMuted.shouldNotify, false);
    assert.equal(localMuted.updateCommand, "paseo plugin reload paseo-fleet");
    currentInstallKind = "managed_git";

    // Dismiss v0.1.2 -> persists atomically with 0600 mode
    const dismissed = await checker.check({}, { dismissVersion: "0.1.2" });
    assert.equal(dismissed.dismissedVersion, "0.1.2");
    assert.equal(dismissed.shouldNotify, false);
    assert.equal(existsSync(stateFile), true);
    if (process.platform !== "win32") {
      const mode = lstatSync(stateFile).mode & 0o777;
      assert.equal(mode, 0o600);
    }

    // Restarting PluginVersionChecker preserves dismissal from disk
    const restarted = new PluginVersionChecker({
      currentVersion: "0.1.1",
      remoteUrl: bareRepo,
      stateFilePath: stateFile,
      now: () => clockMs,
      detectInstall: async () => ({ pluginId: "paseo-fleet", installKind: "managed_git" }),
    });
    const afterRestart = await restarted.check({});
    assert.equal(afterRestart.dismissedVersion, "0.1.2");
    assert.equal(afterRestart.shouldNotify, false);

    // Releasing v0.1.3 automatically notifies again even though v0.1.2 was dismissed!
    execFileSync("git", ["tag", "v0.1.3"], { cwd: seedRepo, stdio: "ignore" });
    execFileSync("git", ["push", "origin", "--tags"], { cwd: seedRepo, stdio: "ignore" });
    const forced013 = await restarted.check({}, { forceRefresh: true });
    assert.equal(forced013.latestStableVersion, "0.1.3");
    assert.equal(forced013.dismissedVersion, "0.1.2");
    assert.equal(forced013.shouldNotify, true);

    // Once user upgrades plugin to 0.1.2 (or 0.1.3), stale dismissedVersion is auto-cleared
    const upgraded = new PluginVersionChecker({
      currentVersion: "0.1.3",
      remoteUrl: bareRepo,
      stateFilePath: stateFile,
      now: () => clockMs,
      detectInstall: async () => ({ pluginId: "paseo-fleet", installKind: "managed_git" }),
    });
    const afterUpgrade = await upgraded.check({});
    assert.equal(afterUpgrade.dismissedVersion, null);
    assert.equal(afterUpgrade.updateAvailable, false);
    assert.equal(afterUpgrade.shouldNotify, false);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("PluginVersionChecker coalesces concurrent probes, enforces 15m offline negative cooldown, self-heals corrupt JSON, and refuses symlinks", async (t) => {
  const work = mkdtempSync(join(tmpdir(), "qa-version-checker-edge-"));
  try {
    const stateFile = join(work, "plugin-update-state.json");
    writeFileSync(stateFile, "{corrupt json!!!");

    let clockMs = 1_000_000;
    let probeCount = 0;
    let shouldFail = false;

    const checker = new PluginVersionChecker({
      currentVersion: "0.1.1",
      stateFilePath: stateFile,
      now: () => clockMs,
      detectInstall: async () => ({ pluginId: "paseo-fleet", installKind: "managed_registry" }),
      probeRemoteTags: async () => {
        probeCount++;
        await new Promise((r) => setTimeout(r, 15));
        if (shouldFail) {
          throw new Error("fatal: unable to access https://token:secret123@github.com/repo.git");
        }
        return "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\trefs/tags/v0.1.2\n";
      },
    });

    // 5 concurrent checks coalesce into 1 underlying probe and self-heal corrupt state file
    const results = await Promise.all([
      checker.check({}),
      checker.check({}),
      checker.check({}),
      checker.check({}),
      checker.check({}),
    ]);
    assert.equal(probeCount, 1);
    for (const r of results) {
      assert.equal(r.latestStableVersion, "0.1.2");
      assert.equal(r.shouldNotify, true);
      assert.equal(r.updateCommand, "paseo plugin update paseo-fleet --yes");
    }

    // Expire positive cache and simulate offline failure -> 15m cooldown & credential redaction
    shouldFail = true;
    clockMs += DEFAULT_POSITIVE_CACHE_TTL_MS + 1_000;
    const failed1 = await checker.check({});
    assert.equal(probeCount, 2);
    assert.ok(failed1.error);
    assert.equal(failed1.fromCache, true);
    assert.doesNotMatch(failed1.error ?? "", /secret123/i);

    // Within 15m negative cooldown -> does NOT hammer git ls-remote again
    clockMs += 60_000;
    const cooldownRes = await checker.check({});
    assert.equal(probeCount, 2);
    assert.equal(cooldownRes.fromCache, true);

    // Explicit `forceRefresh: true` bypasses negative cooldown
    shouldFail = false;
    const manualRecovered = await checker.check({}, { forceRefresh: true });
    assert.equal(probeCount, 3);
    assert.equal(manualRecovered.error, null);
    assert.equal(manualRecovered.latestStableVersion, "0.1.2");

    // Anti-symlink protection: replacing stateFile with a symlink never overwrites symlink target
    await t.test("stored state file symlink", async (t) => {
      const victimFile = join(work, "victim.txt");
      writeFileSync(victimFile, "DO_NOT_TOUCH");
      rmSync(stateFile, { force: true });
      if (!createFileSymlink(victimFile, stateFile)) return t.skip("Windows file symlink privileges unavailable");

      await checker.check({}, { dismissVersion: "0.1.2" });
      assert.equal(readFileSync(victimFile, "utf8"), "DO_NOT_TOUCH");
    });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("Audit regressions: RC/dev currentVersion never crashes, SemVer §11 RC -> stable upgrade notifies, custom --home sources.json inference, disabled entry priority, and URL/PAT redaction", async () => {
  assert.equal(parseAnySemver("0.1.2-rc.1")?.prerelease, "rc.1");
  assert.equal(compareSemverToStable("0.1.2-rc.1", "0.1.1"), 1);
  assert.equal(compareSemverToStable("0.1.2-rc.1", "0.1.2"), -1);

  // 1. Pre-release currentVersion 0.1.2-rc.1 ignores 0.1.1, notifies on stable 0.1.2, and malformed version never throws
  let remoteTags = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\trefs/tags/v0.1.1\n";
  const rcChecker = new PluginVersionChecker({
    currentVersion: "0.1.2-rc.1",
    stateFilePath: null,
    detectInstall: async () => ({ pluginId: "paseo-fleet", installKind: "managed_git" }),
    probeRemoteTags: async () => remoteTags,
  });
  const onOlderStable = await rcChecker.check({}, { forceRefresh: true });
  assert.equal(onOlderStable.updateAvailable, false);
  assert.equal(onOlderStable.shouldNotify, false);

  remoteTags = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\trefs/tags/v0.1.2\n";
  const onFinalStable = await rcChecker.check({}, { forceRefresh: true });
  assert.equal(onFinalStable.updateAvailable, true);
  assert.equal(onFinalStable.shouldNotify, true);

  const malformedChecker = new PluginVersionChecker({
    currentVersion: "custom-dev-snapshot",
    stateFilePath: null,
    detectInstall: async () => ({ pluginId: "paseo-fleet", installKind: "managed_git" }),
    probeRemoteTags: async () => {
      throw new Error("fatal: could not access https://alice:Spring2026!@proxy.corp.local/repo or ghp_1234567890abcdef");
    },
  });
  const malformedRes = await malformedChecker.check({}, { forceRefresh: true });
  assert.equal(malformedRes.updateAvailable, false);
  assert.equal(malformedRes.shouldNotify, false);
  assert.doesNotMatch(malformedRes.error ?? "", /Spring2026|alice|ghp_/);

  // 2. Custom --home without PASEO_HOME env infers <customHome>/plugins/sources.json from entry.path,
  //    and disabled paseo-fleet entry does NOT shadow active custom-ID managed entry
  const work = mkdtempSync(join(tmpdir(), "qa-custom-home-detect-"));
  try {
    const customHome = join(work, "isolated-daemon-home");
    const managedCheckoutDir = join(
      customHome,
      "plugins",
      "fleet-prod",
      "12345678-1234-1234-1234-1234567890ab",
      "checkout",
      "plugin",
    );
    mkdirSync(managedCheckoutDir, { recursive: true });
    writeFileSync(
      join(customHome, "plugins", "sources.json"),
      JSON.stringify({
        "fleet-prod": {
          kind: "git",
          remote: "https://github.com/Scrates1/paseo-fleet.git",
        },
      }),
    );
    const detected = await detectPluginInstallation({
      config: {
        get: async () => ({
          config: {
            plugins: {
              "paseo-fleet": { path: join(work, "old-local-dir"), enabled: false },
              "fleet-prod": { path: managedCheckoutDir, enabled: true },
            },
          },
        }),
      },
    });
    assert.deepEqual(detected, { pluginId: "fleet-prod", installKind: "managed_git" });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("[P1-2] & [P2-1]: PASEO_FLEET_DISABLE_UPDATE_CHECK=1 always disables probes even with custom remoteUrl/probeRemoteTags, buildGitLsRemoteEnv strips LC_ALL & preserves GIT_SSH_COMMAND, and dangling symlinks are rejected", async (t) => {
  const work = mkdtempSync(join(tmpdir(), "qa-version-check-p1-p2-"));
  const prevDisable = process.env.PASEO_FLEET_DISABLE_UPDATE_CHECK;
  try {
    // 1. [P1-2]: PASEO_FLEET_DISABLE_UPDATE_CHECK=1 suppresses checks even when remoteUrl & probeRemoteTags are passed
    process.env.PASEO_FLEET_DISABLE_UPDATE_CHECK = "1";
    const stateFile = join(work, "should-not-exist.json");
    let probeInvocations = 0;
    const disabledChecker = new PluginVersionChecker({
      currentVersion: "0.1.1",
      remoteUrl: "https://example.invalid/paseo-fleet.git",
      stateFilePath: stateFile,
      detectInstall: async () => ({ pluginId: "paseo-fleet", installKind: "managed_git" }),
      probeRemoteTags: async () => {
        probeInvocations++;
        return "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\trefs/tags/v0.9.0\n";
      },
    });
    const disabledRes = await disabledChecker.check({}, { forceRefresh: true });
    assert.equal(probeInvocations, 0, "PASEO_FLEET_DISABLE_UPDATE_CHECK=1 must never run remote tag probe");
    assert.equal(disabledRes.checkDisabled, true);
    assert.equal(disabledRes.updateAvailable, false);
    assert.equal(disabledRes.shouldNotify, false);
    assert.equal(disabledRes.latestStableVersion, null);
    assert.equal(disabledRes.checkedAt, null);
    assert.equal(existsSync(stateFile), false, "disabled checker must not write state file");

    if (prevDisable === undefined) {
      delete process.env.PASEO_FLEET_DISABLE_UPDATE_CHECK;
    } else {
      process.env.PASEO_FLEET_DISABLE_UPDATE_CHECK = prevDisable;
    }

    // 2. [P2-1]: buildGitLsRemoteEnv deletes LC_ALL, sets LC_MESSAGES=C, preserves custom GIT_SSH_COMMAND, and omits accept-new
    const defaultPosixEnv = buildGitLsRemoteEnv({ LC_ALL: "zh_CN.UTF-8", PATH: "/usr/bin" }, "linux");
    assert.equal("LC_ALL" in defaultPosixEnv, false, "LC_ALL must be deleted so LC_MESSAGES=C takes effect");
    assert.equal(defaultPosixEnv.LC_MESSAGES, "C");
    assert.equal(defaultPosixEnv.GIT_SSH_COMMAND, "ssh -o BatchMode=yes -o ConnectTimeout=8");
    assert.doesNotMatch(defaultPosixEnv.GIT_SSH_COMMAND ?? "", /accept-new/i);

    const customSshEnv = buildGitLsRemoteEnv(
      { LC_ALL: "en_US.UTF-8", GIT_SSH_COMMAND: "ssh -F /etc/ssh/corp_config -o BatchMode=yes" },
      "linux",
    );
    assert.equal("LC_ALL" in customSshEnv, false);
    assert.equal(
      customSshEnv.GIT_SSH_COMMAND,
      "ssh -F /etc/ssh/corp_config -o BatchMode=yes",
      "user-configured GIT_SSH_COMMAND must be preserved",
    );

    const winEnv = buildGitLsRemoteEnv({ LC_ALL: "zh_CN.UTF-8" }, "win32");
    assert.equal("LC_ALL" in winEnv, false);
    assert.equal(winEnv.GIT_SSH_COMMAND, undefined);

    const nonexistentDirTarget = join(work, "missing-dir-target");
    const danglingDirLink = join(work, "dangling-dir");
    symlinkSync(nonexistentDirTarget, danglingDirLink, process.platform === "win32" ? "junction" : "dir");
    assert.throws(
      () => assertSafePrivateFileTarget(join(danglingDirLink, "plugin-update-state.json")),
      /Plugin update state directory is unsafe/,
    );

    // 3. [P2-1]: Dangling symlinks (where existsSync returns false!) are caught and rejected by lstatSync
    await t.test("dangling state file symlink", async (t) => {
      const nonexistentVictim = join(work, "dangling-target.json");
      const danglingStateLink = join(work, "dangling-state.json");
      if (!createFileSymlink(nonexistentVictim, danglingStateLink)) return t.skip("Windows file symlink privileges unavailable");
      assert.equal(existsSync(danglingStateLink), false, "sanity: dangling symlink has existsSync === false");
      assert.throws(
        () => assertSafePrivateFileTarget(danglingStateLink),
        /Plugin update state path is unsafe/,
      );

      const danglingChecker = new PluginVersionChecker({
        currentVersion: "0.1.1",
        stateFilePath: danglingStateLink,
        detectInstall: async () => ({ pluginId: "paseo-fleet", installKind: "managed_git" }),
        probeRemoteTags: async () => "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\trefs/tags/v0.1.2\n",
      });
      await danglingChecker.check({}, { dismissVersion: "0.1.2" });
      assert.equal(
        existsSync(nonexistentVictim),
        false,
        "dangling symlink target must never be created on disk",
      );
    });
  } finally {
    if (prevDisable === undefined) {
      delete process.env.PASEO_FLEET_DISABLE_UPDATE_CHECK;
    } else {
      process.env.PASEO_FLEET_DISABLE_UPDATE_CHECK = prevDisable;
    }
    rmSync(work, { recursive: true, force: true });
  }
});
