// `mintkeep guard`: a hook that an agent runs before each tool call, with the call as JSON on stdin. It blocks calls
// that put AWS credentials in the transcript or go around MintKeep. Claude Code gets its own deny decision. Any other
// agent gets exit code 2 with the reason on stderr. It is a seatbelt against mistakes: an agent can always find another
// way. It lets through what it can't read, so a broken hook never stops the agent's work.

import { cleanAgentText, MAX_AGENT_SESSION, MAX_GUARD_LABEL, redactGuardText, type GuardKind } from "../shared/agents";

/** Shell options between `aws` and its service: `--profile x`, `--debug`, `--region=eu-west-1`. */
const AWS = String.raw`(?:^|[^\w.-])aws(?:\.exe)?(?:\s+--?[\w-]+(?:[= ](?!-)[^\s;|&]+)?)*\s+`;

const PRINTS_CREDENTIALS: RegExp[] = [
  new RegExp(AWS + String.raw`configure\s+export-credentials\b`, "i"),
  new RegExp(AWS + String.raw`configure\s+get\s+(?:\S*\.)?aws_(?:secret_access_key|session_token|security_token|access_key_id)\b`, "i"),
  new RegExp(AWS + String.raw`sts\s+(?:get-session-token|assume-role(?:-with-saml|-with-web-identity)?|get-federation-token|get-scoped-credentials)\b`, "i"),
  new RegExp(AWS + String.raw`sso\s+get-role-credentials\b`, "i"),
  new RegExp(AWS + String.raw`sso-oidc\s+create-token\b`, "i"),
  // Fine when piped straight into `docker login --password-stdin`.
  new RegExp(AWS + String.raw`ecr\s+get-login-password\b(?![^|;&\n]*\|)`, "i"),
];

/** For the AWS CLI and the CLI button's window. An agent must not run them. */
const MINTKEEP_SECRETS = /mintkeep(?:\.cmd)?["']?\s+(?:credential-process|env\s+--ticket|shell\s+--ticket)\b/i;

const SECRET_VARS = "AWS_SECRET_ACCESS_KEY|AWS_SESSION_TOKEN|AWS_SECURITY_TOKEN|AWS_CONTAINER_AUTHORIZATION_TOKEN|AWS_SHARED_CREDENTIALS_FILE";
const SECRET_VALUES = ["AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "AWS_SECURITY_TOKEN", "AWS_CONTAINER_AUTHORIZATION_TOKEN"];
const READS_SECRET: RegExp[] = [
  new RegExp(String.raw`\$\{?(?:${SECRET_VARS})\b`),
  new RegExp(String.raw`%(?:${SECRET_VARS})%|\$env:(?:${SECRET_VARS})\b`, "i"),
  /\bprintenv\s+AWS_/,
  /\bget_(?:frozen_)?credentials\s*\(/,
];
const DUMPS_ENV: RegExp[] = [
  // A bare env / printenv / export -p / set / declare -x prints every variable.
  /(?:^|[;&|`]\s*|(?<![\w.$\]])\(\s*|\$\(\s*)(?:env|printenv|export\s+-p|declare\s+-[a-zA-Z]*x[a-zA-Z]*|set|Get-ChildItem\s+env:|gci\s+env:|dir\s+env:)\s*(?:$|[|;&>)`])/im,
  /\bprocess\.env\b(?![.[\w])/,
  /\bos\.environ\b(?![.[\w])/,
];

/** The command loads variables first (`source .env`, `eval`, `--env-file`), so the agent's env doesn't tell. */
const LOADS_ENV = /(?:^|[;&|(]\s*)(?:source|\.|eval)\s|--env-file\b|\bdotenv\b/m;

export const envHasAwsSecrets = (env: Record<string, string | undefined>): boolean => SECRET_VALUES.some((k) => !!env[k]);

const VALUE = String.raw`(?:"([^"\n]*)"|'([^'\n]*)'|([^\s"';|&]+))`;
const AWS_PROFILE_FLAG = new RegExp(String.raw`(?:^|[^\w.-])aws(?:\.exe)?\s[^;|&\n]*?--profile(?:\s+|=)` + VALUE, "gi");
const AWS_PROFILE_VAR = new RegExp(String.raw`\bAWS_(?:DEFAULT_)?PROFILE\s*=\s*` + VALUE, "g");

/** A profile the command names (`--profile x`, `--profile=x`, `AWS_PROFILE=x`, `$env:AWS_PROFILE = "x"`) that isn't a companion. */
function realProfile(command: string): string | undefined {
  // Continued lines (sh `\`, PowerShell backtick) are one command; a `mintkeep request` reason or chat title is prose,
  // not a command.
  const text = command.replace(/[\\`]\r?\n/g, " ").replace(/--(?:reason|session-name)(?:\s+|=)(?:"(?:\\.|[^"\\])*"|'[^']*')/g, "");
  const named = [...text.matchAll(AWS_PROFILE_FLAG), ...text.matchAll(AWS_PROFILE_VAR)].map((m) => m[1] ?? m[2] ?? m[3] ?? "");
  return named.find((n) => n !== "" && !n.endsWith(".agent") && !n.startsWith("$"));
}

function awsPath(text: string): boolean {
  return /(?:^|[^\w.-])\.aws(?=$|[\\/"'\s*:]|`)/.test(text);
}

export const GUARD_REASONS: Record<GuardKind, string> = {
  path: "MintKeep guard: the files in ~/.aws (the config, the credentials, the token caches) are off limits. Use `mintkeep profiles --json` to see the profiles and `aws --profile <name>` to use one.",
  print: "MintKeep guard: this command prints AWS credentials or tokens, which would end up in the transcript. Use `aws --profile <name> …` instead; the AWS CLI gets the credentials itself (run `mintkeep request` first if the profile isn't usable).",
  env: "MintKeep guard: this would print AWS secrets from the environment. Use `aws --profile <name> …` instead of handling credentials.",
  profile:
    "MintKeep guard: the user lets agents have scoped credentials only. Run `mintkeep request --profile <name> --policy …` (only the actions and resources the task needs), then use the profile it gives you (`--profile <name>.agent`).",
};

export interface GuardOptions {
  scopedOnly?: boolean;
  /** Unset counts as yes. */
  envHasSecrets?: boolean;
}

const strings = (...v: unknown[]) => v.filter((x): x is string => typeof x === "string");

function commandKind(command: string, o: GuardOptions): GuardKind | undefined {
  if (awsPath(command)) return "path";
  if (PRINTS_CREDENTIALS.some((re) => re.test(command)) || MINTKEEP_SECRETS.test(command)) return "print";
  if (READS_SECRET.some((re) => re.test(command))) return "env";
  if ((o.envHasSecrets !== false || LOADS_ENV.test(command)) && DUMPS_ENV.some((re) => re.test(command))) return "env";
  if (o.scopedOnly && realProfile(command)) return "profile";
  return undefined;
}

export interface GuardBlock {
  kind: GuardKind;
  reason: string;
  /** As the agent sent it. Redacted before it leaves the command (runGuard). */
  what: string;
  tool?: string;
  claudeCode: boolean;
}

const block = (kind: GuardKind, what: string, tool: string | undefined, claudeCode: boolean): GuardBlock => ({ kind, reason: GUARD_REASONS[kind], what, claudeCode, ...(tool ? { tool } : {}) });

const CLAUDE_TOOLS = new Set(["Bash", "PowerShell", "Read", "Grep", "Glob", "Edit", "Write", "NotebookEdit", "MultiEdit", "WebFetch", "WebSearch", "Task", "TodoWrite"]);

function isClaudeCode(input: Record<string, unknown>): boolean {
  const event = input.hook_event_name;
  return (event === undefined || event === "PreToolUse") && typeof input.tool_name === "string" && CLAUDE_TOOLS.has(input.tool_name) && Boolean(input.tool_input) && typeof input.tool_input === "object";
}

function claudeBlock(tool: string, args: Record<string, unknown>, o: GuardOptions): GuardBlock | undefined {
  if (tool === "Bash" || tool === "PowerShell") {
    const command = strings(args.command).join("\n");
    const kind = commandKind(command, o);
    return kind && block(kind, command, tool, true);
  }
  const paths = strings(args.file_path, args.notebook_path, args.path, tool === "Glob" || tool === "Grep" ? args.glob : undefined, tool === "Glob" ? args.pattern : undefined);
  const hit = paths.find(awsPath);
  return hit === undefined ? undefined : block("path", hit, tool, true);
}

/** Key names other agents use, at any depth. Copilot sends args as a JSON string. */
const COMMAND_KEYS = new Set(["command", "command_line", "commandLine", "cmd", "script"]);
const PATH_KEYS = new Set(["file_path", "filePath", "absolute_path", "absolutePath", "notebook_path", "path", "paths", "dir_path", "directory", "glob", "file", "target_file"]);

function collect(v: unknown, out: { commands: string[]; paths: string[] }, depth = 0): void {
  if (depth > 6 || !v || typeof v !== "object") return;
  for (const [k, x] of Object.entries(v)) {
    const list = typeof x === "string" ? [x] : Array.isArray(x) && x.every((y) => typeof y === "string") ? (x as string[]) : undefined;
    if (list && COMMAND_KEYS.has(k)) out.commands.push(list.join(" "));
    else if (list && PATH_KEYS.has(k)) out.paths.push(...list);
    else if (typeof x === "string" && /^\s*\{/.test(x)) {
      try {
        collect(JSON.parse(x), out, depth + 1);
      } catch {
        // Not JSON: an ordinary text.
      }
    } else collect(x, out, depth + 1);
  }
}

function anyAgentBlock(input: Record<string, unknown>, o: GuardOptions): GuardBlock | undefined {
  const found = { commands: [] as string[], paths: [] as string[] };
  collect(input, found);
  const tool = strings(input.tool_name, input.toolName, input.tool)[0];
  for (const c of found.commands) {
    const kind = commandKind(c, o);
    if (kind) return block(kind, c, tool, false);
  }
  const hit = found.paths.find(awsPath);
  return hit === undefined ? undefined : block("path", hit, tool, false);
}

export function guardCheck(input: unknown, opts: GuardOptions = {}): GuardBlock | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  const o = input as Record<string, unknown>;
  if (isClaudeCode(o)) return claudeBlock(o.tool_name as string, o.tool_input as Record<string, unknown>, opts);
  return anyAgentBlock(o, opts);
}

export const guardReason = (input: unknown, opts: GuardOptions = {}): string | undefined => guardCheck(input, opts)?.reason;

export interface GuardResult {
  out: string;
  err: string;
  code: number;
  report?: GuardReport;
}

/** No raw command, only the redacted one. */
export interface GuardReport {
  kind: GuardKind;
  tool?: string;
  what?: string;
  folder?: string;
  /** `session_id`, or Cursor's `conversation_id`. */
  agentSession?: string;
  claudeCode: boolean;
}

function report(b: GuardBlock, input: Record<string, unknown>): GuardReport {
  const cwd = strings(input.cwd, input.workspace_root, input.workspaceRoot)[0];
  const folder = cleanAgentText(cwd?.replace(/[\\/]+$/, "").split(/[\\/]/).pop(), MAX_GUARD_LABEL);
  const tool = cleanAgentText(b.tool, MAX_GUARD_LABEL);
  const what = redactGuardText(b.what);
  const agentSession = cleanAgentText(strings(input.session_id, input.conversation_id)[0], MAX_AGENT_SESSION);
  return { kind: b.kind, claudeCode: b.claudeCode, ...(tool ? { tool } : {}), ...(what ? { what } : {}), ...(folder ? { folder } : {}), ...(agentSession ? { agentSession } : {}) };
}

/**
 * Claude Code: its deny decision on stdout, exit 0. Any other agent: exit 2, the reason on stderr, and a deny decision
 * in the shapes some agents read on stdout. Allowed, or input it can't read: nothing, exit 0.
 */
export function runGuard(stdin: string, opts: GuardOptions = {}): GuardResult {
  const allow = { out: "", err: "", code: 0 };
  let input: unknown;
  try {
    input = JSON.parse(stdin);
  } catch {
    return allow;
  }
  const b = guardCheck(input, opts);
  if (!b) return allow;
  const { reason } = b;
  const r = report(b, input as Record<string, unknown>);
  if (b.claudeCode) {
    return { out: JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } }) + "\n", err: "", code: 0, report: r };
  }
  return { out: JSON.stringify({ decision: "deny", permission: "deny", reason, agent_message: reason, user_message: reason }) + "\n", err: reason + "\n", code: 2, report: r };
}
