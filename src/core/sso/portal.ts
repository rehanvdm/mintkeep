// The access token only ever goes into the request header: never logged, never in a returned message.
import type { FetchLike } from "../http";
import type { FailureOf, ListSsoAccountsResult, SsoAccount, SsoErrorCode } from "../../shared/types";
import type { ProcessCredentials } from "../sts";

export function portalOrigin(region: string): string {
  return `https://portal.sso.${region}.amazonaws.com${region.startsWith("cn-") ? ".cn" : ""}`;
}

export interface PortalOptions {
  concurrency?: number;
  /** In ms. Tests set 0. */
  retryDelayMs?: number;
}

type Failure = FailureOf<SsoErrorCode>;
const portalFailed = (message: string): Failure => ({ ok: false, code: "portal_failed", message });
const loginRequired: Failure = { ok: false, code: "sso_login_required", message: "Your SSO session has expired. Sign in again." };

class PortalError extends Error {
  constructor(readonly failure: Failure) {
    super(failure.message);
  }
}

/** Retries throttling / 5xx and follows nextToken. Throws PortalError. */
function portalClient(fetchFn: FetchLike, region: string, token: string, retryDelayMs: number) {
  const origin = portalOrigin(region);

  /** `forbidden`: what a 403 means for this call (default: the token is no good). */
  async function getJson(url: string, forbidden = loginRequired): Promise<Record<string, unknown>> {
    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        res = await fetchFn(url, { headers: { "x-amz-sso_bearer_token": token }, signal: AbortSignal.timeout(20_000) });
      } catch (err) {
        throw new PortalError(portalFailed(`Couldn't reach the AWS access portal (${(err as Error).name}).`));
      }
      if (res.status === 401) throw new PortalError(loginRequired);
      if (res.status === 403) throw new PortalError(forbidden);
      const retryable = res.status === 429 || res.status >= 500;
      if (retryable && attempt < 3) {
        await new Promise((r) => setTimeout(r, retryDelayMs * 2 ** attempt));
        continue;
      }
      if (!res.ok) throw new PortalError(portalFailed(`The AWS access portal returned an error (HTTP ${res.status}).`));
      const body = await res.json().catch(() => undefined);
      if (!body || typeof body !== "object") throw new PortalError(portalFailed("The AWS access portal sent an unexpected reply."));
      return body as Record<string, unknown>;
    }
  }

  async function list<T>(path: string, params: Record<string, string>, listKey: string): Promise<T[]> {
    const items: T[] = [];
    let next: string | undefined;
    do {
      const q = new URLSearchParams({ ...params, max_result: "100" });
      if (next) q.set("next_token", next);
      const body = await getJson(`${origin}${path}?${q}`);
      const page = body[listKey];
      if (Array.isArray(page)) items.push(...(page as T[]));
      next = typeof body.nextToken === "string" && body.nextToken ? body.nextToken : undefined;
    } while (next);
    return items;
  }

  return { list, get: (path: string, params: Record<string, string>, forbidden?: Failure) => getJson(`${origin}${path}?${new URLSearchParams(params)}`, forbidden) };
}

export async function getRoleCredentials(
  fetchFn: FetchLike,
  region: string,
  accessToken: string,
  role: { accountId: string; roleName: string },
  { retryDelayMs = 400 }: PortalOptions = {},
): Promise<{ ok: true; credentials: ProcessCredentials } | Failure> {
  const portal = portalClient(fetchFn, region, accessToken, retryDelayMs);
  const noAccess: Failure = { ok: false, code: "portal_failed", message: `You don't have the role ${role.roleName} in account ${role.accountId} any more.` };
  try {
    const body = await portal.get("/federation/credentials", { account_id: role.accountId, role_name: role.roleName }, noAccess);
    const c = body.roleCredentials as Record<string, unknown> | undefined;
    const expiration = Number(c?.expiration);
    if (!c || typeof c.accessKeyId !== "string" || typeof c.secretAccessKey !== "string" || typeof c.sessionToken !== "string" || !Number.isFinite(expiration)) {
      return portalFailed("The AWS access portal sent an unexpected reply.");
    }
    return {
      ok: true,
      credentials: { Version: 1, AccessKeyId: c.accessKeyId, SecretAccessKey: c.secretAccessKey, SessionToken: c.sessionToken, Expiration: new Date(expiration).toISOString() },
    };
  } catch (err) {
    if (err instanceof PortalError) return err.failure;
    throw err;
  }
}

export async function discoverAccounts(
  fetchFn: FetchLike,
  region: string,
  accessToken: string,
  { concurrency = 6, retryDelayMs = 400 }: PortalOptions = {},
): Promise<ListSsoAccountsResult> {
  const portal = portalClient(fetchFn, region, accessToken, retryDelayMs);
  try {
    type RawAccount = { accountId?: unknown; accountName?: unknown; emailAddress?: unknown };
    const raw = await portal.list<RawAccount>("/assignment/accounts", {}, "accountList");
    const accounts: SsoAccount[] = raw
      .filter((a): a is RawAccount & { accountId: string } => typeof a.accountId === "string")
      .map((a) => ({
        accountId: a.accountId,
        accountName: typeof a.accountName === "string" && a.accountName ? a.accountName : a.accountId,
        email: typeof a.emailAddress === "string" ? a.emailAddress : undefined,
        roles: [],
      }));

    let i = 0;
    const worker = async () => {
      while (i < accounts.length) {
        const account = accounts[i++]!;
        const roles = await portal.list<{ roleName?: unknown }>("/assignment/roles", { account_id: account.accountId }, "roleList");
        account.roles = roles
          .map((r) => r.roleName)
          .filter((n): n is string => typeof n === "string")
          .sort((a, b) => a.localeCompare(b));
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, accounts.length) }, worker));

    accounts.sort((a, b) => a.accountName.localeCompare(b.accountName) || a.accountId.localeCompare(b.accountId));
    return { ok: true, accounts };
  } catch (err) {
    if (err instanceof PortalError) return err.failure;
    throw err;
  }
}
