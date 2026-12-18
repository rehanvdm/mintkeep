// Is the `mintkeep` command running under a coding agent, and which one? Agents mark the commands they
// run with env vars. This is a label for the prompt and the rules, not a security boundary: an agent can drop or
// fake it. Browser-safe.
import { cleanAgentText, MAX_AGENT_CALLER, MAX_AGENT_SESSION } from "../../shared/agents";

type EnvLike = Record<string, string | undefined>;

const isOne = (v: string | undefined) => v === "1";
const isSet = (v: string | undefined) => Boolean(v);

/**
 * First match wins. `sessions`: the vars that hold the chat ID, which also mark the agent. Names from
 * https://github.com/aidansteele/aws-creds (cli/detect.go).
 */
const MARKERS: { name: string; vars: string[]; marks: (value: string | undefined) => boolean; sessions?: string[] }[] = [
  {
    name: "Claude Code",
    vars: ["CLAUDECODE"],
    marks: isOne,
    sessions: ["CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_REMOTE_SESSION_ID", "CLAUDE_CODE_BRIDGE_SESSION_ID"],
  },
  { name: "Codex", vars: ["CODEX_SANDBOX"], marks: isSet, sessions: ["CODEX_THREAD_ID"] },
  { name: "Amp", vars: [], marks: isSet, sessions: ["AMP_CURRENT_THREAD_ID", "AMP_THREAD_ID", "AMP_SESSION_ID"] },
  { name: "Goose", vars: [], marks: isSet, sessions: ["GOOSE_SESSION_ID"] },
  { name: "Gemini CLI", vars: ["GEMINI_CLI"], marks: isOne },
  { name: "Cursor", vars: ["CURSOR_AGENT"], marks: isOne },
];

const allVars = (m: (typeof MARKERS)[number]) => [...m.vars, ...(m.sessions ?? [])];
const marked = (env: EnvLike) => MARKERS.find((m) => m.vars.some((v) => m.marks(env[v])) || m.sessions?.some((v) => isSet(env[v])));

const OWN_MARKER = "MINTKEEP_AGENT";

export const UNKNOWN_AGENT = "An agent";

export function agentCaller(env: EnvLike): string | undefined {
  const own = cleanAgentText(env[OWN_MARKER], MAX_AGENT_CALLER);
  if (own) return own;
  return marked(env)?.name;
}

/** Not for an agent named by MINTKEEP_AGENT. */
export function agentSession(env: EnvLike): string | undefined {
  if (cleanAgentText(env[OWN_MARKER], MAX_AGENT_CALLER)) return undefined;
  const v = marked(env)?.sessions?.map((name) => env[name]).find(isSet);
  return cleanAgentText(v, MAX_AGENT_SESSION);
}

/**
 * For the app that the command starts: its AWS CLI calls and terminals are the user's and must not count as the
 * agent's.
 */
export function withoutAgentMarkers<E extends EnvLike>(env: E): E {
  const copy = { ...env };
  for (const v of [OWN_MARKER, ...MARKERS.flatMap(allVars)]) delete copy[v];
  return copy;
}

/** Lower case, first match wins. */
const CLIENTS: [RegExp, string][] = [
  [/claude[-_ ]?code/, "Claude Code"],
  [/claude/, "Claude"],
  [/cursor/, "Cursor"],
  [/codex/, "Codex"],
  [/gemini/, "Gemini CLI"],
  [/copilot|vscode|visual studio code/, "GitHub Copilot"],
  [/windsurf/, "Windsurf"],
  [/zed/, "Zed"],
];

export function agentFromClient(info: unknown): string | undefined {
  if (!info || typeof info !== "object") return undefined;
  const { name, title } = info as { name?: unknown; title?: unknown };
  const text = [title, name].filter((x): x is string => typeof x === "string").join(" ").toLowerCase();
  const known = CLIENTS.find(([re]) => re.test(text))?.[1];
  if (known) return known;
  return cleanAgentText(typeof title === "string" ? title : typeof name === "string" ? name : undefined, MAX_AGENT_CALLER);
}
