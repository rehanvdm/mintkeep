import { describe, expect, test } from "bun:test";
import { isTicket, terminalCommandProblem } from "../../shared/terminal";
import { settingsUpdate } from "../../shared/settings";
import type { ProfileSummary } from "../../shared/types";
import type { AwsCli, DetectedCli } from "../awsCli";
import { parseRequest } from "../ipc/protocol";
import type { TerminalContext } from "./detect";
import { innerCommand, resolveTerminal, shellLine, terminalOptions } from "./launch";
import { createTicketStore, openTerminal, type OpenTerminalDeps } from "./open";

const TICKET = "ab".repeat(24);
const TOOL = "/Users/me/.local/bin/mintkeep";
const ctx = (platform: NodeJS.Platform, installed: string[] = [], env: Record<string, string> = {}): TerminalContext => ({
  env: { PATH: "/usr/bin", ...env },
  platform,
  home: "/Users/me",
  exists: (p) => installed.includes(p),
});
const built = (r: ReturnType<typeof resolveTerminal>, inner = innerCommand(TOOL, TICKET, "darwin")) => {
  if (!r.ok) throw new Error(r.message);
  return r.build(inner);
};

// These expect macOS / Linux paths or programs; Windows can't provide them.
const posixTest = test.skipIf(process.platform === "win32");

describe("inner command", () => {
  test("posix: the shim's `shell` command (it swaps the ticket and execs the user's shell), nothing else to read", () => {
    expect(innerCommand(TOOL, TICKET, "linux")).toEqual([TOOL, "shell", "--ticket", TICKET]);
    expect(shellLine(innerCommand("/Users/me/My Data/bin/mintkeep", TICKET, "darwin"))).toBe(`'/Users/me/My Data/bin/mintkeep' shell --ticket ${TICKET}`);
  });

  test("windows: PowerShell with an encoded command (no quoting to get wrong)", () => {
    const inner = innerCommand("C:\\Users\\o'neil\\mintkeep.cmd", TICKET, "win32");
    expect(inner.slice(0, 4)).toEqual(["powershell.exe", "-NoExit", "-NoLogo", "-EncodedCommand"]);
    expect(Buffer.from(inner[4]!, "base64").toString("utf16le")).toBe(
      `& 'C:\\Users\\o''neil\\mintkeep.cmd' env --ticket ${TICKET} --shell powershell | Out-String | Invoke-Expression`,
    );
  });

  test("shellLine quotes only what needs it", () => {
    expect(shellLine(["/bin/sh", "-c", "echo 'hi'"])).toBe(`/bin/sh -c 'echo '\\''hi'\\'''`);
  });
});

describe("terminals", () => {
  test("macOS: Automatic = Terminal via AppleScript, typed with a leading space; waits for osascript", () => {
    const spec = built(resolveTerminal("auto", null, ctx("darwin")));
    expect(spec.cmd).toBe("osascript");
    expect(spec.wait).toBe(true);
    expect(spec.args).toEqual([
      "-e",
      'tell application "Terminal"',
      "-e",
      `do script " exec ${TOOL} shell --ticket ${TICKET}"`,
      "-e",
      "activate",
      "-e",
      "end tell",
    ]);
  });

  posixTest("macOS: iTerm2 writes the line into a new window; app-bundle terminals run their binary", () => {
    const mac = ctx("darwin", ["/Applications/iTerm.app", "/Users/me/Applications/kitty.app", "/Applications/WezTerm.app", "/Applications/Ghostty.app", "/Applications/Alacritty.app"]);
    const iterm = built(resolveTerminal("iterm", null, mac));
    expect(iterm.cmd).toBe("osascript");
    expect(iterm.args.join("\n")).toContain(`tell current session of w to write text " exec ${TOOL} shell --ticket ${TICKET}"`);
    const inner = innerCommand(TOOL, TICKET, "darwin");
    expect(built(resolveTerminal("kitty", null, mac))).toEqual({ cmd: "/Users/me/Applications/kitty.app/Contents/MacOS/kitty", args: inner });
    expect(built(resolveTerminal("wezterm", null, mac))).toEqual({ cmd: "/Applications/WezTerm.app/Contents/MacOS/wezterm", args: ["start", "--", ...inner] });
    expect(built(resolveTerminal("alacritty", null, mac))).toEqual({ cmd: "/Applications/Alacritty.app/Contents/MacOS/alacritty", args: ["-e", ...inner] });
    expect(built(resolveTerminal("ghostty", null, mac))).toEqual({ cmd: "open", args: ["-na", "/Applications/Ghostty.app", "--args", "-e", ...inner] });
  });

  test("a terminal that isn't installed (or not on this OS) is an error, not a guess", () => {
    expect(resolveTerminal("iterm", null, ctx("darwin"))).toEqual({ ok: false, message: "iTerm2 wasn't found. Choose another terminal in Settings." });
    expect(resolveTerminal("konsole", null, ctx("darwin", ["/usr/bin/konsole"]))).toMatchObject({ ok: false });
    expect(resolveTerminal("auto", null, ctx("linux"))).toEqual({ ok: false, message: "No terminal app was found. Choose one in Settings → Terminal." });
  });

  posixTest("Linux: Automatic prefers x-terminal-emulator, then the usual ones (also outside a minimal PATH)", () => {
    const inner = innerCommand(TOOL, TICKET, "linux");
    expect(built(resolveTerminal("auto", null, ctx("linux", ["/usr/bin/x-terminal-emulator", "/usr/bin/konsole"])), inner)).toEqual({
      cmd: "/usr/bin/x-terminal-emulator",
      args: ["-e", ...inner],
    });
    expect(built(resolveTerminal("auto", null, ctx("linux", ["/usr/bin/gnome-terminal"])), inner)).toEqual({ cmd: "/usr/bin/gnome-terminal", args: ["--", ...inner] });
    expect(built(resolveTerminal("konsole", null, ctx("linux", ["/snap/bin/konsole"])), inner)).toEqual({ cmd: "/snap/bin/konsole", args: ["-e", ...inner] });
  });

  test("Windows: Windows Terminal when installed, else PowerShell in its own console", () => {
    const inner = innerCommand("C:\\mk.cmd", TICKET, "win32");
    const wt = "C:\\L\\Microsoft\\WindowsApps\\wt.exe";
    const withWt = ctx("win32", [wt], { LOCALAPPDATA: "C:\\L" });
    expect(built(resolveTerminal("auto", null, withWt), inner)).toEqual({ cmd: wt, args: ["-w", "new", ...inner] });
    expect(built(resolveTerminal("auto", null, ctx("win32", [], { LOCALAPPDATA: "C:\\L" })), inner)).toEqual({ cmd: "powershell.exe", args: inner.slice(1), newConsole: true });
  });

  test("custom: {cmd} replaced by the quoted command, run through the shell; needs {cmd}", () => {
    const inner = innerCommand(TOOL, TICKET, "linux");
    expect(built(resolveTerminal("custom", "foot --title cg -e {cmd}", ctx("linux")), inner)).toEqual({
      cmd: `foot --title cg -e ${shellLine(inner)}`,
      args: [],
      shell: true,
    });
    expect(resolveTerminal("custom", null, ctx("linux"))).toMatchObject({ ok: false, message: expect.stringContaining("Settings → Terminal") });
    expect(terminalCommandProblem("foot -e")).toContain("{cmd}");
    expect(terminalCommandProblem("a {cmd}\nb")).toBe("Use a single line.");
    expect(terminalCommandProblem("foot -e {cmd}")).toBeUndefined();
  });

  posixTest("Settings' list: this OS's terminals, which are installed, and what Automatic picks", () => {
    expect(terminalOptions(ctx("darwin", ["/Applications/iTerm.app"]))).toEqual([
      { id: "auto", label: "Automatic (Terminal)", found: true },
      { id: "terminal", label: "Terminal", found: true },
      { id: "iterm", label: "iTerm2", found: true },
      { id: "ghostty", label: "Ghostty", found: false },
      { id: "wezterm", label: "WezTerm", found: false },
      { id: "kitty", label: "kitty", found: false },
      { id: "alacritty", label: "Alacritty", found: false },
      { id: "custom", label: "Custom command", found: true },
    ]);
    expect(terminalOptions(ctx("linux")).map((o) => o.id)).toEqual(["auto", "ghostty", "wezterm", "kitty", "alacritty", "gnome-terminal", "konsole", "custom"]);
  });

  test("settings: a custom terminal needs a command, now or saved before", () => {
    expect(settingsUpdate({ terminal: "custom" })).toMatchObject({ ok: false, code: "invalid" });
    expect(settingsUpdate({ terminal: "custom" }, "foot -e {cmd}")).toEqual({ ok: true, update: { terminal: "custom" } });
    expect(settingsUpdate({ terminal: "custom", terminalCommand: " foot -e {cmd} " })).toEqual({ ok: true, update: { terminal: "custom", terminalCommand: "foot -e {cmd}" } });
    expect(settingsUpdate({ terminalCommand: "foot" })).toMatchObject({ ok: false, code: "invalid" });
    expect(settingsUpdate({ terminal: "xterm" as never })).toMatchObject({ ok: false, code: "invalid" });
  });
});

describe("tickets", () => {
  test("used once; expire; revocable; 48 hex characters", () => {
    let t = 0;
    const store = createTicketStore({ now: () => t, ttlMs: 1000 });
    const grant = { profile: "p", creds: { accessKeyId: "ASIAFIXTUREFAKE00001", secretAccessKey: "fixture-fake", sessionToken: "fixture-fake-token" } };
    const a = store.issue(grant);
    expect(isTicket(a)).toBe(true);
    expect(store.take(a)).toEqual(grant);
    expect(store.take(a)).toBeUndefined();
    const b = store.issue(grant);
    t = 1000;
    expect(store.take(b)).toBeUndefined();
    const c = store.issue(grant);
    store.revoke(c);
    expect(store.take(c)).toBeUndefined();
    expect(store.size()).toBe(0);
  });

  test("the socket only accepts a well-formed ticket and a known shell", () => {
    expect(parseRequest(JSON.stringify({ v: 1, token: "t", op: "terminal-env", ticket: TICKET, shell: "fish" }))).toEqual({
      v: 1,
      token: "t",
      op: "terminal-env",
      ticket: TICKET,
      shell: "fish",
    });
    expect(parseRequest(JSON.stringify({ v: 1, token: "t", op: "terminal-env", ticket: "../x", shell: "posix" }))).toBeUndefined();
    expect(parseRequest(JSON.stringify({ v: 1, token: "t", op: "terminal-env", ticket: TICKET, shell: "tcsh" }))).toBeUndefined();
  });
});

describe("openTerminal", () => {
  const profile = { name: "prod", kind: "sso", region: "eu-west-1", canOpenConsole: true } as ProfileSummary;
  const cliCalls: string[][] = [];
  const awsCli: AwsCli = {
    path: "/stub/aws",
    async run(args) {
      cliCalls.push(args);
      return {
        code: 0,
        stderr: "",
        stdout: JSON.stringify({ AccessKeyId: "ASIAFIXTUREFAKE00001", SecretAccessKey: "fixture-fake", SessionToken: "fixture-fake-token", Expiration: "2030-01-01T00:00:00Z" }),
      };
    },
  };
  const cli: DetectedCli = { status: { status: "ok", version: "2.31.0", path: "/stub/aws" }, cli: awsCli };
  const deps = (over: Partial<OpenTerminalDeps> = {}) => {
    const tickets = createTicketStore();
    const started: string[] = [];
    const d: OpenTerminalDeps = {
      cli,
      profiles: [profile],
      vaultCredentials: async () => ({ ok: false, code: "cancelled", message: "no" }),
      tickets,
      terminal: async () => ({ ok: true, name: "Terminal", start: async (t) => (started.push(t), { ok: true }) }),
      ...over,
    };
    return { d, tickets, started };
  };

  test("gets the credentials, issues a ticket for them and starts the terminal with only the ticket", async () => {
    const { d, tickets, started } = deps();
    expect(await openTerminal({ profile: "prod" }, d)).toEqual({ ok: true, terminal: "Terminal", expiresAt: "2030-01-01T00:00:00.000Z" });
    expect(started).toHaveLength(1);
    expect(tickets.take(started[0]!)).toEqual({
      profile: "prod",
      region: "eu-west-1",
      creds: { accessKeyId: "ASIAFIXTUREFAKE00001", secretAccessKey: "fixture-fake", sessionToken: "fixture-fake-token", expiration: "2030-01-01T00:00:00.000Z" },
    });
  });

  test("no terminal: fails before any credentials are fetched", async () => {
    cliCalls.length = 0;
    const { d } = deps({ terminal: async () => ({ ok: false, message: "iTerm2 wasn't found." }) });
    expect(await openTerminal({ profile: "prod" }, d)).toEqual({ ok: false, code: "terminal_failed", message: "iTerm2 wasn't found." });
    expect(cliCalls).toEqual([]);
  });

  test("a terminal that doesn't start leaves no ticket behind; unknown profiles fail", async () => {
    const { d, tickets } = deps({ terminal: async () => ({ ok: true, name: "Terminal", start: async () => ({ ok: false, message: "Couldn't open Terminal." }) }) });
    expect(await openTerminal({ profile: "prod" }, d)).toEqual({ ok: false, code: "terminal_failed", message: "Couldn't open Terminal." });
    expect(tickets.size()).toBe(0);
    expect(await openTerminal({ profile: "nope" }, d)).toMatchObject({ ok: false, code: "profile_not_found" });
  });
});
