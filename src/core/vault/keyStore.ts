// Fixture mode and tests use a file in the data folder, so they never touch the real OS vault. Callers treat any error
// as "the key isn't there".
import { readFile } from "node:fs/promises";
import { writeFileAtomic } from "../awsConfig/write";

export interface KeyStore {
  get(id: string): Promise<string | null>;
  set(id: string, vaultKey: string): Promise<void>;
  delete(id: string): Promise<void>;
}

const SERVICE = "dev.mintkeep.app";

export function createOsKeyStore(): KeyStore {
  return {
    get: (name) => Bun.secrets.get({ service: SERVICE, name }),
    // Never allowUnrestrictedAccess. persist "local": Windows' default roams with a domain profile.
    set: (name, value) => Bun.secrets.set({ service: SERVICE, name, value, persist: "local" }),
    delete: async (name) => void (await Bun.secrets.delete({ service: SERVICE, name })),
  };
}

/** Fixture mode and tests only. Plain text, fake keys only. */
export function createFileKeyStore(path: string): KeyStore {
  const read = async (): Promise<Record<string, string>> => JSON.parse(await readFile(path, "utf8").catch(() => "{}"));
  const write = (all: Record<string, string>) => writeFileAtomic(path, JSON.stringify(all, null, 2) + "\n", 0o600);
  return {
    get: async (id) => (await read())[id] ?? null,
    set: async (id, vaultKey) => write({ ...(await read()), [id]: vaultKey }),
    delete: async (id) => {
      const all = await read();
      delete all[id];
      await write(all);
    },
  };
}

export function createMemoryKeyStore(initial: Record<string, string> = {}): KeyStore {
  const entries = new Map(Object.entries(initial));
  return {
    get: async (id) => entries.get(id) ?? null,
    set: async (id, vaultKey) => void entries.set(id, vaultKey),
    delete: async (id) => void entries.delete(id),
  };
}
