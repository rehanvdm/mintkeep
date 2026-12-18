// Turn parsed config + credentials files into ProfileSummary objects. Pure (no fs), browser-safe.
// Secret values are read only to detect that keys exist; they never leave this function.
import { partitionForRegion } from "../../shared/consoleUrl";
import { hiddenNameProblem } from "../../shared/exports";
import type { HiddenProfile, ImportSource, ProfileKind, ProfileSummary } from "../../shared/types";
import { APP_ROLE_KEYS, SSO_IN_VAULT, SSO_WRITE_CACHE, VAULT_SSO_KEYS } from "../../shared/vault";
import { parseIni, sectionValues } from "./ini";

export interface SsoSession {
  name: string;
  startUrl?: string;
  region?: string;
  vault?: true;
  writeCache?: true;
}

export interface ParsedProfiles {
  profiles: ProfileSummary[];
  ssoSessions: SsoSession[];
  warnings: string[];
  /** The sections `profiles` leaves out: exports, the old CloudGlance app's exports, agents' companions. */
  hidden: Record<string, HiddenProfile>;
  appRoles: Record<string, AppRoleConfig>;
}

export interface AppRoleConfig {
  roleArn: string;
  sourceProfile: string;
  durationSeconds?: number;
  externalId?: string;
  sessionName?: string;
  /** Without it the source's is used. */
  mfaSerial?: string;
}

/** A role MintKeep assumes itself: our `credential_process` for this same profile, the role in mintkeep_* keys. */
export function appRoleOf(name: string, v: Record<string, string>): AppRoleConfig | undefined {
  const roleArn = v[APP_ROLE_KEYS.role_arn];
  const sourceProfile = v[APP_ROLE_KEYS.source_profile];
  if (!roleArn || !sourceProfile || !v.credential_process || vaultProfileOf(v.credential_process) !== name) return undefined;
  const seconds = Number(v.duration_seconds);
  return {
    roleArn,
    sourceProfile,
    ...(Number.isInteger(seconds) && seconds > 0 ? { durationSeconds: seconds } : {}),
    ...(v.external_id ? { externalId: v.external_id } : {}),
    ...(v.role_session_name ? { sessionName: v.role_session_name } : {}),
    ...(v.mfa_serial ? { mfaSerial: v.mfa_serial } : {}),
  };
}

/** Returns the `mintkeep_sso_*` keys under their AWS names. */
export function vaultSsoOf(name: string, v: Record<string, string>): Record<string, string> | undefined {
  if (!v[VAULT_SSO_KEYS.sso_session] && !v[VAULT_SSO_KEYS.sso_account_id]) return undefined;
  if (!v.credential_process || vaultProfileOf(v.credential_process) !== name) return undefined;
  const out: Record<string, string> = {};
  for (const [aws, ours] of Object.entries(VAULT_SSO_KEYS)) if (v[ours]) out[aws] = v[ours];
  return out;
}

/** Exported sections are hidden from the list, so the message must say why the name is taken. */
export const exportedNameProblem = (parsed: ParsedProfiles, name: string) => hiddenNameProblem(parsed.hidden, name);

const ROLE_ARN = /^arn:(aws[a-z-]*):iam::(\d{12}):role\/(?:.*\/)?([^/]+)$/;

export function parseRoleArn(arn: string): { partition: string; accountId: string; roleName: string } | undefined {
  const m = ROLE_ARN.exec(arn.trim());
  return m ? { partition: m[1]!, accountId: m[2]!, roleName: m[3]! } : undefined;
}

/**
 * Our own `credential_process` command, split up: `mintkeep credential-process --profile NAME [--scoped]`, with
 * the program optionally as a (quoted) absolute path. `scoped`: an agent's companion profile.
 */
export function parseVaultCommand(command: string): { program: string; profile: string; scoped: boolean } | undefined {
  const m = /^\s*(?:"([^"]+)"|'([^']+)'|(\S+))\s+credential-process\s+--profile\s+(?:"([^"]+)"|'([^']+)'|(\S+))(\s+--scoped)?\s*$/.exec(command);
  if (!m) return undefined;
  const program = (m[1] ?? m[2] ?? m[3])!;
  if (!/(^|[\\/])mintkeep(\.cmd|\.exe)?$/i.test(program)) return undefined;
  return { program, profile: (m[4] ?? m[5] ?? m[6])!, scoped: Boolean(m[7]) };
}

/** The vault profile a `credential_process` command reads, if it's ours (not an agent's scoped companion). */
export const vaultProfileOf = (command: string) => {
  const ours = parseVaultCommand(command);
  return ours && !ours.scoped ? ours.profile : undefined;
};

export const companionSourceOf = (command: string) => {
  const ours = parseVaultCommand(command);
  return ours?.scoped ? ours.profile : undefined;
};

export const companionName = (profile: string) => `${profile}.agent`;

export function credentialProcessCommand(program: string, profile: string): string {
  const quote = (s: string) => (/^[\w./\\:@+-]+$/.test(s) ? s : `"${s}"`);
  return `${quote(program)} credential-process --profile ${quote(profile)}`;
}

export function vaultProgram(configText: string, profile: string): string {
  const section = profileSection(profile);
  const command = parseIni(configText).sections.filter((s) => s.name === section).map(sectionValues).findLast((v) => v.credential_process)?.credential_process;
  return (command && parseVaultCommand(command)?.program) || "mintkeep";
}

export const appRoleValues = (name: string, roleArn: string, source: string, program: string) => ({
  [APP_ROLE_KEYS.role_arn]: roleArn,
  [APP_ROLE_KEYS.source_profile]: source,
  credential_process: credentialProcessCommand(program, name),
});

export const scopedProcessCommand = (program: string, profile: string) => `${credentialProcessCommand(program, profile)} --scoped`;

const MFA_SERIAL = /^arn:(aws[a-z-]*):iam::(\d{12}):mfa\//;

export const EXPORTED_FROM = "mintkeep_exported_from";
export const LEGACY_EXPORT_MARK = "cloudglance_exported_profile";
export const LEGACY_EXPORT_SOURCE = "cloudglance_exported_profile_source";

/** A section MintKeep's export writes, or the old app's. Its keys are temporary copies of another profile's. */
export const isExportSection = (v: Record<string, string>) => Boolean(v[EXPORTED_FROM] || v[LEGACY_EXPORT_MARK]);

export const isLegacySection = (v: Record<string, string>) =>
  /^true$/i.test(v.cloudglance_is_encrypted ?? "") && Boolean(v.cloudglance_encrypted_aws_access_key_id && v.cloudglance_encrypted_aws_secret_access_key);

export function parseProfiles(configText: string, credentialsText: string): ParsedProfiles {
  const config = parseIni(configText);
  const credentials = parseIni(credentialsText);
  const warnings: string[] = [];
  const configValues = new Map<string, Record<string, string>>();
  const ssoSessions: SsoSession[] = [];
  const hidden: Record<string, HiddenProfile> = {};

  for (const issue of config.issues) warnings.push(`AWS config line ${issue.line + 1}: ${issue.message}`);
  for (const issue of credentials.issues) warnings.push(`AWS credentials line ${issue.line + 1}: ${issue.message}`);

  for (const section of config.sections) {
    const target = sectionTarget(section.name);
    if (!target) continue; // [services …] and unknown sections are not profiles
    const values = sectionValues(section);
    if ("ssoSession" in target) {
      const on = (k: string) => /^true$/i.test(values[k] ?? "");
      ssoSessions.push({
        name: target.ssoSession,
        startUrl: values.sso_start_url,
        region: values.sso_region,
        ...(on(SSO_IN_VAULT) ? { vault: true as const } : {}),
        ...(on(SSO_IN_VAULT) && on(SSO_WRITE_CACHE) ? { writeCache: true as const } : {}),
      });
      continue;
    }
    if (configValues.has(target.profile)) {
      warnings.push(`Profile "${target.profile}" is in the AWS config more than once. The AWS CLI will not load it`);
    }
    configValues.set(target.profile, { ...configValues.get(target.profile), ...values });
    const companionOf = values.credential_process ? companionSourceOf(values.credential_process) : undefined;
    if (companionOf) hidden[target.profile] = { kind: "companion", source: companionOf };
    if (isExportSection(values)) {
      const source = values[EXPORTED_FROM] || values[LEGACY_EXPORT_SOURCE] || undefined;
      hidden[target.profile] = { kind: values[EXPORTED_FROM] ? "export" : "old-export", ...(source ? { source } : {}) };
    }
  }

  const credentialValues = new Map<string, Record<string, string>>();
  for (const section of credentials.sections) {
    if (!section.name) continue;
    credentialValues.set(section.name, { ...credentialValues.get(section.name), ...sectionValues(section) });
  }

  const names = new Set([...configValues.keys(), ...credentialValues.keys()].filter((n) => !Object.hasOwn(hidden, n)));
  const sessionsByName = new Map(ssoSessions.map((s) => [s.name, s]));
  const appRoles: Record<string, AppRoleConfig> = {};
  for (const name of names) {
    const role = appRoleOf(name, configValues.get(name) ?? {});
    if (role) appRoles[name] = role;
  }
  const profiles = [...names]
    .map((name) => toSummary(name, configValues.get(name), credentialValues.get(name), sessionsByName, appRoles[name]))
    .sort((a, b) => a.name.localeCompare(b.name));
  // Roles on an IAM user go in the vault too; while its keys are plain, the IAM user moves first. So do roles on an
  // SSO profile in the vault or on a role MintKeep assumes: otherwise the AWS CLI caches their credentials on disk.
  const sources = new Set(profiles.filter((p) => (p.kind === "iam-user" && !p.legacy) || (p.kind === "sso" && p.vault) || p.appRole).map((p) => p.name));
  for (const p of profiles) if (p.kind === "role" && !p.appRole && sources.has(p.sourceProfile ?? "")) p.plainRole = true;

  return { profiles, ssoSessions, warnings, hidden, appRoles };
}

export const isCompanionOf = (parsed: Pick<ParsedProfiles, "hidden">, name: string, profile: string) =>
  parsed.hidden[name]?.kind === "companion" && parsed.hidden[name].source === profile;

export const profileSection = (name: string) => (name === "default" ? "default" : `profile ${name}`);
export const sessionSection = (name: string) => `sso-session ${name}`;

export function sectionTarget(name: string): { profile: string } | { ssoSession: string } | undefined {
  if (name === "default") return { profile: "default" };
  if (name.startsWith("profile ")) return { profile: name.slice("profile ".length).trim() };
  if (name.startsWith("sso-session ")) return { ssoSession: name.slice("sso-session ".length).trim() };
  return undefined;
}

/** A `credential_process` that runs `program`. Ours never counts: its profile name can be `granted` or `leapp`. */
export const runsProgram = (program: string, command: string | undefined) =>
  Boolean(command && !parseVaultCommand(command) && new RegExp(`(^|[\\\\/\\s"'])${program}(\\.exe)?["']?\\s`).test(`${command} `));

export function importSourceOf(v: Record<string, string>): ImportSource | undefined {
  if (v.granted_sso_start_url || runsProgram("granted", v.credential_process)) return "granted";
  if (runsProgram("aws-vault", v.credential_process)) return "aws-vault";
  return undefined;
}

type CredentialSource = Pick<ProfileSummary, "kind" | "accountId" | "partition" | "roleName" | "ssoSession" | "ssoStartUrl" | "ssoRegion" | "legacy"> & {
  vault?: boolean;
};

/** Same precedence as the AWS CLI. */
function credentialSource(name: string, c: Record<string, string>, hasKeys: boolean, sessions: Map<string, SsoSession>): CredentialSource {
  if (c.sso_session || c.sso_start_url || c.sso_account_id) {
    const session = c.sso_session ? sessions.get(c.sso_session) : undefined;
    return {
      kind: "sso",
      accountId: c.sso_account_id,
      roleName: c.sso_role_name,
      ssoSession: c.sso_session,
      ssoStartUrl: c.sso_start_url ?? session?.startUrl,
      ssoRegion: c.sso_region ?? session?.region,
      partition: partitionForRegion(c.sso_region ?? session?.region),
    };
  }
  if (c.role_arn) {
    const arn = parseRoleArn(c.role_arn);
    return { kind: "role", accountId: arn?.accountId, roleName: arn?.roleName, partition: arn?.partition };
  }
  // An IAM user's account and partition are in its MFA device ARN.
  const mfa = MFA_SERIAL.exec(c.mfa_serial ?? "");
  const user = { kind: "iam-user" as const, accountId: mfa?.[2], partition: mfa?.[1] ?? partitionForRegion(c.region) };
  // The old app's command can't work any more (it's gone, or needs the old app running); its keys are importable.
  if (isLegacySection(c)) return { ...user, legacy: true };
  if (c.credential_process) {
    return vaultProfileOf(c.credential_process) === name ? { ...user, vault: true } : { kind: "credential-process" };
  }
  return hasKeys ? user : { kind: "other" };
}

// These kinds export temporary credentials; vault access keys use GetFederationToken. Access keys in
// the plain-text credentials file can't sign in to the console.
const CONSOLE_KINDS = new Set<ProfileKind>(["sso", "role", "credential-process"]);

function toSummary(
  name: string,
  config: Record<string, string> | undefined,
  creds: Record<string, string> | undefined,
  sessions: Map<string, SsoSession>,
  appRole?: AppRoleConfig,
): ProfileSummary {
  const c: Record<string, string> = { ...config };
  if (appRole) {
    // A role MintKeep assumes itself reads as the role it is, not as its credential_process.
    delete c.credential_process;
    Object.assign(c, { role_arn: appRole.roleArn, source_profile: appRole.sourceProfile });
  }
  const vaultSso = config ? vaultSsoOf(name, config) : undefined;
  if (vaultSso) {
    delete c.credential_process;
    Object.assign(c, vaultSso);
  }
  const { vault = Boolean(vaultSso), ...source } = credentialSource(name, c, Boolean(creds?.aws_access_key_id || c.aws_access_key_id), sessions);
  const sources: ProfileSummary["sources"] = [];
  if (config) sources.push("config");
  if (creds) sources.push("credentials");
  const importFrom = config && !appRole && !vaultSso ? importSourceOf(config) : undefined;

  return {
    name,
    ...source,
    region: c.region,
    sourceProfile: c.source_profile,
    mfa: Boolean(c.mfa_serial),
    mfaSerial: c.mfa_serial,
    vault,
    ...(appRole ? { appRole: true as const } : {}),
    ...(importFrom ? { importFrom } : {}),
    canOpenConsole: vault || CONSOLE_KINDS.has(source.kind),
    sources,
  };
}
