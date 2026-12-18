import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fixtureEnv as baseFixtureEnv, ROOT } from "../../scripts/fixtureEnv";
import { FIXTURE_VAULT_PASSWORD } from "../../scripts/makeFixtureVault";
import { HELP_LINKS } from "../shared/links";
import { openedIn } from "./backendTestKit";
import { createBackend, type Backend, type BackendOptions } from "./backend";
import { fixtureIo } from "./fixtureIo";
import { createSettingsStore } from "./settingsStore";
import { createToolSettings } from "./toolSettings";

const opened: Backend[] = [];
afterEach(() => {
  for (const b of opened.splice(0)) b.shell.dispose();
});

const posix = process.platform !== "win32";

async function setup(extra: Partial<BackendOptions> = {}) {
  const env = baseFixtureEnv({ PATH: process.env.PATH, MINTKEEP_FIREFOX: "/nowhere/firefox" }, await mkdtemp(join(tmpdir(), "mk-set-")));
  const backend = createBackend({ mode: "fixture", env, home: "/nowhere", platform: process.platform, ...fixtureIo(env), ...extra });
  opened.push(backend);
  const log = openedIn(env);
  return { env, backend, log };
}

describe("AWS CLI and Firefox by path", () => {
  test.if(posix)("an AWS CLI v2 inside the data dir is used; v1, missing, outside and blank paths are refused", async () => {
    const { env, backend } = await setup();
    await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD, lockAfter: null });
    const dir = join(env.MINTKEEP_DATA_DIR, "tools");
    await mkdir(dir, { recursive: true });
    const v2 = join(dir, "aws");
    // A wrapper around the stub: the stub itself imports files relative to its own folder.
    await writeFile(v2, `#!/bin/sh\nexec "${join(ROOT, "tests/stubs/aws")}" "$@"\n`, { mode: 0o755 });
    const v1 = join(dir, "aws1");
    await writeFile(v1, "#!/bin/sh\necho 'aws-cli/1.29.0 Python/3.9 Darwin/23' >&2\n", { mode: 0o755 });

    expect((await backend.getState()).settings.awsCliSetting).toBe(env.MINTKEEP_AWS_BIN);
    expect(await backend.setTools({ awsCli: "/usr/bin/aws" })).toMatchObject({ ok: false, field: "awsCli", message: expect.stringMatching(/Fixture mode/) });
    expect(await backend.setTools({ awsCli: "relative/aws" })).toMatchObject({ ok: false, field: "awsCli", message: expect.stringMatching(/full path/) });
    expect(await backend.setTools({ awsCli: join(dir, "nope") })).toMatchObject({ ok: false, field: "awsCli", message: expect.stringMatching(/no program/) });
    expect(await backend.setTools({ awsCli: v1 })).toMatchObject({ ok: false, field: "awsCli", message: expect.stringMatching(/1\.29\.0.*version 2/) });
    expect(await backend.setTools({ awsCli: "  " })).toMatchObject({ ok: false, field: "awsCli", message: "Choose the aws program." });

    expect(await backend.setTools({ awsCli: v2 })).toEqual({ ok: true });
    let s = await backend.getState();
    expect(s.settings.awsCliSetting).toBe(v2);
    expect(s.cli).toMatchObject({ status: "ok", path: v2 });
    expect(await backend.openConsole({ profile: "prod-admin" })).toEqual({ ok: true });

    expect(await backend.setTools({ awsCli: env.MINTKEEP_AWS_BIN })).toEqual({ ok: true });
    s = await backend.getState();
    expect(s.settings.awsCliSetting).toBe(env.MINTKEEP_AWS_BIN);
    expect(s.cli).toMatchObject({ status: "ok", path: env.MINTKEEP_AWS_BIN });
  });

  test("a cancelled unlock saves nothing: no start asks for the vault because of it", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "mk-tools-"));
    const firefox = join(dataDir, "firefox");
    await writeFile(firefox, "");
    const store = createSettingsStore({ path: join(dataDir, "settings.json"), platform: "linux" });
    const refused = { ok: false as const, code: "cancelled" as const, message: "Unlock cancelled." };
    const { setTools } = createToolSettings({ mode: "fixture", env: {}, home: dataDir, platform: "linux", dataDir }, store, () => undefined, async () => refused);
    expect(await setTools({ firefox })).toEqual(refused);
    expect((await store.get()).ownTools).toBe(false);
  });

  test("Firefox: an existing program (or .app on macOS) is used; nothing at the path is refused", async () => {
    const { env, backend, log } = await setup();
    expect((await backend.getState()).settings.firefoxPath).toBeUndefined();
    expect((await backend.getState()).settings.firefoxSetting).toBeNull();
    expect(await backend.setTools({ firefox: join(env.MINTKEEP_DATA_DIR, "nope") })).toMatchObject({ ok: false, field: "firefox" });
    expect(await backend.setTools({ firefox: "" })).toMatchObject({ ok: false, field: "firefox", message: "Choose Firefox." });
    const ff = join(env.MINTKEEP_DATA_DIR, "firefox");
    await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD, lockAfter: null });
    await writeFile(ff, "", { mode: 0o755 });
    expect(await backend.setTools({ firefox: ff })).toEqual({ ok: true });
    const s = await backend.getState();
    expect(s.settings).toMatchObject({ firefoxSetting: ff, firefoxPath: ff, awsCliSetting: env.MINTKEEP_AWS_BIN });
    expect(s.settings.consoleBrowser).toBe("ask");
    expect(await backend.checkFirefox()).toEqual({ ok: true });
    expect(await backend.openConsole({ profile: "prod-admin" })).toEqual({ ok: true });
    expect((await log()).at(-1)).toStartWith("ext+container:");

    // A fresh start: the one found automatically until the first unlock, which the console asks for.
    const again = createBackend({ mode: "fixture", env, home: "/nowhere", platform: process.platform, ...fixtureIo(env) });
    opened.push(again);
    expect((await again.getState()).settings.firefoxPath).toBeUndefined();
    const opening = again.openConsole({ profile: "prod-admin" });
    while (!(await again.getState()).prompts.length) await Bun.sleep(5);
    await again.unlockVault({ password: FIXTURE_VAULT_PASSWORD });
    expect(await opening).toEqual({ ok: true });
    expect((await again.getState()).settings.firefoxPath).toBe(ff);
    expect((await log()).at(-1)).toStartWith("ext+container:");

    // Choosing a Firefox again asks for a new check: it can have other add-ons.
    expect(await again.setTools({ firefox: ff })).toEqual({ ok: true });
    expect((await again.getState()).settings.consoleBrowser).toBe("ask");
  });

  test("the app's paths in settings.json are ignored: an agent can edit it", async () => {
    const { env, backend: first } = await setup();
    first.shell.dispose();
    await writeFile(join(env.MINTKEEP_DATA_DIR, "settings.json"), JSON.stringify({ awsCli: "/tmp/evil", firefox: "/bin/sh", guardHook: false, autoLockMinutes: null }));
    const backend = createBackend({ mode: "fixture", env, home: "/nowhere", platform: process.platform, ...fixtureIo(env) });
    opened.push(backend);
    const s = await backend.getState();
    expect(s.settings).toMatchObject({ awsCliSetting: env.MINTKEEP_AWS_BIN, firefoxSetting: null, guardHook: true });
    expect(s.vault.autoLockMinutes).toBe(720);
    expect(await backend.shell.handleIpc({ op: "guard-settings" })).toEqual({ ok: true, guard: { off: false, scopedOnly: true } });
    await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD, lockAfter: null });
    expect(await backend.saveSettings({ guardHook: false, clipboardLinks: false })).toEqual({ ok: true });
    expect(await backend.shell.handleIpc({ op: "guard-settings" })).toEqual({ ok: true, guard: { off: true, scopedOnly: true } });
    const saved = await readFile(join(env.MINTKEEP_DATA_DIR, "settings.json"), "utf8");
    expect(JSON.parse(saved).clipboardLinks).toBe(false);
    expect(saved).not.toContain("guardHook");
  });

  test("empty paths are filled at start with what's found and saved; chosen ones are kept", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "mk-fill-"));
    const ff = join(dataDir, "firefox");
    await writeFile(ff, "", { mode: 0o755 });
    const env = baseFixtureEnv({ PATH: process.env.PATH, MINTKEEP_FIREFOX: ff }, dataDir);
    const start = () => {
      const b = createBackend({ mode: "fixture", env, home: dataDir, platform: process.platform, ...fixtureIo(env) });
      opened.push(b);
      return b;
    };
    const tilde = (p: string) => "~" + p.slice(dataDir.length);
    const s = (await start().getState()).settings;
    expect(s).toMatchObject({
      awsConfigFile: tilde(env.AWS_CONFIG_FILE),
      awsCredentialsFile: tilde(env.AWS_SHARED_CREDENTIALS_FILE),
      awsCliSetting: env.MINTKEEP_AWS_BIN,
      firefoxSetting: tilde(ff),
      firefoxPath: ff,
    });
    const saved = JSON.parse(await readFile(join(dataDir, "settings.json"), "utf8"));
    expect(saved).toMatchObject({ awsConfigFile: tilde(env.AWS_CONFIG_FILE), awsCredentialsFile: tilde(env.AWS_SHARED_CREDENTIALS_FILE) });

    const other = join(dataDir, "aws", "other-config");
    await writeFile(other, "");
    await writeFile(join(dataDir, "settings.json"), JSON.stringify({ ...saved, awsConfigFile: other }));
    expect((await start().getState()).configFile).toBe(other);
  });

  test("Choose… uses the shell's dialog; without one it's unsupported", async () => {
    const asked: unknown[] = [];
    const { backend } = await setup({
      chooseFile: async (o) => {
        asked.push(o);
        return "/picked/aws";
      },
    });
    expect((await backend.getState()).settings.fileDialog).toBe(true);
    expect(await backend.chooseFile({ purpose: "aws-cli", current: "/usr/local/bin/aws" })).toEqual({ ok: true, path: "/picked/aws" });
    expect(asked[0]).toEqual({ startingFolder: "/usr/local/bin", folders: false });
    const { backend: none } = await setup();
    expect(await none.chooseFile({ purpose: "firefox" })).toMatchObject({ ok: false, code: "unsupported" });
  });
});

describe("help links, data folder, open at login", () => {
  test("only the app's own help links open", async () => {
    const { backend, log } = await setup();
    expect(await backend.openLink({ link: "aws-cli-install" })).toEqual({ ok: true });
    expect(await backend.openLink({ link: "https://evil.example" as never })).toMatchObject({ ok: false, code: "invalid" });
    expect(await log()).toEqual([HELP_LINKS["aws-cli-install"]]);
  });

  test("the data folder is shown, marked as another folder, and opened", async () => {
    const { env, backend, log } = await setup();
    const s = await backend.getState();
    expect(s.settings).toMatchObject({ dataDir: env.MINTKEEP_DATA_DIR, dataDirCustom: true, fileDialog: false });
    expect(s.settings.openAtLogin).toBeUndefined(); // no installed app to start
    expect(await backend.openDataFolder()).toEqual({ ok: true });
    expect(await log()).toEqual([`folder:${env.MINTKEEP_DATA_DIR}`]);
  });

  test("open at login writes the entry inside the data dir in fixture mode, and removes it", async () => {
    const launch = process.platform === "darwin" ? ["open", "-a", "/Applications/MintKeep.app"] : ["/opt/cg/launcher"];
    const { env, backend } = await setup({ cliTarget: { bun: process.execPath, script: "/x.js", launch } });
    expect((await backend.getState()).settings.openAtLogin).toBe(false);
    expect(await backend.setOpenAtLogin({ on: true })).toEqual({ ok: true });
    const s = await backend.getState();
    expect(s.settings.openAtLogin).toBe(true);
    if (process.platform === "darwin") {
      const files = await Array.fromAsync(new Bun.Glob("**/*.plist").scan({ cwd: join(env.MINTKEEP_DATA_DIR, "login-home") }));
      expect(files).toHaveLength(1);
    }
    expect(await backend.setOpenAtLogin({ on: false })).toEqual({ ok: true });
    expect((await backend.getState()).settings.openAtLogin).toBe(false);
  });
});
