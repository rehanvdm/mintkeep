// Device code flow. Tokens and the client secret only go into request bodies: never logged, never in a returned
// message.
import type { FetchLike } from "../http";
import type { FailureOf, SsoErrorCode } from "../../shared/types";

export function oidcOrigin(region: string): string {
  return `https://oidc.${region}.amazonaws.com${region.startsWith("cn-") ? ".cn" : ""}`;
}

export const isOidcUrl = (url: string) => /^https:\/\/oidc\.[a-z0-9-]+\.amazonaws\.com(\.cn)?\//.test(url);

/** The scope that makes the token service give a refresh token, as the AWS CLI asks for it. */
const SCOPES = ["sso:account:access"];

export interface OidcClient {
  clientId: string;
  clientSecret: string;
  /** ISO 8601. */
  expiresAt: string;
}

export interface OidcToken {
  accessToken: string;
  /** ISO 8601. */
  expiresAt: string;
  refreshToken?: string;
}

export interface DeviceAuthorization {
  deviceCode: string;
  userCode: string;
  /** The sign-in page with the code filled in. */
  url: string;
  /** ms */
  expiresInMs: number;
  intervalMs: number;
}

type Failure = FailureOf<SsoErrorCode>;
const fail = (code: SsoErrorCode, message: string): Failure => ({ ok: false, code, message });

/** The reply body, or the OIDC error name for a 4xx. Network errors and 5xx are failures. */
async function post(
  fetchFn: FetchLike,
  region: string,
  path: string,
  body: object,
  signal?: AbortSignal,
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; error: string } | Failure> {
  let res;
  try {
    res = await fetchFn(`${oidcOrigin(region)}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000),
    });
  } catch (err) {
    if (signal?.aborted) return fail("cancelled", "Sign-in cancelled.");
    return fail("portal_failed", `Couldn't reach AWS IAM Identity Center (${(err as Error).name}).`);
  }
  const data = (await res.json().catch(() => undefined)) as Record<string, unknown> | undefined;
  if (res.ok && data && typeof data === "object") return { ok: true as const, data };
  if (res.status >= 400 && res.status < 500) return { ok: false as const, error: typeof data?.error === "string" ? data.error : `http_${res.status}` };
  return fail("portal_failed", `AWS IAM Identity Center returned an error (HTTP ${res.status}).`);
}

const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
const iso = (ms: number) => new Date(ms).toISOString();

export async function registerClient(fetchFn: FetchLike, region: string, now: number): Promise<{ ok: true; client: OidcClient } | Failure> {
  const r = await post(fetchFn, region, "/client/register", { clientName: "MintKeep", clientType: "public", scopes: SCOPES });
  if (!("data" in r)) return "code" in r ? r : fail("login_failed", `AWS refused to register MintKeep (${r.error}).`);
  const clientId = str(r.data.clientId);
  const clientSecret = str(r.data.clientSecret);
  const expires = Number(r.data.clientSecretExpiresAt);
  if (!clientId || !clientSecret) return fail("portal_failed", "AWS IAM Identity Center sent an unexpected reply.");
  return { ok: true, client: { clientId, clientSecret, expiresAt: iso(Number.isFinite(expires) && expires > 0 ? expires * 1000 : now + 89 * 86_400_000) } };
}

export async function startDeviceAuthorization(
  fetchFn: FetchLike,
  region: string,
  client: OidcClient,
  startUrl: string,
): Promise<{ ok: true; device: DeviceAuthorization } | (Failure & { clientRejected?: true })> {
  const r = await post(fetchFn, region, "/device_authorization", { clientId: client.clientId, clientSecret: client.clientSecret, startUrl });
  if (!("data" in r)) {
    if ("code" in r) return r;
    // A stored registration AWS no longer takes: the caller registers again.
    if (r.error === "invalid_client") return { ...fail("login_failed", "AWS no longer accepts MintKeep's registration."), clientRejected: true };
    return fail("login_failed", `AWS refused the sign-in (${r.error}). Check the start URL and region.`);
  }
  const deviceCode = str(r.data.deviceCode);
  const userCode = str(r.data.userCode);
  const url = str(r.data.verificationUriComplete) ?? str(r.data.verificationUri);
  if (!deviceCode || !userCode || !url) return fail("portal_failed", "AWS IAM Identity Center sent an unexpected reply.");
  const expiresIn = Number(r.data.expiresIn);
  const interval = Number(r.data.interval);
  return {
    ok: true,
    device: {
      deviceCode,
      userCode,
      url,
      expiresInMs: (Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 600) * 1000,
      intervalMs: (Number.isFinite(interval) && interval > 0 ? interval : 1) * 1000,
    },
  };
}

function tokenOf(data: Record<string, unknown>, now: number): { ok: true; token: OidcToken } | Failure {
  const accessToken = str(data.accessToken);
  const expiresIn = Number(data.expiresIn);
  if (!accessToken || !Number.isFinite(expiresIn)) return fail("portal_failed", "AWS IAM Identity Center sent an unexpected reply.");
  const refreshToken = str(data.refreshToken);
  return { ok: true, token: { accessToken, expiresAt: iso(now + expiresIn * 1000), ...(refreshToken ? { refreshToken } : {}) } };
}

/** Polls every `interval`, longer after slow_down. */
export async function pollDeviceToken(
  fetchFn: FetchLike,
  region: string,
  client: OidcClient,
  device: DeviceAuthorization,
  o: { now: () => number; signal?: AbortSignal; sleep?: (ms: number, signal?: AbortSignal) => Promise<void> },
): Promise<{ ok: true; token: OidcToken } | Failure> {
  const sleep = o.sleep ?? ((ms, signal) => new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
  }));
  const end = o.now() + device.expiresInMs;
  let interval = device.intervalMs;
  for (;;) {
    if (o.signal?.aborted) return fail("cancelled", "Sign-in cancelled.");
    if (o.now() >= end) return fail("login_failed", "Sign-in timed out. Try again and finish signing in in your browser.");
    await sleep(interval, o.signal);
    if (o.signal?.aborted) return fail("cancelled", "Sign-in cancelled.");
    const r = await post(
      fetchFn,
      region,
      "/token",
      { clientId: client.clientId, clientSecret: client.clientSecret, grantType: "urn:ietf:params:oauth:grant-type:device_code", deviceCode: device.deviceCode },
      o.signal,
    );
    if ("data" in r) return tokenOf(r.data, o.now());
    if ("code" in r) return r;
    if (r.error === "authorization_pending") continue;
    if (r.error === "slow_down") {
      interval += 5000;
      continue;
    }
    if (r.error === "access_denied") return fail("cancelled", "Sign-in was denied in the browser.");
    if (r.error === "expired_token") return fail("login_failed", "Sign-in timed out. Try again and finish signing in in your browser.");
    return fail("login_failed", `SSO sign-in failed (${r.error}).`);
  }
}

/** "sso_login_required" when AWS no longer takes the refresh token. */
export async function refreshToken(
  fetchFn: FetchLike,
  region: string,
  client: { clientId: string; clientSecret: string },
  refresh: string,
  now: number,
): Promise<{ ok: true; token: OidcToken } | Failure> {
  const r = await post(fetchFn, region, "/token", { clientId: client.clientId, clientSecret: client.clientSecret, grantType: "refresh_token", refreshToken: refresh });
  if ("data" in r) return tokenOf(r.data, now);
  if ("code" in r) return r;
  return fail("sso_login_required", "Your SSO session has ended. Sign in again.");
}
