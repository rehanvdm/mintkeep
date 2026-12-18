// What each tool's profiles become in plain AWS config. Pure and browser-safe. No secrets here: keys are read later, by
// `ref`, and go into the vault. Key profiles keep the tool's `credential_process` until then.
import { upsertSection } from "../awsConfig/edit";
import { parseIni, sectionValues, type IniSection } from "../awsConfig/ini";
import { isLegacySection, parseProfiles, parseRoleArn, parseVaultCommand, profileSection, runsProgram as runs, sectionTarget } from "../awsConfig/profiles";
import { stripKeys, type AwsTexts } from "../profileEdits";
import { planUpgradeSso } from "../sso/configEdits";
import { legacySsoGroups } from "../sso/sessions";
import { importLabel } from "../../shared/imports";
import { nameProblem } from "../../shared/sso";
import type { ImportItem, ImportSource } from "../../shared/types";

export interface SourcePlan {
  items: ImportItem[];
  keys: { profile: string; ref: string }[];
  config: string;
  credentials: string;
  /** Leapp: the plan again, writing nothing for the sessions whose keys couldn't be read, so a retry can import them. */
  without?(refs: string[]): SourcePlan;
}

function profileSections(configText: string): { profile: string; section: IniSection; v: Record<string, string> }[] {
  return parseIni(configText).sections.flatMap((section) => {
    const target = sectionTarget(section.name);
    return target && "profile" in target ? [{ profile: target.profile, section, v: sectionValues(section) }] : [];
  });
}

function finishSso(p: SourcePlan, names: string[]): SourcePlan {
  const wanted = new Set(names);
  let config = p.config;
  for (let i = 0; i < 100; i++) {
    const parsed = parseProfiles(config, p.credentials);
    const g = legacySsoGroups(parsed).find((x) => x.upgrade && x.region && x.profiles.some((n) => wanted.has(n)));
    if (!g) break;
    const e = planUpgradeSso(config, parsed, { startUrl: g.startUrl, region: g.region!, session: g.upgrade!.session });
    if (!e.result.ok) break;
    config = e.text;
  }
  return { ...p, config };
}

/** The import must not replace keys or a command that the profile already has. */
function ownCredentials(t: AwsTexts, profile: string, v: Record<string, string> | undefined, tool: ImportSource): string | undefined {
  const command = v?.credential_process;
  if (command && parseVaultCommand(command)) return "MintKeep already has it";
  const creds = parseIni(t.credentialsText).sections.find((s) => s.name === profile);
  if ([v, creds && sectionValues(creds)].some((x) => x && (x.aws_access_key_id || isLegacySection(x)))) return "It has access keys in your AWS files";
  if (command && !runs(tool, command)) return `It has a credential_process that isn't ${importLabel(tool)}'s`;
  return undefined;
}

const GRANTED_SSO = ["granted_sso_start_url", "granted_sso_region", "granted_sso_account_id", "granted_sso_role_name"] as const;

export function hasGranted(configText: string): boolean {
  return profileSections(configText).some(({ v }) => v.granted_sso_start_url || runs("granted", v.credential_process));
}

export function planGranted(t: AwsTexts, only?: string): SourcePlan {
  const p: SourcePlan = { items: [], keys: [], config: t.configText, credentials: t.credentialsText };
  const sso: string[] = [];
  for (const { profile, section, v } of profileSections(t.configText)) {
    if (only && profile !== only) continue;
    if (v.granted_sso_start_url) {
      const missing = GRANTED_SSO.find((k) => !v[k]);
      if (missing) {
        p.items.push({ profile, kind: "sso", skip: `It has no ${missing}` });
        continue;
      }
      p.config = upsertSection(p.config, section.name, {
        sso_start_url: v.granted_sso_start_url,
        sso_region: v.granted_sso_region!,
        sso_account_id: v.granted_sso_account_id!,
        sso_role_name: v.granted_sso_role_name!,
        ...Object.fromEntries([...GRANTED_SSO, "granted_sso_registration_scopes", "common_fate_generated_from"].map((k) => [k, null])),
        credential_process: null,
      });
      p.items.push({ profile, kind: "sso" });
      sso.push(profile);
    } else if (runs("granted", v.credential_process)) {
      const skip = ownCredentials(t, profile, v, "granted");
      p.items.push({ profile, kind: "keys", ...(skip ? { skip } : {}) });
      if (!skip) p.keys.push({ profile, ref: profile });
    }
  }
  return finishSso(p, sso);
}

export const usesAwsVault = (configText: string) => profileSections(configText).some(({ v }) => runs("aws-vault", v.credential_process));

/** `stored`: the profile names aws-vault has keys for (`aws-vault list --credentials`). `only`: one profile, as in Granted. */
export function planAwsVault(t: AwsTexts, stored: string[], only?: string): SourcePlan {
  const p: SourcePlan = { items: [], keys: [], config: t.configText, credentials: t.credentialsText };
  const sections = new Map(profileSections(t.configText).filter((s) => !only || s.profile === only).map((s) => [s.profile, s]));
  for (const profile of only ? stored.filter((x) => x === only) : stored) {
    const s = sections.get(profile);
    const skip =
      s && (s.v.role_arn || s.v.sso_session || s.v.sso_start_url) ? "It is a role or SSO profile in your AWS config" : ownCredentials(t, profile, s?.v, "aws-vault");
    p.items.push({ profile, kind: "keys", ...(skip ? { skip } : {}) });
    if (!skip) p.keys.push({ profile, ref: profile });
  }
  // Roles and SSO profiles that run aws-vault work without it once their source is MintKeep's.
  for (const { profile, section, v } of sections.values()) {
    if (stored.includes(profile) || !runs("aws-vault", v.credential_process)) continue;
    const kind = v.role_arn ? "role" : v.sso_session || v.sso_start_url ? "sso" : undefined;
    if (!kind) {
      p.items.push({ profile, kind: "keys", skip: "aws-vault has no keys for it" });
      continue;
    }
    p.config = upsertSection(p.config, section.name, { credential_process: null });
    p.items.push({ profile, kind });
  }
  return finishSso(
    p,
    p.items.filter((i) => i.kind === "sso" && !i.skip).map((i) => i.profile),
  );
}

export interface LeappSession {
  sessionId: string;
  sessionName: string;
  type: string;
  region?: string;
  profileId?: string;
  mfaDevice?: string;
  roleArn?: string;
  parentSessionId?: string;
  roleSessionName?: string;
  awsSsoConfigurationId?: string;
}

export interface LeappWorkspace {
  sessions: LeappSession[];
  profiles: { id: string; name: string }[];
  ssoIntegrations: { id: string; alias?: string; portalUrl: string; region: string }[];
}

const obj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
/** Leapp saves its classes as they are: private fields keep their `_`. */
const list = (o: Record<string, unknown>, name: string) => (Array.isArray(o[`_${name}`]) ? o[`_${name}`] : Array.isArray(o[name]) ? o[name] : []) as unknown[];

/** Tolerant: anything it can't read is left out. */
export function parseLeappWorkspace(json: string): LeappWorkspace | undefined {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (!obj(data)) return undefined;
  const sessions = list(data, "sessions").filter(obj).flatMap((s): LeappSession[] => {
    const sessionId = str(s.sessionId);
    const type = str(s.type);
    if (!sessionId || !type) return [];
    const opt = (k: keyof LeappSession) => (str(s[k]) ? { [k]: str(s[k]) } : {});
    return [
      {
        sessionId,
        type,
        sessionName: str(s.sessionName) ?? sessionId,
        ...opt("region"),
        ...opt("profileId"),
        ...opt("mfaDevice"),
        ...opt("roleArn"),
        ...opt("parentSessionId"),
        ...opt("roleSessionName"),
        ...opt("awsSsoConfigurationId"),
      },
    ];
  });
  const profiles = list(data, "profiles").filter(obj).flatMap((p) => (str(p.id) && str(p.name) ? [{ id: str(p.id)!, name: str(p.name)! }] : []));
  const ssoIntegrations = list(data, "awsSsoIntegrations")
    .filter(obj)
    .flatMap((i) => (str(i.id) && str(i.portalUrl) && str(i.region) ? [{ id: str(i.id)!, alias: str(i.alias), portalUrl: str(i.portalUrl)!, region: str(i.region)! }] : []));
  return { sessions, profiles, ssoIntegrations };
}

export const leappKeyNames = (sessionId: string) => ({
  accessKeyId: `${sessionId}-iam-user-aws-session-access-key-id`,
  secretAccessKey: `${sessionId}-iam-user-aws-session-secret-access-key`,
});

/** Leapp writes an SSO role as `arn:aws:iam::<account>/<role>`, without `role/` (aws-sso-integration-service.ts). */
const leappSsoRole = (arn: string) => {
  const m = /^arn:[\w-]+:iam::(\d{12})\/([^/]+)$/.exec(arn);
  return m ? { accountId: m[1]!, roleName: m[2]! } : parseRoleArn(arn);
};

const LEAPP_AWS = ["awsIamUser", "awsIamRoleChained", "awsSsoRole", "awsIamRoleFederated"];
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "leapp";

/**
 * Each session becomes a profile named after its Leapp named profile. Sessions on "default", or on a name several
 * sessions share, use the session's name. The rule doesn't look at the AWS files, so a name stays the same after the
 * import. A name the AWS files already use is skipped, except the sections Leapp writes itself.
 */
export function planLeapp(t: AwsTexts, w: LeappWorkspace, unreadable: string[] = [], only?: string): SourcePlan {
  const p: SourcePlan = { items: [], keys: [], config: t.configText, credentials: t.credentialsText };
  const aws = w.sessions.filter((s) => LEAPP_AWS.includes(s.type));
  const profileName = (s: LeappSession) => w.profiles.find((x) => x.id === s.profileId)?.name ?? "default";
  const shared = new Map<string, number>();
  for (const s of aws) shared.set(profileName(s), (shared.get(profileName(s)) ?? 0) + 1);
  const taken = new Set([
    ...profileSections(t.configText).filter(({ v }) => !runs("leapp", v.credential_process)).map((x) => x.profile),
    ...parseIni(t.credentialsText).sections.filter((s) => !sectionValues(s).aws_session_token).map((s) => s.name),
  ]);
  // The AWS CLI ignores a profile name with a space, so a Leapp name it can't use becomes a slug.
  const firstName = (s: LeappSession) => {
    const own = profileName(s);
    if (shared.get(own)! > 1 || own === "default") return slug(s.sessionName);
    return nameProblem(own) ? slug(own) : own;
  };
  const firstCount = new Map<string, number>();
  for (const s of aws) firstCount.set(firstName(s), (firstCount.get(firstName(s)) ?? 0) + 1);
  const names = new Map<string, string>();
  const used = new Set<string>();
  for (const s of aws) {
    // SSO sessions are named after the account: roles in one account add their role name, then a number.
    const role = s.type === "awsSsoRole" && firstCount.get(firstName(s))! > 1 && s.roleArn ? leappSsoRole(s.roleArn)?.roleName : undefined;
    const base = role ? `${firstName(s)}-${slug(role)}` : firstName(s);
    let name = base;
    for (let n = 2; used.has(name); n++) name = `${base}-${n}`;
    used.add(name);
    names.set(s.sessionId, name);
  }
  // A chained role can't work without its parents: one row brings those not imported yet.
  const wanted = new Set<string>();
  let next = only ? aws.find((s) => names.get(s.sessionId) === only) : undefined;
  while (next && !wanted.has(next.sessionId)) {
    wanted.add(next.sessionId);
    const parent = next.parentSessionId;
    next = aws.find((s) => s.sessionId === parent && !taken.has(names.get(s.sessionId)!));
  }
  const skip = (profile: string, kind: ImportItem["kind"], why: string) => p.items.push({ profile, kind, skip: why });
  const write = (profile: string, values: Record<string, string | undefined>) => {
    const set = Object.fromEntries(Object.entries(values).filter((e): e is [string, string] => Boolean(e[1])));
    p.config = upsertSection(p.config, profileSection(profile), { ...set, credential_process: null });
    p.credentials = stripKeys(p.credentials, profile);
  };
  const sso: string[] = [];
  const done = new Set<string>();
  // Parents first: a chained role names its parent's profile.
  const order = [...aws].sort((a, b) => Number(a.type === "awsIamRoleChained") - Number(b.type === "awsIamRoleChained"));
  for (const s of order) {
    const profile = names.get(s.sessionId)!;
    const kind = s.type === "awsIamUser" ? "keys" : s.type === "awsSsoRole" ? "sso" : "role";
    if (unreadable.includes(s.sessionId) || (only && !wanted.has(s.sessionId))) continue;
    if (taken.has(profile)) {
      skip(profile, kind, `A profile named ${profile} already exists`);
      continue;
    }
    if (s.type === "awsIamRoleFederated") {
      skip(profile, kind, "MintKeep doesn't support SAML sign-in");
      continue;
    }
    if (s.type === "awsIamUser") {
      write(profile, { region: s.region, mfa_serial: s.mfaDevice });
      p.keys.push({ profile, ref: s.sessionId });
    } else if (s.type === "awsIamRoleChained") {
      const parent = s.parentSessionId && names.get(s.parentSessionId);
      // A parent imported earlier is in the AWS files under the same name.
      if (!s.roleArn || !parent || !(done.has(parent) || taken.has(parent))) {
        skip(profile, kind, "Its parent session isn't imported");
        continue;
      }
      write(profile, { role_arn: s.roleArn, source_profile: parent, role_session_name: s.roleSessionName, region: s.region });
    } else {
      const sso_ = w.ssoIntegrations.find((i) => i.id === s.awsSsoConfigurationId);
      const role = s.roleArn ? leappSsoRole(s.roleArn) : undefined;
      if (!sso_ || !role) {
        skip(profile, kind, "Its SSO integration is missing");
        continue;
      }
      write(profile, { sso_start_url: sso_.portalUrl, sso_region: sso_.region, sso_account_id: role.accountId, sso_role_name: role.roleName, region: s.region });
      sso.push(profile);
    }
    p.items.push({ profile, kind });
    done.add(profile);
  }
  // Leapp's temporary keys under its named profiles: they stop working when Leapp stops.
  const leappNames = new Set(aws.filter((s) => done.has(names.get(s.sessionId)!)).map(profileName));
  for (const s of parseIni(p.credentials).sections) if (leappNames.has(s.name) && sectionValues(s).aws_session_token) p.credentials = stripKeys(p.credentials, s.name);
  return { ...finishSso(p, sso), without: (refs) => planLeapp(t, w, refs, only) };
}
