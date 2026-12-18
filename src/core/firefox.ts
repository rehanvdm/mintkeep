import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import type { Env } from "./env";

/** On macOS these are app bundles. */
export function firefoxCandidates(env: Env, platform: NodeJS.Platform, home: string): string[] {
  if (env.MINTKEEP_FIREFOX) return [env.MINTKEEP_FIREFOX];
  if (platform === "darwin") {
    const apps = ["Firefox.app", "Firefox Developer Edition.app", "Firefox Nightly.app"];
    return [...apps.map((a) => join("/Applications", a)), ...apps.map((a) => join(home, "Applications", a))];
  }
  if (platform === "win32") {
    const roots = [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA].filter((r): r is string => Boolean(r));
    const folders = ["Mozilla Firefox", "Firefox Developer Edition", "Firefox Nightly"];
    return [...roots, "C:\\Program Files"].flatMap((r) => folders.map((f) => join(r, f, "firefox.exe")));
  }
  // GUI apps often get a minimal PATH, so check the usual places too.
  const onPath = (env.PATH ?? "").split(delimiter).filter(Boolean).map((d) => join(d, "firefox"));
  return [
    ...onPath,
    "/usr/bin/firefox",
    "/snap/bin/firefox",
    "/usr/lib/firefox/firefox",
    "/var/lib/flatpak/exports/bin/org.mozilla.firefox",
    join(home, ".local", "share", "flatpak", "exports", "bin", "org.mozilla.firefox"),
  ];
}

export function findFirefox(
  env: Env,
  platform: NodeJS.Platform,
  home: string,
  exists: (p: string) => boolean = existsSync,
  override?: string | null,
): string | undefined {
  if (override) return exists(override) ? override : undefined;
  return firefoxCandidates(env, platform, home).find((p) => exists(p));
}

export function firefoxCommand(firefox: string, platform: NodeJS.Platform, link: string): { cmd: string; args: string[] } {
  if (platform === "darwin" && firefox.endsWith(".app")) return { cmd: "open", args: ["-a", firefox, link] };
  return { cmd: firefox, args: [link] };
}

export function openInFirefox(firefox: string, platform: NodeJS.Platform, link: string): Promise<boolean> {
  const { cmd, args } = firefoxCommand(firefox, platform, link);
  return new Promise((resolve) => {
    try {
      const child = spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: true });
      child.once("error", () => resolve(false));
      child.once("spawn", () => {
        child.unref();
        resolve(true);
      });
    } catch {
      resolve(false);
    }
  });
}
