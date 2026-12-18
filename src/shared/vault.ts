// Shared by core (checks before writing) and the UI (live form feedback).
import { endpointsFor, partitionForRegion } from "./consoleUrl";
import type { ProfileSummary, SsoLoginTarget } from "./types";

export const MIN_PASSWORD_LENGTH = 4;

/** undefined for "after each use" or "never". */
export const locksAt = (status: string, autoLockMinutes: number | null, unlockedAt: number): string | undefined =>
  status === "unlocked" && autoLockMinutes ? new Date(unlockedAt + autoLockMinutes * 60_000).toISOString() : undefined;

/** Minutes, 0 = after each use, null = when the app quits. */
export const isValidAutoLock = (m: unknown): m is number | null => m === null || (Number.isInteger(m) && (m as number) >= 0 && (m as number) <= 24 * 60);

export function passwordProblem(password: string): string | undefined {
  if (password.length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters`;
  return undefined;
}

export const CHARACTER_TYPES = [
  { label: "a–z", re: /[a-z]/, size: 26 },
  { label: "A–Z", re: /[A-Z]/, size: 26 },
  { label: "0–9", re: /\d/, size: 10 },
  { label: "#$!", re: /[^a-zA-Z\d]/, size: 33 },
] as const;

export type PasswordStrength = { bits: number; level: "weak" | "fair" | "strong"; label: string; types: boolean[] };

/** In bits: length × log2(size of the character types used). Ignores words and patterns, as the UI text says. */
export function passwordStrength(password: string): PasswordStrength {
  const types = CHARACTER_TYPES.map((t) => t.re.test(password));
  const pool = CHARACTER_TYPES.reduce((n, t, i) => (types[i] ? n + t.size : n), 0);
  const bits = pool ? [...password].length * Math.log2(pool) : 0;
  if (bits >= 65) return { bits, types, level: "strong", label: "Strong" };
  if (bits >= 40) return { bits, types, level: "fair", label: "Fair" };
  return { bits, types, level: "weak", label: "Quick to type, easy to guess" };
}

/** `mintkeep_{id}_{data}`: the id names the key in the vault file and the OS vault and is not secret. The data is. */
export const VAULT_KEY = /^mintkeep_([0-9a-f]{8})_([0-9a-f]{64})$/;

export function newVaultKey(): string {
  const hex = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, "0")).join("");
  return `mintkeep_${hex(4)}_${hex(32)}`;
}

export interface ParsedVaultKey {
  key: string;
  id: string;
  data: string;
}

/** Accepts surrounding spaces and upper case. */
export function parseVaultKey(text: string): ParsedVaultKey | undefined {
  const key = text.trim().toLowerCase();
  const m = VAULT_KEY.exec(key);
  return m ? { key, id: m[1]!, data: m[2]! } : undefined;
}

export const vaultKeyProblem = (text: string) => (!text.trim() ? "Paste your vault key" : parseVaultKey(text) ? undefined : "A vault key looks like mintkeep_1a2b3c4d_… (82 characters)");

const ACCESS_KEY_ID = /^AKIA[A-Z0-9]{16}$/;
const SECRET = /^[A-Za-z0-9/+=_-]{16,128}$/;

export function accessKeyIdProblem(id: string): string | undefined {
  if (!id) return "Enter the access key ID";
  if (/^ASIA/.test(id)) return "That's a temporary key (ASIA…). Use a long-term access key (AKIA…)";
  if (!ACCESS_KEY_ID.test(id)) return "An access key ID is 20 characters and starts with AKIA";
  return undefined;
}

export function secretProblem(secret: string): string | undefined {
  if (!secret) return "Enter the secret access key";
  if (!SECRET.test(secret)) return "That doesn't look like a secret access key";
  return undefined;
}

export const accessKeysProblem = (keys: { accessKeyId: string; secretAccessKey: string }) =>
  accessKeyIdProblem(keys.accessKeyId) ?? secretProblem(keys.secretAccessKey);

const MFA_SERIAL = /^arn:aws[a-z-]*:iam::\d{12}:mfa\/[\w+=,.@/-]+$/;

export const isValidMfaSerial = (s: string) => MFA_SERIAL.test(s);

/** undefined (no MFA) is fine. */
export const mfaSerialProblem = (s: string | undefined) =>
  s === undefined || isValidMfaSerial(s) ? undefined : "The MFA device must be an ARN like arn:aws:iam::123456789012:mfa/name";

/** Keys only work in their own partition. */
export function partitionProblem(req: { partition?: string; region: string; mfaSerial?: string }): string | undefined {
  const partition = req.partition ?? "aws";
  const p = endpointsFor(partition);
  if (partitionForRegion(req.region) !== partition) return `These are ${p.name} keys: pick a region there, like ${p.defaultRegion}`;
  if (req.mfaSerial && !req.mfaSerial.startsWith(`arn:${partition}:`)) return `The MFA device must be in ${p.name} too`;
  return undefined;
}

export const isMfaCode = (s: string) => /^\d{6}$/.test(s);

/** From a role ARN, or the console's "switch role" link. */
export interface RoleInput {
  roleArn: string;
  accountId: string;
  roleName: string;
  displayName?: string;
}

const ROLE_ARN = /^arn:(aws[a-z-]*):iam::(\d{12}):role\/((?:[\w+=,.@-]+\/)*([\w+=,.@-]+))$/;
const SWITCH_ROLE_HOSTS: Record<string, string> = {
  "signin.aws.amazon.com": "aws",
  "signin.amazonaws-us-gov.com": "aws-us-gov",
  "signin.amazonaws.cn": "aws-cn",
};

/**
 * `arn:aws:iam::123456789012:role/Admin`, or
 * `https://signin.aws.amazon.com/switchrole?roleName=Admin&account=123456789012&displayName=Prod`.
 */
export function parseRoleInput(input: string): RoleInput | { problem: string } {
  const s = input.trim();
  if (!s) return { problem: "Paste a role ARN or a switch-role link" };
  const arn = ROLE_ARN.exec(s);
  if (arn) return { roleArn: s, accountId: arn[2]!, roleName: arn[4]! };
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return { problem: "Use a role ARN (arn:aws:iam::…:role/…) or a switch-role link" };
  }
  const partition = SWITCH_ROLE_HOSTS[u.hostname];
  // The console puts the parameters in the query or, in newer links, after the #.
  const q = new URLSearchParams(u.search || u.hash.replace(/^#[^?]*\??/, ""));
  const account = q.get("account") ?? "";
  const rolePath = (q.get("roleName") ?? "").replace(/^\/+|\/+$/g, "");
  if (!partition || !/\/switchrole/.test(u.pathname + u.hash) || !rolePath) {
    return { problem: "Use a role ARN (arn:aws:iam::…:role/…) or a switch-role link" };
  }
  if (!/^\d{12}$/.test(account)) return { problem: "The link uses an account alias. Paste the role ARN instead" };
  const roleArn = `arn:${partition}:iam::${account}:role/${rolePath}`;
  if (!ROLE_ARN.test(roleArn)) return { problem: "The role name in the link isn't valid" };
  const displayName = q.get("displayName")?.trim() || undefined;
  return { roleArn, accountId: account, roleName: rolePath.split("/").pop()!, displayName };
}

/** An SSO profile in the vault has no access keys. */
export const hasVaultKeys = (p: Pick<ProfileSummary, "vault" | "kind">) => p.vault && p.kind === "iam-user";

export const canBeSourceProfile = (p: ProfileSummary) => p.kind !== "other";

/** AWS caps a role assumed with temporary credentials (role chaining) at 1 hour. */
export const CHAIN_LIMIT_SECONDS = 3600;

/** Under these names the AWS CLI ignores the role and runs our `credential_process` instead. */
export const APP_ROLE_KEYS = { role_arn: "mintkeep_role_arn", source_profile: "mintkeep_source_profile" } as const;

/** Under these names the AWS CLI runs our `credential_process` instead of reading its own token cache. */
export const VAULT_SSO_KEYS = {
  sso_session: "mintkeep_sso_session",
  sso_account_id: "mintkeep_sso_account_id",
  sso_role_name: "mintkeep_sso_role_name",
  sso_start_url: "mintkeep_sso_start_url",
  sso_region: "mintkeep_sso_region",
} as const;

/** In an `[sso-session]`: the sign-in is in the vault. */
export const SSO_IN_VAULT = "mintkeep_in_vault";
/** In an `[sso-session]`: also write the access token to the AWS CLI's token cache. */
export const SSO_WRITE_CACHE = "mintkeep_write_cache";

export const ACCESS_KEY_LINES = ["aws_access_key_id", "aws_secret_access_key", "aws_session_token", "aws_security_token"] as const;

/**
 * The AWS CLI would assume the role with the vault profile's temporary keys: role chaining, which AWS caps at 1 hour.
 */
export function needsAppRole(profiles: ProfileSummary[], sourceProfile: string | undefined): boolean {
  const source = profiles.find((p) => p.name === sourceProfile);
  return Boolean(source?.vault || source?.appRole);
}

/**
 * The first profile in the `source_profile` chain that isn't a role on another profile. undefined = a loop or a missing
 * source.
 */
export function sourceRoot(profiles: ProfileSummary[], name: string): ProfileSummary | undefined {
  const byName = new Map(profiles.map((p) => [p.name, p]));
  const seen = new Set<string>();
  let p = byName.get(name);
  while (p && !p.vault && p.kind === "role") {
    if (seen.has(p.name) || !p.sourceProfile) return undefined;
    seen.add(p.name);
    p = byName.get(p.sourceProfile);
  }
  return p;
}

/** A role has no `sso_*` keys, so its source signs in. */
export function ssoTarget(profiles: ProfileSummary[], name: string): SsoLoginTarget {
  const root = sourceRoot(profiles, name);
  return root?.ssoSession ? { session: root.ssoSession } : { profile: root?.name ?? name };
}

/** Getting credentials for such a profile can wait for an unlock or MFA prompt. */
export function vaultSource(profiles: ProfileSummary[], name: string): string | undefined {
  const root = sourceRoot(profiles, name);
  return root?.vault ? root.name : undefined;
}

/** 0 = after each use, null = when the app quits. 720 minutes is the default. */
export const LOCK_OPTIONS: { value: number | null; label: string }[] = [
  { value: 0, label: "After each use" },
  { value: 60, label: "After 1 hour" },
  { value: 360, label: "After 6 hours" },
  { value: 720, label: "After 12 hours" },
  { value: null, label: "When you quit" },
];

/** Includes the saved value when it isn't one of the options (e.g. hand-edited settings). */
export function lockOptions(current: number | null): { value: number | null; label: string }[] {
  return LOCK_OPTIONS.some((o) => o.value === current) ? LOCK_OPTIONS : [...LOCK_OPTIONS, { value: current, label: `After ${current} min` }];
}
