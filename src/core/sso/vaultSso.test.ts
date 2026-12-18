import { describe, expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FetchLike, FetchResponse } from "../http";
import { createPrompts } from "../sessions/prompts";
import { createMemoryVault } from "../vault/memoryVault";
import type { SsoSecret } from "../vault/types";
import { fixtureOidcFetch, fixturePortalFetch } from "./fixturePortal";
import { isOidcUrl, pollDeviceToken, type DeviceAuthorization } from "./oidc";
import { getRoleCredentials } from "./portal";
import { cacheFileName, readCliSignIn } from "./tokenCache";
import { createVaultSso, type SsoCacheWriter } from "./vaultSso";

const PASSWORD = "1234";
const SESSION = { name: "acme", startUrl: "https://acme.awsapps.com/start", region: "eu-west-1" };
const reply = (status: number, body: unknown): FetchResponse => ({ ok: status < 400, status, json: async () => body });
const portal = fixturePortalFetch({ accounts: [{ accountId: "111111111111", accountName: "prod", roles: ["AdministratorAccess"] }] });

function setup({ vault = "unlocked" as "unlocked" | "locked" | "none", oidc = fixtureOidcFetch(), stored }: { vault?: "unlocked" | "locked" | "none"; oidc?: FetchLike; stored?: Record<string, SsoSecret> } = {}) {
  let clock = Date.parse("2026-12-06T10:00:00Z");
  const now = () => clock;
  const calls: { path: string; body: Record<string, string> }[] = [];
  const fetch: FetchLike = async (url, init) => {
    if (!isOidcUrl(url)) return portal(url, init);
    calls.push({ path: new URL(url).pathname, body: JSON.parse(init?.body ?? "{}") });
    return oidc(url, init);
  };
  const memory = vault === "none" ? createMemoryVault() : createMemoryVault({ password: PASSWORD, keys: {}, sso: stored });
  if (vault === "unlocked") void memory.unlock(PASSWORD);
  const prompts = createPrompts({ onChange: () => undefined, timeoutMs: 1000 });
  const opened: string[] = [];
  const cacheWrites: object[] = [];
  const cache: SsoCacheWriter = { write: async (_s, e) => void cacheWrites.push(e), remove: async () => undefined };
  const sso = createVaultSso({ vault: memory, prompts, fetch, now, openUrl: (u) => (opened.push(u), true), cache, sleep: () => Bun.sleep(1), vaultUse: { use: (work) => work() } });
  return { sso, memory, prompts, calls, opened, cacheWrites, tick: (ms: number) => (clock += ms) };
}

describe("MintKeep's own SSO sign-in", () => {
  test("sign in with the browser: the refresh token goes in the vault, the access token stays in memory", async () => {
    const { sso, memory, calls, opened } = setup();
    expect(sso.state(SESSION)).toEqual({ status: "signed-out" });
    expect(await sso.login(SESSION)).toEqual({ ok: true });
    expect(calls.map((c) => c.path)).toEqual(["/client/register", "/device_authorization", "/token"]);
    expect(calls[1]!.body.startUrl).toBe(SESSION.startUrl);
    expect(opened).toEqual(["https://device.sso.fixture.example/?user_code=FIXT-URE1"]);
    expect(sso.state(SESSION)).toEqual({ status: "signed-in" });
    const secret = await memory.getSso("acme");
    expect(secret).toMatchObject({ region: "eu-west-1", startUrl: SESSION.startUrl, clientId: "fixture-client-1", refreshToken: "fixture-sso-refresh-2" });
    expect(JSON.stringify(secret)).not.toContain("fixture-sso-access");
    const t = await sso.accessToken(SESSION, { profile: "prod-admin", requestedBy: "cli" });
    expect(t).toEqual({ ok: true, accessToken: "fixture-sso-access-2" });
    const creds = await getRoleCredentials(portal, "eu-west-1", "fixture-sso-access-2", { accountId: "111111111111", roleName: "AdministratorAccess" });
    expect(creds).toMatchObject({ ok: true, credentials: { Version: 1, SessionToken: "fixture-sso-session-111111111111-AdministratorAccess" } });
    expect(calls).toHaveLength(3);
  });

  test("an expired access token is renewed with the refresh token, without the browser; a rotated one is saved", async () => {
    const { sso, memory, calls, opened, tick } = setup();
    await sso.login(SESSION);
    tick(56 * 60_000);
    expect(await sso.accessToken(SESSION, { profile: "prod-admin", requestedBy: "cli" })).toEqual({ ok: true, accessToken: "fixture-sso-access-3" });
    expect(calls.at(-1)).toMatchObject({ path: "/token", body: { grantType: "refresh_token", refreshToken: "fixture-sso-refresh-2" } });
    expect(opened).toHaveLength(1);
    expect((await memory.getSso("acme"))?.refreshToken).toBe("fixture-sso-refresh-3");
  });

  test("after a restart the sign-in comes from the vault: a locked vault asks to unlock once, then the token is in memory", async () => {
    const secret: SsoSecret = { ...SESSION, clientId: "c", clientSecret: "fixture-client-secret", registrationExpiresAt: "2027-03-01T00:00:00.000Z", refreshToken: "fixture-sso-refresh-9" };
    const { sso, memory, prompts } = setup({ vault: "locked", stored: { acme: secret } });
    const asked = sso.accessToken(SESSION, { profile: "prod-admin", requestedBy: "cli" });
    await Bun.sleep(5);
    expect(prompts.list()).toMatchObject([{ kind: "unlock", profile: "prod-admin", requestedBy: "cli" }]);
    await memory.unlock(PASSWORD);
    prompts.resolveKind("unlock");
    expect(await asked).toMatchObject({ ok: true });
    memory.lock();
    // "Lock after each use" locked it again: the refresh token is still in memory.
    expect(sso.state(SESSION)).toEqual({ status: "signed-in" });
    expect(await sso.accessToken(SESSION, { profile: "prod-admin", requestedBy: "cli" })).toMatchObject({ ok: true });
    expect(prompts.list()).toEqual([]);
    sso.clear();
    expect(sso.state(SESSION)).toEqual({ status: "signed-out" });
  });

  test("a refused refresh token means sign in again; login then uses the browser", async () => {
    const secret: SsoSecret = { ...SESSION, clientId: "c", clientSecret: "fixture-client-secret", registrationExpiresAt: "2027-03-01T00:00:00.000Z", refreshToken: "expired-refresh" };
    const { sso, opened } = setup({ stored: { acme: secret } });
    expect(await sso.accessToken(SESSION, { profile: "p", requestedBy: "cli" })).toMatchObject({ ok: false, code: "sso_login_required" });
    expect(sso.state(SESSION)).toEqual({ status: "signed-out" });
    expect(await sso.login(SESSION)).toEqual({ ok: true });
    // The registration still had 85 days: it's reused.
    expect(opened).toHaveLength(1);
  });

  test("login with a working refresh token doesn't open the browser", async () => {
    const secret: SsoSecret = { ...SESSION, clientId: "c", clientSecret: "fixture-client-secret", registrationExpiresAt: "2027-03-01T00:00:00.000Z", refreshToken: "fixture-sso-refresh-9" };
    const { sso, opened } = setup({ stored: { acme: secret } });
    expect(await sso.login(SESSION)).toEqual({ ok: true });
    expect(opened).toEqual([]);
  });

  test("a sign-in for another start URL isn't used", async () => {
    const secret: SsoSecret = { ...SESSION, startUrl: "https://old.awsapps.com/start", clientId: "c", clientSecret: "s", registrationExpiresAt: "2027-03-01T00:00:00.000Z", refreshToken: "fixture-sso-refresh-9" };
    const { sso } = setup({ stored: { acme: secret } });
    expect(await sso.accessToken(SESSION, { profile: "p", requestedBy: "cli" })).toMatchObject({ ok: false, code: "sso_login_required" });
  });

  test("the [sso-session] is edited after a sign-in: its tokens aren't used for the new start URL or region", async () => {
    const { sso, calls } = setup();
    await sso.login(SESSION);
    for (const edited of [{ ...SESSION, startUrl: "https://other.awsapps.com/start" }, { ...SESSION, region: "us-east-1" }]) {
      expect(sso.state(edited).status).not.toBe("signed-in");
      expect(await sso.accessToken(edited, { profile: "p", requestedBy: "cli" })).toMatchObject({ ok: false, code: "sso_login_required" });
    }
    expect(calls).toHaveLength(3);
    expect(sso.state(SESSION)).toEqual({ status: "signed-in" });
  });

  test("a region that isn't one is refused: it's part of the host that gets the tokens", async () => {
    const { sso, calls } = setup();
    const bad = { ...SESSION, region: "x.evil.example/" };
    expect(await sso.login(bad)).toMatchObject({ ok: false, code: "not_found" });
    expect(await sso.accessToken(bad, { profile: "p", requestedBy: "cli" })).toMatchObject({ ok: false, code: "not_found" });
    expect(calls).toEqual([]);
  });

  test("a registration AWS no longer takes is replaced", async () => {
    const base = fixtureOidcFetch();
    let rejected = false;
    const oidc: FetchLike = async (url, init) => {
      const body = JSON.parse(init?.body ?? "{}");
      if (new URL(url).pathname === "/device_authorization" && body.clientId === "old") return (rejected = true), reply(400, { error: "invalid_client" });
      return base(url, init);
    };
    const secret: SsoSecret = { ...SESSION, clientId: "old", clientSecret: "s", registrationExpiresAt: "2027-03-01T00:00:00.000Z" };
    const { sso, memory } = setup({ oidc, stored: { acme: secret } });
    expect(await sso.login(SESSION)).toEqual({ ok: true });
    expect(rejected).toBe(true);
    expect((await memory.getSso("acme"))?.clientId).toBe("fixture-client-1");
  });

  test("no vault, a cancelled unlock, a cancelled sign-in", async () => {
    expect(await setup({ vault: "none" }).sso.login(SESSION)).toMatchObject({ ok: false, code: "no_vault" });
    const locked = setup({ vault: "locked" });
    const r = locked.sso.login(SESSION);
    await Bun.sleep(5);
    locked.prompts.cancelKind("unlock");
    expect(await r).toMatchObject({ ok: false, code: "cancelled" });
    const pending = setup({ oidc: async (url, init) => (new URL(url).pathname === "/token" ? reply(400, { error: "authorization_pending" }) : fixtureOidcFetch()(url, init)) });
    const controller = new AbortController();
    const running = pending.sso.login(SESSION, controller.signal);
    await Bun.sleep(5);
    controller.abort();
    expect(await running).toMatchObject({ ok: false, code: "cancelled" });
    expect(await setup().sso.login({ name: "x" })).toMatchObject({ ok: false, code: "not_found" });
  });

  test("a browser sign-in survives a change to another session, and says it was cancelled after a lock", async () => {
    const heldPoll = () => {
      let release = () => {};
      const held = new Promise<void>((r) => (release = r));
      const fixture = fixtureOidcFetch();
      const oidc: FetchLike = async (url, init) => {
        if (new URL(url).pathname === "/token") await held;
        return fixture(url, init);
      };
      return { ...setup({ oidc }), release };
    };
    const other = heldPoll();
    const first = other.sso.login(SESSION);
    await Bun.sleep(5);
    await other.sso.adopt({ ...SESSION, name: "other" }, {});
    other.release();
    expect(await first).toEqual({ ok: true });
    expect(other.sso.state(SESSION)).toEqual({ status: "signed-in" });

    const locked = heldPoll();
    const second = locked.sso.login(SESSION);
    await Bun.sleep(5);
    locked.sso.clear();
    locked.release();
    expect(await second).toMatchObject({ ok: false, code: "cancelled" });
    expect(locked.sso.state(SESSION)).toEqual({ status: "signed-out" });
  });

  test("Write the SSO cache: the access token and expiry, never the refresh token", async () => {
    const { sso, cacheWrites } = setup();
    await sso.login({ ...SESSION, writeCache: true });
    expect(cacheWrites).toEqual([{ startUrl: SESSION.startUrl, region: "eu-west-1", accessToken: "fixture-sso-access-2", expiresAt: "2026-12-06T11:00:00.000Z" }]);
    await sso.login(SESSION);
    expect(cacheWrites).toHaveLength(1);
  });

  test("forget removes the sign-in from memory and the vault", async () => {
    const { sso, memory } = setup();
    await sso.login(SESSION);
    await sso.forget("acme");
    expect(sso.state(SESSION)).toEqual({ status: "signed-out" });
    expect(await memory.getSso("acme")).toBeUndefined();
  });
});

test("readCliSignIn: the CLI's sign-in for the same start URL is taken, however the URL is written", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mk-sso-cache-"));
  const entry = { startUrl: "https://acme.awsapps.com/start", region: "eu-west-1", accessToken: "fixture-token", expiresAt: "2030-01-01T00:00:00UTC" };
  await writeFile(join(dir, cacheFileName({ session: "acme" })), JSON.stringify(entry));
  const taken = { token: { accessToken: "fixture-token", expiresAt: "2030-01-01T00:00:00.000Z" } };
  expect(await readCliSignIn(dir, "acme", "https://acme.awsapps.com/start/#/", "eu-west-1")).toEqual(taken);
  expect(await readCliSignIn(dir, "acme", "https://other.awsapps.com/start", "eu-west-1")).toEqual({});
});

describe("OIDC device code polling", () => {
  const device: DeviceAuthorization = { deviceCode: "d", userCode: "U", url: "https://x", expiresInMs: 600_000, intervalMs: 1000 };
  const client = { clientId: "c", clientSecret: "s", expiresAt: "2027-01-01T00:00:00Z" };

  test("waits through authorization_pending and slow_down (5 s longer), then returns the token", async () => {
    const answers = [reply(400, { error: "authorization_pending" }), reply(400, { error: "slow_down" }), reply(200, { accessToken: "fixture-a", expiresIn: 3600 })];
    const waits: number[] = [];
    const r = await pollDeviceToken(async () => answers.shift()!, "eu-west-1", client, device, { now: () => 0, sleep: async (ms) => void waits.push(ms) });
    expect(r).toEqual({ ok: true, token: { accessToken: "fixture-a", expiresAt: "1970-01-01T01:00:00.000Z" } });
    expect(waits).toEqual([1000, 1000, 6000]);
  });

  test("denied in the browser, an expired code, a server error", async () => {
    const one = (res: FetchResponse) => pollDeviceToken(async () => res, "eu-west-1", client, device, { now: () => 0, sleep: async () => undefined });
    expect(await one(reply(400, { error: "access_denied" }))).toMatchObject({ ok: false, code: "cancelled" });
    expect(await one(reply(400, { error: "expired_token" }))).toMatchObject({ ok: false, code: "login_failed" });
    expect(await one(reply(500, {}))).toMatchObject({ ok: false, code: "portal_failed" });
  });

  test("gives up when the code ends", async () => {
    let t = 0;
    const r = await pollDeviceToken(async () => reply(400, { error: "authorization_pending" }), "eu-west-1", client, device, {
      now: () => t,
      sleep: async (ms) => void (t += ms * 100),
    });
    expect(r).toMatchObject({ ok: false, code: "login_failed", message: expect.stringContaining("timed out") });
  });
});

describe("GetRoleCredentials", () => {
  test("a role the user doesn't have, and an ended session", async () => {
    expect(await getRoleCredentials(portal, "eu-west-1", "fixture-t", { accountId: "111111111111", roleName: "Nope" })).toMatchObject({
      ok: false,
      code: "portal_failed",
      message: expect.stringContaining("Nope"),
    });
    expect(await getRoleCredentials(portal, "eu-west-1", "expired-t", { accountId: "111111111111", roleName: "AdministratorAccess" })).toMatchObject({
      ok: false,
      code: "sso_login_required",
    });
  });
});
