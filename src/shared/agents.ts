// Nothing here ever holds credentials.
import type { AgentSecurity } from "./agentSecurity";

export type AgentRule = "allow" | "ask" | "deny";
/** In the order the pickers show them. */
export const AGENT_RULES: AgentRule[] = ["ask", "allow", "deny"];
export const isAgentRule = (v: unknown): v is AgentRule => (AGENT_RULES as unknown[]).includes(v);
export const DEFAULT_AGENT_RULE: AgentRule = "ask";
export const AGENT_RULE_LABEL: Record<AgentRule, string> = { allow: "Allow", ask: "Ask", deny: "Deny" };
export const AGENT_RULE_OPTIONS = AGENT_RULES.map((value) => ({ value, label: AGENT_RULE_LABEL[value] }));

/** "" = follow the next rule up: the group's when it has one, else the default. */
export function agentRuleOptions(defaultRule: AgentRule, group?: { name: string; agent?: AgentRule }): { value: AgentRule | ""; label: string }[] {
  const inherited = group?.agent ? `${group.name} (${AGENT_RULE_LABEL[group.agent]})` : `Default (${AGENT_RULE_LABEL[defaultRule]})`;
  return [{ value: "", label: inherited }, ...AGENT_RULE_OPTIONS];
}

/** "once" is 10 minutes. "session" lasts 12 hours at most: an SSO session the CLI renews has no end the app can see. */
export type AgentGrant = "once" | "hour" | "session";
export const isAgentGrant = (v: unknown): v is AgentGrant => v === "once" || v === "hour" || v === "session";
export const GRANT_MS: Record<AgentGrant, number> = { once: 10 * 60_000, hour: 60 * 60_000, session: 12 * 3600_000 };
export const GRANT_LABEL: Record<AgentGrant, string> = { session: "Until session ends", hour: "Allow 1 hour", once: "Allow 10 min" };
export const GRANT_OPTIONS = (["once", "hour", "session"] as const).map((value) => ({ value, label: GRANT_LABEL[value] }));

/** The default answer goes last (primary, focused). A default of "session" without a session falls back to 10 min. */
export function grantButtons(preferred: AgentGrant, hasSession: boolean): AgentGrant[] {
  const shown = (["session", "hour", "once"] as const).filter((g) => hasSession || g !== "session");
  const primary = shown.includes(preferred) ? preferred : "once";
  return [...shown.filter((g) => g !== primary), primary];
}

export const GREW_NOTE =
  "Your grant grew, so your first policy missed something. When the task works, ask the user if you may add a note to this project's AGENTS.md (or the file it keeps agent instructions in), so the next request names it the first time. For example: \"Reading s3://acme-logs also needs kms:Decrypt on its KMS key ARN.\" Note only profiles, actions and resources, never credentials. Put it under its own \"AWS notes\" heading, outside the \"AWS profiles (MintKeep)\" section (setup replaces that section). ARNs hold account IDs: if the repository is public, say so when you ask.";

export function readyLine(p: AgentProfile, reused?: boolean, grew?: boolean): string {
  const run = `\`aws --profile ${p.useProfile ?? p.name} …\``;
  const line = reused ? `${p.name}: your grant already covers this, nobody was asked. Run ${run}.` : `${p.name} is ready: run ${run}.`;
  return grew ? `${line}\n${GREW_NOTE}` : line;
}

export type AgentAccess =
  | "allowed" // rule Allow
  | "granted" // rule Ask, and the user said yes a moment ago (see grantedUntil)
  | "ask" // rule Ask: request access first
  | "denied"; // rule Deny

/**
 * Where the profile's credentials stand, without any human step taken:
 * - live: temporary credentials are cached (expiresAt)
 * - ready: the AWS CLI gets them without asking anyone (signed in to SSO, keys in the credentials file, …)
 * - signed-out: the SSO session needs the browser sign-in
 * - needs-unlock: a vault profile while the vault is locked
 * - needs-mfa: a vault profile with an MFA device and no live session
 * - unknown: another tool's credential_process, or a profile MintKeep can't follow (credential_source, …)
 * - unavailable: can't be used as it is (keys still in the old app, no vault)
 */
export type AgentCredentials = "live" | "ready" | "signed-out" | "needs-unlock" | "needs-mfa" | "unknown" | "unavailable";

/** No keys, no session tokens, nothing from the credentials file. */
export interface AgentProfile {
  name: string;
  accountId?: string;
  accountName?: string;
  roleName?: string;
  region?: string;
  partition?: string;
  group?: string;
  note?: string;
  access: AgentAccess;
  grantedUntil?: string;
  /** Absent with a grant = the whole profile. */
  grantedPolicy?: Record<string, unknown>;
  /** Set only when it works now with no human step. Absent: see `next`. */
  useProfile?: string;
  credentials: AgentCredentials;
  /** For "ready" SSO profiles, the end of the SSO sign-in. */
  expiresAt?: string;
  /** What has to happen first, when there's no useProfile. */
  next?: string;
}

export const MAX_AGENT_REASON = 300;
export const MAX_AGENT_CALLER = 40;
/** Real ones are UUIDs (36). */
export const MAX_AGENT_SESSION = 64;
export const MAX_AGENT_SESSION_NAME = 60;
export const MAX_LINE_SESSIONS = 20;

/** Control characters and bidi overrides, which could make the prompt say something else than the text does. */
const odd = (c: string) => {
  const n = c.charCodeAt(0);
  return n < 0x20 || n === 0x7f || (n >= 0x202a && n <= 0x202e) || (n >= 0x2066 && n <= 0x2069);
};

/** Odd characters become spaces, so nothing misleading reaches the dialog. */
export function cleanAgentText(text: string | undefined, max: number): string | undefined {
  const t = [...(text ?? "")]
    .map((c) => (odd(c) ? " " : c))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
  return t ? t.slice(0, max) : undefined;
}

export type AgentVia = "request" | "aws-cli" | "console";

/**
 * What happened to one agent request:
 * - allowed: the rule is Allow · granted: within an earlier "Allow" · approved-once / -hour / -session: the user said yes now
 * - denied: the rule is Deny · refused: the user said no · timeout: nobody answered
 * - opened: `console` under Ask without a grant: the console opened where the user sees it
 * - failed: AWS wouldn't scope the credentials (no sts:GetScopedCredentials, a policy AWS refuses, an old CLI)
 * - remembered: a policy the user remembered for this agent covers it
 * - waiting: unattended and it needs the user, so nobody was asked: a yes, or what `note` says (an unlock, a sign-in)
 */
export type AgentDecision =
  | "allowed"
  | "granted"
  | "approved-once"
  | "approved-hour"
  | "approved-session"
  | "remembered"
  | "denied"
  | "refused"
  | "timeout"
  | "waiting"
  | "opened"
  | "failed";

/** Memory only, the last 100. */
export interface AgentRequestEntry {
  id: string;
  /** The last time (ISO). The same request again in a row is counted, not listed. */
  at: string;
  profile: string;
  caller: string;
  /** The chat that asked first, then the other chats of the same agent that used this line's grant. */
  agentSessions?: string[];
  /** The latest title for its chat ID when the line was made. */
  sessionName?: string;
  reason?: string;
  /** Minified. */
  policy?: string;
  /** "failed": what the agent was told. "waiting": what the user has to do first. */
  note?: string;
  seen?: true;
  via: AgentVia;
  decision: AgentDecision;
  count: number;
}

export const MAX_AGENT_REQUESTS = 100;

const WENT_THROUGH = new Set<AgentDecision>(["allowed", "granted", "remembered", "approved-once", "approved-hour", "approved-session"]);

/** Newest first. Leaves out seen ones, and those whose chat got the profile afterwards. */
export function blockedRequests(requests: AgentRequestEntry[]): AgentRequestEntry[] {
  return requests.filter(
    (r, i) =>
      r.decision === "waiting" &&
      !r.seen &&
      !requests.slice(0, i).some((n) => WENT_THROUGH.has(n.decision) && n.profile === r.profile && n.caller === r.caller && n.agentSessions?.[0] === r.agentSessions?.[0]),
  );
}

/** Why the guard hook blocked a tool call: a file in `.aws`, a command that prints credentials, secret env vars, a real profile under scoped only. */
export type GuardKind = "path" | "print" | "env" | "profile";
export const isGuardKind = (v: unknown): v is GuardKind => v === "path" || v === "print" || v === "env" || v === "profile";

/** Memory only, the last 100. */
export interface AgentBlockEntry {
  id: string;
  /** The last time (ISO). The same block again right after is counted, not listed. */
  at: string;
  caller: string;
  kind: GuardKind;
  /** e.g. "Bash" or "Read". */
  tool?: string;
  /** Capped, with secret-looking values taken out (redactGuardText). */
  what?: string;
  /** The last part only. */
  folder?: string;
  agentSession?: string;
  sessionName?: string;
  count: number;
}

export const MAX_AGENT_BLOCKS = 100;

/** `left`: "6m left", while it runs. `text`: "Ends 07:42", for the open line. */
export interface GrantTime {
  left?: string;
  text: string;
}

/** Memory only, the last 100. */
export interface AgentEditEntry {
  id: string;
  at: string;
  caller: string;
  agentSession?: string;
  sessionName?: string;
  /** e.g. `Added bookmark "Logs"`. */
  what: string;
  /** The user's words, as the agent quoted them. */
  userRequest: string;
  /** failed: the change didn't go through. refused: it would let agents use a profile without asking. */
  result: "done" | "failed" | "refused";
  note?: string;
}

export const MAX_AGENT_EDITS = 100;

export type AgentActivityLine = { kind: "request"; r: AgentRequestEntry } | { kind: "block"; b: AgentBlockEntry } | { kind: "edit"; e: AgentEditEntry };

export interface AgentActivityGroup {
  key: string;
  caller: string;
  /** Absent = the agent gave none. */
  agentSession?: string;
  sessionName?: string;
  /** The newest line's time (ISO). */
  at: string;
  lines: AgentActivityLine[];
}

/**
 * By chat ID when there is one, else by agent and title, else by agent alone. A group's title is the first one any of
 * its lines has.
 */
export function groupActivity(requests: AgentRequestEntry[], blocked: AgentBlockEntry[], edits: AgentEditEntry[] = []): AgentActivityGroup[] {
  const groups = new Map<string, AgentActivityGroup>();
  const items: { line: AgentActivityLine; at: string; caller: string; agentSession?: string; sessionName?: string }[] = [
    ...requests.map((r) => ({ line: { kind: "request" as const, r }, at: r.at, caller: r.caller, agentSession: r.agentSessions?.[0], sessionName: r.sessionName })),
    ...blocked.map((b) => ({ line: { kind: "block" as const, b }, at: b.at, caller: b.caller, agentSession: b.agentSession, sessionName: b.sessionName })),
    ...edits.map((e) => ({ line: { kind: "edit" as const, e }, at: e.at, caller: e.caller, agentSession: e.agentSession, sessionName: e.sessionName })),
  ].sort((x, y) => Date.parse(y.at) - Date.parse(x.at));
  for (const { line, at, caller, agentSession, sessionName } of items) {
    const key = agentSession ? `${caller}\n${agentSession}` : `${caller}\n\n${sessionName ?? ""}`;
    const g = groups.get(key) ?? { key, caller, ...(agentSession ? { agentSession } : {}), at, lines: [] };
    if (!g.sessionName && sessionName) g.sessionName = sessionName;
    g.lines.push(line);
    groups.set(key, g);
  }
  return [...groups.values()];
}
export const MAX_GUARD_WHAT = 4000;
export const MAX_GUARD_LABEL = 60;

/** Best effort: a command the guard blocked may have had a secret pasted in, and the log shouldn't keep it. */
export function redactGuardText(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const t = text
    .replace(/\b((?:AWS_)?[A-Z_]*(?:SECRET|TOKEN|PASSWORD|ACCESS_KEY)[A-Z_]*)=("[^"]*"|'[^']*'|[^\s;|&]+)/g, "$1=…")
    .replace(/(?<![\w-])(aws_(?:secret_access_key|session_token|security_token|access_key_id)|--?[\w-]*(?:secret|token|password)[\w-]*)(\s*=\s*|\s+)(?!-)("[^"]*"|'[^']*'|[^\s;|&]+)/gi, "$1$2…")
    .replace(/\b(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{12,}\b/g, "…")
    .replace(/(?<![\w/.~-])(?=[A-Za-z0-9+/=_-]*\d)(?=[A-Za-z0-9+/=_-]*[a-z])(?=[A-Za-z0-9+/=_-]*[A-Z])[A-Za-z0-9+][A-Za-z0-9+/=_-]{31,}/g, "…");
  // Line by line, so a multi-line command keeps its lines.
  const lines = t.split(/\r?\n/).map((l) => cleanAgentText(l, MAX_GUARD_WHAT) ?? "");
  const kept = lines.join("\n").replace(/\n{4,}/g, "\n\n\n").trim();
  return kept ? kept.slice(0, MAX_GUARD_WHAT) : undefined;
}

export type AgentRuleTarget = { scope: "default" } | { scope: "group"; id: string } | { scope: "profile"; name: string };

export interface AgentsState {
  defaultRule: AgentRule;
  /** null before the vault's first unlock of this run. */
  security: AgentSecurity | null;
  reviewDue?: boolean;
  /** Newest first. */
  requests: AgentRequestEntry[];
  /** Newest first. */
  blocked: AgentBlockEntry[];
  /** Newest first. */
  edits: AgentEditEntry[];
  /** Longest first. Expired ones may linger until the next change. */
  grants: AgentGrantEntry[];
}

/** Memory only. */
export interface AgentGrantEntry {
  profile: string;
  caller: string;
  grant: AgentGrant;
  /** ISO 8601. */
  at: string;
  /** ISO 8601. */
  until: string;
  reason?: string;
  /** Named in the scoped credentials' description (CloudTrail). */
  agentSession?: string;
  sessionName?: string;
  /** The chat that holds it. Absent = every chat of the agent. */
  chat?: string;
  /** Minified. Absent = the whole profile. */
  policy?: string;
  /** The request line that the user's answer made. */
  requestId?: string;
  /**
   * ISO 8601. No count: the CLI fetches again before every call once the credentials are within 10 minutes of expiry.
   */
  usedAt?: string;
}

/** In ms. 0 or less = it has ended. */
export const grantLeft = (g: Pick<AgentGrantEntry, "until">, now: number) => Date.parse(g.until) - now;

export const APPROVED_DECISION = { once: "approved-once", hour: "approved-hour", session: "approved-session" } as const;

/** `early`: End or a lock cut it short. */
export type LineGrant = { running: AgentGrantEntry } | { running?: undefined; until: string; early: boolean; grant?: AgentGrantEntry };

/**
 * The grant that this line's yes made, running or ended. For a line that used an earlier grant, that grant while it
 * runs.
 */
export function lineGrant(r: Pick<AgentRequestEntry, "id" | "profile" | "caller" | "agentSessions" | "at" | "decision">, grants: AgentGrantEntry[], now: number): LineGrant | undefined {
  if (r.decision === "granted") {
    const g = grants.find((x) => x.profile === r.profile && x.caller === r.caller && (!x.chat || x.chat === r.agentSessions?.[0]) && Date.parse(x.at) <= Date.parse(r.at));
    return g && grantLeft(g, now) > 0 ? { running: g } : undefined;
  }
  const grant = (Object.keys(APPROVED_DECISION) as AgentGrant[]).find((g) => APPROVED_DECISION[g] === r.decision);
  if (!grant) return undefined;
  const g = grants.find((x) => x.requestId === r.id);
  if (g && grantLeft(g, now) > 0) return { running: g };
  // Gone from the app: it ran out, or End / a lock cut it short.
  const until = g ? g.until : new Date(Date.parse(r.at) + GRANT_MS[grant]).toISOString();
  return { until, early: Date.parse(until) > now, ...(g ? { grant: g } : {}) };
}
export const GRANT_ENDING_MS = 2 * 60_000;

export const AGENT_TEXTS = ["skill", "mcp-config", "agents-md", "guard-hook", "skill-prompt", "mcp-prompt", "agents-md-prompt"] as const;
export type AgentText = (typeof AGENT_TEXTS)[number];
export const isAgentText = (v: unknown): v is AgentText => (AGENT_TEXTS as readonly unknown[]).includes(v);

/** `mintkeep setup <what>`: the texts an agent fetches while following a prompt. */
export const SETUP_TEXTS: Record<string, AgentText> = { skill: "skill", mcp: "mcp-config", "agents-md": "agents-md", "guard-hook": "guard-hook" };

export type AgentTextResult = { ok: true; text: string } | { ok: false; code: "invalid"; message: string };
