import type { FailureOf } from "../shared/types";
import { readSettings, writeSettings, type Settings } from "./settings";

export interface SettingsStore {
  get(): Promise<Settings>;
  save(update: Partial<Settings>): Promise<{ ok: true } | FailureOf<"write_failed">>;
}

export function createSettingsStore(o: { path: string; platform: NodeJS.Platform; fill?: (s: Settings) => Promise<Settings> }): SettingsStore {
  let loaded = readSettings(o.path, o.platform).then((s) => o.fill?.(s) ?? s);
  return {
    get: () => loaded,
    async save(update) {
      const next = { ...(await loaded), ...update };
      try {
        await writeSettings(o.path, next);
      } catch (err) {
        return { ok: false, code: "write_failed", message: `Couldn't save the settings (${(err as NodeJS.ErrnoException).code ?? err}).` };
      }
      loaded = Promise.resolve(next);
      return { ok: true };
    },
  };
}
