// Pure. All checks happen before anything is written. A failed plan returns the text unchanged.
import { appendSections, plan, upsertSection } from "../awsConfig/edit";
import { credentialProcessCommand, exportedNameProblem, profileSection, sessionSection, type ParsedProfiles } from "../awsConfig/profiles";
import type { ConfigEdit } from "../awsConfig/write";
import { isValidRegion, nameProblem, newProfileProblems, normalizeStartUrl, ssoSessionValues } from "../../shared/sso";
import { SSO_IN_VAULT, VAULT_SSO_KEYS } from "../../shared/vault";
import type {
  ConfigErrorCode,
  CreateSsoProfilesRequest,
  CreateSsoProfilesResult,
  FailureOf,
  SaveSsoSessionRequest,
  SaveSsoSessionResult,
  UpgradeSsoRequest,
  UpgradeSsoResult,
} from "../../shared/types";
import { legacySsoGroups } from "./sessions";

type Failure = FailureOf<ConfigErrorCode>;
const fail = (code: ConfigErrorCode, message: string): Failure => ({ ok: false, code, message });

export function planSaveSession(text: string, parsed: ParsedProfiles, req: SaveSsoSessionRequest, inVault = false): ConfigEdit<SaveSsoSessionResult> {
  return plan(text, () => {
    const problem = nameProblem(req.name);
    if (problem) return fail("invalid", `Session name: ${problem.toLowerCase()}.`);
    const startUrl = normalizeStartUrl(req.startUrl);
    if (!startUrl) return fail("invalid", "The start URL must be an https:// address, like https://my-org.awsapps.com/start.");
    if (!isValidRegion(req.region)) return fail("invalid", `"${req.region}" isn't an AWS region, like eu-west-1.`);
    const exists = parsed.ssoSessions.some((s) => s.name === req.name);

    if (req.create) {
      if (exists) return fail("exists", `An SSO session named "${req.name}" already exists.`);
      const values = { ...ssoSessionValues(startUrl, req.region), ...(inVault ? { [SSO_IN_VAULT]: "true" } : {}) };
      return { text: appendSections(text, [{ name: sessionSection(req.name), values }]), result: { ok: true } };
    }
    if (!exists) return fail("not_found", `There's no SSO session "${req.name}" in your AWS config.`);
    return { text: upsertSection(text, sessionSection(req.name), { sso_start_url: startUrl, sso_region: req.region }), result: { ok: true } };
  });
}

/** In a session in the vault the profiles get our `credential_process` (`program`) and `mintkeep_sso_*` keys. */
export function planCreateProfiles(text: string, parsed: ParsedProfiles, req: CreateSsoProfilesRequest, program = "mintkeep"): ConfigEdit<CreateSsoProfilesResult> {
  return plan(text, () => {
    const session = parsed.ssoSessions.find((s) => s.name === req.session);
    if (!session) {
      return fail("not_found", `There's no SSO session "${req.session}" in your AWS config.`);
    }
    if (!isValidRegion(req.region)) return fail("invalid", `"${req.region}" isn't an AWS region, like eu-west-1.`);
    if (req.profiles.length === 0) return fail("invalid", "Pick at least one account and role.");
    const existing = new Set(parsed.profiles.map((p) => p.name));
    const first = [...newProfileProblems(req.profiles, existing)][0];
    if (first) {
      const name = req.profiles[first[0]]!.name;
      return fail(existing.has(name) ? "exists" : "invalid", `Profile "${name}": ${first[1].toLowerCase()}.`);
    }
    const exported = req.profiles.map((p) => exportedNameProblem(parsed, p.name)).find(Boolean);
    if (exported) return fail("exists", `${exported}.`);
    const sections = req.profiles.map((p) => ({
      name: profileSection(p.name),
      values: session.vault
        ? {
            [VAULT_SSO_KEYS.sso_session]: req.session,
            [VAULT_SSO_KEYS.sso_account_id]: p.accountId,
            [VAULT_SSO_KEYS.sso_role_name]: p.roleName,
            region: req.region,
            credential_process: credentialProcessCommand(program, p.name),
          } as Record<string, string>
        : { sso_session: req.session, sso_account_id: p.accountId, sso_role_name: p.roleName, region: req.region } as Record<string, string>,
    }));
    return { text: appendSections(text, sections), result: { ok: true, created: req.profiles.map((p) => p.name) } };
  });
}

/**
 * The session gets the start URL, region and refresh-token scope. Each profile gets `sso_session` instead of its own.
 */
export function planUpgradeSso(text: string, parsed: ParsedProfiles, req: UpgradeSsoRequest): ConfigEdit<UpgradeSsoResult> {
  return plan(text, () => {
    const group = legacySsoGroups(parsed).find((g) => g.startUrl === req.startUrl && g.region === req.region);
    if (!group?.upgrade) return fail("not_found", "These profiles already use an SSO session.");
    const { session, create } = group.upgrade;
    // The config changed since the dialog showed the name.
    if (session !== req.session) return fail("exists", "Your AWS config changed. Close this and try again.");
    let next = text;
    if (create) {
      const values = ssoSessionValues(normalizeStartUrl(group.startUrl)!, group.region!);
      next = appendSections(next, [{ name: sessionSection(session), values }]);
    }
    for (const name of group.profiles) {
      next = upsertSection(next, profileSection(name), { sso_session: session, sso_start_url: null, sso_region: null });
    }
    return { text: next, result: { ok: true, session } };
  });
}
