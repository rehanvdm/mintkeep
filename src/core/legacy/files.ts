// The folder from the old app's electron-store file, else ~/.cloudglance. Reads local/*.json and managed/<repo>/*.json,
// one folder deep, like the old app did. The old files are never changed.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Env } from "../env";

function oldStoreFile(env: Env, platform: NodeJS.Platform, home: string): string {
  if (platform === "darwin") return join(home, "Library", "Application Support", "CloudGlance", "config.json");
  if (platform === "win32") return join(env.APPDATA ?? join(home, "AppData", "Roaming"), "CloudGlance", "config.json");
  return join(env.XDG_CONFIG_HOME ?? join(home, ".config"), "CloudGlance", "config.json");
}

export async function legacyDir(env: Env, platform: NodeJS.Platform, home: string): Promise<string> {
  if (env.MINTKEEP_LEGACY_DIR) return env.MINTKEEP_LEGACY_DIR;
  try {
    const store = JSON.parse(await readFile(oldStoreFile(env, platform, home), "utf8")) as Record<string, { settingsDirectory?: unknown } | undefined>;
    const dir = store["settings/application"]?.settingsDirectory;
    if (typeof dir === "string" && dir) return dir;
  } catch {
    // No old app, or nothing saved: its default folder.
  }
  return join(home, ".cloudglance");
}

async function jsonFiles(dir: string, depth: number): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const out: string[] = [];
  for (const e of entries) {
    const path = join(dir, e.name);
    if (e.isFile() && e.name.endsWith(".json")) out.push(path);
    else if (e.isDirectory() && depth > 0) out.push(...(await jsonFiles(path, depth - 1)));
  }
  return out.sort();
}

export async function readLegacyConfigFiles(dir: string): Promise<string[]> {
  const files = [...(await jsonFiles(join(dir, "local"), 1)), ...(await jsonFiles(join(dir, "managed"), 1))];
  const texts = await Promise.all(files.map((f) => readFile(f, "utf8").catch(() => undefined)));
  return texts.filter((t): t is string => t !== undefined);
}
