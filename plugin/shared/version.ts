// Single compile-time & bundle-safe source of truth for Paseo Fleet plugin version.
// Automatically synchronized and verified by scripts/release_tool.py via release.config.json.

export const PLUGIN_VERSION = "0.1.1";

export const PLUGIN_REPO_HTTPS_URL = "https://github.com/Scrates1/paseo-fleet.git";
export const PLUGIN_RELEASES_BASE_URL = "https://github.com/Scrates1/paseo-fleet/releases";

export const STABLE_SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
export const STABLE_TAG_REF_RE = /^refs\/tags\/v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  version: string;
}

export function parseStableSemver(raw: string): ParsedSemver | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().replace(/^v/, "");
  const match = STABLE_SEMVER_RE.exec(trimmed);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (
    !Number.isSafeInteger(major) ||
    !Number.isSafeInteger(minor) ||
    !Number.isSafeInteger(patch)
  ) {
    return null;
  }
  return { major, minor, patch, version: `${major}.${minor}.${patch}` };
}

export function compareStableSemver(a: string, b: string): -1 | 0 | 1 {
  const pa = parseStableSemver(a);
  const pb = parseStableSemver(b);
  if (!pa || !pb) {
    throw new Error(`Invalid stable SemVer comparison: "${a}" vs "${b}"`);
  }
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;
  return 0;
}

export function buildReleaseTagUrl(version: string | null | undefined): string {
  const parsed = version ? parseStableSemver(version) : null;
  return parsed ? `${PLUGIN_RELEASES_BASE_URL}/tag/v${parsed.version}` : PLUGIN_RELEASES_BASE_URL;
}
