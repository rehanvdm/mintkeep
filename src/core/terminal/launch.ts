// The window runs `mintkeep` with a one-time ticket and swaps it for the credentials over the local socket, so the
// credentials never appear in a command line, file or AppleScript.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { TERMINALS, TERMINAL_PLACEHOLDER, terminalCommandProblem, terminalLabel, type TerminalChoice, type TerminalOption } from "../../shared/terminal";
import { findTerminal, LINUX_AUTO, LINUX_BINS, onPath, type Concrete, type TerminalContext } from "./detect";

/** `wait`: run to the end and fail on a non-zero exit (osascript). `newConsole`: Windows console app. */
export interface LaunchSpec {
  cmd: string;
  args: string[];
  shell?: boolean;
  wait?: boolean;
  newConsole?: boolean;
}

const sq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const asString = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

/**
 * On failure the window stays open with the error. Short on POSIX, because Terminal.app / iTerm2 show the line they
 * type.
 */
export function innerCommand(tool: string, ticket: string, platform: NodeJS.Platform): string[] {
  if (platform === "win32") {
    const ps = `& '${tool.replace(/'/g, "''")}' env --ticket ${ticket} --shell powershell | Out-String | Invoke-Expression`;
    // -EncodedCommand: no quoting rules of cmd, wt or PowerShell to get wrong.
    return ["powershell.exe", "-NoExit", "-NoLogo", "-EncodedCommand", Buffer.from(ps, "utf16le").toString("base64")];
  }
  return [tool, "shell", "--ticket", ticket];
}

/** Terminal.app / iTerm2 type it. A custom command gets it as {cmd}. */
export const shellLine = (inner: string[]) => inner.map((a) => (/^[\w./=-]+$/.test(a) ? a : sq(a))).join(" ");

export function terminalOptions(ctx: TerminalContext): TerminalOption[] {
  const auto = autoTerminal(ctx);
  return [
    { id: "auto", label: auto ? `Automatic (${auto.label})` : "Automatic", found: true },
    ...TERMINALS.filter((t) => t.platforms.includes(ctx.platform)).map((t) => ({ id: t.id, label: t.label, found: Boolean(findTerminal(t.id, ctx)) })),
    { id: "custom", label: terminalLabel("custom"), found: true },
  ];
}

function autoTerminal(ctx: TerminalContext): { label: string; build: (inner: string[]) => LaunchSpec } | undefined {
  if (ctx.platform === "darwin") return { label: "Terminal", build: builder("terminal", "Terminal", ctx) };
  if (ctx.platform === "win32") {
    const wt = findTerminal("windows-terminal", ctx);
    return wt ? { label: "Windows Terminal", build: builder("windows-terminal", wt, ctx) } : { label: "PowerShell", build: builder("powershell", "powershell.exe", ctx) };
  }
  for (const name of LINUX_AUTO) {
    const path = onPath(ctx, name);
    if (!path) continue;
    const id = (Object.entries(LINUX_BINS).find(([, b]) => b === name)?.[0] as Concrete | undefined) ?? undefined;
    const label = id ? terminalLabel(id) : name;
    // x-terminal-emulator and xterm both take -e.
    return { label, build: id ? builder(id, path, ctx) : (inner) => ({ cmd: path, args: ["-e", ...inner] }) };
  }
  return undefined;
}

function builder(id: Concrete, path: string, ctx: TerminalContext): (inner: string[]) => LaunchSpec {
  const mac = ctx.platform === "darwin";
  const bin = (name: string) => (mac ? join(path, "Contents", "MacOS", name) : path);
  switch (id) {
    case "terminal":
      // Typed into a new window's shell; the leading space keeps it out of history where that's set up.
      return (inner) => ({
        cmd: "osascript",
        args: ["-e", 'tell application "Terminal"', "-e", `do script ${asString(` exec ${shellLine(inner)}`)}`, "-e", "activate", "-e", "end tell"],
        wait: true,
      });
    case "iterm":
      return (inner) => ({
        cmd: "osascript",
        args: [
          "-e",
          'tell application "iTerm"',
          "-e",
          "activate",
          "-e",
          "set w to (create window with default profile)",
          "-e",
          `tell current session of w to write text ${asString(` exec ${shellLine(inner)}`)}`,
          "-e",
          "end tell",
        ],
        wait: true,
      });
    case "ghostty":
      return (inner) => (mac ? { cmd: "open", args: ["-na", path, "--args", "-e", ...inner] } : { cmd: path, args: ["-e", ...inner] });
    case "wezterm":
      return (inner) => ({ cmd: bin("wezterm"), args: ["start", "--", ...inner] });
    case "kitty":
      return (inner) => ({ cmd: bin("kitty"), args: inner });
    case "alacritty":
      return (inner) => ({ cmd: bin("alacritty"), args: ["-e", ...inner] });
    case "gnome-terminal":
      return (inner) => ({ cmd: path, args: ["--", ...inner] });
    case "konsole":
      return (inner) => ({ cmd: path, args: ["-e", ...inner] });
    case "windows-terminal":
      return (inner) => ({ cmd: path, args: ["-w", "new", ...inner] });
    case "powershell":
      return (inner) => ({ cmd: inner[0]!, args: inner.slice(1), newConsole: true });
  }
}

export type ResolvedTerminal = { ok: true; name: string; build: (inner: string[]) => LaunchSpec } | { ok: false; message: string };

export function resolveTerminal(choice: TerminalChoice, custom: string | null, ctx: TerminalContext): ResolvedTerminal {
  if (choice === "custom") {
    const problem = terminalCommandProblem(custom);
    if (problem) return { ok: false, message: `${problem} (Settings → Terminal)` };
    return { ok: true, name: "your terminal", build: (inner) => ({ cmd: custom!.split(TERMINAL_PLACEHOLDER).join(shellLine(inner)), args: [], shell: true }) };
  }
  if (choice === "auto") {
    const auto = autoTerminal(ctx);
    return auto ? { ok: true, name: auto.label, build: auto.build } : { ok: false, message: "No terminal app was found. Choose one in Settings → Terminal." };
  }
  const path = findTerminal(choice, ctx);
  if (!path) return { ok: false, message: `${terminalLabel(choice)} wasn't found. Choose another terminal in Settings.` };
  return { ok: true, name: terminalLabel(choice), build: builder(choice, path, ctx) };
}

/** Doesn't wait for the terminal (osascript: waits until it has opened the window). */
export function startTerminal(spec: LaunchSpec, name: string): Promise<{ ok: true } | { ok: false; message: string }> {
  return new Promise((resolve) => {
    const failed = (why?: string) => resolve({ ok: false, message: `Couldn't open ${name}${why ? ` (${why})` : ""}.` });
    try {
      const child = spawn(spec.cmd, spec.args, {
        detached: !spec.wait,
        shell: spec.shell,
        stdio: spec.wait ? ["ignore", "ignore", "pipe"] : "ignore",
        windowsHide: !spec.newConsole,
      });
      child.once("error", (err: NodeJS.ErrnoException) => failed(err.code));
      if (!spec.wait) {
        child.once("spawn", () => {
          child.unref();
          resolve({ ok: true });
        });
        return;
      }
      let stderr = "";
      child.stderr?.setEncoding("utf8").on("data", (d: string) => (stderr += d));
      child.once("close", (code) => {
        if (code === 0) return resolve({ ok: true });
        // -1743: the user (or macOS) didn't allow MintKeep to control the terminal app.
        if (/-1743|not allowed|Not authori[sz]ed/i.test(stderr)) {
          return resolve({
            ok: false,
            message: `macOS didn't let MintKeep control ${name}. Allow it in System Settings → Privacy & Security → Automation.`,
          });
        }
        failed(stderr.trim().split(/\r?\n/).pop()?.slice(0, 200) || `exit ${code}`);
      });
    } catch (err) {
      failed((err as Error).message);
    }
  });
}
