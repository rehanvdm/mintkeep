import { describe, expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultSettings, readSettings } from "./settings";

async function settingsFile(text: string) {
  const path = join(await mkdtemp(join(tmpdir(), "mk-settings-")), "settings.json");
  await writeFile(path, text);
  return path;
}

describe("readSettings", () => {
  test("missing, broken or non-object files fall back to the defaults", async () => {
    expect(await readSettings(join(tmpdir(), "mk-nope", "settings.json"), "darwin")).toEqual(defaultSettings("darwin"));
    for (const text of ["{oops", "null", "[1]", "42", '"x"']) {
      expect(await readSettings(await settingsFile(text), "linux")).toEqual(defaultSettings("linux"));
    }
  });

  test("valid values are kept, invalid ones fall back one by one", async () => {
    const path = await settingsFile(JSON.stringify({ browser: "lynx", envShell: "fish", hotkey: null, autoUpdate: false, legacyDone: "yes" }));
    expect(await readSettings(path, "win32")).toEqual({
      ...defaultSettings("win32"),
      envShell: "fish",
      hotkey: null,
      autoUpdate: false,
    });
  });

  test("hidden import notices: kept per tool, unknown tools and wrong types dropped", async () => {
    const d = defaultSettings("linux");
    expect(d.legacyHidden).toBe(false);
    expect(d.importsHidden).toEqual([]);
    const text = JSON.stringify({ legacyHidden: true, importsHidden: ["leapp", "nope", 3] });
    const s = await readSettings(await settingsFile(text), "linux");
    expect(s.legacyHidden).toBe(true);
    expect(s.importsHidden).toEqual(["leapp"]);
    expect((await readSettings(await settingsFile(JSON.stringify({ legacyHidden: "yes", importsHidden: "leapp" })), "linux")).legacyHidden).toBe(false);
  });

  test("row click: none by default; an unknown value falls back to none", async () => {
    expect(defaultSettings("linux").rowClick).toBe("none");
    expect((await readSettings(await settingsFile(JSON.stringify({ rowClick: "console" })), "linux")).rowClick).toBe("console");
    expect((await readSettings(await settingsFile(JSON.stringify({ rowClick: "dance" })), "linux")).rowClick).toBe("none");
    // "bookmarks" (show the row's chips) was removed.
    expect((await readSettings(await settingsFile(JSON.stringify({ rowClick: "bookmarks" })), "linux")).rowClick).toBe("none");
  });

  test("console browser: asks first; an old \"Don't remind me\" to set up Firefox stays the default browser", async () => {
    const saved = async (data: object) => (await readSettings(await settingsFile(JSON.stringify(data)), "linux")).consoleBrowser;
    expect(defaultSettings("linux").consoleBrowser).toBe("ask");
    expect(await saved({ consoleBrowser: "firefox" })).toBe("firefox");
    expect(await saved({ consoleBrowser: "chrome" })).toBe("ask");
    expect(await saved({ firefoxRemindAt: 123 })).toBe("ask");
    expect(await saved({ firefoxRemindAt: null })).toBe("default");
    expect(await saved({ firefoxRemindAt: null, consoleBrowser: "firefox" })).toBe("firefox");
  });

  test("what the vault keeps isn't read from the file", async () => {
    const tampered = { guardHook: false, agentDefaultGrant: "session", autoLockMinutes: null, awsCli: "/tmp/evil", firefox: "/tmp/evil", terminalCommand: "evil {cmd}", agentScopedOnly: false };
    expect(await readSettings(await settingsFile(JSON.stringify(tampered)), "linux")).toEqual(defaultSettings("linux"));
  });

  test("tool logins: known services with a date, and only the name", async () => {
    const at = "2026-01-15T09:30:00Z";
    const text = JSON.stringify({ toolLogins: { github: { who: "octocat", at, token: "x" }, gitlab: { at }, depot: { who: 3, at }, doppler: "x" } });
    expect((await readSettings(await settingsFile(text), "darwin")).toolLogins).toEqual({ github: { who: "octocat", at }, depot: { at } });
    expect((await readSettings(await settingsFile('{"toolLogins":[1]}'), "darwin")).toolLogins).toEqual({});
  });

  test("AWS file paths: trimmed strings kept, anything else is the default", async () => {
    const path = await settingsFile(JSON.stringify({ awsConfigFile: "  ~/aws-test/config ", awsCredentialsFile: 42 }));
    expect(await readSettings(path, "linux")).toMatchObject({ awsConfigFile: "~/aws-test/config", awsCredentialsFile: null });
    const blank = await settingsFile(JSON.stringify({ awsConfigFile: "   " }));
    expect((await readSettings(blank, "linux")).awsConfigFile).toBeNull();
  });

  test("terminal: a known choice is kept", async () => {
    const path = await settingsFile(JSON.stringify({ terminal: "iterm" }));
    expect(await readSettings(path, "darwin")).toMatchObject({ terminal: "iterm" });
    const bad = await settingsFile(JSON.stringify({ terminal: "xterm" }));
    expect(await readSettings(bad, "linux")).toMatchObject({ terminal: "auto" });
  });
});
