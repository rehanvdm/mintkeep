import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fixtureEnv as baseFixtureEnv, ROOT } from "../../scripts/fixtureEnv";
import { FIXTURE_VAULT_KEY, FIXTURE_VAULT_PASSWORD } from "../../scripts/makeFixtureVault";
import { credentialProcessCommand } from "./awsConfig/profiles";
import { openedIn, promptWaiter, runTool } from "./backendTestKit";
import { createBackend, type Backend, type BackendOptions } from "./backend";
import { FIXTURE_KEY_STORE, fixtureIo } from "./fixtureIo";

const KDF = { name: "scrypt" as const, N: 2 ** 10, r: 8, p: 1 };
const NEW_VAULT_KEY = `mintkeep_00000009_${"9a".repeat(32)}`;
const KEYS = { accessKeyId: "AKIAFIXTUREFAKE00005", secretAccessKey: "fixture-fake-secret-value-0005" };
const open: { backend: Backend; close?: () => Promise<void> }[] = [];

afterEach(async () => {
  for (const o of open.splice(0)) {
    o.backend.shell.dispose();
    await o.close?.();
  }
});

async function setup({
  ipc = false,
  now,
  legacy = false,
  imports = false,
  lockAfter = null,
  MINTKEEP_FIXTURE_NO_VAULT_KEY,
  promptAlert,
}: {
  ipc?: boolean;
  now?: () => number;
  legacy?: boolean;
  imports?: boolean;
  lockAfter?: number | null;
  MINTKEEP_FIXTURE_NO_VAULT_KEY?: "1";
  promptAlert?: BackendOptions["promptAlert"];
} = {}) {
  const base = {
    PATH: process.env.PATH,
    MINTKEEP_FIREFOX: "/nowhere/firefox",
    ...(legacy ? { MINTKEEP_FIXTURE_LEGACY: "1" } : {}),
    ...(imports ? { MINTKEEP_FIXTURE_IMPORTS: "1" } : {}),
    ...(MINTKEEP_FIXTURE_NO_VAULT_KEY ? { MINTKEEP_FIXTURE_NO_VAULT_KEY } : {}),
  };
  const env = baseFixtureEnv(base, await mkdtemp(join(tmpdir(), "mk-")));
  const backend = createBackend({
    mode: "fixture",
    env,
    home: "/nowhere",
    platform: process.platform,
    ...fixtureIo(env),
    kdf: KDF,
    now,
    promptAlert,
    cliTarget: { bun: process.execPath, script: join(ROOT, "src/cli/main.ts") },
  });
  const entry: (typeof open)[number] = { backend };
  open.push(entry);
  if (ipc) entry.close = (await backend.shell.startIpc()).close;
  await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD, lockAfter });
  await backend.lockVault();
  const prompt = promptWaiter(backend);
  const opened = openedIn(env);
  return { env, backend, prompt, opened };
}

describe("vault (fixture mode)", () => {
  test("unlock with the fixture password; lock forgets sessions", async () => {
    const { backend } = await setup();
    expect(await backend.unlockVault({ password: "nope-nope" })).toMatchObject({ ok: false, code: "wrong_password" });
    expect(await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD })).toEqual({ ok: true });
    expect((await backend.getState()).vault.status).toBe("unlocked");
    await backend.lockVault();
    expect((await backend.getState()).vault).toEqual({ status: "locked", keyNeeded: false, autoLockMinutes: null, sessions: [] });
  });

  test("auto-lock a fixed time after unlocking, even while in use; the setting persists", async () => {
    let t = 1_000_000;
    const { backend, env } = await setup({ now: () => t });
    expect(await backend.setAutoLock({ minutes: -1 })).toMatchObject({ ok: false });
    await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD });
    expect(await backend.setAutoLock({ minutes: 15 })).toEqual({ ok: true });
    const again = createBackend({ mode: "fixture", env, home: "/nowhere", platform: process.platform, ...fixtureIo(env), kdf: KDF });
    open.push({ backend: again });
    await again.unlockVault({ password: FIXTURE_VAULT_PASSWORD });
    expect((await again.getState()).vault).toMatchObject({ status: "unlocked", autoLockMinutes: 15 });
    t += 14 * 60_000;
    await backend.shell.checkAutoLock();
    expect((await backend.getState()).vault.status).toBe("unlocked");
    // Using the vault doesn't move the end.
    await backend.checkAccessKeys({ ...KEYS, accessKeyId: "AKIAFIXTURENOMFA0005" });
    expect(await backend.saveAccessKeys({ ...KEYS, accessKeyId: "AKIAFIXTURENOMFA0005", name: "no-mfa", region: "us-east-1" })).toMatchObject({ ok: true });
    expect(await backend.copyEnvVars({ profile: "no-mfa", shell: "fish" })).toMatchObject({ ok: true });
    const changes: boolean[] = [];
    backend.onChange((e) => changes.push(e.attention));
    t += 60_000;
    await backend.shell.checkAutoLock();
    expect((await backend.getState()).vault).toMatchObject({ status: "locked", keyNeeded: false, autoLockMinutes: 15 });
    expect(changes).toEqual([false]);
  });

  test("a new vault locks 12 hours after it was opened", async () => {
    let t = 1_000_000;
    const { backend } = await setup({ now: () => t });
    await backend.resetVault();
    expect(await backend.createVault({ password: "a long password", vaultKey: NEW_VAULT_KEY })).toEqual({ ok: true });
    t += 12 * 3600_000 - 1;
    await backend.shell.checkAutoLock();
    expect((await backend.getState()).vault).toMatchObject({ status: "unlocked", autoLockMinutes: 720 });
    t += 1;
    await backend.shell.checkAutoLock();
    expect((await backend.getState()).vault.status).toBe("locked");
  });

  test("create a vault when there is none", async () => {
    const { backend, env } = await setup();
    await Bun.file(join(env.MINTKEEP_DATA_DIR, "vault.json")).delete();
    expect((await backend.getState()).vault.status).toBe("none");
    expect(await backend.createVault({ password: "abc", vaultKey: NEW_VAULT_KEY })).toMatchObject({ code: "weak_password" });
    expect(await backend.createVault({ password: "a long password", vaultKey: NEW_VAULT_KEY })).toEqual({ ok: true });
    expect((await backend.getState()).vault.status).toBe("unlocked");
    expect(JSON.parse(await readFile(join(env.MINTKEEP_DATA_DIR, FIXTURE_KEY_STORE), "utf8"))).toMatchObject({ "00000009": NEW_VAULT_KEY });
  });

  test("the OS vault doesn't have the vault key: unlock asks for it, then remembers it", async () => {
    const { backend, env } = await setup({ MINTKEEP_FIXTURE_NO_VAULT_KEY: "1" });
    expect((await backend.getState()).vault).toMatchObject({ status: "locked", keyNeeded: true });
    expect(await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD })).toMatchObject({ code: "key_needed" });
    expect(await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD, vaultKey: NEW_VAULT_KEY })).toMatchObject({ code: "wrong_vault_key" });
    expect(await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD, vaultKey: FIXTURE_VAULT_KEY })).toEqual({ ok: true });
    expect(JSON.parse(await readFile(join(env.MINTKEEP_DATA_DIR, FIXTURE_KEY_STORE), "utf8"))).toEqual({ "0000f1c7": FIXTURE_VAULT_KEY });
    await backend.lockVault();
    expect((await backend.getState()).vault.keyNeeded).toBe(false);
  });

  test("show access keys: a locked vault asks to unlock first", async () => {
    const { backend, prompt } = await setup();
    const shown = backend.showAccessKeys({ profile: "dev-user" });
    await prompt("unlock");
    expect(await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD })).toEqual({ ok: true });
    expect(await shown).toMatchObject({ ok: true, accessKeyId: expect.stringMatching(/^AKIA/) });
    expect(await backend.showAccessKeys({ profile: "nope" })).toMatchObject({ code: "not_found" });
  });

  test("replace access keys: checked with AWS, then the vault has them", async () => {
    const { backend } = await setup();
    await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD });
    const old = await backend.showAccessKeys({ profile: "dev-user" });
    if (!old.ok) throw new Error(old.message);
    const rotated = { profile: "dev-user", accessKeyId: "AKIAFIXTUREROTATE001", secretAccessKey: "fixture-fake-secret-rotated-01" };
    expect(await backend.replaceAccessKeys({ ...rotated, accessKeyId: "AKIAFIXTUREINVALID05" })).toMatchObject({ code: "invalid_keys" });
    expect(await backend.showAccessKeys({ profile: "dev-user" })).toEqual(old);
    expect(await backend.replaceAccessKeys(rotated)).toEqual({ ok: true, stoppedSession: false });
    expect(await backend.showAccessKeys({ profile: "dev-user" })).toEqual({ ok: true, accessKeyId: rotated.accessKeyId, secretAccessKey: rotated.secretAccessKey });
  });

  test("show vault key, then reset: the vault and its OS vault entry are gone", async () => {
    const { backend, env } = await setup();
    expect(await backend.showVaultKey({ password: "wrong" })).toMatchObject({ code: "wrong_password" });
    expect(await backend.showVaultKey({ password: FIXTURE_VAULT_PASSWORD })).toEqual({ ok: true, vaultKey: FIXTURE_VAULT_KEY });
    expect(await backend.resetVault()).toEqual({ ok: true });
    expect((await backend.getState()).vault).toMatchObject({ status: "none", keyNeeded: false });
    expect(JSON.parse(await readFile(join(env.MINTKEEP_DATA_DIR, FIXTURE_KEY_STORE), "utf8"))).toEqual({});
  });
});

describe("lock after each use", () => {
  test("asks every time: unlock for one use, then locked again; sessions are kept", async () => {
    const { backend, prompt } = await setup({ lockAfter: 0 });
    expect((await backend.getState()).vault).toEqual({ status: "locked", keyNeeded: false, autoLockMinutes: 0, sessions: [] });

    const copying = backend.copyEnvVars({ profile: "dev-user" });
    await prompt("unlock");
    await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD });
    await backend.answerMfa({ id: (await prompt("mfa")).id, code: "123456" });
    expect(await copying).toMatchObject({ ok: true });
    const after = await backend.getState();
    expect(after.vault.status).toBe("locked");
    expect(after.vault.sessions.map((x) => x.profile)).toEqual(["dev-user"]);

    expect(await backend.copyEnvVars({ profile: "dev-user" })).toMatchObject({ ok: true });
    expect((await backend.getState()).prompts).toEqual([]);

    // Console sign-in (GetFederationToken) was fetched with the same unlock: no password asked.
    expect(await backend.openConsole({ profile: "dev-user" })).toEqual({ ok: true });
    expect((await backend.getState()).prompts).toEqual([]);
    expect((await backend.getState()).vault.status).toBe("locked");

    await backend.lockVault();
    expect((await backend.getState()).vault.sessions).toEqual([]);
  });

  test("the password step of a dialog keeps the key for its next call only", async () => {
    const { backend } = await setup({ lockAfter: 0 });
    await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD });
    expect((await backend.getState()).vault.status).toBe("unlocked");
    expect(await backend.saveAccessKeys({ name: "ops", region: "eu-west-1", ...KEYS })).toEqual({ ok: true, name: "ops" });
    await Bun.sleep(0);
    expect((await backend.getState()).vault.status).toBe("locked");
  });

  test("switching from a time to each use locks an open vault", async () => {
    const { backend } = await setup({ lockAfter: 15 });
    await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD });
    expect(await backend.setAutoLock({ minutes: 0 })).toEqual({ ok: true });
    await Bun.sleep(0);
    expect((await backend.getState()).vault).toMatchObject({ status: "locked", autoLockMinutes: 0 });
  });
});

describe("access keys and roles (fixture mode)", () => {
  test("check keys, save them, and the profile works through credential_process", async () => {
    const { backend, env, prompt } = await setup({ ipc: true });
    expect(await backend.checkAccessKeys({ ...KEYS, accessKeyId: "AKIAFIXTUREINVALID05" })).toMatchObject({ ok: false, code: "invalid_keys" });
    expect(await backend.checkAccessKeys({ ...KEYS, secretAccessKey: "x" })).toMatchObject({ ok: false, code: "invalid" });
    expect(await backend.checkAccessKeys(KEYS)).toEqual({
      ok: true,
      identity: { accountId: "777777777777", arn: "arn:aws:iam::777777777777:user/user-00005", userName: "user-00005" },
      mfaDevices: ["arn:aws:iam::777777777777:mfa/user-00005"],
    });

    const saving = backend.saveAccessKeys({ name: "ops", region: "eu-west-1", ...KEYS });
    await backend.cancelPrompt({ id: (await prompt("unlock")).id });
    expect(await saving).toMatchObject({ code: "locked" });
    await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD });
    expect(await backend.saveAccessKeys({ name: "ops", region: "eu-west-1", ...KEYS })).toEqual({ ok: true, name: "ops" });
    expect(await backend.saveAccessKeys({ name: "ops", region: "eu-west-1", ...KEYS })).toMatchObject({ code: "exists" });

    const s = await backend.getState();
    expect(s.cliTool).toEqual({ installed: true, path: join(env.MINTKEEP_BIN_DIR, process.platform === "win32" ? "mintkeep.cmd" : "mintkeep"), onPath: false });
    expect(s.profiles.find((p) => p.name === "ops")).toMatchObject({ kind: "iam-user", vault: true, canOpenConsole: true });
    const config = await readFile(env.AWS_CONFIG_FILE, "utf8");
    expect(config).toContain(`[profile ops]\ncredential_process = ${credentialProcessCommand(s.cliTool.path, "ops")}\nregion = eu-west-1\n`);
    expect(config).not.toContain(KEYS.secretAccessKey);

    // No MFA device → a session without MFA, never the keys.
    const r = await runTool(s.cliTool.path, ["credential-process", "--profile", "ops"]);
    const out = JSON.parse(r.stdout);
    expect(out).toMatchObject({ Version: 1, SessionToken: expect.any(String), Expiration: expect.any(String) });
    expect(out.AccessKeyId).not.toBe(KEYS.accessKeyId);
    expect(r.stdout).not.toContain(KEYS.secretAccessKey);
  });

  test("a role on a vault profile: console sign-in waits for unlock and MFA from another process", async () => {
    const { backend, prompt, opened } = await setup({ ipc: true });
    // stub `aws configure export-credentials --profile dev-admin` → source dev-user → our shim → socket → prompts.
    const consoleOpened = backend.openConsole({ profile: "dev-admin" });
    const unlock = await prompt("unlock");
    expect(unlock).toMatchObject({ profile: "dev-user", requestedBy: "cli" });
    await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD });
    const mfa = await prompt("mfa");
    expect(mfa).toMatchObject({ profile: "dev-user", mfaSerial: "arn:aws:iam::777777777777:mfa/user-00003" });
    expect(await backend.answerMfa({ id: mfa.id, code: "999999" })).toMatchObject({ ok: false, code: "invalid_code" });
    expect(await backend.answerMfa({ id: mfa.id, code: "123456" })).toEqual({ ok: true });
    expect(await consoleOpened).toEqual({ ok: true });
    expect(await opened()).toHaveLength(1);
    expect((await backend.getState()).vault.sessions.map((x) => x.profile)).toEqual(["dev-user"]);

    expect(await backend.openConsole({ profile: "dev-admin" })).toEqual({ ok: true });
    expect((await backend.getState()).prompts).toEqual([]);
  });

  test("prompts from outside the app play a sound and show a count; the app's own and switched-off ones don't", async () => {
    const alerts: string[] = [];
    const { backend, prompt } = await setup({ ipc: true, promptAlert: { sound: () => alerts.push("sound"), badge: (n) => alerts.push(`badge ${n}`) } });
    const cancelled = async (profile: string) => {
      alerts.length = 0;
      const signIn = backend.openConsole({ profile });
      await prompt("unlock");
      await Bun.sleep(10);
      const during = [...alerts];
      await backend.cancelPrompt({ id: (await prompt("unlock")).id });
      await signIn;
      await Bun.sleep(10);
      return { during, after: alerts.at(-1) };
    };

    // dev-user's own sign-in is a click in the app: no sound, no count.
    expect(await cancelled("dev-user")).toEqual({ during: ["badge 0"], after: "badge 0" });
    // dev-admin's source profile is fetched by the AWS CLI: the prompt comes from outside, each time.
    expect(await cancelled("dev-admin")).toEqual({ during: ["sound", "badge 1"], after: "badge 0" });
    expect(await cancelled("dev-admin")).toEqual({ during: ["sound", "badge 1"], after: "badge 0" });
    expect(await backend.saveSettings({ promptSound: false, promptBadge: false })).toEqual({ ok: true });
    expect(await cancelled("dev-admin")).toEqual({ during: ["badge 0"], after: "badge 0" });
  });

  test("cancelling the prompt fails the console sign-in cleanly", async () => {
    const { backend, prompt } = await setup({ ipc: true });
    const consoleOpened = backend.openConsole({ profile: "dev-admin" });
    await backend.cancelPrompt({ id: (await prompt("unlock")).id });
    expect(await consoleOpened).toEqual({ ok: false, code: "cancelled", message: "Cancelled." });
  });

  test("a role over 1 hour on a vault profile: the AWS CLI chains and fails; saved, MintKeep assumes it for 12 hours", async () => {
    const { backend, env, prompt } = await setup({ ipc: true });
    const config = await readFile(env.AWS_CONFIG_FILE, "utf8");
    await writeFile(env.AWS_CONFIG_FILE, config.replace("source_profile = dev-user\n", "source_profile = dev-user\nduration_seconds = 43200\n"));
    await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD });

    // Before: the AWS CLI assumes the role with dev-user's session keys, which AWS caps at 1 hour.
    const before = backend.startSession({ profile: "dev-admin" });
    await backend.answerMfa({ id: (await prompt("mfa")).id, code: "123456" });
    expect(await before).toMatchObject({ ok: false, message: expect.stringContaining('click "Move to vault" on its row') });
    expect((await backend.getState()).profiles.find((p) => p.name === "dev-admin")?.plainRole).toBe(true);

    // Saving the profile (nothing else changed) switches it: MintKeep assumes the role itself.
    expect(await backend.updateProfile({ profile: "dev-admin", set: {} })).toMatchObject({ ok: true });
    const s = await backend.getState();
    expect(s.profiles.find((p) => p.name === "dev-admin")).toMatchObject({ kind: "role", appRole: true, sourceProfile: "dev-user" });
    expect(s.profiles.find((p) => p.name === "dev-admin")?.plainRole).toBeUndefined();

    const tool = runTool(s.cliTool.path, ["credential-process", "--profile", "dev-admin"]);
    const mfa = await prompt("mfa");
    expect(mfa).toMatchObject({ profile: "dev-admin", mfaSerial: "arn:aws:iam::777777777777:mfa/user-00003" });
    await backend.answerMfa({ id: mfa.id, code: "123456" });
    const out = JSON.parse((await tool).stdout);
    expect(out.AccessKeyId).toStartWith("ASIAROLE");
    expect(Date.parse(out.Expiration) - Date.now()).toBeGreaterThan(11 * 3600_000);

    expect(await backend.startSession({ profile: "dev-admin" })).toMatchObject({ ok: true, expiresAt: new Date(out.Expiration).toISOString() });
    expect((await backend.getState()).sessions.map((x) => x.profile)).toContain("dev-admin");
  });

  test("console for the vault user itself uses GetFederationToken after an unlock", async () => {
    const { backend, prompt, opened } = await setup();
    const consoleOpened = backend.openConsole({ profile: "dev-user" });
    expect(await prompt("unlock")).toMatchObject({ profile: "dev-user", requestedBy: "app" });
    await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD });
    expect(await consoleOpened).toEqual({ ok: true });
    const url = new URL((await opened())[0]!);
    expect(url.searchParams.get("Destination")).toBe("https://console.aws.amazon.com/console/home?region=eu-west-1");
  });

  test("copy env vars: an MFA session for a vault user, a role via credential_process; never the long-term keys", async () => {
    const { env, backend, prompt } = await setup({ ipc: true });
    const clipboard = () => readFile(join(env.MINTKEEP_DATA_DIR, "clipboard.txt"), "utf8");
    const copying = backend.copyEnvVars({ profile: "dev-user", shell: "posix" });
    await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD });
    await backend.answerMfa({ id: (await prompt("mfa")).id, code: "123456" });
    const r = await copying;
    expect(r).toEqual({ ok: true, expiresAt: expect.stringMatching(/^\d{4}-/) });
    const text = await clipboard();
    expect(text).toContain("export AWS_ACCESS_KEY_ID='ASIASESSFAKE0000001'");
    expect(text).toContain("export AWS_REGION='eu-west-1'");
    expect(text).not.toContain(KEYS.accessKeyId);
    expect(text).not.toMatch(/AKIA/);
    // The role on top goes through the AWS CLI → our credential_process → the cached MFA session (no new prompt).
    expect(await backend.copyEnvVars({ profile: "dev-admin", shell: "powershell" })).toMatchObject({ ok: true });
    expect(await clipboard()).toContain('$Env:AWS_SESSION_TOKEN = "stub-fake-session-token"');
    expect(await backend.copyEnvVars({ profile: "old-keys" })).toMatchObject({ ok: false, code: "unsupported_profile" });
  });

  test("copy env vars for a vault user without MFA: a session without MFA, not the keys", async () => {
    const { env, backend } = await setup();
    await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD });
    await backend.checkAccessKeys({ ...KEYS, accessKeyId: "AKIAFIXTURENOMFA0005" });
    expect(await backend.saveAccessKeys({ ...KEYS, accessKeyId: "AKIAFIXTURENOMFA0005", name: "no-mfa", region: "us-east-1" })).toMatchObject({ ok: true });
    expect(await backend.copyEnvVars({ profile: "no-mfa", shell: "fish" })).toMatchObject({ ok: true });
    const text = await readFile(join(env.MINTKEEP_DATA_DIR, "clipboard.txt"), "utf8");
    expect(text).toStartWith("set -e AWS_PROFILE\n");
    expect(text).toContain("set -gx AWS_ACCESS_KEY_ID 'ASIASESSFAKE0000001'");
    expect(text).not.toContain("NOMFA");
  });

  test("import from the old CloudGlance: keys into the vault, bookmarks into ours; then the profiles just work", async () => {
    const { backend, env, prompt } = await setup({ ipc: true, legacy: true });
    const before = await backend.getState();
    expect(before.legacy).toEqual({ profiles: ["old-ops", "old-ci"], bookmarks: 8, dismissed: false });
    expect(before.profiles.find((p) => p.name === "old-ops")).toMatchObject({ legacy: true, canOpenConsole: false });

    expect(await backend.importLegacy({})).toMatchObject({ ok: false, code: "wrong_password" });
    expect(await backend.importLegacy({ password: "nope" })).toMatchObject({ ok: false, code: "wrong_password", message: "That isn't the old app's master password." });
    const first = backend.importLegacy({ password: "old-fixture-pw" });
    await backend.cancelPrompt({ id: (await prompt("unlock")).id });
    expect(await first).toMatchObject({ ok: false, code: "locked" });
    await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD });
    expect(await backend.importLegacy({ password: "old-fixture-pw" })).toEqual({ ok: true, profiles: ["old-ops", "old-ci"], bookmarks: 6, skipped: [] });

    const after = await backend.getState();
    expect(after.legacy).toEqual({ profiles: [], bookmarks: 0, dismissed: true });
    expect(after.profiles.find((p) => p.name === "old-ci")).toMatchObject({ kind: "iam-user", vault: true, canOpenConsole: true });
    expect(after.bookmarks.filter((b) => b.profile === "old-ops").map((b) => b.name)).toEqual(["Ops functions"]);
    const config = await readFile(env.AWS_CONFIG_FILE, "utf8");
    expect(config).not.toContain("cloudglance_encrypted");
    expect(config).toContain(`[profile old-ci]\nregion = us-east-1\ncredential_process = ${credentialProcessCommand(after.cliTool.path, "old-ci")}\n`);

    const r = await runTool(after.cliTool.path, ["credential-process", "--profile", "old-ci"]);
    expect(JSON.parse(r.stdout)).toMatchObject({ Version: 1, SessionToken: expect.any(String) });
    expect(r.stdout).not.toContain("fixture-fake-secret-value-0012");
    expect(await backend.importLegacy({})).toEqual({ ok: true, profiles: [], bookmarks: 0, skipped: [] });
  });

  test("old bookmarks only: no password or vault needed; dismissing hides the offer", async () => {
    const { backend, env } = await setup({ legacy: true });
    const config = await readFile(env.AWS_CONFIG_FILE, "utf8");
    await Bun.write(env.AWS_CONFIG_FILE, config.slice(0, config.indexOf("# Written by the old CloudGlance app")));
    expect((await backend.getState()).legacy).toEqual({ profiles: [], bookmarks: 8, dismissed: false });
    await backend.dismissLegacy();
    expect((await backend.getState()).legacy).toEqual({ profiles: [], bookmarks: 8, dismissed: true });
    expect(await backend.importLegacy({})).toMatchObject({ ok: true, bookmarks: 6 });
    expect((await backend.getState()).legacy).toEqual({ profiles: [], bookmarks: 0, dismissed: true });
    expect(await backend.importLegacy({})).toEqual({ ok: true, profiles: [], bookmarks: 0, skipped: [] });
  });

  test("create a role profile", async () => {
    const { backend, env } = await setup();
    expect(await backend.createRoleProfile({ name: "dev-ro", roleArn: "arn:aws:iam::777777777777:role/ReadOnly", sourceProfile: "dev-user", region: "eu-west-1" })).toEqual({
      ok: true,
      name: "dev-ro",
    });
    expect((await backend.getState()).profiles.find((p) => p.name === "dev-ro")).toMatchObject({ kind: "role", sourceProfile: "dev-user", accountId: "777777777777" });
    expect(await readFile(env.AWS_CONFIG_FILE, "utf8")).toContain("[profile dev-ro]\nmintkeep_role_arn = arn:aws:iam::777777777777:role/ReadOnly\nmintkeep_source_profile = dev-user\n");
    expect((await backend.getState()).profiles.find((p) => p.name === "dev-ro")).toMatchObject({ appRole: true });
  });

  test("`mintkeep status` over the socket", async () => {
    const { backend } = await setup({ ipc: true });
    const { cliTool } = await backend.getState();
    const r = spawnSync(cliTool.path, ["status"], { encoding: "utf8", env: { PATH: process.env.PATH } });
    expect(r.stdout).toBe("MintKeep is running (vault locked).\n");
  });
});

describe("moving keys, renaming and deleting (fixture mode)", () => {
  test("move plain-text keys into the vault; the profile then works through credential_process with MFA", async () => {
    const { backend, env, prompt } = await setup({ ipc: true });
    const first = backend.importAccessKeys({ profile: "personal" });
    await backend.cancelPrompt({ id: (await prompt("unlock")).id });
    expect(await first).toMatchObject({ ok: false, code: "locked" });
    await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD });
    const serial = "arn:aws:iam::555555555555:mfa/jane";
    expect(await backend.importAccessKeys({ profile: "personal" })).toEqual({ ok: true, name: "personal" });

    const credentials = await readFile(env.AWS_SHARED_CREDENTIALS_FILE, "utf8");
    expect(credentials).not.toContain("[personal]");
    expect(credentials).not.toContain("AKIAFIXTUREFAKE00001");
    expect(await readFile(env.AWS_CONFIG_FILE, "utf8")).toContain(`mfa_serial = ${serial}\ncredential_process = `);
    expect((await backend.getState()).profiles.find((p) => p.name === "personal")).toMatchObject({ vault: true, canOpenConsole: true });

    // ci-deployer (source_profile = personal) now goes through the vault: MFA prompt, then the console opens.
    const opened = backend.openConsole({ profile: "ci-deployer" });
    const mfa = await prompt("mfa");
    expect(mfa).toMatchObject({ profile: "personal", mfaSerial: serial });
    await backend.answerMfa({ id: mfa.id, code: "123456" });
    expect(await opened).toEqual({ ok: true });
  });

  test("dated copies of the AWS files: listed for the reminder, snoozed for a day, deleted", async () => {
    let t = new Date(2026, 11, 2, 9).getTime();
    const { backend, env } = await setup({ now: () => t });
    expect((await backend.getState()).awsBackups).toEqual([]);
    const made = await backend.backupAwsFiles();
    const copies = [`${env.AWS_CONFIG_FILE}.2026-12-02.bak`, `${env.AWS_SHARED_CREDENTIALS_FILE}.2026-12-02.bak`];
    expect(made).toEqual({ ok: true, files: copies });
    expect(await readFile(copies[1]!, "utf8")).toBe(await readFile(env.AWS_SHARED_CREDENTIALS_FILE, "utf8"));
    expect((await backend.getState()).awsBackups).toEqual([...copies].sort());

    await backend.snoozeAwsBackups();
    expect((await backend.getState()).awsBackups).toEqual([]);
    t += 24 * 60 * 60 * 1000 + 1;
    expect((await backend.getState()).awsBackups).toHaveLength(2);

    const [folder] = await backend.listAwsBackupFolders();
    expect(folder?.names).toEqual(expect.arrayContaining(["config", "config.2026-12-02.bak", "credentials.2026-12-02.bak"]));
    expect(await backend.deleteAwsBackups({ paths: [env.AWS_CONFIG_FILE] })).toMatchObject({ ok: false, code: "invalid" });
    expect(await readFile(env.AWS_CONFIG_FILE, "utf8")).toContain("[");
    expect(await backend.deleteAwsBackups({ paths: copies })).toEqual({ ok: true });
    expect((await backend.getState()).awsBackups).toEqual([]);
  });

  test("rename a vault profile: the vault entry and the role that uses it follow", async () => {
    const { backend, env, prompt } = await setup({ ipc: true });
    const renamed = backend.renameProfile({ from: "dev-user", to: "jane" });
    await prompt("unlock");
    await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD });
    expect(await renamed).toEqual({ ok: true, name: "jane" });
    const config = await readFile(env.AWS_CONFIG_FILE, "utf8");
    expect(config).toContain("[profile jane]\ncredential_process = mintkeep credential-process --profile jane\n");
    expect(config).toContain("source_profile = jane");
    const opened = backend.openConsole({ profile: "dev-admin" });
    await backend.answerMfa({ id: (await prompt("mfa")).id, code: "123456" });
    expect(await opened).toEqual({ ok: true });
  });

  test("delete: refused while in use, then removes the files' sections and the vault entry", async () => {
    const { backend, env, prompt } = await setup();
    expect(await backend.deleteProfile({ name: "dev-user" })).toMatchObject({ ok: false, code: "in_use" });
    expect(await backend.deleteProfile({ name: "dev-admin" })).toEqual({ ok: true });
    const deleted = backend.deleteProfile({ name: "dev-user" });
    await prompt("unlock");
    await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD });
    expect(await deleted).toEqual({ ok: true });
    expect(await readFile(env.AWS_CONFIG_FILE, "utf8")).not.toContain("dev-user");
    expect((await backend.getState()).profiles.map((p) => p.name)).not.toContain("dev-user");
    // Gone from the vault too: a profile re-added by hand with the same name finds no keys.
    expect(await backend.saveAccessKeys({ name: "dev-user", region: "eu-west-1", ...KEYS })).toEqual({ ok: true, name: "dev-user" });

    expect(await backend.deleteProfile({ name: "old-keys" })).toEqual({ ok: true });
    expect(await readFile(env.AWS_SHARED_CREDENTIALS_FILE, "utf8")).not.toContain("old-keys");
  });

  test("cancelling the unlock leaves everything as it was", async () => {
    const { backend, env, prompt } = await setup();
    const before = await readFile(env.AWS_CONFIG_FILE, "utf8");
    const deleted = backend.deleteProfile({ name: "dev-admin" }).then(() => backend.deleteProfile({ name: "dev-user" }));
    await backend.cancelPrompt({ id: (await prompt("unlock")).id });
    expect(await deleted).toMatchObject({ ok: false, code: "cancelled" });
    expect(await readFile(env.AWS_CONFIG_FILE, "utf8")).toBe(before.replace(/\n\[profile dev-admin\]\n(.+\n){3}/, ""));
  });

  test("change the vault password", async () => {
    const { backend } = await setup();
    expect(await backend.changeVaultPassword({ current: "nope-nope", next: "a new password" })).toMatchObject({ code: "wrong_password" });
    expect(await backend.changeVaultPassword({ current: FIXTURE_VAULT_PASSWORD, next: "a new password" })).toEqual({ ok: true });
    await backend.lockVault();
    expect(await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD })).toMatchObject({ code: "wrong_password" });
    expect(await backend.unlockVault({ password: "a new password" })).toEqual({ ok: true });
  });

  test("change the vault key: the fixture key store holds only the new key", async () => {
    const { backend, env } = await setup();
    expect(await backend.changeVaultKey({ password: FIXTURE_VAULT_PASSWORD, vaultKey: NEW_VAULT_KEY })).toEqual({ ok: true });
    expect(JSON.parse(await readFile(join(env.MINTKEEP_DATA_DIR, FIXTURE_KEY_STORE), "utf8"))).toEqual({ "00000009": NEW_VAULT_KEY });
    await backend.lockVault();
    expect(await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD })).toEqual({ ok: true });
  });
});

describe("Export plain AWS files", () => {
  test("asks to unlock, writes both files next to the AWS files owner-only, and the reminder lists them", async () => {
    const { backend, env, prompt } = await setup();
    const exporting = backend.exportPlainAwsFiles();
    await prompt("unlock");
    await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD });
    const r = await exporting;
    expect(r).toMatchObject({ ok: true, keys: ["dev-user"] });
    if (!r.ok) return;
    const day = r.files[0]!.slice(env.AWS_CONFIG_FILE.length + 1, -".export".length);
    expect(day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(r.files).toEqual([`${env.AWS_CONFIG_FILE}.${day}.export`, `${env.AWS_SHARED_CREDENTIALS_FILE}.${day}.export`]);
    if (process.platform !== "win32") expect((await stat(r.files[1]!)).mode & 0o777).toBe(0o600);
    expect(await readFile(r.files[0]!, "utf8")).not.toContain("mintkeep");
    expect(await readFile(r.files[1]!, "utf8")).toContain("[dev-user]\naws_access_key_id = AKIAFIXTUREFAKE00003\n");
    expect(await readFile(env.AWS_CONFIG_FILE, "utf8")).toContain("credential_process = mintkeep credential-process --profile dev-user");
    expect((await backend.getState()).awsBackups).toEqual(r.files);
    expect(await backend.exportPlainAwsFiles()).toMatchObject({ ok: true, files: [`${env.AWS_CONFIG_FILE}.${day}.1.export`, `${env.AWS_SHARED_CREDENTIALS_FILE}.${day}.1.export`] });
  });
});

describe("imports from aws-vault, Granted and Leapp", () => {
  test("each tool's keys go into the vault, its SSO sessions too, and the profiles are plain AWS config plus our command", async () => {
    const { backend, env } = await setup({ imports: true });
    expect((await backend.getState()).imports).toEqual(["aws-vault", "granted", "leapp"]);
    expect(await backend.previewImport({ source: "granted" })).toEqual({
      ok: true,
      items: [
        { profile: "gr-dev", kind: "sso" },
        { profile: "gr-prod", kind: "sso" },
        { profile: "gr-ops", kind: "keys" },
      ],
    });
    await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD });

    expect(await backend.runImport({ source: "granted" })).toEqual({ ok: true, profiles: ["gr-dev", "gr-prod", "gr-ops"], skipped: [], signIn: ["granted-co"] });
    let config = await readFile(env.AWS_CONFIG_FILE, "utf8");
    expect(config).not.toMatch(/granted_sso|granted credential-process|common_fate/);
    expect(config).toContain("[sso-session granted-co]\nsso_start_url = https://granted-co.awsapps.com/start\nsso_region = eu-west-1\nsso_registration_scopes = sso:account:access\nmintkeep_in_vault = true\n");
    expect(config).toMatch(/\[profile gr-ops\]\nregion = us-east-1\ncredential_process = \S+ credential-process --profile gr-ops\n/);

    expect(await backend.runImport({ source: "aws-vault" })).toEqual({ ok: true, profiles: ["av-ops", "av-ci", "av-admin"], skipped: [], signIn: [] });
    config = await readFile(env.AWS_CONFIG_FILE, "utf8");
    expect(config).not.toContain("aws-vault export");
    expect(config).toContain("[profile av-admin]\nsource_profile = av-ops\nrole_arn = arn:aws:iam::123456789012:role/Admin\n");

    expect(await backend.runImport({ source: "leapp" })).toEqual({
      ok: true,
      profiles: ["lp-user", "leapp-sso-dev", "leapp-sso-prod", "lp-admin"],
      skipped: ["lp-okta: MintKeep doesn't support SAML sign-in"],
      signIn: ["leapp-co"],
    });

    const s = await backend.getState();
    expect(s.imports).toEqual([]);
    const kinds = Object.fromEntries(s.profiles.map((p) => [p.name, `${p.kind}${p.vault ? " vault" : ""}`]));
    expect(kinds).toMatchObject({
      "gr-dev": "sso vault",
      "gr-ops": "iam-user vault",
      "av-ops": "iam-user vault",
      "av-ci": "iam-user vault",
      "av-admin": "role",
      "lp-user": "iam-user vault",
      "lp-admin": "role",
      "leapp-sso-dev": "sso vault",
    });
    const plain = await backend.exportPlainAwsFiles();
    expect(plain).toMatchObject({ ok: true });
    if (plain.ok) expect(plain.keys.sort()).toEqual(["av-ci", "av-ops", "dev-user", "gr-ops", "lp-user"]);
  });

  test("a second import into a session in the vault takes the new profile in too", async () => {
    const { backend, env } = await setup({ imports: true });
    await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD });
    await backend.runImport({ source: "granted", profile: "gr-dev" });
    expect(await backend.runImport({ source: "granted", profile: "gr-prod" })).toMatchObject({ ok: true, profiles: ["gr-prod"] });
    const s = await backend.getState();
    expect(s.profiles.find((p) => p.name === "gr-prod")).toMatchObject({ kind: "sso", vault: true });
    expect(await readFile(env.AWS_CONFIG_FILE, "utf8")).toMatch(/\[profile gr-prod\][^[]*mintkeep_sso_session = granted-co/);
  });

  test("off by default: no tool is found, the real aws-vault is never run", async () => {
    const { backend } = await setup();
    expect((await backend.getState()).imports).toEqual([]);
    expect(await backend.previewImport({ source: "aws-vault" })).toMatchObject({ ok: false, code: "failed" });
  });

  test("one row's Move to vault: that profile only, the rest stay with the tool and its notice stays", async () => {
    const { backend, env } = await setup({ imports: true });
    expect((await backend.getState()).profiles.find((p) => p.name === "gr-ops")?.importFrom).toBe("granted");
    await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD });
    expect(await backend.runImport({ source: "granted", profile: "gr-ops" })).toEqual({ ok: true, profiles: ["gr-ops"], skipped: [], signIn: [] });
    const config = await readFile(env.AWS_CONFIG_FILE, "utf8");
    expect(config).toContain("credential_process = granted credential-process --profile gr-dev");
    expect(config).not.toContain("granted credential-process --profile gr-ops");
    const s = await backend.getState();
    expect(s.profiles.find((p) => p.name === "gr-ops")).toMatchObject({ vault: true });
    expect(s.profiles.find((p) => p.name === "gr-ops")?.importFrom).toBeUndefined();
    expect(s.imports).toContain("granted");
  });

  test("Leapp's profiles are rows until imported; one row's import takes only that one", async () => {
    const { backend, env } = await setup({ imports: true });
    const rows = (await backend.getState()).importProfiles;
    expect(rows.map((p) => [p.name, p.kind, p.importFrom])).toEqual([
      ["lp-user", "iam-user", "leapp"],
      ["leapp-sso-dev", "sso", "leapp"],
      ["leapp-sso-prod", "sso", "leapp"],
      ["lp-admin", "role", "leapp"],
    ]);
    await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD });
    expect(await backend.runImport({ source: "leapp", profile: "lp-user" })).toEqual({ ok: true, profiles: ["lp-user"], skipped: [], signIn: [] });
    expect(await readFile(env.AWS_CONFIG_FILE, "utf8")).not.toContain("[profile lp-admin]");
    const s = await backend.getState();
    expect(s.profiles.find((p) => p.name === "lp-user")).toMatchObject({ vault: true });
    expect(s.importProfiles.map((p) => p.name)).toEqual(["leapp-sso-dev", "leapp-sso-prod", "lp-admin"]);
    expect(s.imports).toContain("leapp");
  });

  test("dismissing hides one tool's notice for good; Leapp's rows and the import in Settings stay", async () => {
    const { backend, env } = await setup({ imports: true });
    await backend.dismissImport({ source: "leapp" });
    const s = await backend.getState();
    expect(s.imports).toEqual(["aws-vault", "granted"]);
    expect(s.importSources).toEqual(["aws-vault", "granted", "leapp"]);
    expect(s.importProfiles).toHaveLength(4);
    const again = createBackend({ mode: "fixture", env, home: "/nowhere", platform: process.platform, ...fixtureIo(env), kdf: KDF });
    open.push({ backend: again });
    const next = await again.getState();
    expect(next.imports).toEqual(["aws-vault", "granted"]);
    expect(next.importSources).toEqual(["aws-vault", "granted", "leapp"]);
  });
});

describe("imports with lock after each use", () => {
  test("one unlock covers the keys and the SSO move", async () => {
    const { backend, prompt } = await setup({ imports: true, lockAfter: 0 });
    const importing = backend.runImport({ source: "granted" });
    await prompt("unlock");
    await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD });
    expect(await importing).toMatchObject({ ok: true, profiles: ["gr-dev", "gr-prod", "gr-ops"] });
    expect((await backend.getState()).vault.status).toBe("locked");
  });
});
