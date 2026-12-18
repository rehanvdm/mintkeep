// Regenerates tests/fixtures/vault.json from tests/fixtures/vault-contents.json (password "1234", a fake
// vault key, fake keys for the fixture profile dev-user; the UI mock reads the same file). Cheap scrypt settings so
// tests unlock it instantly. Fake vault keys have an id starting with 0000 (scripts/checkSecrets.ts).
// Run: bun scripts/makeFixtureVault.ts
import { rmSync } from "node:fs";
import { join } from "node:path";
import contents from "../tests/fixtures/vault-contents.json";
import { createFileVault } from "../src/core/vault/fileVault";
import { createMemoryKeyStore } from "../src/core/vault/keyStore";
import { ROOT } from "./fixtureEnv";

export const FIXTURE_VAULT_PASSWORD = contents.password;
export const FIXTURE_VAULT_KEY = contents.vaultKey;
export const FIXTURE_VAULT_KEYS = contents.keys;

if (import.meta.main) {
  const path = join(ROOT, "tests/fixtures/vault.json");
  rmSync(path, { force: true });
  const vault = createFileVault({ path, keyStore: createMemoryKeyStore(), kdf: { name: "scrypt", N: 2 ** 10, r: 8, p: 1 } });
  const r = await vault.create(FIXTURE_VAULT_PASSWORD, FIXTURE_VAULT_KEY);
  if (!r.ok) throw new Error(r.message);
  for (const [name, keys] of Object.entries(FIXTURE_VAULT_KEYS)) await vault.set(name, keys);
  console.log(`wrote ${path}`);
}
