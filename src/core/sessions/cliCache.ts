// Reads only the expiry, and deletes the file to stop a session. The credentials in it are never kept, logged or
// returned.
import { createHash } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { parseIni, type IniDocument } from "../awsConfig/ini";
import type { Env } from "../env";
import { cliCacheKeyInput } from "./cliCacheKey";
import type { CliCachePort } from "./activity";

/** MINTKEEP_CLI_CACHE_DIR is for fixture mode. */
export function cliCacheDir(env: Env, home: string): string {
  return env.MINTKEEP_CLI_CACHE_DIR ?? join(home, ".aws", "cli", "cache");
}

/** undefined when the CLI doesn't cache the profile's credentials. */
export function cliCacheFile(config: IniDocument, profile: string): string | undefined {
  const input = cliCacheKeyInput(config, profile);
  return input === undefined ? undefined : `${createHash("sha1").update(input, "utf8").digest("hex")}.json`;
}

export function cacheExpiry(text: string): string | undefined {
  try {
    const exp = (JSON.parse(text) as { Credentials?: { Expiration?: unknown } })?.Credentials?.Expiration;
    const ms = typeof exp === "string" ? Date.parse(exp) : NaN;
    return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
  } catch {
    return undefined;
  }
}

export function createFileCliCache(dir: string, configText: () => Promise<string>): CliCachePort {
  const file = (config: IniDocument, profile: string) => {
    const name = cliCacheFile(config, profile);
    return name ? join(dir, name) : undefined;
  };
  return {
    async expiries(profiles) {
      // Read once for all of them: the list is refreshed often, with hundreds of profiles.
      const config = parseIni(await configText());
      const found = await Promise.all(
        profiles.map(async (profile): Promise<[string, string][]> => {
          const path = file(config, profile);
          const expiry = path ? cacheExpiry(await readFile(path, "utf8").catch(() => "")) : undefined;
          return expiry ? [[profile, expiry]] : [];
        }),
      );
      return new Map(found.flat());
    },
    async remove(profile) {
      const path = file(parseIni(await configText()), profile);
      if (!path) return false;
      try {
        await rm(path);
        return true;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
        throw err;
      }
    },
  };
}
