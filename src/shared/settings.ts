import { isAgentGrant } from "./agents";
import { isEnvShell } from "./envVars";
import { isTerminalChoice, terminalCommandProblem } from "./terminal";
import type { FailureOf, SettingsUpdate } from "./types";

export const ROW_CLICKS = ["none", "terminal", "console"] as const;
export type RowClick = (typeof ROW_CLICKS)[number];
export const isRowClick = (v: unknown): v is RowClick => (ROW_CLICKS as readonly unknown[]).includes(v);

const MODIFIERS = ["CommandOrControl", "Command", "Control", "Alt", "Shift", "Super"] as const;
const KEY = /^(?:[A-Z0-9]|F(?:[1-9]|1[0-9]|2[0-4])|Space|Enter|Tab|Up|Down|Left|Right|[,./;'[\]\\`=-])$/;

export function isHotkey(v: unknown): v is string {
  if (typeof v !== "string") return false;
  const parts = v.split("+");
  // "+" itself isn't a key we accept, so splitting on it is safe.
  const key = parts.pop()!;
  if (!KEY.test(key) || parts.length === 0) return false;
  if (new Set(parts).size !== parts.length || !parts.every((m) => (MODIFIERS as readonly string[]).includes(m))) return false;
  return parts.some((m) => m !== "Shift");
}

/** "CommandOrControl+Shift+Space" → ["⌘", "⇧", "Space"] on a Mac, ["Ctrl", "Shift", "Space"] elsewhere. */
export function hotkeyKeys(accelerator: string, mac: boolean): string[] {
  const names: Record<string, [string, string]> = {
    CommandOrControl: ["⌘", "Ctrl"],
    Command: ["⌘", "Win"],
    Control: ["⌃", "Ctrl"],
    Alt: ["⌥", "Alt"],
    Shift: ["⇧", "Shift"],
    Super: ["⌘", "Win"],
  };
  return accelerator.split("+").map((p) => names[p]?.[mac ? 0 : 1] ?? p);
}

/**
 * Where the console opens. "ask": not chosen yet, so the Firefox setup dialog shows first. "firefox": the
 * container add-on passed the check. "firefox-plain": Firefox without containers, as the check did not pass.
 */
export const CONSOLE_BROWSERS = ["ask", "default", "firefox", "firefox-plain"] as const;
export type ConsoleBrowserChoice = (typeof CONSOLE_BROWSERS)[number];
export const isConsoleBrowser = (v: unknown): v is ConsoleBrowserChoice => (CONSOLE_BROWSERS as readonly unknown[]).includes(v);

export const choseFirefox = (c: ConsoleBrowserChoice) => c === "firefox" || c === "firefox-plain";

export const opensInFirefox = (s: { firefoxPath?: string; consoleBrowser: ConsoleBrowserChoice }) =>
  Boolean(s.firefoxPath) && choseFirefox(s.consoleBrowser);

type Check = (v: unknown) => string | undefined;
const known = (is: (v: unknown) => boolean, message: string): Check => (v) => (is(v) ? undefined : message);
const onOff = known((v) => typeof v === "boolean", "Expected on or off.");

/** The type makes a new setting need a check. */
const CHECKS: { [K in keyof SettingsUpdate]-?: Check } = {
  clipboardLinks: onOff,
  autoUpdate: onOff,
  promptSound: onOff,
  promptBadge: onOff,
  guardHook: onOff,
  // Only the check itself saves "firefox".
  consoleBrowser: known((v) => isConsoleBrowser(v) && v !== "firefox", "Unknown browser."),
  agentDefaultGrant: known(isAgentGrant, "Unknown answer."),
  envShell: known(isEnvShell, "Unknown shell."),
  rowClick: known(isRowClick, "Unknown row click."),
  terminal: known(isTerminalChoice, "Unknown terminal."),
  terminalCommand: terminalCommandProblem,
  hotkey: known((v) => v === null || isHotkey(v), "Use at least one of ⌘ / Ctrl / ⌥ / Alt plus a key."),
};

/** Keeps only the fields given. Auto-lock has its own endpoint. */
export function settingsUpdate(
  req: SettingsUpdate,
  /** Choosing "custom" needs a command, saved now or before. */
  terminalCommand: string | null = null,
): { ok: true; update: SettingsUpdate } | FailureOf<"invalid"> {
  const invalid = (message: string) => ({ ok: false as const, code: "invalid" as const, message });
  const update: Record<string, unknown> = {};
  for (const key of Object.keys(CHECKS) as (keyof SettingsUpdate)[]) {
    let value: unknown = req[key];
    if (value === undefined) continue;
    if (key === "terminalCommand" && typeof value === "string") value = value.trim();
    const problem = CHECKS[key](value);
    if (problem) return invalid(problem);
    update[key] = value;
  }
  const savedProblem = terminalCommandProblem(terminalCommand);
  if (update.terminal === "custom" && update.terminalCommand === undefined && savedProblem) return invalid(savedProblem);
  return { ok: true, update };
}

const CODE_KEYS: Record<string, string> = {
  Space: "Space",
  Enter: "Enter",
  Tab: "Tab",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  Minus: "-",
  Equal: "=",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Semicolon: ";",
  Quote: "'",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Backquote: "`",
};

/**
 * By physical key (`code`), so ⌥ combinations that type special characters still record the letter. undefined until a
 * non-modifier key is down.
 */
export function acceleratorFromKey(
  e: { code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean },
  mac: boolean,
): string | undefined {
  const key = /^Key[A-Z]$/.test(e.code)
    ? e.code.slice(3)
    : /^Digit\d$/.test(e.code)
      ? e.code.slice(5)
      : /^F\d{1,2}$/.test(e.code)
        ? e.code
        : CODE_KEYS[e.code];
  if (!key) return undefined;
  const mods: string[] = [];
  if (mac ? e.metaKey : e.ctrlKey) mods.push("CommandOrControl");
  if (mac && e.ctrlKey) mods.push("Control");
  if (!mac && e.metaKey) mods.push("Super");
  if (e.altKey) mods.push("Alt");
  if (e.shiftKey) mods.push("Shift");
  return [...mods, key].join("+");
}
