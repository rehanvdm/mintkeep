// The entry's presence is the setting: macOS a LaunchAgent, Linux an XDG autostart entry, Windows a value under
// HKCU\...\Run.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Env } from "./env";

export interface LoginItemOptions {
  platform: NodeJS.Platform;
  home: string;
  env: Env;
  /** ["open", "-a", bundle] on macOS, [launcher] elsewhere. */
  launch: string[];
  customDataDir?: string;
  reg?: (args: string[]) => Promise<{ code: number; stdout: string }>;
}

export interface LoginItem {
  readonly location: string;
  isOn(): Promise<boolean>;
  set(on: boolean): Promise<void>;
}

const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";

const xmlEscape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** The quoting from the .desktop spec. */
const desktopArg = (s: string) => (/^[\w./=:+-]+$/.test(s) ? s : `"${s.replace(/(["`$\\])/g, "\\$1")}"`);
const winArg = (s: string) => (/^[^\s"]+$/.test(s) ? s : `"${s.replace(/"/g, '\\"')}"`);

function launchArgs(o: LoginItemOptions): string[] {
  if (!o.customDataDir) return o.launch;
  if (o.launch[0] === "open") return ["open", "-n", "--env", `MINTKEEP_DATA_DIR=${o.customDataDir}`, ...o.launch.slice(1)];
  return ["/usr/bin/env", `MINTKEEP_DATA_DIR=${o.customDataDir}`, ...o.launch];
}

export function launchAgentPlist(label: string, args: string[]): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key>",
    `  <string>${xmlEscape(label)}</string>`,
    "  <key>ProgramArguments</key>",
    "  <array>",
    ...args.map((a) => `    <string>${xmlEscape(a)}</string>`),
    "  </array>",
    "  <key>RunAtLoad</key>",
    "  <true/>",
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

export function autostartDesktop(name: string, args: string[]): string {
  return ["[Desktop Entry]", "Type=Application", `Name=${name}`, `Exec=${args.map(desktopArg).join(" ")}`, "X-GNOME-Autostart-enabled=true", "NoDisplay=true", ""].join("\n");
}

export function windowsRunValue(launch: string[], customDataDir?: string): string {
  const cmd = launch.map(winArg).join(" ");
  return customDataDir ? `cmd.exe /c set "MINTKEEP_DATA_DIR=${customDataDir}" && start "" ${cmd}` : cmd;
}

function runReg(args: string[]): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve) =>
    execFile("reg.exe", args, { windowsHide: true }, (err, stdout) => resolve({ code: err ? Number((err as { code?: unknown }).code ?? 1) || 1 : 0, stdout })),
  );
}

const exists = (p: string) => access(p).then(
  () => true,
  () => false,
);

export function createLoginItem(o: LoginItemOptions): LoginItem {
  const suffix = o.customDataDir ? `-${createHash("sha1").update(o.customDataDir).digest("hex").slice(0, 8)}` : "";
  const args = launchArgs(o);

  if (o.platform === "win32") {
    const name = `MintKeep${suffix}`;
    const reg = o.reg ?? runReg;
    return {
      location: `${RUN_KEY}\\${name}`,
      async isOn() {
        return (await reg(["query", RUN_KEY, "/v", name])).code === 0;
      },
      async set(on) {
        const r = on
          ? await reg(["add", RUN_KEY, "/v", name, "/t", "REG_SZ", "/d", windowsRunValue(o.launch, o.customDataDir), "/f"])
          : await reg(["delete", RUN_KEY, "/v", name, "/f"]);
        // Deleting a value that isn't there fails; that's "off" already.
        if (r.code !== 0 && on) throw new Error("reg.exe couldn't add the startup entry");
      },
    };
  }

  const file =
    o.platform === "darwin"
      ? join(o.home, "Library", "LaunchAgents", `dev.mintkeep.app${suffix}.plist`)
      : join(o.env.XDG_CONFIG_HOME || join(o.home, ".config"), "autostart", `mintkeep${suffix}.desktop`);
  const content = o.platform === "darwin" ? launchAgentPlist(`dev.mintkeep.app${suffix}`, args) : autostartDesktop("MintKeep", args);
  return {
    location: file,
    isOn: () => exists(file),
    async set(on) {
      if (!on) return rm(file, { force: true });
      await mkdir(dirname(file), { recursive: true });
      // Rewritten when it differs: the app may have moved since it was turned on.
      if ((await readFile(file, "utf8").catch(() => undefined)) !== content) await writeFile(file, content, { mode: 0o644 });
    },
  };
}
