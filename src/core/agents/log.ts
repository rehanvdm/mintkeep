// Memory only, newest first. Browser-safe.
import {
  cleanAgentText,
  MAX_AGENT_BLOCKS,
  MAX_AGENT_CALLER,
  MAX_AGENT_EDITS,
  MAX_AGENT_REASON,
  MAX_AGENT_REQUESTS,
  MAX_AGENT_SESSION,
  MAX_GUARD_LABEL,
  MAX_LINE_SESSIONS,
  redactGuardText,
  type AgentBlockEntry,
  type AgentDecision,
  type AgentEditEntry,
  type AgentGrantEntry,
  type AgentRequestEntry,
  type AgentVia,
  type GuardKind,
} from "../../shared/agents";
import { MAX_USER_REQUEST } from "../../shared/agentActions";
import { UNKNOWN_AGENT } from "./callers";

export function createAgentLog(now: () => number, onChange: () => void) {
  const requests: AgentRequestEntry[] = [];
  const blocked: AgentBlockEntry[] = [];
  const edits: AgentEditEntry[] = [];
  /** Chat titles by chat ID: the latest one the agent gave (a chat app can rename it). */
  const names = new Map<string, string>();
  let nextId = 0;

  function nameOf(agentSession: string | undefined, given?: string): string | undefined {
    if (!agentSession) return given;
    if (given) {
      names.delete(agentSession);
      names.set(agentSession, given);
      // shortcut: forgets the oldest title past 100 chats, enough while requests keep only 100 lines.
      if (names.size > MAX_AGENT_REQUESTS) names.delete(names.keys().next().value!);
    }
    return names.get(agentSession);
  }

  /** The same request right after the last one counts up. Returns the line's id. */
  function record(e: { profile: string; caller: string; agentSession?: string; sessionName?: string; reason?: string; policy?: string; note?: string; via: AgentVia; decision: AgentDecision }): string {
    const at = new Date(now()).toISOString();
    const last = requests[0];
    const sessionName = nameOf(e.agentSession, e.sessionName);
    let id: string;
    if (
      last &&
      last.profile === e.profile &&
      last.caller === e.caller &&
      last.agentSessions?.[0] === e.agentSession &&
      last.sessionName === sessionName &&
      last.via === e.via &&
      last.decision === e.decision &&
      last.reason === e.reason &&
      last.policy === e.policy &&
      last.note === e.note
    ) {
      // Blocked again: the banner shows it again.
      const { seen: _, ...line } = last;
      requests[0] = { ...line, at, count: last.count + 1 };
      id = last.id;
    } else {
      const { agentSession, sessionName: _, reason, policy, note, ...rest } = e;
      id = `r${++nextId}`;
      requests.unshift({ id, at, ...rest, ...(agentSession ? { agentSessions: [agentSession] } : {}), ...(sessionName ? { sessionName } : {}), ...(reason ? { reason } : {}), ...(policy ? { policy } : {}), ...(note ? { note } : {}), count: 1 });
      requests.length = Math.min(requests.length, MAX_AGENT_REQUESTS);
    }
    onChange();
    return id;
  }

  return {
    nameOf,
    record,

    /**
     * One line per request: an allowed request that couldn't be scoped changes its own line. A line that had counted up
     * keeps its earlier ones.
     */
    failLine(id: string, note: string, decision: "failed" | "waiting" = "failed") {
      const i = requests.findIndex((r) => r.id === id);
      const line = requests[i];
      if (!line) return;
      if (line.count === 1) {
        requests[i] = { ...line, decision, note };
        onChange();
        return;
      }
      requests[i] = { ...line, count: line.count - 1 };
      const { profile, caller, agentSessions, sessionName, reason, policy, via } = line;
      const agentSession = agentSessions?.[0];
      record({ profile, caller, ...(agentSession ? { agentSession } : {}), ...(sessionName ? { sessionName } : {}), ...(reason ? { reason } : {}), ...(policy ? { policy } : {}), via, decision, note });
    },

    /**
     * Another chat of the same agent goes on the grant's line: it shares the scoped credentials, so CloudTrail names
     * only the first chat.
     */
    used(g: AgentGrantEntry, agentSession?: string) {
      g.usedAt = new Date(now()).toISOString();
      const line = agentSession && requests.find((r) => r.id === g.requestId);
      if (line && !line.agentSessions?.includes(agentSession) && (line.agentSessions?.length ?? 0) < MAX_LINE_SESSIONS) {
        line.agentSessions = [...(line.agentSessions ?? []), agentSession];
      }
      onChange();
    },

    /** The texts come over the socket: cleaned and capped here. */
    recordEdit(e: { caller?: string; agentSession?: string; what: string; userRequest: string; result: AgentEditEntry["result"]; note?: string }) {
      const agentSession = cleanAgentText(e.agentSession, MAX_AGENT_SESSION);
      const sessionName = nameOf(agentSession);
      const note = cleanAgentText(e.note, MAX_AGENT_REASON);
      edits.unshift({
        id: `e${++nextId}`,
        at: new Date(now()).toISOString(),
        caller: cleanAgentText(e.caller, MAX_AGENT_CALLER) ?? UNKNOWN_AGENT,
        ...(agentSession ? { agentSession } : {}),
        ...(sessionName ? { sessionName } : {}),
        what: cleanAgentText(e.what, MAX_AGENT_REASON) ?? "",
        userRequest: cleanAgentText(e.userRequest, MAX_USER_REQUEST) ?? "",
        result: e.result,
        ...(note ? { note } : {}),
      });
      edits.length = Math.min(edits.length, MAX_AGENT_EDITS);
      onChange();
    },

    /** Cleaned and redacted again: the report comes over the socket from any process of this user. */
    recordBlock(e: { kind: GuardKind; caller?: string; tool?: string; what?: string; folder?: string; agentSession?: string }) {
      const at = new Date(now()).toISOString();
      const caller = cleanAgentText(e.caller, MAX_AGENT_CALLER) ?? UNKNOWN_AGENT;
      const tool = cleanAgentText(e.tool, MAX_GUARD_LABEL);
      const what = redactGuardText(e.what);
      const folder = cleanAgentText(e.folder, MAX_GUARD_LABEL);
      const agentSession = cleanAgentText(e.agentSession, MAX_AGENT_SESSION);
      const sessionName = nameOf(agentSession);
      const last = blocked[0];
      if (last && last.caller === caller && last.kind === e.kind && last.tool === tool && last.what === what && last.folder === folder && last.agentSession === agentSession) {
        blocked[0] = { ...last, at, count: last.count + 1 };
      } else {
        blocked.unshift({ id: `b${++nextId}`, at, caller, kind: e.kind, ...(tool ? { tool } : {}), ...(what ? { what } : {}), ...(folder ? { folder } : {}), ...(agentSession ? { agentSession } : {}), ...(sessionName ? { sessionName } : {}), count: 1 });
        blocked.length = Math.min(blocked.length, MAX_AGENT_BLOCKS);
      }
      onChange();
    },

    seen(ids: string[]) {
      for (const r of requests) if (ids.includes(r.id)) r.seen = true;
      onChange();
    },

    requests: (): AgentRequestEntry[] => requests.map((r) => ({ ...r })),
    blocked: (): AgentBlockEntry[] => blocked.map((b) => ({ ...b })),
    edits: (): AgentEditEntry[] => edits.map((e) => ({ ...e })),

    /** `<id>:granted` = the grant that a waiting prompt widens. */
    policyText(id: string, waiting: { id: string; policy?: string; grantedPolicy?: string }[]): string | undefined {
      if (id.endsWith(":granted")) return waiting.find((p) => `${p.id}:granted` === id)?.grantedPolicy;
      return waiting.find((p) => p.id === id)?.policy ?? requests.find((r) => r.id === id)?.policy;
    },
    blockedCommand: (id: string): string | undefined => blocked.find((b) => b.id === id)?.what,
  };
}
