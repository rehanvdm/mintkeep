// The vault password is never stored, and the encryption key lives here only while unlocked. Contents are decrypted on
// every read, so nothing but the key stays in memory. The vault key is always needed: the OS vault remembers it, else
// the user enters it.
import { access, readFile, rm } from "node:fs/promises";
import { readSecurity, type AgentSecurity } from "../../shared/agentSecurity";
import { parseVaultKey, passwordProblem, type ParsedVaultKey } from "../../shared/vault";
import type { ShowVaultKeyResult, VaultResult, VaultStatus } from "../../shared/types";
import { writeFileAtomic } from "../awsConfig/write";
import { DEFAULT_KDF, deriveKey, newSalt, openVault, parseVaultFile, sealVault, VaultAuthError, VaultFormatError, type KdfParams, type VaultFile, type VaultHeader } from "./crypto";
import type { KeyStore } from "./keyStore";
import { lockedError, VAULT_FAILURES, VaultError, vaultFailure, type SsoSecret, type ToolSecrets, type Vault, type VaultSecret } from "./types";

interface VaultContents {
  version: 1;
  keys: Record<string, VaultSecret>;
  /** Older vaults don't have it. */
  sso?: Record<string, SsoSecret>;
  /** Older vaults don't have it. */
  agents?: AgentSecurity;
  /** Older vaults don't have it. */
  tools?: ToolSecrets;
}

const RESET_HINT = 'To start a new vault, go to Settings, then Vault, and click "Start a new vault…".';

export function createFileVault({ path, keyStore, kdf = DEFAULT_KDF }: { path: string; keyStore: KeyStore; kdf?: KdfParams }): Vault {
  let unlocked: ({ key: Buffer } & VaultHeader) | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  /** By id. null = the OS vault didn't have it (asked once per run). */
  const known = new Map<string, string | null>();

  /** Any OS vault error counts as "not there". */
  async function storedKey(id: string): Promise<string | undefined> {
    if (!known.has(id)) {
      const text = await keyStore.get(id).catch(() => null);
      const parsed = text ? parseVaultKey(text) : undefined;
      known.set(id, parsed?.id === id ? parsed.key : null);
    }
    return known.get(id) ?? undefined;
  }

  /** After a failure in the OS vault, the app asks again at the next start. */
  function remember(vaultKey: { key: string; id: string }) {
    known.set(vaultKey.id, vaultKey.key);
    return keyStore.set(vaultKey.id, vaultKey.key).catch(() => undefined);
  }

  function forget(id: string) {
    known.delete(id);
    return keyStore.delete(id).catch(() => undefined);
  }

  /** Throws VaultAuthError for a wrong key or a changed file. */
  const decrypt = (key: Buffer, file: VaultFile): VaultContents => {
    const data = JSON.parse(openVault(key, file)) as Partial<VaultContents>;
    return { version: 1, keys: data.keys ?? {}, sso: data.sso ?? {}, ...(data.agents ? { agents: readSecurity(data.agents) } : {}), ...(data.tools ? { tools: data.tools } : {}) };
  };

  const exists = () => access(path).then(
    () => true,
    () => false,
  );

  /** undefined when there's no readable vault. */
  const readHeader = () => readFile(path, "utf8").then(parseVaultFile).catch(() => undefined);

  async function readContents(): Promise<VaultContents> {
    if (!unlocked) throw lockedError();
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch (err) {
      throw new VaultError("corrupt", `Can't read the vault (${(err as NodeJS.ErrnoException).code ?? err}).`);
    }
    // Locked while the file was read.
    if (!unlocked) throw lockedError();
    try {
      return decrypt(unlocked.key, parseVaultFile(text));
    } catch (err) {
      // The file changed under us (restored backup, another password): treat as locked.
      if (err instanceof VaultAuthError || err instanceof VaultFormatError) lock();
      throw new VaultError("corrupt", "The vault file changed or is damaged. Unlock it again.");
    }
  }

  async function writeContents(data: VaultContents, key = unlocked): Promise<void> {
    if (!key) throw lockedError();
    const file = sealVault(key.key, key, JSON.stringify(data));
    try {
      await writeFileAtomic(path, JSON.stringify(file, null, 2) + "\n", 0o600);
    } catch (err) {
      throw new VaultError("write_failed", `Couldn't save the vault (${(err as NodeJS.ErrnoException).code ?? err}).`);
    }
  }

  function serial<T>(work: () => Promise<T>): Promise<T> {
    const run = queue.then(work);
    queue = run.catch(() => undefined);
    return run;
  }

  const update = (fn: (data: VaultContents) => void) =>
    serial(async () => {
      const data = await readContents();
      fn(data);
      await writeContents(data);
    });

  function lock() {
    unlocked?.key.fill(0);
    unlocked = undefined;
  }

  async function derive(password: string, vaultKey: ParsedVaultKey, header: VaultHeader) {
    const secret = Buffer.from(vaultKey.data, "hex");
    try {
      return { key: await deriveKey(password, secret, header), ...header };
    } finally {
      secret.fill(0);
    }
  }

  /** A fresh salt and the current default cost, which also upgrades old KDF settings. Leaves the vault unlocked. */
  async function sealAfresh(data: VaultContents, password: string, vaultKey: ParsedVaultKey): Promise<VaultResult> {
    const key = await derive(password, vaultKey, { keyId: vaultKey.id, salt: newSalt(), kdf });
    try {
      await writeContents(data, key);
    } catch (err) {
      key.key.fill(0);
      return vaultFailure("write_failed", (err as Error).message);
    }
    lock();
    unlocked = key;
    return { ok: true };
  }

  /** `entered`: the vault key from the user, else the remembered one. Does not change the unlocked state. */
  async function open(password: string, entered?: string, wrong = VAULT_FAILURES.wrongPassword) {
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch {
      return VAULT_FAILURES.noVault;
    }
    let file;
    try {
      file = parseVaultFile(text);
    } catch (err) {
      return vaultFailure("corrupt", `The vault file is damaged or from an older MintKeep: ${(err as Error).message}. ${RESET_HINT}`);
    }
    let vaultKey: ParsedVaultKey | undefined;
    if (entered !== undefined) {
      vaultKey = parseVaultKey(entered);
      if (!vaultKey) return VAULT_FAILURES.notAKey;
      if (vaultKey.id !== file.keyId) return VAULT_FAILURES.otherVaultKey;
    } else {
      const stored = await storedKey(file.keyId);
      vaultKey = stored ? parseVaultKey(stored) : undefined;
      if (!vaultKey) return VAULT_FAILURES.keyNeeded;
    }
    const key = await derive(password, vaultKey, { keyId: file.keyId, salt: Buffer.from(file.salt, "base64"), kdf: file.kdf });
    let contents: VaultContents;
    try {
      contents = decrypt(key.key, file);
    } catch {
      key.key.fill(0);
      return entered !== undefined ? VAULT_FAILURES.wrongPasswordOrKey : wrong;
    }
    return { ok: true as const, key, contents, vaultKey };
  }

  return {
    async status(): Promise<VaultStatus> {
      if (unlocked) return "unlocked";
      return (await exists()) ? "locked" : "none";
    },
    async keyNeeded() {
      if (unlocked) return false;
      const file = await readHeader();
      return file ? !(await storedKey(file.keyId)) : false;
    },
    create: (password, entered) =>
      serial(async (): Promise<VaultResult> => {
        if (await exists()) return VAULT_FAILURES.exists;
        const problem = passwordProblem(password);
        if (problem) return vaultFailure("weak_password", `${problem}.`);
        const vaultKey = parseVaultKey(entered);
        if (!vaultKey) return VAULT_FAILURES.notAKey;
        const r = await sealAfresh({ version: 1, keys: {} }, password, vaultKey);
        if (r.ok) await remember(vaultKey);
        return r;
      }),
    async unlock(password, entered): Promise<VaultResult> {
      const r = await open(password, entered);
      if (!r.ok) return r;
      if (entered !== undefined) await remember(r.vaultKey);
      lock();
      unlocked = r.key;
      return { ok: true };
    },
    async showKey(password): Promise<ShowVaultKeyResult> {
      const r = await open(password);
      if (!r.ok) return r;
      r.key.key.fill(0);
      return { ok: true, vaultKey: r.vaultKey.key };
    },
    reset: () =>
      serial(async (): Promise<VaultResult> => {
        const file = await readHeader();
        lock();
        try {
          await rm(path, { force: true });
        } catch (err) {
          return vaultFailure("write_failed", `Couldn't delete the vault (${(err as NodeJS.ErrnoException).code ?? err}).`);
        }
        if (file) await forget(file.keyId);
        return { ok: true };
      }),
    changePassword: (current, next) =>
      serial(async (): Promise<VaultResult> => {
        const problem = passwordProblem(next);
        if (problem) return vaultFailure("weak_password", `${problem}.`);
        const r = await open(current, undefined, VAULT_FAILURES.wrongCurrentPassword);
        if (!r.ok) return r;
        r.key.key.fill(0);
        return sealAfresh(r.contents, next, r.vaultKey);
      }),
    changeKey: (password, entered) =>
      serial(async (): Promise<VaultResult> => {
        const vaultKey = parseVaultKey(entered);
        if (!vaultKey) return VAULT_FAILURES.notAKey;
        const r = await open(password);
        if (!r.ok) return r;
        r.key.key.fill(0);
        if (vaultKey.id === r.key.keyId) return VAULT_FAILURES.sameKey;
        // Remember the new key before the file needs it. The old one goes once the file is written; a failed write
        // takes the new one out again.
        await remember(vaultKey);
        const done = await sealAfresh(r.contents, password, vaultKey);
        await forget(done.ok ? r.key.keyId : vaultKey.id);
        return done;
      }),
    lock,
    async get(profile) {
      const data = await readContents();
      return Object.hasOwn(data.keys, profile) ? data.keys[profile] : undefined;
    },
    set(profile, secret) {
      return update((d) => {
        d.keys[profile] = { accessKeyId: secret.accessKeyId, secretAccessKey: secret.secretAccessKey };
      });
    },
    remove(profile) {
      return update((d) => {
        delete d.keys[profile];
      });
    },
    async getSso(session) {
      const sso = (await readContents()).sso ?? {};
      return Object.hasOwn(sso, session) ? sso[session] : undefined;
    },
    setSso(session, secret) {
      return update((d) => {
        d.sso ??= {};
        if (secret) d.sso[session] = { ...secret };
        else delete d.sso[session];
      });
    },
    async getAgents() {
      return (await readContents()).agents;
    },
    async getTools() {
      return (await readContents()).tools;
    },
    setTools(tools) {
      return update((d) => {
        d.tools = { homeKey: tools.homeKey, logins: { ...tools.logins } };
      });
    },
    async setAgents(security): Promise<VaultResult> {
      try {
        await update((d) => {
          d.agents = security;
        });
        return { ok: true };
      } catch (err) {
        if (err instanceof VaultError) return vaultFailure(err.code, err.message);
        throw err;
      }
    },
  };
}
