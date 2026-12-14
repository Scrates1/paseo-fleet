import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, posix } from "node:path";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";
import {
  PROFILE_ID_RE,
  sanitizeCommitMessage,
  sanitizeKitProfile,
  type DisabledUpstreamProfile,
  type DisabledUpstreamSkill,
  type ExtendsConfig,
  type ExtendsLocale,
  type KitItemOrigin,
  type KitPublishErrorCode,
  type KitReadOnlyCode,
  type KitSkillItem,
  type UpstreamLayerInfo,
  type UpstreamWarningCode,
} from "../shared/contracts.ts";
import {
  canonicalRepoId,
  DEFAULT_UPSTREAM_BRANCH,
  DEFAULT_UPSTREAM_REPOSITORY,
  GIT_BRANCH_INVALID_RE,
  validateExtendsRepositoryUrl,
} from "../shared/settings.ts";
import { EMBEDDED_SYNC_PY } from "./embedded-sync-py.ts";

const execFileAsync = promisify(execFile);
const SKILL_DIR_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SKILL_PLACEHOLDER_RE = /\{\{SKILL_PATH:([A-Za-z0-9][A-Za-z0-9._-]{0,63})\}\}/g;
const IGNORED_SKILL_DIRS = new Set(["__pycache__"]);
const IGNORED_SKILL_FILES = new Set([".DS_Store"]);
const IGNORED_SKILL_SUFFIXES = [".pyc", ".pyo"];
const ALLOWED_SKILL_TARGETS = new Set(["paseo", "antigravity", "codex", "agents"]);
const ALLOWED_EXTENDS_KEYS = new Set(["repository", "branch", "locale"]);
const PROMPT_MARKER_RE = /<!--\s*paseo-shared:(?:start|end)\s*-->/;
const CJK_PROMPT_RE = /[\u4e00-\u9fff]/;
const fatalUtf8 = new TextDecoder("utf-8", { fatal: true });

export type HubInitKind = "empty_repo" | "missing_kit";

export class HubRepoUninitializedError extends Error {
  readonly initKind: HubInitKind;
  constructor(initKind: HubInitKind, message: string) {
    super(message);
    this.name = "HubRepoUninitializedError";
    this.initKind = initKind;
  }
}

export class UpstreamFetchError extends Error {
  readonly repository: string;
  readonly branch: string;
  constructor(repository: string, branch: string, message: string) {
    super(message);
    this.name = "UpstreamFetchError";
    this.repository = repository;
    this.branch = branch;
  }
}

export class KitValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KitValidationError";
  }
}

export function composeRevision(privateRevision: string, upstreamRevision: string | null): string {
  return upstreamRevision ? `${privateRevision}+${upstreamRevision}` : privateRevision;
}

export function formatShortRevision(rev: string): string {
  if (rev.includes("+")) {
    const [p, u] = rev.split("+", 2);
    return `${p.slice(0, 7)}+${u.slice(0, 7)}`;
  }
  return rev.slice(0, 7);
}

export interface StarterProfileSeed {
  provider: string;
  model: string;
  modeId?: string;
  thinkingOptionId?: string | null;
}

export interface InitHubKitOptions {
  repository: string;
  branch: string;
  mode?: "extends" | "minimal";
  locale?: ExtendsLocale;
  upstreamRepository?: string;
  upstreamBranch?: string;
  starterProfile?: StarterProfileSeed | null;
  mirrorRoot?: string;
  cacheTtlMs?: number;
  gitBin?: string;
  allowLocalForTesting?: boolean;
}

export type InitHubKitResult =
  | {
      ok: true;
      newRevision: string;
      snapshot: HubSnapshot;
      gitIdentityFallback: boolean;
    }
  | {
      ok: false;
      code: KitPublishErrorCode;
      message: string;
    };

export interface HubSnapshotBundle {
  version: number;
  enable_paseo_tools: boolean;
  profiles: any[];
  files: Record<string, string>;
  source_revision: string;
  append_system_prompt?: string;
  skill_targets?: string[];
  prompt_locale?: ExtendsLocale;
}

export interface HubSnapshot {
  version: 1;
  repository: string;
  branch: string;
  sourceRevision: string;
  privateRevision?: string;
  fetchedAt: string;
  syncPy: string;
  bundle: HubSnapshotBundle;
  skills: string[];
  payloadSha256: string;
  profileOrigins?: Record<string, KitItemOrigin>;
  skillOrigins?: Record<string, KitItemOrigin>;
  extends?: ExtendsConfig | null;
  upstream?: UpstreamLayerInfo | null;
  disabledUpstreamProfiles?: DisabledUpstreamProfile[];
  disabledUpstreamSkills?: DisabledUpstreamSkill[];
}

export interface CachedMirrorSummary {
  sourceRevision: string | null;
  privateRevision?: string | null;
  profiles?: any[];
  skills?: string[];
  enablePaseoTools?: boolean;
  extends?: ExtendsConfig | null;
  upstream?: UpstreamLayerInfo | null;
}

export interface FetchHubSnapshotOptions {
  repository: string;
  branch: string;
  locale?: ExtendsLocale;
  mirrorRoot?: string;
  forceRefresh?: boolean;
  cacheTtlMs?: number;
  gitBin?: string;
  allowLocalForTesting?: boolean;
}

export interface GitWriteProbeResult {
  writable: boolean;
  reason: string | null;
  readOnlyCode?: KitReadOnlyCode | null;
  gitIdentityFallback: boolean;
}

export interface ProbeGitWriteAccessOptions {
  repository: string;
  branch: string;
  mirrorRoot?: string;
  forceRefresh?: boolean;
  gitBin?: string;
}

export interface PublishHubKitOptions {
  repository: string;
  branch: string;
  baseRevision: string;
  enablePaseoTools: boolean;
  profiles?: Record<string, any>[];
  upsertedProfiles?: Record<string, any>[];
  deletedProfiles?: string[];
  resetProfiles?: string[];
  profileOrder?: string[] | null;
  upsertedSkills: Array<{ name: string; skillMd: string }>;
  deletedSkills: string[];
  resetSkills?: string[];
  disabledUpstreamProfiles?: string[];
  disabledUpstreamSkills?: string[];
  extends?: ExtendsConfig | null;
  materializeOnDisconnect?: boolean;
  commitMessage?: string;
  mirrorRoot?: string;
  cacheTtlMs?: number;
  gitBin?: string;
  allowLocalForTesting?: boolean;
}

export type PublishHubKitResult =
  | {
      ok: true;
      unchanged: boolean;
      previousRevision: string;
      newRevision: string;
      snapshot: HubSnapshot;
      gitIdentityFallback: boolean;
    }
  | {
      ok: false;
      code: KitPublishErrorCode;
      message: string;
      remoteRevision?: string;
    };

const WRITE_PROBE_OK_TTL_MS = 5 * 60_000;
const WRITE_PROBE_FAIL_TTL_MS = 10_000;
const GIT_REV_RE = /^[a-f0-9]{40,64}$/;

let cacheGeneration = 0;
let writeProbeGeneration = 0;
const snapshotCache = new Map<string, { expiresAt: number; snapshot: HubSnapshot }>();
const upstreamFreshCache = new Map<string, { expiresAt: number; fetchedAt: string; revision: string }>();
const upstreamLastFetchedAt = new Map<string, string>();
const writeProbeCache = new Map<string, { expiresAt: number; result: GitWriteProbeResult }>();
const inFlightFetches = new Map<string, { promise: Promise<HubSnapshot>; generation: number }>();
const inFlightForceFetches = new Map<string, { promise: Promise<HubSnapshot>; generation: number }>();
const inFlightWriteProbes = new Map<string, { promise: Promise<GitWriteProbeResult>; generation: number }>();
const fetchLocks = new Map<string, Promise<unknown>>();
const writeProbeLocks = new Map<string, Promise<unknown>>();
const worktreeLocks = new Map<string, Promise<unknown>>();

function buildMirrorKey(mirrorRoot: string, repository: string, branch: string): string {
  return `${mirrorRoot}\0${repository}\0${branch}`;
}

function buildSnapshotCacheKey(
  mirrorRoot: string,
  repository: string,
  branch: string,
  locale?: ExtendsLocale,
): string {
  const base = buildMirrorKey(mirrorRoot, repository, branch);
  return locale ? `${base}\0${locale}` : base;
}

function invalidateSnapshotCacheForMirror(mirrorKey: string): void {
  snapshotCache.delete(mirrorKey);
  const prefix = `${mirrorKey}\0`;
  for (const key of [...snapshotCache.keys()]) {
    if (key.startsWith(prefix)) {
      snapshotCache.delete(key);
    }
  }
}

interface KeyedRwLockState {
  activeReaders: number;
  writerActive: boolean;
  waitingReaders: Array<() => void>;
  waitingWriters: Array<() => void>;
}
const mirrorDirLocks = new Map<string, KeyedRwLockState>();

function getRwState(key: string): KeyedRwLockState {
  let state = mirrorDirLocks.get(key);
  if (!state) {
    state = { activeReaders: 0, writerActive: false, waitingReaders: [], waitingWriters: [] };
    mirrorDirLocks.set(key, state);
  }
  return state;
}

function drainRwWaiters(key: string, state: KeyedRwLockState): void {
  if (!state.writerActive && state.activeReaders === 0) {
    if (state.waitingWriters.length > 0) {
      state.writerActive = true;
      const wakeWriter = state.waitingWriters.shift()!;
      wakeWriter();
      return;
    }
    while (state.waitingReaders.length > 0) {
      state.activeReaders++;
      const wakeReader = state.waitingReaders.shift()!;
      wakeReader();
    }
    if (
      state.activeReaders === 0 &&
      !state.writerActive &&
      state.waitingReaders.length === 0 &&
      state.waitingWriters.length === 0
    ) {
      mirrorDirLocks.delete(key);
    }
  }
}

async function withMirrorReadLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const state = getRwState(key);
  if (state.writerActive || state.waitingWriters.length > 0) {
    await new Promise<void>((resolve) => {
      state.waitingReaders.push(resolve);
    });
  } else {
    state.activeReaders++;
  }
  try {
    return await fn();
  } finally {
    state.activeReaders--;
    drainRwWaiters(key, state);
  }
}

async function withMirrorWriteLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const state = getRwState(key);
  if (state.writerActive || state.activeReaders > 0) {
    await new Promise<void>((resolve) => {
      state.waitingWriters.push(resolve);
    });
  } else {
    state.writerActive = true;
  }
  try {
    return await fn();
  } finally {
    state.writerActive = false;
    drainRwWaiters(key, state);
  }
}

function isOriginUrlExactMatch(checkoutDir: string, repository: string): boolean {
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

async function withKeyLock<T>(map: Map<string, Promise<unknown>>, key: string, fn: () => Promise<T>): Promise<T> {
  const prev = map.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => gate);
  map.set(key, chained);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (map.get(key) === chained) map.delete(key);
  }
}

function gitEnv(): NodeJS.ProcessEnv {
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
  if (process.platform !== "win32" && !env.GIT_SSH_COMMAND) {
    env.GIT_SSH_COMMAND = "ssh -o BatchMode=yes -o ConnectTimeout=10";
  }
  return env;
}

async function runGit(gitBin: string, args: string[], timeoutMs = 45000): Promise<string> {
  const { stdout } = await execFileAsync(
    gitBin,
    [
      "-c",
      "protocol.ext.allow=never",
      "-c",
      "http.lowSpeedLimit=1000",
      "-c",
      "http.lowSpeedTime=8",
      ...args,
    ],
    {
      env: gitEnv(),
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    },
  );
  return String(stdout ?? "");
}

function decodeStrictUtf8(bytes: Buffer, label: string): string {
  try {
    return fatalUtf8.decode(bytes);
  } catch {
    throw Error(`Invalid UTF-8 file in Hub snapshot: ${label}`);
  }
}

function readRegularUtf8(path: string, label: string): string {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw Error(`Refusing non-regular file for ${label}`);
  }
  return decodeStrictUtf8(readFileSync(path), label);
}

function assertDirNotSymlink(path: string, label: string): void {
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) {
      throw Error(`Refusing symlink for ${label}`);
    }
  } catch (err: any) {
    if (err?.code === "ENOENT") return;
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
      if (
        IGNORED_SKILL_FILES.has(name) ||
        IGNORED_SKILL_SUFFIXES.some((suffix) => name.endsWith(suffix))
      ) {
        continue;
      }
      out[rel] = decodeStrictUtf8(readFileSync(full), `skills/${rel}`);
    }
  }
}

function collectOptionalSkills(skillsRoot: string): { files: Record<string, string>; skills: string[] } {
  let rootStat: ReturnType<typeof lstatSync>;
  try {
    rootStat = lstatSync(skillsRoot);
  } catch (err: any) {
    if (err?.code === "ENOENT") {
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

function collectAllSkills(skillsRoot: string): { files: Record<string, string>; skills: string[] } {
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

function profilesCanonicallyEqual(a: Record<string, any>, b: Record<string, any>): boolean {
  try {
    return stableStringify(sanitizeKitProfile(a)) === stableStringify(sanitizeKitProfile(b));
  } catch {
    return stableStringify(a) === stableStringify(b);
  }
}

function normalizeSkillMd(raw: string): string {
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

function extractSkillDescription(skillMd: string | undefined): string | undefined {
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

function extractSkillCompanionFiles(files: Record<string, string>, skillName: string): string[] {
  const prefix = `${skillName}/`;
  const skillMdPath = `${skillName}/SKILL.md`;
  return Object.keys(files)
    .filter((rel) => rel.startsWith(prefix) && rel !== skillMdPath)
    .map((rel) => rel.slice(prefix.length))
    .sort();
}

function extractReferencedSkillsFromPrompt(prompt: string): string[] {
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

interface RawLayerData {
  revision: string;
  version: number;
  enablePaseoTools: boolean;
  profiles: Record<string, any>[];
  files: Record<string, string>;
  skills: string[];
  syncPy: string | null;
  appendSystemPrompt?: string;
  skillTargets?: string[];
  extends?: ExtendsConfig;
  profileOrder?: string[];
  disabledUpstreamProfiles?: string[];
  disabledUpstreamSkills?: string[];
  requestedLocale?: ExtendsLocale;
  localeFallbackWarning?: { warning: string; warningCode: "UPSTREAM_LOCALE_FALLBACK" };
}

interface UpstreamMirrorResult {
  layer: RawLayerData;
  fetchedAt: string | null;
  stale: boolean;
  warning: string | null;
  warningCode: UpstreamWarningCode | null;
}

function validateExtendsObject(
  rawExtends: unknown,
  privateRepository: string,
  allowLocalForTesting?: boolean,
): ExtendsConfig {
  if (!rawExtends || typeof rawExtends !== "object" || Array.isArray(rawExtends)) {
    throw new KitValidationError("Invalid extends block in profiles.json");
  }
  const ext = rawExtends as Record<string, unknown>;
  for (const key of Object.keys(ext)) {
    if (!ALLOWED_EXTENDS_KEYS.has(key)) {
      throw new KitValidationError(`Unsupported extends field in profiles.json: ${key}`);
    }
  }
  const urlErr = validateExtendsRepositoryUrl(ext.repository, { allowLocalForTesting });
  if (urlErr) {
    throw new KitValidationError(urlErr);
  }
  const upRepo = ext.repository as string;
  if (canonicalRepoId(upRepo) === canonicalRepoId(privateRepository)) {
    throw new KitValidationError("Configuration repository cannot extend itself");
  }
  let upBranch = DEFAULT_UPSTREAM_BRANCH;
  if (ext.branch !== undefined) {
    if (
      typeof ext.branch !== "string" ||
      !ext.branch ||
      ext.branch.length > 256 ||
      GIT_BRANCH_INVALID_RE.test(ext.branch)
    ) {
      throw new KitValidationError("Invalid extends branch in profiles.json");
    }
    upBranch = ext.branch;
  }
  let upLocale: ExtendsLocale = "en";
  if (ext.locale !== undefined) {
    if (ext.locale !== "en" && ext.locale !== "zh-CN") {
      throw new KitValidationError(`Unsupported extends locale in profiles.json: ${String(ext.locale)}`);
    }
    upLocale = ext.locale;
  }
  return { repository: upRepo, branch: upBranch, locale: upLocale };
}

function parseOptionalStringIdList(
  raw: unknown,
  field: string,
  pattern: RegExp,
): string[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) {
    throw new KitValidationError(`Invalid ${field} in profiles.json`);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string" || !pattern.test(item)) {
      throw new KitValidationError(`Invalid entry in ${field}: ${String(item)}`);
    }
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

function validateLayerProfiles(profiles: unknown[], allowEmpty: boolean): Record<string, any>[] {
  if (!allowEmpty && profiles.length === 0) {
    throw Error("Invalid profiles.json in Hub snapshot");
  }
  const seen = new Set<string>();
  const out: Record<string, any>[] = [];
  for (const p of profiles) {
    if (!p || typeof p !== "object" || Array.isArray(p)) {
      throw new KitValidationError("Invalid profile entry in profiles.json");
    }
    const rec = p as Record<string, any>;
    for (const key of ["id", "name", "provider", "model"] as const) {
      if (typeof rec[key] !== "string" || !rec[key].trim()) {
        throw new KitValidationError(`Profile requires a nonempty ${key}`);
      }
    }
    if (!PROFILE_ID_RE.test(rec.id)) {
      throw new KitValidationError(`Invalid profile id: ${rec.id}`);
    }
    if (seen.has(rec.id)) {
      throw new KitValidationError(`Duplicate profile id: ${rec.id}`);
    }
    seen.add(rec.id);
    out.push(rec);
  }
  return out;
}

function readRawLayerFromCheckout(
  checkoutDir: string,
  repository: string,
  _branch: string,
  revision: string,
  opts: { role: "private" | "upstream"; locale?: ExtendsLocale; allowLocalForTesting?: boolean },
): RawLayerData {
  if (!GIT_REV_RE.test(revision)) {
    throw Error("Invalid Hub Git revision");
  }

  let profilesFile = "profiles.json";
  let localeFallbackWarning: { warning: string; warningCode: "UPSTREAM_LOCALE_FALLBACK" } | undefined;
  if (opts.locale === "zh-CN") {
    const localizedPath = join(checkoutDir, "profiles.zh-CN.json");
    let hasLocalized = true;
    try {
      lstatSync(localizedPath);
    } catch (err: any) {
      if (err?.code === "ENOENT") {
        hasLocalized = false;
      } else {
        throw err;
      }
    }
    if (hasLocalized) {
      profilesFile = "profiles.zh-CN.json";
    } else if (opts.role === "upstream") {
      localeFallbackWarning = {
        warning: "上游仓库未提供 profiles.zh-CN.json，已回退使用默认 profiles.json",
        warningCode: "UPSTREAM_LOCALE_FALLBACK",
      };
    }
  }

  const profilesRaw = readRegularUtf8(join(checkoutDir, profilesFile), profilesFile);
  let parsedProfiles: any;
  try {
    parsedProfiles = JSON.parse(profilesRaw.replace(/^\uFEFF/, ""));
  } catch {
    throw new KitValidationError(`Invalid JSON in ${profilesFile}`);
  }
  if (
    !parsedProfiles ||
    typeof parsedProfiles !== "object" ||
    Array.isArray(parsedProfiles) ||
    parsedProfiles.version !== 1 ||
    !Array.isArray(parsedProfiles.profiles) ||
    typeof parsedProfiles.enable_paseo_tools !== "boolean"
  ) {
    throw new KitValidationError(`Invalid ${profilesFile} in Hub snapshot`);
  }

  let extendsConfig: ExtendsConfig | undefined;
  if (parsedProfiles.extends !== undefined && parsedProfiles.extends !== null) {
    if (opts.role === "upstream") {
      throw new KitValidationError("Upstream repository must not declare extends (maxDepth = 1)");
    }
    extendsConfig = validateExtendsObject(
      parsedProfiles.extends,
      repository,
      opts.allowLocalForTesting,
    );
  }

  const allowEmptyProfiles = opts.role === "upstream" || Boolean(extendsConfig);
  const profiles = validateLayerProfiles(parsedProfiles.profiles, allowEmptyProfiles);

  let syncPy: string | null = null;
  if (opts.role === "private") {
    const repoSyncPyPath = join(checkoutDir, "sync.py");
    let hasRepoSyncPy = true;
    try {
      lstatSync(repoSyncPyPath);
    } catch (err: any) {
      if (err?.code === "ENOENT") {
        hasRepoSyncPy = false;
      } else {
        throw err;
      }
    }
    if (hasRepoSyncPy) {
      syncPy = readRegularUtf8(repoSyncPyPath, "sync.py");
      if (!syncPy.trim()) {
        throw Error("Empty sync.py in Hub snapshot");
      }
    } else {
      syncPy = EMBEDDED_SYNC_PY;
      if (!syncPy.trim()) {
        throw Error("Embedded sync.py is empty");
      }
    }
  }

  let appendSystemPrompt: string | undefined;
  if (parsedProfiles.append_system_prompt !== undefined && parsedProfiles.append_system_prompt !== null) {
    if (typeof parsedProfiles.append_system_prompt !== "string") {
      throw new KitValidationError("Invalid append_system_prompt in profiles.json");
    }
    if (PROMPT_MARKER_RE.test(parsedProfiles.append_system_prompt)) {
      throw new KitValidationError("append_system_prompt must not contain paseo-shared markers");
    }
    const trimmedPrompt = parsedProfiles.append_system_prompt.trim();
    if (trimmedPrompt) appendSystemPrompt = trimmedPrompt;
  }

  let skillTargets: string[] | undefined;
  if (parsedProfiles.skill_targets !== undefined && parsedProfiles.skill_targets !== null) {
    if (!Array.isArray(parsedProfiles.skill_targets)) {
      throw new KitValidationError("Invalid skill_targets in profiles.json");
    }
    const deduped: string[] = [];
    for (const target of parsedProfiles.skill_targets) {
      if (typeof target !== "string" || !ALLOWED_SKILL_TARGETS.has(target)) {
        throw new KitValidationError(`Unsupported skill target in profiles.json: ${String(target)}`);
      }
      if (!deduped.includes(target)) deduped.push(target);
    }
    if (deduped.length > 0) skillTargets = deduped;
  }

  const profileOrder =
    opts.role === "private"
      ? parseOptionalStringIdList(parsedProfiles.profile_order, "profile_order", PROFILE_ID_RE)
      : undefined;
  const disabledUpstreamProfiles =
    opts.role === "private"
      ? parseOptionalStringIdList(
          parsedProfiles.disabled_upstream_profiles,
          "disabled_upstream_profiles",
          PROFILE_ID_RE,
        )
      : undefined;
  const disabledUpstreamSkills =
    opts.role === "private"
      ? parseOptionalStringIdList(
          parsedProfiles.disabled_upstream_skills,
          "disabled_upstream_skills",
          SKILL_DIR_RE,
        )
      : undefined;

  const { files, skills } =
    opts.role === "private" && !extendsConfig
      ? collectAllSkills(join(checkoutDir, "skills"))
      : collectOptionalSkills(join(checkoutDir, "skills"));

  return {
    revision,
    version: parsedProfiles.version,
    enablePaseoTools: parsedProfiles.enable_paseo_tools,
    profiles,
    files,
    skills,
    syncPy,
    ...(appendSystemPrompt !== undefined ? { appendSystemPrompt } : {}),
    ...(skillTargets !== undefined ? { skillTargets } : {}),
    ...(extendsConfig ? { extends: extendsConfig } : {}),
    ...(profileOrder ? { profileOrder } : {}),
    ...(disabledUpstreamProfiles ? { disabledUpstreamProfiles } : {}),
    ...(disabledUpstreamSkills ? { disabledUpstreamSkills } : {}),
    ...(opts.locale ? { requestedLocale: opts.locale } : {}),
    ...(localeFallbackWarning ? { localeFallbackWarning } : {}),
  };
}

function resolveBundlePromptLocale(
  extendsCfg: ExtendsConfig | undefined,
  requestedLocale: ExtendsLocale | undefined,
  effectivePrompt: string | undefined,
  profiles: readonly Record<string, any>[],
): ExtendsLocale {
  if (extendsCfg?.locale) return extendsCfg.locale;
  if (requestedLocale) return requestedLocale;
  if (effectivePrompt && CJK_PROMPT_RE.test(effectivePrompt)) return "zh-CN";
  const firstName = typeof profiles[0]?.name === "string" ? profiles[0].name : "";
  if (firstName && CJK_PROMPT_RE.test(firstName)) return "zh-CN";
  return "en";
}

export function composeLayeredSnapshot(
  repository: string,
  branch: string,
  privateLayer: RawLayerData,
  upstreamResult: UpstreamMirrorResult | null,
  opts?: { locale?: ExtendsLocale },
): HubSnapshot {
  const privateProfileMap = new Map(privateLayer.profiles.map((p) => [p.id, p]));
  const upstreamProfiles = upstreamResult?.layer.profiles ?? [];
  const upstreamProfileMap = new Map(upstreamProfiles.map((p) => [p.id, p]));
  const disabledProfileIds = new Set(
    privateLayer.extends ? (privateLayer.disabledUpstreamProfiles ?? []) : [],
  );

  const profileOrigins: Record<string, KitItemOrigin> = {};
  const disabledUpstreamProfiles: DisabledUpstreamProfile[] = [];
  const defaultOrderedProfiles: Record<string, any>[] = [];

  for (const up of upstreamProfiles) {
    if (privateProfileMap.has(up.id)) {
      defaultOrderedProfiles.push(privateProfileMap.get(up.id)!);
      profileOrigins[up.id] = "override";
    } else if (disabledProfileIds.has(up.id)) {
      disabledUpstreamProfiles.push({
        ...up,
        id: up.id,
        name: up.name,
        provider: up.provider,
        model: up.model,
      });
    } else {
      defaultOrderedProfiles.push(up);
      profileOrigins[up.id] = "upstream";
    }
  }
  for (const pr of privateLayer.profiles) {
    if (!upstreamProfileMap.has(pr.id)) {
      defaultOrderedProfiles.push(pr);
      profileOrigins[pr.id] = "private";
    }
  }
  for (const disabledId of disabledProfileIds) {
    if (!upstreamProfileMap.has(disabledId) && !privateProfileMap.has(disabledId)) {
      disabledUpstreamProfiles.push({
        id: disabledId,
        name: disabledId,
        provider: "",
        model: "",
        missingFromUpstream: true,
      });
    }
  }

  let effectiveRawProfiles: Record<string, any>[];
  if (privateLayer.profileOrder && privateLayer.profileOrder.length > 0) {
    const byId = new Map(defaultOrderedProfiles.map((p) => [p.id, p]));
    const placed = new Set<string>();
    effectiveRawProfiles = [];
    for (const id of privateLayer.profileOrder) {
      const hit = byId.get(id);
      if (hit && !placed.has(id)) {
        placed.add(id);
        effectiveRawProfiles.push(hit);
      }
    }
    for (const p of defaultOrderedProfiles) {
      if (!placed.has(p.id)) {
        placed.add(p.id);
        effectiveRawProfiles.push(p);
      }
    }
  } else {
    effectiveRawProfiles = defaultOrderedProfiles;
  }

  // Strip any stray origin key so bundle.profiles stays 100% pure for sync.py
  const cleanProfiles = effectiveRawProfiles.map((p) => {
    const cloned = structuredClone(p);
    delete cloned.origin;
    return cloned;
  });

  if (cleanProfiles.length === 0) {
    throw new KitValidationError("至少需要保留 1 个有效共享角色");
  }

  const privateSkillSet = new Set(privateLayer.skills);
  const upstreamSkillList = upstreamResult?.layer.skills ?? [];
  const upstreamSkillSet = new Set(upstreamSkillList);
  const disabledSkillNames = new Set(
    privateLayer.extends ? (privateLayer.disabledUpstreamSkills ?? []) : [],
  );

  const effectiveFiles: Record<string, string> = {};
  const effectiveSkills: string[] = [];
  const skillOrigins: Record<string, KitItemOrigin> = {};
  const disabledUpstreamSkills: DisabledUpstreamSkill[] = [];

  const copySkillEntries = (sourceFiles: Record<string, string>, skillName: string) => {
    const prefix = `${skillName}/`;
    for (const [rel, content] of Object.entries(sourceFiles)) {
      if (rel.startsWith(prefix)) {
        effectiveFiles[rel] = content;
      }
    }
  };

  for (const name of upstreamSkillList) {
    if (privateSkillSet.has(name)) {
      copySkillEntries(privateLayer.files, name);
      skillOrigins[name] = "override";
      effectiveSkills.push(name);
    } else if (disabledSkillNames.has(name)) {
      const desc = extractSkillDescription(upstreamResult!.layer.files[`${name}/SKILL.md`]);
      const companionFiles = extractSkillCompanionFiles(upstreamResult!.layer.files, name);
      disabledUpstreamSkills.push({
        name,
        ...(desc ? { description: desc } : {}),
        companionFiles,
      });
    } else {
      copySkillEntries(upstreamResult!.layer.files, name);
      skillOrigins[name] = "upstream";
      effectiveSkills.push(name);
    }
  }
  for (const name of privateLayer.skills) {
    if (!upstreamSkillSet.has(name)) {
      copySkillEntries(privateLayer.files, name);
      skillOrigins[name] = "private";
      effectiveSkills.push(name);
    }
  }
  for (const disabledName of disabledSkillNames) {
    if (!upstreamSkillSet.has(disabledName) && !privateSkillSet.has(disabledName)) {
      disabledUpstreamSkills.push({
        name: disabledName,
        companionFiles: [],
        missingFromUpstream: true,
      });
    }
  }
  effectiveSkills.sort();

  if (effectiveSkills.length === 0) {
    throw new KitValidationError("Hub snapshot requires at least one skills/<name>/SKILL.md");
  }

  const effectiveSkillSet = new Set(effectiveSkills);
  let effectivePrompt: string | undefined;
  let promptDroppedWarning:
    | { warning: string; warningCode: "UPSTREAM_PROMPT_DROPPED_SKILL_DISABLED" }
    | undefined;

  if (privateLayer.appendSystemPrompt !== undefined) {
    const referenced = extractReferencedSkillsFromPrompt(privateLayer.appendSystemPrompt);
    const missing = referenced.filter((name) => !effectiveSkillSet.has(name));
    if (missing.length > 0) {
      throw new KitValidationError(
        `append_system_prompt references missing or disabled skill: ${missing.join(", ")}`,
      );
    }
    effectivePrompt = privateLayer.appendSystemPrompt;
  } else if (upstreamResult?.layer.appendSystemPrompt !== undefined) {
    const referenced = extractReferencedSkillsFromPrompt(upstreamResult.layer.appendSystemPrompt);
    const missing = referenced.filter((name) => !effectiveSkillSet.has(name));
    if (missing.length > 0) {
      effectivePrompt = undefined;
      promptDroppedWarning = {
        warning: `已停用上游技能（${missing.join(", ")}），继承的 append_system_prompt 已自动忽略`,
        warningCode: "UPSTREAM_PROMPT_DROPPED_SKILL_DISABLED",
      };
    } else {
      effectivePrompt = upstreamResult.layer.appendSystemPrompt;
    }
  }

  const effectiveSkillTargets = privateLayer.skillTargets ?? upstreamResult?.layer.skillTargets;
  const upstreamRevision = upstreamResult ? upstreamResult.layer.revision : null;
  const sourceRevision = composeRevision(privateLayer.revision, upstreamRevision);
  const syncPy = privateLayer.syncPy ?? EMBEDDED_SYNC_PY;

  let upstreamInfo: UpstreamLayerInfo | null = null;
  if (privateLayer.extends && upstreamResult) {
    const primaryWarning: { warning: string; warningCode: UpstreamWarningCode } | null =
      upstreamResult.stale && upstreamResult.warningCode
        ? {
            warning: upstreamResult.warning ?? "无法拉取上游仓库更新，当前已回退使用本地上游缓存",
            warningCode: upstreamResult.warningCode,
          }
        : promptDroppedWarning
          ? promptDroppedWarning
          : upstreamResult.layer.localeFallbackWarning
            ? upstreamResult.layer.localeFallbackWarning
            : upstreamResult.warningCode
              ? {
                  warning: upstreamResult.warning ?? "",
                  warningCode: upstreamResult.warningCode,
                }
              : null;

    upstreamInfo = {
      repository: privateLayer.extends.repository,
      branch: privateLayer.extends.branch,
      locale: privateLayer.extends.locale,
      revision: upstreamResult.layer.revision,
      fetchedAt: upstreamResult.fetchedAt,
      stale: upstreamResult.stale,
      warning: primaryWarning ? primaryWarning.warning : null,
      warningCode: primaryWarning ? primaryWarning.warningCode : null,
    };
  }

  const promptLocale = resolveBundlePromptLocale(
    privateLayer.extends,
    opts?.locale ?? privateLayer.requestedLocale,
    effectivePrompt,
    cleanProfiles,
  );
  const bundle: HubSnapshotBundle = {
    version: privateLayer.version,
    enable_paseo_tools: privateLayer.enablePaseoTools,
    profiles: cleanProfiles,
    files: effectiveFiles,
    source_revision: sourceRevision,
    ...(effectivePrompt !== undefined ? { append_system_prompt: effectivePrompt } : {}),
    ...(effectiveSkillTargets !== undefined ? { skill_targets: effectiveSkillTargets } : {}),
    prompt_locale: promptLocale,
  };
  const payloadSha256 = createHash("sha256")
    .update(JSON.stringify({ syncPy, bundle }))
    .digest("hex");

  return {
    version: 1,
    repository,
    branch,
    sourceRevision,
    privateRevision: privateLayer.revision,
    fetchedAt: new Date().toISOString(),
    syncPy,
    bundle,
    skills: effectiveSkills,
    payloadSha256,
    profileOrigins,
    skillOrigins,
    extends: privateLayer.extends ?? null,
    upstream: upstreamInfo,
    disabledUpstreamProfiles,
    disabledUpstreamSkills,
  };
}

export function readSnapshotFromCheckout(
  checkoutDir: string,
  repository: string,
  branch: string,
  sourceRevision: string,
  opts?: { locale?: ExtendsLocale },
): HubSnapshot {
  const raw = readRawLayerFromCheckout(checkoutDir, repository, branch, sourceRevision, {
    role: "private",
    ...(opts?.locale ? { locale: opts.locale } : {}),
  });
  if (raw.extends) {
    throw new KitValidationError(
      "Layered repository with extends requires fetchHubSnapshot() to compose upstream layer",
    );
  }
  return composeLayeredSnapshot(repository, branch, raw, null, opts);
}

async function ensureUpstreamMirror(
  extendsCfg: ExtendsConfig,
  opts: {
    mirrorRoot: string;
    gitBin: string;
    forceRefresh?: boolean;
    cacheTtlMs?: number;
    offlineOnly?: boolean;
    allowLocalForTesting?: boolean;
  },
): Promise<UpstreamMirrorResult | null> {
  const { repository: upRepo, branch: upBranch, locale } = extendsCfg;
  const {
    mirrorRoot,
    gitBin,
    forceRefresh = false,
    cacheTtlMs = 30_000,
    offlineOnly = false,
    allowLocalForTesting = false,
  } = opts;

  const upSlug = `up-${createHash("sha256").update(`${upRepo}\0${upBranch}`).digest("hex").slice(0, 12)}`;
  const upKey = `${mirrorRoot}\0upstream\0${upRepo}\0${upBranch}`;
  const checkoutDir = join(mirrorRoot, upSlug);

  const readDiskUpstream = async (): Promise<RawLayerData | null> => {
    return withMirrorReadLock(upKey, () =>
      withKeyLock(worktreeLocks, upKey, async () => {
        if (!existsSync(join(checkoutDir, ".git"))) return null;
        let rev: string;
        try {
          rev = (await runGit(gitBin, ["-C", checkoutDir, "rev-parse", "HEAD"], 5_000)).trim();
        } catch {
          return null;
        }
        if (!GIT_REV_RE.test(rev)) return null;
        return readRawLayerFromCheckout(checkoutDir, upRepo, upBranch, rev, {
          role: "upstream",
          locale,
          allowLocalForTesting,
        });
      }),
    );
  };

  if (offlineOnly) {
    let diskLayer: RawLayerData | null = null;
    try {
      diskLayer = await readDiskUpstream();
    } catch (err) {
      if (err instanceof KitValidationError) throw err;
      diskLayer = null;
    }
    if (!diskLayer) return null;
    return {
      layer: diskLayer,
      fetchedAt: upstreamLastFetchedAt.get(upKey) ?? null,
      stale: false,
      warning: null,
      warningCode: null,
    };
  }

  if (!forceRefresh) {
    const fresh = upstreamFreshCache.get(upKey);
    if (fresh && fresh.expiresAt > Date.now()) {
      try {
        const diskLayer = await readDiskUpstream();
        if (diskLayer) {
          return {
            layer: diskLayer,
            fetchedAt: fresh.fetchedAt,
            stale: false,
            warning: null,
            warningCode: null,
          };
        }
      } catch (err) {
        if (err instanceof KitValidationError) throw err;
      }
    }
  }

  const capturedGen = cacheGeneration;
  return withKeyLock(fetchLocks, upKey, async (): Promise<UpstreamMirrorResult> => {
    if (!forceRefresh) {
      const fresh = upstreamFreshCache.get(upKey);
      if (fresh && fresh.expiresAt > Date.now()) {
        try {
          const diskLayer = await readDiskUpstream();
          if (diskLayer) {
            return {
              layer: diskLayer,
              fetchedAt: fresh.fetchedAt,
              stale: false,
              warning: null,
              warningCode: null,
            };
          }
        } catch (err) {
          if (err instanceof KitValidationError) throw err;
        }
      }
    }

    assertDirNotSymlink(mirrorRoot, "mirrorRoot");
    mkdirSync(mirrorRoot, { recursive: true, mode: 0o700 });
    assertDirNotSymlink(checkoutDir, "upstream mirror checkout");

    const cloneFreshUpstream = async (): Promise<RawLayerData> => {
      const stagingDir = join(mirrorRoot, `.${upSlug}.tmp-${randomUUID()}`);
      try {
        await runGit(gitBin, [
          "clone",
          "--depth",
          "1",
          "--single-branch",
          "--branch",
          upBranch,
          "--",
          upRepo,
          stagingDir,
        ]);
        const rev = (await runGit(gitBin, ["-C", stagingDir, "rev-parse", "HEAD"], 15_000)).trim();
        const layer = readRawLayerFromCheckout(stagingDir, upRepo, upBranch, rev, {
          role: "upstream",
          locale,
          allowLocalForTesting,
        });
        await atomicSwapMirrorDir(upKey, mirrorRoot, upSlug, stagingDir, checkoutDir);
        return layer;
      } finally {
        if (existsSync(stagingDir)) {
          try {
            rmSync(stagingDir, { recursive: true, force: true });
          } catch {
            // Best-effort cleanup.
          }
        }
      }
    };

    const recordFresh = (layer: RawLayerData): UpstreamMirrorResult => {
      const fetchedAt = new Date().toISOString();
      if (capturedGen === cacheGeneration) {
        upstreamLastFetchedAt.set(upKey, fetchedAt);
        upstreamFreshCache.set(upKey, {
          expiresAt: Date.now() + cacheTtlMs,
          fetchedAt,
          revision: layer.revision,
        });
      }
      return {
        layer,
        fetchedAt,
        stale: false,
        warning: null,
        warningCode: null,
      };
    };

    if (!existsSync(join(checkoutDir, ".git"))) {
      try {
        const layer = await cloneFreshUpstream();
        return recordFresh(layer);
      } catch (err: any) {
        if (err instanceof KitValidationError) throw err;
        throw new UpstreamFetchError(
          upRepo,
          upBranch,
          `拉取上游共享套件失败（${upRepo} @ ${upBranch}）：${String(err?.message ?? "无法连接上游仓库").slice(0, 180)}`,
        );
      }
    }

    let incLayer: RawLayerData | null = null;
    let incErr: unknown = null;
    try {
      incLayer = await withMirrorReadLock(upKey, async () => {
        if (!isOriginUrlExactMatch(checkoutDir, upRepo)) {
          await runGit(gitBin, ["-C", checkoutDir, "remote", "set-url", "origin", upRepo], 10_000);
        }
        await runGit(gitBin, ["-C", checkoutDir, "fetch", "--depth", "1", "origin", upBranch], 15_000);
        return withKeyLock(worktreeLocks, upKey, async () => {
          const revOut = (
            await runGit(gitBin, ["-C", checkoutDir, "rev-parse", "HEAD", "FETCH_HEAD^{commit}"], 15_000)
          ).trim();
          const [headSha, fetchHeadSha] = revOut.split(/\r?\n/).map((s) => s.trim());
          let needsReset = !headSha || !fetchHeadSha || headSha !== fetchHeadSha;
          if (!needsReset) {
            const dirtyOut = (
              await runGit(
                gitBin,
                ["-C", checkoutDir, "status", "--porcelain", "--untracked-files=all", "--ignored"],
                10_000,
              )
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
          return readRawLayerFromCheckout(checkoutDir, upRepo, upBranch, rev, {
            role: "upstream",
            locale,
            allowLocalForTesting,
          });
        });
      });
    } catch (err) {
      incErr = err;
    }

    if (incLayer) {
      return recordFresh(incLayer);
    }
    if (incErr instanceof KitValidationError) {
      throw incErr;
    }

    // Remote fetch failed — fall back to healthy cached upstream mirror if readable on disk.
    let cachedLayer: RawLayerData | null = null;
    try {
      cachedLayer = await readDiskUpstream();
    } catch (diskErr) {
      if (diskErr instanceof KitValidationError) throw diskErr;
      cachedLayer = null;
    }
    if (cachedLayer) {
      return {
        layer: cachedLayer,
        fetchedAt: upstreamLastFetchedAt.get(upKey) ?? null,
        stale: true,
        warning: "无法拉取上游仓库更新，当前已回退使用本地上游缓存",
        warningCode: "UPSTREAM_FETCH_FAILED_USING_CACHE",
      };
    }

    // Local upstream mirror appears corrupt — try fresh clone to self-heal.
    try {
      const healed = await cloneFreshUpstream();
      return recordFresh(healed);
    } catch (healErr: any) {
      if (healErr instanceof KitValidationError) throw healErr;
      throw new UpstreamFetchError(
        upRepo,
        upBranch,
        `拉取上游共享套件失败（${upRepo} @ ${upBranch}）：${String(healErr?.message ?? "无法连接上游仓库").slice(0, 180)}`,
      );
    }
  });
}

async function atomicSwapMirrorDir(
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

function isMissingKitError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const anyErr = err as any;
  if (anyErr.code === "ENOENT") return true;
  const msg = String(anyErr.message ?? "");
  return /Hub snapshot requires at least one skills\/<name>\/SKILL\.md/.test(msg);
}

async function cloneFreshMirrorAtomic(
  key: string,
  gitBin: string,
  repository: string,
  branch: string,
  mirrorRoot: string,
  slug: string,
  checkoutDir: string,
  opts?: {
    forceRefreshUpstream?: boolean;
    cacheTtlMs?: number;
    allowLocalForTesting?: boolean;
    locale?: ExtendsLocale;
  },
): Promise<HubSnapshot> {
  const stagingDir = join(mirrorRoot, `.${slug}.tmp-${randomUUID()}`);
  try {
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
    } catch (cloneErr) {
      // Distinguish a reachable empty/unborn repo (or missing branch) from auth/network failures.
      let lsHeads: string | null = null;
      try {
        lsHeads = await runGit(gitBin, ["ls-remote", "--heads", "--", repository], 10_000);
      } catch {
        lsHeads = null;
      }
      if (lsHeads !== null) {
        const expectedRef = `refs/heads/${branch}`;
        const hasTargetBranch = lsHeads
          .split(/\r?\n/)
          .some((line) => line.trim().split(/\s+/)[1] === expectedRef);
        if (!hasTargetBranch) {
          throw new HubRepoUninitializedError(
            "empty_repo",
            `仓库已连通，但 ${branch} 分支为空，可一键初始化共享配置`,
          );
        }
      }
      throw cloneErr;
    }
    const rev = (await runGit(gitBin, ["-C", stagingDir, "rev-parse", "HEAD"], 15000)).trim();
    let privateLayer: RawLayerData;
    try {
      privateLayer = readRawLayerFromCheckout(stagingDir, repository, branch, rev, {
        role: "private",
        ...(opts?.locale ? { locale: opts.locale } : {}),
        allowLocalForTesting: opts?.allowLocalForTesting,
      });
    } catch (readErr) {
      if (readErr instanceof KitValidationError) {
        throw readErr;
      }
      if (!existsSync(join(stagingDir, "profiles.json")) || isMissingKitError(readErr)) {
        throw new HubRepoUninitializedError(
          "missing_kit",
          "仓库已连通，但尚未包含 profiles.json 或 skills/ 目录，可一键初始化共享配置",
        );
      }
      throw readErr;
    }

    let upstreamResult: UpstreamMirrorResult | null = null;
    if (privateLayer.extends) {
      upstreamResult = await ensureUpstreamMirror(privateLayer.extends, {
        mirrorRoot,
        gitBin,
        forceRefresh: opts?.forceRefreshUpstream ?? false,
        cacheTtlMs: opts?.cacheTtlMs ?? 30_000,
        allowLocalForTesting: opts?.allowLocalForTesting,
      });
    }
    const snapshot = composeLayeredSnapshot(repository, branch, privateLayer, upstreamResult);
    await atomicSwapMirrorDir(key, mirrorRoot, slug, stagingDir, checkoutDir);
    return snapshot;
  } finally {
    if (existsSync(stagingDir)) {
      try {
        rmSync(stagingDir, { recursive: true, force: true });
      } catch {
        // Best-effort staging cleanup.
      }
    }
  }
}

export async function fetchHubSnapshot(options: FetchHubSnapshotOptions): Promise<HubSnapshot> {
  const {
    repository,
    branch,
    locale,
    forceRefresh = false,
    cacheTtlMs = 30000,
    gitBin = "git",
    allowLocalForTesting = false,
  } = options;
  const mirrorRoot = options.mirrorRoot ?? join(homedir(), ".paseo-shared", "hub-mirror");
  const mirrorKey = buildMirrorKey(mirrorRoot, repository, branch);
  const cacheKey = buildSnapshotCacheKey(mirrorRoot, repository, branch, locale);

  if (!forceRefresh) {
    const cached = snapshotCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.snapshot;
    }
    const existing = inFlightFetches.get(cacheKey);
    if (existing && existing.generation === cacheGeneration) {
      return existing.promise;
    }
  } else {
    const existingForce = inFlightForceFetches.get(cacheKey);
    if (existingForce && existingForce.generation === cacheGeneration) {
      return existingForce.promise;
    }
    const existing = inFlightFetches.get(cacheKey);
    if (existing) {
      await existing.promise.catch(() => {});
      const joinedForce = inFlightForceFetches.get(cacheKey);
      if (joinedForce && joinedForce.generation === cacheGeneration) {
        return joinedForce.promise;
      }
    }
  }

  const capturedGen = cacheGeneration;
  const task = withKeyLock(fetchLocks, mirrorKey, async () => {
    const slug = createHash("sha256").update(`${repository}\0${branch}`).digest("hex").slice(0, 12);
    const checkoutDir = join(mirrorRoot, slug);
    assertDirNotSymlink(mirrorRoot, "mirrorRoot");
    mkdirSync(mirrorRoot, { recursive: true, mode: 0o700 });
    assertDirNotSymlink(checkoutDir, "mirror checkout");
    const gitDir = join(checkoutDir, ".git");
    let snapshot: HubSnapshot;

    if (!existsSync(gitDir)) {
      snapshot = await cloneFreshMirrorAtomic(
        mirrorKey,
        gitBin,
        repository,
        branch,
        mirrorRoot,
        slug,
        checkoutDir,
        { forceRefreshUpstream: forceRefresh, cacheTtlMs, allowLocalForTesting, locale },
      );
    } else {
      let incrementalOk = false;
      let privateLayer: RawLayerData | null = null;
      let incrementalErr: unknown = null;
      try {
        privateLayer = await withMirrorReadLock(mirrorKey, async () => {
          if (!isOriginUrlExactMatch(checkoutDir, repository)) {
            await runGit(gitBin, ["-C", checkoutDir, "remote", "set-url", "origin", repository]);
          }
          await runGit(gitBin, ["-C", checkoutDir, "fetch", "--depth", "1", "origin", branch]);
          return withKeyLock(worktreeLocks, mirrorKey, async () => {
            const revOut = (
              await runGit(gitBin, ["-C", checkoutDir, "rev-parse", "HEAD", "FETCH_HEAD^{commit}"], 15_000)
            ).trim();
            const [headSha, fetchHeadSha] = revOut.split(/\r?\n/).map((s) => s.trim());
            let needsReset = !headSha || !fetchHeadSha || headSha !== fetchHeadSha;
            if (!needsReset) {
              const dirtyOut = (
                await runGit(
                  gitBin,
                  ["-C", checkoutDir, "status", "--porcelain", "--untracked-files=all", "--ignored"],
                  10_000,
                )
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
            return readRawLayerFromCheckout(checkoutDir, repository, branch, rev, {
              role: "private",
              ...(locale ? { locale } : {}),
              allowLocalForTesting,
            });
          });
        });
        incrementalOk = true;
      } catch (err) {
        // Release L2 read lock BEFORE deciding whether to self-heal or propagate offline/auth failure.
        incrementalErr = err;
      }
      if (incrementalOk && privateLayer) {
        // Acquire upstream mirror strictly AFTER private mirror lock is released (deadlock-free).
        let upstreamResult: UpstreamMirrorResult | null = null;
        if (privateLayer.extends) {
          upstreamResult = await ensureUpstreamMirror(privateLayer.extends, {
            mirrorRoot,
            gitBin,
            forceRefresh,
            cacheTtlMs,
            allowLocalForTesting,
          });
        }
        snapshot = composeLayeredSnapshot(repository, branch, privateLayer, upstreamResult);
      } else {
        if (
          incrementalErr instanceof UpstreamFetchError ||
          incrementalErr instanceof KitValidationError ||
          incrementalErr instanceof HubRepoUninitializedError
        ) {
          throw incrementalErr;
        }
        const { stderr, killed } = gitStderrFromError(incrementalErr);
        const classified = classifyGitPushError(stderr, killed);
        const healthyGitHead = existsSync(join(checkoutDir, ".git", "HEAD"));
        if (
          healthyGitHead &&
          (classified.code === "NETWORK_ERROR" || classified.code === "AUTH_FAILED")
        ) {
          throw incrementalErr;
        }
        // Recover from corrupted mirror via staging dir; existing healthy mirror stays untouched if offline.
        snapshot = await cloneFreshMirrorAtomic(
          mirrorKey,
          gitBin,
          repository,
          branch,
          mirrorRoot,
          slug,
          checkoutDir,
          { forceRefreshUpstream: forceRefresh, cacheTtlMs, allowLocalForTesting, locale },
        );
      }
    }

    if (capturedGen === cacheGeneration) {
      snapshotCache.set(cacheKey, { expiresAt: Date.now() + cacheTtlMs, snapshot });
    }
    return snapshot;
  });

  if (forceRefresh) {
    inFlightForceFetches.set(cacheKey, { promise: task, generation: capturedGen });
  }
  inFlightFetches.set(cacheKey, { promise: task, generation: capturedGen });
  try {
    return await task;
  } finally {
    if (inFlightFetches.get(cacheKey)?.promise === task) {
      inFlightFetches.delete(cacheKey);
    }
    if (forceRefresh && inFlightForceFetches.get(cacheKey)?.promise === task) {
      inFlightForceFetches.delete(cacheKey);
    }
  }
}

export function buildCompressedPushPayload(
  snapshot: HubSnapshot,
  profileOverrides?: Record<string, unknown>,
): Uint8Array {
  const raw = JSON.stringify({
    sync_py: snapshot.syncPy,
    bundle: snapshot.bundle,
    profile_overrides: profileOverrides ?? {},
  });
  return new Uint8Array(gzipSync(Buffer.from(raw, "utf8"), { level: 9 }));
}

export function clearHubSnapshotCache(): void {
  cacheGeneration++;
  writeProbeGeneration++;
  snapshotCache.clear();
  upstreamFreshCache.clear();
  upstreamLastFetchedAt.clear();
  writeProbeCache.clear();
}

export function clearHubWriteProbeCache(): void {
  writeProbeGeneration++;
  writeProbeCache.clear();
}

export function getWriteProbeCacheGeneration(): number {
  return writeProbeGeneration;
}

export function peekCachedWriteProbe(
  repository: string,
  branch: string,
  mirrorRoot = join(homedir(), ".paseo-shared", "hub-mirror"),
): { result: GitWriteProbeResult; fresh: boolean } | null {
  const key = `${mirrorRoot}\0${repository}\0${branch}`;
  const entry = writeProbeCache.get(key);
  if (!entry) return null;
  return {
    result: entry.result,
    fresh: entry.expiresAt > Date.now(),
  };
}

export function hasLocalMirrorCheckout(
  repository: string,
  branch: string,
  mirrorRoot = join(homedir(), ".paseo-shared", "hub-mirror"),
): boolean {
  const slug = createHash("sha256").update(`${repository}\0${branch}`).digest("hex").slice(0, 12);
  const checkoutDir = join(mirrorRoot, slug);
  try {
    return existsSync(join(checkoutDir, ".git"));
  } catch {
    return false;
  }
}

export function extractKitSkillsFromSnapshot(snapshot: HubSnapshot): KitSkillItem[] {
  const allPaths = Object.keys(snapshot.bundle.files);
  return snapshot.skills.map((name) => {
    const skillMdPath = `${name}/SKILL.md`;
    const skillMd = snapshot.bundle.files[skillMdPath] ?? "";
    const prefix = `${name}/`;
    const companionFiles = allPaths
      .filter((rel) => rel.startsWith(prefix) && rel !== skillMdPath)
      .map((rel) => rel.slice(prefix.length))
      .sort();
    const origin = snapshot.skillOrigins?.[name];
    return {
      name,
      skillMd,
      companionFiles,
      sizeBytes: Buffer.byteLength(skillMd, "utf8"),
      ...(origin ? { origin } : {}),
    };
  });
}

export async function readCachedMirrorSnapshot(
  repository: string,
  branch: string,
  mirrorRoot = join(homedir(), ".paseo-shared", "hub-mirror"),
  gitBin = "git",
  options?: { allowLocalForTesting?: boolean; locale?: ExtendsLocale },
): Promise<HubSnapshot | null> {
  const mirrorKey = buildMirrorKey(mirrorRoot, repository, branch);
  const cacheKey = buildSnapshotCacheKey(mirrorRoot, repository, branch, options?.locale);
  const cached = snapshotCache.get(cacheKey);
  if (cached) {
    return cached.snapshot;
  }
  const slug = createHash("sha256").update(`${repository}\0${branch}`).digest("hex").slice(0, 12);
  const checkoutDir = join(mirrorRoot, slug);
  const privateLayer = await withMirrorReadLock(mirrorKey, () =>
    withKeyLock(worktreeLocks, mirrorKey, async (): Promise<RawLayerData | null> => {
      if (!existsSync(join(checkoutDir, ".git"))) return null;
      try {
        const rev = (await runGit(gitBin, ["-C", checkoutDir, "rev-parse", "HEAD"], 5000)).trim();
        if (!GIT_REV_RE.test(rev)) return null;
        return readRawLayerFromCheckout(checkoutDir, repository, branch, rev, {
          role: "private",
          ...(options?.locale ? { locale: options.locale } : {}),
          allowLocalForTesting: options?.allowLocalForTesting,
        });
      } catch {
        return null;
      }
    }),
  );
  if (!privateLayer) return null;
  let upstreamResult: UpstreamMirrorResult | null = null;
  if (privateLayer.extends) {
    try {
      upstreamResult = await ensureUpstreamMirror(privateLayer.extends, {
        mirrorRoot,
        gitBin,
        offlineOnly: true,
        allowLocalForTesting: options?.allowLocalForTesting,
      });
    } catch {
      return null;
    }
    if (!upstreamResult) return null;
  }
  try {
    return composeLayeredSnapshot(repository, branch, privateLayer, upstreamResult);
  } catch {
    return null;
  }
}

function gitStderrFromError(err: unknown): { stderr: string; killed: boolean } {
  if (!err || typeof err !== "object") {
    return { stderr: String(err ?? ""), killed: false };
  }
  const anyErr = err as any;
  const stderr = [anyErr.stderr, anyErr.stdout, anyErr.message]
    .filter((v) => typeof v === "string" && v.length > 0)
    .join("\n");
  const killed = Boolean(anyErr.killed || anyErr.code === "ETIMEDOUT");
  return { stderr, killed };
}

function classifyGitPushError(
  stderr: string,
  killed: boolean,
): { code: KitPublishErrorCode; message: string } {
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

async function resolveCommitAuthorArgs(
  gitBin: string,
  repoDir: string,
): Promise<{ args: string[]; usedFallback: boolean }> {
  let userName = "";
  let userEmail = "";
  try {
    const out = await runGit(
      gitBin,
      ["-C", repoDir, "config", "--get-regexp", "^user\\.(name|email)$"],
      3000,
    );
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

export async function probeGitWriteAccess(
  options: ProbeGitWriteAccessOptions,
): Promise<GitWriteProbeResult> {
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

function validateProfilesForSync(profiles: readonly Record<string, any>[], allowEmpty = false): void {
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
    if (!PROFILE_ID_RE.test(p.id)) {
      throw Error(`角色 ID 格式不合法：${p.id}`);
    }
    if (seen.has(p.id)) {
      throw Error(`存在重复的角色 ID：${p.id}`);
    }
    seen.add(p.id);
  }
}

function writeSkillFilesFromMemory(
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
    writeFileSync(dest, sourceFiles[rel], "utf8");
    if (process.platform !== "win32" && isExecutableSkillScript(rel)) {
      chmodSync(dest, 0o755);
    }
  }
}

function removeSkillDirSafe(skillsRoot: string, skillName: string): { ok: true } | { ok: false; message: string } {
  if (!SKILL_DIR_RE.test(skillName)) {
    return { ok: false, message: `非法技能名称：${skillName}` };
  }
  const skillDir = join(skillsRoot, skillName);
  let stat: ReturnType<typeof lstatSync> | null = null;
  try {
    stat = lstatSync(skillDir);
  } catch (err: any) {
    if (err?.code !== "ENOENT") throw err;
  }
  if (stat) {
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      return { ok: false, message: `拒绝删除非目录或软链接技能：${skillName}` };
    }
    rmSync(skillDir, { recursive: true, force: true });
  }
  return { ok: true };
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
    enablePaseoTools,
    profiles,
    upsertedProfiles,
    deletedProfiles,
    resetProfiles,
    profileOrder,
    upsertedSkills,
    deletedSkills,
    resetSkills,
    disabledUpstreamProfiles,
    disabledUpstreamSkills,
    extends: requestedExtends,
    materializeOnDisconnect = false,
    commitMessage,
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
  } catch (err: any) {
    return { ok: false, code: "VALIDATION_ERROR", message: String(err?.message ?? "配置校验失败") };
  }

  const capturedGen = cacheGeneration;
  const capturedProbeGen = writeProbeGeneration;
  return withKeyLock(fetchLocks, key, async () => {
    const slug = createHash("sha256").update(`${repository}\0${branch}`).digest("hex").slice(0, 12);
    const checkoutDir = join(mirrorRoot, slug);
    const stagingDir = join(mirrorRoot, `.${slug}.publish-${randomUUID()}`);

    try {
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
            runGit(
              gitBin,
              ["clone", "--no-hardlinks", "--depth", "1", "--", checkoutDir, stagingDir],
              20_000,
            ),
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
          return { ok: false, code: classified.code, message: classified.message };
        }
      }

      // Step 2: Optimistic CAS check against remote HEAD.
      const remoteHead = (await runGit(gitBin, ["-C", stagingDir, "rev-parse", "HEAD"], 15_000)).trim();
      if (!GIT_REV_RE.test(remoteHead)) {
        return { ok: false, code: "PUSH_FAILED", message: "无法解析远端分支最新提交" };
      }
      if (remoteHead !== baseRevision) {
        return {
          ok: false,
          code: "CONFLICT",
          message: "远端仓库已有新提交，为避免覆盖他人修改，本次提交已中止",
          remoteRevision: remoteHead,
        };
      }

      // Step 3: Read current private layer from stagingDir.
      const profilesPath = join(stagingDir, "profiles.json");
      const skillsRoot = join(stagingDir, "skills");
      assertDirNotSymlink(profilesPath, "profiles.json");
      assertDirNotSymlink(skillsRoot, "skills/");

      let prevPrivateLayer: RawLayerData | null = null;
      if (existsSync(profilesPath)) {
        try {
          prevPrivateLayer = readRawLayerFromCheckout(stagingDir, repository, branch, remoteHead, {
            role: "private",
            allowLocalForTesting,
          });
        } catch {
          prevPrivateLayer = null;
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
        } catch (err: any) {
          return {
            ok: false,
            code:
              err instanceof KitValidationError
                ? "VALIDATION_ERROR"
                : err instanceof UpstreamFetchError
                  ? "UPSTREAM_UNREACHABLE"
                  : "NETWORK_ERROR",
            message: String(err?.message ?? "无法读取上游套件以物化配置，请先联网同步上游后再断开"),
          };
        }
      }

      if (nextExtends !== null) {
        try {
          if (!extendsChanged) {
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
              forceRefresh: false,
              cacheTtlMs,
              allowLocalForTesting,
            });
          }
        } catch (err: any) {
          return {
            ok: false,
            code:
              err instanceof KitValidationError
                ? "VALIDATION_ERROR"
                : err instanceof UpstreamFetchError
                  ? "UPSTREAM_UNREACHABLE"
                  : "NETWORK_ERROR",
            message: String(err?.message ?? "拉取上游共享套件失败，无法完成保存"),
          };
        }
      }

      let preservedPrompt: string | undefined = prevPrivateLayer?.appendSystemPrompt;
      let preservedSkillTargets: string[] | undefined = prevPrivateLayer?.skillTargets;
      const prevPrivateProfiles = prevPrivateLayer?.profiles ?? [];
      const prevProfileOrder = prevPrivateLayer?.profileOrder;
      const prevDisabledProfiles = prevPrivateLayer?.disabledUpstreamProfiles ?? [];
      const prevDisabledSkills = prevPrivateLayer?.disabledUpstreamSkills ?? [];

      // Step 3a: Compute next private profiles, disabled upstream profiles, and minimized profile_order.
      const upstreamProfiles = nextUpstreamResult?.layer.profiles ?? [];
      const upstreamProfileMap = new Map(upstreamProfiles.map((p) => [p.id, p]));
      let nextPrivateProfilesArray: Record<string, any>[] = [];
      const workingDisabledProfiles = new Set<string>(
        nextExtends ? (disabledUpstreamProfiles ?? prevDisabledProfiles) : [],
      );
      let candidateOrder: string[] | undefined;

      if (profiles !== undefined) {
        // Backward-compatible full profiles mode (still CoW-aware when extends is active!).
        if (nextExtends === null) {
          nextPrivateProfilesArray = profiles;
          workingDisabledProfiles.clear();
          candidateOrder = undefined;
        } else {
          const prevPrivateIdSet = new Set(prevPrivateProfiles.map((p) => p.id));
          const submittedById = new Map(profiles.map((p) => [p.id, p]));
          for (const p of profiles) {
            const up = upstreamProfileMap.get(p.id);
            if (!prevPrivateIdSet.has(p.id) && up && profilesCanonicallyEqual(p, up)) {
              // Untouched upstream profile: never materialize into private profiles.json!
              continue;
            }
            nextPrivateProfilesArray.push(p);
          }
          if (disabledUpstreamProfiles === undefined) {
            for (const up of upstreamProfiles) {
              if (!submittedById.has(up.id)) {
                workingDisabledProfiles.add(up.id);
              } else {
                workingDisabledProfiles.delete(up.id);
              }
            }
          }
          candidateOrder =
            profileOrder === null
              ? undefined
              : profileOrder !== undefined
                ? profileOrder
                : profiles.map((p) => p.id);
        }
      } else {
        // Delta-first Copy-on-Write mode.
        const workingPrivateMap = new Map<string, Record<string, any>>();
        if (prevExtends !== null && nextExtends === null && materializeOnDisconnect && prevUpstreamResult) {
          const prevComposed = composeLayeredSnapshot(repository, branch, prevPrivateLayer!, prevUpstreamResult);
          for (const p of prevComposed.bundle.profiles) {
            workingPrivateMap.set(p.id, structuredClone(p));
          }
        } else {
          for (const p of prevPrivateProfiles) {
            workingPrivateMap.set(p.id, structuredClone(p));
          }
        }

        const upsertedIdSet = new Set((upsertedProfiles ?? []).map((p) => p.id));

        for (const id of resetProfiles ?? []) {
          workingPrivateMap.delete(id);
        }
        for (const id of deletedProfiles ?? []) {
          workingPrivateMap.delete(id);
        }
        for (const id of workingDisabledProfiles) {
          if (!upsertedIdSet.has(id) && workingPrivateMap.has(id)) {
            workingPrivateMap.delete(id);
          }
        }
        for (const p of upsertedProfiles ?? []) {
          workingDisabledProfiles.delete(p.id);
          // In delta mode, every entry in upsertedProfiles is an explicit user upsert
          // (new role, edited role, or explicit "Convert to Private Override" pin).
          // Always materialize it into private profiles.json; reverting to upstream uses resetProfiles.
          workingPrivateMap.set(p.id, p);
        }

        nextPrivateProfilesArray = [...workingPrivateMap.values()];

        if (nextExtends === null) {
          workingDisabledProfiles.clear();
          if (profileOrder && profileOrder.length > 0) {
            const byId = new Map(nextPrivateProfilesArray.map((p) => [p.id, p]));
            const placed = new Set<string>();
            const reordered: Record<string, any>[] = [];
            for (const id of profileOrder) {
              const hit = byId.get(id);
              if (hit && !placed.has(id)) {
                placed.add(id);
                reordered.push(hit);
              }
            }
            for (const p of nextPrivateProfilesArray) {
              if (!placed.has(p.id)) {
                placed.add(p.id);
                reordered.push(p);
              }
            }
            nextPrivateProfilesArray = reordered;
          }
          candidateOrder = undefined;
        } else {
          candidateOrder =
            profileOrder === null
              ? undefined
              : profileOrder !== undefined
                ? profileOrder
                : prevProfileOrder;
        }
      }

      // Minimize profile_order: omit if standalone or identical to default merge order.
      let finalProfileOrder: string[] | undefined;
      if (nextExtends !== null && candidateOrder && candidateOrder.length > 0) {
        const privateIdSet = new Set(nextPrivateProfilesArray.map((p) => p.id));
        const defaultMergeIds: string[] = [];
        for (const up of upstreamProfiles) {
          if (privateIdSet.has(up.id) || !workingDisabledProfiles.has(up.id)) {
            defaultMergeIds.push(up.id);
          }
        }
        for (const pr of nextPrivateProfilesArray) {
          if (!upstreamProfileMap.has(pr.id)) {
            defaultMergeIds.push(pr.id);
          }
        }
        const activeIdSet = new Set(defaultMergeIds);
        const filteredOrder: string[] = [];
        const seenOrder = new Set<string>();
        for (const id of candidateOrder) {
          if (activeIdSet.has(id) && !seenOrder.has(id)) {
            seenOrder.add(id);
            filteredOrder.push(id);
          }
        }
        const effectiveOrderIds = [
          ...filteredOrder,
          ...defaultMergeIds.filter((id) => !seenOrder.has(id)),
        ];
        const sameAsDefault =
          effectiveOrderIds.length === defaultMergeIds.length &&
          effectiveOrderIds.every((id, idx) => id === defaultMergeIds[idx]);
        if (!sameAsDefault) {
          finalProfileOrder = effectiveOrderIds;
        }
      }

      // Step 3b: Apply skill mutations (with CoW companion preservation & disconnect materialization).
      const workingDisabledSkills = new Set<string>(
        nextExtends ? (disabledUpstreamSkills ?? prevDisabledSkills) : [],
      );
      const upstreamFiles = nextUpstreamResult?.layer.files ?? {};
      const upstreamSkillSet = new Set(nextUpstreamResult?.layer.skills ?? []);
      const upsertedSkillNames = new Set(upsertedSkills.map((s) => s.name));

      if (prevExtends !== null && nextExtends === null && materializeOnDisconnect && prevUpstreamResult) {
        const prevDisabledSet = new Set(prevDisabledSkills);
        for (const skillName of prevUpstreamResult.layer.skills) {
          if (!prevDisabledSet.has(skillName) && !existsSync(join(skillsRoot, skillName))) {
            writeSkillFilesFromMemory(skillsRoot, skillName, prevUpstreamResult.layer.files);
          }
        }
        if (preservedSkillTargets === undefined && prevUpstreamResult.layer.skillTargets) {
          preservedSkillTargets = prevUpstreamResult.layer.skillTargets;
        }
      }

      for (const skillName of resetSkills ?? []) {
        const removed = removeSkillDirSafe(skillsRoot, skillName);
        if (!removed.ok) {
          return { ok: false, code: "VALIDATION_ERROR", message: removed.message };
        }
      }

      for (const skillName of deletedSkills) {
        const removed = removeSkillDirSafe(skillsRoot, skillName);
        if (!removed.ok) {
          return { ok: false, code: "VALIDATION_ERROR", message: removed.message };
        }
        if (
          nextExtends !== null &&
          profiles !== undefined &&
          disabledUpstreamSkills === undefined &&
          upstreamSkillSet.has(skillName)
        ) {
          workingDisabledSkills.add(skillName);
        }
      }

      for (const skillName of workingDisabledSkills) {
        if (!upsertedSkillNames.has(skillName)) {
          const removed = removeSkillDirSafe(skillsRoot, skillName);
          if (!removed.ok) {
            return { ok: false, code: "VALIDATION_ERROR", message: removed.message };
          }
        }
      }

      for (const item of upsertedSkills) {
        if (!SKILL_DIR_RE.test(item.name)) {
          return { ok: false, code: "VALIDATION_ERROR", message: `非法技能名称：${item.name}` };
        }
        workingDisabledSkills.delete(item.name);
        const finalMd = normalizeSkillMd(item.skillMd);
        const skillDir = join(skillsRoot, item.name);
        const existsLocally = existsSync(skillDir);

        if (!existsLocally && nextExtends !== null && upstreamSkillSet.has(item.name)) {
          // Every entry in upsertedSkills is an explicit user upsert (edited skill or explicit
          // "Freeze as Private Override" pin). Copy ALL companion files (including executable
          // scripts with 0o755) from validated in-memory upstream BEFORE writing SKILL.md!
          writeSkillFilesFromMemory(skillsRoot, item.name, upstreamFiles);
        }

        assertDirNotSymlink(skillsRoot, "skills/");
        mkdirSync(skillsRoot, { recursive: true });
        assertDirNotSymlink(skillDir, `skills/${item.name}`);
        mkdirSync(skillDir, { recursive: true });
        const skillMdPath = join(skillDir, "SKILL.md");
        assertDirNotSymlink(skillMdPath, `skills/${item.name}/SKILL.md`);
        writeFileSync(skillMdPath, finalMd, "utf8");
      }

      // Materialize inherited append_system_prompt on disconnect ONLY if all referenced skills remain active.
      if (
        prevExtends !== null &&
        nextExtends === null &&
        materializeOnDisconnect &&
        prevUpstreamResult &&
        preservedPrompt === undefined &&
        prevUpstreamResult.layer.appendSystemPrompt !== undefined
      ) {
        const afterSkills = new Set(collectOptionalSkills(skillsRoot).skills);
        const referenced = extractReferencedSkillsFromPrompt(prevUpstreamResult.layer.appendSystemPrompt);
        if (referenced.every((name) => afterSkills.has(name))) {
          preservedPrompt = prevUpstreamResult.layer.appendSystemPrompt;
        }
      }

      // Clean up empty skills/ directory so thin overlay repos stay clean.
      if (existsSync(skillsRoot)) {
        const remainingEntries = readdirSync(skillsRoot);
        if (remainingEntries.length === 0) {
          rmSync(skillsRoot, { recursive: true, force: true });
        }
      }

      const sortedDisabledProfiles = [...workingDisabledProfiles].sort();
      const sortedDisabledSkills = [...workingDisabledSkills].sort();
      const profilesDoc: Record<string, unknown> = {
        version: 1,
        enable_paseo_tools: Boolean(enablePaseoTools),
        ...(nextExtends ? { extends: nextExtends } : {}),
        ...(preservedPrompt !== undefined ? { append_system_prompt: preservedPrompt } : {}),
        ...(preservedSkillTargets !== undefined ? { skill_targets: preservedSkillTargets } : {}),
        ...(finalProfileOrder && finalProfileOrder.length > 0 ? { profile_order: finalProfileOrder } : {}),
        ...(nextExtends && sortedDisabledProfiles.length > 0
          ? { disabled_upstream_profiles: sortedDisabledProfiles }
          : {}),
        ...(nextExtends && sortedDisabledSkills.length > 0
          ? { disabled_upstream_skills: sortedDisabledSkills }
          : {}),
        profiles: nextPrivateProfilesArray,
      };
      writeFileSync(profilesPath, JSON.stringify(profilesDoc, null, 2) + "\n", "utf8");

      // Step 4: Validate resulting composed bundle integrity BEFORE commit.
      let validatedPrivateLayer: RawLayerData;
      try {
        validatedPrivateLayer = readRawLayerFromCheckout(stagingDir, repository, branch, remoteHead, {
          role: "private",
          allowLocalForTesting,
        });
        composeLayeredSnapshot(repository, branch, validatedPrivateLayer, nextUpstreamResult);
      } catch (err: any) {
        return {
          ok: false,
          code: "VALIDATION_ERROR",
          message: String(err?.message ?? "共享套件内容校验失败（至少需保留 1 个角色与 1 个技能）"),
        };
      }

      const { args: authorArgs, usedFallback } = await resolveCommitAuthorArgs(gitBin, stagingDir);

      const hasSkillsInIndex = (
        await runGit(gitBin, ["-C", stagingDir, "ls-files", "--", "skills"], 10_000)
      ).trim().length > 0;
      const gitPathspecs =
        existsSync(skillsRoot) || hasSkillsInIndex ? ["profiles.json", "skills"] : ["profiles.json"];

      // Step 5: Detect no-op changes cleanly (no empty commits).
      const statusOut = (
        await runGit(gitBin, ["-C", stagingDir, "status", "--porcelain", "--", ...gitPathspecs], 15_000)
      ).trim();
      if (!statusOut) {
        const snapshot = composeLayeredSnapshot(repository, branch, validatedPrivateLayer, nextUpstreamResult);
        await atomicSwapMirrorDir(key, mirrorRoot, slug, stagingDir, checkoutDir);
        if (capturedGen === cacheGeneration) {
          invalidateSnapshotCacheForMirror(key);
          snapshotCache.set(key, { expiresAt: Date.now() + cacheTtlMs, snapshot });
        }
        return {
          ok: true,
          unchanged: true,
          previousRevision: remoteHead,
          newRevision: remoteHead,
          snapshot,
          gitIdentityFallback: usedFallback,
        };
      }

      // Step 6: Stage strictly profiles.json (& skills/ if present or tracked), verify diff scope, and commit.
      await runGit(gitBin, ["-C", stagingDir, "add", "-A", "--", ...gitPathspecs], 15_000);
      const stagedPaths = (
        await runGit(
          gitBin,
          ["-C", stagingDir, "-c", "core.quotepath=false", "diff", "--cached", "--name-only"],
          15_000,
        )
      )
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (stagedPaths.length === 0) {
        const snapshot = composeLayeredSnapshot(repository, branch, validatedPrivateLayer, nextUpstreamResult);
        await atomicSwapMirrorDir(key, mirrorRoot, slug, stagingDir, checkoutDir);
        if (capturedGen === cacheGeneration) {
          invalidateSnapshotCacheForMirror(key);
          snapshotCache.set(key, { expiresAt: Date.now() + cacheTtlMs, snapshot });
        }
        return {
          ok: true,
          unchanged: true,
          previousRevision: remoteHead,
          newRevision: remoteHead,
          snapshot,
          gitIdentityFallback: usedFallback,
        };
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

      const finalCommitMsg =
        sanitizeCommitMessage(commitMessage) ?? "chore(kit): update shared profiles and skills";
      await runGit(
        gitBin,
        ["-C", stagingDir, ...authorArgs, "commit", "-m", finalCommitMsg],
        20_000,
      );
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
      await atomicSwapMirrorDir(key, mirrorRoot, slug, stagingDir, checkoutDir);
      if (capturedGen === cacheGeneration) {
        invalidateSnapshotCacheForMirror(key);
        snapshotCache.set(key, { expiresAt: Date.now() + cacheTtlMs, snapshot });
      }
      if (capturedProbeGen === writeProbeGeneration) {
        writeProbeCache.set(key, {
          expiresAt: Date.now() + WRITE_PROBE_OK_TTL_MS,
          result: { writable: true, reason: null, readOnlyCode: null, gitIdentityFallback: usedFallback },
        });
      }
      return {
        ok: true,
        unchanged: false,
        previousRevision: remoteHead,
        newRevision,
        snapshot,
        gitIdentityFallback: usedFallback,
      };
    } catch (err: any) {
      const raw = String(err?.message ?? "").replace(/\s+/g, " ").trim();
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
    } catch (err: any) {
      return {
        ok: false,
        code: "VALIDATION_ERROR",
        message: String(err?.message ?? "上游共享套件配置校验失败"),
      };
    }
  }

  return withKeyLock(fetchLocks, key, async () => {
    const slug = createHash("sha256").update(`${repository}\0${branch}`).digest("hex").slice(0, 12);
    const checkoutDir = join(mirrorRoot, slug);
    const stagingDir = join(mirrorRoot, `.${slug}.init-${randomUUID()}`);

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
        } catch (err: any) {
          return {
            ok: false,
            code:
              err instanceof KitValidationError
                ? "VALIDATION_ERROR"
                : err instanceof UpstreamFetchError
                  ? "UPSTREAM_UNREACHABLE"
                  : "NETWORK_ERROR",
            message: String(err?.message ?? "拉取上游共享套件失败，无法完成初始化"),
          };
        }
      }

      // Step 1: Probe remote branch existence first (never force-push or overwrite existing kit).
      let lsOut = "";
      try {
        lsOut = await runGit(
          gitBin,
          ["ls-remote", "--heads", "--", repository, `refs/heads/${branch}`],
          15_000,
        );
      } catch (err) {
        const { stderr, killed } = gitStderrFromError(err);
        const classified = classifyGitPushError(stderr, killed);
        return { ok: false, code: classified.code, message: classified.message };
      }

      const expectedRef = `refs/heads/${branch}`;
      const remoteBranchExists = lsOut
        .split(/\r?\n/)
        .some((line) => line.trim().split(/\s+/)[1] === expectedRef);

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
          return { ok: false, code: classified.code, message: classified.message };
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
              Boolean(existingRaw.extends) ||
              (existingRaw.profiles.length > 0 && existingRaw.skills.length > 0);
          }
        } catch {
          alreadyInitialized = false;
        }
        if (alreadyInitialized) {
          return {
            ok: false,
            code: "CONFLICT",
            message: "该配置仓库已初始化完成，请刷新后直接编辑",
          };
        }
      } else {
        mkdirSync(stagingDir, { recursive: true, mode: 0o700 });
        await runGit(gitBin, ["init", "-b", branch, stagingDir], 15_000);
        await runGit(gitBin, ["-C", stagingDir, "remote", "add", "origin", repository], 10_000);
      }

      // Step 2: Seed files (preserving any existing README/LICENSE).
      const profilesPath = join(stagingDir, "profiles.json");
      const skillsRoot = join(stagingDir, "skills");
      assertDirNotSymlink(profilesPath, "profiles.json");
      assertDirNotSymlink(skillsRoot, "skills/");

      if (extendsCfg) {
        if (!existsSync(profilesPath)) {
          const profilesDoc = {
            version: 1,
            enable_paseo_tools: true,
            extends: extendsCfg,
            profiles: [],
          };
          writeFileSync(profilesPath, JSON.stringify(profilesDoc, null, 2) + "\n", "utf8");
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
            let preservedProfiles: Record<string, any>[] = [];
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
                typeof existingObj.enable_paseo_tools === "boolean"
                  ? existingObj.enable_paseo_tools
                  : true,
              extends: extendsCfg,
              profiles: preservedProfiles,
            };
            writeFileSync(profilesPath, JSON.stringify(mergedDoc, null, 2) + "\n", "utf8");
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
          writeFileSync(profilesPath, JSON.stringify(profilesDoc, null, 2) + "\n", "utf8");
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
          writeFileSync(
            join(starterDir, "SKILL.md"),
            locale === "zh-CN" ? STARTER_SKILL_MD_ZH : STARTER_SKILL_MD_EN,
            "utf8",
          );
        }
      }

      // Step 3: Validate resulting composed kit integrity BEFORE commit.
      try {
        const previewRaw = readRawLayerFromCheckout(stagingDir, repository, branch, "0".repeat(40), {
          role: "private",
          allowLocalForTesting,
        });
        composeLayeredSnapshot(repository, branch, previewRaw, upstreamResult);
      } catch (err: any) {
        return {
          ok: false,
          code: "VALIDATION_ERROR",
          message: String(err?.message ?? "初始化共享配置内容校验失败"),
        };
      }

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
        await runGit(
          gitBin,
          ["-C", stagingDir, "push", "-u", "origin", `HEAD:refs/heads/${branch}`],
          45_000,
        );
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
      await atomicSwapMirrorDir(key, mirrorRoot, slug, stagingDir, checkoutDir);
      if (capturedGen === cacheGeneration) {
        invalidateSnapshotCacheForMirror(key);
        snapshotCache.set(key, { expiresAt: Date.now() + cacheTtlMs, snapshot });
      }
      if (capturedProbeGen === writeProbeGeneration) {
        writeProbeCache.set(key, {
          expiresAt: Date.now() + 5 * 60_000,
          result: { writable: true, reason: null, readOnlyCode: null, gitIdentityFallback: usedFallback },
        });
      }
      return {
        ok: true,
        newRevision,
        snapshot,
        gitIdentityFallback: usedFallback,
      };
    } catch (err: any) {
      const raw = String(err?.message ?? "").replace(/\s+/g, " ").trim();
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

export async function readCachedMirrorSummary(
  repository: string,
  branch: string,
  mirrorRoot = join(homedir(), ".paseo-shared", "hub-mirror"),
  gitBin = "git",
  options?: { allowLocalForTesting?: boolean; locale?: ExtendsLocale },
): Promise<CachedMirrorSummary> {
  const mirrorKey = buildMirrorKey(mirrorRoot, repository, branch);
  const cacheKey = buildSnapshotCacheKey(mirrorRoot, repository, branch, options?.locale);
  const cached = snapshotCache.get(cacheKey);
  if (cached) {
    return {
      sourceRevision: cached.snapshot.sourceRevision,
      privateRevision: cached.snapshot.privateRevision ?? cached.snapshot.sourceRevision.split("+")[0],
      profiles: cached.snapshot.bundle.profiles,
      skills: cached.snapshot.skills,
      enablePaseoTools: cached.snapshot.bundle.enable_paseo_tools,
      extends: cached.snapshot.extends ?? null,
      upstream: cached.snapshot.upstream ?? null,
    };
  }
  const snap = await readCachedMirrorSnapshot(repository, branch, mirrorRoot, gitBin, options);
  if (snap) {
    return {
      sourceRevision: snap.sourceRevision,
      privateRevision: snap.privateRevision ?? snap.sourceRevision.split("+")[0],
      profiles: snap.bundle.profiles,
      skills: snap.skills,
      enablePaseoTools: snap.bundle.enable_paseo_tools,
      extends: snap.extends ?? null,
      upstream: snap.upstream ?? null,
    };
  }
  const slug = createHash("sha256").update(`${repository}\0${branch}`).digest("hex").slice(0, 12);
  const checkoutDir = join(mirrorRoot, slug);
  return withMirrorReadLock(mirrorKey, () =>
    withKeyLock(worktreeLocks, mirrorKey, async () => {
      if (!existsSync(join(checkoutDir, ".git"))) return { sourceRevision: null };
      try {
        const rev = (await runGit(gitBin, ["-C", checkoutDir, "rev-parse", "HEAD"], 5000)).trim();
        if (!GIT_REV_RE.test(rev)) return { sourceRevision: null };
        return { sourceRevision: rev, privateRevision: rev };
      } catch {
        return { sourceRevision: null };
      }
    }),
  );
}
