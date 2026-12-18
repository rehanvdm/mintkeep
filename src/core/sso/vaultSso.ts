// MintKeep signs in itself and keeps the refresh token and client registration in the vault, the access token in memory
// only. Once read, the refresh token stays in memory until the vault is locked by hand or the app quits, so "lock after
// each use" doesn't ask for the password every hour. Tokens are never logged or returned to the UI. Why:
// docs/architectural-design-records/0002-credentials-stay-off-disk.md
import type { FetchLike } from "../http";
import type { Prompts } from "../sessions/prompts";
import { createStamps } from "../sessions/stamps";
import type { SsoSecret, Vault } from "../vault/types";
import { VaultError } from "../vault/types";
import { ensureUnlocked, UNLOCK_FAILED, type VaultUse } from "../vault/use";
import type { FailureOf, Prompt, SsoErrorCode, SsoLoginState } from "../../shared/types";
import { isValidRegion, normalizeStartUrl } from "../../shared/sso";
import { pollDeviceToken, refreshToken, registerClient, startDeviceAuthorization, type OidcClient, type OidcToken } from "./oidc";

export interface VaultSsoSession {
  name: string;
  startUrl?: string;
  region?: string;
  writeCache?: boolean;
}

/** The access token only. */
export interface SsoCacheWriter {
  write(session: string, entry: { startUrl: string; region: string; accessToken: string; expiresAt: string }): Promise<void>;
  remove(session: string): Promise<void>;
}

export interface VaultSsoDeps {
  vault: Vault;
  prompts: Pick<Prompts, "ask">;
  fetch: FetchLike;
  now(): number;
  openUrl(url: string): boolean | Promise<boolean>;
  vaultUse: Pick<VaultUse, "use">;
  cache?: SsoCacheWriter;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export type VaultSsoCode = "no_vault" | "cancelled" | "timeout" | "sso_login_required" | "portal_failed" | "login_failed" | "not_found";
type Failure = FailureOf<VaultSsoCode>;
const fail = (code: VaultSsoCode, message: string): Failure => ({ ok: false, code, message });
const asFailure = (f: FailureOf<SsoErrorCode>): Failure =>
  fail(f.code === "cancelled" || f.code === "portal_failed" || f.code === "sso_login_required" ? f.code : "login_failed", f.message);

export const loginFailure = (f: Failure): FailureOf<SsoErrorCode> => ({
  ok: false,
  code: f.code === "no_vault" || f.code === "timeout" ? "login_failed" : f.code,
  message: f.message,
});

/** A token is used while it has this much left; the AWS CLI also renews 5 minutes early. */
const MIN_TOKEN_MS = 5 * 60_000;
/** A client registration with less than this left is replaced at the next browser sign-in. */
const MIN_REGISTRATION_MS = 7 * 86_400_000;

interface Held {
  /** The session as it was when this was read or made: after an edit of its `[sso-session]` it's no good. */
  startUrl: string;
  region: string;
  token?: OidcToken;
  /** undefined = not read yet. */
  secret?: SsoSecret;
}

export function createVaultSso(deps: VaultSsoDeps) {
  const held = new Map<string, Held>();
  const inflight = new Map<string, Promise<unknown>>();
  /** adopt() and forget() bump the session's, clear() all: work that was running then doesn't keep its result. */
  const stamps = createStamps();

  function once<T>(key: string, run: () => Promise<T>): Promise<T> {
    const running = inflight.get(key) as Promise<T> | undefined;
    if (running) return running;
    const p = run().finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  }

  const live = (t: OidcToken | undefined) => (t && Date.parse(t.expiresAt) - deps.now() > MIN_TOKEN_MS ? t : undefined);
  const sameSession = <T extends { startUrl: string; region: string }>(x: T | undefined, s: VaultSsoSession) =>
    x && x.region === s.region && normalizeStartUrl(x.startUrl) === normalizeStartUrl(s.startUrl ?? "") ? x : undefined;
  const heldFor = (s: VaultSsoSession) => sameSession(held.get(s.name), s);
  const hold = (s: VaultSsoSession, what: Pick<Held, "token" | "secret">) => held.set(s.name, { startUrl: s.startUrl!, region: s.region!, ...what });
  const renewable = (secret: SsoSecret | undefined) =>
    Boolean(secret?.refreshToken && Date.parse(secret.registrationExpiresAt) - deps.now() > 60_000);

  async function withVault<T>(ask: Omit<Prompt, "id" | "kind">, work: () => Promise<T | Failure>): Promise<T | Failure> {
    return deps.vaultUse.use(async () => {
      const open = await ensureUnlocked(deps.vault, deps.prompts, ask);
      if (open !== "ok") return fail(open, open === "no_vault" ? "There's no vault yet. Create it in Settings → Vault first." : UNLOCK_FAILED[open]);
      try {
        return await work();
      } catch (err) {
        if (err instanceof VaultError) return fail(err.code === "locked" ? "cancelled" : "no_vault", err.message);
        throw err;
      }
    });
  }

  async function secretOf(s: VaultSsoSession, ask: Omit<Prompt, "id" | "kind">): Promise<{ secret?: SsoSecret } | Failure> {
    const secret = heldFor(s)?.secret;
    if (secret) return { secret };
    const unchanged = stamps.watch(s.name);
    return withVault(ask, async () => {
      const secret = sameSession(await deps.vault.getSso(s.name), s);
      if (secret && unchanged()) hold(s, { token: heldFor(s)?.token, secret });
      return { secret };
    });
  }

  /** false = the session changed or the vault was locked meanwhile, so nothing was kept. */
  async function keep(s: VaultSsoSession, token: OidcToken, secret: SsoSecret, unchanged: () => boolean, persist: boolean) {
    if (!unchanged()) return false;
    const next = token.refreshToken && token.refreshToken !== secret.refreshToken ? { ...secret, refreshToken: token.refreshToken } : secret;
    hold(s, { token: { accessToken: token.accessToken, expiresAt: token.expiresAt }, secret: next });
    // shortcut: a rotated refresh token is saved only while the vault is open; otherwise the next start may need the
    // browser again. Upgrade if IAM Identity Center starts to refuse the old one.
    if (persist || (next !== secret && (await deps.vault.status()) === "unlocked")) await deps.vault.setSso(s.name, next).catch(() => undefined);
    if (s.writeCache && s.startUrl && s.region) {
      await deps.cache?.write(s.name, { startUrl: s.startUrl, region: s.region, accessToken: token.accessToken, expiresAt: token.expiresAt }).catch(() => undefined);
    }
    return true;
  }

  async function renew(s: VaultSsoSession, secret: SsoSecret): Promise<{ ok: true; token: OidcToken } | Failure> {
    const unchanged = stamps.watch(s.name);
    const r = await refreshToken(deps.fetch, s.region!, secret, secret.refreshToken!, deps.now());
    if (!r.ok) {
      // AWS ended the session: the refresh token is no good any more.
      if (r.code === "sso_login_required" && unchanged()) hold(s, { secret: { ...secret, refreshToken: undefined } });
      return r.code === "sso_login_required" ? fail("sso_login_required", `Your sign-in to "${s.name}" has ended. Sign in again in MintKeep.`) : fail("portal_failed", r.message);
    }
    await keep(s, r.token, secret, unchanged, false);
    return r;
  }

  // The region is part of the host that gets the tokens, and any process can edit the AWS config: only a real one goes.
  const unusable = (s: VaultSsoSession) =>
    !s.startUrl || !s.region || !isValidRegion(s.region) ? fail("not_found", `SSO session "${s.name}" needs a start URL and a region.`) : undefined;

  return {
    /** Can ask to unlock the vault once. "sso_login_required" when only a browser sign-in helps. */
    accessToken(s: VaultSsoSession, ask: { profile: string; requestedBy: Prompt["requestedBy"]; reason?: string }): Promise<{ ok: true; accessToken: string } | Failure> {
      const bad = unusable(s);
      if (bad) return Promise.resolve(bad);
      const token = live(heldFor(s)?.token);
      if (token) return Promise.resolve({ ok: true, accessToken: token.accessToken });
      return once(`token:${s.name}`, async () => {
        const r = await secretOf(s, ask);
        if ("ok" in r) return r;
        if (!r.secret || !renewable(r.secret)) return fail("sso_login_required", `Sign in to "${s.name}" in MintKeep first.`);
        const renewed = await renew(s, r.secret);
        return renewed.ok ? { ok: true as const, accessToken: renewed.token.accessToken } : renewed;
      });
    },

    /**
     * Renews with the stored refresh token when it still works, else opens the browser. The vault is held open
     * meanwhile, so the new refresh token can be saved.
     */
    login(s: VaultSsoSession, signal?: AbortSignal): Promise<{ ok: true } | Failure> {
      const bad = unusable(s);
      if (bad) return Promise.resolve(bad);
      return once(`login:${s.name}`, () =>
        withVault({ profile: s.name, requestedBy: "app", reason: `Signing in to ${s.name}` }, async () => {
          const unchanged = stamps.watch(s.name);
          const dropped = () => fail("cancelled", "The sign-in was cancelled: the vault was locked or the session changed.");
          const secret = heldFor(s)?.secret ?? sameSession(await deps.vault.getSso(s.name), s);
          if (secret && renewable(secret)) {
            const r = await renew(s, secret);
            if (!unchanged()) return dropped();
            if (r.ok) {
              await deps.vault.setSso(s.name, heldFor(s)?.secret ?? secret).catch(() => undefined);
              return { ok: true as const };
            }
          }
          const fresh = secret && Date.parse(secret.registrationExpiresAt) - deps.now() > MIN_REGISTRATION_MS;
          let client: OidcClient | undefined = fresh ? { clientId: secret.clientId, clientSecret: secret.clientSecret, expiresAt: secret.registrationExpiresAt } : undefined;
          const register = async () => {
            const r = await registerClient(deps.fetch, s.region!, deps.now());
            if (r.ok) client = r.client;
            return r;
          };
          if (!client) {
            const r = await register();
            if (!r.ok) return asFailure(r);
          }
          let device = await startDeviceAuthorization(deps.fetch, s.region!, client!, s.startUrl!);
          if (!device.ok && device.clientRejected) {
            const r = await register();
            if (!r.ok) return asFailure(r);
            device = await startDeviceAuthorization(deps.fetch, s.region!, client!, s.startUrl!);
          }
          if (!device.ok) return asFailure(device);
          if (!(await deps.openUrl(device.device.url))) return fail("login_failed", "Couldn't open the browser.");
          // shortcut: the user code isn't shown in MintKeep, so the browser page can't be checked against it. Upgrade
          // to the authorization code flow (PKCE, a local redirect) as the AWS CLI did in 2.22.
          const token = await pollDeviceToken(deps.fetch, s.region!, client!, device.device, { now: deps.now, signal, sleep: deps.sleep });
          if (!token.ok) return asFailure(token);
          const next: SsoSecret = {
            region: s.region!,
            startUrl: s.startUrl!,
            clientId: client!.clientId,
            clientSecret: client!.clientSecret,
            registrationExpiresAt: client!.expiresAt,
            ...(token.token.refreshToken ? { refreshToken: token.token.refreshToken } : {}),
          };
          return (await keep(s, token.token, next, unchanged, true)) ? { ok: true as const } : dropped();
        }),
      ) as Promise<{ ok: true } | Failure>;
    },

    /** Before the first read of the vault, a sign-in stored there shows as signed out. */
    state(s: VaultSsoSession): SsoLoginState {
      const h = heldFor(s);
      if (renewable(h?.secret)) return { status: "signed-in" };
      const token = h?.token && Date.parse(h.token.expiresAt) - deps.now() > 60_000 ? h.token : undefined;
      return token ? { status: "signed-in", expiresAt: token.expiresAt } : { status: "signed-out" };
    },

    /** The vault must be open. */
    async adopt(s: VaultSsoSession, taken: { secret?: SsoSecret; token?: OidcToken }) {
      stamps.bump(s.name);
      hold(s, taken);
      if (taken.secret) await deps.vault.setSso(s.name, taken.secret);
    },

    async syncCache(s: VaultSsoSession) {
      const token = live(heldFor(s)?.token);
      if (token && s.writeCache && s.startUrl && s.region) {
        await deps.cache?.write(s.name, { startUrl: s.startUrl, region: s.region, accessToken: token.accessToken, expiresAt: token.expiresAt }).catch(() => undefined);
      }
    },

    /** The next call renews the token. */
    expire(session: string) {
      const h = held.get(session);
      if (h) held.set(session, { ...h, token: undefined });
    },

    /** The vault must be open. */
    async forget(session: string) {
      stamps.bump(session);
      held.delete(session);
      await deps.cache?.remove(session).catch(() => undefined);
      if ((await deps.vault.status()) === "unlocked") await deps.vault.setSso(session, undefined);
    },

    /** Memory only. The vault keeps the sign-ins. */
    clear() {
      stamps.bumpAll();
      held.clear();
    },
  };
}

export type VaultSso = ReturnType<typeof createVaultSso>;
