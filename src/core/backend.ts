// Shell-agnostic: the Electrobun main process passes in what only it has (BackendOptions).
import { dirname, join } from "node:path";
import { readFile, rm } from "node:fs/promises";
import agentsMd from "../agent/AGENTS.md" with { type: "text" };
import skillMd from "../agent/SKILL.md" with { type: "text" };
import { agentTextFor } from "../agent/texts";
import { isAgentText, type AgentText } from "../shared/agents";
import type { Api, ChangeEvent } from "../shared/api";
import { consoleLinkFromText } from "../shared/consoleUrl";
import { loginKey } from "../shared/sso";
import { locksAt } from "../shared/vault";
import type { AppMode, OpenConsoleRequest, SsoLoginResult } from "../shared/types";
import { createAgents } from "./agents";
import { planCompanion } from "./agents/companion";
import { createScoping } from "./agents/scoping";
import { answerAgentCall } from "./agents/ipc";
import { answerAction } from "./agents/actions";
import { createSecurity, createSecurityApi, exportRefusal, unlockAndSet } from "./agents/security";
import { reviewDue } from "../shared/agentSecurity";
import { appDataDir, appFiles, isCustomDataDir } from "./appPaths";
import { detectAwsCli } from "./awsCli";
import { createCliDetection } from "./awsCli/detection";
import { awsPathsEnv, createConfigWriter, expandHome, loadProfiles, readAwsFiles, resolveAwsPaths, tildeHome, type AwsPaths, type ParsedProfiles } from "./awsConfig";
import { createAwsStore } from "./awsConfig/store";
import { writeFileAtomic } from "./awsConfig/write";
import { cliToolPath, cliToolState, createCliInstaller, launchFor, type ShimTarget } from "./cliTool";
import { openConsoleIn, signOutConsoleIn, startSession } from "./console";
import { lookupAccountName } from "./console/accountName";
import { copyEnvVars } from "./console/envVars";
import { copyBlockedCommand, copyText, putOnClipboard } from "./copyText";
import { createConsoleBrowser } from "./consoleBrowser";
import { envCommands } from "../shared/envVars";
import { createExports, credentialsHook } from "./exports";
import type { TerminalContext } from "./terminal/detect";
import { innerCommand, resolveTerminal, startTerminal, terminalOptions, type LaunchSpec } from "./terminal/launch";
import { createTicketStore, openTerminal } from "./terminal/open";
import type { Env } from "./env";
import { assertFixtureEnv, FIXTURE_KEY_STORE } from "./fixtureIo";
import { findFirefox, openInFirefox } from "./firefox";
import { createLoginItem, type LoginItem } from "./loginItem";
import { HELP_LINKS, isHelpLink } from "../shared/links";
import type { FetchLike } from "./http";
import { ipcRequest } from "./ipc/client";
import { AlreadyRunningError, isServing, startIpcServer, type IpcServer } from "./ipc/server";
import type { IpcCall, IpcResponse } from "./ipc/protocol";
import { createMetaActions, createMetaStore, emptyMeta, profileColours } from "./meta";
import { parseLegacyBookmarks } from "./legacy";
import { createLegacyActions } from "./legacy/actions";
import { createImportActions } from "./imports/actions";
import { createImportReaders } from "./imports/readers";
import { legacyDir, readLegacyConfigFiles } from "./legacy/files";
import { findBackups } from "./awsConfig/backups";
import { createCopyActions } from "./awsConfig/copyActions";
import { backupsToRemind } from "../shared/backups";
import { createProfileActions } from "./profileActions";
import { createProfileCleanup, createSharedApi } from "./sharedApi";
import { createSessionTracker } from "./sessions/activity";
import { createCredentialBroker } from "./sessions/broker";
import { parseIni } from "./awsConfig/ini";
import { cliCacheDir, cliCacheFile, createFileCliCache } from "./sessions/cliCache";
import { createPrompts } from "./sessions/prompts";
import { createPromptAlert, type PromptAlertPort } from "./promptAlert";
import { createSettingsStore } from "./settingsStore";
import { allowedFile, allowedTool, createToolSettings, fillPaths, type ToolContext } from "./toolSettings";
import { createHotkey, type RegisterHotkey } from "./hotkey";
import { createTools } from "./tools";
import { createUpdates, noUpdates, type UpdaterPort } from "./updates";
import {
  createFileSsoCache,
  createFileTokenStore,
  createSsoVaultActions,
  createVaultSso,
  listAccountsForSession,
  loginFailure,
  legacySummaries,
  readCliSignIn,
  runSsoLogin,
  sessionSummaries,
  ssoCacheDir,
} from "./sso";
import { checkAccessKeys } from "./sts";
import type { KdfParams } from "./vault/crypto";
import { createFileVault } from "./vault/fileVault";
import { createFileKeyStore, createOsKeyStore } from "./vault/keyStore";
import { createVaultUse } from "./vault/use";

export interface BackendOptions {
  mode: Exclude<AppMode, "mock">;
  env: Env;
  home: string;
  platform: NodeJS.Platform;
  fetch: FetchLike;
  openUrl: (url: string) => boolean | Promise<boolean>;
  openFirefox?: (firefoxPath: string, link: string) => boolean | Promise<boolean>;
  firefoxWaitMs?: number;
  readClipboard?: () => string | null | undefined;
  launchTerminal?: (spec: LaunchSpec, name: string) => Promise<{ ok: true } | { ok: false; message: string }>;
  showNotification?: (title: string, body: string) => void;
  /** For prompts from outside the app and blocked unattended runs. */
  promptAlert?: PromptAlertPort;
  writeClipboard?: (text: string) => boolean | Promise<boolean>;
  /** null removes the hotkey. false = another app has it. */
  setHotkey?: RegisterHotkey;
  /** Default: none (dev builds, fixture mode, tests). */
  updater?: UpdaterPort;
  version?: string;
  onReady?: () => void | Promise<void>;
  now?: () => number;
  /** Without it, keys can't be added. */
  cliTarget?: Omit<ShimTarget, "dataDir">;
  /** Tests pass cheap parameters. */
  kdf?: KdfParams;
  /** null = cancelled. Without it, Settings has no "Choose…" buttons. */
  chooseFile?: (o: { startingFolder?: string; folders: boolean }) => Promise<string | null>;
  openPath?: (path: string) => boolean | Promise<boolean>;
  /** reg.exe, for open at login on Windows. */
  reg?: (args: string[]) => Promise<{ code: number; stdout: string }>;
}

/** Never an RPC request handler. */
export interface BackendShell {
  /** Throws AlreadyRunningError, before touching the command, when another copy of the app serves the socket. */
  startIpc(): Promise<IpcServer>;
  /** false if it didn't answer. */
  showRunningCopy(): Promise<boolean>;
  handleIpc(call: IpcCall): Promise<IpcResponse>;
  checkAutoLock(): Promise<void>;
  start(): Promise<void>;
  show(what: NonNullable<ChangeEvent["show"]>): void;
  dispose(): void;
}

export interface Backend extends Api {
  shell: BackendShell;
}

const AUTO_LOCK_TICK_MS = 15_000;
const EXPORT_SWEEP_MS = 60_000;

export function createBackend(opts: BackendOptions): Backend {
  if (opts.mode === "fixture") assertFixtureEnv(opts.env);
  const tokens = createFileTokenStore(ssoCacheDir(opts.env, opts.home));
  const ssoCache = createFileSsoCache(ssoCacheDir(opts.env, opts.home));
  const writer = createConfigWriter();
  const now = opts.now ?? Date.now;
  const logins = new Map<string, { controller: AbortController; result: Promise<SsoLoginResult> }>();

  const dataDir = appDataDir(opts.env, opts.platform, opts.home);
  const customDataDir = isCustomDataDir(opts.env, opts.platform, opts.home) ? dataDir : undefined;
  const files = appFiles(dataDir, opts.platform);
  const toolPath = cliToolPath(opts.env, opts.platform, opts.home, customDataDir);
  // Fixture mode never touches the real OS vault.
  const keyStore = opts.mode === "fixture" ? createFileKeyStore(join(dataDir, FIXTURE_KEY_STORE)) : createOsKeyStore();
  const vault = createFileVault({ path: files.vault, keyStore, kdf: opts.kdf });
  const listeners = new Set<(e: ChangeEvent) => void>();
  const notify = (attention: boolean, show?: ChangeEvent["show"]) => listeners.forEach((l) => l(show ? { attention, show } : { attention }));
  const prompts = createPrompts({
    onChange: (attention) => {
      notify(attention);
      void alertPrompts();
    },
  });
  const alertPrompts = createPromptAlert({
    port: opts.promptAlert,
    prompts: () => prompts.list(),
    requests: () => agents.requests(),
    settings: () => settings.get(),
  });
  const toolCtx: ToolContext = { mode: opts.mode, env: opts.env, home: opts.home, platform: opts.platform, dataDir };
  const settings = createSettingsStore({ path: files.settings, platform: opts.platform, fill: (s) => fillPaths(toolCtx, files.settings, s) });
  const vaultUse = createVaultUse({ vault, lockAfter: () => security.now().settings.autoLockMinutes, onUnlock: () => security.opened(), onLock: () => notify(false) });
  const security = createSecurity({ vault: vaultUse.vault, prompts, use: (work) => vaultUse.use(work), now, onChange: () => notify(false) });
  /** Installed builds only: they know how to start the app. */
  const appLaunch = opts.cliTarget?.launch;
  const loginItem: LoginItem | undefined = appLaunch
    ? createLoginItem({
        platform: opts.platform,
        home: opts.mode === "fixture" ? join(dataDir, "login-home") : opts.home,
        env: opts.mode === "fixture" ? {} : opts.env,
        launch: appLaunch,
        customDataDir,
        reg: opts.reg,
      })
    : undefined;
  const writeClipboard = opts.writeClipboard ?? (() => false);
  const renderAgentText = (what: AgentText, guard?: boolean) => agentTextFor(what, { cli: toolPath, platform: opts.platform, skillMd, agentsMd, guard: guard !== false });
  const cliTool = createCliInstaller({ path: toolPath, platform: opts.platform, env: opts.env, dataDir, customDataDir, target: opts.cliTarget });
  const awsPaths = async (): Promise<AwsPaths> => {
    const s = await settings.get();
    return resolveAwsPaths(opts.env, opts.home, { configFile: allowedFile(toolCtx, s.awsConfigFile), credentialsFile: allowedFile(toolCtx, s.awsCredentialsFile) });
  };
  const loadAwsProfiles = async () => loadProfiles(await awsPaths());
  const readAws = async () => readAwsFiles(await awsPaths());
  const hotkey = createHotkey(opts.setHotkey);
  const updates = createUpdates({
    port: opts.updater ?? noUpdates(opts.version ?? "dev"),
    now,
    enabled: async () => (await settings.get()).autoUpdate,
    onChange: () => notify(false),
  });
  /** Auto-lock counts from here, so use doesn't keep the vault open. */
  let unlockedAt = now();
  const vaultSso = createVaultSso({ vault: vaultUse.vault, prompts, fetch: opts.fetch, now, openUrl: opts.openUrl, vaultUse, cache: ssoCache });
  const broker = createCredentialBroker({
    vault: vaultUse.vault,
    prompts,
    getCli: () => cliForWork(),
    // Fresh from the config on every request: the user may have edited mfa_serial or region meanwhile.
    profileConfig: async (name) => {
      const parsed = await loadAwsProfiles();
      const p = parsed.profiles.find((x) => x.name === name);
      return p && { ...p, role: parsed.appRoles[name] };
    },
    now,
    onSession: () => notify(false),
    vaultUse,
    ssoCredentials: (...a) => ssoActions.ssoCredentials(...a),
  });
  const tracker = createSessionTracker({
    cache: createFileCliCache(cliCacheDir(opts.env, opts.home), async () => (await readAws()).configText),
    vaultSessions: () => broker.activeSessions(),
    forgetVault: (p) => broker.forget(p),
    now,
  });
  const { editConfig, ...awsFiles } = createAwsStore(awsPaths, writer);
  const meta = createMetaActions({
    store: createMetaStore({
      read: () => readFile(files.meta, "utf8").catch((err: NodeJS.ErrnoException) => (err.code === "ENOENT" ? undefined : Promise.reject(err))),
      write: (text) => writeFileAtomic(files.meta, text, 0o600),
    }),
    profiles: async () => (await loadAwsProfiles()).profiles,
    now,
  });
  const exporter = createExports({
    files: {
      read: () => readAws(),
      async update(file, edit) {
        const paths = await awsPaths();
        await writer.update(file === "config" ? paths.configFile : paths.credentialsFile, (text) => ({ text: edit(text), result: undefined }));
      },
    },
    meta,
    refusal: (profile, name) => exportRefusal(security, profile, name),
    now,
  });
  const fresh = (profiles: ParsedProfiles["profiles"]) => credentialsHook(tracker, exporter, profiles);
  const cleanup = createProfileCleanup({ endGrants: (p) => agents.endProfileGrants(p), security, tracker, meta, exporter });
  const ssoActions = createSsoVaultActions({
    vault,
    prompts,
    vaultUse,
    sso: vaultSso,
    fetch: opts.fetch,
    read: () => readAws(),
    edit: (plan) => editConfig(plan),
    ensureCliTool: cliTool.ensure,
    forget: (p) => broker.forget(p),
    takeCliSignIn: (s) => readCliSignIn(ssoCacheDir(opts.env, opts.home), s.name, s.startUrl!, s.region!),
    async removeCliCache(session, profiles, configText) {
      await ssoCache.remove(session).catch(() => undefined);
      const config = parseIni(configText);
      const names = profiles.map((n) => cliCacheFile(config, n)).filter((f): f is string => Boolean(f));
      await Promise.all(names.map((f) => rm(join(cliCacheDir(opts.env, opts.home), f), { force: true })));
    },
    removeCacheCopy: (session) => ssoCache.remove(session),
    notify: () => notify(false),
  });
  const tools = createTools({
    mode: opts.mode,
    env: opts.env,
    home: opts.home,
    platform: opts.platform,
    dataDir,
    binDir: dirname(toolPath),
    socket: files.toolsSocket,
    launch: launchFor(appLaunch, customDataDir),
    vaultUse,
    prompts,
    security,
    settings,
    now,
    onChange: () => notify(false),
    needsLogin: (service) => notify(true, `connect:${service}`),
  });
  const openFirefox = opts.openFirefox ?? ((firefox: string, link: string) => openInFirefox(firefox, opts.platform, link));
  const firefoxPath = () => {
    const own = security.now().settings.firefox;
    return findFirefox(opts.env, opts.platform, opts.home, undefined, own && expandHome(own, opts.home));
  };
  const terminalCtx: TerminalContext = { env: opts.env, platform: opts.platform, home: opts.home };
  const launchTerminal = opts.launchTerminal ?? startTerminal;
  const tickets = createTicketStore({ now });
  // importLegacyKeys isn't an Api method: only the importer below uses it.
  const { importLegacyKeys, importKeysWith, ...profileApi } = createProfileActions({
    files: awsFiles,
    vault: vaultUse.vault,
    prompts,
    broker,
    getCli: () => cliForWork(),
    ensureCliTool: cliTool.ensure,
    touch: () => (unlockedAt = now()),
    notify: () => notify(false),
    afterRename: cleanup.afterRename,
    afterDelete: cleanup.afterDelete,
    stopSession: cleanup.stopSession,
    vaultUse,
  });
  const legacy = createLegacyActions({
    configText: async () => (await readAws()).configText,
    bookmarks: async () => parseLegacyBookmarks(await readLegacyConfigFiles(await legacyDir(opts.env, opts.platform, opts.home))),
    done: async () => (await settings.get()).legacyDone,
    markDone: async () => {
      await settings.save({ legacyDone: true });
    },
    hidden: async () => (await settings.get()).legacyHidden,
    hide: async () => {
      await settings.save({ legacyHidden: true });
    },
    importKeys: importLegacyKeys,
    importBookmarks: (items) => meta.importBookmarks(items),
  });
  const { state: findImports, ...importApi } = createImportActions({
    readers: createImportReaders({ ...opts, dataDir }),
    read: () => readAws(),
    done: async () => (await settings.get()).importsDone,
    markDone: async (source) => {
      const { importsDone } = await settings.get();
      await settings.save({ importsDone: [...new Set([...importsDone, source])] });
    },
    hidden: async () => (await settings.get()).importsHidden,
    hide: async (source) => {
      const { importsHidden } = await settings.get();
      await settings.save({ importsHidden: [...new Set([...importsHidden, source])] });
    },
    importKeys: importKeysWith,
    moveSso: (session) => ssoActions.moveSsoToVault({ session, deleteCliCache: false }),
    hold: vaultUse.use,
  });
  const autoLockTimer = setInterval(() => void checkAutoLock(), AUTO_LOCK_TICK_MS);
  autoLockTimer.unref?.();
  const sweepExports = () => exporter.sweep().catch(() => 0);
  const sweepTimer = setInterval(() => void sweepExports(), EXPORT_SWEEP_MS);
  sweepTimer.unref?.();

  async function checkAutoLock() {
    const { autoLockMinutes } = security.now().settings;
    // 0 = after each use: the vault locks as soon as the work that opened it ends (vault/use.ts).
    if (autoLockMinutes && vaultUse.holders === 0 && (await vault.status()) === "unlocked" && now() - unlockedAt >= autoLockMinutes * 60_000) await shared.lockVault();
  }

  async function handleIpc(call: IpcCall): Promise<IpcResponse> {
    if (call.op === "status") return { ok: true, status: { vault: await vault.status() } };
    if (call.op === "guard-settings") {
      const s = security.now();
      return { ok: true, guard: { off: !s.settings.guardHook, scopedOnly: s.scopedOnly } };
    }
    if (call.op === "terminal-env") {
      const grant = tickets.take(call.ticket);
      if (!grant) return { ok: false, code: "bad_ticket", message: "These credentials were already used or have expired. Click the CLI button again." };
      const text = envCommands(grant.creds, grant.region, call.shell, [["MINTKEEP_PROFILE", grant.profile]]);
      return { ok: true, env: { text, profile: grant.profile, region: grant.region, expiresAt: grant.creds.expiration } };
    }
    if (call.op === "show-window") {
      notify(true);
      return { ok: true, shown: true };
    }
    if (call.op === "action") return answerAction(backend, agents, call);
    if (call.op !== "credentials") return answerAgentCall(agents, renderAgentText, call);
    if (call.scoped) return agents.scopedCredentials(call.profile, call.caller, call.agentSession);
    // An agent's AWS CLI asking for a vault profile follows the agent rule first.
    if (call.caller) {
      const allowed = await agents.gate(call.profile, call.caller, call.agentSession);
      if (!allowed.ok) return allowed;
    }
    return broker.sessionCredentials(call.profile, "cli");
  }

  // It reads the same AWS files as the app: a change of files detects it again.
  const detection = createCliDetection(
    () => security.now().settings.awsCli,
    async (own) => detectAwsCli({ env: { ...opts.env, ...awsPathsEnv(await awsPaths()) }, platform: opts.platform, home: opts.home, override: allowedTool(toolCtx, own) }),
  );

  /** The user chose their own AWS CLI or Firefox, and the vault has the paths: unlock it before their first use. */
  async function ownToolsKnown() {
    if ((await settings.get()).ownTools && !(await security.get()))
      await security.ensure({ wait: true, profile: "", requestedBy: "app", reason: "The path of your AWS CLI or Firefox" });
  }
  const cliForWork = () => ownToolsKnown().then(detection.get);

  const { consoleBrowser, checkFirefox } = createConsoleBrowser({
    settings,
    security,
    ownToolsKnown,
    firefoxPath,
    openFirefox,
    colours: async () => profileColours(await meta.read()),
    notify: () => notify(false),
    waitMs: opts.firefoxWaitMs,
  });

  const { setTools, setAwsFiles } = createToolSettings(
    toolCtx,
    settings,
    detection.reset,
    (tools) => security.change({ kind: "settings", set: tools }),
  );

  // An agent's call writes no "export as" profile (it gets no profiles to export): that would hand it whole-profile
  // keys, past its rule and its policy.
  async function consoleFor(req: OpenConsoleRequest, byAgent = false) {
    const [parsed, c, browser] = await Promise.all([loadAwsProfiles(), cliForWork(), consoleBrowser()]);
    return openConsoleIn(
      req,
      {
        cli: c,
        profiles: parsed.profiles,
        fetch: opts.fetch,
        openUrl: opts.openUrl,
        issuer: "MintKeep",
        vaultCredentials: (p) => broker.federationCredentials(p),
        onCredentials: fresh(byAgent ? [] : parsed.profiles),
      },
      browser,
      meta.recordVisit,
    );
  }
  async function startFor(profile: string, byAgent = false) {
    const [parsed, c] = await Promise.all([loadAwsProfiles(), cliForWork()]);
    return startSession(profile, {
      cli: c,
      profiles: parsed.profiles,
      vaultCredentials: (p) => broker.sessionCredentials(p, "app"),
      onCredentials: fresh(byAgent ? [] : parsed.profiles),
    });
  }

  const agents = createAgents({
    async snapshot() {
      const [parsed, m, status] = await Promise.all([loadAwsProfiles(), meta.read().catch(() => emptyMeta()), vault.status()]);
      const [sessions, ssoSessions, legacySso] = await Promise.all([
        tracker.list(parsed.profiles),
        sessionSummaries(parsed, tokens, now(), (s) => vaultSso.state(s)),
        legacySummaries(parsed, tokens, now()),
      ]);
      return { profiles: parsed.profiles, meta: m, security: await security.get(), sessions, ssoSessions, legacySso, vault: status };
    },
    prompts,
    startSession: (profile) => startFor(profile, true),
    openConsole: (req) => consoleFor(req, true),
    ssoLogin: (target) => backend.ssoLogin(target),
    now,
    onChange: () => {
      notify(false);
      void alertPrompts();
    },
    security,
    waiting: (profile, caller) => opts.showNotification?.(`${caller} was blocked on ${profile}`, "It ran unattended, so nobody was asked. Open MintKeep to review it."),
    ...createScoping({ getCli: () => cliForWork(), loadProfiles: () => loadAwsProfiles(), vaultCredentials: (p) => broker.sessionCredentials(p, "app"), now }),
    async ensureCompanion(profile) {
      const tool = await cliTool.ensure();
      if (!tool.ok) return tool;
      const r = await editConfig((text, parsed) => {
        const plan = planCompanion(text, parsed, profile, tool.path);
        return { text: plan.ok && plan.config !== undefined ? plan.config : text, result: plan };
      });
      return r.ok ? { ok: true, name: r.name } : { ok: false, message: r.message };
    },
  });

  const securityApi = createSecurityApi({
    security,
    agents,
    prompts,
    tools,
    read: async () => ({ profiles: (await loadAwsProfiles()).profiles, meta: await meta.read().catch(() => emptyMeta()) }),
    setExportAs: exporter.setExportAs,
    autoLockChanged: () => {
      unlockedAt = now();
      vaultUse.settingChanged();
    },
  });

  const shared = createSharedApi({
    loadProfiles: loadAwsProfiles,
    editConfig,
    ensureCliTool: cliTool.ensure,
    vault,
    security,
    meta,
    agents,
    prompts,
    cleanup,
    profiles: profileApi,
    tickets,
    vaultSso,
    tools,
    hotkey,
    savedHotkey: async () => (await settings.get()).hotkey,
    saveSettings: (update) => settings.save(update),
    autoUpdateOn: () => void updates.check(),
    promptBadgeChanged: () => void alertPrompts(),
    writeClipboard,
  });

  const backend: Backend = {
    async getState() {
      const [paths, parsed, c, status, keyNeeded, s, cliTool, m, legacyState, sec, importState, toolsState] = await Promise.all([
        awsPaths(),
        loadAwsProfiles(),
        detection.get(),
        vault.status(),
        vault.keyNeeded(),
        settings.get(),
        cliToolState(toolPath, opts.env, opts.platform),
        meta.read().catch(() => emptyMeta()),
        legacy.state(),
        security.get(),
        findImports(),
        tools.state(),
      ]);
      const kept = security.now().settings;
      const firefox = firefoxPath();
      const shown = (path: string | undefined) => (path ? tildeHome(path, opts.home) : null);
      return {
        mode: opts.mode,
        profiles: parsed.profiles,
        hiddenProfiles: parsed.hidden,
        ssoSessions: await sessionSummaries(parsed, tokens, now(), (s) => vaultSso.state(s)),
        legacySso: await legacySummaries(parsed, tokens, now()),
        vault: { status, keyNeeded, autoLockMinutes: kept.autoLockMinutes, locksAt: locksAt(status, kept.autoLockMinutes, unlockedAt), sessions: broker.sessions() },
        prompts: prompts.list(),
        cliTool,
        bookmarks: m.bookmarks,
        recents: m.recents,
        groups: m.groups,
        ungroupedCollapsed: m.ungroupedCollapsed,
        accounts: m.accounts,
        profileMeta: m.profiles,
        sessions: await tracker.list(parsed.profiles),
        settings: {
          clipboardLinks: s.clipboardLinks,
          firefoxPath: firefox,
          envShell: s.envShell,
          rowClick: s.rowClick,
          terminal: s.terminal,
          terminalCommand: kept.terminalCommand,
          terminals: terminalOptions(terminalCtx),
          hotkey: s.hotkey,
          hotkeySupported: hotkey.supported,
          hotkeyProblem: hotkey.problem(),
          autoUpdate: s.autoUpdate,
          promptSound: s.promptSound,
          promptBadge: s.promptBadge,
          consoleBrowser: s.consoleBrowser,
          guardHook: kept.guardHook,
          agentDefaultGrant: kept.agentDefaultGrant,
          awsConfigFile: s.awsConfigFile,
          awsCredentialsFile: s.awsCredentialsFile,
          awsCliSetting: kept.awsCli ?? shown("path" in c.status ? c.status.path : undefined),
          firefoxSetting: kept.firefox ?? shown(firefox),
          dataDir,
          dataDirCustom: Boolean(customDataDir),
          openAtLogin: loginItem ? await loginItem.isOn().catch(() => false) : undefined,
          fileDialog: Boolean(opts.chooseFile),
        },
        update: updates.state(),
        legacy: legacyState,
        ...importState,
        agents: { ...agents.state(sec), reviewDue: reviewDue(sec, now()) },
        tools: toolsState,
        cli: c.status,
        configFile: paths.configFile,
        credentialsFile: paths.credentialsFile,
        awsBackups: backupsToRemind(await findBackups([paths.configFile, paths.credentialsFile]), s.awsBackupsSnoozedUntil, now()),
        warnings: parsed.warnings,
      };
    },
    openConsole: (req) => consoleFor(req),
    startSession: ({ profile }) => startFor(profile),
    async signOutConsole({ profile }) {
      return signOutConsoleIn(profile, { profiles: (await loadAwsProfiles()).profiles, openUrl: opts.openUrl }, await consoleBrowser());
    },
    saveProfileDetails: meta.saveProfileDetails,
    setAccountName: meta.setAccountName,
    async lookupAccountName({ profile }) {
      const [parsed, c] = await Promise.all([loadAwsProfiles(), cliForWork()]);
      return lookupAccountName(profile, { cli: c, profiles: parsed.profiles, vaultCredentials: (p) => broker.sessionCredentials(p, "app") });
    },
    copyText: ({ text }) => copyText(text, writeClipboard),
    copyBlockedCommand: ({ id }) => copyBlockedCommand(agents.blockedCommand(id), writeClipboard),
    async copyAgentText({ text: what, guard }) {
      if (!isAgentText(what)) return { ok: false, code: "invalid", message: "Nothing to copy." };
      const tool = await cliTool.ensure();
      if (!tool.ok) return { ok: false, code: "unsupported", message: tool.message };
      return putOnClipboard(renderAgentText(what, guard), writeClipboard);
    },
    async agentText({ text: what, guard }) {
      return isAgentText(what) ? { ok: true, text: renderAgentText(what, guard) } : { ok: false, code: "invalid", message: "Unknown text." };
    },
    saveGroup: meta.saveGroup,
    moveGroup: meta.moveGroup,
    setCollapsed: meta.setCollapsed,
    async listSsoAccounts({ session }) {
      const r = await listAccountsForSession(session, {
        parsed: await loadAwsProfiles(),
        store: tokens,
        fetch: opts.fetch,
        now: now(),
        vaultToken: (s) => vaultSso.accessToken(s, { profile: s.name, requestedBy: "app", reason: `Listing the accounts of ${s.name}` }),
      });
      if (r.ok) await meta.fillAccountNames(r.accounts);
      return r;
    },
    moveSsoToVault: (req) => ssoActions.moveSsoToVault(req),
    moveSsoOutOfVault: (req) => ssoActions.moveSsoOutOfVault(req),
    setSsoWriteCache: (req) => ssoActions.setSsoWriteCache(req),
    ssoLogin(target) {
      // A second click while the browser is open joins the running login instead of starting another one.
      const key = loginKey(target);
      const running = logins.get(key);
      if (running) return running.result;
      const controller = new AbortController();
      const result = (async (): Promise<SsoLoginResult> => {
        const s = "session" in target ? (await loadAwsProfiles()).ssoSessions.find((x) => x.name === target.session) : undefined;
        if (s?.vault) {
          const r = await vaultSso.login(s, controller.signal);
          return r.ok ? r : loginFailure(r);
        }
        return runSsoLogin(await cliForWork(), target, controller.signal);
      })().finally(() => logins.delete(key));
      logins.set(key, { controller, result });
      return result;
    },
    async cancelSsoLogin(target) {
      logins.get(loginKey(target))?.controller.abort();
    },
    setAwsFiles,
    setTools,
    async chooseFile({ purpose, current: now }) {
      if (!opts.chooseFile) return { ok: false, code: "unsupported", message: "This build can't show a file dialog." };
      const start = now ? dirname(expandHome(now, opts.home)) : purpose === "aws-config" || purpose === "aws-credentials" ? join(opts.home, ".aws") : undefined;
      // A macOS app is a folder: let the dialog pick Firefox.app.
      const path = await opts.chooseFile({ startingFolder: start, folders: purpose === "firefox" && opts.platform === "darwin" });
      return { ok: true, path: path || null };
    },
    checkFirefox,
    async openLink({ link }) {
      if (!isHelpLink(link)) return { ok: false, code: "invalid", message: "Unknown link." };
      return (await opts.openUrl(HELP_LINKS[link])) ? { ok: true } : { ok: false, code: "failed", message: "Couldn't open the browser." };
    },
    async setOpenAtLogin({ on }) {
      if (!loginItem) return { ok: false, code: "unsupported", message: "Only the installed app can start at login." };
      try {
        await loginItem.set(on === true);
        return { ok: true };
      } catch (err) {
        return { ok: false, code: "write_failed", message: `Couldn't change ${loginItem.location} (${(err as NodeJS.ErrnoException).code ?? (err as Error).message}).` };
      }
    },
    async openDataFolder() {
      return (await opts.openPath?.(dataDir)) ? { ok: true } : { ok: false, code: "failed", message: `Couldn't open ${dataDir}.` };
    },
    async copyEnvVars(req) {
      const [parsed, c, s] = await Promise.all([loadAwsProfiles(), cliForWork(), settings.get()]);
      return copyEnvVars(
        { profile: req.profile, shell: req.shell ?? s.envShell },
        {
          cli: c,
          profiles: parsed.profiles,
          vaultCredentials: (p) => broker.sessionCredentials(p, "app"),
          onCredentials: fresh(parsed.profiles),
          writeClipboard,
        },
      );
    },
    async openTerminal(req) {
      const [parsed, c] = await Promise.all([loadAwsProfiles(), cliForWork()]);
      const r = await openTerminal(req, {
        cli: c,
        profiles: parsed.profiles,
        vaultCredentials: (p) => broker.sessionCredentials(p, "app"),
        onCredentials: fresh(parsed.profiles),
        tickets,
        async terminal() {
          const s = await settings.get();
          let command: string | null = null;
          if (s.terminal === "custom") {
            const known = await security.ensure({ wait: true, profile: req.profile, requestedBy: "app", reason: "Your terminal command" });
            if (!known.ok) return known;
            command = known.security.settings.terminalCommand;
          }
          const t = resolveTerminal(s.terminal, command, terminalCtx);
          if (!t.ok) return t;
          // Run by full path, so it works whatever the PATH.
          const tool = await cliTool.ensure();
          if (!tool.ok) return tool;
          return { ok: true, name: t.name, start: (ticket) => launchTerminal(t.build(innerCommand(tool.path, ticket, opts.platform)), t.name) };
        },
      });
      if (r.ok) await meta.recordTerminal(req.profile);
      return r;
    },
    checkForUpdates: () => updates.check(),
    installUpdate: () => updates.install(),
    async readClipboardLink() {
      if (!(await settings.get()).clipboardLinks || !opts.readClipboard) return {};
      try {
        return { url: consoleLinkFromText(opts.readClipboard()) };
      } catch {
        return {};
      }
    },
    saveBookmark: meta.saveBookmark,
    deleteBookmark: meta.deleteBookmark,
    async checkAccessKeys(keys) {
      return checkAccessKeys(await cliForWork(), keys);
    },
    answerMfa({ id, code }) {
      return prompts.answer(id, code);
    },
    ...securityApi,
    ...tools.api,
    async seenAgentRequests({ ids }) {
      agents.seen(ids);
    },
    async endAgentGrant({ profile, caller, chat }) {
      agents.endGrant(profile, caller, chat);
    },
    async cancelPrompt({ id }) {
      prompts.cancel(id);
    },
    async installCliTool() {
      const tool = await cliTool.ensure();
      if (!tool.ok) return { ok: false, code: "install_failed", message: tool.message };
      return { ok: true, cliTool: await cliToolState(toolPath, opts.env, opts.platform) };
    },
    ...profileApi,
    // Over the profile actions' own lock and reset.
    ...shared,
    unlockVault: ({ lockAfter, ...req }) => unlockAndSet((work) => vaultUse.use(work), () => profileApi.unlockVault(req), securityApi.setAutoLock, lockAfter),
    importLegacy: legacy.importLegacy,
    dismissLegacy: legacy.dismissLegacy,
    ...importApi,
    ...createCopyActions({
      paths: awsPaths,
      now,
      read: readAws,
      vaultUse,
      prompts,
      snooze: (until) => settings.save({ awsBackupsSnoozedUntil: until }),
    }),
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async ready() {
      await opts.onReady?.();
    },
    shell: {
      async startIpc() {
        // Checked first, so a second copy (another build, a copy in Downloads) doesn't point the command at itself.
        if (await isServing(files.socket)) throw new AlreadyRunningError();
        // Fixture mode always writes its own command (into the data dir); a real install is only refreshed.
        await cliTool.write(opts.mode !== "fixture").catch(() => false);
        await tools.start().catch(() => undefined);
        return startIpcServer({ socket: files.socket, tokenFile: files.ipcToken, platform: opts.platform, handle: handleIpc });
      },
      async showRunningCopy() {
        const r = await ipcRequest({ op: "show-window" }, { socket: files.socket, tokenFile: files.ipcToken, timeoutMs: 5000 });
        return r.ok;
      },
      handleIpc,
      checkAutoLock,
      async start() {
        hotkey.start((await settings.get()).hotkey);
        updates.start();
        await sweepExports();
        // The app may have moved since open at login was turned on: rewrite the entry.
        if (loginItem && (await loginItem.isOn().catch(() => false))) await loginItem.set(true).catch(() => undefined);
      },
      show(what) {
        notify(true, what);
      },
      dispose() {
        clearInterval(autoLockTimer);
        clearInterval(sweepTimer);
        vaultUse.stop();
        updates.dispose();
        prompts.cancelKind();
        tools.dispose();
      },
    },
  };
  return backend;
}
