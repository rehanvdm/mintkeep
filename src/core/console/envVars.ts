// The UI only learns when the credentials expire. Browser-safe.
import { envCommands, type EnvShell } from "../../shared/envVars";
import type { CopyEnvVarsResult } from "../../shared/types";
import type { CredentialsResult } from "../sessions/broker";
import { credentialTarget, profileCredentials, type OpenConsoleDeps } from ".";

export interface EnvVarsDeps extends Pick<OpenConsoleDeps, "cli" | "profiles" | "onCredentials"> {
  /** An MFA session, or a session without MFA. Never the keys. */
  vaultCredentials(profile: string): Promise<CredentialsResult>;
  writeClipboard(text: string): boolean | Promise<boolean>;
}

export async function copyEnvVars(req: { profile: string; shell: EnvShell }, deps: EnvVarsDeps): Promise<CopyEnvVarsResult> {
  const target = credentialTarget(req.profile, deps, "Copying env vars");
  if (!target.ok) return target;
  const { profile, cli } = target;
  const creds = await profileCredentials(profile, deps, cli);
  if (!creds.ok) return creds;
  const exportedTo = (await deps.onCredentials?.(profile.name, creds.creds)) || {};
  let copied: boolean;
  try {
    copied = await deps.writeClipboard(envCommands(creds.creds, profile.region, req.shell));
  } catch {
    copied = false;
  }
  if (!copied) return { ok: false, code: "clipboard_failed", message: "Couldn't put the env vars on the clipboard." };
  return { ok: true, expiresAt: creds.creds.expiration, ...exportedTo };
}
