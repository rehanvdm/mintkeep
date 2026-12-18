// Pure and browser-safe. A failed plan returns both texts unchanged.
import { ConfigEditError, copySection, removeSection, renameSection, upsertSection } from "./awsConfig/edit";
import { parseIni, sectionValues } from "./awsConfig/ini";
import {
  companionName,
  credentialProcessCommand,
  exportedNameProblem,
  isCompanionOf,
  parseProfiles,
  parseVaultCommand,
  profileSection,
  scopedProcessCommand,
  sessionSection,
  vaultProgram,
  vaultSsoOf,
  type ParsedProfiles,
} from "./awsConfig/profiles";
import type { VaultSecret } from "./vault/types";
import { oldExportOf } from "../shared/exports";
import { nameProblem } from "../shared/sso";
import { ACCESS_KEY_LINES, APP_ROLE_KEYS, VAULT_SSO_KEYS, accessKeysProblem } from "../shared/vault";
import {
  SETTING_LABEL,
  blockingProblems,
  changesCredentials,
  editableKeys,
  normalizeSetting,
  roleConfigChanges,
  settingsProblems,
  type SettingKey,
  type SettingValues,
} from "../shared/profileSettings";
import type {
  DuplicateProfileRequest,
  FailureOf,
  ImportAccessKeysRequest,
  ProfileEditErrorCode,
  ProfileSettingLine,
  ProfileSummary,
  UpdateProfileRequest,
} from "../shared/types";

export interface AwsTexts {
  configText: string;
  credentialsText: string;
}

type Failure = FailureOf<ProfileEditErrorCode>;
const fail = (code: ProfileEditErrorCode, message: string): Failure => ({ ok: false, code, message });

type FilesEdit<R> = { config: string; credentials: string; result: R };

/** `X` is what the caller needs on success only (e.g. the keys for the vault), never for the UI. */
export type FilesPlan<R, X extends object = object> = ({ ok: true } & FilesEdit<R> & X) | ({ ok: false } & FilesEdit<Failure>);

function planFiles<R extends { ok: true }, X extends object = object>(t: AwsTexts, fn: () => Failure | (FilesEdit<R> & X)): FilesPlan<R, X> {
  const unchanged = (result: Failure) => ({ ok: false as const, config: t.configText, credentials: t.credentialsText, result });
  try {
    const r = fn();
    return "result" in r ? { ok: true as const, ...r } : unchanged(r);
  } catch (err) {
    if (err instanceof ConfigEditError) return unchanged(fail("invalid", err.message));
    throw err;
  }
}

function values(text: string, section: string): Record<string, string> | undefined {
  const s = parseIni(text).sections.filter((x) => x.name === section);
  return s.length ? Object.assign({}, ...s.map(sectionValues)) : undefined;
}

/**
 * Where the AWS CLI finds them first: the credentials file, then the config. Secret values: callers keep them in memory
 * only.
 */
export function plainKeys(t: AwsTexts, name: string): (VaultSecret & { sessionToken?: string; file: "credentials" | "config" }) | undefined {
  const fromCreds = values(t.credentialsText, name);
  const fromConfig = values(t.configText, profileSection(name));
  for (const [v, file] of [
    [fromCreds, "credentials"],
    [fromConfig, "config"],
  ] as const) {
    if (v?.aws_access_key_id && v.aws_secret_access_key) {
      return { accessKeyId: v.aws_access_key_id, secretAccessKey: v.aws_secret_access_key, sessionToken: v.aws_session_token, file };
    }
  }
  return undefined;
}

/** Drops the section if nothing else is left in it. */
export function stripKeys(text: string, section: string): string {
  if (!values(text, section)) return text;
  const stripped = upsertSection(text, section, Object.fromEntries(ACCESS_KEY_LINES.map((k) => [k, null])));
  const left = parseIni(stripped).sections.find((s) => s.name === section);
  return left && left.entries.length === 0 ? removeSection(stripped, section) : stripped;
}

function find(parsed: ParsedProfiles, name: string): ProfileSummary | Failure {
  return parsed.profiles.find((p) => p.name === name) ?? fail("not_found", `There's no profile "${name}".`);
}

export const LEGACY_KEYS = ["cloudglance_is_encrypted", "cloudglance_encrypted_aws_access_key_id", "cloudglance_encrypted_aws_secret_access_key"] as const;

/**
 * Each profile gets our `credential_process` and loses its key lines. Everything else (region, mfa_serial, comments)
 * stays.
 */
export function planKeysToVault(t: AwsTexts, profiles: string[], program: string): { config: string; credentials: string } {
  let config = t.configText;
  let credentials = t.credentialsText;
  for (const name of profiles) {
    const section = profileSection(name);
    config = upsertSection(stripKeys(config, section), section, {
      credential_process: credentialProcessCommand(program, name),
      ...Object.fromEntries(LEGACY_KEYS.map((k) => [k, null])),
    });
    credentials = stripKeys(credentials, name);
  }
  return { config, credentials };
}

/** Its roles stay as they are: each moves with its own "Move to vault". `secret` is for the vault, never for the UI. */
export function planImportKeys(t: AwsTexts, parsed: ParsedProfiles, req: ImportAccessKeysRequest, program: string) {
  return planFiles<{ ok: true; name: string }, { secret: VaultSecret }>(t, () => {
    const p = find(parsed, req.profile);
    if ("ok" in p) return p;
    if (p.kind !== "iam-user" || p.vault) return fail("invalid", `Profile "${p.name}" has no plain-text access keys to move.`);
    const keys = plainKeys(t, p.name);
    if (!keys) return fail("not_found", `Couldn't find the access keys of "${p.name}".`);
    if (keys.sessionToken) return fail("invalid", "These are temporary credentials because they have a session token. The vault keeps only long-term keys.");
    const problem = accessKeysProblem(keys);
    if (problem) return fail("invalid", `The stored keys don't look right: ${problem.toLowerCase()}.`);
    return {
      ...planKeysToVault(t, [p.name], program),
      result: { ok: true, name: p.name },
      secret: { accessKeyId: keys.accessKeyId, secretAccessKey: keys.secretAccessKey },
    };
  });
}

const dependents = (parsed: ParsedProfiles, name: string) => parsed.profiles.filter((p) => p.sourceProfile === name).map((p) => p.name);

/** Refused while roles use it as their source_profile. */
export function planDeleteProfile(t: AwsTexts, parsed: ParsedProfiles, name: string) {
  return planFiles<{ ok: true }, { profile: ProfileSummary }>(t, () => {
    const p = find(parsed, name);
    if ("ok" in p) return p;
    const users = dependents(parsed, name);
    if (users.length) return fail("in_use", `${users.join(", ")} ${users.length === 1 ? "uses" : "use"} "${name}" as source profile. Delete or change ${users.length === 1 ? "it" : "them"} first.`);
    const config = withoutCompanion(removeSection(t.configText, profileSection(name)), parsed, name);
    return { config, credentials: removeSection(t.credentialsText, name), result: { ok: true }, profile: p };
  });
}

/** The `source_profile` of roles that use it follows. Moving the vault entry is the caller's job. */
export function planRenameProfile(t: AwsTexts, parsed: ParsedProfiles, from: string, to: string) {
  return planFiles<{ ok: true; name: string }, { profile: ProfileSummary }>(t, () => {
    const p = find(parsed, from);
    if ("ok" in p) return p;
    const problem = nameProblem(to);
    if (problem) return fail("invalid", `New name: ${problem.toLowerCase()}.`);
    if (to === from) return fail("invalid", "That's the same name.");
    if (parsed.profiles.some((x) => x.name === to)) return fail("exists", `A profile named "${to}" already exists.`);
    // The old CloudGlance app's export of this profile gives way: the profile takes the name its scripts use.
    const takeOver = oldExportOf(parsed.hidden, to) === from;
    const exported = takeOver ? undefined : exportedNameProblem(parsed, to);
    if (exported) return fail("exists", `${exported}.`);

    let config = takeOver ? removeSection(t.configText, profileSection(to)) : t.configText;
    if (values(config, profileSection(from))) config = renameSection(config, profileSection(from), profileSection(to));
    const command = values(config, profileSection(to))?.credential_process;
    const ours = command ? parseVaultCommand(command) : undefined;
    if (ours?.profile === from) config = upsertSection(config, profileSection(to), { credential_process: credentialProcessCommand(ours.program, to) });
    for (const user of dependents(parsed, from)) {
      config = upsertSection(config, profileSection(user), { [parsed.appRoles[user] ? APP_ROLE_KEYS.source_profile : "source_profile"]: to });
    }
    // The agents' companion follows: renamed and pointed at the new name, or dropped (made again when needed).
    const companion = companionName(from);
    const theirs = isCompanionOf(parsed, companion, from) ? values(config, profileSection(companion))?.credential_process : undefined;
    const program = theirs ? parseVaultCommand(theirs)?.program : undefined;
    config = withoutCompanion(config, parsed, from);
    if (program && !values(config, profileSection(companionName(to)))) {
      config = upsertSection(config, profileSection(companionName(to)), {
        credential_process: scopedProcessCommand(program, to),
        ...(p.region ? { region: p.region } : {}),
      });
    }

    // Its keys go too: the AWS CLI reads keys in the credentials file before the profile's credential_process.
    let credentials = takeOver ? removeSection(t.credentialsText, to) : t.credentialsText;
    if (values(credentials, from)) credentials = renameSection(credentials, from, to);
    return { config, credentials, result: { ok: true, name: to }, profile: p };
  });
}

/** Plain-text keys are never copied. Duplicating the vault entry is the caller's job. */
export function planDuplicateProfile(t: AwsTexts, parsed: ParsedProfiles, req: DuplicateProfileRequest) {
  return planFiles<{ ok: true; name: string }, { profile: ProfileSummary }>(t, () => {
    const p = find(parsed, req.from);
    if ("ok" in p) return p;
    if (p.legacy) return fail("invalid", `Import the keys of "${p.name}" from the old app first.`);
    if (p.kind === "iam-user" && !p.vault) return fail("invalid", `Move the keys of "${p.name}" into the vault first: plain-text keys aren't copied.`);
    const to = req.name.trim();
    const problem = nameProblem(to);
    if (problem) return fail("invalid", `Name: ${problem.toLowerCase()}.`);
    if (parsed.profiles.some((x) => x.name === to)) return fail("exists", `A profile named "${to}" already exists.`);
    const exported = exportedNameProblem(parsed, to);
    if (exported) return fail("exists", `${exported}.`);
    if (!values(t.configText, profileSection(p.name))) return fail("not_found", `"${p.name}" has no section in the config file to copy.`);

    let config = copySection(t.configText, profileSection(p.name), profileSection(to));
    const command = values(config, profileSection(to))?.credential_process;
    const ours = command ? parseVaultCommand(command) : undefined;
    if (ours?.profile === p.name) config = upsertSection(config, profileSection(to), { credential_process: credentialProcessCommand(ours.program, to) });

    const copied = { configText: config, credentialsText: t.credentialsText };
    const edited = planUpdateProfile(copied, parseProfiles(config, t.credentialsText), { profile: to, set: req.set });
    if (!edited.ok) return edited.result;
    return { config: edited.config, credentials: t.credentialsText, result: { ok: true, name: to }, profile: p };
  });
}

function withoutCompanion(config: string, parsed: ParsedProfiles, name: string): string {
  const companion = companionName(name);
  return isCompanionOf(parsed, companion, name) && values(config, profileSection(companion)) ? removeSection(config, profileSection(companion)) : config;
}

/** Their values never leave the backend. */
const isSecretKey = (key: string) => (ACCESS_KEY_LINES as readonly string[]).includes(key) || key.startsWith("cloudglance_encrypted_");

/**
 * For the read-only preview in "Edit profile". Secret values are left out. undefined when the profile is in neither
 * file.
 */
export function profileSettingLines(t: AwsTexts, name: string): ProfileSettingLine[] | undefined {
  const lines: ProfileSettingLine[] = [];
  const line = (file: ProfileSettingLine["file"], section: string, key: string, value: string): ProfileSettingLine =>
    isSecretKey(key.split(".")[0]!) ? { file, section, key, secret: true } : { file, section, key, value };
  const add = (file: ProfileSettingLine["file"], text: string, section: string) => {
    const found = parseIni(text).sections.filter((x) => x.name === section);
    for (const s of found) {
      for (const e of s.entries) {
        if (e.children) for (const [k, v] of Object.entries(e.children)) lines.push(line(file, section, `${e.key}.${k}`, v));
        else lines.push(line(file, section, e.key, e.value));
      }
    }
    return found.length > 0;
  };
  const inConfig = add("config", t.configText, profileSection(name));
  const own = values(t.configText, profileSection(name));
  const session = own?.sso_session ?? own?.[VAULT_SSO_KEYS.sso_session];
  if (session) add("config", t.configText, sessionSection(session));
  const inCredentials = add("credentials", t.credentialsText, name);
  return inConfig || inCredentials ? lines : undefined;
}

/**
 * Writes only the settings that really change. `credentialsChanged` = anything but the region changed, so the caller
 * stops the live session.
 */
export function planUpdateProfile(t: AwsTexts, parsed: ParsedProfiles, req: UpdateProfileRequest) {
  return planFiles<{ ok: true; name: string; stoppedSession: boolean }, { profile: ProfileSummary; credentialsChanged: boolean }>(t, () => {
    const p = find(parsed, req.profile);
    if ("ok" in p) return p;
    const raw = values(t.configText, profileSection(p.name)) ?? {};
    const role = parsed.appRoles[p.name];
    // A role the app assumes itself is edited as the role it is (role_arn / source_profile), and so is an SSO profile
    // in the vault (sso_*).
    const vaultSso = p.kind === "sso" && p.vault ? vaultSsoOf(p.name, raw) : undefined;
    const current = role ? { ...raw, role_arn: role.roleArn, source_profile: role.sourceProfile } : vaultSso ? { ...raw, ...vaultSso } : raw;
    const keys = editableKeys(p.kind, { ssoSession: Boolean(current.sso_session), credentialSource: Boolean(current.credential_source) });
    const set = Object.entries(req.set) as [SettingKey, string | null][];
    if (p.legacy && set.length) return fail("invalid", `Import the keys of "${p.name}" from the old app first.`);

    const changes: Partial<Record<SettingKey, string | null>> = {};
    for (const [key, raw] of set) {
      if (!keys.includes(key)) return fail("invalid", `${SETTING_LABEL[key] ?? key} can't be changed for this profile.`);
      const next = raw === null ? null : normalizeSetting(key, raw) || null;
      if ((current[key] ?? null) !== next) changes[key] = next;
    }
    const merged: SettingValues = {};
    for (const k of keys) {
      const v = k in changes ? changes[k] : current[k];
      if (v) merged[k] = v;
    }
    const problems = settingsProblems(keys, merged, { profile: p, profiles: parsed.profiles, ssoSessions: parsed.ssoSessions });
    const [blocking] = blockingProblems(problems, Object.keys(changes) as SettingKey[]);
    if (blocking) return fail("invalid", `${SETTING_LABEL[blocking[0]]}: ${blocking[1].charAt(0).toLowerCase()}${blocking[1].slice(1)}.`);

    // On a vault source the app assumes the role itself: its program is the source's credential_process.
    const program = merged.source_profile ? vaultProgram(t.configText, merged.source_profile) : "mintkeep";
    const shaped = roleConfigChanges(p, changes, merged, parsed.profiles, credentialProcessCommand(program, p.name));
    if (vaultSso) {
      const to = parsed.ssoSessions.find((s) => s.name === merged.sso_session);
      if (to && !to.vault) return fail("invalid", `${p.name} keeps its sign-in in the vault. Pick an SSO session in the vault, or move ${to.name} to the vault first.`);
      for (const [aws, ours] of Object.entries(VAULT_SSO_KEYS)) {
        if (!(aws in shaped.changes)) continue;
        shaped.changes[ours] = shaped.changes[aws]!;
        delete shaped.changes[aws];
      }
    }
    const write = Object.fromEntries(Object.entries(shaped.changes).filter(([k, v]) => (raw[k] ?? null) !== v));
    const config = Object.keys(write).length ? upsertSection(t.configText, profileSection(p.name), write) : t.configText;
    const edited = { configText: config, credentialsText: t.credentialsText };
    const extra = { profile: p, credentialsChanged: changesCredentials(changes) || shaped.switched };
    if (!req.name || req.name === p.name) return { config, credentials: t.credentialsText, result: { ok: true, name: p.name, stoppedSession: false }, ...extra };
    const renamed = planRenameProfile(edited, parsed, p.name, req.name);
    if (!renamed.ok) return renamed.result;
    return { config: renamed.config, credentials: renamed.credentials, result: { ok: true, name: req.name, stoppedSession: false }, ...extra };
  });
}
