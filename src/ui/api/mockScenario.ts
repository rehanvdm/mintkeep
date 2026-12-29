// The mock Api's scenario, set by URL query knobs in `bun run dev:ui` and Playwright:
//   ?scenario=empty|no-cli|cli-v1|warnings|load-error   ?delay=ms (default 120)
//   ?sso=signed-out      every SSO session starts signed out (default: signed in for 8 hours)
//   ?sso=vault           the acme session is in the vault, signed in (default: the AWS CLI signs it in)
//   ?login=pending|fail  `ssoLogin` waits until cancelled / fails (default: succeeds after a moment)
//   ?portal=fail         listing accounts fails
//   ?vault=none|unlocked|key-needed  no vault yet / already unlocked / locked, and the OS vault doesn't have the vault
//                        key (default: the fixture vault, locked; password "1234", vault key in vault-contents.json)
//   ?autolock=15         auto-lock setting at start
//   ?bookmarks=none      no bookmarks (default: tests/fixtures/meta.json)
//   ?firefox=missing     Firefox isn't installed (default: Firefox containers, checked)
//   ?firefox=unchecked   Firefox is there, the container add-on not checked yet; no-addon: and the check fails
//   ?clipboard=<url>     text on the clipboard at start (window.__mkMock.clipboard can change it later)
//   ?shell=fish|powershell|cmd   "Copy env vars" format (default bash / zsh); copies land in window.__mkMock.copied
//   ?terminal=fail       the CLI button's terminal doesn't start; windows it opened land in window.__mkMock.terminals
//   ?hotkey=on|taken     a global hotkey is set (default: off) / it is set, and registering any hotkey fails (another app has it)
//   ?legacy=1            the old CloudGlance app left encrypted profiles (old password "old-fixture-pw") and bookmarks
//   ?update=available|ready|error|none   auto-update: a newer version gets downloaded on check / is already
//                        downloaded / checking fails / updates unsupported (default: up to date)
//   ?groups=none         no groups, account names, notes or colours (the fixture has groups Acme + Personal)
//   ?account=deny        looking up an account name is denied (default: the fixture's name, "shared-services")
//   ?sessions=1          prod-admin and staging-dev start with live CLI-cached credentials (52 min, 6 min left);
//                        otherwise every session starts stopped
//   ?scoped=off          agents may get a profile's own credentials, a policy is optional (default on)
//   ?scope=denied        scoping fails: the role has no sts:GetScopedCredentials
//   ?tools=none          the CLI tools are not set up yet (default: set up, with a GitHub and a Doppler login)
//   ?tools=failed|downloading|new|refused|unsupported   the download fails / is halfway / set up without a login or a
//                        command / GitHub no longer accepts the login / this computer can't run them
//   ?backups=1           dated copies of both AWS files from today exist (the daily reminder shows); copies land in
//                        window.__mkMock.backups
//   ?plainrole=1         dev-admin is still a plain role on its vault profile, as in the fixture (default: moved to the
//                        vault, MintKeep assumes it)
import { isEnvShell, type EnvShell } from "../../shared/envVars";
import { isRowClick, type RowClick } from "../../shared/settings";

export type Scenario = "default" | "empty" | "no-cli" | "cli-v1" | "warnings" | "load-error";

export interface MockOptions {
  scenario?: Scenario;
  delayMs?: number;
  ssoSignedOut?: boolean;
  ssoInVault?: boolean;
  login?: "ok" | "pending" | "fail";
  portalFails?: boolean;
  vault?: "none" | "locked" | "unlocked" | "key-needed";
  autoLockMinutes?: number | null;
  noBookmarks?: boolean;
  firefox?: "missing" | "unchecked" | "no-addon";
  clipboard?: string;
  envShell?: EnvShell;
  /** `?rowclick=terminal|console|bookmarks`: what a row click does. */
  rowClick?: RowClick;
  terminalFails?: boolean;
  hotkey?: "on" | "taken";
  update?: "up-to-date" | "available" | "ready" | "error" | "none";
  legacy?: boolean;
  /** `?imports=1`: aws-vault, Granted and Leapp have profiles to import. */
  imports?: boolean;
  noGroups?: boolean;
  sessions?: boolean;
  customDataDir?: boolean;
  /** "unsupported" = a dev build. */
  startup?: "on" | "off" | "unsupported";
  dialogCancels?: boolean;
  accountDenied?: boolean;
  /** On unless "off". */
  scopedOnly?: "on" | "off";
  scopeDenied?: boolean;
  plainRole?: boolean;
  backups?: boolean;
  /** `?remembered=due`: one remembered approval for Claude Code, 40 days old, so the review banner shows. */
  rememberedDue?: boolean;
  tools?: (typeof TOOLS)[number];
}

const TOOLS = ["on", "none", "failed", "downloading", "new", "refused", "unsupported"] as const;
const SCENARIOS: Scenario[] = ["default", "empty", "no-cli", "cli-v1", "warnings", "load-error"];

export function scenarioFromUrl(search: string): MockOptions {
  const q = new URLSearchParams(search);
  const s = q.get("scenario") as Scenario | null;
  const login = q.get("login");
  const vault = q.get("vault");
  const shell = q.get("shell");
  return {
    scenario: s && SCENARIOS.includes(s) ? s : "default",
    delayMs: q.has("delay") ? Number(q.get("delay")) : 120,
    // vault-signed-out: in the vault without a sign-in.
    ssoSignedOut: q.get("sso") === "signed-out" || q.get("sso") === "vault-signed-out",
    ssoInVault: q.get("sso") === "vault" || q.get("sso") === "vault-signed-out",
    login: login === "pending" || login === "fail" ? login : "ok",
    portalFails: q.get("portal") === "fail",
    vault: vault === "none" || vault === "unlocked" || vault === "key-needed" ? vault : "locked",
    // `autolock=never` = null. Without it: after each use, except a vault opened by the URL stays open.
    autoLockMinutes: q.get("autolock") === "never" ? null : q.has("autolock") ? Number(q.get("autolock")) : vault === "unlocked" ? null : 0,
    noBookmarks: q.get("bookmarks") === "none",
    firefox: (["missing", "unchecked", "no-addon"] as const).find((f) => f === q.get("firefox")),
    clipboard: q.get("clipboard") ?? "",
    envShell: isEnvShell(shell) ? shell : "posix",
    rowClick: isRowClick(q.get("rowclick")) ? (q.get("rowclick") as RowClick) : undefined,
    terminalFails: q.get("terminal") === "fail",
    hotkey: (["on", "taken"] as const).find((h) => h === q.get("hotkey")),
    update: (["available", "ready", "error", "none"] as const).find((u) => u === q.get("update")) ?? "up-to-date",
    legacy: q.get("legacy") === "1",
    imports: q.get("imports") === "1",
    customDataDir: q.get("datadir") === "custom",
    startup: (["on", "unsupported"] as const).find((v) => v === q.get("startup")) ?? "off",
    dialogCancels: q.get("dialog") === "cancel",
    accountDenied: q.get("account") === "deny",
    noGroups: q.get("groups") === "none",
    sessions: q.get("sessions") === "1",
    scopedOnly: q.get("scoped") === "off" ? "off" : "on",
    scopeDenied: q.get("scope") === "denied",
    plainRole: q.get("plainrole") === "1",
    backups: q.get("backups") === "1",
    rememberedDue: q.get("remembered") === "due",
    tools: TOOLS.find((t) => t === q.get("tools")),
  };
}
