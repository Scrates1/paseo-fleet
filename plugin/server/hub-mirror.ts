import { randomUUID } from "node:crypto";
import { existsSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { GIT_REV_RE, worktreeLocks, withMirrorWriteLock, withKeyLock } from "./hub-cache.ts";
import { runGit } from "./hub-git.ts";
import { assertDirNotSymlink } from "./hub-files.ts";

export async function atomicSwapMirrorDir(
  key: string,
  mirrorRoot: string,
  slug: string,
  stagingDir: string,
  checkoutDir: string,
): Promise<void> {
  const backupDir = join(mirrorRoot, `.${slug}.bak-${randomUUID()}`);
  await withMirrorWriteLock(key, () =>
    withKeyLock(worktreeLocks, key, async () => {
      assertDirNotSymlink(mirrorRoot, "mirrorRoot");
      assertDirNotSymlink(checkoutDir, "mirror checkout");
      let movedExisting = false;
      if (existsSync(checkoutDir)) {
        renameSync(checkoutDir, backupDir);
        movedExisting = true;
      }
      try {
        renameSync(stagingDir, checkoutDir);
      } catch (swapErr) {
        if (movedExisting && existsSync(backupDir)) {
          try {
            renameSync(backupDir, checkoutDir);
          } catch {
            // Best-effort restore.
          }
        }
        throw swapErr;
      }
      if (movedExisting) {
        try {
          rmSync(backupDir, { recursive: true, force: true });
        } catch {
          // Best-effort cleanup of previous mirror backup.
        }
      }
    }),
  );
}

export function isMissingKitError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const failure = err as Record<string, unknown>;
  if (failure.code === "ENOENT") return true;
  const msg = String(failure.message ?? "");
  return /Hub snapshot requires at least one skills\/<name>\/SKILL\.md/.test(msg);
}

export async function resetFetchedCheckout(gitBin: string, checkoutDir: string) {
  const revOut = (await runGit(gitBin, ["-C", checkoutDir, "rev-parse", "HEAD", "FETCH_HEAD^{commit}"], 15_000)).trim();
  const [headSha, fetchHeadSha] = revOut.split(/\r?\n/).map((s) => s.trim());
  let needsReset = !headSha || !fetchHeadSha || headSha !== fetchHeadSha;
  if (!needsReset) {
    const dirtyOut = (
      await runGit(gitBin, ["-C", checkoutDir, "status", "--porcelain", "--untracked-files=all", "--ignored"], 10_000)
    ).trim();
    if (dirtyOut.length > 0) needsReset = true;
  }
  if (needsReset) {
    await runGit(gitBin, ["-C", checkoutDir, "reset", "--hard", "FETCH_HEAD^{commit}"]);
    await runGit(gitBin, ["-C", checkoutDir, "clean", "-fdx"]);
  }
  const rev =
    fetchHeadSha && GIT_REV_RE.test(fetchHeadSha)
      ? fetchHeadSha
      : (await runGit(gitBin, ["-C", checkoutDir, "rev-parse", "HEAD"], 15_000)).trim();
  return rev;
}
