import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseProfiles } from "../awsConfig";
import type { FetchLike } from "../http";
import {
  cacheFileName,
  classifyLoginError,
  createFileTokenStore,
  discoverAccounts,
  fixturePortalFetch,
  legacySsoGroups,
  legacySummaries,
  listAccountsForSession,
  loginState,
  planCreateProfiles,
  planSaveSession,
  planUpgradeSso,
  portalOrigin,
  sessionSummaries,
  ssoCacheDir,
  type PortalFixture,
  type TokenStore,
} from ".";

const FIXTURES = join(import.meta.dir, "../../../tests/fixtures");
const configText = await readFile(join(FIXTURES, "aws-config"), "utf8");
const credentialsText = await readFile(join(FIXTURES, "aws-credentials"), "utf8");
const portalData = JSON.parse(await readFile(join(FIXTURES, "sso-portal.json"), "utf8")) as PortalFixture;
const parsed = parseProfiles(configText, credentialsText);
const NOW = Date.parse("2026-11-11T12:00:00Z");
const memoryStore = (tokens: Record<string, { accessToken: string; expiresAt: string; startUrl?: string }>): TokenStore => ({
  read: async (k) => tokens["session" in k ? k.session : k.startUrl],
});

describe("token cache", () => {
  test("file names match botocore (sha1 of session name / start URL)", () => {
    expect(cacheFileName({ session: "acme" })).toBe("293abb6b76d7791c0732cc517d38c4b5c734b87f.json");
    expect(cacheFileName({ startUrl: "https://legacy.awsapps.com/start" })).toBe("79e435d7a515078e81c9dffc35f38d5687ebd3a7.json");
  });

  test("cache dir: env override for fixture mode, else the CLI's folder in home", () => {
    expect(ssoCacheDir({ MINTKEEP_SSO_CACHE_DIR: "/tmp/x" }, "/home/u")).toBe("/tmp/x");
    expect(ssoCacheDir({}, "/home/u")).toBe(join("/home/u", ".aws", "sso", "cache"));
  });

  test("file store reads valid entries and ignores junk", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mk-sso-"));
    const entry = { accessToken: "t", expiresAt: "2026-11-11T13:00:00Z", startUrl: "https://a.awsapps.com/start", refreshToken: "r" };
    await writeFile(join(dir, cacheFileName({ session: "a" })), JSON.stringify(entry));
    await writeFile(join(dir, cacheFileName({ session: "b" })), "{ not json");
    await writeFile(join(dir, cacheFileName({ session: "c" })), JSON.stringify({ expiresAt: "x" }));
    const store = createFileTokenStore(dir);
    expect(await store.read({ session: "a" })).toEqual({ accessToken: "t", expiresAt: entry.expiresAt, startUrl: entry.startUrl });
    expect(await store.read({ session: "b" })).toBeUndefined();
    expect(await store.read({ session: "c" })).toBeUndefined();
    expect(await store.read({ session: "missing" })).toBeUndefined();
  });

  test("login state: expiry (both botocore formats), a minute of slack, start URL must match", () => {
    const url = "https://acme.awsapps.com/start";
    const at = (expiresAt: string, startUrl?: string) => loginState({ accessToken: "t", expiresAt, startUrl }, url, NOW);
    expect(at("2026-11-11T13:00:00Z")).toEqual({ status: "signed-in", expiresAt: "2026-11-11T13:00:00.000Z" });
    expect(at("2026-11-11T13:00:00UTC").status).toBe("signed-in");
    expect(at("2026-11-11T12:00:30Z").status).toBe("signed-out");
    expect(at("garbage").status).toBe("signed-out");
    expect(loginState(undefined, url, NOW).status).toBe("signed-out");
    expect(at("2026-11-11T13:00:00Z", `${url}/#/`).status).toBe("signed-in");
    expect(at("2026-11-11T13:00:00Z", "https://old.awsapps.com/start").status).toBe("signed-out");
  });

  test("login state: an expired access token the CLI can renew still counts as signed in, without an end time", () => {
    const url = "https://acme.awsapps.com/start";
    const at = (refreshUntil: string | undefined, startUrl = url) =>
      loginState({ accessToken: "t", expiresAt: "2026-11-11T11:00:00Z", startUrl, refreshUntil }, url, NOW);
    expect(at("2027-02-01T00:00:00Z")).toEqual({ status: "signed-in" });
    expect(at(undefined).status).toBe("signed-out");
    expect(at("2026-11-11T12:00:30Z").status).toBe("signed-out");
    expect(at("2027-02-01T00:00:00Z", "https://old.awsapps.com/start").status).toBe("signed-out");
  });

  test("file store: refreshUntil only when botocore could renew (refresh token + client), never the refresh token", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mk-sso-"));
    const base = { accessToken: "t", expiresAt: "2026-11-11T11:00:00Z", registrationExpiresAt: "2027-02-01T00:00:00Z" };
    const client = { refreshToken: "r", clientId: "c", clientSecret: "s" };
    await writeFile(join(dir, cacheFileName({ session: "a" })), JSON.stringify({ ...base, ...client }));
    await writeFile(join(dir, cacheFileName({ session: "b" })), JSON.stringify({ ...base, refreshToken: "r" }));
    const store = createFileTokenStore(dir);
    expect(await store.read({ session: "a" })).toEqual({ accessToken: "t", expiresAt: base.expiresAt, refreshUntil: base.registrationExpiresAt });
    expect((await store.read({ session: "b" }))?.refreshUntil).toBeUndefined();
  });

  test("session summaries count the session's profiles", async () => {
    const store = memoryStore({ acme: { accessToken: "t", expiresAt: "2026-11-11T20:00:00Z" } });
    expect(await sessionSummaries(parsed, store, NOW)).toEqual([
      {
        name: "acme",
        startUrl: "https://acme.awsapps.com/start",
        region: "eu-west-1",
        login: { status: "signed-in", expiresAt: "2026-11-11T20:00:00.000Z" },
        profileCount: 4,
      },
    ]);
  });
});

describe("access portal", () => {
  test("origins per partition", () => {
    expect(portalOrigin("eu-west-1")).toBe("https://portal.sso.eu-west-1.amazonaws.com");
    expect(portalOrigin("cn-north-1")).toBe("https://portal.sso.cn-north-1.amazonaws.com.cn");
  });

  test("lists every account and role across pages, sorted, token only in the header", async () => {
    const seen: { url: string; headers?: Record<string, string> }[] = [];
    const fake = fixturePortalFetch({ ...portalData, pageSize: 2 });
    const fetch: FetchLike = (url, init) => (seen.push({ url, headers: init?.headers }), fake(url, init));
    const r = await discoverAccounts(fetch, "eu-west-1", "tok-123", { concurrency: 2 });
    if (!r.ok) throw new Error(r.message);
    expect(r.accounts.map((a) => a.accountName)).toEqual(["Data Platform", "production", "sandbox", "security-audit", "shared-services", "staging"]);
    expect(r.accounts.find((a) => a.accountId === "111111111111")).toEqual({
      accountId: "111111111111",
      accountName: "production",
      email: "aws-prod@example.com",
      roles: ["AdministratorAccess", "Billing", "ReadOnlyAccess"],
    });
    expect(seen.filter((s) => s.url.includes("/assignment/accounts"))).toHaveLength(3);
    expect(seen.every((s) => s.url.startsWith("https://portal.sso.eu-west-1.amazonaws.com/assignment/"))).toBe(true);
    expect(seen.every((s) => !s.url.includes("tok-123") && s.headers?.["x-amz-sso_bearer_token"] === "tok-123")).toBe(true);
  });

  test("401 means sign in again", async () => {
    const r = await discoverAccounts(fixturePortalFetch(portalData), "eu-west-1", "expired-token");
    expect(r).toMatchObject({ ok: false, code: "sso_login_required" });
  });

  test("retries throttling, then gives up with a clear error", async () => {
    let calls = 0;
    const flaky: FetchLike = async (url, init) =>
      ++calls <= 2 ? { ok: false, status: 429, json: async () => ({}) } : fixturePortalFetch(portalData)(url, init);
    expect((await discoverAccounts(flaky, "eu-west-1", "t", { retryDelayMs: 0 })).ok).toBe(true);
    const down: FetchLike = async () => ({ ok: false, status: 503, json: async () => ({}) });
    expect(await discoverAccounts(down, "eu-west-1", "t", { retryDelayMs: 0 })).toEqual({
      ok: false,
      code: "portal_failed",
      message: "The AWS access portal returned an error (HTTP 503).",
    });
    const offline: FetchLike = async () => {
      throw new TypeError("fetch failed");
    };
    expect(await discoverAccounts(offline, "eu-west-1", "t")).toMatchObject({ code: "portal_failed", message: expect.stringContaining("Couldn't reach") });
  });

  test("listAccountsForSession needs a known session and a usable token", async () => {
    const deps = { parsed, fetch: fixturePortalFetch(portalData), now: NOW, store: memoryStore({}) };
    expect(await listAccountsForSession("nope", deps)).toMatchObject({ code: "not_found" });
    expect(await listAccountsForSession("acme", deps)).toMatchObject({ code: "sso_login_required" });
    const store = memoryStore({ acme: { accessToken: "t", expiresAt: "2026-11-11T20:00:00Z" } });
    const r = await listAccountsForSession("acme", { ...deps, store });
    expect(r.ok && r.accounts).toHaveLength(6);
  });

  test("the token only goes to a real AWS region", async () => {
    const bad = parseProfiles("[sso-session bad]\nsso_start_url = https://bad.awsapps.com/start\nsso_region = x.evil.example/\n", "");
    const sent: string[] = [];
    const fetch: FetchLike = async (url) => (sent.push(url), { ok: true, status: 200, json: async () => ({}) });
    const store = memoryStore({ bad: { accessToken: "t", expiresAt: "2026-11-11T20:00:00Z" } });
    expect(await listAccountsForSession("bad", { parsed: bad, fetch, now: NOW, store })).toMatchObject({ code: "not_found" });
    expect(sent).toEqual([]);
  });
});

describe("config edits", () => {
  test("new session gets the same keys as `aws configure sso`", () => {
    const { text, result } = planSaveSession(configText, parsed, { name: "beta", startUrl: "beta.awsapps.com/start/#/", region: "us-east-1", create: true });
    expect(result).toEqual({ ok: true });
    expect(
      text.endsWith(
        "\n[sso-session beta]\nsso_start_url = https://beta.awsapps.com/start\nsso_region = us-east-1\nsso_registration_scopes = sso:account:access\n",
      ),
    ).toBe(true);
    expect(parseProfiles(text, "").ssoSessions.map((s) => s.name)).toEqual(["acme", "beta"]);
  });

  test("editing a session changes only its URL / region lines", () => {
    const { text } = planSaveSession(configText, parsed, {
      name: "acme",
      startUrl: "https://acme-new.awsapps.com/start",
      region: "eu-west-1",
      create: false,
    });
    expect(text).toBe(configText.replace("https://acme.awsapps.com/start", "https://acme-new.awsapps.com/start"));
  });

  test("session save errors leave the text alone", () => {
    const base = { name: "acme", startUrl: "https://acme.awsapps.com/start", region: "eu-west-1" };
    const save = (req: Partial<typeof base> & { create: boolean }) => {
      const r = planSaveSession(configText, parsed, { ...base, ...req });
      expect(r.text).toBe(configText);
      return r.result;
    };
    expect(save({ create: true })).toMatchObject({ code: "exists" });
    expect(save({ name: "nope", create: false })).toMatchObject({ code: "not_found" });
    expect(save({ name: "a b", create: true })).toMatchObject({ code: "invalid" });
    expect(save({ startUrl: "http://x.com", create: false })).toMatchObject({ code: "invalid" });
    expect(save({ region: "europe", create: false })).toMatchObject({ code: "invalid" });
  });

  test("creates profiles in one go, appended after the existing ones", () => {
    const { text, result } = planCreateProfiles(configText, parsed, {
      session: "acme",
      region: "eu-central-1",
      profiles: [
        { name: "sandbox-admin", accountId: "666666666666", roleName: "AdministratorAccess" },
        { name: "audit", accountId: "888888888888", roleName: "SecurityAudit" },
      ],
    });
    expect(result).toEqual({ ok: true, created: ["sandbox-admin", "audit"] });
    expect(text.startsWith(configText.trimEnd() + "\n\n[profile sandbox-admin]\nsso_session = acme\n")).toBe(true);
    const after = parseProfiles(text, credentialsText);
    expect(after.warnings).toEqual([]);
    expect(after.profiles.find((p) => p.name === "audit")).toMatchObject({
      kind: "sso",
      accountId: "888888888888",
      roleName: "SecurityAudit",
      region: "eu-central-1",
      ssoStartUrl: "https://acme.awsapps.com/start",
      canOpenConsole: true,
    });
  });

  test("profile create errors: unknown session, clashes (also with credentials-only profiles), empty list", () => {
    const req = (profiles: { name: string; accountId: string; roleName: string }[], session = "acme") => ({
      session,
      region: "eu-west-1",
      profiles,
    });
    const one = { name: "x", accountId: "666666666666", roleName: "Admin" };
    const create = (r: ReturnType<typeof req>) => planCreateProfiles(configText, parsed, r).result;
    expect(create(req([one], "nope"))).toMatchObject({ code: "not_found" });
    expect(create(req([{ ...one, name: "prod-admin" }]))).toMatchObject({ code: "exists" });
    expect(create(req([{ ...one, name: "old-keys" }]))).toMatchObject({ code: "exists" });
    expect(create(req([one, one]))).toMatchObject({
      code: "invalid",
      message: 'Profile "x": used twice in this list.',
    });
    expect(create(req([]))).toMatchObject({ code: "invalid" });
  });
});

describe("old-format SSO profiles", () => {
  // Two old-format profiles on corp's portal (one in another region) and acme's session on the same portal as one.
  const text = `[sso-session corp]
sso_start_url = https://corp.awsapps.com/start
sso_region = eu-west-1

# Ops team
[profile ops]
sso_start_url = https://corp.awsapps.com/start/
sso_region = eu-west-1
sso_account_id = 111111111111
sso_role_name = Admin
region = eu-west-1

[profile ops-us]
sso_start_url = https://corp.awsapps.com/start
sso_region = us-east-1
sso_account_id = 111111111111
sso_role_name = Admin
`;
  const corp = parseProfiles(text, "");

  test("grouped by start URL as written and region; the switch reuses a session on the same portal or names a new one", () => {
    expect(legacySsoGroups(parsed)).toEqual([
      { startUrl: "https://legacy.awsapps.com/start", region: "us-west-2", profiles: ["legacy-sso"], upgrade: { session: "legacy", create: true } },
    ]);
    expect(legacySsoGroups(corp)).toEqual([
      { startUrl: "https://corp.awsapps.com/start/", region: "eu-west-1", profiles: ["ops"], upgrade: { session: "corp", create: false } },
      { startUrl: "https://corp.awsapps.com/start", region: "us-east-1", profiles: ["ops-us"], upgrade: { session: "corp-2", create: true } },
    ]);
    const noRegion = parseProfiles("[profile x]\nsso_start_url = https://x.awsapps.com/start\n", "");
    expect(legacySsoGroups(noRegion)[0]?.upgrade).toBeUndefined();
  });

  test("sign-in status reads the token cached under the start URL", async () => {
    const store = memoryStore({ "https://legacy.awsapps.com/start": { accessToken: "t", expiresAt: "2026-11-11T20:00:00Z" } });
    expect((await legacySummaries(parsed, store, NOW))[0]?.login).toEqual({ status: "signed-in", expiresAt: "2026-11-11T20:00:00.000Z" });
    expect((await legacySummaries(parsed, memoryStore({}), NOW))[0]?.login).toEqual({ status: "signed-out" });
  });

  test("switch: new session block, profiles point at it, everything else and comments stay", () => {
    const { text: out, result } = planUpgradeSso(configText, parsed, { startUrl: "https://legacy.awsapps.com/start", region: "us-west-2", session: "legacy" });
    expect(result).toEqual({ ok: true, session: "legacy" });
    expect(out).toContain(
      "# Legacy SSO profile without an sso-session block\n[profile legacy-sso]\nsso_account_id = 333333333333\nsso_role_name = Developer\nregion = us-west-2\nsso_session = legacy\n",
    );
    expect(out).toContain("[sso-session legacy]\nsso_start_url = https://legacy.awsapps.com/start\nsso_region = us-west-2\nsso_registration_scopes = sso:account:access\n");
    const after = parseProfiles(out, credentialsText);
    expect(after.profiles.find((p) => p.name === "legacy-sso")).toMatchObject({ kind: "sso", ssoSession: "legacy", accountId: "333333333333" });
    expect(legacySsoGroups(after)).toEqual([]);
  });

  test("switch reuses the matching session; a stale name or an unknown group writes nothing", () => {
    const { text: out } = planUpgradeSso(text, corp, { startUrl: "https://corp.awsapps.com/start/", region: "eu-west-1", session: "corp" });
    expect(out.match(/\[sso-session /g)).toHaveLength(1);
    expect(out).toContain("# Ops team\n[profile ops]\nsso_account_id = 111111111111\nsso_role_name = Admin\nregion = eu-west-1\nsso_session = corp\n");
    expect(out).toContain("[profile ops-us]\nsso_start_url = https://corp.awsapps.com/start\n"); // other region untouched
    const stale = planUpgradeSso(text, corp, { startUrl: "https://corp.awsapps.com/start", region: "us-east-1", session: "corp" });
    expect(stale).toMatchObject({ text, result: { ok: false, code: "exists" } });
    const gone = planUpgradeSso(text, corp, { startUrl: "https://other.awsapps.com/start", region: "us-east-1", session: "other" });
    expect(gone).toMatchObject({ text, result: { ok: false, code: "not_found" } });
  });
});

describe("login errors", () => {
  test("classify CLI output", () => {
    expect(classifyLoginError('The specified sso-session does not exist: "x"', { session: "x" })).toMatchObject({ code: "not_found" });
    expect(classifyLoginError("\nError: authorization request was denied\n", { profile: "p" })).toEqual({
      ok: false,
      code: "login_failed",
      message: "SSO sign-in failed: Error: authorization request was denied",
    });
  });
});
