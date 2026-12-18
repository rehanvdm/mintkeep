// The CLI writes its token cache, so the terminal and this app share one SSO session.
import type { DetectedCli } from "../awsCli";
import type { FailureOf, SsoErrorCode, SsoLoginResult, SsoLoginTarget } from "../../shared/types";

/** The CLI waits for the browser for up to ~10 minutes (device code lifetime). */
export const LOGIN_TIMEOUT_MS = 10 * 60_000;

const fail = (code: SsoErrorCode, message: string): FailureOf<SsoErrorCode> => ({ ok: false, code, message });

export function loginArgs(target: SsoLoginTarget): string[] {
  return "session" in target ? ["sso", "login", "--sso-session", target.session] : ["sso", "login", "--profile", target.profile];
}

export function classifyLoginError(stderr: string, target: SsoLoginTarget): FailureOf<SsoErrorCode> {
  const text = stderr.trim();
  const what = "session" in target ? `SSO session "${target.session}"` : `profile "${target.profile}"`;
  if (/could not be found|does not exist/i.test(text)) return fail("not_found", `The AWS CLI can't find ${what}.`);
  const line = text.split(/\r?\n/).find((l) => l.trim()) ?? "unknown error";
  return fail("login_failed", `SSO sign-in failed: ${line.trim().slice(0, 300)}`);
}

export async function runSsoLogin(detected: DetectedCli, target: SsoLoginTarget, signal?: AbortSignal): Promise<SsoLoginResult> {
  const { status, cli } = detected;
  if (status.status === "v1") return fail("cli_v1", `AWS CLI ${status.version} is too old. SSO sign-in needs AWS CLI v2.`);
  if (!cli) return fail("cli_missing", "SSO sign-in needs the AWS CLI v2, which wasn't found.");
  const r = await cli.run(loginArgs(target), { timeoutMs: LOGIN_TIMEOUT_MS, signal });
  if (r.aborted) return fail("cancelled", "Sign-in cancelled.");
  if (r.timedOut) return fail("login_failed", "Sign-in timed out. Try again and finish signing in in your browser.");
  if (r.code !== 0) return classifyLoginError(r.stderr, target);
  return { ok: true };
}
