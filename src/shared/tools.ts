// The CLI tools that MintKeep runs in its own small VM: `gh-mk`, `git-mk` and so on. Pure and browser-safe.
// Why: docs/architectural-design-records/0006-cli-tools-run-in-a-vm.md
import { redactGuardText } from "./agents";
import type { HelpLink } from "./links";
import type { Result } from "./types";

/** One login each. A rule is for a service, because the login is what it protects. */
export const SERVICE_IDS = ["github", "doppler", "depot"] as const;
export type ServiceId = (typeof SERVICE_IDS)[number];
export const TOOL_IDS = ["gh", "git", "doppler", "depot"] as const;
export type ToolId = (typeof TOOL_IDS)[number];

export const toolCommand = (id: ToolId) => `${id}-mk`;

export interface ServiceInfo {
  id: ServiceId;
  name: string;
  tools: ToolId[];
  /** What the commands are for, in the UI. */
  about: string;
  tokenName: string;
  tokenHint: string;
  /** What the token needs, for the login dialog. */
  tokenHelp: string;
  tokenLink: HelpLink;
  /** The CLI on this computer that can have a login already. */
  native: { command: ToolId; logout: string };
  /** A command that only reads, to try it. */
  example: string;
}

export const SERVICES: Record<ServiceId, ServiceInfo> = {
  github: {
    id: "github",
    name: "GitHub",
    tools: ["gh", "git"],
    about: "Pull requests, issues, releases, clone and push",
    tokenName: "Personal access token",
    tokenHint: "ghp_… or github_pat_…",
    tokenHelp: "The link opens GitHub with the scopes that gh needs: repo, read:org, workflow and gist.",
    tokenLink: "github-token",
    native: { command: "gh", logout: "gh auth logout --hostname github.com" },
    example: "gh-mk pr list",
  },
  doppler: {
    id: "doppler",
    name: "Doppler",
    tools: ["doppler"],
    about: "Read secrets, and run programs with them",
    tokenName: "Doppler token",
    tokenHint: "dp.pt.… or dp.ct.…",
    tokenHelp: "A personal token can do what you can do. A service token can read one config only.",
    tokenLink: "doppler-token",
    // `doppler logout` also revokes the token at Doppler, and MintKeep now uses that one.
    native: { command: "doppler", logout: "doppler configure unset token --scope /" },
    example: "doppler-mk projects",
  },
  depot: {
    id: "depot",
    name: "Depot",
    tools: ["depot"],
    about: "Build container images on Depot",
    tokenName: "Depot token",
    tokenHint: "depot_…",
    tokenHelp: "Create a user token in your account settings, or use an organization token.",
    tokenLink: "depot-token",
    native: { command: "depot", logout: "depot logout" },
    example: "depot-mk projects list",
  },
};

export const serviceOf = (tool: ToolId): ServiceId => SERVICE_IDS.find((s) => SERVICES[s].tools.includes(tool))!;
export const isServiceId = (v: unknown): v is ServiceId => SERVICE_IDS.includes(v as ServiceId);
export const isToolId = (v: unknown): v is ToolId => TOOL_IDS.includes(v as ToolId);

export const MAX_TOKEN = 4096;
export function tokenProblem(token: string): string | undefined {
  if (!token) return "Paste the token";
  if (token.length > MAX_TOKEN) return "That is too long for a token";
  // It goes into an HTTP header.
  if (!/^[\x21-\x7e]+$/.test(token)) return "A token has no spaces or special characters";
  return undefined;
}

const list = (words: string[]) => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);

/** For the user's AGENTS.md or CLAUDE.md. */
export function agentToolsText(services: readonly ServiceId[]): string {
  const tools = services.flatMap((s) => SERVICES[s].tools);
  return `Use ${list(tools.map((t) => `\`${toolCommand(t)}\``))} in place of ${list(tools.map((t) => `\`${t}\``))}, with the same arguments. MintKeep runs them with my login and can ask me first. If MintKeep refuses a command, tell me, and do not try it another way.`;
}

/** `changes`: read without a question, ask before a change (for Doppler also before a secret is read). */
export const TOOL_RULES = ["allow", "changes", "ask", "deny"] as const;
export type ToolRule = (typeof TOOL_RULES)[number];
export const isToolRule = (v: unknown): v is ToolRule => TOOL_RULES.includes(v as ToolRule);

/** `you`: a command without a sign of an agent, from a terminal or a script. */
export const TOOL_CALLERS = ["agents", "you"] as const;
export type ToolCaller = (typeof TOOL_CALLERS)[number];
export type ServiceRules = Record<ToolCaller, ToolRule>;
export const DEFAULT_TOOL_RULES: ServiceRules = { agents: "changes", you: "allow" };

export function toolRuleOptions(service: ServiceId): { value: ToolRule; label: string }[] {
  return [
    { value: "allow", label: "Allow" },
    { value: "changes", label: service === "doppler" ? "Ask for secrets and changes" : "Ask for changes" },
    { value: "ask", label: "Ask every time" },
    { value: "deny", label: "Deny" },
  ];
}

/** The vault keeps it. Missing = the default. */
export type ToolRulesByService = Partial<Record<ServiceId, Partial<ServiceRules>>>;

export function readToolRules(v: unknown): ToolRulesByService {
  if (!v || typeof v !== "object") return {};
  const out: ToolRulesByService = {};
  for (const id of SERVICE_IDS) {
    const r = (v as Record<string, unknown>)[id];
    if (!r || typeof r !== "object") continue;
    const kept = Object.fromEntries(TOOL_CALLERS.flatMap((c) => (isToolRule((r as Record<string, unknown>)[c]) ? [[c, (r as Record<string, ToolRule>)[c]]] : [])));
    if (Object.keys(kept).length) out[id] = kept;
  }
  return out;
}

export const toolRule = (rules: ToolRulesByService | undefined, service: ServiceId, caller: ToolCaller): ToolRule => rules?.[service]?.[caller] ?? DEFAULT_TOOL_RULES[caller];

/** Why MintKeep asks. `run`: before the command starts. The others: a request that the running command makes. */
export type ToolAskKind = "run" | "change" | "secret";

/** What a "tool" prompt shows. */
export interface ToolAsk {
  /** The command that waits. */
  run: string;
  service: ServiceId;
  tool: ToolId;
  kind: ToolAskKind;
  /** The command, with secrets taken out. */
  command: string;
  folder: string;
  /** The request that waits, e.g. "POST /repos/acme/demo/pulls". Absent for `run`. */
  what?: string;
}

/** `once`: until this command ends. `hour`: every command of this caller for this service, for an hour. */
export const TOOL_GRANTS = ["once", "hour"] as const;
export type ToolGrant = (typeof TOOL_GRANTS)[number];
export const isToolGrant = (v: unknown): v is ToolGrant => TOOL_GRANTS.includes(v as ToolGrant);
export const TOOL_GRANT_MS = 3600_000;

export interface LiveToolGrant {
  id: string;
  service: ServiceId;
  /** Absent = the user's own commands. */
  caller?: string;
  /** Set when each chat gets its own. */
  chat?: string;
  until: string;
}

export interface ToolRequestEntry {
  /** e.g. "GET /repos/acme/demo" or "connect db.example.com:5432". */
  what: string;
  host: string;
  status?: number;
  /** `asked`: the user said yes to it. */
  decision: "passed" | "asked" | "refused";
}

export type ToolRunState = "waiting" | "running" | "done" | "refused";

export interface ToolRun {
  id: string;
  at: string;
  tool: ToolId;
  command: string;
  folder: string;
  caller?: string;
  agentSession?: string;
  state: ToolRunState;
  code?: number;
  ms?: number;
  /** Why it was refused. */
  why?: string;
  /** The user said yes, for this command or through a live grant. */
  approved?: "asked" | "grant";
  requests: ToolRequestEntry[];
  /** How many more there were. */
  moreRequests?: number;
  /** Programs that the CLI started on this computer, e.g. "npm start". */
  started: string[];
}

export const MAX_TOOL_RUNS = 200;
export const MAX_RUN_REQUESTS = 50;

export interface ServiceLogin {
  /** e.g. "octocat". */
  who?: string;
  /** ISO 8601. */
  at: string;
  /** The service did not accept it the last time. */
  refused?: true;
}

export type ConnectToolResult = Result<"bad_token" | "offline" | "not_found" | "no_vault" | "locked" | "write_failed", { who?: string }>;

export interface ToolsState {
  /** Why this computer can't run them. */
  unsupported?: string;
  /** `total` in bytes. `done` while it downloads. */
  setup: { status: "none" | "downloading" | "ready" | "failed"; total: number; done?: number; message?: string };
  vm: "off" | "starting" | "on";
  /** The services with a login in the vault. */
  logins: Partial<Record<ServiceId, ServiceLogin>>;
  /** The CLI on this computer still has a login of its own, so programs can go around MintKeep. */
  nativeLogins: ServiceId[];
  grants: LiveToolGrant[];
  /** Newest first. */
  runs: ToolRun[];
}

export const NO_TOOLS: ToolsState = { setup: { status: "none", total: 0 }, vm: "off", logins: {}, nativeLogins: [], grants: [], runs: [] };

/** Flags and words after which the next argument is a secret, or free text that can have one. */
const SECRET_FLAG = /^--?(?:[\w-]*(?:token|password|secret|passphrase|api-key)|body)$/i;
const TOKENS = /\b(?:gh[pousr]_|github_pat_|dp\.[a-z]+\.|depot_[a-z]*_?|sk_live_|AKIA|ASIA|npm_|glpat-|xox[abp]-)[\w.-]{8,}/g;

/** The command for the log and the prompt. Best effort: a secret can have any form. */
export function shownCommand(tool: ToolId, args: string[]): string {
  // `doppler secrets set KEY=value`, `gh secret set NAME --body value`
  const setsSecrets = args.includes("secret") || args.includes("secrets") || args.includes("variable");
  const shown = args.map((a, i) => {
    const before = args[i - 1];
    if (before !== undefined && (SECRET_FLAG.test(before) || (setsSecrets && before === "-b")) && !a.startsWith("-")) return "…";
    const kv = /^(--?)?([\w.-]+)=(.+)$/s.exec(a);
    if (kv && (SECRET_FLAG.test(`--${kv[2]}`) || (setsSecrets && !kv[1]))) return `${kv[1] ?? ""}${kv[2]}=…`;
    const clean = a.replace(TOKENS, "…");
    return /^[\w@%+=:,./…~^-]+$/.test(clean) ? clean : `'${clean.replace(/'/g, `'\\''`)}'`;
  });
  return redactGuardText([toolCommand(tool), ...shown].join(" ")) ?? toolCommand(tool);
}
