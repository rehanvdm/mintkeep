// Local socket protocol between the `mintkeep` command and the app: one JSON line each way per
// connection. The request carries the token from the owner-only token file, so only this user's processes
// can ask (on top of the socket's own permissions; Windows named pipes are more open by default).
import { UNKNOWN_AGENT } from "../agents/callers";
import { cleanAgentText, isAgentText, isGuardKind, MAX_AGENT_CALLER,MAX_AGENT_REASON, MAX_AGENT_SESSION, MAX_AGENT_SESSION_NAME, MAX_GUARD_LABEL, MAX_GUARD_WHAT, type AgentProfile, type AgentText, type GuardKind } from "../../shared/agents";
import { MAX_POLICY_INPUT } from "../../shared/agentPolicy";
import { isEnvShell, type EnvShell } from "../../shared/envVars";
import type { CredentialErrorCode, VaultStatus } from "../../shared/types";
import { isTicket } from "../../shared/terminal";
import type { ProcessCredentials } from "../sts";
import type { AgentErrorCode } from "../agents";

export const PROTOCOL_VERSION = 1;
/** The biggest request is `create_sso_profiles` with 200 profiles; anything bigger is garbage or abuse. */
export const MAX_LINE_BYTES = 64 * 1024;

/**
 * The request as the app handles it (token already checked). `terminal-env`: the CLI button's window.
 * `caller`: the coding agent the command runs under, as the command saw it in its env; absent = the user.
 * `list` / `profile-status` / `request-access` / `open-console`: the agent commands; `caller` picks whose grants
 *   `list` / `profile-status` show.
 * `agentSession` (`credentials`, `request-access`, `list`, `profile-status`): the agent's chat ID from its env, for
 *   CloudTrail, the Requests list and the chat's own grants.
 * `credentials` `scoped`: an agent's companion profile asking for its grant's scoped credentials.
 * `request-access` `sessionName`: the chat's title as the agent gives it; the latest one per chat ID wins.
 * `request-access` `policy`: the agent's scope-down policy as JSON text; the app checks it.
 * `agent-text`: `mintkeep setup`, the skill / MCP config / snippet / guard hook a setup prompt has the agent fetch.
 * `guard-blocked`: `mintkeep guard` blocked a tool call; the app logs it. `what` is already redacted.
 * `show-window`: a second copy of the app asks this one to come to the front before it quits.
 * `action`: an agent's action in MintKeep, `mintkeep do` or an MCP tool; the app checks `args` against the action.
 */
export type IpcCall =
  | { op: "credentials"; profile: string; caller?: string; agentSession?: string; scoped?: true }
  | { op: "status" }
  | { op: "terminal-env"; ticket: string; shell: EnvShell }
  | { op: "list"; caller?: string; agentSession?: string }
  | { op: "agent-text"; text: AgentText }
  | { op: "profile-status"; profile: string; caller?: string; agentSession?: string }
  /** `wait: false`: unattended, answer at once when it needs the user. */
  | { op: "request-access"; profile: string; reason?: string; caller?: string; agentSession?: string; sessionName?: string; policy?: string; wait?: false }
  | { op: "open-console"; profile: string; service?: string; caller?: string }
  | { op: "show-window" }
  | { op: "guard-settings" }
  | { op: "action"; action: string; args: Record<string, unknown>; caller?: string; agentSession?: string }
  | { op: "guard-blocked"; kind: GuardKind; caller?: string; tool?: string; what?: string; folder?: string; agentSession?: string };

export type IpcRequest = { v: 1; token: string } & IpcCall;

export type IpcErrorCode = CredentialErrorCode | AgentErrorCode | "bad_request" | "unauthorized" | "not_running" | "no_reply" | "bad_ticket";

export interface TerminalEnv {
  text: string;
  profile: string;
  region?: string;
  expiresAt?: string;
}

export type IpcResponse =
  | { ok: true; credentials: ProcessCredentials }
  | { ok: true; status: { vault: VaultStatus } }
  | { ok: true; env: TerminalEnv }
  | { ok: true; agentProfiles: AgentProfile[] }
  | { ok: true; agentProfile: AgentProfile; reused?: true; grew?: true }
  | { ok: true; opened: true }
  | { ok: true; text: string }
  | { ok: true; logged: true }
  | { ok: true; shown: true }
  | { ok: true; guard: { off: boolean; scopedOnly: boolean } }
  /** The action's own result: `ok: false` with a message when the handler refused. */
  | { ok: true; action: object }
  | { ok: false; code: IpcErrorCode; message: string };

export function parseRequest(line: string): IpcRequest | undefined {
  let r: Record<string, unknown>;
  try {
    r = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (r?.v !== PROTOCOL_VERSION || typeof r.token !== "string") return undefined;
  const head = { v: 1 as const, token: r.token };
  if (r.op === "status" || r.op === "show-window" || r.op === "guard-settings") return { ...head, op: r.op };
  if (r.op === "agent-text") return isAgentText(r.text) ? { ...head, op: r.op, text: r.text } : undefined;
  if (r.op === "terminal-env") return isTicket(r.ticket) && isEnvShell(r.shell) ? { ...head, op: r.op, ticket: r.ticket, shell: r.shell } : undefined;
  if (r.op === "list") {
    const texts = optionalTexts(r, { caller: MAX_AGENT_CALLER, agentSession: MAX_AGENT_SESSION });
    return texts && { ...head, op: r.op, ...texts };
  }
  if (r.op === "action") {
    const texts = optionalTexts(r, { caller: MAX_AGENT_CALLER, agentSession: MAX_AGENT_SESSION });
    const ok = typeof r.action === "string" && r.action.length <= 64 && r.args && typeof r.args === "object" && !Array.isArray(r.args);
    return ok && texts ? { ...head, op: r.op, action: r.action as string, args: r.args as Record<string, unknown>, ...texts } : undefined;
  }
  if (r.op === "guard-blocked") {
    // Longer than the log keeps is fine: the app cleans and caps them again.
    const texts = optionalTexts(r, { caller: MAX_AGENT_CALLER * 2, tool: MAX_GUARD_LABEL * 2, what: MAX_GUARD_WHAT * 2, folder: MAX_GUARD_LABEL * 2, agentSession: MAX_AGENT_SESSION * 2 });
    return isGuardKind(r.kind) && texts ? { ...head, op: r.op, kind: r.kind, ...texts } : undefined;
  }
  if (!isProfileName(r.profile)) return undefined;
  const asked = { ...head, profile: r.profile };
  if (r.op === "credentials" || r.op === "profile-status") {
    const texts = optionalTexts(r, { caller: MAX_AGENT_CALLER, agentSession: MAX_AGENT_SESSION });
    if (r.op === "credentials" && r.scoped !== undefined && r.scoped !== true) return undefined;
    return texts && { ...asked, op: r.op, ...texts, ...(r.op === "credentials" && r.scoped === true ? { scoped: true as const } : {}) };
  }
  if (r.op === "request-access") {
    const texts = optionalTexts(r, { caller: MAX_AGENT_CALLER, agentSession: MAX_AGENT_SESSION, sessionName: MAX_AGENT_SESSION_NAME * 2, reason: MAX_AGENT_REASON * 2, policy: MAX_POLICY_INPUT });
    if (r.wait !== undefined && r.wait !== false) return undefined;
    return texts && { ...asked, op: r.op, ...texts, ...(r.wait === false ? { wait: false as const } : {}) };
  }
  if (r.op === "open-console") {
    const texts = optionalTexts(r, { caller: MAX_AGENT_CALLER, service: 64 });
    return texts && { ...asked, op: r.op, ...texts };
  }
  return undefined;
}

const isProfileName = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 128;

/** undefined = one of them isn't a string within its limit. */
function optionalTexts<K extends string>(r: Record<string, unknown>, limits: Record<K, number>): Partial<Record<K, string>> | undefined {
  const sent: Partial<Record<K, string>> = {};
  for (const k of Object.keys(limits) as K[]) {
    const v = r[k];
    if (v === undefined) continue;
    if (typeof v !== "string" || v.length > limits[k]) return undefined;
    // The caller's name shows in the app and keys its grants: cleaned here, once, for every op. A name that cleans
    // to nothing still marks the call as an agent's.
    sent[k] = k === "caller" && v ? (cleanAgentText(v, MAX_AGENT_CALLER) ?? UNKNOWN_AGENT) : v;
  }
  return sent;
}
