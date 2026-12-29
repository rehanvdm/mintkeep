// The one typed boundary between the UI and the backend.
// Implementations: Electrobun RPC (src/ui/api/rpc.ts) and a fixture-backed mock (src/ui/api/mock.ts).
import type { AgentGrant, AgentText, AgentTextResult } from "./agents";
import type { AgentSecurityChange, SecurityChangeResult } from "./agentSecurity";
import type { HelpLink } from "./links";
import type { ConnectToolResult, ServiceId, ToolGrant } from "./tools";
import type {
  FailureOf,
  FilePurpose,
  MoveSsoRequest,
  MoveSsoResult,
  SsoVaultResult,
  Result,
  SetToolsRequest,
  CheckFirefoxResult,
  SetToolsResult,
  AccessKeyInput,
  AppState,
  CheckAccessKeysResult,
  CopyEnvVarsRequest,
  CopyEnvVarsResult,
  CreateRoleProfileRequest,
  CreateRoleProfileResult,
  CreateSsoProfilesRequest,
  CreateSsoProfilesResult,
  DeleteBookmarkResult,
  DeleteProfileResult,
  ImportAccessKeysRequest,
  ImportAccessKeysResult,
  ImportLegacyRequest,
  ImportLegacyResult,
  ExportPlainResult,
  ImportPreviewResult,
  ImportSource,
  RunImportResult,
  InstallCliToolResult,
  InstallUpdateResult,
  ListSsoAccountsResult,
  MfaAnswerResult,
  OpenConsoleRequest,
  OpenConsoleResult,
  OpenTerminalResult,
  OrganiseResult,
  ProfileSettingsResult,
  RenameProfileResult,
  DuplicateProfileRequest,
  DuplicateProfileResult,
  SaveGroupRequest,
  SaveGroupResult,
  SaveProfileDetailsRequest,
  SaveProfileDetailsResult,
  SetAccountNameRequest,
  SetExportAsRequest,
  SetExportAsResult,
  SetCollapsedRequest,
  LookupAccountNameResult,
  CopyTextResult,
  StartSessionResult,
  StopSessionResult,
  SaveAccessKeysRequest,
  SaveBookmarkRequest,
  SaveBookmarkResult,
  SaveSettingsResult,
  SetAwsFilesRequest,
  SetAwsFilesResult,
  SaveAccessKeysResult,
  SaveSsoSessionRequest,
  SaveSsoSessionResult,
  UpgradeSsoRequest,
  UpgradeSsoResult,
  SsoLoginResult,
  SettingsUpdate,
  SsoLoginTarget,
  UpdateProfileRequest,
  UpdateProfileResult,
  UpdateState,
  VaultResult,
  ShowVaultKeyResult,
  ShowAccessKeysResult,
  ReplaceAccessKeysRequest,
  ReplaceAccessKeysResult,
} from "./types";

export interface ApiRequestHandlers {
  /** Re-reads the config files. */
  getState(): Promise<AppState>;
  openConsole(req: OpenConsoleRequest): Promise<OpenConsoleResult>;
  /** Never long-term keys. The credentials never come back to the UI. */
  copyEnvVars(req: CopyEnvVarsRequest): Promise<CopyEnvVarsResult>;
  /** The credentials never come back to the UI. */
  openTerminal(req: { profile: string }): Promise<OpenTerminalResult>;
  saveSsoSession(req: SaveSsoSessionRequest): Promise<SaveSsoSessionResult>;
  upgradeSso(req: UpgradeSsoRequest): Promise<UpgradeSsoResult>;
  /** Waits until the user has finished or cancelled in the browser. */
  ssoLogin(req: SsoLoginTarget): Promise<SsoLoginResult>;
  /** The running `ssoLogin` then resolves with code "cancelled". */
  cancelSsoLogin(req: SsoLoginTarget): Promise<void>;
  listSsoAccounts(req: { session: string }): Promise<ListSsoAccountsResult>;
  createSsoProfiles(req: CreateSsoProfilesRequest): Promise<CreateSsoProfilesResult>;
  /** Asks to unlock the vault. */
  moveSsoToVault(req: MoveSsoRequest): Promise<MoveSsoResult>;
  /** The profiles read the AWS CLI's cache again. */
  moveSsoOutOfVault(req: { session: string }): Promise<SsoVaultResult>;
  /** The access token also goes to the AWS CLI's cache. */
  setSsoWriteCache(req: { session: string; on: boolean }): Promise<SsoVaultResult>;

  /** `vaultKey`: from `newVaultKey()` or one the user already has. Leaves the vault unlocked. */
  createVault(req: { password: string; vaultKey: string }): Promise<VaultResult>;
  /**
   * Also answers every waiting "unlock" prompt. `vaultKey`: when `vault.keyNeeded`; MintKeep then remembers it.
   * `lockAfter`: save this auto-lock setting too.
   */
  unlockVault(req: { password: string; vaultKey?: string; lockAfter?: number | null }): Promise<VaultResult>;
  showVaultKey(req: { password: string }): Promise<ShowVaultKeyResult>;
  /** A locked vault asks to unlock. */
  showAccessKeys(req: { profile: string }): Promise<ShowAccessKeysResult>;
  /** Checked with AWS first. Stops the profile's live session. A locked vault asks to unlock. */
  replaceAccessKeys(req: ReplaceAccessKeysRequest): Promise<ReplaceAccessKeysResult>;
  /** Deletes the vault and its key in the OS vault. The keys must be added again. */
  resetVault(): Promise<VaultResult>;
  /** Also forgets every cached MFA session. */
  lockVault(): Promise<void>;
  /** 0 = after each use, null = never. */
  setAutoLock(req: { minutes: number | null }): Promise<SecurityChangeResult>;
  /** Nothing is saved. */
  checkAccessKeys(req: AccessKeyInput): Promise<CheckAccessKeysResult>;
  saveAccessKeys(req: SaveAccessKeysRequest): Promise<SaveAccessKeysResult>;
  createRoleProfile(req: CreateRoleProfileRequest): Promise<CreateRoleProfileResult>;
  /** A wrong code keeps the prompt open. */
  answerMfa(req: { id: string; code: string }): Promise<MfaAnswerResult>;
  /**
   * Deny = cancelPrompt. `remember`: also save its policy for this profile and agent. A locked vault asks to unlock.
   */
  answerAgentPrompt(req: { id: string; grant: AgentGrant; remember?: boolean }): Promise<MfaAnswerResult | SecurityChangeResult>;
  endAgentGrant(req: { profile: string; caller: string; chat?: string }): Promise<void>;
  /** A locked vault asks to unlock. */
  changeAgentSecurity(req: { change: AgentSecurityChange }): Promise<SecurityChangeResult>;
  /** Remembers the request's policy for that profile and agent. */
  rememberRequest(req: { id: string }): Promise<SecurityChangeResult>;
  /** The banner doesn't show these again. */
  seenAgentRequests(req: { ids: string[] }): Promise<void>;
  /** Hides the review banner for 30 days. */
  reviewedRemembered(): Promise<void>;
  /** Installs the `mintkeep` command first: every text runs it. */
  copyAgentText(req: { text: AgentText; guard?: boolean }): Promise<Result<"clipboard_failed" | "invalid" | "unsupported">>;
  /** `guard: false`: a setup prompt without the guard hook step. */
  agentText(req: { text: AgentText; guard?: boolean }): Promise<AgentTextResult>;
  /** Whoever was waiting gets "cancelled". */
  cancelPrompt(req: { id: string }): Promise<void>;
  installCliTool(): Promise<InstallCliToolResult>;
  /** Also unlocks the vault. */
  changeVaultPassword(req: { current: string; next: string }): Promise<VaultResult>;
  /** The old key stops working. Also unlocks the vault. */
  changeVaultKey(req: { password: string; vaultKey: string }): Promise<VaultResult>;
  /** Removes them from the credentials / config file. */
  importAccessKeys(req: ImportAccessKeysRequest): Promise<ImportAccessKeysResult>;
  /** MintKeep never restores these copies. */
  backupAwsFiles(): Promise<Result<"write_failed", { files: string[] }>>;
  /** Folders end in "/". */
  listAwsBackupFolders(): Promise<{ dir: string; names: string[] }[]>;
  /** A path that isn't a dated copy refuses the whole delete. */
  deleteAwsBackups(req: { paths: string[] }): Promise<Result<"write_failed" | "invalid">>;
  /** The vault's access keys go in plain text. Can ask to unlock. */
  exportPlainAwsFiles(): Promise<ExportPlainResult>;
  /** For 1 day. */
  snoozeAwsBackups(): Promise<void>;
  /** Also removes its keys from the vault. Can ask to unlock. */
  deleteProfile(req: { name: string }): Promise<DeleteProfileResult>;
  /** Everywhere: both files, its vault entry, and `source_profile` of roles that use it. */
  renameProfile(req: { from: string; to: string }): Promise<RenameProfileResult>;
  /** A vault IAM user's keys are copied in the vault (can ask to unlock). Plain-text keys are never copied. */
  duplicateProfile(req: DuplicateProfileRequest): Promise<DuplicateProfileResult>;
  /** Stops the live session when credentials change. */
  updateProfile(req: UpdateProfileRequest): Promise<UpdateProfileResult>;
  /** Secret values are left out. */
  profileSettings(req: { profile: string }): Promise<ProfileSettingsResult>;

  /** The URL is normalised. A pinned one must match its profile's partition. */
  saveBookmark(req: SaveBookmarkRequest): Promise<SaveBookmarkResult>;
  deleteBookmark(req: { id: string }): Promise<DeleteBookmarkResult>;
  saveProfileDetails(req: SaveProfileDetailsRequest): Promise<SaveProfileDetailsResult>;
  /** "" stops exporting. A changed or cleared name removes the old exported sections from the AWS files. */
  setExportAs(req: SetExportAsRequest): Promise<SetExportAsResult>;
  /** "" = don't name it (the row stops asking). */
  setAccountName(req: SetAccountNameRequest): Promise<OrganiseResult>;
  /** Can ask to sign in / unlock / MFA first. Nothing is saved. */
  lookupAccountName(req: { profile: string }): Promise<LookupAccountNameResult>;
  /** Not for secrets. */
  copyText(req: { text: string }): Promise<CopyTextResult>;
  /** From the app's own (redacted) log. */
  copyBlockedCommand(req: { id: string }): Promise<CopyTextResult>;
  /** By the id of its prompt or its Requests line. */
  copyAgentPolicy(req: { id: string }): Promise<CopyTextResult>;
  /** No id = add. */
  saveGroup(req: SaveGroupRequest): Promise<SaveGroupResult>;
  /** What was in it becomes ungrouped. */
  deleteGroup(req: { id: string }): Promise<OrganiseResult>;
  /** -1 = up, 1 = down. */
  moveGroup(req: { id: string; by: -1 | 1 }): Promise<OrganiseResult>;
  setCollapsed(req: SetCollapsedRequest): Promise<OrganiseResult>;

  /** SSO sign-in / MFA happen now, without opening the console. */
  startSession(req: { profile: string }): Promise<StartSessionResult>;
  /** Here and in the AWS CLI's cache. The credentials aren't revoked at AWS. */
  stopSession(req: { profile: string }): Promise<StopSessionResult>;
  /** Opens the sign-out page where the console opens. */
  signOutConsole(req: { profile: string }): Promise<OpenConsoleResult>;

  saveSettings(req: SettingsUpdate): Promise<SaveSettingsResult>;
  /**
   * The AWS CLI the app runs gets them too. The terminal's CLI doesn't. A file may not exist yet, but its folder must.
   */
  setAwsFiles(req: SetAwsFilesRequest): Promise<SetAwsFilesResult>;
  /** Checked first. */
  setTools(req: SetToolsRequest): Promise<SetToolsResult>;
  /** path null = cancelled. */
  chooseFile(req: { purpose: FilePurpose; current?: string | null }): Promise<{ ok: true; path: string | null } | FailureOf<"unsupported">>;
  /**
   * The test page shows only when the container add-on works. Then the console opens in Firefox from now on. Waits up
   * to 30 seconds.
   */
  checkFirefox(): Promise<CheckFirefoxResult>;
  openLink(req: { link: HelpLink }): Promise<Result<"invalid" | "failed">>;
  setOpenAtLogin(req: { on: boolean }): Promise<Result<"unsupported" | "write_failed">>;
  openDataFolder(): Promise<Result<"failed">>;
  /** Nothing else on the clipboard ever leaves the backend. */
  readClipboardLink(): Promise<{ url?: string }>;

  /** Keys go into the vault (unlocked first), bookmarks into ours. The old config files are left alone. */
  importLegacy(req: ImportLegacyRequest): Promise<ImportLegacyResult>;
  /** Encrypted profiles keep their Import button. */
  dismissLegacy(): Promise<void>;
  /** Can run aws-vault, which can ask for its keychain password. `profile`: just that profile, from its row. */
  previewImport(req: { source: ImportSource; profile?: string }): Promise<ImportPreviewResult>;
  /** Unlocks the vault. The OS can ask to allow each keychain read. */
  runImport(req: { source: ImportSource; profile?: string }): Promise<RunImportResult>;
  /** Settings → General still offers the import. */
  dismissImport(req: { source: ImportSource }): Promise<void>;

  /** Downloads the VM and installs `gh-mk` and the others. Again after a failure. */
  setUpTools(): Promise<Result<"failed">>;
  /** The files, the commands and the CLIs' settings. The logins stay in the vault. */
  removeTools(): Promise<void>;
  /** Checked with the service first, then saved in the vault. Can ask to unlock. */
  connectTool(req: { service: ServiceId; token: string }): Promise<ConnectToolResult>;
  /** Takes the login of the CLI on this computer. That one keeps working. */
  moveToolLogin(req: { service: ServiceId }): Promise<ConnectToolResult>;
  /** The token stays valid at the service. */
  disconnectTool(req: { service: ServiceId }): Promise<Result<"no_vault" | "locked" | "write_failed" | "not_found">>;
  /** Deny = cancelPrompt. */
  answerToolPrompt(req: { id: string; grant: ToolGrant }): Promise<MfaAnswerResult>;
  endToolGrant(req: { id: string }): Promise<void>;
  /** Running commands stop too. */
  stopToolVm(): Promise<void>;

  /** Also downloads it. */
  checkForUpdates(): Promise<UpdateState>;
  installUpdate(): Promise<InstallUpdateResult>;

  /** Called once after the UI has mounted. Used by the shell smoke test. */
  ready(): Promise<void>;
}

export interface ChangeEvent {
  /** Bring the window to the front. */
  attention: boolean;
  /** From the global hotkey or the tray menu. `connect:`: a command needs the login of that service. */
  show?: "palette" | "unlock" | `connect:${ServiceId}`;
  /** From the native window event: the webview's own `focus` event doesn't fire when the app is re-activated. */
  focused?: boolean;
}

export interface Api extends ApiRequestHandlers {
  /** The UI then calls getState(). Returns an unsubscribe function. */
  onChange(listener: (e: ChangeEvent) => void): () => void;
}

/** Derived from the handlers, so the RPC schema can never drift from the interface. */
export type ApiRequests = {
  [K in keyof ApiRequestHandlers]: {
    params: Parameters<ApiRequestHandlers[K]>[0];
    response: Awaited<ReturnType<ApiRequestHandlers[K]>>;
  };
};
