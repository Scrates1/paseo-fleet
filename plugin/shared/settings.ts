import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const REPOSITORY_URL_RE =
  /^(https:\/\/[^\s/@:]+(?:[:][0-9]+)?\/[^\s?#]+|git@[^\s:]+:[^\s]+)$/;

export const GIT_BRANCH_INVALID_RE = /[\s~^:?*\[\\]|\.\.|@\{|^[-/]|\/$|\.$|\.lock$/;

export const DEFAULT_UPSTREAM_REPOSITORY = "https://github.com/Scrates1/paseo-engineering.git";
export const DEFAULT_UPSTREAM_BRANCH = "main";

const PATH_TRAVERSAL_SEGMENT_RE = /(?:^|[\\/:])\.\.(?:$|[\\/])/;
const FORBIDDEN_EXTENDS_SCHEME_RE = /^(?:file|http|ssh|git):\/\/|^ext::/i;
const HTTPS_CREDENTIALS_RE = /^https:\/\/[^/]*@/i;
const LOCAL_ABS_PATH_RE = /^\/|^[A-Za-z]:[\\/]/;

export function isRepositoryConfigured(repository: string | null | undefined): boolean {
  return typeof repository === "string" && repository.trim().length > 0;
}

export function canonicalRepoId(raw: string): string {
  let s = raw.trim();
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/]+)(.*)$/.exec(s);
  if (schemeMatch) {
    s = `${schemeMatch[1].toLowerCase()}${schemeMatch[2].toLowerCase()}${schemeMatch[3]}`;
  } else {
    const sshMatch = /^(git@)([^:]+)(:.*)$/i.exec(s);
    if (sshMatch) {
      s = `${sshMatch[1].toLowerCase()}${sshMatch[2].toLowerCase()}${sshMatch[3]}`;
    }
  }
  s = s.replace(/\/+$/, "");
  s = s.replace(/\.git$/i, "");
  s = s.replace(/\/+$/, "");
  return s;
}

export function validateExtendsRepositoryUrl(
  raw: unknown,
  opts?: { allowLocalForTesting?: boolean },
): string | null {
  if (typeof raw !== "string") {
    return "Extends repository must be a string";
  }
  if (!raw || !raw.trim()) {
    return "Extends repository cannot be empty";
  }
  if (raw.length > 2048) {
    return "Extends repository exceeds 2048 characters";
  }
  if (/[\x00-\x1f\x7f]/.test(raw) || /\s/.test(raw)) {
    return "Extends repository must not contain whitespace or control characters";
  }
  if (raw.startsWith("-")) {
    return "Extends repository must not start with '-'";
  }
  if (PATH_TRAVERSAL_SEGMENT_RE.test(raw)) {
    return "Extends repository must not contain '..' path traversal segments";
  }
  if (FORBIDDEN_EXTENDS_SCHEME_RE.test(raw)) {
    return "Extends repository uses a forbidden protocol scheme";
  }
  if (HTTPS_CREDENTIALS_RE.test(raw)) {
    return "Extends repository must not embed credentials";
  }
  if (REPOSITORY_URL_RE.test(raw)) {
    return null;
  }
  if (opts?.allowLocalForTesting && LOCAL_ABS_PATH_RE.test(raw)) {
    return null;
  }
  return "Extends repository must be a valid HTTPS (without credentials) or git@ SSH URL";
}

export const PolicySchema = z
  .object({
    repository: z
      .string()
      .max(2048)
      .refine(
        (s) => s === "" || REPOSITORY_URL_RE.test(s),
        "Repository must be empty or a valid HTTPS (without credentials) or git@ SSH URL",
      )
      .default(""),
    branch: z
      .string()
      .min(1)
      .max(256)
      .refine((s) => !GIT_BRANCH_INVALID_RE.test(s))
      .default("main"),
    hubAutoPush: z.boolean().default(true),
    intervalMinutes: z.number().int().min(1).max(1440).default(15),
    hubAutoPushPausedServerIds: z.array(z.string().regex(/^[\w.-]{1,128}$/)).default([]),
    excludedServerIds: z.array(z.string().regex(/^[\w.-]{1,128}$/)).default([]),
    locale: z.enum(["en", "zh-CN"]).optional(),
  })
  .transform((val) => {
    if (val.locale === undefined) {
      const { locale: _omit, ...rest } = val;
      return rest as {
        repository: string;
        branch: string;
        hubAutoPush: boolean;
        intervalMinutes: number;
        hubAutoPushPausedServerIds: string[];
        excludedServerIds: string[];
        locale?: "en" | "zh-CN";
      };
    }
    return val;
  });

export const policySettings = defineSettings({
  id: "policy",
  scope: "host",
  version: 1,
  schema: PolicySchema,
});

export type EnrollmentPolicy = z.infer<typeof PolicySchema>;

// UI preference only. This schema is independent of policy, profiles and published role routes.
export const workerTargetSettings = defineSettings({
  id: "worker-target",
  scope: "host",
  version: 1,
  schema: z.strictObject({ preferDeepSeekFlashHigh: z.boolean().default(true) }),
});
