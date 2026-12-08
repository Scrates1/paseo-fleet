import { promoteWriteCheckout } from "./hub-write-checkout.ts";
import type { WriteCheckout } from "./hub-write-checkout.ts";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtendsConfig, ExtendsLocale } from "../shared/contracts.ts";
import { DEFAULT_UPSTREAM_BRANCH, DEFAULT_UPSTREAM_REPOSITORY } from "../shared/settings.ts";
import { writeTextFileAtomicSync } from "./atomic-fs.ts";
import { UpstreamFetchError, KitValidationError } from "./hub-types.ts";
import type { InitHubKitOptions, InitHubKitResult, HubProfile, UpstreamMirrorResult } from "./hub-types.ts";
import { GIT_REV_RE, cacheGeneration, writeProbeGeneration, fetchLocks, withKeyLock } from "./hub-cache.ts";
import { runGit, gitStderrFromError, classifyGitPushError, resolveCommitAuthorArgs } from "./hub-git.ts";
import { readRegularUtf8, assertDirNotSymlink, collectAllSkills } from "./hub-files.ts";
import { validateExtendsObject, validateLayerProfiles, readRawLayerFromCheckout } from "./hub-layer.ts";
import { composeLayeredSnapshot } from "./hub-snapshot.ts";
import { ensureUpstreamMirror } from "./hub-upstream.ts";
import { KitWriteError } from "./hub-write-error.ts";

const STARTER_SKILL_MD_EN = `---
name: workspace-guide
description: Shared team workflow and coding guidelines synced across all Paseo hosts.
---

# Workspace Guide

Edit this starter skill or create new skills directly in **Paseo Fleet → Shared Skills** to share workflows, checklists, and scripts across all your connected devices.

- Keep shared conventions concise and actionable.
- Add companion files under \`references/\` or executable scripts under \`scripts/\` in your Git repository when needed.
`;

const STARTER_SKILL_MD_ZH = `---
name: workspace-guide
description: 跨设备共享的团队工作流与编码规范。
---

# Workspace Guide

可在 **Paseo Fleet → 共享技能** 中直接编辑此起步技能或新增技能，将工作流、检查清单与脚本同步至所有已配对设备。

- 保持共享规范简洁、可执行。
- 如需附属参考文档或可执行脚本，可在 Git 仓库对应技能的 \`references/\` 或 \`scripts/\` 目录中添加。
`;

export async function initHubKit(options: InitHubKitOptions): Promise<InitHubKitResult> {
  const {
    repository,
    branch,
    mode = "extends",
    locale = "en",
    upstreamRepository,
    upstreamBranch,
    starterProfile,
    cacheTtlMs = 30_000,
    gitBin = "git",
    allowLocalForTesting = false,
  } = options;
  const mirrorRoot = options.mirrorRoot ?? join(homedir(), ".paseo-shared", "hub-mirror");
  const key = `${mirrorRoot}\0${repository}\0${branch}`;
  const capturedGen = cacheGeneration;
  const capturedProbeGen = writeProbeGeneration;

  let extendsCfg: ExtendsConfig | null = null;
  if (mode === "extends") {
    try {
      extendsCfg = validateExtendsObject(
        {
          repository: upstreamRepository ?? DEFAULT_UPSTREAM_REPOSITORY,
          branch: upstreamBranch ?? DEFAULT_UPSTREAM_BRANCH,
          locale,
        },
        repository,
        allowLocalForTesting,
      );
    } catch (err) {
      return {
        ok: false,
        code: "VALIDATION_ERROR",
        message: String((err as Error | null)?.message ?? "上游共享套件配置校验失败"),
      };
    }
  }

  return withKeyLock(fetchLocks, key, async () => {
    const slug = createHash("sha256").update(`${repository}\0${branch}`).digest("hex").slice(0, 12);
    const checkoutDir = join(mirrorRoot, slug);
    const stagingDir = join(mirrorRoot, `.${slug}.init-${randomUUID()}`);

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
      assertDirNotSymlink(mirrorRoot, "mirrorRoot");
      mkdirSync(mirrorRoot, { recursive: true, mode: 0o700 });
      assertDirNotSymlink(checkoutDir, "mirror checkout");

      // Step 0: In extends mode, validate & fetch upstream FIRST before touching private repo.
      let upstreamResult: UpstreamMirrorResult | null = null;
      if (extendsCfg) {
        try {
          upstreamResult = await ensureUpstreamMirror(extendsCfg, {
            mirrorRoot,
            gitBin,
            forceRefresh: false,
            cacheTtlMs,
            allowLocalForTesting,
          });
        } catch (err) {
          return {
            ok: false,
            code:
              err instanceof KitValidationError
                ? "VALIDATION_ERROR"
                : err instanceof UpstreamFetchError
                  ? "UPSTREAM_UNREACHABLE"
                  : "NETWORK_ERROR",
            message: String((err as Error | null)?.message ?? "拉取上游共享套件失败，无法完成初始化"),
          };
        }
      }

      await stageInitialCheckout({ gitBin, repository, branch, stagingDir, allowLocalForTesting });

      // Step 2: Seed files (preserving any existing README/LICENSE).
      const profilesPath = join(stagingDir, "profiles.json");
      const skillsRoot = join(stagingDir, "skills");
      assertDirNotSymlink(profilesPath, "profiles.json");
      assertDirNotSymlink(skillsRoot, "skills/");

      seedInitialKit({ extendsCfg, profilesPath, skillsRoot, starterProfile, locale });

      // Step 3: Validate resulting composed kit integrity BEFORE commit.
      try {
        const previewRaw = readRawLayerFromCheckout(stagingDir, repository, branch, "0".repeat(40), {
          role: "private",
          allowLocalForTesting,
        });
        composeLayeredSnapshot(repository, branch, previewRaw, upstreamResult);
      } catch (err) {
        return {
          ok: false,
          code: "VALIDATION_ERROR",
          message: String((err as Error | null)?.message ?? "初始化共享配置内容校验失败"),
        };
      }

      return await commitInitialKit(checkout, upstreamResult, skillsRoot);
    } catch (err) {
      if (err instanceof KitWriteError) return err.result;
      const raw = String((err as Error | null)?.message ?? "")
        .replace(/\s+/g, " ")
        .trim();
      const safeMsg =
        !raw || /password|token|secret|private.?key|authorization|cookie|paseo:\/\//i.test(raw)
          ? "初始化配置仓库失败，请检查中枢机 Git 凭据与权限"
          : raw.slice(0, 240);
      return { ok: false, code: "PUSH_FAILED", message: safeMsg };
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

async function stageInitialCheckout({
  gitBin,
  repository,
  branch,
  stagingDir,
  allowLocalForTesting,
}: {
  gitBin: string;
  repository: string;
  branch: string;
  stagingDir: string;
  allowLocalForTesting: boolean;
}) {
  // Step 1: Probe remote branch existence first (never force-push or overwrite existing kit).
  let lsOut = "";
  try {
    lsOut = await runGit(gitBin, ["ls-remote", "--heads", "--", repository, `refs/heads/${branch}`], 15_000);
  } catch (err) {
    const { stderr, killed } = gitStderrFromError(err);
    const classified = classifyGitPushError(stderr, killed);
    throw new KitWriteError({ ok: false, code: classified.code, message: classified.message });
  }

  const expectedRef = `refs/heads/${branch}`;
  const remoteBranchExists = lsOut.split(/\r?\n/).some((line) => line.trim().split(/\s+/)[1] === expectedRef);

  if (remoteBranchExists) {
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
    const remoteHead = (await runGit(gitBin, ["-C", stagingDir, "rev-parse", "HEAD"], 15_000)).trim();
    let alreadyInitialized = false;
    try {
      if (GIT_REV_RE.test(remoteHead)) {
        const existingRaw = readRawLayerFromCheckout(stagingDir, repository, branch, remoteHead, {
          role: "private",
          allowLocalForTesting,
        });
        alreadyInitialized =
          Boolean(existingRaw.extends) || (existingRaw.profiles.length > 0 && existingRaw.skills.length > 0);
      }
    } catch {
      alreadyInitialized = false;
    }
    if (alreadyInitialized) {
      throw new KitWriteError({
        ok: false,
        code: "CONFLICT",
        message: "该配置仓库已初始化完成，请刷新后直接编辑",
      });
    }
  } else {
    mkdirSync(stagingDir, { recursive: true, mode: 0o700 });
    await runGit(gitBin, ["init", "-b", branch, stagingDir], 15_000);
    await runGit(gitBin, ["-C", stagingDir, "remote", "add", "origin", repository], 10_000);
  }
}

function seedInitialKit({
  extendsCfg,
  profilesPath,
  skillsRoot,
  starterProfile,
  locale,
}: {
  extendsCfg: ExtendsConfig | null;
  profilesPath: string;
  skillsRoot: string;
  starterProfile: InitHubKitOptions["starterProfile"];
  locale: ExtendsLocale | undefined;
}) {
  if (extendsCfg) {
    if (!existsSync(profilesPath)) {
      const profilesDoc = {
        version: 1,
        enable_paseo_tools: true,
        extends: extendsCfg,
        profiles: [],
      };
      writeTextFileAtomicSync(profilesPath, JSON.stringify(profilesDoc, null, 2) + "\n");
    } else {
      let parsedExisting: unknown = null;
      try {
        const existingText = readRegularUtf8(profilesPath, "profiles.json");
        parsedExisting = JSON.parse(existingText.replace(/^\uFEFF/, ""));
      } catch {
        parsedExisting = null;
      }
      if (
        parsedExisting &&
        typeof parsedExisting === "object" &&
        !Array.isArray(parsedExisting) &&
        (parsedExisting as Record<string, unknown>).extends == null
      ) {
        const existingObj = parsedExisting as Record<string, unknown>;
        let preservedProfiles: HubProfile[] = [];
        if (Array.isArray(existingObj.profiles)) {
          try {
            preservedProfiles = validateLayerProfiles(existingObj.profiles, true);
          } catch {
            preservedProfiles = [];
          }
        }
        const mergedDoc: Record<string, unknown> = {
          ...existingObj,
          version: 1,
          enable_paseo_tools:
            typeof existingObj.enable_paseo_tools === "boolean" ? existingObj.enable_paseo_tools : true,
          extends: extendsCfg,
          profiles: preservedProfiles,
        };
        writeTextFileAtomicSync(profilesPath, JSON.stringify(mergedDoc, null, 2) + "\n");
      }
    }
  } else {
    if (!existsSync(profilesPath)) {
      const seedProvider = starterProfile?.provider?.trim() || "codex";
      const seedModel = starterProfile?.model?.trim() || "gpt-5.4";
      const seedProfile: Record<string, unknown> = {
        id: "default_assistant",
        name: locale === "zh-CN" ? "默认助手" : "Default Assistant",
        provider: seedProvider,
        model: seedModel,
        ...(starterProfile?.modeId ? { modeId: starterProfile.modeId } : {}),
        ...(starterProfile?.thinkingOptionId ? { thinkingOptionId: starterProfile.thinkingOptionId } : {}),
        notes:
          locale === "zh-CN"
            ? "由 Paseo Fleet 自动生成的起步角色，可在「Agent 角色」中随时修改、复制或添加更多角色。"
            : "Starter role generated by Paseo Fleet. Edit, duplicate, or add more roles anytime in Agent Roles.",
      };
      const profilesDoc = {
        version: 1,
        enable_paseo_tools: true,
        profiles: [seedProfile],
      };
      writeTextFileAtomicSync(profilesPath, JSON.stringify(profilesDoc, null, 2) + "\n");
    }

    let hasValidSkill = false;
    if (existsSync(skillsRoot)) {
      try {
        const collected = collectAllSkills(skillsRoot);
        hasValidSkill = collected.skills.length > 0;
      } catch {
        hasValidSkill = false;
      }
    }
    if (!hasValidSkill) {
      const starterDir = join(skillsRoot, "workspace-guide");
      mkdirSync(starterDir, { recursive: true });
      writeTextFileAtomicSync(
        join(starterDir, "SKILL.md"),
        locale === "zh-CN" ? STARTER_SKILL_MD_ZH : STARTER_SKILL_MD_EN,
      );
    }
  }
}

async function commitInitialKit(
  checkout: WriteCheckout,
  upstreamResult: UpstreamMirrorResult | null,
  skillsRoot: string,
): Promise<InitHubKitResult> {
  const { gitBin, stagingDir, branch, repository, allowLocalForTesting } = checkout;
  const { args: authorArgs, usedFallback } = await resolveCommitAuthorArgs(gitBin, stagingDir);
  const initPathspecs = existsSync(skillsRoot) ? ["profiles.json", "skills"] : ["profiles.json"];
  await runGit(gitBin, ["-C", stagingDir, "add", "-A", "--", ...initPathspecs], 15_000);
  await runGit(
    gitBin,
    ["-C", stagingDir, ...authorArgs, "commit", "-m", "chore(kit): initialize Paseo Fleet shared config"],
    20_000,
  );
  const newRevision = (await runGit(gitBin, ["-C", stagingDir, "rev-parse", "HEAD"], 15_000)).trim();

  // Step 4: Push strictly without --force.
  try {
    await runGit(gitBin, ["-C", stagingDir, "push", "-u", "origin", `HEAD:refs/heads/${branch}`], 45_000);
  } catch (err) {
    const { stderr, killed } = gitStderrFromError(err);
    const classified = classifyGitPushError(stderr, killed);
    return { ok: false, code: classified.code, message: classified.message };
  }

  // Step 5: Promote to local mirror & warm caches.
  const finalRaw = readRawLayerFromCheckout(stagingDir, repository, branch, newRevision, {
    role: "private",
    allowLocalForTesting,
  });
  const snapshot = composeLayeredSnapshot(repository, branch, finalRaw, upstreamResult);
  await promoteWriteCheckout(checkout, snapshot, usedFallback);
  return {
    ok: true,
    newRevision,
    snapshot,
    gitIdentityFallback: usedFallback,
  };
}
