// Browser-safe: the backend passes real files and the AWS CLI's caches, the UI mock in-memory ones.
import { parseProfiles, type ParsedProfiles, type SsoSession } from "../awsConfig/profiles";
import type { ConfigEdit } from "../awsConfig/write";
import type { FetchLike } from "../http";
import type { AwsTexts } from "../profileEdits";
import type { CredentialsResult, SsoRoleCredentials } from "../sessions/broker";
import type { Prompts } from "../sessions/prompts";
import type { SsoSecret, Vault } from "../vault/types";
import { ensureUnlocked, type VaultUse } from "../vault/use";
import type { ConfigErrorCode, CredentialErrorCode, FailureOf, MoveSsoRequest, MoveSsoResult, SsoVaultResult } from "../../shared/types";
import type { OidcToken } from "./oidc";
import { getRoleCredentials } from "./portal";
import { planMoveSsoOut, planMoveSsoSession, planSsoWriteCache, ssoMoveTargets } from "./vaultMove";
import type { VaultSso, VaultSsoCode } from "./vaultSso";

export interface SsoVaultDeps {
  vault: Pick<Vault, "status">;
  prompts: Pick<Prompts, "ask">;
  vaultUse: Pick<VaultUse, "use">;
  sso: VaultSso;
  fetch: FetchLike;
  read(): Promise<AwsTexts>;
  edit<R>(plan: (text: string, parsed: ParsedProfiles) => ConfigEdit<R>): Promise<R | FailureOf<ConfigErrorCode>>;
  ensureCliTool(): Promise<{ ok: true; path: string } | { ok: false; message: string }>;
  forget(profile: string): void;
  takeCliSignIn(s: SsoSession): Promise<{ secret?: SsoSecret; token?: OidcToken }>;
  removeCliCache(session: string, profiles: string[], configTextBefore: string): Promise<void>;
  removeCacheCopy(session: string): Promise<void>;
  notify?(): void;
}

export const credentialFailure = (f: FailureOf<VaultSsoCode>): FailureOf<CredentialErrorCode> => ({
  ok: false,
  code: f.code === "not_found" ? "not_in_vault" : f.code === "login_failed" ? "portal_failed" : f.code,
  message: f.message,
});

export function createSsoVaultActions(deps: SsoVaultDeps) {
  const sessions = async () => {
    const t = await deps.read();
    return parseProfiles(t.configText, t.credentialsText).ssoSessions;
  };

  const ssoCredentials: SsoRoleCredentials = async (profile, sso, requestedBy, reason): Promise<CredentialsResult> => {
    const s = (await sessions()).find((x) => x.name === sso.session);
    if (!s?.vault) return { ok: false, code: "not_in_vault", message: `SSO session "${sso.session}" isn't in the vault. Click "Move to vault" in MintKeep.` };
    // A token the portal no longer takes (ended in IAM Identity Center) is dropped and renewed once.
    for (let attempt = 0; ; attempt++) {
      const t = await deps.sso.accessToken(s, { profile, requestedBy, reason });
      if (!t.ok) return credentialFailure(t);
      const r = await getRoleCredentials(deps.fetch, s.region!, t.accessToken, sso);
      if (r.ok) return r;
      if (r.code !== "sso_login_required" || attempt > 0) {
        return { ok: false, code: r.code === "sso_login_required" ? "sso_login_required" : "portal_failed", message: r.message };
      }
      deps.sso.expire(s.name);
    }
  };

  async function openVaultFor(session: string, reason: string): Promise<FailureOf<"locked"> | undefined> {
    const open = await ensureUnlocked(deps.vault, deps.prompts, { profile: session, requestedBy: "app", reason });
    if (open === "ok") return undefined;
    return { ok: false, code: "locked", message: open === "no_vault" ? "Create the vault first." : "Unlock cancelled." };
  }

  async function moveNow({ session, deleteCliCache }: MoveSsoRequest): Promise<MoveSsoResult> {
    const locked = await openVaultFor(session, `Moving ${session} into the vault`);
    if (locked) return locked;
    const tool = await deps.ensureCliTool();
    if (!tool.ok) return { ok: false, code: "install_failed", message: tool.message };
    const before = await deps.read();
    const parsed = parseProfiles(before.configText, before.credentialsText);
    const s = parsed.ssoSessions.find((x) => x.name === session);
    if (!s) return { ok: false, code: "not_found", message: `There's no SSO session "${session}" in your AWS config.` };
    const targets = ssoMoveTargets(parsed.profiles, session);
    // The AWS CLI's sign-in comes along, so the session stays signed in.
    if (!s.vault && s.startUrl && s.region) {
      const taken = await deps.takeCliSignIn(s);
      if (taken.secret || taken.token) {
        try {
          await deps.sso.adopt(s, taken);
        } catch (err) {
          return { ok: false, code: "write_failed", message: (err as Error).message };
        }
      }
    }
    const r = await deps.edit((text, p) => planMoveSsoSession(text, p, session, tool.path));
    if (!r.ok) return r;
    if (deleteCliCache) await deps.removeCliCache(session, [...targets.profiles, ...targets.roles], before.configText).catch(() => undefined);
    for (const name of [...r.profiles, ...r.roles]) deps.forget(name);
    deps.notify?.();
    return { ...r, signedIn: deps.sso.state(s).status === "signed-in" };
  }

  return {
    ssoCredentials,

    moveSsoToVault(req: MoveSsoRequest): Promise<MoveSsoResult> {
      return deps.vaultUse.use(() => moveNow(req));
    },

    async moveSsoOutOfVault({ session }: { session: string }): Promise<SsoVaultResult> {
      const r = await deps.edit((text, parsed) => planMoveSsoOut(text, parsed, session));
      if (!r.ok) return r;
      for (const name of [...r.profiles, ...r.roles]) deps.forget(name);
      // The sign-in leaves the vault when it's open; a locked vault keeps it until the session moves back.
      await deps.sso.forget(session).catch(() => undefined);
      deps.notify?.();
      return { ok: true };
    },

    async setSsoWriteCache({ session, on }: { session: string; on: boolean }): Promise<SsoVaultResult> {
      const r = await deps.edit((text, parsed) => planSsoWriteCache(text, parsed, session, on));
      if (!r.ok) return r;
      const s = (await sessions()).find((x) => x.name === session);
      if (on && s) await deps.sso.syncCache(s);
      if (!on) await deps.removeCacheCopy(session).catch(() => undefined);
      return { ok: true };
    },
  };
}
