// Fixture-backed mock Api for `bun run dev:ui`, Playwright and component tests.
// Runs the real core code (parser, config edits, console flow, portal client) on the fixture files, with a fake
// CLI, a fake federation endpoint, a fake access portal and an in-memory config file + SSO token cache.
// URL query knobs: see mockScenario.ts. In the page:
// window.__mkMock.requestCredentials("dev-user") plays a `credential_process` call from a terminal; its result
// lands in window.__mkMock.cliResults. requestCredentials("dev-user", "Claude Code") plays it from an agent;
// requestCredentials("prod-admin", "Claude Code", true) plays its companion `X.agent` (scoped).
// window.__mkMock.requestAgentAccess("prod-admin", "reason", "Claude Code", policy?, agentSession?, sessionName?) plays `mintkeep request`
// (with a policy if given); its result ("ready", "reused" or the error code) lands in window.__mkMock.agentResults.
// window.__mkMock.guardBlocked({ kind: "print", caller: "Claude Code", tool: "Bash", what: "…" }) plays a guard block.
// window.__mkMock.runTool({ tool: "gh", args: ["pr", "create"], caller: "Claude Code", kind: "change" }) plays a CLI tool: see mockTools.ts.
// Settings → Agents' copied texts (setup prompts, skill, MCP config, …) land in window.__mkMock.copied.
import configFixture from "../../../tests/fixtures/aws-config?raw";
import credentialsFixture from "../../../tests/fixtures/aws-credentials?raw";
import portalFixture from "../../../tests/fixtures/sso-portal.json";
import vaultFixture from "../../../tests/fixtures/vault-contents.json";
import metaFixture from "../../../tests/fixtures/meta.json?raw";
import legacyConfig from "../../../tests/fixtures/legacy/aws-config?raw";
import legacyPersonal from "../../../tests/fixtures/legacy/cloudglance/local/personal.json?raw";
import legacyTeam from "../../../tests/fixtures/legacy/cloudglance/managed/acme-team/team.json?raw";
import agentsMd from "../../agent/AGENTS.md?raw";
import skillMd from "../../agent/SKILL.md?raw";
import { agentTextFor } from "../../agent/texts";
import { type AgentText } from "../../shared/agents";
import { SCOPED_DENIED_MESSAGE } from "../../shared/agentPolicy";
import type { Api, ChangeEvent } from "../../shared/api";
import { locksAt } from "../../shared/vault";
import type { AppState, CliStatus, CliToolState, SettingsState, SsoLoginResult } from "../../shared/types";
import { consoleLinkFromText } from "../../shared/consoleUrl";
import { loginKey } from "../../shared/sso";
import { createAgents } from "../../core/agents";
import { planCompanion } from "../../core/agents/companion";
import { parseProfiles } from "../../core/awsConfig/profiles";
import { openConsoleIn, signOutConsoleIn, startSession } from "../../core/console";
import { lookupAccountName } from "../../core/console/accountName";
import { copyEnvVars } from "../../core/console/envVars";
import { copyBlockedCommand, copyText } from "../../core/copyText";
import { createTicketStore, openTerminal } from "../../core/terminal/open";
import { terminalCommandProblem, terminalLabel, TERMINAL_PLACEHOLDER } from "../../shared/terminal";
import { createHotkey } from "../../core/hotkey";
import { createUpdates, type UpdaterPort } from "../../core/updates";
import { parseLegacyBookmarks } from "../../core/legacy";
import { createLegacyActions } from "../../core/legacy/actions";
import { createMetaActions, createMetaStore, emptyMeta, profileColours, serializeMeta } from "../../core/meta";
import { createProfileActions } from "../../core/profileActions";
import { createProfileCleanup, createSharedApi } from "../../core/sharedApi";
import { createExports, credentialsHook } from "../../core/exports";
import { createSessionTracker, memoryCliCache } from "../../core/sessions/activity";
import { createCredentialBroker } from "../../core/sessions/broker";
import { createPrompts } from "../../core/sessions/prompts";
import { fixtureOidcFetch, fixturePortalFetch, type PortalFixture } from "../../core/sso/fixturePortal";
import { isOidcUrl } from "../../core/sso/oidc";
import { createSsoVaultActions } from "../../core/sso/vaultActions";
import { planMoveSsoSession } from "../../core/sso/vaultMove";
import { createVaultSso, loginFailure } from "../../core/sso/vaultSso";
import type { FetchLike } from "../../core/http";
import type { ConfigEdit } from "../../core/awsConfig/write";
import { legacySsoGroups, legacySummaries, listAccountsForSession, sessionSummaries, type CachedToken, type TokenKey, type TokenStore } from "../../core/sso/sessions";
import { checkAccessKeys } from "../../core/sts";
import { createMemoryVault } from "../../core/vault/memoryVault";
import { createSecurity, createSecurityApi, exportRefusal, unlockAndSet } from "../../core/agents/security";
import { DEFAULT_PROTECTED, DEFAULT_SECURITY, reviewDue, type AgentSecurity } from "../../shared/agentSecurity";
import { createVaultUse } from "../../core/vault/use";

import { createMockCli } from "./mockCli";
import { createMockCopies } from "./mockCopies";
import { createMockImports, importsConfig } from "./mockImports";
import type { MockLog } from "./mockLog";
import { MOCK_CHOSEN, MOCK_CONFIG_FILE, MOCK_CREDENTIALS_FILE, MOCK_DATA_DIR, MOCK_FOUND, MOCK_TERMINALS, MOCK_TEST_DATA_DIR, MOCK_TOOL, mockAwsFileProblem, mockToolProblem, roleInVault } from "./mockMachine";
import { createMockBrowser } from "./mockBrowser";
import { createMockTools } from "./mockTools";
import type { MockOptions } from "./mockScenario";


const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function createMockApi(opts: MockOptions = {}): Api {
  const scenario = opts.scenario ?? "default";
  const delay = opts.delayMs ?? 0;
  const log: MockLog = {
    opened: [],
    calls: [],
    configText:
      (scenario === "empty" ? "" : opts.plainRole ? configFixture : roleInVault(configFixture)) +
      (opts.legacy ? "\n" + legacyConfig : "") +
      (opts.imports ? importsConfig : ""),
    credentialsText: scenario === "empty" ? "" : credentialsFixture,
    backups: {},
    requestCredentials: (profile, caller, scoped) => {
      void (async () => {
        if (scoped) {
          const r = await agents.scopedCredentials(profile, caller);
          return log.cliResults.push(r.ok ? "ok" : r.code);
        }
        const allowed = caller ? await agents.gate(profile, caller) : ({ ok: true } as const);
        const r = allowed.ok ? await broker.sessionCredentials(profile, "cli") : allowed;
        log.cliResults.push(r.ok ? "ok" : r.code);
      })();
    },
    requestAgentAccess: (profile, reason, caller = "Claude Code", policy, agentSession, sessionName, wait) => {
      const scope = policy === undefined ? {} : { policy: typeof policy === "string" ? policy : JSON.stringify(policy) };
      const chat = { ...(agentSession ? { agentSession } : {}), ...(sessionName ? { sessionName } : {}), ...(wait === false ? { wait } : {}) };
      void agents.request(profile, { reason, caller, ...scope, ...chat }).then((r) => log.agentResults.push(r.ok ? (r.reused ? "reused" : "ready") : r.code));
    },
    guardBlocked: (block) => agents.recordBlock(block),
    agentResults: [],
    cliResults: [],
    runTool: () => undefined,
    toolResults: [],
    clipboard: opts.clipboard ?? "",
    metaText:
      opts.noBookmarks || scenario === "empty"
        ? serializeMeta(emptyMeta())
        : opts.noGroups
          ? serializeMeta({ ...JSON.parse(metaFixture), groups: [], accounts: {}, profiles: {} })
          : metaFixture,
    copied: [],
    terminals: [],
    installs: 0,
    focusWindow: () => listeners.forEach((l) => l({ attention: false, focused: true })),
  };
  if (typeof window !== "undefined") window.__mkMock = log;
  const settings: Omit<SettingsState, "firefoxPath" | "hotkeySupported" | "hotkeyProblem" | keyof ReturnType<typeof keptSettings>> = {
    clipboardLinks: true,
    envShell: opts.envShell ?? "posix",
    rowClick: opts.rowClick ?? "none",
    terminal: "auto",
    terminals: MOCK_TERMINALS,
    hotkey: opts.hotkey ? "CommandOrControl+Shift+Space" : null,
    autoUpdate: true,
    promptSound: true,
    promptBadge: true,
    consoleBrowser: opts.firefox ? "ask" : "firefox",
    awsConfigFile: MOCK_CONFIG_FILE,
    awsCredentialsFile: MOCK_CREDENTIALS_FILE,
    dataDir: opts.customDataDir ? MOCK_TEST_DATA_DIR : MOCK_DATA_DIR,
    dataDirCustom: opts.customDataDir ?? false,
    openAtLogin: opts.startup === "unsupported" ? undefined : opts.startup === "on",
    fileDialog: true,
  };
  // Every path is a file in memory. Switching files swaps the texts above.
  const awsFiles = new Map<string, string>();
  const awsPaths = () => ({
    configFile: settings.awsConfigFile ?? MOCK_CONFIG_FILE,
    credentialsFile: settings.awsCredentialsFile ?? MOCK_CREDENTIALS_FILE,
  });
  const { firefoxPath, browser, checkFirefox, openLink } = createMockBrowser({
    firefox: opts.firefox,
    ownFirefox: () => security.now().settings.firefox,
    settings: () => settings,
    log,
    delayMs: delay,
    colours: async () => profileColours(await meta.read()),
  });
  const keptSettings = () => {
    const { guardHook, agentDefaultGrant, terminalCommand, awsCli } = security.now().settings;
    return { guardHook, agentDefaultGrant, terminalCommand, awsCliSetting: awsCli ?? foundCli, firefoxSetting: firefoxPath() ?? null };
  };
  const cliStatus = (): CliStatus => {
    const own = security.now().settings.awsCli;
    return own && cli.status.status !== "missing" && own !== foundCli ? { status: "ok", version: "2.31.0", path: own } : cli.status;
  };
  // "taken": another app holds every shortcut (turning it off still works).
  const hotkey = createHotkey((accelerator) => accelerator === null || opts.hotkey !== "taken");
  hotkey.start(settings.hotkey);

  const hasVault = opts.vault !== "none" && scenario !== "empty";
  // The fixture vault's agent settings and app settings, known from the start; ?scoped=off saved with
  // "Scoped credentials only" off.
  const securitySeed: AgentSecurity = {
    ...DEFAULT_SECURITY,
    scopedOnly: opts.scopedOnly !== "off",
    settings: { ...DEFAULT_PROTECTED, autoLockMinutes: opts.autoLockMinutes === undefined ? 0 : opts.autoLockMinutes },
    remembered: opts.rememberedDue
      ? [{ id: "m-old", profile: "prod-admin", caller: "Claude Code", policy: '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":"s3:ListBucket","Resource":"arn:aws:s3:::logs"}]}', at: new Date(Date.now() - 40 * 24 * 3600_000).toISOString() }]
      : [],
  };
  // The real broker and prompts run on top, as in the app.
  const vault = hasVault ? createMemoryVault({ ...vaultFixture, agents: securitySeed }, opts.vault !== "key-needed") : createMemoryVault();
  if (opts.vault === "unlocked") void vault.unlock(vaultFixture.password);
  let unlockedAt = Date.now();
  let cliTool: CliToolState = { installed: false, path: MOCK_TOOL, onPath: true };
  const listeners = new Set<(e: ChangeEvent) => void>();
  const notify = (attention: boolean) => listeners.forEach((l) => l({ attention }));
  const prompts = createPrompts({ onChange: notify });
  const vaultUse = createVaultUse({ vault, lockAfter: () => security.now().settings.autoLockMinutes, onUnlock: () => security.opened(), onLock: () => notify(false) });
  const security = createSecurity({
    vault: vaultUse.vault,
    prompts,
    use: (work) => vaultUse.use(work),
    now: Date.now,
    onChange: () => notify(false),
    ...(hasVault ? { initial: securitySeed } : {}),
  });

  const tools = createMockTools({ scenario: opts.tools ?? (scenario === "empty" ? "none" : "on"), log, delay, prompts, vaultUse, security, notify: () => notify(false), needsLogin: (service) => listeners.forEach((l) => l({ attention: true, show: `connect:${service}` })) });

  const tokens = new Map<string, CachedToken>();
  const tokenKey = (k: TokenKey) => ("session" in k ? `session:${k.session}` : `url:${k.startUrl}`);
  const signIn = (k: TokenKey) => tokens.set(tokenKey(k), { accessToken: "mock-sso-token", expiresAt: new Date(Date.now() + 8 * 3600_000).toISOString() });
  if (!opts.ssoSignedOut) {
    const p = parseProfiles(log.configText, "");
    for (const s of p.ssoSessions) signIn({ session: s.name });
    for (const g of legacySsoGroups(p)) signIn({ startUrl: g.startUrl });
  }
  const store: TokenStore = { read: async (k) => tokens.get(tokenKey(k)) };
  /** "expired" fixture profiles work again after a sign-in. */
  const freshLogins = new Set<string>();
  const logins = new Map<string, () => void>();

  const parsed = () => parseProfiles(log.configText, log.credentialsText);

  const cliCache = memoryCliCache();
  const minutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
  if (opts.sessions) {
    cliCache.set("prod-admin", minutes(52));
    cliCache.set("staging-dev", minutes(6));
  }

  const cli = createMockCli({
    scenario,
    accountDenied: opts.accountDenied,
    wait: () => sleep(delay),
    parsed,
    cache: cliCache,
    signedIn: (startUrl) => tokens.has(tokenKey({ startUrl })),
    freshLogin: (session) => freshLogins.has(session),
    credentials: (profile) => broker.sessionCredentials(profile, "cli"),
  });
  const foundCli = "path" in cli.status ? cli.status.path : null;

  const portal = fixturePortalFetch(portalFixture as PortalFixture);
  // Approves the browser sign-in at once.
  const oidc = fixtureOidcFetch();
  const ssoFetch: FetchLike = (url, init) => (isOidcUrl(url) ? oidc(url, init) : portal(url, init));
  const vaultSso = createVaultSso({
    vault: vaultUse.vault,
    prompts,
    fetch: ssoFetch,
    now: Date.now,
    openUrl: (url) => (log.opened.push(url), true),
    vaultUse,
    sleep: async () => void (await sleep(delay)),
  });
  if (opts.ssoInVault) {
    const p = parsed();
    const acme = p.ssoSessions.find((s) => s.name === "acme")!;
    void vaultSso.adopt(acme, { token: tokens.get(tokenKey({ session: acme.name })) });
    log.configText = planMoveSsoSession(log.configText, p, acme.name, "mintkeep").text;
  }

  const broker = createCredentialBroker({
    vault: vaultUse.vault,
    prompts,
    getCli: async () => cli,
    profileConfig: async (name) => {
      const p = parsed().profiles.find((x) => x.name === name);
      return p && { ...p, role: parsed().appRoles[name] };
    },
    now: Date.now,
    onSession: () => notify(false),
    vaultUse,
    ssoCredentials: (...a) => ssoActions.ssoCredentials(...a),
  });

  const meta = createMetaActions({
    store: createMetaStore({
      read: async () => log.metaText,
      write: async (text) => {
        await sleep(delay);
        log.metaText = text;
      },
    }),
    profiles: async () => parsed().profiles,
  });

  const tickets = createTicketStore();
  const tracker = createSessionTracker({
    cache: cliCache,
    vaultSessions: () => broker.activeSessions(),
    forgetVault: (p) => broker.forget(p),
    now: Date.now,
  });
  const exporter = createExports({
    files: {
      read: async () => ({ configText: log.configText, credentialsText: log.credentialsText }),
      async update(file, edit) {
        if (file === "config") log.configText = edit(log.configText);
        else log.credentialsText = edit(log.credentialsText);
      },
    },
    // `meta` is set up further down.
    meta: { read: () => meta.read(), setExportAs: (req) => meta.setExportAs(req) },
    refusal: (profile, name) => exportRefusal(security, profile, name),
    now: Date.now,
  });
  const fresh = () => credentialsHook(tracker, exporter, parsed().profiles);
  async function editConfig<R>(plan: (text: string, parsed: ReturnType<typeof parseProfiles>) => ConfigEdit<R>): Promise<R> {
    await sleep(delay);
    const { text, result } = plan(log.configText, parsed());
    log.configText = text;
    return result;
  }
  const ensureCliTool = async () => {
    cliTool = { ...cliTool, installed: true };
    return { ok: true as const, path: MOCK_TOOL };
  };

  const cleanup = createProfileCleanup({ endGrants: (p) => agents.endProfileGrants(p), security, tracker, meta, exporter });

  const { importLegacyKeys, importKeysWith, ...profileActions } = createProfileActions({
    files: {
      read: async () => ({ configText: log.configText, credentialsText: log.credentialsText }),
      async write(_before, after) {
        await sleep(delay);
        log.configText = after.config;
        log.credentialsText = after.credentials;
        return undefined;
      },
    },
    vault: vaultUse.vault,
    prompts,
    broker,
    getCli: async () => cli,
    ensureCliTool,
    touch: () => (unlockedAt = Date.now()),
    notify: () => notify(false),
    afterRename: cleanup.afterRename,
    afterDelete: cleanup.afterDelete,
    stopSession: cleanup.stopSession,
    vaultUse,
  });
  const ssoActions = createSsoVaultActions({
    vault,
    prompts,
    vaultUse,
    sso: vaultSso,
    fetch: ssoFetch,
    read: async () => ({ configText: log.configText, credentialsText: log.credentialsText }),
    edit: editConfig,
    ensureCliTool,
    forget: (p) => broker.forget(p),
    takeCliSignIn: async (s) => {
      const t = tokens.get(tokenKey({ session: s.name }));
      return t ? { token: { accessToken: t.accessToken, expiresAt: t.expiresAt } } : {};
    },
    removeCliCache: async (session, profiles) => {
      tokens.delete(tokenKey({ session }));
      for (const p of profiles) await cliCache.remove(p);
    },
    removeCacheCopy: async () => undefined,
    notify: () => notify(false),
  });

  const NEW_VERSION = "0.2.0";
  const updatePort: UpdaterPort = {
    currentVersion: "0.1.0",
    supported: opts.update !== "none",
    check: async () => {
      await sleep(delay * 4);
      return opts.update === "error" ? { ok: false, message: "The update server didn't answer (HTTP 503)." } : { ok: true, available: opts.update !== "up-to-date", version: NEW_VERSION };
    },
    download: async () => {
      await sleep(delay * 6);
      return { ok: true };
    },
    apply: async () => {
      log.installs++;
    },
  };
  const updates = createUpdates({ port: updatePort, now: Date.now, enabled: async () => settings.autoUpdate, onChange: () => notify(false) });
  if (opts.update === "ready") void updates.check();

  let legacyDone = false;
  let legacyHidden = false;
  const copies = createMockCopies({ log, paths: awsPaths, vaultUse, prompts });
  if (opts.backups) copies.copy();
  const legacy = createLegacyActions({
    configText: async () => log.configText,
    bookmarks: async () => (opts.legacy ? parseLegacyBookmarks([legacyPersonal, legacyTeam]) : []),
    done: async () => legacyDone,
    markDone: async () => {
      legacyDone = true;
    },
    hidden: async () => legacyHidden,
    hide: async () => {
      legacyHidden = true;
    },
    importKeys: importLegacyKeys,
    importBookmarks: (items) => meta.importBookmarks(items),
  });

  const imports = createMockImports({
    on: Boolean(opts.imports),
    log,
    importKeys: importKeysWith,
    moveSso: (session) => ssoActions.moveSsoToVault({ session, deleteCliCache: false }),
    hold: vaultUse.use,
  });

  async function state(): Promise<AppState> {
    const p = parsed();
    const m = await meta.read();
    const sec = await security.get();
    const status = await vault.status();
    return {
      mode: "mock",
      profiles: p.profiles,
      hiddenProfiles: p.hidden,
      ssoSessions: await sessionSummaries(p, store, Date.now(), (s) => vaultSso.state(s)),
      legacySso: await legacySummaries(p, store, Date.now()),
      vault: { status, keyNeeded: await vault.keyNeeded(), autoLockMinutes: security.now().settings.autoLockMinutes, locksAt: locksAt(status, security.now().settings.autoLockMinutes, unlockedAt), sessions: broker.sessions() },
      prompts: prompts.list(),
      cliTool,
      bookmarks: m.bookmarks,
      recents: m.recents,
      groups: m.groups,
      ungroupedCollapsed: m.ungroupedCollapsed,
      accounts: m.accounts,
      profileMeta: m.profiles,
      sessions: await tracker.list(p.profiles),
      settings: { ...settings, ...keptSettings(), firefoxPath: firefoxPath(), hotkeySupported: hotkey.supported, hotkeyProblem: hotkey.problem() },
      update: updates.state(),
      legacy: await legacy.state(),
      ...(await imports.state()),
      agents: { ...agents.state(sec), reviewDue: reviewDue(sec, Date.now()) },
      tools: tools.state(),
      cli: cliStatus(),
      ...awsPaths(),
      awsBackups: copies.reminded(),
      warnings:
        scenario === "warnings"
          ? ['AWS config line 12: Can\'t read this line', 'Profile "prod-admin" is in the AWS config more than once']
          : p.warnings,
    };
  }

  const securityApi = createSecurityApi({
    security,
    agents: { requests: () => agents.requests(), seen: (ids) => agents.seen(ids), clearGrants: () => agents.clearGrants(), endWholeGrants: () => agents.endWholeGrants() },
    prompts,
    tools,
    read: async () => ({ profiles: parsed().profiles, meta: await meta.read() }),
    setExportAs: (req) => exporter.setExportAs(req),
    autoLockChanged: () => {
      unlockedAt = Date.now();
      vaultUse.settingChanged();
    },
  });

  const agents = createAgents({
    async snapshot() {
      const p = parsed();
      return {
        profiles: p.profiles,
        meta: await meta.read(),
        security: await security.get(),
        sessions: await tracker.list(p.profiles),
        ssoSessions: await sessionSummaries(p, store, Date.now(), (s) => vaultSso.state(s)),
        legacySso: await legacySummaries(p, store, Date.now()),
        vault: await vault.status(),
      };
    },
    prompts,
    startSession: (profile) => api.startSession({ profile }),
    openConsole: (req) => api.openConsole(req),
    ssoLogin: (target) => api.ssoLogin(target),
    now: Date.now,
    onChange: () => notify(false),
    security,
    waiting: (profile, caller) => log.calls.push(`notify:${caller}:${profile}`),
    // ?scope=denied plays a role without sts:GetScopedCredentials.
    async scopeCredentials(_profile, s) {
      if (opts.scopeDenied) {
        return { ok: false, code: "access_denied", message: SCOPED_DENIED_MESSAGE };
      }
      const expiration = new Date(Date.now() + s.seconds * 1000).toISOString();
      return { ok: true, credentials: { Version: 1, AccessKeyId: "ASIAMOCKSCOPED000001", SecretAccessKey: "mock-scoped-secret", SessionToken: "mock-scoped-token", Expiration: expiration } };
    },
    scopedCliProblem: async () => undefined,
    async ensureCompanion(profile) {
      const plan = planCompanion(log.configText, parsed(), profile, MOCK_TOOL);
      if (plan.ok && plan.config !== undefined) log.configText = plan.config;
      return plan.ok ? { ok: true, name: plan.name } : plan;
    },
  });
  const agentText = (text: AgentText, guard?: boolean) => agentTextFor(text, { cli: MOCK_TOOL, platform: "darwin", skillMd, agentsMd, guard: guard !== false });

  const shared = createSharedApi({
    loadProfiles: async () => parsed(),
    editConfig,
    ensureCliTool,
    vault,
    security,
    meta,
    agents,
    prompts,
    cleanup,
    profiles: profileActions,
    tickets,
    vaultSso,
    tools,
    hotkey,
    savedHotkey: async () => settings.hotkey,
    saveSettings: async (update) => {
      Object.assign(settings, update);
      return { ok: true };
    },
    autoUpdateOn: () => void updates.check(),
    writeClipboard: (t) => (log.copied.push(t), true),
  });

  const api: Api = {
    async getState() {
      log.calls.push("getState");
      await sleep(delay);
      if (scenario === "load-error") throw new Error("Couldn't read the AWS config file (EACCES)");
      await exporter.sweep();
      return state();
    },
    async openConsole(req) {
      log.calls.push(`openConsole:${req.profile}`);
      await sleep(delay * 3);
      return openConsoleIn(
        req,
        {
          cli,
          profiles: parsed().profiles,
          fetch: async () => ({ ok: true, status: 200, json: async () => ({ SigninToken: "mock-token" }) }),
          openUrl: (url) => (log.opened.push(url), true),
          vaultCredentials: (p) => broker.federationCredentials(p),
          onCredentials: fresh(),
        },
        await browser(),
        meta.recordVisit,
      );
    },
    async startSession({ profile }) {
      log.calls.push(`startSession:${profile}`);
      await sleep(delay * 2);
      return startSession(profile, { cli, profiles: parsed().profiles, vaultCredentials: (p) => broker.sessionCredentials(p, "app"), onCredentials: fresh() });
    },
    async stopSession(req) {
      log.calls.push(`stopSession:${req.profile}`);
      return shared.stopSession(req);
    },
    async signOutConsole({ profile }) {
      log.calls.push(`signOutConsole:${profile}`);
      return signOutConsoleIn(profile, { profiles: parsed().profiles, openUrl: (url) => (log.opened.push(url), true) }, await browser());
    },
    async saveProfileDetails(req) {
      log.calls.push(`saveProfileDetails:${req.profile}`);
      return meta.saveProfileDetails(req);
    },
    async setAccountName(req) {
      log.calls.push(`setAccountName:${req.accountId}:${req.name}`);
      await sleep(delay);
      return meta.setAccountName(req);
    },
    async lookupAccountName(req) {
      log.calls.push(`lookupAccountName:${req.profile}`);
      await sleep(delay * 3);
      return lookupAccountName(req.profile, { cli, profiles: parsed().profiles, vaultCredentials: (p) => broker.sessionCredentials(p, "app") });
    },
    async duplicateProfile(req) {
      log.calls.push(`duplicateProfile:${req.from}:${req.name}`);
      await sleep(delay);
      return profileActions.duplicateProfile(req);
    },
    async copyBlockedCommand({ id }) {
      log.calls.push(`copyBlockedCommand:${id}`);
      return copyBlockedCommand(agents.blockedCommand(id), (t) => (log.copied.push(t), true));
    },
    async copyText({ text }) {
      log.calls.push(`copyText:${text}`);
      return copyText(text, (t) => (log.copied.push(t), true));
    },
    async setExportAs(req) {
      log.calls.push(`setExportAs:${req.profile}`);
      await sleep(delay);
      return securityApi.setExportAs(req);
    },
    async saveGroup(req) {
      log.calls.push(`saveGroup:${req.name}`);
      return meta.saveGroup(req);
    },
    async deleteGroup(req) {
      log.calls.push(`deleteGroup:${req.id}`);
      return shared.deleteGroup(req);
    },
    async moveGroup(req) {
      log.calls.push(`moveGroup:${req.id}:${req.by}`);
      return meta.moveGroup(req);
    },
    async changeAgentSecurity(req) {
      log.calls.push(`changeAgentSecurity:${JSON.stringify(req.change)}`);
      return securityApi.changeAgentSecurity(req);
    },
    async rememberRequest(req) {
      log.calls.push(`rememberRequest:${req.id}`);
      return securityApi.rememberRequest(req);
    },
    async reviewedRemembered() {
      log.calls.push("reviewedRemembered");
      return securityApi.reviewedRemembered();
    },
    async copyAgentText({ text, guard }) {
      log.calls.push(`copyAgentText:${text}${guard === false ? ":no-guard" : ""}`);
      log.copied.push(agentText(text, guard));
      return { ok: true };
    },
    async agentText({ text, guard }) {
      return { ok: true, text: agentText(text, guard) };
    },
    async setCollapsed(req) {
      log.calls.push(`setCollapsed:${JSON.stringify(req)}`);
      return meta.setCollapsed(req);
    },
    async saveBookmark(req) {
      log.calls.push(`saveBookmark:${req.name}`);
      return meta.saveBookmark(req);
    },
    async deleteBookmark(req) {
      log.calls.push(`deleteBookmark:${req.id}`);
      return meta.deleteBookmark(req);
    },
    async setAwsFiles(req) {
      log.calls.push(`setAwsFiles:${JSON.stringify(req)}`);
      const next = { configFile: req.configFile.trim(), credentialsFile: req.credentialsFile.trim() };
      for (const field of ["configFile", "credentialsFile"] as const) {
        const problem = next[field] ? mockAwsFileProblem(next[field]) : "Choose a file.";
        if (problem) return { ok: false, code: "invalid", field, message: problem };
      }
      const before = awsPaths();
      awsFiles.set(before.configFile, log.configText);
      awsFiles.set(before.credentialsFile, log.credentialsText);
      settings.awsConfigFile = next.configFile;
      settings.awsCredentialsFile = next.credentialsFile;
      const after = awsPaths();
      log.configText = awsFiles.get(after.configFile) ?? "";
      log.credentialsText = awsFiles.get(after.credentialsFile) ?? "";
      return { ok: true };
    },
    async setTools(req) {
      log.calls.push(`setTools:${JSON.stringify(req)}`);
      await sleep(delay);
      const awsCli = req.awsCli?.trim();
      const firefox = req.firefox?.trim();
      const problem = mockToolProblem(awsCli, firefox);
      if (problem) return { ok: false, code: "invalid", ...problem };
      const r = await security.change({ kind: "settings", set: { ...(awsCli && { awsCli }), ...(firefox && { firefox }) } });
      if (r.ok && firefox && settings.consoleBrowser !== "default") settings.consoleBrowser = "ask";
      return r;
    },
    async chooseFile({ purpose }) {
      log.calls.push(`chooseFile:${purpose}`);
      return { ok: true, path: opts.dialogCancels ? null : MOCK_CHOSEN[purpose] };
    },
    checkFirefox,
    openLink,
    async setOpenAtLogin({ on }) {
      log.calls.push(`setOpenAtLogin:${on}`);
      if (settings.openAtLogin === undefined) return { ok: false, code: "unsupported", message: "Only the installed app can start at login." };
      settings.openAtLogin = on;
      return { ok: true };
    },
    async openDataFolder() {
      log.calls.push("openDataFolder");
      log.opened.push(`folder:${settings.dataDir}`);
      return { ok: true };
    },
    async saveSettings(req) {
      log.calls.push(`saveSettings:${JSON.stringify(req)}`);
      return shared.saveSettings(req);
    },
    async copyEnvVars(req) {
      log.calls.push(`copyEnvVars:${req.profile}`);
      await sleep(delay * 2);
      return copyEnvVars(
        { profile: req.profile, shell: req.shell ?? settings.envShell },
        {
          cli,
          profiles: parsed().profiles,
          vaultCredentials: (p) => broker.sessionCredentials(p, "app"),
          onCredentials: fresh(),
          writeClipboard: (text) => (log.copied.push(text), true),
        },
      );
    },
    async openTerminal(req) {
      log.calls.push(`openTerminal:${req.profile}`);
      await sleep(delay * 2);
      const r = await openTerminal(req, {
        cli,
        profiles: parsed().profiles,
        vaultCredentials: (p) => broker.sessionCredentials(p, "app"),
        onCredentials: fresh(),
        tickets,
        async terminal() {
          const choice = settings.terminal;
          const own = security.now().settings.terminalCommand;
          if (choice === "custom" && terminalCommandProblem(own)) return { ok: false, message: "Enter the command that opens your terminal. (Settings → Terminal)" };
          if (choice !== "auto" && choice !== "custom" && !MOCK_FOUND.includes(choice)) {
            return { ok: false, message: `${terminalLabel(choice)} wasn't found. Choose another terminal in Settings.` };
          }
          const name = choice === "auto" ? "Terminal" : choice === "custom" ? "your terminal" : terminalLabel(choice);
          cliTool = { ...cliTool, installed: true };
          return {
            ok: true,
            name,
            async start(ticket) {
              if (opts.terminalFails) return { ok: false, message: `Couldn't open ${name} (ENOENT).` };
              const inner = `${MOCK_TOOL} shell --ticket ${ticket}`;
              const command = choice === "custom" ? own!.split(TERMINAL_PLACEHOLDER).join(inner) : inner;
              // The window swaps its ticket for the env vars, as `mintkeep shell` would.
              const grant = tickets.take(ticket);
              log.terminals.push({ terminal: name, command, profile: grant?.profile, region: grant?.region, expiresAt: grant?.creds.expiration });
              return { ok: true };
            },
          };
        },
      });
      if (r.ok) await meta.recordTerminal(req.profile);
      return r;
    },
    async importLegacy(req) {
      log.calls.push("importLegacy");
      await sleep(delay * 3);
      return legacy.importLegacy(req);
    },
    async dismissLegacy() {
      log.calls.push("dismissLegacy");
      return legacy.dismissLegacy();
    },
    ...copies.api,
    ...tools.api,
    async previewImport(req) {
      log.calls.push(`previewImport:${req.source}`);
      await sleep(delay);
      return imports.previewImport(req);
    },
    async runImport(req) {
      log.calls.push(`runImport:${req.source}`);
      await sleep(delay);
      const r = await imports.runImport(req);
      notify(false);
      return r;
    },
    async dismissImport(req) {
      log.calls.push(`dismissImport:${req.source}`);
      await imports.dismissImport(req);
      notify(false);
    },
    async checkForUpdates() {
      log.calls.push("checkForUpdates");
      return updates.check();
    },
    async installUpdate() {
      log.calls.push("installUpdate");
      return updates.install();
    },
    async readClipboardLink() {
      log.calls.push("readClipboardLink");
      return settings.clipboardLinks ? { url: consoleLinkFromText(log.clipboard) } : {};
    },
    async saveSsoSession(req) {
      log.calls.push(`saveSsoSession:${req.name}`);
      return shared.saveSsoSession(req);
    },
    async upgradeSso(req) {
      log.calls.push(`upgradeSso:${req.session}`);
      return shared.upgradeSso(req);
    },
    async createSsoProfiles(req) {
      log.calls.push(`createSsoProfiles:${req.profiles.map((p) => p.name).join(",")}`);
      return shared.createSsoProfiles(req);
    },
    async listSsoAccounts({ session }) {
      log.calls.push(`listSsoAccounts:${session}`);
      await sleep(delay * 4);
      const fetch = opts.portalFails ? async () => ({ ok: false, status: 500, json: async () => ({}) }) : portal;
      const r = await listAccountsForSession(session, {
        parsed: parsed(),
        store,
        fetch,
        now: Date.now(),
        portal: { retryDelayMs: 0 },
        vaultToken: (s) => vaultSso.accessToken(s, { profile: s.name, requestedBy: "app", reason: `Listing the accounts of ${s.name}` }),
      });
      if (r.ok) await meta.fillAccountNames(r.accounts);
      return r;
    },
    async ssoLogin(target) {
      const key = loginKey(target);
      log.calls.push(`ssoLogin:${key}`);
      const inVault = "session" in target ? parsed().ssoSessions.find((s) => s.name === target.session && s.vault) : undefined;
      if (inVault) {
        const controller = new AbortController();
        logins.set(key, () => controller.abort());
        // login=pending: the browser sign-in never finishes, until Cancel.
        if (opts.login === "pending") {
          await new Promise((resolve) => controller.signal.addEventListener("abort", resolve));
          logins.delete(key);
          return { ok: false, code: "cancelled", message: "Sign-in cancelled." };
        }
        const r = await vaultSso.login(inVault, controller.signal);
        logins.delete(key);
        if (r.ok) freshLogins.add(inVault.name);
        return r.ok ? r : loginFailure(r);
      }
      if (!cli.cli) return { ok: false, code: "cli_missing", message: "SSO sign-in needs the AWS CLI v2, which wasn't found." };
      const outcome = await new Promise<SsoLoginResult>((resolve) => {
        logins.set(key, () => resolve({ ok: false, code: "cancelled", message: "Sign-in cancelled." }));
        if (opts.login === "pending") return;
        setTimeout(
          () =>
            resolve(
              opts.login === "fail"
                ? { ok: false, code: "login_failed", message: "SSO sign-in failed: Error: authorization request was denied by the user" }
                : { ok: true },
            ),
          delay * 4,
        );
      });
      logins.delete(key);
      if (outcome.ok) {
        const name = "session" in target ? target.session : target.profile;
        const profile = "session" in target ? undefined : parsed().profiles.find((p) => p.name === name);
        const session = "session" in target ? name : profile?.ssoSession;
        if (session) signIn({ session });
        else if (profile?.ssoStartUrl) signIn({ startUrl: profile.ssoStartUrl });
        freshLogins.add(session ?? name);
      }
      return outcome;
    },
    async moveSsoToVault(req) {
      log.calls.push(`moveSsoToVault:${req.session}:${req.deleteCliCache}`);
      return ssoActions.moveSsoToVault(req);
    },
    async moveSsoOutOfVault(req) {
      log.calls.push(`moveSsoOutOfVault:${req.session}`);
      return ssoActions.moveSsoOutOfVault(req);
    },
    async setSsoWriteCache(req) {
      log.calls.push(`setSsoWriteCache:${req.session}:${req.on}`);
      return ssoActions.setSsoWriteCache(req);
    },
    async cancelSsoLogin(target) {
      log.calls.push(`cancelSsoLogin:${loginKey(target)}`);
      logins.get(loginKey(target))?.();
    },
    async createVault(req) {
      log.calls.push("createVault");
      await sleep(delay * 2);
      return profileActions.createVault(req);
    },
    async unlockVault({ lockAfter, ...req }) {
      log.calls.push("unlockVault");
      await sleep(delay * 2);
      return unlockAndSet((work) => vaultUse.use(work), () => profileActions.unlockVault(req), securityApi.setAutoLock, lockAfter);
    },
    async showVaultKey(req) {
      log.calls.push("showVaultKey");
      await sleep(delay * 2);
      return profileActions.showVaultKey(req);
    },
    async showAccessKeys(req) {
      log.calls.push("showAccessKeys");
      await sleep(delay * 2);
      return profileActions.showAccessKeys(req);
    },
    async replaceAccessKeys(req) {
      log.calls.push(`replaceAccessKeys:${req.profile}`);
      await sleep(delay * 2);
      return profileActions.replaceAccessKeys(req);
    },
    async resetVault() {
      log.calls.push("resetVault");
      return shared.resetVault();
    },
    async lockVault() {
      log.calls.push("lockVault");
      return shared.lockVault();
    },
    async setAutoLock({ minutes }) {
      log.calls.push(`setAutoLock:${minutes}`);
      return securityApi.setAutoLock({ minutes });
    },
    async checkAccessKeys(keys) {
      log.calls.push("checkAccessKeys");
      return checkAccessKeys(cli, keys);
    },
    async saveAccessKeys(req) {
      log.calls.push(`saveAccessKeys:${req.name}`);
      return profileActions.saveAccessKeys(req);
    },
    async createRoleProfile(req) {
      log.calls.push(`createRoleProfile:${req.name}`);
      return shared.createRoleProfile(req);
    },
    async answerMfa({ id, code }) {
      log.calls.push("answerMfa");
      await sleep(delay * 2);
      return prompts.answer(id, code);
    },
    async answerAgentPrompt(req) {
      log.calls.push(`answerAgentPrompt:${req.grant}${req.remember ? ":remember" : ""}`);
      return securityApi.answerAgentPrompt(req);
    },
    async copyAgentPolicy(req) {
      log.calls.push(`copyAgentPolicy:${req.id}`);
      return shared.copyAgentPolicy(req);
    },
    async seenAgentRequests({ ids }) {
      log.calls.push(`seenAgentRequests:${ids.length}`);
      agents.seen(ids);
    },
    async endAgentGrant({ profile, caller, chat }) {
      log.calls.push(`endAgentGrant:${profile}:${caller}${chat ? `:${chat}` : ""}`);
      agents.endGrant(profile, caller, chat);
    },
    async cancelPrompt({ id }) {
      log.calls.push(`cancelPrompt:${id}`);
      prompts.cancel(id);
    },
    async installCliTool() {
      log.calls.push("installCliTool");
      cliTool = { ...cliTool, installed: true };
      return { ok: true, cliTool };
    },
    async changeVaultPassword(req) {
      log.calls.push("changeVaultPassword");
      await sleep(delay * 2);
      return profileActions.changeVaultPassword(req);
    },
    async changeVaultKey(req) {
      log.calls.push("changeVaultKey");
      await sleep(delay * 2);
      return profileActions.changeVaultKey(req);
    },
    async importAccessKeys(req) {
      log.calls.push(`importAccessKeys:${req.profile}`);
      return profileActions.importAccessKeys(req);
    },
    async deleteProfile(req) {
      log.calls.push(`deleteProfile:${req.name}`);
      return profileActions.deleteProfile(req);
    },
    async renameProfile(req) {
      log.calls.push(`renameProfile:${req.from}>${req.to}`);
      return profileActions.renameProfile(req);
    },
    async updateProfile(req) {
      log.calls.push(`updateProfile:${req.profile}`);
      return profileActions.updateProfile(req);
    },
    async profileSettings(req) {
      return profileActions.profileSettings(req);
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async ready() {
      log.calls.push("ready");
    },
  };
  return api;
}
