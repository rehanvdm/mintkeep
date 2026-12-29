// May this command, or this request of it, go on? The rule is in the vault. The answers are in memory only.
import { isToolGrant, TOOL_GRANT_MS, toolRule, type LiveToolGrant, type ServiceId, type ToolAsk, type ToolAskKind, type ToolGrant, type ToolRule } from "../../shared/tools";
import type { AgentSecurity } from "../../shared/agentSecurity";
import type { MfaAnswerResult } from "../../shared/types";
import type { Prompts } from "../sessions/prompts";

/** The part of a running command that decides. */
export interface AccessRun {
  /** Unique, also across starts of the VM. */
  key: string;
  about: Omit<ToolAsk, "kind" | "what" | "run">;
  caller?: string;
  chat?: string;
  unattended: boolean;
  /** The answer counts until the command ends, so one that tries again does not ask again. */
  allowed?: ToolGrant;
  denied?: boolean;
  /** Its question is on the screen, or no longer. */
  waiting(on: boolean): void;
}

export type Allowed = { ok: true; asked: boolean } | { ok: false; message: string };

export const DENIED = "Denied in MintKeep.";

/** What the rule says about one thing. `ask` asks once, before the start. */
export function verdict(rule: ToolRule, kind: ToolAskKind): "yes" | "ask" | "no" {
  if (rule === "deny") return "no";
  if (rule === "allow") return "yes";
  return (rule === "ask") === (kind === "run") ? "ask" : "yes";
}

export interface AccessDeps {
  prompts: Pick<Prompts, "ask" | "list" | "cancel" | "resolveWhere">;
  security(): AgentSecurity;
  now(): number;
  onChange(): void;
}

export function createAccess(d: AccessDeps) {
  let grants: LiveToolGrant[] = [];
  let seq = 0;

  const live = () => (grants = grants.filter((g) => Date.parse(g.until) > d.now()));
  const covers = (g: LiveToolGrant, service: ServiceId, caller?: string, chat?: string) => g.service === service && g.caller === caller && (!g.chat || g.chat === chat);
  const ruleOf = (run: AccessRun) => toolRule(d.security().tools, run.about.service, run.caller ? "agents" : "you");

  function grant(run: AccessRun, how: ToolGrant) {
    run.allowed = how;
    if (how !== "hour") return;
    const { service } = run.about;
    const chat = run.caller && d.security().perChat ? run.chat : undefined;
    grants = [
      ...live().filter((g) => !(g.service === service && g.caller === run.caller && g.chat === chat)),
      { id: `g${++seq}`, service, ...(run.caller ? { caller: run.caller } : {}), ...(chat ? { chat } : {}), until: new Date(d.now() + TOOL_GRANT_MS).toISOString() },
    ];
    // The same agent can have another command that waits for the same yes.
    d.prompts.resolveWhere((p) => p.kind === "tool" && p.tool !== undefined && grants.some((g) => covers(g, p.tool!.service, p.caller, p.chat)));
  }

  return {
    async check(run: AccessRun, kind: ToolAskKind, what?: string): Promise<Allowed> {
      const v = verdict(ruleOf(run), kind);
      if (v === "no") return { ok: false, message: DENIED };
      if (v === "yes") return { ok: true, asked: false };
      if (run.allowed) return { ok: true, asked: run.allowed === "once" };
      if (live().some((g) => covers(g, run.about.service, run.caller, run.chat))) {
        run.allowed = "hour";
        return { ok: true, asked: false };
      }
      if (run.denied) return { ok: false, message: DENIED };
      if (run.unattended) return { ok: false, message: "MintKeep must ask for this, and the command runs unattended." };
      run.waiting(true);
      const r = await d.prompts.ask(
        {
          kind: "tool",
          profile: "",
          requestedBy: "cli",
          tool: { ...run.about, run: run.key, kind, ...(what ? { what } : {}) },
          ...(run.caller ? { caller: run.caller } : {}),
          ...(run.chat ? { chat: run.chat } : {}),
        },
        async (answer): Promise<MfaAnswerResult> => {
          if (!isToolGrant(answer)) return { ok: false, code: "not_found", message: "That is not an answer to this question." };
          grant(run, answer);
          d.onChange();
          return { ok: true };
        },
      );
      run.waiting(false);
      if (r.ok) return { ok: true, asked: true };
      run.denied = true;
      return { ok: false, message: r.code === "timeout" ? "Nobody answered in MintKeep." : DENIED };
    },
    /** Its question has no one left to wait for. */
    ended(run: AccessRun) {
      for (const p of d.prompts.list()) if (p.tool?.run === run.key) d.prompts.cancel(p.id);
    },
    grants: () => [...live()],
    end(id: string) {
      grants = live().filter((g) => g.id !== id);
      d.onChange();
    },
    /** After a change of the rules, or a lock: every caller asks again. */
    clear(service?: ServiceId) {
      grants = service ? live().filter((g) => g.service !== service) : [];
      d.onChange();
    },
  };
}

export type Access = ReturnType<typeof createAccess>;
