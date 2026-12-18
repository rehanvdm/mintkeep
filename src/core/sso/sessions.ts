import type { FetchLike } from "../http";
import type { ParsedProfiles, SsoSession } from "../awsConfig/profiles";
import type { FailureOf, LegacySsoSummary, ListSsoAccountsResult, SsoLoginState, SsoSessionSummary } from "../../shared/types";
import { isValidRegion, normalizeStartUrl, suggestSessionName, uniqueName } from "../../shared/sso";
import { discoverAccounts, type PortalOptions } from "./portal";
import { loginFailure, type VaultSsoCode } from "./vaultSso";

export interface CachedToken {
  accessToken: string;
  expiresAt: string;
  startUrl?: string;
  /** The client registration's expiry, set only when the entry also has a refresh token (the token itself isn't kept). */
  refreshUntil?: string;
}

/** Where the CLI caches a token: by `[sso-session]` name, or by start URL as written for an old-format profile. */
export type TokenKey = { session: string } | { startUrl: string };

/** Never throws: a missing or unreadable entry is `undefined`. */
export interface TokenStore {
  read(key: TokenKey): Promise<CachedToken | undefined>;
}

/** botocore has written both "2026-01-01T00:00:00Z" and "2026-01-01T00:00:00UTC". */
export function parseExpiry(s: string): number {
  return Date.parse(s.replace(/UTC$/, "Z"));
}

/** A token counts as valid while it has more than a minute left and belongs to the session's start URL. */
export function usableToken(token: CachedToken | undefined, startUrl: string | undefined, now: number): CachedToken | undefined {
  if (!token) return undefined;
  const expires = parseExpiry(token.expiresAt);
  if (!Number.isFinite(expires) || expires - now < 60_000) return undefined;
  return forStartUrl(token, startUrl) ? token : undefined;
}

/** After the start URL was edited, the cached token is for the old portal. */
export function forStartUrl(token: Pick<CachedToken, "startUrl">, startUrl: string | undefined): boolean {
  return !token.startUrl || !startUrl || normalizeStartUrl(token.startUrl) === normalizeStartUrl(startUrl);
}

export function loginState(token: CachedToken | undefined, startUrl: string | undefined, now: number): SsoLoginState {
  // The AWS CLI renews the hourly access token itself while it has a refresh token, so the session is still on.
  // shortcut: the cache doesn't say when the refresh token ends; a session ended in IAM Identity Center shows signed
  // in until the next use fails with "sign in" (which offers Sign in).
  const renewUntil = token?.refreshUntil ? parseExpiry(token.refreshUntil) : NaN;
  if (token && renewUntil - now > 60_000 && forStartUrl(token, startUrl)) return { status: "signed-in" };
  const t = usableToken(token, startUrl, now);
  return t ? { status: "signed-in", expiresAt: new Date(parseExpiry(t.expiresAt)).toISOString() } : { status: "signed-out" };
}

/** `vaultLogin`: a session in the vault isn't in the AWS CLI's cache. */
export async function sessionSummaries(parsed: ParsedProfiles, store: TokenStore, now: number, vaultLogin?: (s: SsoSession) => SsoLoginState): Promise<SsoSessionSummary[]> {
  return Promise.all(
    parsed.ssoSessions.map(async (s) => ({
      name: s.name,
      startUrl: s.startUrl,
      region: s.region,
      login: s.vault ? (vaultLogin?.(s) ?? { status: "signed-out" as const }) : loginState(await store.read({ session: s.name }), s.startUrl, now),
      profileCount: parsed.profiles.filter((p) => p.ssoSession === s.name).length,
      ...(s.vault ? { vault: true as const } : {}),
      ...(s.writeCache ? { writeCache: true as const } : {}),
    })),
  );
}

/** By start URL as written, because that is the CLI's cache key. */
export function legacySsoGroups(parsed: ParsedProfiles): Omit<LegacySsoSummary, "login">[] {
  const groups = new Map<string, Omit<LegacySsoSummary, "login">>();
  for (const p of parsed.profiles) {
    if (p.kind !== "sso" || p.ssoSession || !p.ssoStartUrl) continue;
    const key = `${p.ssoStartUrl}\n${p.ssoRegion ?? ""}`;
    const g = groups.get(key) ?? { startUrl: p.ssoStartUrl, region: p.ssoRegion, profiles: [] };
    g.profiles.push(p.name);
    groups.set(key, g);
  }
  return [...groups.values()].map((g) => ({ ...g, ...upgradeTarget(parsed, g.startUrl, g.region) }));
}

/** One on the same portal and region, else a new one named after the portal. */
function upgradeTarget(parsed: ParsedProfiles, startUrl: string, region: string | undefined): Pick<LegacySsoSummary, "upgrade"> {
  const url = normalizeStartUrl(startUrl);
  if (!url || !region) return {};
  const same = parsed.ssoSessions.find((s) => s.region === region && s.startUrl && normalizeStartUrl(s.startUrl) === url);
  if (same) return { upgrade: { session: same.name, create: false } };
  const taken = new Set(parsed.ssoSessions.map((s) => s.name));
  return { upgrade: { session: uniqueName(suggestSessionName(url), taken), create: true } };
}

export async function legacySummaries(parsed: ParsedProfiles, store: TokenStore, now: number): Promise<LegacySsoSummary[]> {
  return Promise.all(
    legacySsoGroups(parsed).map(async (g) => ({ ...g, login: loginState(await store.read({ startUrl: g.startUrl }), g.startUrl, now) })),
  );
}

export async function listAccountsForSession(
  session: string,
  deps: {
    parsed: ParsedProfiles;
    store: TokenStore;
    fetch: FetchLike;
    now: number;
    portal?: PortalOptions;
    vaultToken?: (s: SsoSession) => Promise<{ ok: true; accessToken: string } | FailureOf<VaultSsoCode>>;
  },
): Promise<ListSsoAccountsResult> {
  const s = deps.parsed.ssoSessions.find((x) => x.name === session);
  if (!s) return { ok: false, code: "not_found", message: `There's no SSO session "${session}" in your AWS config.` };
  if (!s.region) return { ok: false, code: "not_found", message: `SSO session "${session}" has no sso_region.` };
  // The region is part of the host that gets the token, and any process can edit the AWS config: only a real one goes.
  if (!isValidRegion(s.region)) return { ok: false, code: "not_found", message: `SSO session "${session}" has an sso_region that isn't an AWS region.` };
  if (s.vault && deps.vaultToken) {
    const t = await deps.vaultToken(s);
    if (!t.ok) return loginFailure(t);
    return discoverAccounts(deps.fetch, s.region, t.accessToken, deps.portal);
  }
  const token = usableToken(await deps.store.read({ session }), s.startUrl, deps.now);
  if (!token) return { ok: false, code: "sso_login_required", message: `Sign in to "${session}" first.` };
  return discoverAccounts(deps.fetch, s.region, token.accessToken, deps.portal);
}
