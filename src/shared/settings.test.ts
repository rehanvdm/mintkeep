import { describe, expect, test } from "bun:test";
import { grantButtons } from "./agents";
import { acceleratorFromKey, hotkeyKeys, isHotkey, opensInFirefox, settingsUpdate } from "./settings";
import type { SettingsUpdate } from "./types";

describe("settingsUpdate", () => {
  test("keeps only what the UI may change, and only the ones given", () => {
    expect(settingsUpdate({ clipboardLinks: false })).toEqual({ ok: true, update: { clipboardLinks: false } });
    const sneaky = { clipboardLinks: true, autoLockMinutes: -5 } as SettingsUpdate;
    expect(settingsUpdate(sneaky)).toEqual({ ok: true, update: { clipboardLinks: true } });
  });

  test("refuses unknown values; the old browser choice is gone", () => {
    expect(settingsUpdate({ clipboardLinks: "yes" as never })).toMatchObject({ ok: false, code: "invalid" });
    expect(settingsUpdate({ browser: "firefox-container" } as SettingsUpdate)).toEqual({ ok: true, update: {} });
  });

  test("console browser: only the check itself can say that the add-on works", () => {
    for (const consoleBrowser of ["ask", "default", "firefox-plain"] as const) expect(settingsUpdate({ consoleBrowser })).toEqual({ ok: true, update: { consoleBrowser } });
    for (const consoleBrowser of ["firefox", "chrome"]) expect(settingsUpdate({ consoleBrowser: consoleBrowser as never })).toMatchObject({ ok: false, code: "invalid" });
  });

  test("the console opens in Firefox when it's set up and still there", () => {
    const firefoxPath = "/Applications/Firefox.app";
    expect(opensInFirefox({ firefoxPath, consoleBrowser: "firefox" })).toBe(true);
    expect(opensInFirefox({ firefoxPath, consoleBrowser: "firefox-plain" })).toBe(true);
    expect(opensInFirefox({ firefoxPath, consoleBrowser: "ask" })).toBe(false);
    expect(opensInFirefox({ firefoxPath, consoleBrowser: "default" })).toBe(false);
    expect(opensInFirefox({ consoleBrowser: "firefox" })).toBe(false);
  });

  test("env shell, hotkey and auto-update", () => {
    expect(settingsUpdate({ envShell: "fish", hotkey: null, autoUpdate: false })).toEqual({
      ok: true,
      update: { envShell: "fish", hotkey: null, autoUpdate: false },
    });
    expect(settingsUpdate({ envShell: "tcsh" as never })).toMatchObject({ code: "invalid" });
    expect(settingsUpdate({ hotkey: "K" })).toMatchObject({ code: "invalid" });
  });

  test("row click", () => {
    expect(settingsUpdate({ rowClick: "console" })).toEqual({ ok: true, update: { rowClick: "console" } });
    expect(settingsUpdate({ rowClick: "start" as never })).toMatchObject({ code: "invalid" });
  });

  test("the guard hook switch", () => {
    expect(settingsUpdate({ guardHook: false })).toEqual({ ok: true, update: { guardHook: false } });
    expect(settingsUpdate({ guardHook: "off" as never })).toMatchObject({ code: "invalid" });
  });

  test("the agents' security switches can't be saved as settings", () => {
    expect(settingsUpdate({ agentScopedOnly: false } as never)).toEqual({ ok: true, update: {} });
  });

  test("hotkeys need a real modifier and one known key", () => {
    const ok = ["CommandOrControl+Shift+Space", "Alt+K", "Control+Alt+F12", "Super+/", "Command+Shift+1"];
    const bad = ["Shift+K", "K", "Alt+Alt+K", "Alt+Hyper+K", "Alt+", "Alt+KK", "Alt+F25", "", 5];
    expect(ok.map(isHotkey)).toEqual(ok.map(() => true));
    expect(bad.map(isHotkey)).toEqual(bad.map(() => false));
    expect(hotkeyKeys("CommandOrControl+Shift+Space", true)).toEqual(["⌘", "⇧", "Space"]);
    expect(hotkeyKeys("CommandOrControl+Alt+K", false)).toEqual(["Ctrl", "Alt", "K"]);
  });

  test("key presses become accelerators", () => {
    const k = (code: string, mods: Partial<Record<"metaKey" | "ctrlKey" | "altKey" | "shiftKey", boolean>> = {}) => ({
      code,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      ...mods,
    });
    expect(acceleratorFromKey(k("Space", { metaKey: true, shiftKey: true }), true)).toBe("CommandOrControl+Shift+Space");
    expect(acceleratorFromKey(k("KeyK", { ctrlKey: true, altKey: true }), false)).toBe("CommandOrControl+Alt+K");
    expect(acceleratorFromKey(k("KeyK", { ctrlKey: true, altKey: true }), true)).toBe("Control+Alt+K");
    expect(acceleratorFromKey(k("Digit1", { metaKey: true }), false)).toBe("Super+1");
    expect(acceleratorFromKey(k("Slash", { altKey: true }), true)).toBe("Alt+/");
    expect(acceleratorFromKey(k("ShiftLeft", { shiftKey: true }), true)).toBeUndefined();
    expect(isHotkey(acceleratorFromKey(k("KeyK", { shiftKey: true }), true))).toBe(false);
  });
});

describe("agent default answer", () => {
  test("saves a known answer only", () => {
    expect(settingsUpdate({ agentDefaultGrant: "hour" })).toEqual({ ok: true, update: { agentDefaultGrant: "hour" } });
    expect(settingsUpdate({ agentDefaultGrant: "forever" as never })).toMatchObject({ ok: false, code: "invalid" });
  });

  test("the default answer is the last button; session falls back to 10 min without a session", () => {
    expect(grantButtons("once", true)).toEqual(["session", "hour", "once"]);
    expect(grantButtons("hour", true)).toEqual(["session", "once", "hour"]);
    expect(grantButtons("session", true)).toEqual(["hour", "once", "session"]);
    expect(grantButtons("hour", false)).toEqual(["once", "hour"]);
    expect(grantButtons("session", false)).toEqual(["hour", "once"]);
  });
});
