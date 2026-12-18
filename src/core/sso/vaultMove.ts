// Pure and browser-safe. The vault side (the sign-in, the AWS CLI's cache files) is the caller's job.
import { plan, renameKeys, upsertSection } from "../awsConfig/edit";
import { credentialProcessCommand, profileSection, sessionSection, type ParsedProfiles } from "../awsConfig/profiles";
import type { ConfigEdit } from "../awsConfig/write";
import { APP_ROLE_KEYS, SSO_IN_VAULT, SSO_WRITE_CACHE, VAULT_SSO_KEYS } from "../../shared/vault";
import type { ConfigErrorCode, FailureOf, ProfileSummary } from "../../shared/types";

type Failure = FailureOf<ConfigErrorCode>;
const fail = (code: ConfigErrorCode, message: string): Failure => ({ ok: false, code, message });

/** The roles that use one of `sources` as source, and the roles on those. */
function rolesOn(profiles: ProfileSummary[], sources: string[]): ProfileSummary[] {
  const found: ProfileSummary[] = [];
  const reached = new Set(sources);
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of profiles) {
      if (p.kind !== "role" || reached.has(p.name) || !p.sourceProfile || !reached.has(p.sourceProfile)) continue;
      reached.add(p.name);
      found.push(p);
      grew = true;
    }
  }
  return found;
}

export function ssoMoveTargets(all: ProfileSummary[], session: string): { profiles: string[]; roles: string[] } {
  const profiles = all.filter((p) => p.kind === "sso" && p.ssoSession === session && !p.vault).map((p) => p.name);
  const inVault = all.filter((p) => p.kind === "sso" && p.ssoSession === session && p.vault).map((p) => p.name);
  const roles = rolesOn(all, [...profiles, ...inVault]).filter((p) => !p.appRole);
  return { profiles, roles: roles.map((p) => p.name) };
}

/** Running it again moves profiles added since. */
export function planMoveSsoSession(
  text: string,
  parsed: ParsedProfiles,
  session: string,
  program: string,
): ConfigEdit<{ ok: true; profiles: string[]; roles: string[] } | Failure> {
  return plan(text, () => {
    const s = parsed.ssoSessions.find((x) => x.name === session);
    if (!s) return fail("not_found", `There's no SSO session "${session}" in your AWS config.`);
    if (!s.startUrl || !s.region) return fail("invalid", `SSO session "${session}" needs a start URL and a region. Edit the session first.`);
    const { profiles, roles } = ssoMoveTargets(parsed.profiles, session);
    let next = s.vault ? text : upsertSection(text, sessionSection(session), { [SSO_IN_VAULT]: "true" });
    for (const name of profiles) {
      next = renameKeys(next, profileSection(name), VAULT_SSO_KEYS);
      next = upsertSection(next, profileSection(name), { credential_process: credentialProcessCommand(program, name) });
    }
    for (const name of roles) {
      next = renameKeys(next, profileSection(name), APP_ROLE_KEYS);
      next = upsertSection(next, profileSection(name), { credential_process: credentialProcessCommand(program, name) });
    }
    return { text: next, result: { ok: true, profiles, roles } };
  });
}

/** Back to plain AWS config, which reads the AWS CLI's cache. */
export function planMoveSsoOut(text: string, parsed: ParsedProfiles, session: string): ConfigEdit<{ ok: true; profiles: string[]; roles: string[] } | Failure> {
  return plan(text, () => {
    const s = parsed.ssoSessions.find((x) => x.name === session);
    if (!s?.vault) return fail("not_found", `SSO session "${session}" isn't in the vault.`);
    const profiles = parsed.profiles.filter((p) => p.kind === "sso" && p.ssoSession === session && p.vault).map((p) => p.name);
    const roles = rolesOn(parsed.profiles, profiles)
      .filter((p) => p.appRole)
      .map((p) => p.name);
    let next = upsertSection(text, sessionSection(session), { [SSO_IN_VAULT]: null, [SSO_WRITE_CACHE]: null });
    const back = (keys: Record<string, string>) => Object.fromEntries(Object.entries(keys).map(([aws, ours]) => [ours, aws]));
    for (const name of profiles) next = upsertSection(renameKeys(next, profileSection(name), back(VAULT_SSO_KEYS)), profileSection(name), { credential_process: null });
    for (const name of roles) next = upsertSection(renameKeys(next, profileSection(name), back(APP_ROLE_KEYS)), profileSection(name), { credential_process: null });
    return { text: next, result: { ok: true, profiles, roles } };
  });
}

export function planSsoWriteCache(text: string, parsed: ParsedProfiles, session: string, on: boolean): ConfigEdit<{ ok: true } | Failure> {
  return plan(text, () => {
    const s = parsed.ssoSessions.find((x) => x.name === session);
    if (!s?.vault) return fail("not_found", `SSO session "${session}" isn't in the vault.`);
    return { text: upsertSection(text, sessionSection(session), { [SSO_WRITE_CACHE]: on ? "true" : null }), result: { ok: true } };
  });
}
