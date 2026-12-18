// The mock's AWS CLI. Behaves like tests/stubs/aws for `configure export-credentials` and STS.
import type { AwsCli, DetectedCli } from "../../core/awsCli";
import type { ParsedProfiles } from "../../core/awsConfig/profiles";
import type { memoryCliCache } from "../../core/sessions/activity";
import { fixtureStsRun } from "../../core/sts/fixtureSts";
import { vaultSource } from "../../shared/vault";
import type { MockOptions } from "./mockScenario";

export function createMockCli(deps: {
  scenario: MockOptions["scenario"];
  accountDenied?: boolean;
  wait(): Promise<unknown>;
  parsed(): ParsedProfiles;
  cache: ReturnType<typeof memoryCliCache>;
  signedIn(startUrl: string): boolean;
  /** Signed in during this run, so an "expired" fixture profile works again. */
  freshLogin(session: string): boolean;
  credentials(profile: string): Promise<{ ok: true } | { ok: false; message: string }>;
}): DetectedCli {
  const cli: AwsCli = {
    path: "/mock/aws",
    async run(args, o) {
      await deps.wait();
      const sts = fixtureStsRun(args, { ...o?.env, ...(deps.accountDenied ? { MINTKEEP_FIXTURE_ACCOUNT_DENY: "1" } : {}) }, Date.now());
      if (sts) return sts;
      const name = args[args.indexOf("--profile") + 1] ?? "";
      const profile = deps.parsed().profiles.find((p) => p.name === name);
      // Old-format SSO profiles need their start URL's token (no refresh token to fall back on).
      const oldFormatSignedOut = profile?.kind === "sso" && !profile.ssoSession && profile.ssoStartUrl && !deps.signedIn(profile.ssoStartUrl);
      if ((name.includes("expired") && !deps.freshLogin(profile?.ssoSession ?? name)) || oldFormatSignedOut) {
        return { code: 255, stdout: "", stderr: "Error when retrieving token from sso: Token has expired and refresh failed" };
      }
      // A role on a vault profile: the CLI runs our credential_process, which asks the app (prompts).
      // SSO / role credentials come from the CLI's cache while they have more than 15 minutes left.
      const cached = deps.cache.get(name);
      const cachable = profile?.kind === "sso" || profile?.kind === "role";
      const reuse = cachable && cached && Date.parse(cached) - Date.now() > 15 * 60_000 ? cached : undefined;
      const source = vaultSource(deps.parsed().profiles, name);
      if (source && !reuse) {
        const r = await deps.credentials(source);
        if (!r.ok) return { code: 255, stdout: "", stderr: `Error when retrieving credentials from custom-process: MintKeep: ${r.message}` };
      }
      const expiration = reuse ?? new Date(Date.now() + 60 * 60_000).toISOString();
      if (cachable) deps.cache.set(name, expiration);
      return {
        code: 0,
        stderr: "",
        stdout: JSON.stringify({
          Version: 1,
          AccessKeyId: "ASIAMOCKFAKE00000001",
          SecretAccessKey: "mock-fake-secret",
          SessionToken: "mock-fake-session-token",
          Expiration: expiration,
        }),
      };
    },
  };

  if (deps.scenario === "no-cli") return { status: { status: "missing" } };
  if (deps.scenario === "cli-v1") return { status: { status: "v1", version: "1.29.0", path: "/usr/local/bin/aws" } };
  return { status: { status: "ok", version: "2.31.0", path: "/opt/homebrew/bin/aws" }, cli };
}
