import { randomUUID } from "node:crypto";
import { closeSync, fchmodSync, fsyncSync, lstatSync, openSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { basename, dirname, join } from "node:path";

export function writeTextFileAtomicSync(target: string, text: string, mode?: number): void {
  const previous = lstatSync(target, { throwIfNoEntry: false });
  if (previous && !previous.isFile()) throw new Error("Expected a regular file");
  const temp = join(dirname(target), `.${basename(target)}.tmp-${randomUUID()}`);
  const fd = openSync(temp, "wx", mode ?? (previous ? 0o600 : 0o666));
  let renamed = false;
  try {
    try {
      const bytes = Buffer.from(text, "utf8");
      for (let offset = 0; offset < bytes.length; ) {
        const written = writeSync(fd, bytes, offset, bytes.length - offset);
        if (!written) throw new Error("Atomic file write made no progress");
        offset += written;
      }
      const finalMode = mode ?? (previous && previous.mode & 0o7777);
      if (process.platform !== "win32" && finalMode !== undefined) fchmodSync(fd, finalMode);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, target);
    renamed = true;
  } finally {
    if (!renamed) unlinkSync(temp);
  }
}
