import { describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { FIXTURE_VAULT_KEY, FIXTURE_VAULT_KEYS, FIXTURE_VAULT_PASSWORD } from "../../../scripts/makeFixtureVault";
import { newVaultKey, parseVaultKey } from "../../shared/vault";
import { deriveKey, newSalt, openVault, parseVaultFile, sealVault, VaultAuthError, VaultFormatError, type KdfParams, type VaultFile } from "./crypto";
import { createFileVault } from "./fileVault";
import { createMemoryKeyStore, type KeyStore } from "./keyStore";
import { createMemoryVault } from "./memoryVault";
import { VaultError } from "./types";

/** Cheap scrypt so tests run fast; the real default is N = 2^17. */
const KDF: KdfParams = { name: "scrypt", N: 2 ** 10, r: 8, p: 1 };
const KEYS = { accessKeyId: "AKIAFIXTUREFAKE00007", secretAccessKey: "fixture-fake-secret-for-the-vault" };
/** Fake vault keys: ids start with 0000 (scripts/checkSecrets.ts). */
const VKEY = `mintkeep_00000001_${"1f".repeat(32)}`;
const OTHER_VKEY = `mintkeep_00000002_${"2e".repeat(32)}`;
const secretOf = (k: string) => Buffer.from(parseVaultKey(k)!.data, "hex");

async function sealed(password = "correct horse", text = '{"hello":"world"}', vaultKey = VKEY) {
  const header = { keyId: parseVaultKey(vaultKey)!.id, salt: newSalt(), kdf: KDF };
  const key = await deriveKey(password, secretOf(vaultKey), header);
  return { key, header, file: sealVault(key, header, text) };
}

/** An OS vault that fails every call, like Linux without a Secret Service. */
const brokenStore: KeyStore = {
  get: () => Promise.reject(new Error("ERR_SECRETS_PLATFORM_ERROR")),
  set: () => Promise.reject(new Error("ERR_SECRETS_PLATFORM_ERROR")),
  delete: () => Promise.reject(new Error("ERR_SECRETS_PLATFORM_ERROR")),
};

describe("vault crypto", () => {
  test("round-trips with the right key", async () => {
    const { key, file } = await sealed();
    expect(openVault(key, file)).toBe('{"hello":"world"}');
    expect(file).toMatchObject({ version: 1, keyId: "00000001", kdf: KDF });
    expect(Buffer.from(file.nonce, "base64")).toHaveLength(12);
  });

  test("a wrong password or a wrong vault key fails authentication (no password hash is stored)", async () => {
    const { file, header } = await sealed();
    const wrongPassword = await deriveKey("wrong horse", secretOf(VKEY), header);
    const wrongVaultKey = await deriveKey("correct horse", secretOf(OTHER_VKEY), header);
    expect(() => openVault(wrongPassword, file)).toThrow(VaultAuthError);
    expect(() => openVault(wrongVaultKey, file)).toThrow(VaultAuthError);
    expect(JSON.stringify(file)).not.toContain("correct horse");
    expect(JSON.stringify(file)).not.toContain(parseVaultKey(VKEY)!.data);
  });

  test("any change to the file is detected, the vault key id included", async () => {
    const { key, file } = await sealed();
    const flip = (b64: string, i = 0) => {
      const b = Buffer.from(b64, "base64");
      b[i] = b[i]! ^ 1;
      return b.toString("base64");
    };
    const tampered: VaultFile[] = [
      { ...file, ciphertext: flip(file.ciphertext) },
      { ...file, ciphertext: flip(file.ciphertext, Buffer.from(file.ciphertext, "base64").length - 1) }, // the tag
      { ...file, nonce: flip(file.nonce) },
      { ...file, salt: flip(file.salt) }, // header is authenticated
      { ...file, kdf: { ...file.kdf, N: 2 ** 11 } },
      { ...file, keyId: "00000002" },
    ];
    for (const t of tampered) expect(() => openVault(key, t)).toThrow(VaultAuthError);
  });

  test("every write uses a fresh nonce", async () => {
    const { key, header } = await sealed();
    expect(sealVault(key, header, "x").nonce).not.toBe(sealVault(key, header, "x").nonce);
  });

  test("refuses damaged files, files from before the vault key, and hostile KDF settings", async () => {
    const { file } = await sealed();
    const { keyId: _, ...old } = file;
    expect(() => parseVaultFile("not json")).toThrow(VaultFormatError);
    expect(() => parseVaultFile(JSON.stringify(old))).toThrow(VaultFormatError);
    expect(() => parseVaultFile(JSON.stringify({ ...file, version: 2 }))).toThrow(VaultFormatError);
    expect(() => parseVaultFile(JSON.stringify({ ...file, kdf: { ...file.kdf, N: 2 ** 30 } }))).toThrow(VaultFormatError);
    expect(() => parseVaultFile(JSON.stringify({ ...file, kdf: { ...file.kdf, N: 1000 } }))).toThrow(VaultFormatError);
    expect(() => parseVaultFile(JSON.stringify({ ...file, ciphertext: "" }))).toThrow(VaultFormatError);
    expect(parseVaultFile(JSON.stringify(file))).toEqual(file);
  });
});

describe("file vault", () => {
  const setup = async (keyStore: KeyStore = createMemoryKeyStore()) => {
    const path = join(await mkdtemp(join(tmpdir(), "mk-vault-")), "sub", "vault.json");
    return { path, keyStore, vault: createFileVault({ path, keyStore, kdf: KDF }) };
  };

  test("create → set → lock → unlock in a new instance → get", async () => {
    const { path, keyStore, vault } = await setup();
    expect(await vault.status()).toBe("none");
    expect(await vault.create("abc", VKEY)).toMatchObject({ ok: false, code: "weak_password" });
    expect(await vault.create("correct horse", "not a key")).toMatchObject({ ok: false, code: "wrong_vault_key" });
    expect(await vault.create("correct horse", VKEY)).toEqual({ ok: true });
    expect(await vault.status()).toBe("unlocked");
    await vault.set("dev", KEYS);
    expect(await vault.get("dev")).toEqual(KEYS);
    expect(await vault.get("other")).toBeUndefined();
    expect(await vault.get("__proto__")).toBeUndefined();
    vault.lock();
    expect(await vault.status()).toBe("locked");
    expect(await vault.keyNeeded()).toBe(false);
    await expect(vault.get("dev")).rejects.toThrow(VaultError);

    const again = createFileVault({ path, keyStore });
    expect(await again.keyNeeded()).toBe(false);
    expect(await again.unlock("wrong horse")).toMatchObject({ ok: false, code: "wrong_password" });
    expect(await again.status()).toBe("locked");
    expect(await again.unlock("correct horse")).toEqual({ ok: true });
    expect(await again.get("dev")).toEqual(KEYS);
    await again.remove("dev");
    expect(await again.get("dev")).toBeUndefined();
  });

  test("SSO secrets: stored encrypted, kept through a password change, removable, locked when locked", async () => {
    const { path, keyStore, vault } = await setup();
    await vault.create("correct horse", VKEY);
    const sso = { region: "eu-west-1", startUrl: "https://acme.awsapps.com/start", clientId: "fixture-client", clientSecret: "fixture-client-secret-0001", registrationExpiresAt: "2027-03-01T00:00:00.000Z", refreshToken: "fixture-refresh-token-0001" };
    await vault.set("dev", KEYS);
    await vault.setSso("acme", sso);
    expect(await vault.getSso("acme")).toEqual(sso);
    expect(await vault.getSso("__proto__")).toBeUndefined();
    const text = await readFile(path, "utf8");
    expect(text).not.toContain(sso.refreshToken);
    expect(text).not.toContain(sso.clientSecret);
    expect(await vault.changePassword("correct horse", "battery staple")).toEqual({ ok: true });
    const again = createFileVault({ path, keyStore });
    await expect(again.getSso("acme")).rejects.toThrow(VaultError);
    expect(await again.unlock("battery staple")).toEqual({ ok: true });
    expect(await again.getSso("acme")).toEqual(sso);
    expect(await again.get("dev")).toEqual(KEYS);
    await again.setSso("acme", undefined);
    expect(await again.getSso("acme")).toBeUndefined();
    expect(await again.get("dev")).toEqual(KEYS);
  });

  test("create remembers the vault key in the OS vault under its id", async () => {
    const { vault, keyStore } = await setup(createMemoryKeyStore());
    await vault.create("correct horse", ` ${VKEY.toUpperCase()} `);
    expect(await keyStore.get("00000001")).toBe(VKEY);
  });

  test("the file is owner-only and holds no plain-text secrets or the vault key", async () => {
    const { path, vault } = await setup();
    await vault.create("correct horse", VKEY);
    await vault.set("dev", KEYS);
    if (process.platform !== "win32") expect((await stat(path)).mode & 0o777).toBe(0o600);
    const text = await readFile(path, "utf8");
    expect(text).not.toContain(KEYS.accessKeyId);
    expect(text).not.toContain(KEYS.secretAccessKey);
    expect(text).not.toContain(parseVaultKey(VKEY)!.data);
    expect(JSON.parse(text).keyId).toBe("00000001");
  });

  test("create refuses to overwrite; unlock without a vault says so", async () => {
    const { vault } = await setup();
    expect(await vault.unlock("x")).toMatchObject({ ok: false, code: "no_vault" });
    await vault.create("correct horse", VKEY);
    expect(await vault.create("correct horse", VKEY)).toMatchObject({ ok: false, code: "exists" });
  });

  test("a second computer: same vault key and file, empty OS vault → asks for the key, then remembers it", async () => {
    const { path, vault } = await setup();
    await vault.create("correct horse", VKEY);
    await vault.set("dev", KEYS);
    vault.lock();

    const store = createMemoryKeyStore();
    const second = createFileVault({ path, keyStore: store, kdf: KDF });
    expect(await second.keyNeeded()).toBe(true);
    expect(await second.unlock("correct horse")).toMatchObject({ ok: false, code: "key_needed" });
    expect(await second.unlock("correct horse", OTHER_VKEY)).toMatchObject({ ok: false, code: "wrong_vault_key", message: "This vault key belongs to a different vault." });
    expect(await second.unlock("correct horse", "mintkeep_nope")).toMatchObject({ ok: false, code: "wrong_vault_key" });
    expect(await second.unlock("wrong horse", VKEY)).toMatchObject({ ok: false, code: "wrong_password" });
    const typo = `mintkeep_00000001_${"1f".repeat(31)}00`;
    expect(await second.unlock("correct horse", typo)).toMatchObject({ ok: false, code: "wrong_password", message: "The password or the vault key is wrong." });
    expect(await store.get("00000001")).toBeNull();
    expect(await second.unlock("correct horse", VKEY)).toEqual({ ok: true });
    expect(await second.get("dev")).toEqual(KEYS);
    expect(await store.get("00000001")).toBe(VKEY);
    second.lock();
    expect(await second.keyNeeded()).toBe(false);
    expect(await second.unlock("correct horse")).toEqual({ ok: true });
  });

  test("setup with an existing vault key: a new vault on another computer uses the same key", async () => {
    const a = await setup();
    const b = await setup();
    expect(await a.vault.create("first computer", VKEY)).toEqual({ ok: true });
    expect(await b.vault.create("second computer", VKEY)).toEqual({ ok: true });
    expect(JSON.parse(await readFile(a.path, "utf8")).keyId).toBe(JSON.parse(await readFile(b.path, "utf8")).keyId);
  });

  test("an OS vault that fails: create still works, the key stays in memory, the next start asks again", async () => {
    const { path, vault } = await setup(brokenStore);
    expect(await vault.create("correct horse", VKEY)).toEqual({ ok: true });
    await vault.set("dev", KEYS);
    vault.lock();
    expect(await vault.keyNeeded()).toBe(false);
    expect(await vault.unlock("correct horse")).toEqual({ ok: true });

    const nextStart = createFileVault({ path, keyStore: brokenStore, kdf: KDF });
    expect(await nextStart.keyNeeded()).toBe(true);
    expect(await nextStart.unlock("correct horse")).toMatchObject({ code: "key_needed" });
    expect(await nextStart.unlock("correct horse", VKEY)).toEqual({ ok: true });
    expect(await nextStart.get("dev")).toEqual(KEYS);
  });

  test("an OS vault entry that isn't this vault's key counts as missing", async () => {
    const { path, vault } = await setup();
    await vault.create("correct horse", VKEY);
    const store = createMemoryKeyStore({ "00000001": "garbage" });
    expect(await createFileVault({ path, keyStore: store, kdf: KDF }).keyNeeded()).toBe(true);
  });

  test("a damaged file is reported, and a file replaced under an unlocked vault locks it", async () => {
    const { path, vault } = await setup();
    await vault.create("correct horse", VKEY);
    const other = await sealed("another password", JSON.stringify({ version: 1, keys: {} }));
    await writeFile(path, JSON.stringify(other.file));
    await expect(vault.get("dev")).rejects.toMatchObject({ code: "corrupt" });
    expect(await vault.status()).toBe("locked");
    await writeFile(path, "garbage");
    expect(await vault.keyNeeded()).toBe(false);
    expect(await vault.unlock("correct horse")).toMatchObject({ ok: false, code: "corrupt" });
  });

  test("locked while the file is read: says locked, not damaged", async () => {
    const { vault } = await setup();
    await vault.create("correct horse", VKEY);
    const read = vault.get("dev");
    vault.lock();
    await expect(read).rejects.toMatchObject({ code: "locked" });
  });

  test("a vault from before the vault key asks for a reset", async () => {
    const { path, vault } = await setup();
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify({ version: 1, kdf: KDF, salt: "c2FsdA==", nonce: "bm9uY2Vub25jZQ==", ciphertext: "eHh4eHh4eHh4eHh4eHh4eHh4" }));
    expect(await vault.status()).toBe("locked");
    expect(await vault.unlock("correct horse")).toMatchObject({ ok: false, code: "corrupt", message: expect.stringContaining('click "Start a new vault…"') });
    expect(await vault.reset()).toEqual({ ok: true });
    expect(await vault.status()).toBe("none");
  });

  test("change the password: new salt, same vault key, old password stops working, keys survive", async () => {
    const { path, keyStore, vault } = await setup();
    await vault.create("correct horse", VKEY);
    await vault.set("dev", KEYS);
    const before = parseVaultFile(await readFile(path, "utf8"));
    vault.lock();
    expect(await vault.changePassword("wrong horse", "battery staple")).toMatchObject({ ok: false, code: "wrong_password" });
    expect(await vault.changePassword("correct horse", "abc")).toMatchObject({ ok: false, code: "weak_password" });
    expect(await vault.changePassword("correct horse", "battery staple")).toEqual({ ok: true });
    expect(await vault.status()).toBe("unlocked");
    expect(await vault.get("dev")).toEqual(KEYS);
    const after = parseVaultFile(await readFile(path, "utf8"));
    expect(after.salt).not.toBe(before.salt);
    expect(after.keyId).toBe(before.keyId);
    const again = createFileVault({ path, keyStore });
    expect(await again.unlock("correct horse")).toMatchObject({ code: "wrong_password" });
    expect(await again.unlock("battery staple")).toEqual({ ok: true });
    expect(await again.get("dev")).toEqual(KEYS);
    expect(await (await setup()).vault.showKey("x")).toMatchObject({ code: "no_vault" });
    expect(await again.showKey("battery staple")).toEqual({ ok: true, vaultKey: VKEY });
  });

  test("change the vault key: keys survive, the old key stops working and leaves the OS vault", async () => {
    const { path, keyStore, vault } = await setup();
    await vault.create("correct horse", VKEY);
    await vault.set("dev", KEYS);
    vault.lock();
    expect(await vault.changeKey("correct horse", "nope")).toMatchObject({ ok: false, code: "wrong_vault_key" });
    expect(await vault.changeKey("correct horse", VKEY)).toMatchObject({ ok: false, code: "wrong_vault_key" });
    expect(await vault.changeKey("wrong horse", OTHER_VKEY)).toMatchObject({ ok: false, code: "wrong_password" });
    expect(await vault.changeKey("correct horse", OTHER_VKEY)).toEqual({ ok: true });
    expect(await vault.status()).toBe("unlocked");
    expect(await vault.get("dev")).toEqual(KEYS);
    expect(parseVaultFile(await readFile(path, "utf8")).keyId).toBe(parseVaultKey(OTHER_VKEY)!.id);
    expect(await keyStore.get(parseVaultKey(VKEY)!.id)).toBeNull();
    const again = createFileVault({ path, keyStore });
    expect(await again.unlock("correct horse", VKEY)).toMatchObject({ code: "wrong_vault_key" });
    expect(await again.unlock("correct horse")).toEqual({ ok: true });
    expect(await again.get("dev")).toEqual(KEYS);
  });

  test("a failed vault key change keeps the old key and leaves no new one in the OS vault", async () => {
    const { path, keyStore, vault } = await setup();
    await vault.create("correct horse", VKEY);
    await chmod(dirname(path), 0o500);
    try {
      expect(await vault.changeKey("correct horse", OTHER_VKEY)).toMatchObject({ ok: false, code: "write_failed" });
    } finally {
      await chmod(dirname(path), 0o700);
    }
    expect(await keyStore.get("00000002")).toBeNull();
    expect(await keyStore.get("00000001")).toBe(VKEY);
    vault.lock();
    expect(await vault.unlock("correct horse")).toEqual({ ok: true });
  });

  test("show vault key needs the right password", async () => {
    const { vault } = await setup();
    await vault.create("correct horse", VKEY);
    vault.lock();
    expect(await vault.showKey("wrong horse")).toMatchObject({ ok: false, code: "wrong_password" });
    expect(await vault.showKey("correct horse")).toEqual({ ok: true, vaultKey: VKEY });
    expect(await vault.status()).toBe("locked");
  });

  test("reset deletes the file and the OS vault entry", async () => {
    const { path, keyStore, vault } = await setup();
    await vault.create("correct horse", VKEY);
    await vault.set("dev", KEYS);
    expect(await vault.reset()).toEqual({ ok: true });
    expect(await vault.status()).toBe("none");
    expect(await keyStore.get("00000001")).toBeNull();
    await expect(stat(path)).rejects.toThrow();
    expect(await vault.create("new one", newVaultKey())).toEqual({ ok: true });
  });

  test("concurrent writes don't lose each other", async () => {
    const { vault } = await setup();
    await vault.create("correct horse", VKEY);
    await Promise.all(["a", "b", "c", "d"].map((n) => vault.set(n, KEYS)));
    for (const n of ["a", "b", "c", "d"]) expect(await vault.get(n)).toEqual(KEYS);
  });

  test("the checked-in fixture vault opens with the fixture password and vault key", async () => {
    const path = join(import.meta.dir, "../../../tests/fixtures/vault.json");
    const vault = createFileVault({ path, keyStore: createMemoryKeyStore() });
    expect(await vault.unlock(FIXTURE_VAULT_PASSWORD, FIXTURE_VAULT_KEY)).toEqual({ ok: true });
    expect(await vault.get("dev-user")).toEqual(FIXTURE_VAULT_KEYS["dev-user"]);
  });
});

describe("memory vault (mock / tests) behaves like the file vault", () => {
  test("states and errors", async () => {
    const v = createMemoryVault();
    expect(await v.status()).toBe("none");
    expect(await v.unlock("x")).toMatchObject({ code: "no_vault" });
    expect(await v.create("correct horse", VKEY)).toEqual({ ok: true });
    await v.set("dev", KEYS);
    v.lock();
    await expect(v.get("dev")).rejects.toMatchObject({ code: "locked" });
    expect(await v.unlock("nope")).toMatchObject({ code: "wrong_password" });
    expect(await v.unlock("correct horse")).toEqual({ ok: true });
    expect(await v.get("dev")).toEqual(KEYS);
    expect(await v.showKey("correct horse")).toEqual({ ok: true, vaultKey: VKEY });
    expect(await v.changeKey("correct horse", VKEY)).toMatchObject({ code: "wrong_vault_key" });
    expect(await v.changeKey("correct horse", OTHER_VKEY)).toEqual({ ok: true });
    expect(await v.showKey("correct horse")).toEqual({ ok: true, vaultKey: OTHER_VKEY });
    expect(await v.reset()).toEqual({ ok: true });
    expect(await v.status()).toBe("none");
  });

  test("vault key missing, then entered", async () => {
    const v = createMemoryVault({ password: "pw12", vaultKey: VKEY, keys: {} }, false);
    expect(await v.keyNeeded()).toBe(true);
    expect(await v.unlock("pw12")).toMatchObject({ code: "key_needed" });
    expect(await v.unlock("pw12", OTHER_VKEY)).toMatchObject({ code: "wrong_vault_key" });
    expect(await v.unlock("pw12", VKEY)).toEqual({ ok: true });
    expect(await v.keyNeeded()).toBe(false);
  });
});
