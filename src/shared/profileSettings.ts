// Shared by the dialog and the backend planner (core/profileEdits.ts), so both refuse the same things.
import { endpointsFor, partitionForRegion } from "./consoleUrl";
import { isValidRegion, normalizeStartUrl } from "./sso";
import type { ProfileKind, ProfileSummary } from "./types";
import { APP_ROLE_KEYS, CHAIN_LIMIT_SECONDS, canBeSourceProfile, mfaSerialProblem, needsAppRole, parseRoleInput } from "./vault";

export type SettingKey =
  | "region"
  | "sso_session"
  | "sso_start_url"
  | "sso_region"
  | "sso_account_id"
  | "sso_role_name"
  | "role_arn"
  | "source_profile"
  | "mfa_serial"
  | "duration_seconds"
  | "external_id"
  | "role_session_name";

/** Absent = not set. */
export type SettingValues = Partial<Record<SettingKey, string>>;
/** `null` removes the key. */
export type SettingChanges = Partial<Record<SettingKey, string | null>>;

const ROLE_KEYS = ["role_arn", "source_profile", "region", "mfa_serial", "duration_seconds", "external_id", "role_session_name"] as const;

/** SSO profiles use either a session block or the older inline start URL. */
export function editableKeys(kind: ProfileKind, opts: { ssoSession?: boolean; credentialSource?: boolean } = {}): readonly SettingKey[] {
  switch (kind) {
    case "sso":
      return opts.ssoSession
        ? ["sso_session", "sso_account_id", "sso_role_name", "region"]
        : ["sso_start_url", "sso_region", "sso_account_id", "sso_role_name", "region"];
    case "role":
      return opts.credentialSource ? ROLE_KEYS.filter((k) => k !== "source_profile") : ROLE_KEYS;
    case "iam-user":
      return ["region", "mfa_serial"];
    default:
      return ["region"];
  }
}

/** Removing one would change the profile's type or break it. */
const REQUIRED: Partial<Record<SettingKey, true>> = {
  sso_session: true,
  sso_start_url: true,
  sso_region: true,
  sso_account_id: true,
  sso_role_name: true,
  role_arn: true,
  source_profile: true,
};
export const isRequired = (key: SettingKey) => Boolean(REQUIRED[key]);

/** Anything but the region needs new credentials. */
export const changesCredentials = (changes: SettingChanges) => Object.keys(changes).some((k) => k !== "region");

const ROLE_NAME = /^[\w+=,.@-]{1,64}$/;
const SESSION_NAME = /^[\w+=,.@-]{2,64}$/;
const EXTERNAL_ID = /^[\w+=,.@:/-]{2,1224}$/;

/** A switch-role link becomes the role ARN. */
export function normalizeSetting(key: SettingKey, raw: string): string {
  const v = raw.trim();
  if (key === "role_arn") {
    const r = parseRoleInput(v);
    return "problem" in r ? v : r.roleArn;
  }
  if (key === "sso_start_url") return normalizeStartUrl(v) ?? v;
  return v;
}

/** Empty values are checked by `settingsProblems`. */
export function valueProblem(key: SettingKey, value: string): string | undefined {
  switch (key) {
    case "region":
    case "sso_region":
      return isValidRegion(value) ? undefined : "Enter a region, like eu-west-1";
    case "sso_start_url":
      return normalizeStartUrl(value) === value ? undefined : "Enter the start URL, like https://acme.awsapps.com/start";
    case "sso_account_id":
      return /^\d{12}$/.test(value) ? undefined : "An account ID has 12 digits";
    case "sso_role_name":
      return ROLE_NAME.test(value) ? undefined : "Enter the role (permission set) name, like AdministratorAccess";
    case "role_arn": {
      const r = parseRoleInput(value);
      return "problem" in r ? r.problem : r.roleArn === value ? undefined : "Use the role ARN";
    }
    case "mfa_serial":
      return mfaSerialProblem(value);
    case "duration_seconds": {
      const n = Number(value);
      return /^\d+$/.test(value) && n >= 900 && n <= 43200 ? undefined : "Between 900 (15 min) and 43200 (12 h) seconds";
    }
    case "external_id":
      return EXTERNAL_ID.test(value) ? undefined : "2 to 1224 letters, digits or +=,.@:/-";
    case "role_session_name":
      return SESSION_NAME.test(value) ? undefined : "2 to 64 letters, digits or +=,.@-";
    case "sso_session":
    case "source_profile":
      return value ? undefined : "Pick one";
  }
}

export interface SettingsContext {
  profile: ProfileSummary;
  profiles: ProfileSummary[];
  ssoSessions: { name: string }[];
}

/** Directly or through its own sources. */
export function makesLoop(profiles: ProfileSummary[], name: string, source: string): boolean {
  const byName = new Map(profiles.map((p) => [p.name, p]));
  const seen = new Set<string>();
  for (let s: string | undefined = source; s && !seen.has(s); s = byName.get(s)?.sourceProfile) {
    if (s === name) return true;
    seen.add(s);
  }
  return false;
}

export const sourceCandidates = (profiles: ProfileSummary[], name: string) =>
  profiles.filter((p) => p.name !== name && canBeSourceProfile(p) && !makesLoop(profiles, name, p.name));

/** `values` = all the editable values the profile would end up with. */
export function settingsProblems(keys: readonly SettingKey[], values: SettingValues, ctx: SettingsContext): Partial<Record<SettingKey, string>> {
  const out: Partial<Record<SettingKey, string>> = {};
  for (const key of keys) {
    const v = values[key];
    const problem = v === undefined || v === "" ? (isRequired(key) ? "Required" : undefined) : valueProblem(key, v);
    if (problem) out[key] = problem;
  }
  const { profile, profiles, ssoSessions } = ctx;
  if (keys.includes("sso_session") && values.sso_session && !out.sso_session && !ssoSessions.some((s) => s.name === values.sso_session)) {
    out.sso_session = `There's no SSO session "${values.sso_session}"`;
  }
  const source = values.source_profile;
  if (keys.includes("source_profile") && source && !out.source_profile) {
    const p = profiles.find((x) => x.name === source);
    if (!p) out.source_profile = `There's no profile "${source}"`;
    else if (source === profile.name || makesLoop(profiles, profile.name, source)) out.source_profile = `${source} already depends on ${profile.name}`;
    else if (!canBeSourceProfile(p)) out.source_profile = `${source} has no credentials of its own`;
  }
  // A source with temporary keys of its own (SSO, another role) makes AssumeRole role chaining: AWS allows 1 hour.
  const seconds = Number(values.duration_seconds);
  const chained = profiles.find((x) => x.name === source);
  if (keys.includes("duration_seconds") && seconds > CHAIN_LIMIT_SECONDS && !out.duration_seconds && chained && (chained.kind === "sso" || chained.kind === "role")) {
    out.duration_seconds = `At most 1 hour: AWS limits a role assumed with ${chained.name}'s temporary credentials`;
  }
  // Region and MFA device must be in the role's partition; an IAM user's keys are where its MFA device is.
  const role = values.role_arn && !out.role_arn ? parseRoleInput(values.role_arn) : undefined;
  const mfaPartition = values.mfa_serial && !out.mfa_serial ? values.mfa_serial.split(":")[1] : undefined;
  const partition = role && !("problem" in role) ? role.roleArn.split(":")[1] : profile.kind === "iam-user" ? mfaPartition : undefined;
  if (partition) {
    const { name, defaultRegion } = endpointsFor(partition);
    if (values.region && !out.region && partitionForRegion(values.region) !== partition) out.region = `Pick a region in ${name}, like ${defaultRegion}`;
    if (mfaPartition && mfaPartition !== partition) out.mfa_serial = `The MFA device must be in ${name} too`;
  }
  return out;
}

export const SETTING_LABEL: Record<SettingKey, string> = {
  region: "Region",
  sso_session: "SSO session",
  sso_start_url: "Start URL",
  sso_region: "SSO region",
  sso_account_id: "Account ID",
  sso_role_name: "Role",
  role_arn: "Role ARN",
  source_profile: "Source profile",
  mfa_serial: "MFA device",
  duration_seconds: "Session duration",
  external_id: "External ID",
  role_session_name: "Session name",
};

/** A hand-written value the user didn't touch never blocks an unrelated edit. */
export function blockingProblems(problems: Partial<Record<SettingKey, string>>, changed: readonly SettingKey[]): [SettingKey, string][] {
  const has = (k: SettingKey) => changed.includes(k);
  return (Object.entries(problems) as [SettingKey, string][]).filter(
    ([k]) => has(k) || ((k === "region" || k === "mfa_serial") && (has("role_arn") || has("mfa_serial") || has("region"))),
  );
}

/**
 * On a vault source MintKeep assumes the role: role_arn / source_profile move to mintkeep_* keys and `command` is
 * added. On any other source they go back.
 */
export function roleConfigChanges(
  p: Pick<ProfileSummary, "kind" | "appRole">,
  changes: SettingChanges,
  merged: SettingValues,
  profiles: ProfileSummary[],
  command: string,
): { changes: Record<string, string | null>; appRole: boolean; switched: boolean } {
  const out: Record<string, string | null> = { ...changes };
  const was = Boolean(p.appRole);
  const app = p.kind === "role" && needsAppRole(profiles, merged.source_profile);
  if (was || app) {
    for (const k of ["role_arn", "source_profile"] as const) {
      out[app ? APP_ROLE_KEYS[k] : k] = merged[k] ?? null;
      out[app ? k : APP_ROLE_KEYS[k]] = null;
    }
    if (!app) out.credential_process = null;
    else if (!was) out.credential_process = command;
  }
  return { changes: out, appRole: app, switched: was !== app };
}
