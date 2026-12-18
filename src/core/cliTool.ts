// A tiny shell script (or .cmd) that runs the CLI client with the app's own Bun. `credential_process` lines use its
// absolute path, because GUI apps and IDEs often have a minimal PATH. The app rewrites it on start, so moving the app
// keeps it working.
import { access, constants } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import { writeFileAtomic } from "./awsConfig/write";
import type { Env } from "./env";
import type { CliToolState } from "../shared/types";

/**
 * An app with another data folder gets its own `<data>/bin`, so a test copy never rewrites the command the real
 * profiles use.
 */
export function cliToolPath(env: Env, platform: NodeJS.Platform, home: string, customDataDir?: string): string {
  const win = platform === "win32";
  const dir =
    env.MINTKEEP_BIN_DIR ??
    (customDataDir
      ? join(customDataDir, "bin")
      : win
        ? join(env.LOCALAPPDATA ?? join(home, "AppData", "Local"), "Programs", "MintKeep")
        : join(home, ".local", "bin"));
  return join(dir, win ? "mintkeep.cmd" : "mintkeep");
}

export interface ShimTarget {
  bun: string;
  script: string;
  dataDir: string;
  /** e.g. ["open", "-a", "/Applications/MintKeep.app"] */
  launch?: string[];
}

/**
 * The launch command for an app with another data folder. `open` doesn't pass the environment on and only
 * brings up a copy that already runs, so it gets `-n --env`; a launcher started directly inherits it from the shim.
 */
export function launchFor(launch: string[] | undefined, customDataDir: string | undefined): string[] | undefined {
  if (!launch || !customDataDir || launch[0] !== "open") return launch;
  return ["open", "-n", "--env", `MINTKEEP_DATA_DIR=${customDataDir}`, ...launch.slice(1)];
}

const sh = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export function shimScript(platform: NodeJS.Platform, t: ShimTarget): string {
  const launch = t.launch ? JSON.stringify(t.launch) : undefined;
  if (platform === "win32") {
    // `set "VAR=…"` keeps the JSON's quotes. cmd's own special characters in a path become JSON \u escapes.
    const safe = launch?.replace(/[&|<>^%]/g, (c) => `\\u00${c.charCodeAt(0).toString(16)}`);
    return [
      "@echo off",
      "rem MintKeep command-line tool. The app rewrites it on start.",
      `set "MINTKEEP_DATA_DIR=${t.dataDir}"`,
      ...(safe ? [`set "MINTKEEP_LAUNCH=${safe}"`] : []),
      `"${t.bun}" "${t.script}" %*`,
      "",
    ].join("\r\n");
  }
  const client = `${sh(t.bun)} ${sh(t.script)} "$@"`;
  return [
    "#!/bin/sh",
    "# MintKeep command-line tool. The app rewrites it on start.",
    `MINTKEEP_DATA_DIR=${sh(t.dataDir)}`,
    ...(launch ? [`MINTKEEP_LAUNCH=${sh(launch)}`, "export MINTKEEP_LAUNCH"] : []),
    "export MINTKEEP_DATA_DIR",
    // The CLI button's window: swap the ticket for env vars, then become the user's shell. Done here and not
    // in the client because Bun can't exec, and no Bun process may stay behind the shell.
    'if [ "$1" = shell ]; then',
    // A clean window: Terminal.app / iTerm2 show the line they typed; also clears the scrollback.
    "  [ -t 1 ] && printf '\\033[H\\033[2J\\033[3J'",
    `  if out=$(${client}); then`,
    '    eval "$out"',
    '    exec "${SHELL:-/bin/sh}" -l',
    "  fi",
    "  echo; printf 'Press Enter to close. '; read _",
    "  exit 1",
    "fi",
    `exec ${client}`,
    "",
  ].join("\n");
}

const exists = (p: string, mode = constants.F_OK) => access(p, mode).then(
  () => true,
  () => false,
);

export async function installCliTool(path: string, platform: NodeJS.Platform, target: ShimTarget): Promise<void> {
  await writeFileAtomic(path, shimScript(platform, target), 0o755);
}

export function createCliInstaller(o: { path: string; platform: NodeJS.Platform; env: Env; dataDir: string; customDataDir?: string; target?: Omit<ShimTarget, "dataDir"> }) {
  /** `refreshOnly` leaves an uninstalled command alone. false = nothing written. */
  async function write(refreshOnly: boolean): Promise<boolean> {
    if (!o.target) return false;
    if (refreshOnly && !(await cliToolState(o.path, o.env, o.platform)).installed) return false;
    await installCliTool(o.path, o.platform, { ...o.target, launch: launchFor(o.target.launch, o.customDataDir), dataDir: o.dataDir });
    return true;
  }
  return {
    write,
    async ensure(): Promise<{ ok: true; path: string } | { ok: false; message: string }> {
      try {
        return (await write(false)) ? { ok: true, path: o.path } : { ok: false, message: "This build can't install the mintkeep command." };
      } catch (err) {
        return { ok: false, message: `Couldn't install the mintkeep command at ${o.path} (${(err as NodeJS.ErrnoException).code ?? err}).` };
      }
    },
  };
}

export async function cliToolState(path: string, env: Env, platform: NodeJS.Platform): Promise<CliToolState> {
  const dirs = (env.PATH ?? env.Path ?? "").split(platform === "win32" ? ";" : delimiter).filter(Boolean);
  const dir = dirname(path).replace(/[\\/]+$/, "");
  const norm = (d: string) => (platform === "win32" ? d.toLowerCase() : d).replace(/[\\/]+$/, "");
  return {
    installed: await exists(path, platform === "win32" ? constants.F_OK : constants.X_OK),
    path,
    onPath: dirs.some((d) => norm(d) === norm(dir)),
  };
}
