import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expandHome } from "./awsConfig/load";
import type { Env } from "./env";

export const APP_DIR_NAME = "MintKeep";

/** `~` is allowed in MINTKEEP_DATA_DIR. */
export function appDataDir(env: Env, platform: NodeJS.Platform, home: string): string {
  const chosen = env.MINTKEEP_DATA_DIR?.trim();
  if (chosen) return resolve(expandHome(chosen, home));
  return defaultDataDir(env, platform, home);
}

export function isCustomDataDir(env: Env, platform: NodeJS.Platform, home: string): boolean {
  return Boolean(env.MINTKEEP_DATA_DIR?.trim()) && appDataDir(env, platform, home) !== defaultDataDir(env, platform, home);
}

export function defaultDataDir(env: Env, platform: NodeJS.Platform, home: string): string {
  if (platform === "darwin") return join(home, "Library", "Application Support", APP_DIR_NAME);
  if (platform === "win32") return join(env.APPDATA ?? join(home, "AppData", "Roaming"), APP_DIR_NAME);
  return join(env.XDG_CONFIG_HOME ?? join(home, ".config"), "mintkeep");
}

export interface AppFiles {
  vault: string;
  settings: string;
  meta: string;
  socket: string;
  /** Regenerated on every start. */
  ipcToken: string;
}

/** Unix socket paths are limited to ~104 bytes; past that, use the per-user temp folder. */
const MAX_SOCKET_PATH = 100;

export function appFiles(dataDir: string, platform: NodeJS.Platform): AppFiles {
  const id = createHash("sha1").update(dataDir).digest("hex").slice(0, 12);
  let socket = platform === "win32" ? `\\\\.\\pipe\\mintkeep-${id}` : join(dataDir, "mk.sock");
  if (platform !== "win32" && Buffer.byteLength(socket) > MAX_SOCKET_PATH) socket = join(tmpdir(), `mintkeep-${id}.sock`);
  return { vault: join(dataDir, "vault.json"), settings: join(dataDir, "settings.json"), meta: join(dataDir, "meta.json"), socket, ipcToken: join(dataDir, "ipc-token") };
}
