import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fixtureEnv, ROOT } from "../../scripts/fixtureEnv";
import { FIXTURE_VAULT_PASSWORD } from "../../scripts/makeFixtureVault";
import { openedIn, runTool } from "./backendTestKit";
import { createBackend, type Backend } from "./backend";
import { fixtureIo } from "./fixtureIo";

const KDF = { name: "scrypt" as const, N: 2 ** 10, r: 8, p: 1 };
const open: { backend: Backend; close?: () => Promise<void> }[] = [];

afterEach(async () => {
  for (const o of open.splice(0)) {
    o.backend.shell.dispose();
    await o.close?.();
  }
});

async function setup() {
  const env = fixtureEnv({ PATH: process.env.PATH, MINTKEEP_FIREFOX: "/nowhere/firefox" }, await mkdtemp(join(tmpdir(), "mk-")));
  const backend = createBackend({
    mode: "fixture",
    env,
    home: "/nowhere",
    platform: process.platform,
    ...fixtureIo(env),
    kdf: KDF,
    cliTarget: { bun: process.execPath, script: join(ROOT, "src/cli/main.ts") },
  });
  const entry: (typeof open)[number] = { backend };
  open.push(entry);
  entry.close = (await backend.shell.startIpc()).close;
  await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD, lockAfter: null });
  await backend.lockVault();
  const files = async (dir: string) => (await readdir(dir).catch(() => [])).sort();
  const opened = openedIn(env);
  return { env, backend, files, opened };
}

describe("SSO sessions in the vault (fixture mode)", () => {
  test("move in with the CLI's sign-in, hand out credentials, write the cache copy, sign in again, move out", async () => {
    const { env, backend, files, opened } = await setup();
    const original = await readFile(env.AWS_CONFIG_FILE, "utf8");
    expect(await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD })).toEqual({ ok: true });
    // Signed in the old way: the stub writes its token file, and the console fills the credential cache.
    expect(await backend.ssoLogin({ session: "acme" })).toEqual({ ok: true });
    expect(await backend.openConsole({ profile: "staging-dev" })).toMatchObject({ ok: true });
    expect(await files(env.MINTKEEP_SSO_CACHE_DIR)).toHaveLength(1);
    expect(await files(env.MINTKEEP_CLI_CACHE_DIR)).toHaveLength(1);

    const moved = await backend.moveSsoToVault({ session: "acme", deleteCliCache: true });
    expect(moved).toEqual({ ok: true, profiles: ["expired-sso", "prod-admin", "prod-readonly", "staging-dev"], roles: [], signedIn: true });
    expect(await files(env.MINTKEEP_SSO_CACHE_DIR)).toEqual([]);
    expect(await files(env.MINTKEEP_CLI_CACHE_DIR)).toEqual([]);
    let s = await backend.getState();
    expect(s.ssoSessions.find((x) => x.name === "acme")).toMatchObject({ vault: true, login: { status: "signed-in" } });
    expect(s.profiles.find((p) => p.name === "prod-admin")).toMatchObject({ kind: "sso", vault: true });

    const r = await runTool(s.cliTool.path, ["credential-process", "--profile", "prod-admin"]);
    expect(r.stderr).toBe("");
    expect(JSON.parse(r.stdout)).toMatchObject({ Version: 1, SessionToken: "fixture-sso-session-111111111111-AdministratorAccess" });
    expect(await backend.openConsole({ profile: "prod-readonly" })).toMatchObject({ ok: true });
    expect(await files(env.MINTKEEP_CLI_CACHE_DIR)).toEqual([]);
    expect(await files(env.MINTKEEP_SSO_CACHE_DIR)).toEqual([]);
    expect((await backend.getState()).sessions.map((x) => x.profile)).toEqual(expect.arrayContaining(["prod-admin", "prod-readonly"]));

    // Escape hatch: the access token for tools that read the AWS CLI's cache. Never the refresh token.
    expect(await backend.setSsoWriteCache({ session: "acme", on: true })).toEqual({ ok: true });
    const [copy] = await files(env.MINTKEEP_SSO_CACHE_DIR);
    const written = JSON.parse(await readFile(join(env.MINTKEEP_SSO_CACHE_DIR, copy!), "utf8"));
    expect(Object.keys(written).sort()).toEqual(["accessToken", "expiresAt", "region", "startUrl"]);
    expect(await backend.setSsoWriteCache({ session: "acme", on: false })).toEqual({ ok: true });
    expect(await files(env.MINTKEEP_SSO_CACHE_DIR)).toEqual([]);

    // Locked by hand: the sign-in is gone from memory. Signing in again uses MintKeep's own browser sign-in.
    await backend.lockVault();
    s = await backend.getState();
    expect(s.ssoSessions.find((x) => x.name === "acme")?.login.status).toBe("signed-out");
    const login = backend.ssoLogin({ session: "acme" });
    for (let i = 0; i < 100 && !(await backend.getState()).prompts.some((p) => p.kind === "unlock"); i++) await Bun.sleep(10);
    expect(await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD })).toEqual({ ok: true });
    expect(await login).toEqual({ ok: true });
    expect(await opened()).toContain("https://device.sso.fixture.example/?user_code=FIXT-URE1");
    expect((await backend.getState()).ssoSessions.find((x) => x.name === "acme")?.login).toEqual({ status: "signed-in" });
    expect(await files(env.MINTKEEP_SSO_CACHE_DIR)).toEqual([]);

    expect(await backend.moveSsoOutOfVault({ session: "acme" })).toEqual({ ok: true });
    expect(await readFile(env.AWS_CONFIG_FILE, "utf8")).toBe(original);
    expect((await backend.getState()).profiles.find((p) => p.name === "prod-admin")).toMatchObject({ kind: "sso", vault: false });
  });

  test("moving needs the vault; without the sign-in to take, the session is signed out", async () => {
    const { backend } = await setup();
    const asked = backend.moveSsoToVault({ session: "acme", deleteCliCache: true });
    for (let i = 0; i < 100 && !(await backend.getState()).prompts.some((p) => p.kind === "unlock"); i++) await Bun.sleep(10);
    await backend.cancelPrompt({ id: (await backend.getState()).prompts[0]!.id });
    expect(await asked).toMatchObject({ ok: false, code: "locked" });
    await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD });
    expect(await backend.moveSsoToVault({ session: "acme", deleteCliCache: false })).toMatchObject({ ok: true, signedIn: false });
    expect(await backend.startSession({ profile: "prod-admin" })).toMatchObject({ ok: false, message: expect.stringContaining("Sign in") });
    expect(await backend.moveSsoToVault({ session: "nope", deleteCliCache: true })).toMatchObject({ ok: false, code: "not_found" });
  });
});
