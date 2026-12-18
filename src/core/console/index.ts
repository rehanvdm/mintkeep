// AWS console login via the federation endpoint:
//   aws configure export-credentials --profile P --format process
//   → https://signin.aws.amazon.com/federation?Action=getSigninToken
//   → https://signin.aws.amazon.com/federation?Action=login&SigninToken=… opened in Firefox's container
//   for the profile when it's set up, else the default browser.
// Credentials and sign-in tokens stay in local variables: never logged, never returned, never in error messages.
import type { AwsCli, DetectedCli } from "../awsCli";
import type { FetchLike, FetchResponse } from "../http";
import type { CredentialsResult } from "../sessions/broker";
import { PROMPT_CHAIN_MS } from "../sessions/prompts";
import { containerUrl } from "./container";
import type { ColourId } from "../../shared/colours";
import { endpointsFor, withRegion } from "../../shared/consoleUrl";
import type { EnvCredentials } from "../../shared/envVars";
import { consoleUnavailableReason } from "../../shared/profileListing";
import { hasVaultKeys, vaultSource } from "../../shared/vault";
import type {
  ConsoleErrorCode,
  ExportOutcome,
  FailureOf,
  OpenConsoleRequest,
  OpenConsoleResult,
  ProfileSummary,
  StartSessionResult,
} from "../../shared/types";

/** Always with a session token. */
export type TempCredentials = EnvCredentials;

/** e.g. https://console.aws.amazon.com/console/home?region=eu-west-1 */
export function consoleHomeUrl(partition: string | undefined, region: string | undefined): string {
  const base = `https://${endpointsFor(partition).consoleHost}/console/home`;
  return region ? `${base}?region=${encodeURIComponent(region)}` : base;
}

/** https, and the partition's console host or a regional sub-domain of it. */
export function isConsoleUrl(url: string, partition: string | undefined): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  const host = endpointsFor(partition).consoleHost;
  return u.protocol === "https:" && (u.hostname === host || u.hostname.endsWith(`.${host}`));
}

export function loginUrl(opts: { partition?: string; signinToken: string; destination: string; issuer?: string }): string {
  const params = new URLSearchParams({ Action: "login", Destination: opts.destination, SigninToken: opts.signinToken });
  if (opts.issuer) params.set("Issuer", opts.issuer);
  return `${endpointsFor(opts.partition).signin}?${params.toString()}`;
}

type Failure = FailureOf<ConsoleErrorCode>;
const fail = (code: ConsoleErrorCode, message: string): Failure => ({ ok: false, code, message });

/** Never echoes stdout. */
export function classifyExportError(stderr: string, profile: ProfileSummary): Failure {
  const text = stderr.trim();
  if (/could not be found/i.test(text)) return fail("profile_not_found", `The AWS CLI can't find profile "${profile.name}".`);
  if (/sso/i.test(text) && /(expired|does not exist|refresh|sso login|invalid.*token|token.*invalid)/i.test(text)) {
    const what = profile.ssoSession ? `SSO session "${profile.ssoSession}"` : "SSO session";
    return fail("sso_login_required", `Your ${what} has expired. Sign in again to continue.`);
  }
  // Our credential_process (a role on a vault profile) when the unlock / MFA prompt was dismissed.
  if (/MintKeep: .*(cancelled|timed out)/i.test(text)) return fail("cancelled", /timed out/i.test(text) ? "Timed out waiting for you." : "Cancelled.");
  if (/exceeds the 1 hour session limit for roles assumed by role chaining/i.test(text)) {
    const fix = profile.plainRole ? 'In MintKeep, click "Move to vault" on its row.' : "Set its session to 1 hour in Edit profile.";
    return fail("credentials_failed", `AWS allows ${profile.name} 1 hour, because its source profile gives temporary keys. ${fix}`);
  }
  const line = text.split(/\r?\n/).find((l) => l.trim()) ?? "unknown error";
  return fail("credentials_failed", `The AWS CLI couldn't get credentials: ${line.trim().slice(0, 300)}`);
}

export async function exportCredentials(
  cli: AwsCli,
  profile: ProfileSummary,
  timeoutMs = 60_000,
): Promise<{ ok: true; creds: TempCredentials } | Failure> {
  const r = await cli.run(["configure", "export-credentials", "--profile", profile.name, "--format", "process"], { timeoutMs });
  if (r.timedOut) return fail("credentials_failed", "The AWS CLI took too long to return credentials.");
  if (r.code !== 0) return classifyExportError(r.stderr, profile);
  const badFormat = fail("credentials_failed", "The AWS CLI returned credentials in an unexpected format.");
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(r.stdout);
  } catch {
    return badFormat;
  }
  const { AccessKeyId, SecretAccessKey, SessionToken, Expiration } = data;
  if (typeof AccessKeyId !== "string" || typeof SecretAccessKey !== "string") return badFormat;
  if (typeof SessionToken !== "string" || !SessionToken) {
    return fail(
      "long_term_credentials",
      "This profile resolves to long-term access keys, which MintKeep only uses from the vault: use Move to vault on the profile.",
    );
  }
  const expiration = typeof Expiration === "string" && Number.isFinite(Date.parse(Expiration)) ? new Date(Expiration).toISOString() : undefined;
  return { ok: true, creds: { accessKeyId: AccessKeyId, secretAccessKey: SecretAccessKey, sessionToken: SessionToken, expiration } };
}

export async function getSigninToken(
  creds: TempCredentials,
  partition: string | undefined,
  fetchFn: FetchLike,
): Promise<{ ok: true; token: string } | Failure> {
  const session = JSON.stringify({
    sessionId: creds.accessKeyId,
    sessionKey: creds.secretAccessKey,
    sessionToken: creds.sessionToken,
  });
  const url = `${endpointsFor(partition).signin}?Action=getSigninToken&Session=${encodeURIComponent(session)}`;
  let res: FetchResponse;
  try {
    res = await fetchFn(url, { signal: AbortSignal.timeout(20_000) });
  } catch (err) {
    return fail("federation_failed", `Couldn't reach the AWS sign-in service (${(err as Error).name}).`);
  }
  if (!res.ok) return fail("federation_failed", `The AWS sign-in service rejected the credentials (HTTP ${res.status}).`);
  const body = (await res.json().catch(() => undefined)) as { SigninToken?: unknown } | undefined;
  if (typeof body?.SigninToken !== "string") return fail("federation_failed", "The AWS sign-in service sent an unexpected reply.");
  return { ok: true, token: body.SigninToken };
}

export interface OpenConsoleDeps {
  cli: DetectedCli;
  profiles: ProfileSummary[];
  fetch: FetchLike;
  openUrl: (url: string) => boolean | Promise<boolean>;
  browserName?: string;
  issuer?: string;
  /** Can wait for an unlock prompt. */
  vaultCredentials?: (profile: string) => Promise<CredentialsResult>;
  /** `federation` = vault console credentials (not exported). */
  onCredentials?: (profile: string, creds: TempCredentials, federation?: boolean) => void | ExportOutcome | Promise<void | ExportOutcome>;
}

/** Never long-term keys. Vault profiles use federation for the console and a session for env vars. */
export async function profileCredentials(
  profile: ProfileSummary,
  deps: Pick<OpenConsoleDeps, "profiles" | "vaultCredentials">,
  cli: AwsCli,
): Promise<{ ok: true; creds: TempCredentials } | Failure> {
  if ((profile.vault || profile.appRole) && deps.vaultCredentials) {
    const r = await deps.vaultCredentials(profile.name);
    if (r.ok) {
      const { AccessKeyId, SecretAccessKey, SessionToken, Expiration } = r.credentials;
      if (!SessionToken) return fail("credentials_failed", "AWS STS returned no session token.");
      return { ok: true, creds: { accessKeyId: AccessKeyId, secretAccessKey: SecretAccessKey, sessionToken: SessionToken, expiration: Expiration } };
    }
    // sso_login_required goes through, so the UI and agents can start the browser sign-in.
    if (r.code === "cli_missing" || r.code === "cli_v1" || r.code === "sso_login_required") return fail(r.code, r.message);
    return fail(r.code === "cancelled" || r.code === "timeout" ? "cancelled" : "credentials_failed", r.message);
  }
  // A role on top of a vault profile: the AWS CLI runs our credential_process, which may wait for an unlock
  // or MFA prompt in this app, so give it as long as those prompts can stay open.
  const viaVault = vaultSource(deps.profiles, profile.name) !== undefined;
  return exportCredentials(cli, profile, viaVault ? PROMPT_CHAIN_MS + 60_000 : 60_000);
}

/** `what` starts the CLI messages, e.g. "Console sign-in". */
export function credentialTarget(
  name: string,
  deps: Pick<OpenConsoleDeps, "profiles" | "cli">,
  what: string,
): { ok: true; profile: ProfileSummary; cli: AwsCli } | Failure {
  const profile = deps.profiles.find((p) => p.name === name);
  if (!profile) return fail("profile_not_found", `Profile "${name}" isn't in your AWS config.`);
  const unavailable = consoleUnavailableReason(profile);
  if (unavailable) return fail("unsupported_profile", `${unavailable}.`);
  const { status, cli } = deps.cli;
  if (status.status === "v1") return fail("cli_v1", `AWS CLI ${status.version} is too old. ${what} needs AWS CLI v2.`);
  if (!cli) return fail("cli_missing", `${what} needs the AWS CLI v2, which wasn't found.`);
  return { ok: true, profile, cli };
}

export async function openConsole(req: OpenConsoleRequest, deps: OpenConsoleDeps): Promise<OpenConsoleResult> {
  const target = credentialTarget(req.profile, deps, "Console sign-in");
  if (!target.ok) return target;
  const { profile, cli } = target;

  // A bookmark saved without a region opens in the profile's region.
  const destination = req.destination ? withRegion(req.destination, profile.region) : consoleHomeUrl(profile.partition, profile.region);
  if (!isConsoleUrl(destination, profile.partition)) return fail("open_failed", "That isn't an AWS console address.");

  const exported = await profileCredentials(profile, deps, cli);
  if (!exported.ok) return exported;
  const exportedTo = (await deps.onCredentials?.(profile.name, exported.creds, hasVaultKeys(profile))) || {};
  const token = await getSigninToken(exported.creds, profile.partition, deps.fetch);
  if (!token.ok) return token;

  const url = loginUrl({ partition: profile.partition, signinToken: token.token, destination, issuer: deps.issuer });
  const opened = await deps.openUrl(url);
  return opened ? { ok: true, ...exportedTo } : fail("open_failed", `Couldn't open ${deps.browserName ?? "the default browser"}.`);
}

/** Gets temporary credentials now, so the SSO sign-in or MFA prompt happens before the terminal needs them. */
export async function startSession(name: string, deps: Pick<OpenConsoleDeps, "cli" | "profiles" | "vaultCredentials" | "onCredentials">): Promise<StartSessionResult> {
  const target = credentialTarget(name, deps, "Starting a session");
  if (!target.ok) return target;
  const r = await profileCredentials(target.profile, deps, target.cli);
  if (!r.ok) return r;
  const exportedTo = (await deps.onCredentials?.(name, r.creds)) || {};
  return { ok: true, expiresAt: r.creds.expiration, ...exportedTo };
}

export function consoleSignOutUrl(partition: string | undefined): string {
  return endpointsFor(partition).signin.replace(/\/federation$/, "/oauth?Action=logout");
}

export interface ConsoleBrowser {
  /** undefined = the default browser opens. */
  firefoxPath?: string;
  openFirefox(firefoxPath: string, link: string): boolean | Promise<boolean>;
  /**
   * Gives `open` a local link that leads to `url`, so the AWS token is never in a container link, which can end up in a
   * search engine.
   */
  viaLocalLink?: (url: string, open: (localUrl: string) => boolean | Promise<boolean>) => Promise<"opened" | "not_opened" | "no_answer">;
  colours?: Record<string, ColourId | undefined>;
}

export const NO_ANSWER = "The add-on did not respond. Make sure it is added and turned on, then check again.";

export async function openConsoleIn(
  req: OpenConsoleRequest,
  deps: OpenConsoleDeps,
  browser: ConsoleBrowser,
  recordVisit: (profile: string, url: string, label: string | undefined) => Promise<void>,
): Promise<OpenConsoleResult> {
  const firefox = browser.firefoxPath;
  let noAnswer = false;
  const inContainer = (url: string) => browser.openFirefox(firefox!, containerUrl(url, req.profile, browser.colours?.[req.profile]));
  const inFirefox = async (url: string) => {
    if (!browser.viaLocalLink) return browser.openFirefox(firefox!, url);
    const opened = await browser.viaLocalLink(url, inContainer);
    noAnswer = opened === "no_answer";
    return opened === "opened";
  };
  const r = await openConsole(req, firefox ? { ...deps, browserName: "Firefox", openUrl: inFirefox } : deps);
  if (noAnswer) return fail("firefox_no_answer", NO_ANSWER);
  if (r.ok) {
    const profile = deps.profiles.find((p) => p.name === req.profile);
    // Saved as asked (no region added), so reopening follows the profile's region like the bookmark does.
    await recordVisit(req.profile, req.destination ?? consoleHomeUrl(profile?.partition, undefined), req.label);
  }
  return r;
}

export async function signOutConsoleIn(
  name: string,
  deps: Pick<OpenConsoleDeps, "profiles" | "openUrl">,
  browser: ConsoleBrowser,
): Promise<OpenConsoleResult> {
  const profile = deps.profiles.find((p) => p.name === name);
  if (!profile) return fail("profile_not_found", `Profile "${name}" isn't in your AWS config.`);
  const url = consoleSignOutUrl(profile.partition);
  if (browser.firefoxPath) {
    const link = browser.viaLocalLink ? containerUrl(url, name, browser.colours?.[name]) : url;
    return (await browser.openFirefox(browser.firefoxPath, link)) ? { ok: true } : fail("open_failed", "Couldn't open Firefox.");
  }
  return (await deps.openUrl(url)) ? { ok: true } : fail("open_failed", "Couldn't open the default browser.");
}
