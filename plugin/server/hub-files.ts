import { lstatSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { sanitizeKitProfile } from "../shared/contracts.ts";
import { writeTextFileAtomicSync } from "./atomic-fs.ts";
import { KitValidationError } from "./hub-types.ts";
import type { HubProfile } from "./hub-types.ts";

export const SKILL_DIR_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SKILL_PLACEHOLDER_RE = /\{\{SKILL_PATH:([A-Za-z0-9][A-Za-z0-9._-]{0,63})\}\}/g;
const IGNORED_SKILL_DIRS = new Set(["__pycache__"]);
const IGNORED_SKILL_FILES = new Set([".DS_Store"]);
const IGNORED_SKILL_SUFFIXES = [".pyc", ".pyo"];

const fatalUtf8 = new TextDecoder("utf-8", { fatal: true });

function decodeStrictUtf8(bytes: Buffer, label: string): string {
  try {
    return fatalUtf8.decode(bytes);
  } catch {
    throw Error(`Invalid UTF-8 file in Hub snapshot: ${label}`);
  }
}

export function readRegularUtf8(path: string, label: string): string {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw Error(`Refusing non-regular file for ${label}`);
  }
  return decodeStrictUtf8(readFileSync(path), label);
}

export function assertDirNotSymlink(path: string, label: string): void {
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) {
      throw Error(`Refusing symlink for ${label}`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code === "ENOENT") return;
    throw err;
  }
}

function collectSkillFiles(skillsRoot: string, relPrefix: string, out: Record<string, string>): void {
  const currentDir = join(skillsRoot, ...relPrefix.split("/"));
  const dirStat = lstatSync(currentDir);
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw Error(`Refusing symlink or non-directory in skills: ${relPrefix}`);
  }
  const entries = readdirSync(currentDir).sort();
  for (const name of entries) {
    if (!name || name === "." || name === ".." || name.includes("/") || name.includes("\\") || name.includes(":")) {
      throw Error(`Unsafe skill entry name: ${name}`);
    }
    const full = join(currentDir, name);
    const stat = lstatSync(full);
    if (stat.isSymbolicLink()) {
      throw Error(`Refusing symlink inside skills: ${relPrefix}/${name}`);
    }
    const rel = posix.join(relPrefix, name);
    if (stat.isDirectory()) {
      if (IGNORED_SKILL_DIRS.has(name)) continue;
      collectSkillFiles(skillsRoot, rel, out);
    } else if (stat.isFile()) {
      if (IGNORED_SKILL_FILES.has(name) || IGNORED_SKILL_SUFFIXES.some((suffix) => name.endsWith(suffix))) {
        continue;
      }
      out[rel] = decodeStrictUtf8(readFileSync(full), `skills/${rel}`);
    }
  }
}

export function collectOptionalSkills(skillsRoot: string): { files: Record<string, string>; skills: string[] } {
  let rootStat: ReturnType<typeof lstatSync>;
  try {
    rootStat = lstatSync(skillsRoot);
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code === "ENOENT") {
      return { files: {}, skills: [] };
    }
    throw err;
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw Error("Refusing symlink or non-directory for skills/");
  }
  const files: Record<string, string> = {};
  const topEntries = readdirSync(skillsRoot).sort();
  for (const name of topEntries) {
    if (IGNORED_SKILL_DIRS.has(name) || IGNORED_SKILL_FILES.has(name)) continue;
    const full = join(skillsRoot, name);
    const stat = lstatSync(full);
    if (stat.isSymbolicLink()) {
      throw Error(`Refusing symlink inside skills: ${name}`);
    }
    if (!stat.isDirectory()) {
      throw Error(`Skill path must stay inside a valid skill directory: ${name}`);
    }
    if (!SKILL_DIR_RE.test(name)) {
      throw Error(`Invalid skill directory name: ${name}`);
    }
    collectSkillFiles(skillsRoot, name, files);
  }
  const skills = Object.keys(files)
    .filter((rel) => {
      const parts = rel.split("/");
      return parts.length === 2 && parts[1] === "SKILL.md";
    })
    .map((rel) => rel.split("/")[0])
    .sort();
  return { files, skills };
}

export function collectAllSkills(skillsRoot: string): { files: Record<string, string>; skills: string[] } {
  const rootStat = lstatSync(skillsRoot);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw Error("Refusing symlink or non-directory for skills/");
  }
  const { files, skills } = collectOptionalSkills(skillsRoot);
  if (skills.length === 0) {
    throw Error("Hub snapshot requires at least one skills/<name>/SKILL.md");
  }
  return { files, skills };
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
}

export function profilesCanonicallyEqual(a: HubProfile, b: HubProfile): boolean {
  try {
    return stableStringify(sanitizeKitProfile(a)) === stableStringify(sanitizeKitProfile(b));
  } catch {
    return stableStringify(a) === stableStringify(b);
  }
}

export function normalizeSkillMd(raw: string): string {
  const lf = String(raw ?? "").replace(/\r\n?/g, "\n");
  return lf.endsWith("\n") ? lf : `${lf}\n`;
}

function isExecutableSkillScript(rel: string): boolean {
  const parts = rel.split("/");
  if (parts.length < 3) return false;
  const middle = parts.slice(1, -1);
  const fileName = parts[parts.length - 1].toLowerCase();
  return middle.includes("scripts") && (fileName.endsWith(".py") || fileName.endsWith(".sh"));
}

export function extractSkillDescription(skillMd: string | undefined): string | undefined {
  if (!skillMd) return undefined;
  const normalized = skillMd.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  if (lines.length < 3 || lines[0].trim() !== "---") return undefined;
  let endIdx = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === "---") {
      endIdx = i;
      break;
    }
  }
  if (endIdx < 0) return undefined;
  let capturing = false;
  let value = "";
  for (let i = 1; i < endIdx; i++) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const match = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(line);
    if (match && !/^\s/.test(line)) {
      if (capturing) break;
      if (match[1] === "description") {
        capturing = true;
        const rest = match[2].trim();
        value = rest === "|" || rest === ">" || rest === "|-" || rest === ">-" ? "" : rest;
      }
    } else if (capturing) {
      value = value ? `${value} ${line.trim()}` : line.trim();
    }
  }
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1).trim() || undefined;
  }
  return trimmed;
}

export function extractSkillCompanionFiles(files: Record<string, string>, skillName: string): string[] {
  const prefix = `${skillName}/`;
  const skillMdPath = `${skillName}/SKILL.md`;
  return Object.keys(files)
    .filter((rel) => rel.startsWith(prefix) && rel !== skillMdPath)
    .map((rel) => rel.slice(prefix.length))
    .sort();
}

export function extractReferencedSkillsFromPrompt(prompt: string): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  const re = new RegExp(SKILL_PLACEHOLDER_RE.source, "g");
  let match: RegExpExecArray | null;
  while ((match = re.exec(prompt)) !== null) {
    const name = match[1];
    if (name && !seen.has(name)) {
      seen.add(name);
      names.push(name);
    }
  }
  return names;
}

export function writeSkillFilesFromMemory(
  skillsRoot: string,
  skillName: string,
  sourceFiles: Record<string, string>,
): void {
  const prefix = `${skillName}/`;
  const matching = Object.keys(sourceFiles)
    .filter((rel) => rel.startsWith(prefix))
    .sort();
  if (matching.length === 0) return;
  assertDirNotSymlink(skillsRoot, "skills/");
  mkdirSync(skillsRoot, { recursive: true });
  const skillDir = join(skillsRoot, skillName);
  assertDirNotSymlink(skillDir, `skills/${skillName}`);
  mkdirSync(skillDir, { recursive: true });

  for (const rel of matching) {
    const parts = rel.split("/");
    if (parts.some((seg) => !seg || seg === "." || seg === ".." || seg.includes("\\") || seg.includes(":"))) {
      throw new KitValidationError(`Unsafe skill file path: ${rel}`);
    }
    const dest = join(skillsRoot, ...parts);
    const parent = dirname(dest);
    assertDirNotSymlink(parent, `skills/${parts.slice(0, -1).join("/")}`);
    mkdirSync(parent, { recursive: true });
    assertDirNotSymlink(dest, `skills/${rel}`);
    writeTextFileAtomicSync(dest, sourceFiles[rel], isExecutableSkillScript(rel) ? 0o755 : undefined);
  }
}

export function removeSkillDirSafe(
  skillsRoot: string,
  skillName: string,
): { ok: true } | { ok: false; message: string } {
  if (!SKILL_DIR_RE.test(skillName)) {
    return { ok: false, message: `非法技能名称：${skillName}` };
  }
  const skillDir = join(skillsRoot, skillName);
  let stat: ReturnType<typeof lstatSync> | null = null;
  try {
    stat = lstatSync(skillDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code !== "ENOENT") throw err;
  }
  if (stat) {
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      return { ok: false, message: `拒绝删除非目录或软链接技能：${skillName}` };
    }
    rmSync(skillDir, { recursive: true, force: true });
  }
  return { ok: true };
}
