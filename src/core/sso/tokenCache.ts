// The CLI owns these files. Two exceptions: "Move to vault" takes a session's sign-in out of its file, and "Write the
// SSO cache" writes the access token (never the refresh token). Tokens are never logged or sent to the UI.
import { createHash } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Env } from "../env";
import { writeFileAtomic } from "../awsConfig/write";
import type { SsoSecret } from "../vault/types";
import type { OidcToken } from "./oidc";
import { forStartUrl, parseExpiry, type CachedToken, type TokenKey, type TokenStore } from "./sessions";
import type { SsoCacheWriter } from "./vaultSso";

/** Not configurable in the CLI. MINTKEEP_SSO_CACHE_DIR is for fixture mode. */
export function ssoCacheDir(env: Env, home: string): string {
  return env.MINTKEEP_SSO_CACHE_DIR ?? join(home, ".aws", "sso", "cache");
}

/** botocore's name: sha1 of the session name, or of the start URL for old-format profiles. */
export function cacheFileName(key: TokenKey): string {
  const input = "session" in key ? key.session : key.startUrl;
  return `${createHash("sha1").update(input, "utf8").digest("hex")}.json`;
}

export function createFileTokenStore(dir: string): TokenStore {
  return {
    async read(key) {
      let data: Record<string, unknown>;
      try {
        data = JSON.parse(await readFile(join(dir, cacheFileName(key)), "utf8"));
      } catch {
        return undefined;
      }
      const { accessToken, expiresAt, startUrl, refreshToken, clientId, clientSecret, registrationExpiresAt } = data;
      if (typeof accessToken !== "string" || typeof expiresAt !== "string") return undefined;
      const token: CachedToken = { accessToken, expiresAt };
      if (typeof startUrl === "string") token.startUrl = startUrl;
      // What botocore needs to renew the access token on its own.
      const renewable = [refreshToken, clientId, clientSecret].every((v) => typeof v === "string" && v);
      if (renewable && typeof registrationExpiresAt === "string") token.refreshUntil = registrationExpiresAt;
      return token;
    },
  };
}

/** In botocore's format. No refresh token. */
export function createFileSsoCache(dir: string): SsoCacheWriter {
  const path = (session: string) => join(dir, cacheFileName({ session }));
  return {
    write: (session, e) => writeFileAtomic(path(session), JSON.stringify({ startUrl: e.startUrl, region: e.region, accessToken: e.accessToken, expiresAt: e.expiresAt }) + "\n", 0o600),
    remove: (session) => rm(path(session), { force: true }),
  };
}

/** Only for the same start URL. undefined parts are missing or unusable. */
export async function readCliSignIn(dir: string, session: string, startUrl: string, region: string): Promise<{ secret?: SsoSecret; token?: OidcToken }> {
  let d: Record<string, unknown>;
  try {
    d = JSON.parse(await readFile(join(dir, cacheFileName({ session })), "utf8"));
  } catch {
    return {};
  }
  const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  const isoTime = (v: unknown) => {
    const ms = parseExpiry(str(v) ?? "");
    return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
  };
  if (!forStartUrl({ startUrl: str(d.startUrl) }, startUrl)) return {};
  const accessToken = str(d.accessToken);
  const expiresAt = isoTime(d.expiresAt);
  const token = accessToken && expiresAt ? { accessToken, expiresAt } : undefined;
  const [clientId, clientSecret, refreshToken] = [d.clientId, d.clientSecret, d.refreshToken].map(str);
  const registrationExpiresAt = isoTime(d.registrationExpiresAt);
  const secret = clientId && clientSecret && registrationExpiresAt ? { region, startUrl, clientId, clientSecret, registrationExpiresAt, ...(refreshToken ? { refreshToken } : {}) } : undefined;
  return { ...(secret ? { secret } : {}), ...(token ? { token } : {}) };
}
