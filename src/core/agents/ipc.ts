import type { AgentText } from "../../shared/agents";
import type { IpcCall, IpcResponse } from "../ipc/protocol";
import type { Agents } from ".";

export type AgentCall = Extract<IpcCall, { op: "list" | "profile-status" | "request-access" | "open-console" | "guard-blocked" | "agent-text" }>;

export async function answerAgentCall(agents: Agents, agentText: (text: AgentText) => string, call: AgentCall): Promise<IpcResponse> {
  switch (call.op) {
    case "list":
      return { ok: true, agentProfiles: await agents.list(call.caller, call.agentSession) };
    case "profile-status": {
      const p = await agents.status(call.profile, call.caller, call.agentSession);
      return p ? { ok: true, agentProfile: p } : { ok: false, code: "not_found", message: `There's no profile "${call.profile}".` };
    }
    case "request-access": {
      const r = await agents.request(call.profile, { caller: call.caller, agentSession: call.agentSession, sessionName: call.sessionName, reason: call.reason, policy: call.policy, ...(call.wait === false ? { wait: false } : {}) });
      return r.ok ? { ok: true, agentProfile: r.profile, ...(r.reused ? { reused: true as const } : {}), ...(r.grew ? { grew: true as const } : {}) } : r;
    }
    case "open-console": {
      const r = await agents.openConsole(call.profile, { service: call.service, caller: call.caller });
      return r.ok ? { ok: true, opened: true } : r;
    }
    case "guard-blocked": {
      const { op: _, ...block } = call;
      agents.recordBlock(block);
      return { ok: true, logged: true };
    }
    case "agent-text":
      return { ok: true, text: agentText(call.text) };
  }
}
