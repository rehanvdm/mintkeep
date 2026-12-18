import { existsSync } from "node:fs";
import { delimiter, join, win32 } from "node:path";
import { TERMINALS, type TerminalChoice } from "../../shared/terminal";
import type { Env } from "../env";

export interface TerminalContext {
  env: Env;
  platform: NodeJS.Platform;
  home: string;
  exists?: (path: string) => boolean;
}

export type Concrete = Exclude<TerminalChoice, "auto" | "custom">;

const MAC_APPS: Partial<Record<Concrete, { app: string; bin?: string }>> = {
  iterm: { app: "iTerm.app" },
  ghostty: { app: "Ghostty.app" },
  wezterm: { app: "WezTerm.app", bin: "wezterm" },
  kitty: { app: "kitty.app", bin: "kitty" },
  alacritty: { app: "Alacritty.app", bin: "alacritty" },
};
export const LINUX_BINS: Partial<Record<Concrete, string>> = {
  ghostty: "ghostty",
  wezterm: "wezterm",
  kitty: "kitty",
  alacritty: "alacritty",
  "gnome-terminal": "gnome-terminal",
  konsole: "konsole",
};
export const LINUX_AUTO = ["x-terminal-emulator", "gnome-terminal", "konsole", "kitty", "alacritty", "wezterm", "ghostty", "xterm"];

export function onPath(ctx: TerminalContext, name: string): string | undefined {
  const exists = ctx.exists ?? existsSync;
  // GUI apps often get a minimal PATH, so check the usual places too.
  const dirs = [...(ctx.env.PATH ?? "").split(delimiter), "/usr/bin", "/usr/local/bin", "/opt/homebrew/bin", "/snap/bin", join(ctx.home, ".local", "bin")];
  return dirs.filter(Boolean).map((d) => join(d, name)).find((p) => exists(p));
}

function macApp(ctx: TerminalContext, app: string): string | undefined {
  const exists = ctx.exists ?? existsSync;
  return [join("/Applications", app), join(ctx.home, "Applications", app)].find((p) => exists(p));
}

function winExe(ctx: TerminalContext, id: Concrete): string | undefined {
  const exists = ctx.exists ?? existsSync;
  const join = win32.join;
  const local = ctx.env.LOCALAPPDATA ?? join(ctx.home, "AppData", "Local");
  const programs = [ctx.env.ProgramFiles, "C:\\Program Files"].filter((p): p is string => Boolean(p));
  const candidates: Partial<Record<Concrete, string[]>> = {
    "windows-terminal": [join(local, "Microsoft", "WindowsApps", "wt.exe")],
    wezterm: programs.map((p) => join(p, "WezTerm", "wezterm.exe")),
    alacritty: programs.map((p) => join(p, "Alacritty", "alacritty.exe")),
  };
  return candidates[id]?.find((p) => exists(p));
}

/** Terminal.app and PowerShell are always there. */
export function findTerminal(id: Concrete, ctx: TerminalContext): string | undefined {
  if (!TERMINALS.find((t) => t.id === id)?.platforms.includes(ctx.platform)) return undefined;
  if (ctx.platform === "darwin") {
    if (id === "terminal") return "Terminal";
    const m = MAC_APPS[id];
    return m && macApp(ctx, m.app);
  }
  if (ctx.platform === "win32") return id === "powershell" ? "powershell.exe" : winExe(ctx, id);
  const bin = LINUX_BINS[id];
  return bin && onPath(ctx, bin);
}

