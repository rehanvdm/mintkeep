// Real pagination, and a 401 for a missing token or one containing "expired".
import type { FetchLike, FetchResponse } from "../http";

export interface PortalFixture {
  pageSize?: number;
  accounts: { accountId: string; accountName: string; emailAddress?: string; roles: string[] }[];
}

const reply = (status: number, body: unknown): FetchResponse => ({ ok: status < 400, status, json: async () => body });

function page<T>(items: T[], size: number, nextToken: string | null): { items: T[]; nextToken?: string } {
  const start = Number(nextToken ?? 0);
  const end = start + size;
  return { items: items.slice(start, end), nextToken: end < items.length ? String(end) : undefined };
}

export function fixturePortalFetch(data: PortalFixture, now?: () => number): FetchLike {
  const size = data.pageSize ?? 100;
  return async (url, init) => {
    const u = new URL(url);
    const token = init?.headers?.["x-amz-sso_bearer_token"];
    if (!token || token.includes("expired")) return reply(401, { message: "Session token not found or invalid" });
    const next = u.searchParams.get("next_token");
    if (u.pathname === "/assignment/accounts") {
      const p = page(data.accounts, size, next);
      const accountList = p.items.map(({ accountId, accountName, emailAddress }) => ({ accountId, accountName, emailAddress }));
      return reply(200, { accountList, nextToken: p.nextToken });
    }
    if (u.pathname === "/assignment/roles") {
      const accountId = u.searchParams.get("account_id");
      const account = data.accounts.find((a) => a.accountId === accountId);
      if (!account) return reply(400, { message: "Invalid account" });
      const p = page(account.roles, size, next);
      return reply(200, { roleList: p.items.map((roleName) => ({ roleName, accountId })), nextToken: p.nextToken });
    }
    if (u.pathname === "/federation/credentials") {
      const accountId = u.searchParams.get("account_id");
      const roleName = u.searchParams.get("role_name") ?? "";
      const account = data.accounts.find((a) => a.accountId === accountId);
      if (!account?.roles.includes(roleName)) return reply(403, { message: "No access" });
      // Fake keys only (scripts/checkSecrets.ts): the role and account are in them, so tests can tell them apart.
      const roleCredentials = {
        accessKeyId: `ASIAFIXTURE${accountId!.slice(-4)}`,
        secretAccessKey: `fixture-sso-secret-${roleName}`,
        sessionToken: `fixture-sso-session-${accountId}-${roleName}`,
        expiration: (now?.() ?? Date.now()) + 3600_000,
      };
      return reply(200, { roleCredentials });
    }
    return reply(404, { message: "Not found" });
  };
}

export const isPortalUrl = (url: string) => /^https:\/\/portal\.sso\.[a-z0-9-]+\.amazonaws\.com(\.cn)?\//.test(url);

/**
 * Approves the device code at the first poll, so fixture mode signs in without a browser. A refresh token containing
 * "expired" is refused.
 */
export function fixtureOidcFetch(now: () => number = Date.now): FetchLike {
  let n = 0;
  return async (url, init) => {
    const path = new URL(url).pathname;
    const body = JSON.parse(init?.body ?? "{}") as Record<string, string>;
    if (path === "/client/register") {
      n++;
      return reply(200, { clientId: `fixture-client-${n}`, clientSecret: `fixture-client-secret-${n}`, clientSecretExpiresAt: Math.floor(now() / 1000) + 90 * 86_400 });
    }
    if (path === "/device_authorization") {
      return reply(200, { deviceCode: "fixture-device-code", userCode: "FIXT-URE1", verificationUri: "https://device.sso.fixture.example/", verificationUriComplete: "https://device.sso.fixture.example/?user_code=FIXT-URE1", expiresIn: 600, interval: 1 });
    }
    if (path === "/token") {
      if (body.grantType === "refresh_token" && (!body.refreshToken || body.refreshToken.includes("expired"))) return reply(400, { error: "invalid_grant" });
      n++;
      return reply(200, { accessToken: `fixture-sso-access-${n}`, tokenType: "Bearer", expiresIn: 3600, refreshToken: `fixture-sso-refresh-${n}` });
    }
    return reply(404, { message: "Not found" });
  };
}
