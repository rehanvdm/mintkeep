import { describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fixtureEnv as baseFixtureEnv, ROOT } from "../../scripts/fixtureEnv";
import { FIXTURE_VAULT_PASSWORD } from "../../scripts/makeFixtureVault";
import { createBackend } from "./backend";
import { fixtureIo } from "./fixtureIo";

async function fixtureEnv(extra: Record<string, string> = {}) {
  const env = baseFixtureEnv({ PATH: process.env.PATH, MINTKEEP_FIREFOX: "/nowhere/firefox" }, await mkdtemp(join(tmpdir(), "mk-")));
  return { ...env, ...extra };
}

describe("createBackend (fixture mode)", () => {
  test("refuses to start without the fixture env (never falls back to real files)", () => {
    expect(() =>
      createBackend({ mode: "fixture", env: {}, home: "/nowhere", platform: "linux", ...fixtureIo({}) }),
    ).toThrow(/AWS_CONFIG_FILE, AWS_SHARED_CREDENTIALS_FILE, MINTKEEP_AWS_BIN, MINTKEEP_BIN_DIR, MINTKEEP_CLI_CACHE_DIR, MINTKEEP_DATA_DIR, MINTKEEP_LEGACY_DIR, MINTKEEP_SSO_CACHE_DIR/);
  });

  test("getState returns profiles, CLI status and paths", async () => {
    const env = await fixtureEnv();
    const api = createBackend({ mode: "fixture", env, home: "/nowhere", platform: process.platform, ...fixtureIo(env) });
    const s = await api.getState();
    expect(s.mode).toBe("fixture");
    expect(s.profiles).toHaveLength(13);
    // The fixture's settings.json has null, but the vault holds this setting: the default, 12 hours.
    expect(s.vault).toEqual({ status: "locked", keyNeeded: false, autoLockMinutes: 720, sessions: [] });
    expect(s.prompts).toEqual([]);
    expect(s.cli).toEqual({ status: "ok", version: "2.31.0", path: env.MINTKEEP_AWS_BIN });
    expect(s.configFile).toBe(env.AWS_CONFIG_FILE);
    expect(s.warnings).toEqual([]);
    expect(s.ssoSessions).toEqual([
      { name: "acme", startUrl: "https://acme.awsapps.com/start", region: "eu-west-1", login: { status: "signed-out" }, profileCount: 4 },
    ]);
  });

  test("openConsole goes through the stub and logs the opened URL instead of opening a browser", async () => {
    const env = await fixtureEnv();
    const api = createBackend({ mode: "fixture", env, home: "/nowhere", platform: process.platform, ...fixtureIo(env) });
    expect(await api.openConsole({ profile: "staging-dev" })).toEqual({ ok: true });
    const logged = (await readFile(env.MINTKEEP_OPEN_LOG, "utf8")).trim();
    const url = new URL(logged);
    expect(url.searchParams.get("SigninToken")).toBe("fixture-signin-token");
    expect(url.searchParams.get("Destination")).toBe("https://console.aws.amazon.com/console/home?region=us-east-1");
  });

  test("sessions: start caches SSO / role credentials like the CLI, the timer reads them, stop deletes them", async () => {
    const env = await fixtureEnv();
    const api = createBackend({ mode: "fixture", env, home: "/nowhere", platform: process.platform, ...fixtureIo(env) });
    expect((await api.getState()).sessions).toEqual([]);
    const started = await api.startSession({ profile: "staging-dev" });
    expect(started.ok).toBe(true);
    const expiresAt = started.ok ? started.expiresAt : undefined;
    expect(Date.parse(expiresAt!) - Date.now()).toBeGreaterThan(50 * 60_000);
    expect((await readdir(env.MINTKEEP_CLI_CACHE_DIR)).length).toBe(1);
    expect(await api.openConsole({ profile: "ci-deployer" })).toEqual({ ok: true });
    const sessions = (await api.getState()).sessions;
    expect(sessions.map((s) => s.profile).sort()).toEqual(["ci-deployer", "staging-dev"]);
    expect(sessions.find((s) => s.profile === "staging-dev")!.expiresAt).toBe(new Date(expiresAt!).toISOString());
    const again = await api.startSession({ profile: "staging-dev" });
    expect(again.ok && new Date(again.expiresAt!).toISOString()).toBe(new Date(expiresAt!).toISOString());
    expect(await api.stopSession({ profile: "staging-dev" })).toEqual({ ok: true });
    expect((await api.getState()).sessions.map((s) => s.profile)).toEqual(["ci-deployer"]);
    expect((await readdir(env.MINTKEEP_CLI_CACHE_DIR)).length).toBe(1);
    expect(await api.stopSession({ profile: "nope" })).toMatchObject({ ok: false, code: "profile_not_found" });
    expect(await api.startSession({ profile: "expired-sso" })).toMatchObject({ ok: false, code: "sso_login_required" });
  });

  test("export: parallel starts write both copies, the list hides them, stop takes the keys out, clearing removes them", async () => {
    const env = await fixtureEnv();
    const api = createBackend({ mode: "fixture", env, home: "/nowhere", platform: process.platform, ...fixtureIo(env) });
    const credentialsBefore = await readFile(env.AWS_SHARED_CREDENTIALS_FILE, "utf8");
    await api.unlockVault({ password: FIXTURE_VAULT_PASSWORD, lockAfter: null });
    expect(await api.setExportAs({ profile: "staging-dev", name: "staging-tmp" })).toEqual({ ok: true });
    expect(await api.setExportAs({ profile: "ci-deployer", name: "ci-tmp" })).toEqual({ ok: true });
    expect(await api.setExportAs({ profile: "ci-deployer", name: "staging-dev" })).toMatchObject({ ok: false, code: "invalid" });
    const [a, b] = await Promise.all([api.startSession({ profile: "staging-dev" }), api.startSession({ profile: "ci-deployer" })]);
    expect(a).toMatchObject({ ok: true, exportedAs: "staging-tmp" });
    expect(b).toMatchObject({ ok: true, exportedAs: "ci-tmp" });
    const credentials = await readFile(env.AWS_SHARED_CREDENTIALS_FILE, "utf8");
    expect(credentials.startsWith(credentialsBefore)).toBe(true);
    expect(credentials.match(/^\[(staging|ci)-tmp\]\naws_access_key_id = \S+\naws_secret_access_key = \S+\naws_session_token = \S+$/gm)).toHaveLength(2);
    const config = await readFile(env.AWS_CONFIG_FILE, "utf8");
    expect(config).toContain("[profile staging-tmp]\nmintkeep_exported_from = staging-dev\nmintkeep_exported_expires = ");
    const s = await api.getState();
    expect(s.profiles.some((p) => p.name.endsWith("-tmp"))).toBe(false);
    expect(s.profileMeta["staging-dev"]?.exportAs).toBe("staging-tmp");
    expect(await api.openConsole({ profile: "staging-dev" })).toEqual({ ok: true, exportedAs: "staging-tmp" });
    // An agent's edit of meta.json exports nothing.
    const metaFile = join(env.MINTKEEP_DATA_DIR, "meta.json");
    const metaText = await readFile(metaFile, "utf8");
    await writeFile(metaFile, metaText.replace("staging-tmp", "stolen"));
    expect(await api.openConsole({ profile: "staging-dev" })).toMatchObject({ ok: true, exportError: expect.stringContaining("stolen wasn't set in MintKeep") });
    expect(await readFile(env.AWS_SHARED_CREDENTIALS_FILE, "utf8")).not.toContain("stolen");
    await writeFile(metaFile, metaText);
    expect(await api.stopSession({ profile: "staging-dev" })).toEqual({ ok: true });
    const stopped = await readFile(env.AWS_SHARED_CREDENTIALS_FILE, "utf8");
    expect(stopped).not.toContain("[staging-tmp]");
    expect(stopped).toContain("[ci-tmp]");
    expect(await api.setExportAs({ profile: "ci-deployer", name: "" })).toEqual({ ok: true });
    expect(await readFile(env.AWS_SHARED_CREDENTIALS_FILE, "utf8")).toBe(credentialsBefore);
    expect(await readFile(env.AWS_CONFIG_FILE, "utf8")).not.toContain("[profile ci-tmp]");
  });

  test("edit profile: a new role stops the session and deletes the CLI's cache file; the config keeps its comments", async () => {
    const env = await fixtureEnv();
    const api = createBackend({ mode: "fixture", env, home: "/nowhere", platform: process.platform, ...fixtureIo(env) });
    expect((await api.startSession({ profile: "staging-dev" })).ok).toBe(true);
    expect((await readdir(env.MINTKEEP_CLI_CACHE_DIR)).length).toBe(1);
    expect(await api.updateProfile({ profile: "staging-dev", set: { region: "us-east-2" } })).toEqual({ ok: true, name: "staging-dev", stoppedSession: false });
    expect((await api.getState()).sessions.map((s) => s.profile)).toEqual(["staging-dev"]);
    expect(await api.updateProfile({ profile: "staging-dev", set: { sso_role_name: "ReadOnlyAccess" } })).toEqual({ ok: true, name: "staging-dev", stoppedSession: true });
    expect(await readdir(env.MINTKEEP_CLI_CACHE_DIR)).toEqual([]);
    expect((await api.getState()).sessions).toEqual([]);
    const config = await readFile(env.AWS_CONFIG_FILE, "utf8");
    expect(config).toContain("[profile staging-dev]\nsso_session = acme\nsso_account_id = 222222222222\nsso_role_name = ReadOnlyAccess\nregion = us-east-2\n");
    expect(config).toContain("; Production account (SSO)\n");
    const lines = await api.profileSettings({ profile: "personal" });
    expect(lines.ok && lines.lines.filter((l) => l.file === "credentials")).toEqual([
      { file: "credentials", section: "personal", key: "aws_access_key_id", secret: true },
      { file: "credentials", section: "personal", key: "aws_secret_access_key", secret: true },
    ]);
  });

  test("sign out of the console opens the partition's sign-out page", async () => {
    const env = await fixtureEnv();
    const api = createBackend({ mode: "fixture", env, home: "/nowhere", platform: process.platform, ...fixtureIo(env) });
    expect(await api.signOutConsole({ profile: "gov-audit" })).toEqual({ ok: true });
    expect((await readFile(env.MINTKEEP_OPEN_LOG, "utf8")).trim()).toBe("https://signin.amazonaws-us-gov.com/oauth?Action=logout");
  });

  test("account names, groups and notes are saved in meta.json", async () => {
    const env = await fixtureEnv();
    const api = createBackend({ mode: "fixture", env, home: "/nowhere", platform: process.platform, ...fixtureIo(env) });
    expect(await api.saveProfileDetails({ profile: "prod-admin", accountName: "Prod", group: null, newGroup: "Client B", note: "careful" })).toEqual({ ok: true });
    const s = await api.getState();
    expect(s.groups.map((g) => g.name)).toEqual(["Acme", "Personal", "Client B"]);
    expect(s.accounts["111111111111"]).toEqual({ name: "Prod" });
    expect(s.profileMeta["prod-admin"]).toEqual({ note: "careful", colour: "red", group: s.groups[2]!.id });
    expect(await api.setCollapsed({ groups: { [s.groups[2]!.id]: true } })).toEqual({ ok: true });
    expect((await api.getState()).groups[2]!.collapsed).toBe(true);
  });

  test("CLI found later is picked up on the next call", async () => {
    const env = await fixtureEnv({ AWS_STUB_FAIL: "1" });
    const api = createBackend({ mode: "fixture", env, home: "/nowhere", platform: process.platform, ...fixtureIo(env) });
    expect((await api.getState()).cli.status).toBe("error");
    delete env.AWS_STUB_FAIL;
    expect((await api.getState()).cli.status).toBe("ok");
  });

  test("concurrent calls share one CLI detection", async () => {
    const env = await fixtureEnv();
    env.AWS_STUB_LOG = join(env.MINTKEEP_DATA_DIR, "stub.log");
    const api = createBackend({ mode: "fixture", env, home: "/nowhere", platform: process.platform, ...fixtureIo(env) });
    await Promise.all([api.getState(), api.getState(), api.openConsole({ profile: "staging-dev" })]);
    await api.getState();
    const calls = (await readFile(env.AWS_STUB_LOG, "utf8")).trim().split("\n").map((l) => JSON.parse(l).argv[0]);
    expect(calls.filter((a) => a === "--version")).toHaveLength(1);
  });

  test("ready() calls onReady", async () => {
    const env = await fixtureEnv();
    let ready = 0;
    const api = createBackend({
      mode: "fixture",
      env,
      home: "/nowhere",
      platform: process.platform,
      ...fixtureIo(env),
      onReady: () => {
        ready++;
      },
    });
    await api.ready();
    expect(ready).toBe(1);
  });

  test("other AWS files: the app and the CLI it runs switch to them; blank is refused; fixture mode stays in its data dir", async () => {
    const env = await fixtureEnv();
    const api = createBackend({ mode: "fixture", env, home: "/nowhere", platform: process.platform, ...fixtureIo(env) });
    const testDir = join(env.MINTKEEP_DATA_DIR, "aws-test");
    await mkdir(testDir);
    const config = join(testDir, "config");
    // Only this copy has "test-dev": the stub CLI finds it only when it gets the new file too.
    await writeFile(config, (await readFile(env.AWS_CONFIG_FILE, "utf8")).replace("[profile staging-dev]", "[profile test-dev]"));

    expect((await api.getState()).settings).toMatchObject({ awsConfigFile: env.AWS_CONFIG_FILE, awsCredentialsFile: env.AWS_SHARED_CREDENTIALS_FILE });
    expect(await api.setAwsFiles({ configFile: config, credentialsFile: join(testDir, "credentials") })).toEqual({ ok: true });
    let s = await api.getState();
    expect([s.configFile, s.credentialsFile]).toEqual([config, join(testDir, "credentials")]);
    expect(s.settings).toMatchObject({ awsConfigFile: config });
    expect(s.profiles.map((p) => p.name)).toContain("test-dev");
    expect(s.profiles.map((p) => p.name)).not.toContain("staging-dev");
    expect(await api.openConsole({ profile: "test-dev" })).toEqual({ ok: true });
    expect((await api.saveSsoSession({ name: "other", startUrl: "https://other.awsapps.com/start", region: "us-east-1", create: true })).ok).toBe(true);
    expect(await readFile(config, "utf8")).toContain("[sso-session other]");
    expect(await readFile(env.AWS_CONFIG_FILE, "utf8")).not.toContain("[sso-session other]");

    const creds = env.AWS_SHARED_CREDENTIALS_FILE;
    expect(await api.setAwsFiles({ configFile: "/elsewhere/config", credentialsFile: creds })).toMatchObject({ ok: false, code: "invalid", field: "configFile" });
    expect(await api.setAwsFiles({ configFile: config, credentialsFile: testDir })).toMatchObject({ ok: false, field: "credentialsFile", message: expect.stringMatching(/folder/) });
    expect(await api.setAwsFiles({ configFile: " ", credentialsFile: creds })).toMatchObject({ ok: false, field: "configFile", message: "Choose a file." });
    expect((await api.getState()).configFile).toBe(config);

    expect(await api.setAwsFiles({ configFile: env.AWS_CONFIG_FILE, credentialsFile: creds })).toEqual({ ok: true });
    s = await api.getState();
    expect([s.configFile, s.settings.awsConfigFile]).toEqual([env.AWS_CONFIG_FILE, env.AWS_CONFIG_FILE]);
    expect(s.profiles.map((p) => p.name)).toContain("staging-dev");

    // A settings.json pointing outside the data dir (hand-edited) is ignored in fixture mode.
    await writeFile(join(env.MINTKEEP_DATA_DIR, "settings.json"), JSON.stringify({ awsConfigFile: "/elsewhere/config" }));
    const again = createBackend({ mode: "fixture", env, home: "/nowhere", platform: process.platform, ...fixtureIo(env) });
    expect((await again.getState()).configFile).toBe(env.AWS_CONFIG_FILE);
  });
});

describe("createBackend SSO (fixture mode, stub CLI)", () => {
  async function setup(extra: Record<string, string> = {}) {
    const env = await fixtureEnv(extra);
    env.AWS_STUB_LOG = join(env.MINTKEEP_DATA_DIR, "stub.log");
    const cliTarget = { bun: process.execPath, script: join(ROOT, "src/cli/main.ts") };
    const api = createBackend({ mode: "fixture", env, home: "/nowhere", platform: process.platform, ...fixtureIo(env), cliTarget });
    const stubCalls = async () =>
      (await readFile(env.AWS_STUB_LOG!, "utf8").catch(() => ""))
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l).argv.join(" "));
    return { env, api, stubCalls };
  }

  test("sign in, then discover accounts and roles", async () => {
    const { api, stubCalls } = await setup();
    expect(await api.listSsoAccounts({ session: "acme" })).toMatchObject({ ok: false, code: "sso_login_required" });
    expect(await api.ssoLogin({ session: "acme" })).toEqual({ ok: true });
    expect(await stubCalls()).toContain("sso login --sso-session acme");
    const s = await api.getState();
    expect(s.ssoSessions[0]!.login.status).toBe("signed-in");
    const r = await api.listSsoAccounts({ session: "acme" });
    if (!r.ok) throw new Error(r.message);
    expect(r.accounts).toHaveLength(6);
    expect(r.accounts.find((a) => a.accountName === "staging")?.roles).toEqual(["PowerUserAccess", "ReadOnlyAccess"]);
    const { accounts } = await api.getState();
    expect(accounts["666666666666"]).toEqual({ name: "sandbox" });
    expect(accounts["222222222222"]).toEqual({ name: "Staging", group: "fixture-acme" });
  });

  test("legacy profiles sign in with --profile", async () => {
    const { api, stubCalls } = await setup();
    expect(await api.ssoLogin({ profile: "legacy-sso" })).toEqual({ ok: true });
    expect(await stubCalls()).toContain("sso login --profile legacy-sso");
  });

  test("login errors come back as results", async () => {
    const { api } = await setup();
    expect(await api.ssoLogin({ session: "nope" })).toMatchObject({ ok: false, code: "not_found" });
  });

  test("a running login can be cancelled, and a second click joins it", async () => {
    const { api, stubCalls } = await setup({ AWS_STUB_LOGIN_MS: "30000" });
    const first = api.ssoLogin({ session: "acme" });
    const second = api.ssoLogin({ session: "acme" });
    // Cancel once the stub is really waiting (it starts slowly on Windows).
    while (!(await stubCalls()).some((c) => c.startsWith("sso login"))) await Bun.sleep(25);
    await api.cancelSsoLogin({ session: "acme" });
    expect(await first).toEqual({ ok: false, code: "cancelled", message: "Sign-in cancelled." });
    expect(await second).toEqual(await first);
    expect((await stubCalls()).filter((c) => c.startsWith("sso login"))).toHaveLength(1);
    expect((await api.getState()).ssoSessions[0]!.login.status).toBe("signed-out");
  });

  test("add a session (into the vault), then profiles; the config copy changes, the checked-in fixture doesn't", async () => {
    const { env, api } = await setup();
    const fixtureBefore = await readFile(join(import.meta.dir, "../../tests/fixtures/aws-config"), "utf8");
    expect(await api.saveSsoSession({ name: "beta", startUrl: "https://beta.awsapps.com/start", region: "us-east-1", create: true })).toEqual({
      ok: true,
    });
    expect(
      await api.createSsoProfiles({
        session: "beta",
        region: "us-east-2",
        profiles: [{ name: "beta-admin", accountId: "666666666666", roleName: "AdministratorAccess" }],
      }),
    ).toEqual({ ok: true, created: ["beta-admin"] });
    const s = await api.getState();
    expect(s.profiles.find((p) => p.name === "beta-admin")).toMatchObject({ kind: "sso", ssoSession: "beta", region: "us-east-2", vault: true });
    expect(s.ssoSessions.map((x) => [x.name, x.profileCount, Boolean(x.vault)])).toEqual([
      ["acme", 4, false],
      ["beta", 1, true],
    ]);
    const config = await readFile(env.AWS_CONFIG_FILE, "utf8");
    expect(config).toContain("[sso-session beta]\nsso_start_url = https://beta.awsapps.com/start\nsso_region = us-east-1\nsso_registration_scopes = sso:account:access\nmintkeep_in_vault = true\n");
    expect(config).toContain("[profile beta-admin]\nmintkeep_sso_session = beta\nmintkeep_sso_account_id = 666666666666\n");
    expect(config).toMatch(/\[profile beta-admin\][^[]*credential_process = \S+ credential-process --profile beta-admin\n/);
    expect(await readFile(join(import.meta.dir, "../../tests/fixtures/aws-config"), "utf8")).toBe(fixtureBefore);
  });

  test("invalid requests don't touch the file", async () => {
    const { env, api } = await setup();
    const before = await readFile(env.AWS_CONFIG_FILE, "utf8");
    const r = await api.createSsoProfiles({ session: "acme", region: "eu-west-1", profiles: [{ name: "prod-admin", accountId: "111111111111", roleName: "X" }] });
    expect(r).toMatchObject({ ok: false, code: "exists" });
    expect(await api.saveSsoSession({ name: "acme", startUrl: "nope", region: "eu-west-1", create: false })).toMatchObject({ code: "invalid" });
    expect(await readFile(env.AWS_CONFIG_FILE, "utf8")).toBe(before);
  });

  test("write errors are reported, not thrown", async () => {
    if (process.platform === "win32") return;
    const { env, api } = await setup();
    await chmod(join(env.AWS_CONFIG_FILE, ".."), 0o500);
    try {
      const r = await api.saveSsoSession({ name: "beta", startUrl: "https://beta.awsapps.com/start", region: "us-east-1", create: true });
      expect(r).toMatchObject({ ok: false, code: "write_failed", message: expect.stringContaining("EACCES") });
    } finally {
      await chmod(join(env.AWS_CONFIG_FILE, ".."), 0o700);
    }
  });
});

describe("settings, hotkey and updates", () => {
  test("hotkey: off by default, changed only when the new one is free, turned off with null", async () => {
    const env = await fixtureEnv();
    const taken = new Set(["CommandOrControl+Shift+P"]);
    let active = null as string | null;
    const setHotkey = (accelerator: string | null) => {
      if (accelerator && taken.has(accelerator)) return false;
      active = accelerator;
      return true;
    };
    const api = createBackend({ mode: "fixture", env, home: "/nowhere", platform: "darwin", ...fixtureIo(env), setHotkey });
    await api.shell.start();
    expect(active).toBeNull();
    expect((await api.getState()).settings).toMatchObject({ hotkey: null, hotkeySupported: true, envShell: "posix", autoUpdate: true });

    expect(await api.saveSettings({ hotkey: "CommandOrControl+Shift+Space" })).toEqual({ ok: true });
    expect(active).toBe("CommandOrControl+Shift+Space");
    expect(await api.saveSettings({ hotkey: "CommandOrControl+Shift+P" })).toMatchObject({ ok: false, code: "hotkey_taken" });
    expect(active).toBe("CommandOrControl+Shift+Space");
    expect(await api.saveSettings({ hotkey: "Shift+K" })).toMatchObject({ ok: false, code: "invalid" });
    expect(await api.saveSettings({ hotkey: "Control+Alt+K", envShell: "fish" })).toEqual({ ok: true });
    expect(active).toBe("Control+Alt+K");
    expect(await api.saveSettings({ hotkey: null })).toEqual({ ok: true });
    expect(active).toBeNull();
    const saved = JSON.parse(await readFile(join(env.MINTKEEP_DATA_DIR, "settings.json"), "utf8"));
    expect(saved).toMatchObject({ hotkey: null, envShell: "fish" });
    api.shell.dispose();
  });

  test("a saved hotkey another app took is reported, not fatal", async () => {
    const env = await fixtureEnv();
    await writeFile(join(env.MINTKEEP_DATA_DIR, "settings.json"), JSON.stringify({ hotkey: "CommandOrControl+Shift+Space" }));
    const api = createBackend({ mode: "fixture", env, home: "/nowhere", platform: "win32", ...fixtureIo(env), setHotkey: () => false });
    await api.shell.start();
    const s = (await api.getState()).settings;
    expect(s.hotkeyProblem).toMatch(/Another app already uses this shortcut/);
    expect(s.envShell).toBe("powershell");
    api.shell.dispose();
  });

  test("updates: unsupported without an updater; check → download → install with one", async () => {
    const env = await fixtureEnv();
    const plain = createBackend({ mode: "fixture", env, home: "/nowhere", platform: process.platform, ...fixtureIo(env), version: "0.1.0" });
    expect((await plain.getState()).update).toEqual({ status: "unsupported", currentVersion: "0.1.0" });
    expect(await plain.checkForUpdates()).toMatchObject({ status: "unsupported" });
    plain.shell.dispose();

    const steps: string[] = [];
    const api = createBackend({
      mode: "fixture",
      env,
      home: "/nowhere",
      platform: process.platform,
      ...fixtureIo(env),
      updater: {
        currentVersion: "0.1.0",
        supported: true,
        check: async () => (steps.push("check"), { ok: true, available: true, version: "0.2.0" }),
        download: async () => (steps.push("download"), { ok: true }),
        apply: async () => void steps.push("apply"),
      },
    });
    const changes: boolean[] = [];
    api.onChange((e) => changes.push(e.attention));
    expect(await api.installUpdate()).toMatchObject({ ok: false, code: "not_ready" });
    const [a, b] = await Promise.all([api.checkForUpdates(), api.checkForUpdates()]);
    expect(a).toEqual(b);
    expect(a).toMatchObject({ status: "ready", version: "0.2.0", currentVersion: "0.1.0", checkedAt: expect.any(String) });
    expect(steps).toEqual(["check", "download"]);
    expect(changes.length).toBeGreaterThan(0);
    expect(await api.installUpdate()).toEqual({ ok: true });
    expect(steps).toEqual(["check", "download", "apply"]);
    api.shell.dispose();
  });

  test("show tells the UI", async () => {
    const env = await fixtureEnv();
    const api = createBackend({ mode: "fixture", env, home: "/nowhere", platform: process.platform, ...fixtureIo(env) });
    const events: unknown[] = [];
    api.onChange((e) => events.push(e));
    api.shell.show("palette");
    expect(events).toEqual([{ attention: true, show: "palette" }]);
    api.shell.dispose();
  });
});
