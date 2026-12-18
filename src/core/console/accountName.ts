// The call answers for the caller's own account. Credentials stay in local variables: never logged, never returned.
// Browser-safe.
import { endpointsFor } from "../../shared/consoleUrl";
import type { LookupAccountNameResult } from "../../shared/types";
import { MAX_ACCOUNT_NAME } from "../meta";
import { keyEnv } from "../sts";
import { credentialTarget, profileCredentials, type OpenConsoleDeps } from ".";

export type AccountNameDeps = Pick<OpenConsoleDeps, "cli" | "profiles" | "vaultCredentials">;

export function classifyAccountError(stderr: string): Extract<LookupAccountNameResult, { ok: false }> {
  if (/AccessDenied|not authorized/i.test(stderr)) {
    return {
      ok: false,
      code: "access_denied",
      message: "This profile isn't allowed to read the account's name (it needs account:GetAccountInformation). Type the name instead.",
    };
  }
  const line = stderr.split(/\r?\n/).find((l) => l.trim())?.trim() ?? "unknown error";
  return { ok: false, code: "lookup_failed", message: `Couldn't look up the account name: ${line.slice(0, 300)}` };
}

export async function lookupAccountName(name: string, deps: AccountNameDeps): Promise<LookupAccountNameResult> {
  const target = credentialTarget(name, deps, "Looking up the account name");
  if (!target.ok) return target;
  const { profile, cli } = target;
  const creds = await profileCredentials(profile, deps, cli);
  if (!creds.ok) return creds;
  // The Account API is global: its partition's main region, whatever the profile's region.
  const region = endpointsFor(profile.partition).defaultRegion;
  const r = await cli.run(["account", "get-account-information", "--region", region, "--output", "json"], {
    env: keyEnv({ accessKeyId: creds.creds.accessKeyId, secretAccessKey: creds.creds.secretAccessKey, sessionToken: creds.creds.sessionToken }),
    timeoutMs: 30_000,
  });
  if (r.timedOut) return { ok: false, code: "lookup_failed", message: "AWS didn't answer in time." };
  if (r.code !== 0) return classifyAccountError(r.stderr);
  let accountName: unknown;
  try {
    accountName = (JSON.parse(r.stdout) as { AccountName?: unknown }).AccountName;
  } catch {
    accountName = undefined;
  }
  if (typeof accountName !== "string" || !accountName.trim()) return { ok: false, code: "lookup_failed", message: "AWS sent no account name." };
  return { ok: true, name: accountName.trim().slice(0, MAX_ACCOUNT_NAME) };
}
