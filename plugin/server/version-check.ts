import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import type {
  HubPluginVersionInput,
  HubPluginVersionOutput,
  PluginInstallKind,
} from "../shared/contracts.ts";
import { canonicalRepoId } from "../shared/settings.ts";
import {
  buildReleaseTagUrl,
  compareSemverToStable,
  compareStableSemver,
  parseAnySemver,
  parseStableSemver,
  PLUGIN_REPO_HTTPS_URL,
  PLUGIN_VERSION,
  STABLE_TAG_REF_RE,
} from "../shared/version.ts";

const execFileAsync = promisify(execFile);

const SAFE_PLUGIN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const DEFAULT_PLUGIN_ID = "paseo-fleet";
const LEGACY_PLUGIN_ID = "paseo-shared-manager";

export const DEFAULT_POSITIVE_CACHE_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
export const DEFAULT_NEGATIVE_COOLDOWN_MS = 15 * 60 * 1000; // 15 minutes
export const DEFAULT_LS_REMOTE_TIMEOUT_MS = 8_000; // 8 seconds

interface PersistedPluginUpdateState {
  version: 1;
  dismissedVersion: string | null;
  cachedLatestStableVersion: string | null;
  cachedCheckedAt: string | null;
}

export interface DetectedPluginInstallation {
  pluginId: string;
  installKind: PluginInstallKind;
}

export interface PluginVersionCheckerOptions {
  currentVersion?: string;
  remoteUrl?: string;
  stateFilePath?: string | null;
  paseoHome?: string;
  gitBin?: string;
  probeTimeoutMs?: number;
  positiveTtlMs?: number;
  negativeCooldownMs?: number;
  now?: () => number;
  probeRemoteTags?: (remoteUrl: string) => Promise<string>;
  detectInstall?: (paseo: ConfigReader) => Promise<DetectedPluginInstallation>;
  forceEnableInTests?: boolean;
  ignoreDisableEnv?: boolean;
  forceNotifyLocalDir?: boolean;
}

function sanitizeShortError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? "probe failed");
  const singleLine = raw.replace(/\s+/g, " ").trim();
  if (!singleLine) return "Remote tag check failed";
  if (
    /password|token|secret|private.?key|authorization|cookie|\/\/[^/\s@]+@|\b(?:gh[pousr]_|github_pat_|glpat-)/i.test(
      singleLine,
    )
  ) {
    return "Remote tag check failed";
  }
  return singleLine.slice(0, 220);
}

function sanitizePluginId(candidate: unknown): string {
  if (typeof candidate === "string" && SAFE_PLUGIN_ID_RE.test(candidate.trim())) {
    return candidate.trim();
  }
  return DEFAULT_PLUGIN_ID;
}

function expandHomePath(rawPath: string): string {
  if (rawPath === "~") return homedir();
  if (rawPath.startsWith("~/") || rawPath.startsWith("~\\")) {
    return join(homedir(), rawPath.slice(2));
  }
  return rawPath;
}

/**
 * Parse `git ls-remote --tags --refs` stdout and return the highest stable `X.Y.Z` version,
 * ignoring `-rc.*`, `-beta.*`, annotated deref `^{}`, and malformed tag names.
 */
export function parseLatestStableTagFromLsRemote(stdout: string): string | null {
  if (typeof stdout !== "string" || !stdout.trim()) return null;
  let best: string | null = null;
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const tabIdx = line.search(/\s+/);
    if (tabIdx <= 0) continue;
    const ref = line.slice(tabIdx).trim();
    const match = STABLE_TAG_REF_RE.exec(ref);
    if (!match) continue;
    const candidate = `${match[1]}.${match[2]}.${match[3]}`;
    if (!parseStableSemver(candidate)) continue;
    if (best === null || compareStableSemver(candidate, best) > 0) {
      best = candidate;
    }
  }
  return best;
}

/**
 * Build the exact one-line Paseo CLI update/reload command tailored to how Paseo installed the plugin.
 */
export function buildPluginUpdateCommand(
  pluginId: string,
  installKind: PluginInstallKind,
  latestStableVersion: string | null,
): string {
  const safeId = sanitizePluginId(pluginId);
  const validLatest = latestStableVersion ? parseStableSemver(latestStableVersion)?.version ?? null : null;
  switch (installKind) {
    case "managed_git":
      return validLatest
        ? `paseo plugin update ${safeId} --ref v${validLatest}`
        : `paseo plugin update ${safeId} --yes`;
    case "managed_npm":
      return validLatest
        ? `paseo plugin update ${safeId} --version ${validLatest}`
        : `paseo plugin update ${safeId} --yes`;
    case "local_dir":
      return `paseo plugin reload ${safeId}`;
    case "managed_registry":
    case "unknown":
    default:
      return `paseo plugin update ${safeId} --yes`;
  }
}

export function buildGitLsRemoteEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...baseEnv,
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
    GCM_INTERACTIVE: "never",
    GIT_ASKPASS: "",
    SSH_ASKPASS: "",
    SSH_ASKPASS_REQUIRE: "never",
    LC_MESSAGES: "C",
  };
  delete env.LC_ALL;
  if (platform !== "win32" && !env.GIT_SSH_COMMAND) {
    env.GIT_SSH_COMMAND = "ssh -o BatchMode=yes -o ConnectTimeout=8";
  }
  return env;
}

export async function runGitLsRemoteTags(
  remoteUrl: string,
  options?: { gitBin?: string; timeoutMs?: number },
): Promise<string> {
  const gitBin = options?.gitBin ?? "git";
  const timeoutMs = options?.timeoutMs ?? DEFAULT_LS_REMOTE_TIMEOUT_MS;
  const { stdout } = await execFileAsync(
    gitBin,
    [
      "-c",
      "protocol.ext.allow=never",
      "-c",
      "credential.interactive=never",
      "-c",
      "http.lowSpeedLimit=1000",
      "-c",
      "http.lowSpeedTime=8",
      "ls-remote",
      "--tags",
      "--refs",
      "--",
      remoteUrl,
    ],
    {
      timeout: timeoutMs,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
      env: buildGitLsRemoteEnv(),
    },
  );
  return typeof stdout === "string" ? stdout : String(stdout ?? "");
}

function readRegularJsonObject(filePath: string): Record<string, unknown> | null {
  try {
    const st = lstatSync(filePath);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
    return isRecord(parsed) && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isFleetRepoRemote(remote: unknown): boolean {
  if (typeof remote !== "string" || !remote.trim()) return false;
  const canon = canonicalRepoId(remote.trim()).toLowerCase();
  return (
    canon.endsWith("/paseo-fleet") ||
    canon.endsWith("/paseo-shared-manager") ||
    canon === "github.com/scrates1/paseo-fleet"
  );
}

type ConfigReader = { config?: { get(): Promise<unknown> } } | null | undefined;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

function matchesFleetSource(record: Record<string, unknown>): boolean {
  const id = isRecord(record.registry) ? record.registry.id : undefined;
  return id === DEFAULT_PLUGIN_ID || id === LEGACY_PLUGIN_ID || isFleetRepoRemote(record.remote);
}

function classifySourceRecord(record: unknown): PluginInstallKind {
  if (!isRecord(record)) return "local_dir";
  if (record.registry && typeof record.registry === "object") {
    return "managed_registry";
  }
  if (record.kind === "npm") {
    return "managed_npm";
  }
  if (record.kind === "git" || typeof record.remote === "string") {
    return "managed_git";
  }
  return "unknown";
}

/**
 * If Paseo daemon was launched with a custom `--home` without setting `PASEO_HOME` in `process.env`,
 * infer `<customHome>/plugins/sources.json` by walking up from configured managed plugin paths
 * (`<paseoHome>/plugins/<pluginId>/<versionRoot>/(checkout|node_modules)/...`).
 */
function findSourcesJsonFromPluginPaths(entries: ReadonlyArray<{ id: string; path?: string }>): string | null {
  for (const entry of entries) {
    if (!entry.path) continue;
    let cur = resolve(expandHomePath(entry.path));
    for (let depth = 0; depth < 7; depth++) {
      const parent = dirname(cur);
      if (parent === cur) break;
      if (basename(parent) === "plugins" && basename(cur) === entry.id) {
        const candidate = join(parent, "sources.json");
        try {
          const st = lstatSync(candidate);
          if (!st.isSymbolicLink() && st.isFile()) {
            return candidate;
          }
        } catch {
          // Ignore missing or unreadable candidate.
        }
      }
      cur = parent;
    }
  }
  return null;
}

async function readPluginEntries(paseo: ConfigReader) {
  let rawPlugins: unknown = null;
  if (typeof paseo?.config?.get === "function") {
    try {
      const cfgRes = await paseo.config.get();
      if (isRecord(cfgRes)) {
        rawPlugins = (isRecord(cfgRes.config) ? cfgRes.config.plugins : undefined) ?? cfgRes.plugins;
      }
    } catch {
      rawPlugins = null;
    }
  }

  const entries: Array<{ id: string; path?: string; enabled: boolean }> = [];
  if (Array.isArray(rawPlugins)) {
    for (const item of rawPlugins) {
      if (isRecord(item) && typeof item.id === "string") {
        entries.push({
          id: item.id,
          path: typeof item.path === "string" ? item.path : undefined,
          enabled: item.enabled !== false,
        });
      }
    }
  } else if (isRecord(rawPlugins)) {
    for (const [id, val] of Object.entries(rawPlugins)) {
      entries.push({
        id,
        path: isRecord(val) && typeof val.path === "string" ? val.path : undefined,
        enabled: !(isRecord(val) && val.enabled === false),
      });
    }
  }

  // Prioritize enabled entries ahead of disabled remnants so disabled entries never shadow active installs.
  entries.sort((a, b) => Number(b.enabled) - Number(a.enabled));

  return entries;
}

/**
 * Inspect `paseo.config.get()` + `$PASEO_HOME/plugins/sources.json` to determine the actual
 * installed plugin ID and installation kind (`managed_git`, `managed_registry`, `managed_npm`, `local_dir`, `unknown`).
 */
export async function detectPluginInstallation(
  paseo: ConfigReader,
  options?: { paseoHome?: string },
): Promise<DetectedPluginInstallation> {
  const entries = await readPluginEntries(paseo);
  let sourcesPath: string;
  if (options?.paseoHome) {
    sourcesPath = join(resolve(expandHomePath(options.paseoHome)), "plugins", "sources.json");
  } else {
    const inferred = findSourcesJsonFromPluginPaths(entries);
    const defaultHome = resolve(expandHomePath(process.env.PASEO_HOME ?? join(homedir(), ".paseo")));
    sourcesPath = inferred ?? join(defaultHome, "plugins", "sources.json");
  }
  const sources = readRegularJsonObject(sourcesPath) ?? {};

  if (entries.length === 0 && Object.keys(sources).length === 0) {
    return { pluginId: DEFAULT_PLUGIN_ID, installKind: "unknown" };
  }

  const resolveMatchForEntries = (
    subset: ReadonlyArray<{ id: string; path?: string; enabled: boolean }>,
  ): DetectedPluginInstallation | null => {
    // Priority 1: Exact canonical or legacy plugin ID in subset
    for (const targetId of [DEFAULT_PLUGIN_ID, LEGACY_PLUGIN_ID]) {
      const entry = subset.find((e) => e.id === targetId);
      if (entry) {
        const rec = Object.prototype.hasOwnProperty.call(sources, targetId)
          ? sources[targetId]
          : undefined;
        return {
          pluginId: sanitizePluginId(targetId),
          installKind: rec ? classifySourceRecord(rec) : "local_dir",
        };
      }
    }

    // Priority 2: Custom `--id` in subset matched by sources.json remote URL or registry ID
    for (const entry of subset) {
      const rec = Object.prototype.hasOwnProperty.call(sources, entry.id)
        ? sources[entry.id]
        : undefined;
      if (!isRecord(rec)) continue;
      if (matchesFleetSource(rec)) {
        return {
          pluginId: sanitizePluginId(entry.id),
          installKind: classifySourceRecord(rec),
        };
      }
    }

    // Priority 3: Custom `--id` in subset matched by reading `<entry.path>/paseo-plugin.json`
    for (const entry of subset) {
      if (!entry.path) continue;
      const manifestPath = join(resolve(expandHomePath(entry.path)), "paseo-plugin.json");
      const manifest = readRegularJsonObject(manifestPath);
      if (manifest?.id === DEFAULT_PLUGIN_ID || manifest?.id === LEGACY_PLUGIN_ID) {
        const rec = Object.prototype.hasOwnProperty.call(sources, entry.id)
          ? sources[entry.id]
          : undefined;
        return {
          pluginId: sanitizePluginId(entry.id),
          installKind: rec ? classifySourceRecord(rec) : "local_dir",
        };
      }
    }

    return null;
  };

  const enabledEntries = entries.filter((e) => e.enabled);
  const disabledEntries = entries.filter((e) => !e.enabled);

  const fromEnabled = resolveMatchForEntries(enabledEntries);
  if (fromEnabled) return fromEnabled;

  // Fallback when config.plugins wasn't available (e.g. partial mock) — inspect sources.json directly
  if (entries.length === 0) {
    for (const targetId of [DEFAULT_PLUGIN_ID, LEGACY_PLUGIN_ID]) {
      if (Object.prototype.hasOwnProperty.call(sources, targetId)) {
        return {
          pluginId: sanitizePluginId(targetId),
          installKind: classifySourceRecord(sources[targetId]),
        };
      }
    }
    for (const [id, rec] of Object.entries(sources)) {
      if (!isRecord(rec)) continue;
      if (matchesFleetSource(rec)) {
        return {
          pluginId: sanitizePluginId(id),
          installKind: classifySourceRecord(rec),
        };
      }
    }
  }

  const fromDisabled = resolveMatchForEntries(disabledEntries);
  if (fromDisabled) return fromDisabled;

  return { pluginId: DEFAULT_PLUGIN_ID, installKind: "unknown" };
}

export function assertSafePrivateFileTarget(filePath: string): void {
  const dir = dirname(filePath);
  let dirStat: ReturnType<typeof lstatSync> | null = null;
  try {
    dirStat = lstatSync(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code !== "ENOENT") throw err;
  }
  if (dirStat) {
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw new Error("Plugin update state directory is unsafe");
    }
  } else {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  try {
    chmodSync(dir, 0o700);
  } catch {
    // Best-effort chmod on platforms without POSIX mode bits.
  }
  let fileStat: ReturnType<typeof lstatSync> | null = null;
  try {
    fileStat = lstatSync(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code !== "ENOENT") throw err;
  }
  if (fileStat && (fileStat.isSymbolicLink() || !fileStat.isFile())) {
    throw new Error("Plugin update state path is unsafe");
  }
}

function writePrivateJsonAtomic(filePath: string, payload: PersistedPluginUpdateState): void {
  assertSafePrivateFileTarget(filePath);
  const tmpPath = `${filePath}.tmp.${process.pid}.${randomUUID()}`;
  const serialized = `${JSON.stringify(payload, null, 2)}\n`;
  let fd: number | null = null;
  try {
    fd = openSync(tmpPath, "wx", 0o600);
    writeSync(fd, serialized, undefined, "utf8");
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    try {
      chmodSync(tmpPath, 0o600);
    } catch {
      // Best-effort chmod.
    }
    renameSync(tmpPath, filePath);
  } catch (err) {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close failure.
      }
    }
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // Ignore temp cleanup failure.
    }
    throw err;
  }
}

export class PluginVersionChecker {
  private readonly currentVersion: string;
  private readonly currentVersionValid: boolean;
  private readonly remoteUrl: string;
  private readonly stateFilePath: string | null;
  private readonly paseoHome?: string;
  private readonly gitBin?: string;
  private readonly probeTimeoutMs: number;
  private readonly positiveTtlMs: number;
  private readonly negativeCooldownMs: number;
  private readonly now: () => number;
  private readonly probeRemoteTagsFn: (remoteUrl: string) => Promise<string>;
  private readonly detectInstallFn: (paseo: ConfigReader) => Promise<DetectedPluginInstallation>;
  private readonly hermeticShortCircuit: boolean;
  private readonly disabledByEnv: boolean;
  private readonly ignoreDisableEnv: boolean;
  private readonly forceNotifyLocalDir?: boolean;

  private stateLoaded = false;
  private dismissedVersion: string | null = null;
  private cachedLatestStableVersion: string | null = null;
  private cachedCheckedAt: string | null = null;
  private cachedCheckedAtMs: number | null = null;
  private lastFailureAtMs: number | null = null;
  private lastFailureError: string | null = null;
  private inFlightProbe: Promise<{
    latest: string | null;
    checkedAt: string | null;
    error: string | null;
  }> | null = null;

  constructor(options?: PluginVersionCheckerOptions) {
    // Fail-open resilience: never crash the Paseo plugin server worker if a dev/RC build carries a non-standard version string.
    const rawCurrent = String(options?.currentVersion ?? PLUGIN_VERSION).trim() || PLUGIN_VERSION;
    const parsedCurrent = parseAnySemver(rawCurrent);
    this.currentVersion = parsedCurrent ? parsedCurrent.version : rawCurrent.slice(0, 64);
    this.currentVersionValid = parsedCurrent !== null;
    this.remoteUrl = options?.remoteUrl ?? PLUGIN_REPO_HTTPS_URL;

    this.ignoreDisableEnv = Boolean(options?.ignoreDisableEnv);
    const isExplicitlyDisabled =
      !this.ignoreDisableEnv && process.env.PASEO_FLEET_DISABLE_UPDATE_CHECK === "1";
    const isImplicitTest =
      !options?.forceEnableInTests &&
      !options?.probeRemoteTags &&
      !options?.remoteUrl &&
      Boolean(process.env.NODE_TEST_CONTEXT);

    this.disabledByEnv = isExplicitlyDisabled;
    this.hermeticShortCircuit = isImplicitTest || isExplicitlyDisabled;
    this.forceNotifyLocalDir = options?.forceNotifyLocalDir;

    if (options?.stateFilePath !== undefined) {
      this.stateFilePath = options.stateFilePath;
    } else if (this.hermeticShortCircuit) {
      this.stateFilePath = null;
    } else {
      this.stateFilePath = join(homedir(), ".paseo-shared", "plugin-update-state.json");
    }

    this.paseoHome = options?.paseoHome;
    this.gitBin = options?.gitBin;
    this.probeTimeoutMs = options?.probeTimeoutMs ?? DEFAULT_LS_REMOTE_TIMEOUT_MS;
    this.positiveTtlMs = options?.positiveTtlMs ?? DEFAULT_POSITIVE_CACHE_TTL_MS;
    this.negativeCooldownMs = options?.negativeCooldownMs ?? DEFAULT_NEGATIVE_COOLDOWN_MS;
    this.now = options?.now ?? (() => Date.now());
    this.probeRemoteTagsFn =
      options?.probeRemoteTags ??
      ((url: string) =>
        runGitLsRemoteTags(url, {
          gitBin: this.gitBin,
          timeoutMs: this.probeTimeoutMs,
        }));
    this.detectInstallFn =
      options?.detectInstall ??
      ((paseo: ConfigReader) => detectPluginInstallation(paseo, { paseoHome: this.paseoHome }));
  }

  private ensureStateLoaded(): void {
    if (this.stateLoaded) return;
    this.stateLoaded = true;
    if (!this.stateFilePath) return;

    const raw = readRegularJsonObject(this.stateFilePath);
    if (!raw) return;

    const rawDismissed =
      typeof raw.dismissedVersion === "string"
        ? parseStableSemver(raw.dismissedVersion)?.version ?? null
        : null;
    const rawLatest =
      typeof raw.cachedLatestStableVersion === "string"
        ? parseStableSemver(raw.cachedLatestStableVersion)?.version ?? null
        : null;
    const rawCheckedAt =
      typeof raw.cachedCheckedAt === "string" && Number.isFinite(Date.parse(raw.cachedCheckedAt))
        ? new Date(Date.parse(raw.cachedCheckedAt)).toISOString()
        : null;

    let dirty = false;
    const cmpDismissed =
      rawDismissed && this.currentVersionValid
        ? compareSemverToStable(this.currentVersion, rawDismissed)
        : null;
    if (rawDismissed && cmpDismissed !== null && cmpDismissed >= 0) {
      this.dismissedVersion = null;
      dirty = true;
    } else {
      this.dismissedVersion = rawDismissed;
    }

    this.cachedLatestStableVersion = rawLatest;
    this.cachedCheckedAt = rawCheckedAt;
    this.cachedCheckedAtMs = rawCheckedAt ? Date.parse(rawCheckedAt) : null;

    if (dirty) {
      this.persistStateBestEffort();
    }
  }

  private persistStateBestEffort(): void {
    if (!this.stateFilePath) return;
    try {
      writePrivateJsonAtomic(this.stateFilePath, {
        version: 1,
        dismissedVersion: this.dismissedVersion,
        cachedLatestStableVersion: this.cachedLatestStableVersion,
        cachedCheckedAt: this.cachedCheckedAt,
      });
    } catch {
      // Never fail user-facing RPC due to local cache persistence error.
    }
  }

  private hasFreshPositiveCache(nowMs: number): boolean {
    return (
      this.cachedCheckedAtMs !== null &&
      nowMs - this.cachedCheckedAtMs >= 0 &&
      nowMs - this.cachedCheckedAtMs < this.positiveTtlMs
    );
  }

  private isInNegativeCooldown(nowMs: number): boolean {
    return (
      this.lastFailureAtMs !== null &&
      nowMs - this.lastFailureAtMs >= 0 &&
      nowMs - this.lastFailureAtMs < this.negativeCooldownMs
    );
  }

  private runCoalescedProbe(): Promise<{
    latest: string | null;
    checkedAt: string | null;
    error: string | null;
  }> {
    if (this.inFlightProbe) return this.inFlightProbe;

    const task = (async () => {
      try {
        const stdout = await this.probeRemoteTagsFn(this.remoteUrl);
        const latest = parseLatestStableTagFromLsRemote(stdout);
        const checkedMs = this.now();
        const checkedIso = new Date(checkedMs).toISOString();
        this.cachedLatestStableVersion = latest;
        this.cachedCheckedAt = checkedIso;
        this.cachedCheckedAtMs = checkedMs;
        this.lastFailureAtMs = null;
        this.lastFailureError = null;
        this.persistStateBestEffort();
        return { latest, checkedAt: checkedIso, error: null };
      } catch (err) {
        const failMs = this.now();
        const msg = sanitizeShortError(err);
        this.lastFailureAtMs = failMs;
        this.lastFailureError = msg;
        return {
          latest: this.cachedLatestStableVersion,
          checkedAt: this.cachedCheckedAt,
          error: msg,
        };
      } finally {
        this.inFlightProbe = null;
      }
    })();

    this.inFlightProbe = task;
    return task;
  }

  private buildOutput(params: {
    install: DetectedPluginInstallation;
    latestStableVersion: string | null;
    checkedAt: string | null;
    fromCache: boolean;
    error: string | null;
    checkDisabled?: boolean;
  }): HubPluginVersionOutput {
    const { install, latestStableVersion, checkedAt, fromCache, error, checkDisabled } = params;
    const cmp =
      !checkDisabled && latestStableVersion && this.currentVersionValid
        ? compareSemverToStable(this.currentVersion, latestStableVersion)
        : null;
    const updateAvailable = cmp === -1;
    const allowLocalNotify =
      this.forceNotifyLocalDir === true || process.env.PASEO_FLEET_FORCE_UPDATE_CHECK === "1";
    const shouldNotify = Boolean(
      !checkDisabled &&
        updateAvailable &&
        latestStableVersion &&
        (install.installKind !== "local_dir" || allowLocalNotify) &&
        this.dismissedVersion !== latestStableVersion,
    );

    return {
      currentVersion: this.currentVersion,
      latestStableVersion: checkDisabled ? null : latestStableVersion,
      updateAvailable,
      dismissedVersion: this.dismissedVersion,
      shouldNotify,
      checkedAt: checkDisabled ? null : checkedAt,
      fromCache,
      pluginId: install.pluginId,
      installKind: install.installKind,
      updateCommand: buildPluginUpdateCommand(
        install.pluginId,
        install.installKind,
        checkDisabled ? null : latestStableVersion,
      ),
      releaseUrl: buildReleaseTagUrl(updateAvailable ? latestStableVersion : null),
      error,
      ...(checkDisabled ? { checkDisabled: true } : {}),
    };
  }

  async check(paseo: ConfigReader, input?: HubPluginVersionInput): Promise<HubPluginVersionOutput> {
    const isDisabled =
      this.disabledByEnv ||
      (!this.ignoreDisableEnv && process.env.PASEO_FLEET_DISABLE_UPDATE_CHECK === "1");
    if (!isDisabled) {
      this.ensureStateLoaded();
    }
    const install = await this.detectInstallFn(paseo);

    if (isDisabled) {
      return this.buildOutput({
        install,
        latestStableVersion: null,
        checkedAt: null,
        fromCache: false,
        error: null,
        checkDisabled: true,
      });
    }

    // Dismiss/un-dismiss mutation: persist immediately without blocking on a network probe
    // unless forceRefresh was explicitly requested alongside it.
    if (input && input.dismissVersion !== undefined) {
      if (input.dismissVersion === null) {
        this.dismissedVersion = null;
      } else {
        const parsedDismiss = parseStableSemver(input.dismissVersion);
        const cmpDismiss =
          parsedDismiss && this.currentVersionValid
            ? compareSemverToStable(this.currentVersion, parsedDismiss.version)
            : null;
        if (parsedDismiss && cmpDismiss === -1) {
          this.dismissedVersion = parsedDismiss.version;
        }
      }
      this.persistStateBestEffort();
      if (!input.forceRefresh) {
        return this.buildOutput({
          install,
          latestStableVersion: this.cachedLatestStableVersion,
          checkedAt: this.cachedCheckedAt,
          fromCache: true,
          error: null,
        });
      }
    }

    if (this.hermeticShortCircuit) {
      return this.buildOutput({
        install,
        latestStableVersion: this.cachedLatestStableVersion,
        checkedAt: this.cachedCheckedAt,
        fromCache: true,
        error: null,
      });
    }

    const forceRefresh = Boolean(input?.forceRefresh);
    const nowMs = this.now();

    if (!forceRefresh && this.hasFreshPositiveCache(nowMs)) {
      return this.buildOutput({
        install,
        latestStableVersion: this.cachedLatestStableVersion,
        checkedAt: this.cachedCheckedAt,
        fromCache: true,
        error: null,
      });
    }

    if (!forceRefresh && this.isInNegativeCooldown(nowMs)) {
      return this.buildOutput({
        install,
        latestStableVersion: this.cachedLatestStableVersion,
        checkedAt: this.cachedCheckedAt,
        fromCache: true,
        error: this.lastFailureError,
      });
    }

    const probed = await this.runCoalescedProbe();
    return this.buildOutput({
      install,
      latestStableVersion: probed.latest,
      checkedAt: probed.checkedAt,
      fromCache: Boolean(probed.error && probed.checkedAt !== null),
      error: probed.error,
    });
  }
}
