// No runtime imports.
import type { AgentGrant, AgentsState } from "./agents";
import type { SecurityErrorCode } from "./agentSecurity";
import type { EnvShell } from "./envVars";
import type { ConsoleBrowserChoice, RowClick } from "./settings";
import type { TerminalChoice, TerminalOption } from "./terminal";
import type { SettingChanges } from "./profileSettings";
import type { ColourId } from "./colours";
import type { ToolAsk, ToolsState } from "./tools";

export type ProfileKind =
  | "sso" // IAM Identity Center (sso_session / sso_start_url)
  | "role" // role_arn + source_profile / credential_source
  | "iam-user" // long-term access keys
  | "credential-process" // external credential_process command
  | "other"; // e.g. [default] with only a region

/** Never contains secrets. */
export interface ProfileSummary {
  name: string;
  kind: ProfileKind;
  accountId?: string;
  /** From the ARN, e.g. "aws-us-gov". */
  partition?: string;
  roleName?: string;
  region?: string;
  ssoSession?: string;
  ssoStartUrl?: string;
  ssoRegion?: string;
  sourceProfile?: string;
  mfa: boolean;
  /** Not a secret. */
  mfaSerial?: string;
  /**
   * MintKeep holds its credentials (`credential_process = mintkeep credential-process --profile <name>`): an IAM
   * user's access keys, or an SSO profile's sign-in (its `sso_*` keys under `mintkeep_sso_*`).
   */
  vault: boolean;
  /**
   * A role MintKeep assumes itself with its vault source's keys (sessions over 1 hour): `credential_process`
   * for this profile, the role in `mintkeep_role_arn` / `mintkeep_source_profile`. `kind` is "role".
   */
  appRole?: true;
  /** A role on an IAM user that the AWS CLI still assumes: "Move to vault" lets MintKeep assume it (its IAM user
   * moves first while its keys are plain). */
  plainRole?: true;
  /** Encrypted by the old CloudGlance app, not imported yet. */
  legacy?: true;
  importFrom?: ImportSource;
  canOpenConsole: boolean;
  sources: ("config" | "credentials")[];
}

export type CliStatus =
  | { status: "ok"; version: string; path: string }
  | { status: "v1"; version: string; path: string }
  | { status: "missing" }
  | { status: "error"; message: string };

export type AppMode = "real" | "fixture" | "mock";

/** No `expiresAt` when the CLI renews the access token itself: the session's real end isn't in the cache. */
export type SsoLoginState = { status: "signed-in"; expiresAt?: string } | { status: "signed-out" };

/**
 * `sso_start_url` on the profile, no `sso_session`. No refresh token, so `login.expiresAt` is the real end of the
 * sign-in.
 */
export interface LegacySsoSummary {
  startUrl: string;
  region?: string;
  login: SsoLoginState;
  profiles: string[];
  /** None without a region. */
  upgrade?: { session: string; create: boolean };
}

export interface SsoSessionSummary {
  name: string;
  startUrl?: string;
  region?: string;
  login: SsoLoginState;
  profileCount: number;
  /** MintKeep signs in to it and keeps the sign-in in the vault. */
  vault?: true;
  /** Also writes the access token to the AWS CLI's token cache. */
  writeCache?: true;
}

export type VaultStatus = "none" | "locked" | "unlocked";

export interface VaultState {
  status: VaultStatus;
  /** Locked, and the OS vault doesn't have this vault's key (new computer, keychain reset, no OS vault): unlocking
   * also asks for the vault key. */
  keyNeeded: boolean;
  /**
   * 0 = after each use. A number = minutes after unlocking (default: 720). null = only by hand or when the app quits.
   */
  autoLockMinutes: number | null;
  /** Work in progress can hold the vault open a little longer. */
  locksAt?: string;
  /** In memory only. */
  sessions: { profile: string; expiresAt: string }[];
}

export interface CliToolState {
  installed: boolean;
  path: string;
  /** Its folder is on the PATH this app was started with. */
  onPath: boolean;
}

/** The UI shows the oldest one. */
export interface Prompt {
  id: string;
  kind: "unlock" | "mfa" | "agent" | "tool";
  /** The vault profile the credentials are for. Any profile for "agent". */
  profile: string;
  /** "cli": a `credential_process` call (AWS CLI, SDK, terminal); "app": something clicked in this app. */
  requestedBy: "cli" | "app";
  mfaSerial?: string;
  /** Only for "tool". */
  tool?: ToolAsk;
  /** For an "unlock": the CLI tool's command that waits, e.g. "gh-mk pr list". */
  command?: string;
  /** "app": what the app is doing. "agent": the agent's own words. */
  reason?: string;
  /** e.g. "Claude Code". */
  caller?: string;
  sessionName?: string;
  /** Minified. */
  policy?: string;
  /** The live grant's policy, which the new one would widen. */
  grantedPolicy?: string;
  /** The answer the live grant got. The dialog makes it the primary button. */
  grantedAs?: AgentGrant;
  /** A yes keeps the later end. */
  grantedUntil?: string;
  /** Set when each chat gets its own grant. */
  chat?: string;
  /** `until` is absent while signed out. */
  session?: { until?: string };
}

export interface Bookmark {
  id: string;
  name: string;
  /** Normalised. Without `?region=`, a regional page opens in the profile's region. */
  url: string;
  /** Absent = global (opens with any profile in the same partition). */
  profile?: string;
}

export interface RecentVisit {
  profile: string;
  /** The destination, never the sign-in link. */
  url: string;
  /** e.g. "Lambda" or "Orders API". */
  label: string;
  at: string;
  /** Not a console page: `url` is empty. */
  terminal?: true;
}

export interface SettingsState {
  clipboardLinks: boolean;
  /** undefined = not found. */
  firefoxPath?: string;
  envShell: EnvShell;
  rowClick: RowClick;
  terminal: TerminalChoice;
  /** With {cmd}. null = none yet. */
  terminalCommand: string | null;
  terminals: TerminalOption[];
  /** null = off. */
  hotkey: string | null;
  hotkeySupported: boolean;
  /** Another app has the saved hotkey. */
  hotkeyProblem?: string;
  autoUpdate: boolean;
  promptSound: boolean;
  promptBadge: boolean;
  consoleBrowser: ConsoleBrowserChoice;
  /** false = `mintkeep guard` lets everything through. */
  guardHook: boolean;
  agentDefaultGrant: AgentGrant;
  /**
   * As typed. null only when nothing allowed was found (fixture mode). AppState.configFile / credentialsFile are the
   * ones in use.
   */
  awsConfigFile: string | null;
  awsCredentialsFile: string | null;
  /** The user's own (in the vault), else the one found. null = none found. */
  awsCliSetting: string | null;
  firefoxSetting: string | null;
  dataDir: string;
  dataDirCustom: boolean;
  /** undefined = this build can't (dev builds). */
  openAtLogin?: boolean;
  fileDialog: boolean;
}

export type FilePurpose = "aws-config" | "aws-credentials" | "aws-cli" | "firefox";

/** Only the fields given are checked and saved. Neither can be blank. */
export interface SetToolsRequest {
  awsCli?: string;
  /** The .app on macOS, the program elsewhere. */
  firefox?: string;
}

export type CheckFirefoxResult = Result<"firefox_missing" | "firefox_no_answer" | "open_failed" | "write_failed">;
export type SetToolsResult = { ok: true } | (FailureOf<SecurityErrorCode> & { field?: keyof SetToolsRequest });

export interface LegacyState {
  /** Still encrypted in the AWS config. */
  profiles: string[];
  /** 0 once imported. */
  bookmarks: number;
  dismissed: boolean;
}

export interface ImportLegacyRequest {
  /** Needed when there are encrypted profiles. */
  password?: string;
}

export type ImportLegacyResult = Result<
  ConfigErrorCode | "wrong_password" | "locked" | "install_failed",
  {
    profiles: string[];
    bookmarks: number;
    /** e.g. "old-x: That doesn't look like a secret access key". */
    skipped: string[];
  }
>;

export type ImportSource = "aws-vault" | "granted" | "leapp";

export interface ImportItem {
  profile: string;
  /** keys: access keys go into the vault. sso, role: only the AWS config changes. */
  kind: "keys" | "sso" | "role";
  /** e.g. "A profile named ops already exists". */
  skip?: string;
}

export type ImportPreviewResult = Result<"failed", { items: ImportItem[] }>;

export type RunImportResult = Result<
  ConfigErrorCode | "locked" | "install_failed" | "failed",
  {
    profiles: string[];
    skipped: string[];
    /** Sessions in the vault that need one sign-in. */
    signIn: string[];
  }
>;

export type ExportPlainResult = Result<
  "write_failed" | "locked",
  {
    files: string[];
    /** Their vault keys are now in plain text in the exported credentials file. */
    keys: string[];
  }
>;

export type UpdateStatus = "unsupported" | "idle" | "checking" | "up-to-date" | "downloading" | "ready" | "error";

/** "unsupported": a dev build, or a build without a release URL. */
export interface UpdateState {
  status: UpdateStatus;
  currentVersion: string;
  version?: string;
  /** For "error". */
  message?: string;
  /** ISO 8601. */
  checkedAt?: string;
}

/** Order in AppState = display order. */
export interface AccountGroup {
  id: string;
  name: string;
  collapsed?: boolean;
  /** None = picked from the id. */
  colour?: ColourId;
  /** A PNG / JPEG / WebP data URL. Wins over the initials. */
  image?: string;
}

/** Keyed by account ID. */
export interface AccountMeta {
  /** "" = cleared on purpose (not filled from SSO again). */
  name?: string;
  /** AccountGroup id. */
  group?: string;
}

/** Keyed by profile name. */
export interface ProfileMeta {
  note?: string;
  /** AccountGroup id, only for profiles without an account ID (others follow their account). */
  group?: string;
  /** Row stripe and Firefox container colour. */
  colour?: ColourId;
  /** Also write the profile's temporary credentials under this profile name in the AWS files. */
  exportAs?: string;
}

/** Never the credentials themselves. */
export interface ActiveSession {
  profile: string;
  expiresAt: string;
}

/** `source` = the profile it belongs to. */
export interface HiddenProfile {
  kind: "export" | "old-export" | "companion";
  source?: string;
}

export interface AppState {
  mode: AppMode;
  profiles: ProfileSummary[];
  /** By name. Edit profile can't use these for a new name. */
  hiddenProfiles: Record<string, HiddenProfile>;
  ssoSessions: SsoSessionSummary[];
  legacySso: LegacySsoSummary[];
  vault: VaultState;
  prompts: Prompt[];
  cliTool: CliToolState;
  bookmarks: Bookmark[];
  recents: RecentVisit[];
  groups: AccountGroup[];
  ungroupedCollapsed?: boolean;
  accounts: Record<string, AccountMeta>;
  profileMeta: Record<string, ProfileMeta>;
  /** Soonest expiry first. */
  sessions: ActiveSession[];
  settings: SettingsState;
  update: UpdateState;
  legacy: LegacyState;
  /** Those of `importSources` whose notice the user did not hide. */
  imports: ImportSource[];
  /** Found with something to import, not yet imported. */
  importSources: ImportSource[];
  /** Leapp's profiles waiting to be imported. Not in the AWS files. */
  importProfiles: ProfileSummary[];
  agents: AgentsState;
  tools: ToolsState;
  cli: CliStatus;
  configFile: string;
  credentialsFile: string;
  /** Empty while snoozed. */
  awsBackups: string[];
  /** A missing file is not a warning. */
  warnings: string[];
}

export type ConsoleErrorCode =
  | "cli_missing"
  | "cli_v1"
  | "profile_not_found"
  | "unsupported_profile"
  | "sso_login_required"
  | "long_term_credentials"
  | "credentials_failed"
  | "federation_failed"
  | "open_failed"
  /** Firefox got the link, but the container add-on didn't open it. */
  | "firefox_no_answer"
  | "cancelled";

export type FailureOf<C extends string> = { ok: false; code: C; message: string };
/** Returned instead of throwing, so the UI can show a precise message. */
export type Result<C extends string, T extends object = object> = ({ ok: true } & T) | FailureOf<C>;

export interface ExportOutcome {
  exportedAs?: string;
  /** The action itself still worked. */
  exportError?: string;
}

export type OpenConsoleResult = Result<ConsoleErrorCode, ExportOutcome>;

export interface OpenConsoleRequest {
  profile: string;
  /** Default: the console home for the profile's region. */
  destination?: string;
  /** For the recents list. */
  label?: string;
}

export interface CopyEnvVarsRequest {
  profile: string;
  /** Default: the shell chosen in Settings. */
  shell?: EnvShell;
}

/** The credentials only go to the clipboard. */
export type CopyEnvVarsResult = Result<ConsoleErrorCode | "clipboard_failed", { expiresAt?: string } & ExportOutcome>;

export type OpenTerminalResult = Result<ConsoleErrorCode | "terminal_failed", { terminal: string; expiresAt?: string } & ExportOutcome>;

export type CopyTextResult = Result<"clipboard_failed" | "invalid">;

export type LookupAccountNameResult = Result<ConsoleErrorCode | "access_denied" | "lookup_failed", { name: string }>;

/** "" = don't name it (the list stops asking). */
export interface SetAccountNameRequest {
  accountId: string;
  name: string;
}

/** `profile` is for legacy profiles without a session block. */
export type SsoLoginTarget = { session: string } | { profile: string };

export type SsoErrorCode =
  | "cli_missing"
  | "cli_v1"
  | "not_found"
  | "cancelled"
  | "login_failed"
  | "sso_login_required"
  | "portal_failed";

export type SsoLoginResult = Result<SsoErrorCode>;

export interface SsoAccount {
  accountId: string;
  accountName: string;
  email?: string;
  /** Role names, sorted. */
  roles: string[];
}

export type ListSsoAccountsResult = Result<SsoErrorCode, { accounts: SsoAccount[] }>;

export type ConfigErrorCode = "invalid" | "exists" | "not_found" | "write_failed";

/** `session` is the name the user saw (`upgrade.session`). */
export interface UpgradeSsoRequest {
  startUrl: string;
  region: string;
  session: string;
}
export type UpgradeSsoResult = Result<ConfigErrorCode, { session: string }>;

export interface SaveSsoSessionRequest {
  name: string;
  startUrl: string;
  region: string;
  /** true: fails if the session exists. false: updates an existing one. */
  create: boolean;
}

export type SaveSsoSessionResult = Result<ConfigErrorCode>;

export interface NewSsoProfile {
  name: string;
  accountId: string;
  roleName: string;
}

export interface CreateSsoProfilesRequest {
  session: string;
  /** Written to each new profile. */
  region: string;
  profiles: NewSsoProfile[];
}

export type CreateSsoProfilesResult = Result<ConfigErrorCode, { created: string[] }>;

export interface MoveSsoRequest {
  session: string;
  /** Delete the AWS CLI's saved token and credentials for the moved profiles. */
  deleteCliCache: boolean;
}

/** `signedIn`: the AWS CLI's sign-in moved too, so no browser sign-in is needed now. */
export type MoveSsoResult = Result<ConfigErrorCode | "locked" | "install_failed", { profiles: string[]; roles: string[]; signedIn: boolean }>;

export type SsoVaultResult = Result<ConfigErrorCode | "locked">;

export type VaultErrorCode =
  | "exists"
  | "no_vault"
  | "wrong_password"
  | "weak_password"
  | "locked"
  | "corrupt"
  | "write_failed"
  /** The OS vault doesn't have the vault key. */
  | "key_needed"
  /** Not a vault key, or it belongs to another vault. */
  | "wrong_vault_key";

export type VaultResult = Result<VaultErrorCode>;

export type ShowVaultKeyResult = Result<VaultErrorCode, { vaultKey: string }>;

export type ShowAccessKeysResult = Result<ProfileEditErrorCode, { accessKeyId: string; secretAccessKey: string }>;

export type CredentialErrorCode =
  | "cli_missing"
  | "cli_v1"
  | "no_vault"
  | "not_in_vault"
  | "cancelled"
  | "timeout"
  | "invalid_code"
  | "invalid_keys"
  | "access_denied"
  | "sts_failed"
  | "sso_login_required"
  | "portal_failed";

export type MfaAnswerResult = Result<CredentialErrorCode | "not_found">;

export interface AccessKeyInput {
  accessKeyId: string;
  secretAccessKey: string;
  /** "aws" (default), "aws-us-gov" or "aws-cn". */
  partition?: string;
}

export interface CallerIdentity {
  accountId: string;
  arn: string;
  /** From the ARN. undefined for root or assumed roles. */
  userName?: string;
}

export type CheckAccessKeysResult = Result<
  CredentialErrorCode | "invalid",
  { identity: CallerIdentity; /** MFA devices of the user (empty if none or not allowed to list them). */ mfaDevices: string[] }
>;

export interface SaveAccessKeysRequest extends AccessKeyInput {
  name: string;
  region: string;
  mfaSerial?: string;
}

export interface ReplaceAccessKeysRequest {
  profile: string;
  accessKeyId: string;
  secretAccessKey: string;
}

/** `stoppedSession`: the old keys' live session was stopped. */
export type ReplaceAccessKeysResult = Result<ProfileEditErrorCode | CredentialErrorCode, { stoppedSession: boolean }>;

export type SaveAccessKeysResult = Result<ConfigErrorCode | VaultErrorCode | "install_failed", { name: string }>;

export interface CreateRoleProfileRequest {
  name: string;
  roleArn: string;
  sourceProfile: string;
  region: string;
}

export type CreateRoleProfileResult = Result<ConfigErrorCode, { name: string }>;

export type InstallCliToolResult = Result<"install_failed", { cliTool: CliToolState }>;

export interface ImportAccessKeysRequest {
  profile: string;
}

export type ImportAccessKeysResult = Result<ProfileEditErrorCode | "install_failed", { name: string }>;

export type ProfileEditErrorCode = ConfigErrorCode | "in_use" | "cancelled" | VaultErrorCode;

export type DeleteProfileResult = Result<ProfileEditErrorCode>;

export type RenameProfileResult = Result<ProfileEditErrorCode, { name: string }>;

/** `null` removes a setting. */
export interface UpdateProfileRequest {
  profile: string;
  /** Absent or the same = no rename. */
  name?: string;
  set: SettingChanges;
}

/** `null` removes a setting. */
export interface DuplicateProfileRequest {
  from: string;
  name: string;
  set: SettingChanges;
}

export type DuplicateProfileResult = Result<ProfileEditErrorCode, { name: string }>;

export type UpdateProfileResult = Result<ProfileEditErrorCode, { name: string; stoppedSession: boolean }>;

/** Secret values never reach the UI. */
export interface ProfileSettingLine {
  file: "config" | "credentials";
  /** Without brackets: `profile prod`, `sso-session acme`, or `prod` in the credentials file. */
  section: string;
  key: string;
  /** Absent when `secret`. Nested settings (`s3 =` blocks) show as `s3.max_concurrent_requests`. */
  value?: string;
  secret?: true;
}

export type ProfileSettingsResult = Result<"not_found", { lines: ProfileSettingLine[] }>;

export type BookmarkErrorCode = "invalid" | "exists" | "not_found" | "write_failed";

export interface SaveBookmarkRequest {
  /** Absent = a new bookmark. */
  id?: string;
  name: string;
  /** Normalised before saving. */
  url: string;
  profile?: string;
}

export type SaveBookmarkResult = Result<BookmarkErrorCode, { bookmark: Bookmark }>;

export type DeleteBookmarkResult = Result<"not_found" | "write_failed">;

export type InstallUpdateResult = Result<"not_ready" | "failed">;

export interface SettingsUpdate {
  clipboardLinks?: boolean;
  envShell?: EnvShell;
  rowClick?: RowClick;
  terminal?: TerminalChoice;
  /** Must contain {cmd}. */
  terminalCommand?: string;
  hotkey?: string | null;
  autoUpdate?: boolean;
  promptSound?: boolean;
  promptBadge?: boolean;
  /** "firefox" comes only from `checkFirefox`. */
  consoleBrowser?: ConsoleBrowserChoice;
  guardHook?: boolean;
  agentDefaultGrant?: AgentGrant;
}

/** Both are required. */
export interface SetAwsFilesRequest {
  configFile: string;
  credentialsFile: string;
}

export type SetAwsFilesResult = { ok: true } | (FailureOf<"invalid" | "write_failed"> & { field?: keyof SetAwsFilesRequest });

export type SaveSettingsResult = Result<SecurityErrorCode | "hotkey_taken">;

export interface SaveProfileDetailsRequest {
  profile: string;
  /** Ignored without an account ID. "" clears it. */
  accountName: string;
  /** null = no group. */
  group: string | null;
  /** Wins over `group`. */
  newGroup?: string;
  note: string;
  /** null = none, left out = unchanged. */
  colour?: ColourId | null;
}

/** No `id` = add. `colour` / `image`: null = remove, left out = unchanged. */
export interface SaveGroupRequest {
  id?: string;
  name: string;
  colour?: ColourId | null;
  image?: string | null;
}

export type OrganiseErrorCode = "invalid" | "not_found" | "write_failed";

export type SaveProfileDetailsResult = Result<OrganiseErrorCode>;

export type SaveGroupResult = Result<OrganiseErrorCode, { group: AccountGroup }>;

export type OrganiseResult = Result<OrganiseErrorCode>;

export interface SetCollapsedRequest {
  /** true = fold the group. */
  groups?: Record<string, boolean>;
  ungrouped?: boolean;
}

export type StartSessionResult = Result<ConsoleErrorCode, { expiresAt?: string } & ExportOutcome>;

/** "" = don't export. */
export interface SetExportAsRequest {
  profile: string;
  name: string;
}

export type SetExportAsResult = Result<OrganiseErrorCode | SecurityErrorCode>;

export type StopSessionResult = Result<"profile_not_found" | "failed">;
