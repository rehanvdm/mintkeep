// Asks for an unlock or MFA code through prompts and caches the STS sessions in memory only. Keys and session
// credentials are never logged and never part of a message. Browser-safe.
import type { AwsCli, DetectedCli } from "../awsCli";
import type { AppRoleConfig } from "../awsConfig/profiles";
import { assumeRole, getFederationToken, getSessionToken, stsRegion, type ProcessCredentials, type StsKeys } from "../sts";
import { VaultError, type Vault } from "../vault/types";
import { ensureUnlocked, UNLOCK_FAILED, type VaultUse } from "../vault/use";
import type { CredentialErrorCode, FailureOf, Prompt } from "../../shared/types";
import { CHAIN_LIMIT_SECONDS, isMfaCode } from "../../shared/vault";
import type { Prompts } from "./prompts";
import { createStamps } from "./stamps";

export interface VaultProfileConfig {
  vault: boolean;
  mfaSerial?: string;
  region?: string;
  partition?: string;
  role?: AppRoleConfig;
  kind?: string;
  ssoSession?: string;
  accountId?: string;
  roleName?: string;
}

export type SsoRoleCredentials = (
  profile: string,
  sso: { session: string; accountId: string; roleName: string },
  requestedBy: Prompt["requestedBy"],
  reason?: string,
) => Promise<CredentialsResult>;

export interface BrokerDeps {
  vault: Vault;
  prompts: Prompts;
  getCli(): Promise<DetectedCli>;
  profileConfig(name: string): Promise<VaultProfileConfig | undefined>;
  now(): number;
  onSession?(profile: string): void;
  vaultUse: Pick<VaultUse, "use">;
  /** Without it, SSO profiles fail with "not_in_vault". */
  ssoCredentials?: SsoRoleCredentials;
}

type Failure = FailureOf<CredentialErrorCode>;
export type CredentialsResult = { ok: true; credentials: ProcessCredentials } | Failure;

const fail = (code: CredentialErrorCode, message: string): Failure => ({ ok: false, code, message });

/** Reuse cached credentials while they have more than this left; the AWS CLI also refreshes ~15 min early. */
const MIN_REMAINING_MS = 20 * 60_000;

export function createCredentialBroker(deps: BrokerDeps) {
  /** In memory only. */
  const caches = {
    /** MFA sessions (GetSessionToken). */
    session: new Map<string, ProcessCredentials>(),
    /** GetFederationToken credentials for console sign-in. */
    federation: new Map<string, ProcessCredentials>(),
    /** GetSessionToken without MFA, for "Copy env vars" of profiles without an MFA device. */
    plain: new Map<string, ProcessCredentials>(),
    /** AssumeRole credentials of the roles MintKeep assumes itself. */
    role: new Map<string, ProcessCredentials>(),
    /** Role credentials of SSO profiles in the vault. */
    sso: new Map<string, ProcessCredentials>(),
  };
  const inflight = new Map<string, Promise<CredentialsResult>>();
  /** forget() and clear() bump these: an STS call that was running then doesn't cache its result. */
  const stamps = createStamps();

  const fresh = (c: ProcessCredentials | undefined) =>
    c?.Expiration && Date.parse(c.Expiration) - deps.now() > MIN_REMAINING_MS ? c : undefined;

  /**
   * One run per profile at a time, shared by concurrent callers. `live` turns false when the profile is forgotten or
   * the vault locks; the result is then not cached.
   */
  function mint(kind: keyof typeof caches, profile: string, run: (live: () => boolean) => Promise<CredentialsResult>): Promise<CredentialsResult> {
    const cached = fresh(caches[kind].get(profile));
    if (cached) return Promise.resolve({ ok: true, credentials: cached });
    const key = `${kind}:${profile}`;
    const running = inflight.get(key);
    if (running) return running;
    const live = stamps.watch(profile);
    const p = run(live)
      .then((r) => {
        if (r.ok && live()) {
          caches[kind].set(profile, r.credentials);
          if (kind !== "federation") deps.onSession?.(profile);
        }
        return r;
      })
      .finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  }

  async function cli(): Promise<AwsCli | Failure> {
    const { status, cli } = await deps.getCli();
    if (status.status === "v1") return fail("cli_v1", `AWS CLI ${status.version} is too old. Vault profiles need AWS CLI v2.`);
    return cli ?? fail("cli_missing", "Vault profiles need the AWS CLI v2, which wasn't found.");
  }

  /** The key is held only for this read. */
  async function keysFor(profile: string, requestedBy: Prompt["requestedBy"], reason?: string) {
    const config = await deps.profileConfig(profile);
    if (!config?.vault) return fail("not_in_vault", `Profile "${profile}" doesn't keep its keys in the vault.`);
    return deps.vaultUse.use(async () => {
      const open = await ensureUnlocked(deps.vault, deps.prompts, { profile, requestedBy, reason });
      if (open !== "ok") return fail(open, open === "no_vault" ? "There's no vault yet. Add access keys in MintKeep first." : UNLOCK_FAILED[open]);
      try {
        const keys = await deps.vault.get(profile);
        if (!keys) return fail("not_in_vault", `The vault has no access keys for "${profile}". Add them again.`);
        return { ok: true as const, keys, config };
      } catch (err) {
        if (err instanceof VaultError) return fail(err.code === "locked" ? "cancelled" : "not_in_vault", err.message);
        throw err;
      }
    });
  }

  async function withMfa(
    profile: string,
    requestedBy: Prompt["requestedBy"],
    serial: string,
    live: () => boolean,
    make: (mfa: { serial: string; code: string }) => Promise<CredentialsResult>,
  ): Promise<CredentialsResult> {
    const locked = fail("cancelled", "The vault was locked.");
    // The prompt's handler holds the keys: don't open one after a lock.
    if (!live()) return locked;
    let made: CredentialsResult = locked;
    const outcome = await deps.prompts.ask({ kind: "mfa", profile, requestedBy, mfaSerial: serial }, async (code) => {
      if (!isMfaCode(code.trim())) return fail("invalid_code", "Enter the 6-digit code from your authenticator app.");
      const r = await make({ serial, code: code.trim() });
      if (!r.ok) return r;
      made = r;
      return { ok: true };
    });
    if (!outcome.ok) return fail(outcome.code, outcome.code === "timeout" ? "Timed out waiting for the MFA code." : "MFA cancelled.");
    return made;
  }

  /** One MFA code a day (a 12-hour session). Without an mfa_serial, a session without MFA. Never the long-term keys. */
  async function sessionCredentials(profile: string, requestedBy: Prompt["requestedBy"], reason?: string): Promise<CredentialsResult> {
    const cached = fresh(caches.session.get(profile));
    if (cached) return { ok: true, credentials: cached };
    const config = await deps.profileConfig(profile);
    if (config?.role) return roleCredentials(profile, config.role, requestedBy, reason);
    if (config?.kind === "sso" && config.vault) return ssoSession(profile, config, requestedBy, reason);
    if (config?.vault && !config.mfaSerial) return plainSession(profile, requestedBy, reason);
    return mint("session", profile, async (live) => {
      const k = await keysFor(profile, requestedBy, reason);
      if (!k.ok) return k;
      const { keys, config } = k;
      // The MFA device went away since the read above.
      if (!config.mfaSerial) return plainSession(profile, requestedBy, reason);
      const c = await cli();
      if ("ok" in c) return c;
      const region = stsRegion(config.region, config.partition);
      const r = await withMfa(profile, requestedBy, config.mfaSerial, live, (mfa) => getSessionToken(c, keys, { region, mfa }));
      if (r.ok && live()) prefetchFederation(profile, keys, config, c);
      return r;
    });
  }

  /** For the IAM user itself. A role uses its own credentials. */
  async function federationCredentials(profile: string): Promise<CredentialsResult> {
    const config = await deps.profileConfig(profile);
    if (config?.role) return roleCredentials(profile, config.role, "app", `Signing in to the console as ${profile}`);
    // An SSO role's own credentials sign in to the console.
    if (config?.kind === "sso") return sessionCredentials(profile, "app", `Signing in to the console as ${profile}`);
    return mint("federation", profile, async () => {
      const k = await keysFor(profile, "app", `Signing in to the console as ${profile}`);
      if (!k.ok) return k;
      const c = await cli();
      if ("ok" in c) return c;
      return federate(profile, k.keys, k.config, c);
    });
  }

  function federate(profile: string, keys: StsKeys, config: VaultProfileConfig, c: AwsCli): Promise<CredentialsResult> {
    const partition = config.partition ?? "aws";
    return getFederationToken(c, keys, { region: stsRegion(config.region, partition), partition, name: profile });
  }

  /**
   * Uses the keys while they are open, so the console doesn't ask for the password again. A failure is ignored: the
   * console then asks as before.
   */
  function prefetchFederation(profile: string, keys: StsKeys, config: VaultProfileConfig, c: AwsCli) {
    void mint("federation", profile, () => federate(profile, keys, config, c).catch(() => fail("sts_failed", "GetFederationToken failed.")));
  }

  async function ssoSession(profile: string, config: VaultProfileConfig, requestedBy: Prompt["requestedBy"], reason?: string): Promise<CredentialsResult> {
    const { ssoSession: session, accountId, roleName } = config;
    if (!deps.ssoCredentials || !session || !accountId || !roleName) {
      return fail("not_in_vault", `Profile "${profile}" needs an SSO session, an account ID and a role.`);
    }
    return mint("sso", profile, () => deps.ssoCredentials!(profile, { session, accountId, roleName }, requestedBy, reason));
  }

  /** AWS refuses IAM API calls with this session. */
  function plainSession(profile: string, requestedBy: Prompt["requestedBy"], reason?: string): Promise<CredentialsResult> {
    return mint("plain", profile, async (live) => {
      const k = await keysFor(profile, requestedBy, reason);
      if (!k.ok) return k;
      const c = await cli();
      if ("ok" in c) return c;
      const r = await getSessionToken(c, k.keys, { region: stsRegion(k.config.region, k.config.partition) });
      if (r.ok && live()) prefetchFederation(profile, k.keys, k.config, c);
      return r;
    });
  }

  /**
   * Uses the vault source's long-term keys, so it isn't role chaining and the role's own session length applies. MFA
   * (the role's device, else the source's) goes on this call.
   */
  function roleCredentials(profile: string, role: AppRoleConfig, requestedBy: Prompt["requestedBy"], reason?: string): Promise<CredentialsResult> {
    return mint("role", profile, async (live) => {
      // A hand-edited loop of source profiles would otherwise wait on itself for ever.
      const seen = new Set([profile]);
      for (let name: string | undefined = role.sourceProfile; name; name = (await deps.profileConfig(name))?.role?.sourceProfile) {
        if (seen.has(name)) return fail("not_in_vault", `The source profiles of "${profile}" form a loop. Change one of them.`);
        seen.add(name);
      }
      const source = await deps.profileConfig(role.sourceProfile);
      // An SSO profile or a role has no long-term keys: its credentials assume the role, for at most 1 hour.
      const temporary = source?.kind === "sso" || Boolean(source?.role);
      const asked = role.durationSeconds ?? CHAIN_LIMIT_SECONDS;
      const seconds = temporary ? Math.min(asked, CHAIN_LIMIT_SECONDS) : asked;
      // Up to 1 hour the source's session assumes the role (its MFA code lasts the day). Longer is role chaining, which
      // AWS refuses: that takes the long-term keys and an MFA code per session.
      const chain = temporary || (seconds <= CHAIN_LIMIT_SECONDS && (!role.mfaSerial || role.mfaSerial === source?.mfaSerial));
      let keys: StsKeys;
      if (chain) {
        const s = await sessionCredentials(role.sourceProfile, requestedBy, reason);
        if (!s.ok) return s;
        keys = { accessKeyId: s.credentials.AccessKeyId, secretAccessKey: s.credentials.SecretAccessKey, sessionToken: s.credentials.SessionToken };
      } else {
        const k = await keysFor(role.sourceProfile, requestedBy, reason);
        if (!k.ok) return k;
        keys = k.keys;
      }
      const c = await cli();
      if ("ok" in c) return c;
      const assume = (mfa?: { serial: string; code: string }) =>
        assumeRole(c, keys, {
          region: stsRegion(source?.region, source?.partition),
          roleArn: role.roleArn,
          sessionName: role.sessionName ?? `mintkeep-${Math.floor(deps.now() / 1000)}`,
          seconds,
          ...(role.externalId ? { externalId: role.externalId } : {}),
          ...(mfa ? { mfa } : {}),
        });
      const serial = temporary ? role.mfaSerial : chain ? undefined : (role.mfaSerial ?? source?.mfaSerial);
      return serial ? withMfa(profile, requestedBy, serial, live, assume) : assume();
    });
  }

  const all = Object.values(caches);

  return {
    sessionCredentials,
    federationCredentials,
    forget(profile: string) {
      stamps.bump(profile);
      for (const cache of all) cache.delete(profile);
    },
    clear() {
      stamps.bumpAll();
      for (const cache of all) cache.clear();
    },
    /** The latest expiry per profile. */
    activeSessions(): { profile: string; expiresAt: string }[] {
      const latest = new Map<string, string>();
      for (const map of all) {
        for (const [profile, c] of map) {
          if (!c.Expiration || Date.parse(c.Expiration) <= deps.now()) continue;
          const before = latest.get(profile);
          if (!before || Date.parse(c.Expiration) > Date.parse(before)) latest.set(profile, c.Expiration);
        }
      }
      return [...latest].map(([profile, expiresAt]) => ({ profile, expiresAt }));
    },
    sessions(): { profile: string; expiresAt: string }[] {
      const live = new Map([...caches.plain, ...caches.session, ...caches.role, ...caches.sso]);
      return [...live]
        .filter(([, c]) => fresh(c))
        .map(([profile, c]) => ({ profile, expiresAt: c.Expiration! }))
        .sort((a, b) => a.profile.localeCompare(b.profile));
    },
  };
}

export type CredentialBroker = ReturnType<typeof createCredentialBroker>;
