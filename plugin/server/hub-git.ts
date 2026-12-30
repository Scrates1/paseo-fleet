import { execFile } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { KitPublishErrorCode } from "../shared/contracts.ts";

const execFileAsync = promisify(execFile);

export function isOriginUrlExactMatch(checkoutDir: string, repository: string): boolean {
  try {
    const configPath = join(checkoutDir, ".git", "config");
    const stat = lstatSync(configPath);
    if (stat.isSymbolicLink() || !stat.isFile()) return false;
    const text = readFileSync(configPath, "utf8");
    let inOrigin = false;
    let foundUrl: string | null = null;
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#") || line.startsWith(";")) continue;
      if (line.startsWith("[")) {
        inOrigin = line === '[remote "origin"]';
        continue;
      }
      if (!inOrigin) continue;
      const match = /^url\s*=\s*(.+)$/.exec(line);
      if (match) {
        if (foundUrl !== null) return false;
        const val = match[1].trim();
        if (val.startsWith('"') || val.startsWith("'") || val.includes("\\")) return false;
        foundUrl = val;
      }
    }
    return foundUrl === repository;
  } catch {
    return false;
  }
}

function gitEnv(args: readonly string[]): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "never",
    SSH_ASKPASS_REQUIRE: "never",
    GIT_OPTIONAL_LOCKS: "0",
    LC_MESSAGES: "C",
    LANGUAGE: "C",
  };
  delete env.LC_ALL;
  // A damaged mirror (e.g. invalid HEAD) must never fall back to a parent checkout.
  if (args[0] === "-C" && args[1]) {
    const parent = dirname(resolve(args[1]));
    env.GIT_CEILING_DIRECTORIES = [parent, env.GIT_CEILING_DIRECTORIES].filter(Boolean).join(delimiter);
  }
  if (process.platform !== "win32" && !env.GIT_SSH_COMMAND) {
    env.GIT_SSH_COMMAND = "ssh -o BatchMode=yes -o ConnectTimeout=10";
  }
  return env;
}

export async function runGit(gitBin: string, args: string[], timeoutMs = 45000): Promise<string> {
  const { stdout } = await execFileAsync(
    gitBin,
    ["-c", "protocol.ext.allow=never", "-c", "http.lowSpeedLimit=1000", "-c", "http.lowSpeedTime=8", ...args],
    {
      env: gitEnv(args),
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    },
  );
  return String(stdout ?? "");
}

export function gitStderrFromError(err: unknown): { stderr: string; killed: boolean } {
  if (!err || typeof err !== "object") {
    return { stderr: String(err ?? ""), killed: false };
  }
  const failure = err as Record<string, unknown>;
  const stderr = [failure.stderr, failure.stdout, failure.message]
    .filter((v) => typeof v === "string" && v.length > 0)
    .join("\n");
  const killed = Boolean(failure.killed || failure.code === "ETIMEDOUT");
  return { stderr, killed };
}

export function classifyGitPushError(stderr: string, killed: boolean): { code: KitPublishErrorCode; message: string } {
  if (
    /non-fast-forward|fetch first|\[rejected\].*(?:non-fast-forward|fetch first)|updates were rejected because the (?:remote contains work|tip of your current branch is behind)/i.test(
      stderr,
    )
  ) {
    return {
      code: "CONFLICT",
      message: "远端仓库已有新提交，为避免覆盖他人修改，本次提交已中止",
    };
  }
  if (/protected branch|GH006|pre-receive hook declined|cannot push to protected|required status check/i.test(stderr)) {
    return {
      code: "PROTECTED_BRANCH",
      message: "目标分支受保护规则限制，中枢无权直接推送，请通过 PR 提交或调整分支权限",
    };
  }
  if (
    /permission denied|authentication failed|could not read username|access denied|repository not found|write access to repository not granted|the requested url returned error:\s*40[13]|http\s+40[13]|read-only|not permitted|permission to .* denied/i.test(
      stderr,
    )
  ) {
    return {
      code: "AUTH_FAILED",
      message: "当前中枢没有该 Git 仓库的写入凭据或推送权限，请检查 SSH 密钥 / Git 凭据",
    };
  }
  if (
    killed ||
    /ETIMEDOUT|timed out|could not resolve host|failed to connect|network is unreachable|connection refused|connection reset|unable to access/i.test(
      stderr,
    )
  ) {
    return {
      code: "NETWORK_ERROR",
      message: "连接远端 Git 仓库超时或网络不可达，请稍后重试",
    };
  }
  return {
    code: "PUSH_FAILED",
    message: "推送至远端 Git 仓库失败，请检查中枢机 Git 状态与远端仓库设置",
  };
}

export async function resolveCommitAuthorArgs(
  gitBin: string,
  repoDir: string,
): Promise<{ args: string[]; usedFallback: boolean }> {
  let userName = "";
  let userEmail = "";
  try {
    const out = await runGit(gitBin, ["-C", repoDir, "config", "--get-regexp", "^user\\.(name|email)$"], 3000);
    for (const rawLine of out.split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;
      const spaceIdx = trimmed.search(/\s/);
      if (spaceIdx <= 0) continue;
      const k = trimmed.slice(0, spaceIdx).toLowerCase();
      const v = trimmed.slice(spaceIdx).trim();
      if (k === "user.name") userName = v;
      else if (k === "user.email") userEmail = v;
    }
  } catch {
    userName = "";
    userEmail = "";
  }
  const args: string[] = ["-c", "commit.gpgsign=false"];
  let usedFallback = false;
  if (!userName) {
    args.push("-c", "user.name=Paseo Fleet Hub");
    usedFallback = true;
  }
  if (!userEmail) {
    args.push("-c", "user.email=hub@paseo-fleet.local");
    usedFallback = true;
  }
  return { args, usedFallback };
}
