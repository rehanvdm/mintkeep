// Browser-safe (no Node imports), so the UI mock can implement it.
import type { AgentSecurity } from "../../shared/agentSecurity";
import type { ServiceId } from "../../shared/tools";
import type { FailureOf, ShowVaultKeyResult, VaultErrorCode, VaultResult, VaultStatus } from "../../shared/types";

/** Never logged. Sent to the UI only by the eye in Edit profile, with the vault unlocked. */
export interface VaultSecret {
  accessKeyId: string;
  secretAccessKey: string;
}

/**
 * The client registration and refresh token that renew the access token without the browser. Never logged, never sent
 * to the UI.
 */
export interface SsoSecret {
  region: string;
  startUrl: string;
  clientId: string;
  clientSecret: string;
  /** ISO 8601, about 90 days. */
  registrationExpiresAt: string;
  refreshToken?: string;
}

/** The logins of the CLI tools. Never logged, never sent to the UI. */
export interface ToolSecrets {
  /** Hex, 256 bits. Encrypts the CLIs' own settings folders. */
  homeKey: string;
  logins: Partial<Record<ServiceId, string>>;
}

export class VaultError extends Error {
  constructor(
    readonly code: VaultErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface Vault {
  status(): Promise<VaultStatus>;
  /** Locked, and the OS vault doesn't have the vault key. */
  keyNeeded(): Promise<boolean>;
  /** Leaves the vault unlocked. */
  create(password: string, vaultKey: string): Promise<VaultResult>;
  /** `vaultKey`: entered by the user when the OS vault doesn't have it. Remembered there on success. */
  unlock(password: string, vaultKey?: string): Promise<VaultResult>;
  showKey(password: string): Promise<ShowVaultKeyResult>;
  /** Also forgets the key in the OS vault. */
  reset(): Promise<VaultResult>;
  lock(): void;
  /** Works locked or unlocked. Leaves the vault unlocked. */
  changePassword(current: string, next: string): Promise<VaultResult>;
  /** The old key stops working. Leaves the vault unlocked. */
  changeKey(password: string, vaultKey: string): Promise<VaultResult>;
  /** Throws VaultError("locked") when locked. */
  get(profile: string): Promise<VaultSecret | undefined>;
  /** Throws VaultError("locked") when locked, or a write error. */
  set(profile: string, secret: VaultSecret): Promise<void>;
  remove(profile: string): Promise<void>;
  /** Throws VaultError("locked") when locked. */
  getSso(session: string): Promise<SsoSecret | undefined>;
  /** undefined removes it. Throws VaultError("locked") when locked, or a write error. */
  setSso(session: string, secret: SsoSecret | undefined): Promise<void>;
  /** undefined when none were saved. Throws VaultError("locked") when locked. */
  getAgents(): Promise<AgentSecurity | undefined>;
  /** The vault must be unlocked. */
  setAgents(security: AgentSecurity): Promise<VaultResult>;
  /** undefined when none were saved. Throws VaultError("locked") when locked. */
  getTools(): Promise<ToolSecrets | undefined>;
  /** Throws VaultError("locked") when locked, or a write error. */
  setTools(tools: ToolSecrets): Promise<void>;
}

export const lockedError = () => new VaultError("locked", "The vault is locked.");

export const vaultFailure = (code: VaultErrorCode, message: string): FailureOf<VaultErrorCode> => ({ ok: false, code, message });

export const VAULT_FAILURES = {
  noVault: vaultFailure("no_vault", "There's no vault yet."),
  exists: vaultFailure("exists", "There's already a vault."),
  keyNeeded: vaultFailure("key_needed", "Enter your vault key to open this vault."),
  notAKey: vaultFailure("wrong_vault_key", "That isn't a vault key. It looks like mintkeep_1a2b3c4d_…."),
  otherVaultKey: vaultFailure("wrong_vault_key", "This vault key belongs to a different vault."),
  sameKey: vaultFailure("wrong_vault_key", "That is the vault key this vault already uses."),
  wrongPassword: vaultFailure("wrong_password", "That password is wrong."),
  wrongCurrentPassword: vaultFailure("wrong_password", "The current password is wrong."),
  wrongPasswordOrKey: vaultFailure("wrong_password", "The password or the vault key is wrong."),
};
