import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fixtureEnv as baseFixtureEnv } from "../../scripts/fixtureEnv";
import { createBackend, type BackendOptions } from "./backend";
import { fixtureIo } from "./fixtureIo";

const FIXTURE_META = join(import.meta.dir, "../../tests/fixtures/meta.json");

async function setup(extra: Record<string, string> = {}, options: Partial<BackendOptions> = {}) {
  const env = { ...baseFixtureEnv({ PATH: process.env.PATH, MINTKEEP_FIREFOX: "/nowhere/firefox" }, await mkdtemp(join(tmpdir(), "mk-"))), ...extra };
  const make = () => createBackend({ mode: "fixture", env, home: "/nowhere", platform: process.platform, ...fixtureIo(env), ...options });
  const opened = async () => (await readFile(env.MINTKEEP_OPEN_LOG, "utf8").catch(() => "")).trim().split("\n").filter(Boolean);
  return { env, api: make(), make, opened };
}

describe("bookmarks and recents (fixture mode)", () => {
  test("state has the fixture bookmarks, no recents and default settings", async () => {
    const { api } = await setup();
    const s = await api.getState();
    expect(s.bookmarks.map((b) => b.name)).toEqual(["Lambda functions", "Billing", "Orders API", "Orders logs", "Staging stack"]);
    expect(s.recents).toEqual([]);
    expect(s.settings).toMatchObject({ clipboardLinks: true });
  });

  test("a bookmark without a region opens in the profile's region and lands in the recents", async () => {
    const { api, env, opened } = await setup();
    const fixtureBefore = await readFile(FIXTURE_META, "utf8");
    const r = await api.openConsole({ profile: "staging-dev", destination: "https://console.aws.amazon.com/lambda/home#/functions", label: "Lambda functions" });
    expect(r).toEqual({ ok: true });
    const [url] = await opened();
    expect(new URL(url!).searchParams.get("Destination")).toBe("https://console.aws.amazon.com/lambda/home?region=us-east-1#/functions");

    await api.openConsole({ profile: "prod-admin" });
    const { recents } = await api.getState();
    expect(recents.map((v) => [v.profile, v.label, v.url])).toEqual([
      ["prod-admin", "Console home", "https://console.aws.amazon.com/console/home"],
      ["staging-dev", "Lambda functions", "https://console.aws.amazon.com/lambda/home#/functions"],
    ]);
    expect(JSON.parse(await readFile(join(env.MINTKEEP_DATA_DIR, "meta.json"), "utf8")).recents).toHaveLength(2);
    expect(await readFile(FIXTURE_META, "utf8")).toBe(fixtureBefore);
  });

  test("a failed sign-in isn't a recent", async () => {
    const { api } = await setup();
    expect((await api.openConsole({ profile: "expired-sso" })).ok).toBe(false);
    expect((await api.getState()).recents).toEqual([]);
  });

  test("save, edit and delete persist in meta.json", async () => {
    const { api, make } = await setup();
    const saved = await api.saveBookmark({
      name: "Queues",
      url: "https://eu-west-1.console.aws.amazon.com/sqs/v3/home?region=eu-west-1#/queues",
      profile: "prod-readonly",
    });
    if (!saved.ok) throw new Error(saved.message);
    expect(saved.bookmark.url).toBe("https://console.aws.amazon.com/sqs/v3/home?region=eu-west-1#/queues");
    expect((await api.saveBookmark({ id: saved.bookmark.id, name: "SQS queues", url: saved.bookmark.url })).ok).toBe(true);
    const again = make();
    expect((await again.getState()).bookmarks.find((b) => b.id === saved.bookmark.id)).toEqual({ id: saved.bookmark.id, name: "SQS queues", url: saved.bookmark.url });
    expect(await again.deleteBookmark({ id: saved.bookmark.id })).toEqual({ ok: true });
    expect(await api.deleteBookmark({ id: saved.bookmark.id })).toMatchObject({ ok: false, code: "not_found" });
  });

  test("a broken meta.json reads as empty and doesn't break the app", async () => {
    const { api, env } = await setup();
    await writeFile(join(env.MINTKEEP_DATA_DIR, "meta.json"), "{not json");
    const s = await api.getState();
    expect(s.bookmarks).toEqual([]);
    expect(s.profiles.length).toBeGreaterThan(0);
  });

  test("renaming a profile moves its pins; deleting it makes them global", async () => {
    const { api } = await setup();
    expect(await api.renameProfile({ from: "prod-admin", to: "prod-root" })).toEqual({ ok: true, name: "prod-root" });
    let pins = (await api.getState()).bookmarks.filter((b) => b.name.startsWith("Orders"));
    expect(pins.map((b) => b.profile)).toEqual(["prod-root", "prod-root"]);
    expect(await api.deleteProfile({ name: "prod-root" })).toEqual({ ok: true });
    pins = (await api.getState()).bookmarks.filter((b) => b.name.startsWith("Orders"));
    expect(pins.map((b) => b.profile)).toEqual([undefined, undefined]);
  });
});

describe("where the console opens", () => {
  test("Firefox checked: sign-in and sign-out go to a container named after the profile", async () => {
    const { api, opened } = await setup({ MINTKEEP_FIREFOX: process.execPath });
    expect((await api.getState()).settings.firefoxPath).toBe(process.execPath);
    expect(await api.checkFirefox()).toEqual({ ok: true });
    expect(await api.openConsole({ profile: "staging-dev" })).toEqual({ ok: true });
    expect(await api.signOutConsole({ profile: "staging-dev" })).toEqual({ ok: true });
    const [test, link, signOut] = await opened();
    expect(new URL(new URLSearchParams(test!.slice("ext+container:".length)).get("url")!).hostname).toBe("127.0.0.1");
    expect(link!.startsWith("ext+container:")).toBe(true);
    const params = new URLSearchParams(link!.slice("ext+container:".length));
    expect(params.get("name")).toBe("staging-dev");
    expect(params.get("color")).toBe("green");
    expect(new URL(params.get("url")!).searchParams.get("SigninToken")).toBe("fixture-signin-token");
    expect(signOut).toStartWith("ext+container:");
    expect(new URLSearchParams(signOut!.slice("ext+container:".length)).get("color")).toBe("green");
    expect(new URL(new URLSearchParams(signOut!.slice("ext+container:".length)).get("url")!).pathname).toBe("/oauth");
  });

  test("no Firefox: the default browser", async () => {
    const { api, opened } = await setup();
    expect((await api.getState()).settings.firefoxPath).toBeUndefined();
    expect(await api.openConsole({ profile: "staging-dev" })).toEqual({ ok: true });
    expect(await api.signOutConsole({ profile: "staging-dev" })).toEqual({ ok: true });
    expect((await opened()).map((l) => new URL(l).pathname)).toEqual(["/federation", "/oauth"]);
  });

  test("Firefox removed while the app runs: the default browser from the next click", async () => {
    const ff = join(await mkdtemp(join(tmpdir(), "mk-ff-")), "firefox");
    await writeFile(ff, "", { mode: 0o755 });
    const { api, opened } = await setup({ MINTKEEP_FIREFOX: ff });
    await api.checkFirefox();
    await api.openConsole({ profile: "staging-dev" });
    await rm(ff);
    expect(await api.openConsole({ profile: "staging-dev" })).toEqual({ ok: true });
    expect((await opened()).map((l) => (l.startsWith("ext+container:") ? "firefox" : new URL(l).pathname))).toEqual(["firefox", "firefox", "/federation"]);
    expect((await api.getState()).settings.consoleBrowser).toBe("ask");
  });

  describe("the container add-on", () => {
    function fakeFirefox() {
      const links: string[] = [];
      const fake = {
        links,
        addon: false,
        urlOf: (link: string) => new URLSearchParams(link.slice("ext+container:".length)).get("url")!,
        openFirefox: async (_path: string, link: string) => {
          links.push(link);
          if (fake.addon) await fetch(fake.urlOf(link), { redirect: "manual" });
          return true;
        },
      };
      return fake;
    }
    const firefox = { MINTKEEP_FIREFOX: process.execPath };

    test("not checked yet: the default browser, also for the tray", async () => {
      const { api, opened } = await setup(firefox);
      expect(await api.openConsole({ profile: "staging-dev" })).toEqual({ ok: true });
      expect(new URL((await opened())[0]!).pathname).toBe("/federation");
    });

    test("no add-on: the check fails and changes nothing; Firefox without containers gets normal links", async () => {
      const fake = fakeFirefox();
      const { api } = await setup(firefox, { openFirefox: fake.openFirefox, firefoxWaitMs: 20 });
      expect(await api.checkFirefox()).toMatchObject({ ok: false, code: "firefox_no_answer" });
      expect((await api.getState()).settings.consoleBrowser).toBe("ask");
      expect(await api.saveSettings({ consoleBrowser: "firefox-plain" })).toEqual({ ok: true });
      expect(await api.openConsole({ profile: "staging-dev" })).toEqual({ ok: true });
      expect(await api.signOutConsole({ profile: "staging-dev" })).toEqual({ ok: true });
      // Never the token in a container link: without the add-on, Firefox would search for it.
      expect(fake.links.slice(1).map((l) => [new URL(l).protocol, new URL(l).pathname])).toEqual([["https:", "/federation"], ["https:", "/oauth"]]);
    });

    test("add-on removed after the check: the sign-in fails without the token in the link, and the setup shows again", async () => {
      const fake = fakeFirefox();
      const { api } = await setup(firefox, { openFirefox: fake.openFirefox, firefoxWaitMs: 20 });
      fake.addon = true;
      expect(await api.checkFirefox()).toEqual({ ok: true });
      expect(await api.openConsole({ profile: "staging-dev" })).toEqual({ ok: true });
      fake.addon = false;
      expect(await api.openConsole({ profile: "staging-dev" })).toMatchObject({ ok: false, code: "firefox_no_answer" });
      expect((await api.getState()).settings.consoleBrowser).toBe("ask");
      expect((await api.getState()).recents).toHaveLength(1);
      expect(fake.links.join()).not.toContain("SigninToken");
    });

    test("a slow Firefox passes late, unless the user chose the default browser meanwhile", async () => {
      for (const [choice, after] of [[undefined, "firefox"], ["default", "default"]] as const) {
        const fake = fakeFirefox();
        const { api } = await setup(firefox, { openFirefox: fake.openFirefox, firefoxWaitMs: 20 });
        expect((await api.checkFirefox()).ok).toBe(false);
        if (choice) await api.saveSettings({ consoleBrowser: choice });
        await (await fetch(fake.urlOf(fake.links[0]!))).text();
        await Bun.sleep(50);
        expect((await api.getState()).settings.consoleBrowser).toBe(after);
      }
    });

    test("no Firefox: the check says so", async () => {
      const { api } = await setup();
      expect(await api.checkFirefox()).toMatchObject({ ok: false, code: "firefox_missing" });
    });
  });

  test("an old settings.json with a browser choice is ignored", async () => {
    const { env, make } = await setup({ MINTKEEP_FIREFOX: process.execPath });
    await writeFile(join(env.MINTKEEP_DATA_DIR, "settings.json"), JSON.stringify({ browser: "default" }));
    expect((await make().getState()).settings.consoleBrowser).toBe("ask");
  });
});

describe("settings", () => {
  test("settings ignore what the UI may not change (auto-lock and AWS files have their own checks)", async () => {
    const { api, env } = await setup();
    const sneaky = { clipboardLinks: false, autoLockMinutes: -5, awsConfigFile: "/elsewhere/config" } as Parameters<typeof api.saveSettings>[0];
    expect(await api.saveSettings(sneaky)).toEqual({ ok: true });
    const saved = JSON.parse(await readFile(join(env.MINTKEEP_DATA_DIR, "settings.json"), "utf8"));
    expect(saved).toEqual({
      clipboardLinks: false,
      envShell: process.platform === "win32" ? "powershell" : "posix",
      rowClick: "none",
      terminal: "auto",
      hotkey: null,
      autoUpdate: true,
      awsBackupsSnoozedUntil: null,
      promptSound: true,
      promptBadge: true,
      consoleBrowser: "ask",
      legacyDone: false,
      legacyHidden: false,
      importsDone: [],
      importsHidden: [],
      // Filled at start; the sneaky path above was ignored.
      awsConfigFile: env.AWS_CONFIG_FILE,
      awsCredentialsFile: env.AWS_SHARED_CREDENTIALS_FILE,
      ownTools: false,
      toolLogins: {},
    });
    expect(await api.saveSettings({ envShell: "lynx" as never })).toMatchObject({ ok: false, code: "invalid" });
  });
});

describe("clipboard links (fixture mode)", () => {
  test("only a console link comes back, normalised", async () => {
    const link = "https://eu-west-1.console.aws.amazon.com/lambda/home?region=eu-west-1#/functions/orders-api";
    expect(await (await setup({ MINTKEEP_CLIPBOARD: `  ${link}\n` })).api.readClipboardLink()).toEqual({
      url: "https://console.aws.amazon.com/lambda/home?region=eu-west-1#/functions/orders-api",
    });
    expect(await (await setup({ MINTKEEP_CLIPBOARD: "my secret note" })).api.readClipboardLink()).toEqual({ url: undefined });
    expect(await (await setup({ MINTKEEP_CLIPBOARD: `${link} and more` })).api.readClipboardLink()).toEqual({ url: undefined });
    expect(await (await setup()).api.readClipboardLink()).toEqual({ url: undefined });
  });

  test("nothing is read when the setting is off", async () => {
    const { api } = await setup({ MINTKEEP_CLIPBOARD: "https://console.aws.amazon.com/s3/home" });
    await api.saveSettings({ clipboardLinks: false });
    expect(await api.readClipboardLink()).toEqual({});
  });
});
