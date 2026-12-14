import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { GitWriteProbeResult, ProbeGitWriteAccessOptions } from "./hub-types.ts";
import {
  WRITE_PROBE_OK_TTL_MS,
  WRITE_PROBE_FAIL_TTL_MS,
  writeProbeGeneration,
  writeProbeCache,
  inFlightWriteProbes,
  writeProbeLocks,
  withMirrorReadLock,
  withKeyLock,
} from "./hub-cache.ts";
import { runGit, gitStderrFromError, classifyGitPushError, resolveCommitAuthorArgs } from "./hub-git.ts";

export async function probeGitWriteAccess(options: ProbeGitWriteAccessOptions): Promise<GitWriteProbeResult> {
  const { repository, branch, forceRefresh = false, gitBin = "git" } = options;
  const mirrorRoot = options.mirrorRoot ?? join(homedir(), ".paseo-shared", "hub-mirror");
  const key = `${mirrorRoot}\0${repository}\0${branch}`;
  const inFlightKey = `${key}\0${gitBin}`;

  if (!forceRefresh) {
    const cached = writeProbeCache.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.result;
    }
    const existing = inFlightWriteProbes.get(inFlightKey);
    if (existing && existing.generation === writeProbeGeneration) {
      return existing.promise;
    }
  } else {
    const existing = inFlightWriteProbes.get(inFlightKey);
    if (existing && existing.generation === writeProbeGeneration) {
      await existing.promise.catch(() => {});
    }
  }

  const capturedProbeGen = writeProbeGeneration;
  const task = withKeyLock(writeProbeLocks, key, async () => {
    if (!forceRefresh) {
      const cached = writeProbeCache.get(key);
      if (cached && cached.expiresAt > Date.now()) {
        return cached.result;
      }
    }
    const slug = createHash("sha256").update(`${repository}\0${branch}`).digest("hex").slice(0, 12);
    const checkoutDir = join(mirrorRoot, slug);
    let mirrorReady = true;
    const result = await withMirrorReadLock(key, async (): Promise<GitWriteProbeResult> => {
      if (!existsSync(join(checkoutDir, ".git"))) {
        mirrorReady = false;
        return {
          writable: false,
          reason: "中枢本地配置源镜像尚未就绪，请先刷新后再编辑",
          readOnlyCode: "UNKNOWN",
          gitIdentityFallback: false,
        };
      }
      const [authorInfo, pushOutcome] = await Promise.all([
        resolveCommitAuthorArgs(gitBin, checkoutDir),
        runGit(
          gitBin,
          ["-C", checkoutDir, "push", "--dry-run", "--no-verify", "origin", `HEAD:refs/heads/${branch}`],
          15_000,
        ).then(
          () => ({ ok: true as const }),
          (err) => ({ ok: false as const, err }),
        ),
      ]);
      const usedFallback = authorInfo.usedFallback;
      if (pushOutcome.ok) {
        return { writable: true, reason: null, readOnlyCode: null, gitIdentityFallback: usedFallback };
      }
      const { stderr, killed } = gitStderrFromError(pushOutcome.err);
      const classified = classifyGitPushError(stderr, killed);
      if (classified.code === "CONFLICT") {
        // Remote authenticated the user and accepted push negotiation before flagging non-fast-forward.
        return { writable: true, reason: null, readOnlyCode: null, gitIdentityFallback: usedFallback };
      }
      if (classified.code === "PROTECTED_BRANCH") {
        return {
          writable: false,
          reason: "当前分支受保护规则限制，中枢无权直接推送，仅支持只读预览",
          readOnlyCode: "PROTECTED_BRANCH",
          gitIdentityFallback: usedFallback,
        };
      }
      if (classified.code === "AUTH_FAILED") {
        return {
          writable: false,
          reason: "当前中枢没有该 Git 仓库的写入权限，仅支持只读预览",
          readOnlyCode: "NO_WRITE_PERMISSION",
          gitIdentityFallback: usedFallback,
        };
      }
      if (classified.code === "NETWORK_ERROR") {
        return {
          writable: false,
          reason: "连接远端 Git 仓库超时或网络不可达，暂时仅支持只读预览",
          readOnlyCode: "NETWORK_UNREACHABLE",
          gitIdentityFallback: usedFallback,
        };
      }
      return {
        writable: false,
        reason: "当前中枢暂无法向该 Git 仓库推送，仅支持只读预览",
        readOnlyCode: "UNKNOWN",
        gitIdentityFallback: usedFallback,
      };
    });

    if (mirrorReady && capturedProbeGen === writeProbeGeneration) {
      writeProbeCache.set(key, {
        expiresAt: Date.now() + (result.writable ? WRITE_PROBE_OK_TTL_MS : WRITE_PROBE_FAIL_TTL_MS),
        result,
      });
    }
    return result;
  });

  inFlightWriteProbes.set(inFlightKey, { promise: task, generation: capturedProbeGen });
  try {
    return await task;
  } finally {
    if (inFlightWriteProbes.get(inFlightKey)?.promise === task) {
      inFlightWriteProbes.delete(inFlightKey);
    }
  }
}
