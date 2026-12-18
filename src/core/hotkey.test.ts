import { describe, expect, test } from "bun:test";
import { createHotkey } from "./hotkey";

function fakeShell(taken: string[] = []) {
  const shell = { active: null as string | null };
  const register = (accelerator: string | null) => {
    shell.active = null;
    if (accelerator && taken.includes(accelerator)) return false;
    shell.active = accelerator;
    return true;
  };
  return { shell, register };
}

describe("createHotkey", () => {
  test("start registers the saved hotkey; one another app holds is reported", () => {
    const ok = fakeShell();
    const h = createHotkey(ok.register);
    h.start("Alt+K");
    expect(ok.shell.active).toBe("Alt+K");
    expect(h.problem()).toBeUndefined();

    const taken = fakeShell(["Alt+K"]);
    const t = createHotkey(taken.register);
    t.start("Alt+K");
    expect(t.problem()).toMatch(/Another app already uses this shortcut/);
    t.start(null);
  });

  test("change: a taken one puts the old one back; a free one clears the start problem", () => {
    const { shell, register } = fakeShell(["Alt+J", "Alt+K"]);
    const h = createHotkey(register);
    h.start("Alt+K");
    expect(h.change("Alt+K", "Alt+K")).toBeUndefined();
    expect(h.problem()).toBeDefined();
    h.start(null);
    expect(h.change("Alt+L", "Alt+J")).toMatchObject({ ok: false, code: "hotkey_taken" });
    expect(shell.active).toBe("Alt+L");
    expect(h.change("Alt+L", "Alt+M")).toBeUndefined();
    expect(shell.active).toBe("Alt+M");
    expect(h.problem()).toBeUndefined();
    h.restore("Alt+L");
    expect(shell.active).toBe("Alt+L");
    expect(h.change("Alt+L", null)).toBeUndefined();
    expect(shell.active).toBeNull();
  });

  test("without a shell hotkey, changes are refused", () => {
    const h = createHotkey(undefined);
    expect(h.supported).toBe(false);
    expect(h.change(null, "Alt+K")).toMatchObject({ ok: false, code: "invalid" });
    h.start("Alt+K");
    expect(h.problem()).toBeUndefined();
  });
});
