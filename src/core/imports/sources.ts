// Shared by the backend and the UI mock. Browser-safe.
import type { KeyRead, SourceReader } from "./actions";
import { hasGranted, leappKeyNames, planGranted } from "./plans";

/** Keychain, Credential Manager or Secret Service. */
export interface AppSecrets {
  get(service: string, name: string): Promise<string | null>;
}

/** Long-term keys only. */
export function keysFrom(accessKeyId: unknown, secretAccessKey: unknown, sessionToken: unknown): KeyRead {
  if (typeof accessKeyId !== "string" || typeof secretAccessKey !== "string" || !accessKeyId || !secretAccessKey) return { problem: "The keys are missing" };
  if (typeof sessionToken === "string" && sessionToken) return { problem: "These are temporary keys, not the stored ones" };
  return { accessKeyId: accessKeyId.trim(), secretAccessKey: secretAccessKey.trim() };
}

export function parseJson(text: string | null): Record<string, unknown> | undefined {
  try {
    const v: unknown = JSON.parse(text ?? "");
    return v && typeof v === "object" ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** Granted keeps IAM users' keys in the OS vault as JSON of Go's `aws.Credentials`, by profile name. */
export function grantedReader(secrets: AppSecrets): SourceReader {
  return {
    found: async (t) => hasGranted(t.configText),
    plan: async (t, only) => planGranted(t, only),
    async key(profile) {
      const v = parseJson(await secrets.get("granted-aws-iam-credentials", profile).catch(() => null));
      return v ? keysFrom(v.AccessKeyID ?? v.AccessKeyId, v.SecretAccessKey, v.SessionToken) : { problem: "Granted has no keys for it" };
    },
  };
}

/** A Leapp IAM user's keys: two items in the OS vault under "Leapp". */
export async function leappKey(secrets: AppSecrets, sessionId: string): Promise<KeyRead> {
  const names = leappKeyNames(sessionId);
  // One after the other: on macOS each read can show the system's Allow prompt.
  const id = await secrets.get("Leapp", names.accessKeyId).catch(() => null);
  const secret = id ? await secrets.get("Leapp", names.secretAccessKey).catch(() => null) : null;
  return id && secret ? keysFrom(id, secret, undefined) : { problem: "Leapp has no keys for it" };
}
