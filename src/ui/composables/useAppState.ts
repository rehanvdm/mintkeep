import { reactive, ref, shallowRef } from "vue";
import type { AgentGrant, AgentText } from "../../shared/agents";
import type { AgentSecurityChange } from "../../shared/agentSecurity";
import type { Api } from "../../shared/api";
import type { ColourId } from "../../shared/colours";
import { loginKey } from "../../shared/sso";
import { sourceRoot, ssoTarget } from "../../shared/vault";
import { profileGroup } from "../../shared/profileListing";
import { emptyMeta, planSetCollapsed } from "../../core/meta";
import type { HelpLink } from "../../shared/links";
import type { ServiceId, ToolGrant } from "../../shared/tools";
import type {
  FilePurpose,
  ImportSource,
  LegacySsoSummary,
  SetToolsRequest,
  AccessKeyInput,
  AppState,
  CreateRoleProfileRequest,
  CreateSsoProfilesRequest,
  ExportOutcome,
  ConfigErrorCode,
  FailureOf,
  SaveAccessKeysRequest,
  ReplaceAccessKeysRequest,
  SaveBookmarkRequest,
  SaveGroupRequest,
  SaveProfileDetailsRequest,
  SaveSsoSessionRequest,
  SetCollapsedRequest,
  SettingsUpdate,
  SetAwsFilesRequest,
  SsoLoginResult,
  SsoLoginTarget,
  UpdateProfileRequest,
  DuplicateProfileRequest,
} from "../../shared/types";
import { dismissToast, showToast } from "./toasts";

export type AppStore = ReturnType<typeof useAppState>;

const targetLabel = (t: SsoLoginTarget) => ("session" in t ? t.session : t.profile);

export function useAppState(api: Api) {
  const state = shallowRef<AppState>();
  const loading = ref(true);
  const loadError = ref<string>();
  const opening = reactive(new Set<string>());
  const starting = reactive(new Set<string>());
  /** Holds loginKey()s. */
  const signingIn = reactive(new Set<string>());

  /** Refreshes can overlap (several changes in a row); only the newest one's answer is kept, so a slow older one
   * can't put back a state without the session that just started. */
  let refreshSeq = 0;
  async function refresh() {
    const seq = ++refreshSeq;
    try {
      const next = await api.getState();
      if (seq !== refreshSeq) return;
      state.value = next;
      loadError.value = undefined;
    } catch (err) {
      if (seq !== refreshSeq) return;
      loadError.value = err instanceof Error ? err.message : String(err);
    } finally {
      if (seq === refreshSeq) loading.value = false;
    }
  }

  /** A thrown error (e.g. RPC failure) becomes a failure result. Success reloads the state. */
  async function act<R extends { ok: boolean }, C extends string>(run: () => Promise<R>, code: C, reload = true): Promise<R | FailureOf<C>> {
    let r: R | FailureOf<C>;
    try {
      r = await run();
    } catch (err) {
      r = { ok: false, code, message: String(err) };
    }
    if (r.ok && reload) await refresh();
    return r;
  }

  const saveSsoSession = (req: SaveSsoSessionRequest) => act(() => api.saveSsoSession(req), "write_failed");

  /**
   * `signIn`: a sign-in is needed anyway, so the other answer is "Just sign in", else it's "Cancel". `move`: the switch
   * comes before "Move to vault", so Switch doesn't sign in.
   */
  const ssoSwitch = shallowRef<{ group: LegacySsoSummary; signIn: boolean; move?: boolean; answer: (a: "switch" | "sign-in" | "cancel") => void }>();
  const askSsoSwitch = (group: LegacySsoSummary, signIn: boolean, move = false) =>
    new Promise<"switch" | "sign-in" | "cancel">((resolve) => {
      // One question at a time: a newer one cancels the older, so its action ends.
      ssoSwitch.value?.answer("cancel");
      ssoSwitch.value = {
        group,
        signIn,
        move,
        answer: (a) => {
          ssoSwitch.value = undefined;
          resolve(a);
        },
      };
    });

  /** Offers the switch first. A switch that can't be saved is reported as a failed sign-in. */
  async function legacyLoginTarget(group: LegacySsoSummary, signIn: boolean): Promise<SsoLoginTarget | Extract<SsoLoginResult, { ok: false }>> {
    const plain = { profile: group.profiles[0]! };
    if (!group.upgrade) return plain;
    const answer = await askSsoSwitch(group, signIn);
    if (answer === "cancel") return { ok: false, code: "cancelled", message: "Sign-in cancelled." };
    if (answer === "sign-in") return plain;
    const r = await act(() => api.upgradeSso({ startUrl: group.startUrl, region: group.region!, session: group.upgrade!.session }), "write_failed");
    return r.ok ? { session: r.session } : { ok: false, code: "login_failed", message: r.message };
  }

  /** Returns the session the profile switched to. */
  async function switchForMove(profile: string): Promise<{ ok: true; session: string } | FailureOf<"cancelled" | ConfigErrorCode>> {
    const group = state.value?.legacySso.find((g) => g.profiles.includes(profile));
    if (!group?.upgrade) return { ok: false, code: "not_found", message: `${profile} needs an SSO region before it can move to the vault.` };
    if ((await askSsoSwitch(group, false, true)) !== "switch") return { ok: false, code: "cancelled", message: "Cancelled." };
    return act(() => api.upgradeSso({ startUrl: group.startUrl, region: group.region!, session: group.upgrade!.session }), "write_failed");
  }

  async function legacySsoAction(group: LegacySsoSummary, signIn: boolean) {
    const target = await legacyLoginTarget(group, signIn);
    if ("ok" in target) {
      if (target.code !== "cancelled") showToast({ kind: "error", title: "Couldn't switch to the new SSO format", description: target.message });
      return;
    }
    await ssoLogin(target);
  }
  const createSsoProfiles = (req: CreateSsoProfilesRequest) => act(() => api.createSsoProfiles(req), "write_failed");
  const listSsoAccounts = (session: string) => act(() => api.listSsoAccounts({ session }), "portal_failed", false);

  const createVault = (password: string, vaultKey: string) => act(() => api.createVault({ password, vaultKey }), "write_failed");
  /** `vaultKey` only when the user entered it. */
  const unlockVault = (password: string, vaultKey?: string, lockAfter?: number | null) => act(() => api.unlockVault({ password, vaultKey, lockAfter }), "corrupt");
  const showVaultKey = (password: string) => act(() => api.showVaultKey({ password }), "corrupt", false);
  const showAccessKeys = (profile: string) => act(() => api.showAccessKeys({ profile }), "corrupt");
  const replaceAccessKeys = (req: ReplaceAccessKeysRequest) => act(() => api.replaceAccessKeys(req), "write_failed");
  const resetVault = () => act(() => api.resetVault(), "write_failed");
  /** Without a vault, VaultSetupDialog (in App) makes one first. `vaultSetup` answers whether it did. */
  const vaultSetup = shallowRef<(made: boolean) => void>();
  async function kept<R extends { ok: true } | { ok: false; code: string; message: string }>(run: () => Promise<R>): Promise<R | FailureOf<"cancelled">> {
    const r = await run();
    if (r.ok || r.code !== "no_vault") return r;
    vaultSetup.value?.(false);
    const made = await new Promise<boolean>((resolve) => {
      vaultSetup.value = (m) => {
        vaultSetup.value = undefined;
        resolve(m);
      };
    });
    return made ? run() : { ok: false, code: "cancelled", message: "Cancelled." };
  }
  const setAutoLock = (minutes: number | null) => kept(() => act(() => api.setAutoLock({ minutes }), "write_failed"));
  const checkAccessKeys = (keys: AccessKeyInput) => act(() => api.checkAccessKeys(keys), "sts_failed", false);
  const saveAccessKeys = (req: SaveAccessKeysRequest) => act(() => api.saveAccessKeys(req), "write_failed");
  const createRoleProfile = (req: CreateRoleProfileRequest) => act(() => api.createRoleProfile(req), "write_failed");
  const answerMfa = (id: string, code: string) => act(() => api.answerMfa({ id, code }), "sts_failed");
  const answerAgentPrompt = (id: string, grant: AgentGrant, remember: boolean) => act(() => api.answerAgentPrompt({ id, grant, remember }), "sts_failed");
  async function endAgentGrant(profile: string, caller: string, chat?: string) {
    toastFailure(await act(async () => (await api.endAgentGrant({ profile, caller, ...(chat ? { chat } : {}) }), { ok: true as const }), "failed"), `Couldn't end ${caller}'s access`);
  }
  const installCliTool = () => act(() => api.installCliTool(), "install_failed");
  const changeAgentSecurity = (change: AgentSecurityChange) => kept(() => act(() => api.changeAgentSecurity({ change }), "write_failed"));
  const rememberRequest = (id: string) => kept(() => act(() => api.rememberRequest({ id }), "write_failed"));
  const seenAgentRequests = (ids: string[]) => act(async () => (await api.seenAgentRequests({ ids }), { ok: true as const }), "failed");
  const reviewedRemembered = () => act(async () => (await api.reviewedRemembered(), { ok: true as const }), "failed");
  /** `what` names it if the copy fails. */
  async function copyAgentText(text: AgentText, what: string, guard?: boolean) {
    return toastFailure(await act(() => api.copyAgentText({ text, ...(guard === false ? { guard } : {}) }), "clipboard_failed", false), `Couldn't copy ${what}`);
  }
  const agentText = (text: AgentText, guard?: boolean) => act(() => api.agentText({ text, ...(guard === false ? { guard } : {}) }), "invalid", false);
  const setUpTools = () => act(() => api.setUpTools(), "failed");
  async function removeTools() {
    toastFailure(await act(async () => (await api.removeTools(), { ok: true as const }), "failed"), "Couldn't remove the CLI tools");
  }
  const connectTool = (service: ServiceId, token: string) => kept(() => act(() => api.connectTool({ service, token }), "write_failed"));
  const moveToolLogin = (service: ServiceId) => kept(() => act(() => api.moveToolLogin({ service }), "write_failed"));
  const disconnectTool = (service: ServiceId) => act(() => api.disconnectTool({ service }), "write_failed");
  const answerToolPrompt = (id: string, grant: ToolGrant) => act(() => api.answerToolPrompt({ id, grant }), "not_found");
  async function endToolGrant(id: string) {
    toastFailure(await act(async () => (await api.endToolGrant({ id }), { ok: true as const }), "failed"), "Couldn't end the access");
  }
  async function stopToolVm() {
    toastFailure(await act(async () => (await api.stopToolVm(), { ok: true as const }), "failed"), "Couldn't stop the sandbox");
  }
  const changeVaultPassword = (current: string, next: string) => act(() => api.changeVaultPassword({ current, next }), "write_failed");
  const changeVaultKey = (password: string, vaultKey: string) => act(() => api.changeVaultKey({ password, vaultKey }), "write_failed");
  const importAccessKeys = (profile: string) => act(() => api.importAccessKeys({ profile }), "write_failed");
  const moveSsoToVault = (session: string, deleteCliCache: boolean) => act(() => api.moveSsoToVault({ session, deleteCliCache }), "write_failed");

  async function setSsoWriteCache(session: string, on: boolean) {
    return toastFailure(await act(() => api.setSsoWriteCache({ session, on }), "write_failed"), "Couldn't change the setting");
  }
  const backupAwsFiles = () => act(() => api.backupAwsFiles(), "write_failed");
  const listAwsBackupFolders = () => api.listAwsBackupFolders();
  const deleteAwsBackups = (paths: string[]) => act(() => api.deleteAwsBackups({ paths }), "write_failed");
  const exportPlainAwsFiles = () => act(() => api.exportPlainAwsFiles(), "write_failed");
  async function snoozeAwsBackups() {
    await api.snoozeAwsBackups().catch(() => undefined);
    await refresh();
  }
  const deleteProfile = (name: string) => act(() => api.deleteProfile({ name }), "write_failed");
  const renameProfile = (from: string, to: string) => act(() => api.renameProfile({ from, to }), "write_failed");
  const updateProfile = (req: UpdateProfileRequest) => act(() => api.updateProfile(req), "write_failed");
  const duplicateProfile = (req: DuplicateProfileRequest) => act(() => api.duplicateProfile(req), "write_failed");
  const profileSettings = (profile: string) => act(() => api.profileSettings({ profile }), "not_found", false);
  const saveBookmark = (req: SaveBookmarkRequest) => act(() => api.saveBookmark(req), "write_failed");
  const deleteBookmark = (id: string) => act(() => api.deleteBookmark({ id }), "write_failed");
  const saveSettings = (update: SettingsUpdate) => kept(() => act(() => api.saveSettings(update), "write_failed"));
  const setAwsFiles = (req: SetAwsFilesRequest) => act(() => api.setAwsFiles(req), "write_failed");
  const setTools = (req: SetToolsRequest) => kept(() => act(() => api.setTools(req), "write_failed"));
  const chooseFile = (purpose: FilePurpose, current?: string | null) => act(() => api.chooseFile({ purpose, current }), "unsupported", false);
  const openLink = (link: HelpLink) => act(() => api.openLink({ link }), "failed", false);
  const setOpenAtLogin = (on: boolean) => act(() => api.setOpenAtLogin({ on }), "write_failed");
  const openDataFolder = () => act(() => api.openDataFolder(), "failed", false);
  const installUpdate = () => act(() => api.installUpdate(), "failed", false);
  const importLegacy = (password?: string) => act(() => api.importLegacy({ password }), "write_failed");
  const previewImport = (source: ImportSource, profile?: string) => act(() => api.previewImport({ source, profile }), "failed", false);
  const runImport = (source: ImportSource, profile?: string) => act(() => api.runImport({ source, profile }), "failed");
  async function dismissImport(source: ImportSource) {
    await api.dismissImport({ source }).catch(() => undefined);
    await refresh();
  }
  const saveProfileDetails = (req: SaveProfileDetailsRequest) => act(() => api.saveProfileDetails(req), "write_failed");
  const setExportAs = (profile: string, name: string) => kept(() => act(() => api.setExportAs({ profile, name }), "write_failed"));
  /** "" = don't name it. */
  const setAccountName = (accountId: string, name: string) => act(() => api.setAccountName({ accountId, name }), "write_failed");
  /** By its line in the log. */
  async function copyBlockedCommand(id: string) {
    toastFailure(await act(() => api.copyBlockedCommand({ id }), "clipboard_failed", false), "Couldn't copy the command");
  }
  /** By its prompt's or Requests line's id. */
  async function copyAgentPolicy(id: string) {
    toastFailure(await act(() => api.copyAgentPolicy({ id }), "clipboard_failed", false), "Couldn't copy the policy");
  }
  /** Signs in to SSO first when that has expired. Nothing is saved. */
  const lookupAccountName = (profile: string) => withSignIn(profile, () => act(() => api.lookupAccountName({ profile }), "lookup_failed", false));
  /** `what` names it if the copy fails. */
  async function copyText(text: string, what: string) {
    return toastFailure(await act(() => api.copyText({ text }), "clipboard_failed", false), `Couldn't copy ${what}`).ok;
  }

  /** For actions with no dialog of their own to show the error in. */
  function toastFailure<R extends { ok: boolean; message?: string }>(r: R, title: string): R {
    if (!r.ok) showToast({ kind: "error", title, description: r.message });
    return r;
  }

  /** The action worked, but its exported copy didn't. Say so, or tools keep old credentials. */
  function exportProblem(r: ExportOutcome) {
    if (r.exportError) showToast({ kind: "error", title: "Couldn't update the exported profile", description: r.exportError });
  }
  const saveGroup = (req: SaveGroupRequest) => act(() => api.saveGroup(req), "write_failed");

  /** For edits that need no dialog. */
  async function organise(run: () => Promise<{ ok: boolean; message?: string }>, title: string) {
    return toastFailure(await act(run, "write_failed"), title);
  }
  function detailsOf(profile: string) {
    const s = state.value;
    const p = s?.profiles.find((x) => x.name === profile);
    if (!s || !p) return undefined;
    const account = p.accountId ? s.accounts[p.accountId] : undefined;
    return {
      profile,
      accountName: account?.name ?? "",
      group: profileGroup({ accounts: s.accounts, profileMeta: s.profileMeta }, p) ?? null,
      note: s.profileMeta[profile]?.note ?? "",
    };
  }
  /** The account's other profiles stay where they are. */
  async function moveToGroup(profile: string, group: string | null) {
    const details = detailsOf(profile);
    if (details) await organise(() => api.saveProfileDetails({ ...details, group }), "Couldn't move it to that group");
  }
  async function setProfileColour(profile: string, colour: ColourId | null) {
    const details = detailsOf(profile);
    if (details) await organise(() => api.saveProfileDetails({ ...details, colour }), "Couldn't change the colour");
  }
  const deleteGroup = (id: string) => organise(() => api.deleteGroup({ id }), "Couldn't delete the group");
  const moveGroup = (id: string, by: -1 | 1) => organise(() => api.moveGroup({ id, by }), "Couldn't move the group");

  /** Shown at once (with the same rule the backend applies), then saved. */
  async function setCollapsed(req: SetCollapsedRequest) {
    const s = state.value;
    if (s) {
      const before = { ...emptyMeta(), groups: s.groups, profiles: s.profileMeta, ...(s.ungroupedCollapsed ? { ungroupedCollapsed: true as const } : {}) };
      const { groups, profiles, ungroupedCollapsed } = planSetCollapsed(before, req);
      state.value = { ...s, groups, profileMeta: profiles, ungroupedCollapsed };
    }
    await organise(() => api.setCollapsed(req), "Couldn't save that");
  }

  /** Ignores a double click. */
  async function once(running: Set<string>, key: string, run: () => Promise<void>) {
    if (running.has(key)) return;
    running.add(key);
    try {
      await run();
    } finally {
      running.delete(key);
    }
  }

  const loginTarget = (profile: string) => ssoTarget(state.value?.profiles ?? [], profile);

  /**
   * If the SSO sign-in has expired, signs in straight away (the browser opens) and runs it once more. Returns the
   * sign-in's failure if that didn't work.
   */
  async function withSignIn<R extends { ok: true } | { ok: false; code: string }>(
    profile: string,
    run: () => Promise<R>,
  ): Promise<R | Extract<SsoLoginResult, { ok: false }>> {
    const r = await run();
    if (r.ok || r.code !== "sso_login_required") return r;
    const root = sourceRoot(state.value?.profiles ?? [], profile)?.name ?? profile;
    const group = state.value?.legacySso.find((g) => g.profiles.includes(root));
    const target = group ? await legacyLoginTarget(group, true) : loginTarget(profile);
    if ("ok" in target) return target;
    const toast = showToast(
      {
        kind: "info",
        title: `Signing in to ${targetLabel(target)}`,
        description: "Continue in your browser to finish.",
        action: { label: "Cancel", run: () => cancelSsoLogin(target) },
      },
      // The CLI gives up after ~10 minutes; the toast goes as soon as the sign-in ends.
      15 * 60_000,
    );
    const login = await ssoLogin(target, { quiet: true });
    dismissToast(toast);
    return login.ok ? run() : login;
  }

  /** Says nothing if the user cancelled. Offers "Sign in" if SSO still needs it. */
  function credentialFailure(profile: string, title: string, r: { code: string; message: string }, retry: () => Promise<void>) {
    if (r.code === "cancelled") return;
    const action = r.code === "sso_login_required" ? signInAction(profile, retry) : undefined;
    showToast({ kind: "error", title, description: r.message, ...(action && { action }) });
  }

  const startSession = (profile: string): Promise<void> =>
    once(starting, profile, async () => {
      const r = await withSignIn(profile, () => act(() => api.startSession({ profile }), "credentials_failed"));
      if (!r.ok) return credentialFailure(profile, `Couldn't start a session for ${profile}`, r, () => startSession(profile));
      exportProblem(r);
    });

  /** The browser stays signed in. */
  async function stopSession(profile: string) {
    toastFailure(await act(() => api.stopSession({ profile }), "failed"), `Couldn't stop the session for ${profile}`);
  }

  /** One error toast for all that failed. */
  async function stopSessions(profiles: string[]) {
    const results = await Promise.all(profiles.map((profile) => api.stopSession({ profile }).catch((err) => ({ ok: false as const, message: String(err) }))));
    await refresh();
    const failed = results.filter((r) => !r.ok).length;
    if (failed) showToast({ kind: "error", title: `Couldn't stop ${failed} of ${profiles.length} sessions` });
  }

  async function signOutConsole(profile: string) {
    toastFailure(await act(() => api.signOutConsole({ profile }), "open_failed", false), "Couldn't open the sign-out page");
  }

  async function dismissLegacy() {
    await api.dismissLegacy().catch(() => undefined);
    await refresh();
  }

  async function checkForUpdates() {
    // The backend reports "checking" / "downloading" through onChange; reload once it's done too.
    await api.checkForUpdates().catch(() => undefined);
    await refresh();
  }

  /** The UI only hears when the credentials expire. */
  async function copyEnvVars(profile: string): Promise<void> {
    const r = await withSignIn(profile, () => act(() => api.copyEnvVars({ profile }), "credentials_failed"));
    if (!r.ok) return credentialFailure(profile, `Couldn't copy env vars for ${profile}`, r, () => copyEnvVars(profile));
    exportProblem(r);
  }

  const openTerminal = (profile: string): Promise<void> =>
    once(opening, profile, async () => {
      const r = await withSignIn(profile, () => act(() => api.openTerminal({ profile }), "open_failed", false));
      if (!r.ok) return credentialFailure(profile, `Couldn't open a terminal for ${profile}`, r, () => openTerminal(profile));
      exportProblem(r);
      // The session timer shows the new credentials.
      void refresh();
    });

  /** The backend never sends other clipboard text. */
  async function clipboardLink(): Promise<string | undefined> {
    return (await api.readClipboardLink().catch(() => ({ url: undefined }))).url;
  }

  async function lockVault() {
    await api.lockVault().catch(() => undefined);
    await refresh();
  }

  async function cancelPrompt(id: string) {
    await api.cancelPrompt({ id }).catch(() => undefined);
    await refresh();
  }

  // Prompts arrive from the terminal and the vault can auto-lock. (useWindowFocus handles coming back to the window.)
  api.onChange((e) => {
    if (!e.focused) void refresh();
  });

  /** `quiet`: the add dialog shows the failure inline. */
  async function ssoLogin(target: SsoLoginTarget, { quiet = false } = {}): Promise<SsoLoginResult> {
    const key = loginKey(target);
    signingIn.add(key);
    const r = await act(() => api.ssoLogin(target), "login_failed").finally(() => signingIn.delete(key));
    if (!quiet && !r.ok && r.code !== "cancelled") {
      showToast({ kind: "error", title: `Couldn't sign in to ${targetLabel(target)}`, description: r.message });
    }
    return r;
  }

  function cancelSsoLogin(target: SsoLoginTarget) {
    void api.cancelSsoLogin(target);
  }

  function signInAction(profile: string, retry: () => Promise<void>) {
    const target = loginTarget(profile);
    return {
      label: "Sign in",
      run: async () => {
        if ((await ssoLogin(target)).ok) await retry();
      },
    };
  }

  /**
   * Default `destination`: console home. `label` names it in the recents. Without a browser choice yet, the Firefox
   * setup dialog asks.
   */
  const openConsole = async (profile: string, destination?: string, label?: string): Promise<void> => {
    const again = () => openConsole(profile, destination, label);
    if (state.value?.settings.consoleBrowser === "ask") {
      if (!firefoxCheck.value.checking) firefoxCheck.value = { checking: false };
      firefoxSetup.value = again;
      return;
    }
    await once(opening, profile, async () => {
      const r = await withSignIn(profile, () => act(() => api.openConsole({ profile, destination, label }), "open_failed", false));
      if (!r.ok && r.code === "firefox_no_answer") {
        await refresh();
        firefoxCheck.value = { checking: false, failed: r };
        firefoxSetup.value = again;
        return;
      }
      if (!r.ok) return credentialFailure(profile, `Couldn't open the console for ${profile}`, r, again);
      exportProblem(r);
      // The visit is now in the recents.
      void refresh();
    });
  };

  /** Set = the Firefox setup dialog shows. It runs this to open the console. */
  const firefoxSetup = shallowRef<() => Promise<void>>();
  const firefoxCheck = ref<{ checking: boolean; failed?: { code: string; message: string } }>({ checking: false });
  async function checkFirefox() {
    if (firefoxCheck.value.checking) return;
    firefoxCheck.value = { checking: true };
    const r = await act(() => api.checkFirefox(), "open_failed");
    firefoxCheck.value = { checking: false, ...(!r.ok && { failed: r }) };
  }

  return {
    state,
    loading,
    loadError,
    opening,
    starting,
    signingIn,
    refresh,
    startSession,
    stopSession,
    stopSessions,
    signOutConsole,
    saveProfileDetails,
    setExportAs,
    setAccountName,
    lookupAccountName,
    copyText,
    copyBlockedCommand,
    copyAgentPolicy,
    duplicateProfile,
    saveGroup,
    setProfileColour,
    deleteGroup,
    moveGroup,
    setCollapsed,
    moveToGroup,
    openConsole,
    firefoxSetup,
    firefoxCheck,
    checkFirefox,
    ssoLogin,
    cancelSsoLogin,
    saveSsoSession,
    ssoSwitch,
    switchForMove,
    legacySsoAction,
    createSsoProfiles,
    listSsoAccounts,
    createVault,
    unlockVault,
    showVaultKey,
    showAccessKeys,
    replaceAccessKeys,
    resetVault,
    lockVault,
    setAutoLock,
    checkAccessKeys,
    saveAccessKeys,
    createRoleProfile,
    answerMfa,
    answerAgentPrompt,
    endAgentGrant,
    changeAgentSecurity,
    rememberRequest,
    seenAgentRequests,
    reviewedRemembered,
    vaultSetup,
    copyAgentText,
    agentText,
    cancelPrompt,
    setUpTools,
    removeTools,
    connectTool,
    moveToolLogin,
    disconnectTool,
    answerToolPrompt,
    endToolGrant,
    stopToolVm,
    installCliTool,
    changeVaultPassword,
    changeVaultKey,
    importAccessKeys,
    moveSsoToVault,
    setSsoWriteCache,
    backupAwsFiles,
    listAwsBackupFolders,
    deleteAwsBackups,
    snoozeAwsBackups,
    exportPlainAwsFiles,
    deleteProfile,
    renameProfile,
    updateProfile,
    profileSettings,
    saveBookmark,
    deleteBookmark,
    saveSettings,
    setAwsFiles,
    setTools,
    chooseFile,
    openLink,
    setOpenAtLogin,
    openDataFolder,
    clipboardLink,
    copyEnvVars,
    openTerminal,
    importLegacy,
    previewImport,
    runImport,
    dismissImport,
    dismissLegacy,
    checkForUpdates,
    installUpdate,
  };
}
