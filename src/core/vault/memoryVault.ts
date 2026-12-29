// For the UI mock and unit tests: no crypto, the password and the vault key are compared directly. Never used by the
// app.
import type { AgentSecurity } from "../../shared/agentSecurity";
import { parseVaultKey, passwordProblem } from "../../shared/vault";
import type { ShowVaultKeyResult, VaultResult, VaultStatus } from "../../shared/types";
import { lockedError, VAULT_FAILURES, vaultFailure, type SsoSecret, type ToolSecrets, type Vault, type VaultSecret } from "./types";

export function createMemoryVault(
  /** `vaultKey` defaults to a fake one. */
  initial?: { password: string; vaultKey?: string; keys: Record<string, VaultSecret>; sso?: Record<string, SsoSecret>; agents?: AgentSecurity; tools?: ToolSecrets },
  /** false: the OS vault doesn't have the vault key (new computer, keychain reset). */
  keyRemembered = true,
): Vault {
  let stored = initial
    ? { password: initial.password, vaultKey: initial.vaultKey ?? `mintkeep_00000000_${"0".repeat(64)}`, keys: new Map(Object.entries(initial.keys)), sso: new Map(Object.entries(initial.sso ?? {})) }
    : undefined;
  let remembered = keyRemembered;
  let agents = initial?.agents;
  let tools = initial?.tools;
  let isUnlocked = false;

  const open = () => {
    if (!stored || !isUnlocked) throw lockedError();
    return stored;
  };
  const keys = () => open().keys;

  const opened = (password: string, wrong = VAULT_FAILURES.wrongPassword) =>
    !stored ? VAULT_FAILURES.noVault : !remembered ? VAULT_FAILURES.keyNeeded : password !== stored.password ? wrong : { ok: true as const, stored };

  return {
    async status(): Promise<VaultStatus> {
      return !stored ? "none" : isUnlocked ? "unlocked" : "locked";
    },
    async keyNeeded() {
      return Boolean(stored) && !isUnlocked && !remembered;
    },
    async create(password, vaultKey): Promise<VaultResult> {
      if (stored) return VAULT_FAILURES.exists;
      const problem = passwordProblem(password);
      if (problem) return vaultFailure("weak_password", `${problem}.`);
      const key = parseVaultKey(vaultKey);
      if (!key) return VAULT_FAILURES.notAKey;
      stored = { password, vaultKey: key.key, keys: new Map(), sso: new Map() };
      remembered = true;
      isUnlocked = true;
      return { ok: true };
    },
    async unlock(password, entered): Promise<VaultResult> {
      if (!stored) return VAULT_FAILURES.noVault;
      if (entered !== undefined) {
        const key = parseVaultKey(entered);
        if (!key) return VAULT_FAILURES.notAKey;
        if (key.id !== parseVaultKey(stored.vaultKey)!.id) return VAULT_FAILURES.otherVaultKey;
        if (key.key !== stored.vaultKey || password !== stored.password) return VAULT_FAILURES.wrongPasswordOrKey;
        remembered = true;
      } else {
        const r = opened(password);
        if (!r.ok) return r;
      }
      isUnlocked = true;
      return { ok: true };
    },
    async showKey(password): Promise<ShowVaultKeyResult> {
      const r = opened(password);
      return r.ok ? { ok: true, vaultKey: r.stored.vaultKey } : r;
    },
    async reset(): Promise<VaultResult> {
      stored = undefined;
      agents = undefined;
      tools = undefined;
      isUnlocked = false;
      return { ok: true };
    },
    lock() {
      isUnlocked = false;
    },
    async changePassword(current, next): Promise<VaultResult> {
      const r = opened(current, VAULT_FAILURES.wrongCurrentPassword);
      if (!r.ok) return r;
      const problem = passwordProblem(next);
      if (problem) return vaultFailure("weak_password", `${problem}.`);
      r.stored.password = next;
      isUnlocked = true;
      return { ok: true };
    },
    async changeKey(password, vaultKey): Promise<VaultResult> {
      const key = parseVaultKey(vaultKey);
      if (!key) return VAULT_FAILURES.notAKey;
      const r = opened(password);
      if (!r.ok) return r;
      if (key.key === r.stored.vaultKey) return VAULT_FAILURES.sameKey;
      r.stored.vaultKey = key.key;
      isUnlocked = true;
      return { ok: true };
    },
    async get(profile) {
      return keys().get(profile);
    },
    async set(profile, secret) {
      keys().set(profile, { ...secret });
    },
    async remove(profile) {
      keys().delete(profile);
    },
    async getSso(session) {
      return open().sso.get(session);
    },
    async setSso(session, secret) {
      if (secret) open().sso.set(session, { ...secret });
      else open().sso.delete(session);
    },
    async getTools() {
      open();
      return tools && structuredClone(tools);
    },
    async setTools(next) {
      open();
      tools = structuredClone(next);
    },
    async getAgents() {
      open();
      return agents && structuredClone(agents);
    },
    async setAgents(security): Promise<VaultResult> {
      if (!stored) return VAULT_FAILURES.noVault;
      if (!isUnlocked) return vaultFailure("locked", "The vault is locked.");
      agents = structuredClone(security);
      return { ok: true };
    },
  };
}
