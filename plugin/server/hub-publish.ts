import { promoteWriteCheckout } from "./hub-write-checkout.ts";
import type { WriteCheckout } from "./hub-write-checkout.ts";
import type { ValidatedPublishOptions, PublishLayers } from "./hub-types.ts";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { PROFILE_ID_RE, sanitizeCommitMessage } from "../shared/contracts.ts";
import type { ExtendsConfig } from "../shared/contracts.ts";
import { writeTextFileAtomicSync } from "./atomic-fs.ts";
import { UpstreamFetchError, KitValidationError } from "./hub-types.ts";
import type {
  PublishHubKitOptions,
  PublishHubKitResult,
  HubProfile,
  RawLayerData,
  UpstreamMirrorResult,
} from "./hub-types.ts";
import {
  GIT_REV_RE,
  cacheGeneration,
  writeProbeGeneration,
  fetchLocks,
  withMirrorReadLock,
  withKeyLock,
} from "./hub-cache.ts";
import { runGit, gitStderrFromError, classifyGitPushError, resolveCommitAuthorArgs } from "./hub-git.ts";
import { assertDirNotSymlink } from "./hub-files.ts";
import { validateExtendsObject, readRawLayerFromCheckout } from "./hub-layer.ts";
import { composeLayeredSnapshot } from "./hub-snapshot.ts";
import { ensureUpstreamMirror } from "./hub-upstream.ts";
import { KitWriteError } from "./hub-write-error.ts";
import { buildProfileOverlay } from "./hub-publish-profiles.ts";
import { applySkillOverlay } from "./hub-publish-skills.ts";
import { verifyRouteRevision } from "./hub-role-routes.ts";

function validateProfilesForSync(
  profiles: readonly Record<string, unknown>[],
  allowEmpty = false,
): asserts profiles is HubProfile[] {
  if (!Array.isArray(profiles) || (!allowEmpty && profiles.length === 0)) {
    throw Error("至少需要保留 1 个共享角色");
  }
  const seen = new Set<string>();
  for (const p of profiles) {
    if (!p || typeof p !== "object" || Array.isArray(p)) {
      throw Error("存在格式无效的角色配置");
    }
    for (const key of ["id", "name", "provider", "model"] as const) {
      if (typeof p[key] !== "string" || !p[key].trim()) {
        throw Error(`角色缺少必填字段 ${key}`);
      }
    }
    if (typeof p.id !== "string" || !PROFILE_ID_RE.test(p.id)) {
      throw Error(`角色 ID 格式不合法：${p.id}`);
    }
    if (seen.has(p.id)) {
      throw Error(`存在重复的角色 ID：${p.id}`);
    }
    seen.add(p.id);
  }
}

function sameExtendsConfig(a: ExtendsConfig | null, b: ExtendsConfig | null): boolean {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  return a.repository === b.repository && a.branch === b.branch && a.locale === b.locale;
}

export async function publishHubKit(options: PublishHubKitOptions): Promise<PublishHubKitResult> {
  const {
    repository,
    branch,
    baseRevision,
    profiles,
    upsertedProfiles,
    deletedProfiles,
    extends: requestedExtends,
    cacheTtlMs = 30_000,
    gitBin = "git",
    allowLocalForTesting = false,
  } = options;
  const mirrorRoot = options.mirrorRoot ?? join(homedir(), ".paseo-shared", "hub-mirror");
  const key = `${mirrorRoot}\0${repository}\0${branch}`;

  if (!GIT_REV_RE.test(baseRevision)) {
    return { ok: false, code: "VALIDATION_ERROR", message: "无效的基准版本哈希" };
  }
  if (profiles !== undefined && (upsertedProfiles !== undefined || deletedProfiles !== undefined)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "不能同时传入全量 profiles 与增量 upsertedProfiles/deletedProfiles",
    };
  }
  try {
    if (profiles !== undefined) {
      validateProfilesForSync(profiles, false);
    }
    if (upsertedProfiles !== undefined) {
      validateProfilesForSync(upsertedProfiles, true);
    }
    if (requestedExtends !== undefined && requestedExtends !== null) {
      validateExtendsObject(requestedExtends, repository, allowLocalForTesting);
    }
  } catch (err) {
    return { ok: false, code: "VALIDATION_ERROR", message: String((err as Error | null)?.message ?? "配置校验失败") };
  }

  const edits: ValidatedPublishOptions = { ...options, profiles, upsertedProfiles };
  const capturedGen = cacheGeneration;
  const capturedProbeGen = writeProbeGeneration;
  return withKeyLock(fetchLocks, key, async () => {
    const slug = createHash("sha256").update(`${repository}\0${branch}`).digest("hex").slice(0, 12);
    const checkoutDir = join(mirrorRoot, slug);
    const stagingDir = join(mirrorRoot, `.${slug}.publish-${randomUUID()}`);
    const checkout = {
      repository,
      branch,
      gitBin,
      allowLocalForTesting,
      key,
      slug,
      mirrorRoot,
      stagingDir,
      checkoutDir,
      cacheTtlMs,
      capturedGen,
      capturedProbeGen,
    };

    try {
      const remoteHead = await stagePublishCheckout(checkout, baseRevision);

      // Step 3: Read current private layer from stagingDir.
      const profilesPath = join(stagingDir, "profiles.json");
      const skillsRoot = join(stagingDir, "skills");
      assertDirNotSymlink(profilesPath, "profiles.json");
      assertDirNotSymlink(skillsRoot, "skills/");

      const layers = await resolvePublishLayers(checkout, edits, profilesPath, remoteHead);

      const { nextUpstreamResult } = layers;
      verifyRouteRevision(edits, layers);
      writePublishOverlay(edits, layers, profilesPath, skillsRoot);

      // Step 4: Validate resulting composed bundle integrity BEFORE commit.
      let validatedPrivateLayer: RawLayerData;
      try {
        validatedPrivateLayer = readRawLayerFromCheckout(stagingDir, repository, branch, remoteHead, {
          role: "private",
          allowLocalForTesting,
        });
        const snapshot = composeLayeredSnapshot(repository, branch, validatedPrivateLayer, nextUpstreamResult);
        if (edits.roleRoutes !== undefined && !snapshot.roleRoutes) {
          throw new KitValidationError("当前工程技能不支持候选配置。");
        }
      } catch (err) {
        return {
          ok: false,
          code: "VALIDATION_ERROR",
          message: String((err as Error | null)?.message ?? "共享套件内容校验失败（至少需保留 1 个角色与 1 个技能）"),
        };
      }

      return await commitAndPushOverlay(
        checkout,
        { remoteHead, validatedPrivateLayer, nextUpstreamResult, commitMessage: options.commitMessage },
        skillsRoot,
      );
    } catch (err) {
      if (err instanceof KitWriteError) return err.result;
      const raw = String((err as Error | null)?.message ?? "")
        .replace(/\s+/g, " ")
        .trim();
      const safeMsg =
        !raw || /password|token|secret|private.?key|authorization|cookie|paseo:\/\//i.test(raw)
          ? "保存共享套件失败，请检查中枢机 Git 配置"
          : raw.slice(0, 240);
      return {
        ok: false,
        code: "PUSH_FAILED",
        message: safeMsg,
      };
    } finally {
      if (existsSync(stagingDir)) {
        try {
          rmSync(stagingDir, { recursive: true, force: true });
        } catch {
          // Best-effort staging cleanup.
        }
      }
    }
  });
}

async function stagePublishCheckout(checkout: WriteCheckout, baseRevision: string) {
  const { mirrorRoot, checkoutDir, key, gitBin, repository, stagingDir, branch } = checkout;
  assertDirNotSymlink(mirrorRoot, "mirrorRoot");
  mkdirSync(mirrorRoot, { recursive: true, mode: 0o700 });
  assertDirNotSymlink(checkoutDir, "mirror checkout");

  // Step 1: Stage isolated working copy (fast local clone + remote fetch when mirror exists, else fresh remote clone).
  let fastStaged = false;
  let hasLocalCheckout = false;
  try {
    const gitStat = lstatSync(join(checkoutDir, ".git"));
    hasLocalCheckout = !gitStat.isSymbolicLink() && (gitStat.isDirectory() || gitStat.isFile());
  } catch {
    hasLocalCheckout = false;
  }
  if (hasLocalCheckout) {
    try {
      await withMirrorReadLock(key, () =>
        runGit(gitBin, ["clone", "--no-hardlinks", "--depth", "1", "--", checkoutDir, stagingDir], 20_000),
      );
      await runGit(gitBin, ["-C", stagingDir, "remote", "set-url", "origin", repository], 10_000);
      await runGit(gitBin, ["-C", stagingDir, "fetch", "--depth", "1", "origin", branch], 30_000);
      await runGit(gitBin, ["-C", stagingDir, "reset", "--hard", "FETCH_HEAD"], 15_000);
      fastStaged = true;
    } catch {
      fastStaged = false;
      if (existsSync(stagingDir)) {
        try {
          rmSync(stagingDir, { recursive: true, force: true });
        } catch {
          // Best-effort cleanup before remote fallback clone.
        }
      }
    }
  }
  if (!fastStaged) {
    try {
      await runGit(gitBin, [
        "clone",
        "--depth",
        "1",
        "--single-branch",
        "--branch",
        branch,
        "--",
        repository,
        stagingDir,
      ]);
    } catch (err) {
      const { stderr, killed } = gitStderrFromError(err);
      const classified = classifyGitPushError(stderr, killed);
      throw new KitWriteError({ ok: false, code: classified.code, message: classified.message });
    }
  }

  // Step 2: Optimistic CAS check against remote HEAD.
  const remoteHead = (await runGit(gitBin, ["-C", stagingDir, "rev-parse", "HEAD"], 15_000)).trim();
  if (!GIT_REV_RE.test(remoteHead)) {
    throw new KitWriteError({ ok: false, code: "PUSH_FAILED", message: "无法解析远端分支最新提交" });
  }
  if (remoteHead !== baseRevision) {
    throw new KitWriteError({
      ok: false,
      code: "CONFLICT",
      message: "远端仓库已有新提交，为避免覆盖他人修改，本次提交已中止",
      remoteRevision: remoteHead,
    });
  }
  return remoteHead;
}

async function resolvePublishLayers(
  checkout: WriteCheckout,
  edits: ValidatedPublishOptions,
  profilesPath: string,
  remoteHead: string,
) {
  const { stagingDir, repository, branch, allowLocalForTesting, mirrorRoot, gitBin, cacheTtlMs } = checkout;
  const { extends: requestedExtends, materializeOnDisconnect } = edits;
  let prevPrivateLayer: RawLayerData | null = null;
  if (existsSync(profilesPath)) {
    try {
      prevPrivateLayer = readRawLayerFromCheckout(stagingDir, repository, branch, remoteHead, {
        role: "private",
        allowLocalForTesting,
      });
    } catch {
      throw new KitWriteError({
        ok: false, code: "VALIDATION_ERROR", message: "原共享配置无法读取，已中止保存以保留继承关系和已有覆盖。",
      });
    }
  }

  const prevExtends: ExtendsConfig | null = prevPrivateLayer?.extends ?? null;
  const nextExtends: ExtendsConfig | null =
    requestedExtends === undefined
      ? prevExtends
      : requestedExtends === null
        ? null
        : validateExtendsObject(requestedExtends, repository, allowLocalForTesting);
  const extendsChanged = !sameExtendsConfig(prevExtends, nextExtends);
  if (extendsChanged && edits.roleRoutes !== undefined) {
    throw new KitWriteError({ ok: false, code: "CONFLICT", message: "请先切换上游，刷新后再编辑角色候选。" });
  }

  // Resolve upstream layers cleanly (offline-safe when extends is unchanged).
  let prevUpstreamResult: UpstreamMirrorResult | null = null;
  let nextUpstreamResult: UpstreamMirrorResult | null = null;

  if (prevExtends !== null && nextExtends === null && materializeOnDisconnect) {
    try {
      prevUpstreamResult = await ensureUpstreamMirror(prevExtends, {
        mirrorRoot,
        gitBin,
        offlineOnly: true,
        allowLocalForTesting,
      });
      if (!prevUpstreamResult) {
        prevUpstreamResult = await ensureUpstreamMirror(prevExtends, {
          mirrorRoot,
          gitBin,
          forceRefresh: false,
          cacheTtlMs,
          allowLocalForTesting,
        });
      }
    } catch (err) {
      throw new KitWriteError({
        ok: false,
        code:
          err instanceof KitValidationError
            ? "VALIDATION_ERROR"
            : err instanceof UpstreamFetchError
              ? "UPSTREAM_UNREACHABLE"
              : "NETWORK_ERROR",
        message: String((err as Error | null)?.message ?? "无法读取上游套件以物化配置，请先联网同步上游后再断开"),
      });
    }
  }

  if (nextExtends !== null) {
    try {
      if (!extendsChanged && edits.roleRoutes === undefined) {
        nextUpstreamResult = await ensureUpstreamMirror(nextExtends, {
          mirrorRoot,
          gitBin,
          offlineOnly: true,
          allowLocalForTesting,
        });
        if (!nextUpstreamResult) {
          nextUpstreamResult = await ensureUpstreamMirror(nextExtends, {
            mirrorRoot,
            gitBin,
            forceRefresh: false,
            cacheTtlMs,
            allowLocalForTesting,
          });
        }
      } else {
        nextUpstreamResult = await ensureUpstreamMirror(nextExtends, {
          mirrorRoot,
          gitBin,
          forceRefresh: edits.roleRoutes !== undefined,
          cacheTtlMs,
          allowLocalForTesting,
        });
      }
    } catch (err) {
      throw new KitWriteError({
        ok: false,
        code:
          err instanceof KitValidationError
            ? "VALIDATION_ERROR"
            : err instanceof UpstreamFetchError
              ? "UPSTREAM_UNREACHABLE"
              : "NETWORK_ERROR",
        message: String((err as Error | null)?.message ?? "拉取上游共享套件失败，无法完成保存"),
      });
    }
  }
  return { prevPrivateLayer, prevExtends, nextExtends, prevUpstreamResult, nextUpstreamResult };
}

async function commitAndPushOverlay(
  checkout: WriteCheckout,
  patch: {
    remoteHead: string;
    validatedPrivateLayer: RawLayerData;
    nextUpstreamResult: UpstreamMirrorResult | null;
    commitMessage?: string;
  },
  skillsRoot: string,
): Promise<PublishHubKitResult> {
  const { gitBin, stagingDir, repository, branch, allowLocalForTesting } = checkout;
  const { remoteHead, validatedPrivateLayer, nextUpstreamResult, commitMessage } = patch;
  const { args: authorArgs, usedFallback } = await resolveCommitAuthorArgs(gitBin, stagingDir);

  const unchanged = async (): Promise<PublishHubKitResult> => {
    const snapshot = composeLayeredSnapshot(repository, branch, validatedPrivateLayer, nextUpstreamResult);
    await promoteWriteCheckout(checkout, snapshot);
    return {
      ok: true,
      unchanged: true,
      previousRevision: remoteHead,
      newRevision: remoteHead,
      snapshot,
      gitIdentityFallback: usedFallback,
    };
  };

  const hasSkillsInIndex =
    (await runGit(gitBin, ["-C", stagingDir, "ls-files", "--", "skills"], 10_000)).trim().length > 0;
  const gitPathspecs = existsSync(skillsRoot) || hasSkillsInIndex ? ["profiles.json", "skills"] : ["profiles.json"];

  // Step 5: Detect no-op changes cleanly (no empty commits).
  const statusOut = (
    await runGit(gitBin, ["-C", stagingDir, "status", "--porcelain", "--", ...gitPathspecs], 15_000)
  ).trim();
  if (!statusOut) {
    return unchanged();
  }

  // Step 6: Stage strictly profiles.json (& skills/ if present or tracked), verify diff scope, and commit.
  await runGit(gitBin, ["-C", stagingDir, "add", "-A", "--", ...gitPathspecs], 15_000);
  const stagedPaths = (
    await runGit(gitBin, ["-C", stagingDir, "-c", "core.quotepath=false", "diff", "--cached", "--name-only"], 15_000)
  )
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (stagedPaths.length === 0) {
    return unchanged();
  }
  for (const rel of stagedPaths) {
    const parts = rel.split("/");
    const allowedPath =
      rel === "profiles.json" ||
      (parts[0] === "skills" && parts.length >= 2 && !parts.includes("..") && !parts.includes("."));
    if (!allowedPath) {
      return {
        ok: false,
        code: "VALIDATION_ERROR",
        message: `检测到越界暂存路径，已中止提交：${rel}`,
      };
    }
  }

  const finalCommitMsg = sanitizeCommitMessage(commitMessage) ?? "chore(kit): update shared profiles and skills";
  await runGit(gitBin, ["-C", stagingDir, ...authorArgs, "commit", "-m", finalCommitMsg], 20_000);
  const newRevision = (await runGit(gitBin, ["-C", stagingDir, "rev-parse", "HEAD"], 15_000)).trim();

  // Step 7: Push strictly without --force.
  try {
    await runGit(gitBin, ["-C", stagingDir, "push", "origin", `HEAD:refs/heads/${branch}`], 45_000);
  } catch (err) {
    const { stderr, killed } = gitStderrFromError(err);
    const classified = classifyGitPushError(stderr, killed);
    let latestRemoteRev: string | undefined;
    if (classified.code === "CONFLICT") {
      try {
        const lsOut = (
          await runGit(gitBin, ["ls-remote", "--heads", "--", repository, `refs/heads/${branch}`], 10_000)
        ).trim();
        const sha = lsOut.split(/\s+/)[0];
        if (sha && GIT_REV_RE.test(sha)) latestRemoteRev = sha;
      } catch {
        // Best-effort remote SHA lookup on push race.
      }
    }
    return {
      ok: false,
      code: classified.code,
      message: classified.message,
      ...(latestRemoteRev ? { remoteRevision: latestRemoteRev } : {}),
    };
  }

  // Step 8: Push succeeded — atomically promote stagingDir to local mirror and warm caches.
  const finalPrivateLayer = readRawLayerFromCheckout(stagingDir, repository, branch, newRevision, {
    role: "private",
    allowLocalForTesting,
  });
  const snapshot = composeLayeredSnapshot(repository, branch, finalPrivateLayer, nextUpstreamResult);
  await promoteWriteCheckout(checkout, snapshot, usedFallback);
  return {
    ok: true,
    unchanged: false,
    previousRevision: remoteHead,
    newRevision,
    snapshot,
    gitIdentityFallback: usedFallback,
  };
}

function writePublishOverlay(
  edits: ValidatedPublishOptions,
  layers: PublishLayers,
  profilesPath: string,
  skillsRoot: string,
) {
  const { nextExtends } = layers;
  const { nextPrivateProfilesArray, workingDisabledProfiles, finalProfileOrder } = buildProfileOverlay(edits, layers);
  const skillOverlay = applySkillOverlay(edits, layers, skillsRoot);

  const sortedDisabledProfiles = [...workingDisabledProfiles].sort();
  const sortedDisabledPrivateSkills = [...skillOverlay.workingDisabledPrivateSkills].sort();
  const sortedDisabledSkills = [...skillOverlay.workingDisabledSkills].sort();
  const engDisabled =
    sortedDisabledPrivateSkills.includes("paseo-engineering") ||
    Boolean(nextExtends && sortedDisabledSkills.includes("paseo-engineering"));
  const routes =
    edits.roleRoutes === undefined
      ? engDisabled
        ? null
        : layers.prevPrivateLayer?.roleRoutes
      : edits.roleRoutes;
  const nextProfilesSanitized = nextPrivateProfilesArray.map((p) => {
    const copy = { ...p };
    delete copy.notes;
    if (copy.enabled === true) delete copy.enabled;
    return copy;
  });
  const profilesDoc: Record<string, unknown> = {
    version: 1,
    enable_paseo_tools: Boolean(edits.enablePaseoTools),
    ...(nextExtends ? { extends: nextExtends } : {}),
    ...(skillOverlay.preservedPrompt !== undefined ? { append_system_prompt: skillOverlay.preservedPrompt } : {}),
    ...(skillOverlay.preservedSkillTargets !== undefined ? { skill_targets: skillOverlay.preservedSkillTargets } : {}),
    ...(finalProfileOrder && finalProfileOrder.length > 0 ? { profile_order: finalProfileOrder } : {}),
    ...(sortedDisabledPrivateSkills.length > 0 ? { disabled_skills: sortedDisabledPrivateSkills } : {}),
    ...(nextExtends && sortedDisabledProfiles.length > 0 ? { disabled_upstream_profiles: sortedDisabledProfiles } : {}),
    ...(nextExtends && sortedDisabledSkills.length > 0 ? { disabled_upstream_skills: sortedDisabledSkills } : {}),
    ...(routes != null ? { role_routes: routes } : {}),
    profiles: nextProfilesSanitized,
  };
  writeTextFileAtomicSync(profilesPath, JSON.stringify(profilesDoc, null, 2) + "\n");
}
