// The keys go to the CLI process in its environment only, never in its arguments, which any local user can see with
// `ps`. stdout holds credentials: parsed, never logged.
import type { AwsCli, DetectedCli } from "../awsCli";
import type { Env } from "../env";
import { endpointsFor, PARTITIONS } from "../../shared/consoleUrl";
import { SCOPED_DENIED_MESSAGE } from "../../shared/agentPolicy";
import { accessKeysProblem } from "../../shared/vault";
import type { AccessKeyInput, CallerIdentity, CheckAccessKeysResult, CredentialErrorCode, FailureOf } from "../../shared/types";

export interface StsKeys {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}

export interface ProcessCredentials {
  Version: 1;
  AccessKeyId: string;
  SecretAccessKey: string;
  SessionToken?: string;
  /** ISO 8601; absent for long-term keys. */
  Expiration?: string;
}

/** 12 hours: the longest GetSessionToken / GetFederationToken allow for IAM users. */
export const SESSION_SECONDS = 12 * 3600;

type Failure = FailureOf<CredentialErrorCode>;
const fail = (code: CredentialErrorCode, message: string): Failure => ({ ok: false, code, message });

/** No profile from the environment may take over: an explicit profile beats env keys. */
export function keyEnv(keys: StsKeys): Env {
  return {
    AWS_ACCESS_KEY_ID: keys.accessKeyId,
    AWS_SECRET_ACCESS_KEY: keys.secretAccessKey,
    AWS_SESSION_TOKEN: keys.sessionToken,
    AWS_SECURITY_TOKEN: undefined,
    AWS_PROFILE: undefined,
    AWS_DEFAULT_PROFILE: undefined,
  };
}

/** STS needs a region in the keys' partition. */
export function stsRegion(region: string | undefined, partition: string | undefined): string {
  return region || endpointsFor(partition).defaultRegion;
}

/** Only the first line of AWS's message is kept. */
export function classifyStsError(stderr: string): Failure {
  const text = stderr.trim();
  const line = (text.split(/\r?\n/).find((l) => l.trim()) ?? "unknown error").trim().slice(0, 300);
  if (/InvalidClientTokenId|SignatureDoesNotMatch|security token included in the request is invalid/i.test(text)) {
    return fail("invalid_keys", "AWS doesn't accept these access keys: the key ID or secret is wrong, or the key is inactive.");
  }
  if (/MultiFactorAuthentication failed|invalid MFA one time pass code/i.test(text)) {
    return fail("invalid_code", "That MFA code is wrong or has expired. Wait for the next code and try again.");
  }
  if (/AccessDenied/i.test(text)) return fail("access_denied", `AWS denied the request: ${line}`);
  return fail("sts_failed", `AWS STS returned an error: ${line}`);
}

async function call(cli: AwsCli, args: string[], keys: StsKeys, region: string): Promise<{ ok: true; data: Record<string, unknown> } | Failure> {
  const r = await cli.run([...args, "--region", region, "--output", "json"], { env: keyEnv(keys), timeoutMs: 30_000 });
  if (r.timedOut) return fail("sts_failed", "AWS STS didn't answer in time.");
  if (r.code !== 0) return classifyStsError(r.stderr);
  try {
    const data = JSON.parse(r.stdout);
    if (data && typeof data === "object") return { ok: true, data };
  } catch {
    // fall through
  }
  return fail("sts_failed", "The AWS CLI returned an unexpected reply.");
}

function toCredentials(data: Record<string, unknown>): ProcessCredentials | undefined {
  const c = data.Credentials as Record<string, unknown> | undefined;
  if (typeof c?.AccessKeyId !== "string" || typeof c.SecretAccessKey !== "string" || typeof c.SessionToken !== "string") return undefined;
  const expires = typeof c.Expiration === "string" ? Date.parse(c.Expiration) : NaN;
  if (!Number.isFinite(expires)) return undefined;
  return {
    Version: 1,
    AccessKeyId: c.AccessKeyId,
    SecretAccessKey: c.SecretAccessKey,
    SessionToken: c.SessionToken,
    Expiration: new Date(expires).toISOString(),
  };
}

const badReply = () => fail("sts_failed", "AWS STS returned credentials in an unexpected format.");

export async function callerIdentity(cli: AwsCli, keys: StsKeys, region: string): Promise<{ ok: true; identity: CallerIdentity } | Failure> {
  const r = await call(cli, ["sts", "get-caller-identity"], keys, region);
  if (!r.ok) return r;
  const { Account, Arn } = r.data;
  if (typeof Account !== "string" || typeof Arn !== "string") return fail("sts_failed", "AWS STS returned an unexpected reply.");
  const user = /^arn:aws[a-z-]*:iam::\d{12}:user\/(?:.*\/)?([^/]+)$/.exec(Arn);
  return { ok: true, identity: { accountId: Account, arn: Arn, userName: user?.[1] } };
}

/** Empty when there are none or the user may not list them. */
export async function listMfaDevices(cli: AwsCli, keys: StsKeys, region: string): Promise<string[]> {
  const r = await call(cli, ["iam", "list-mfa-devices"], keys, region);
  if (!r.ok || !Array.isArray(r.data.MFADevices)) return [];
  return (r.data.MFADevices as { SerialNumber?: unknown }[])
    .map((d) => d.SerialNumber)
    .filter((s): s is string => typeof s === "string");
}

/** MFA-authenticated when a serial and code are given. */
export async function getSessionToken(
  cli: AwsCli,
  keys: StsKeys,
  opts: { region: string; mfa?: { serial: string; code: string } },
): Promise<{ ok: true; credentials: ProcessCredentials } | Failure> {
  const args = ["sts", "get-session-token", "--duration-seconds", String(SESSION_SECONDS)];
  if (opts.mfa) args.push("--serial-number", opts.mfa.serial, "--token-code", opts.mfa.code);
  const r = await call(cli, args, keys, opts.region);
  if (!r.ok) return r;
  const credentials = toCredentials(r.data);
  return credentials ? { ok: true, credentials } : badReply();
}

/** With long-term keys it isn't role chaining, so the role's own maximum session applies (up to 12 hours). */
export async function assumeRole(
  cli: AwsCli,
  keys: StsKeys,
  opts: { region: string; roleArn: string; sessionName: string; seconds: number; externalId?: string; mfa?: { serial: string; code: string } },
): Promise<{ ok: true; credentials: ProcessCredentials } | Failure> {
  const args = ["sts", "assume-role", "--role-arn", opts.roleArn, "--role-session-name", opts.sessionName, "--duration-seconds", String(opts.seconds)];
  if (opts.externalId) args.push("--external-id", opts.externalId);
  if (opts.mfa) args.push("--serial-number", opts.mfa.serial, "--token-code", opts.mfa.code);
  const r = await call(cli, args, keys, opts.region);
  if (!r.ok) return r;
  const credentials = toCredentials(r.data);
  return credentials ? { ok: true, credentials } : badReply();
}

/** Federated user name: 2–32 characters of [\w+=,.@-]. */
export function federatedName(name: string): string {
  const n = name.replace(/[^\w+=,.@-]/g, "-").slice(0, 32);
  return n.length >= 2 ? n : `mk-${n}`;
}

/**
 * Federated permissions are the intersection of the user's policies and the passed policy, so AdministratorAccess gives
 * exactly the user's own permissions.
 */
export async function getFederationToken(
  cli: AwsCli,
  keys: StsKeys,
  opts: { region: string; partition: string; name: string },
): Promise<{ ok: true; credentials: ProcessCredentials } | Failure> {
  const policy = `arn:${opts.partition}:iam::aws:policy/AdministratorAccess`;
  const args = ["sts", "get-federation-token", "--name", federatedName(opts.name), "--duration-seconds", String(SESSION_SECONDS), "--policy-arns", `arn=${policy}`];
  const r = await call(cli, args, keys, opts.region);
  if (!r.ok) return r;
  const credentials = toCredentials(r.data);
  return credentials ? { ok: true, credentials } : badReply();
}

/**
 * Needs temporary credentials and the `sts:GetScopedCredentials` permission. Not on the global endpoint, so the call
 * always names a region. The policy isn't secret, so it may go in the arguments.
 */
export async function getScopedCredentials(
  cli: AwsCli,
  keys: StsKeys,
  opts: { region: string; policy?: string; seconds: number; description?: string },
): Promise<{ ok: true; credentials: ProcessCredentials } | Failure> {
  const args = ["sts", "get-scoped-credentials", "--duration-seconds", String(Math.max(1, Math.floor(opts.seconds)))];
  if (opts.policy) args.push("--policy", opts.policy);
  if (opts.description) args.push("--scoped-session-description", opts.description);
  const r = await call(cli, args, keys, opts.region);
  if (!r.ok) return scopedFailure(r);
  const credentials = toCredentials(r.data);
  return credentials ? { ok: true, credentials } : badReply();
}

/**
 * undefined when it can, or can't tell. Asks for the command's input skeleton: local, no credentials, no call to AWS.
 */
export async function scopedCliProblem(cli: AwsCli): Promise<string | undefined> {
  const r = await cli.run(["sts", "get-scoped-credentials", "--generate-cli-skeleton"], { timeoutMs: 15_000 });
  return r.code !== 0 && isOldCli(r.stderr) ? OLD_CLI : undefined;
}

const OLD_CLI = "This AWS CLI is too old for scoped credentials (sts get-scoped-credentials). Update the AWS CLI.";
const isOldCli = (m: string) => /Invalid choice|get-scoped-credentials.*not/i.test(m);

function scopedFailure(f: Failure): Failure {
  const m = f.message;
  if (isOldCli(m)) return fail("sts_failed", OLD_CLI);
  if (f.code === "access_denied" && /GetScopedCredentials/i.test(m)) {
    return fail("access_denied", SCOPED_DENIED_MESSAGE);
  }
  if (/MalformedPolicyDocument/i.test(m)) return fail("sts_failed", `AWS refused the policy: ${m.replace(/^AWS STS returned an error: /, "")}`);
  if (/PackedPolicyTooLarge/i.test(m)) return fail("sts_failed", "The policy is too large once AWS packs it. Ask for less: fewer statements or shorter ARNs.");
  if (/InsufficientSessionLifetime/i.test(m)) return fail("sts_failed", "The profile's session ends too soon for this. Start it again in MintKeep.");
  return f;
}

/** For CloudTrail: 2–256 printable characters. */
export function scopedDescription(caller: string, reason: string | undefined, agentSession?: string): string {
  return `${caller}${agentSession ? ` ${agentSession}` : ""}: ${reason ?? "no reason given"}`.replace(/[^\t\n\r\x20-\x7e\xa1-\xff]/g, "?").slice(0, 256);
}

/** Nothing is stored. */
export async function checkAccessKeys(detected: DetectedCli, keys: AccessKeyInput): Promise<CheckAccessKeysResult> {
  const problem = accessKeysProblem(keys);
  if (problem) return { ok: false, code: "invalid", message: `${problem}.` };
  if (keys.partition !== undefined && !PARTITIONS[keys.partition]) return { ok: false, code: "invalid", message: `Unknown AWS partition "${keys.partition}".` };
  const { status, cli } = detected;
  if (status.status === "v1") return fail("cli_v1", `AWS CLI ${status.version} is too old. Access keys need AWS CLI v2.`);
  if (!cli) return fail("cli_missing", "Checking access keys needs the AWS CLI v2, which wasn't found.");
  // Keys only work in their own partition (AWS, GovCloud, China), so STS is called there.
  const region = stsRegion(undefined, keys.partition);
  const id = await callerIdentity(cli, keys, region);
  if (!id.ok) return id;
  return { ok: true, identity: id.identity, mfaDevices: await listMfaDevices(cli, keys, region) };
}
