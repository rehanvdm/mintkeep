// Agents never get credentials from here: they run `aws --profile <name>` and the AWS CLI gets them itself.
// Browser-safe: the backend and the UI mock both run it.
import {
  APPROVED_DECISION,
  cleanAgentText,
  DEFAULT_AGENT_RULE,
  grantLeft,
  MAX_AGENT_REASON,
  MAX_AGENT_SESSION,
  MAX_AGENT_SESSION_NAME,
  isAgentGrant,
  type AgentDecision,
  type AgentGrantEntry,
  type AgentProfile,
  type AgentsState,
  type AgentVia,
} from "../../shared/agents";
import { checkPolicy, type AgentPolicy } from "../../shared/agentPolicy";
import { DEFAULT_SECURITY, rememberedFor, rememberedGaps, type AgentSecurity } from "../../shared/agentSecurity";
import type { Touch } from "../../shared/agentActions";
import { serviceById } from "../../shared/consoleServices";
import { serviceUrl } from "../../shared/consoleUrl";
import { ssoTarget } from "../../shared/vault";
import type {
  ActiveSession,
  MfaAnswerResult,
  OpenConsoleRequest,
  ProfileSummary,
  SsoLoginResult,
  SsoLoginTarget,
  LegacySsoSummary,
  SsoSessionSummary,
  VaultStatus,
} from "../../shared/types";
import { companionName } from "../awsConfig/profiles";
import type { AppMeta } from "../meta";
import { scopedDescription, type ProcessCredentials } from "../sts";
import type { Prompts } from "../sessions/prompts";
import { UNKNOWN_AGENT } from "./callers";
import { editProblem } from "./editCheck";
import { createGrants, earlier, grantCovers, type GrantHolder } from "./grants";
import { createAgentLog } from "./log";
import type { Security } from "./security";
import { agentProfiles, agentRule, profileSession } from "./status";

export { agentCaller, agentFromClient, UNKNOWN_AGENT } from "./callers";
export { agentProfiles, agentRule } from "./status";

export interface AgentSnapshot {
  profiles: ProfileSummary[];
  meta: AppMeta;
  /** undefined before the vault's first unlock of this run. */
  security: AgentSecurity | undefined;
  sessions: ActiveSession[];
  ssoSessions: SsoSessionSummary[];
  legacySso: LegacySsoSummary[];
  vault: VaultStatus;
}

type Outcome = { ok: true } | { ok: false; code: string; message: string };

export interface AgentsDeps {
  snapshot(): Promise<AgentSnapshot>;
  prompts: Prompts;
  startSession(profile: string): Promise<Outcome>;
  openConsole(req: OpenConsoleRequest): Promise<Outcome>;
  ssoLogin(target: SsoLoginTarget): Promise<SsoLoginResult>;
  now(): number;
  onChange?(): void;
  security: Pick<Security, "get" | "ensure" | "used">;
  waiting?(profile: string, caller: string): void;
  scopeCredentials(profile: string, o: { policy?: string; seconds: number; description: string }): Promise<ScopeResult>;
  /** undefined when it can. Checked without credentials. */
  scopedCliProblem(): Promise<string | undefined>;
  ensureCompanion(profile: string): Promise<{ ok: true; name: string } | { ok: false; message: string }>;
}

export type ScopeResult = { ok: true; credentials: ProcessCredentials } | { ok: false; code: string; message: string };

/** `bad_policy` and `needs_approval`: nobody was asked. */
export type AgentErrorCode = "not_found" | "agent_denied" | "timeout" | "failed" | "bad_policy" | "needs_approval";
export type AgentFailure = { ok: false; code: AgentErrorCode; message: string };
/** `reused`: a live grant covered the request. `grew`: a yes added to this chat's own scoped grant. */
export type AgentResult = { ok: true; profile: AgentProfile; reused?: true; grew?: true } | AgentFailure;

const fail = (code: AgentErrorCode, message: string): AgentFailure => ({ ok: false, code, message });
const STOP = "Stop and report this to the user; don't retry in this run.";
const needsYouTo = (what: string) => `It needs you to ${what}.`;
const notFound = (name: string) => fail("not_found", `There's no profile "${name}". List the profiles to see them.`);
const nothingToUndo = () => undefined;

function asAgentFailure(r: { code: string; message: string }): AgentFailure {
  if (r.code === "cancelled") return fail("agent_denied", "The user cancelled.");
  if (r.code === "timeout") return fail("timeout", "Nobody answered in MintKeep in time.");
  return fail("failed", r.message);
}

export function createAgents(deps: AgentsDeps) {
  const grants = createGrants(deps.now, () => deps.onChange?.());
  const log = createAgentLog(deps.now, () => deps.onChange?.());

  const security = async (): Promise<AgentSecurity> => (await deps.security.get()) ?? DEFAULT_SECURITY;

  async function holder(caller: string, agentSession: string | undefined, sec?: AgentSecurity): Promise<GrantHolder> {
    return agentSession && (sec ?? (await security())).perChat ? { caller, chat: agentSession } : { caller };
  }

  /** `wait: false` fails at once when an unlock is needed. */
  async function ensureSecurity(profile: string, wait: boolean): Promise<{ ok: true; security: AgentSecurity } | AgentFailure> {
    const r = await deps.security.ensure({ wait, profile, reason: "An agent asks for a profile. The agent rules are in the vault." });
    if (r.ok) return r;
    if (r.code === "unlock_needed") return fail("needs_approval", `${r.message} The user has to unlock it in MintKeep. Nobody was asked. ${STOP}`);
    return asAgentFailure(r);
  }

  /** What the agent sees in its own list. The grant no chat holds goes first, so the chat's own grant replaces it. */
  function grantsOf(who: GrantHolder): Map<string, { until: string; policy?: string }> {
    const served = grants
      .all()
      .filter((g) => g.caller === who.caller && (!g.chat || g.chat === who.chat))
      .sort((a, b) => Number(Boolean(a.chat)) - Number(Boolean(b.chat)));
    return new Map(served.map((g) => [g.profile, { until: g.until, ...(g.policy ? { policy: g.policy } : {}) }]));
  }

  async function list(caller?: string, agentSession?: string): Promise<AgentProfile[]> {
    const s = await deps.snapshot();
    const who = await holder(caller ?? UNKNOWN_AGENT, cleanAgentText(agentSession, MAX_AGENT_SESSION), s.security);
    return agentProfiles({ ...s, grants: grantsOf(who) });
  }

  async function status(name: string, caller?: string, agentSession?: string): Promise<AgentProfile | undefined> {
    return (await list(caller, agentSession)).find((p) => p.name === name);
  }

  /** undefined = go ahead and ask. */
  async function preflight(s: AgentSnapshot, p: ProfileSummary, policy: AgentPolicy, description: string): Promise<string | undefined> {
    const old = await deps.scopedCliProblem();
    if (old) return old;
    // The rest only when getting the credentials needs nobody.
    const now = agentProfiles({ ...s, grants: new Map() }).find((x) => x.name === p.name);
    if (now?.credentials !== "live" && now?.credentials !== "ready") return undefined;
    const r = await deps.scopeCredentials(p.name, { policy: policy.text, seconds: 60, description });
    return r.ok || r.code === "cancelled" || r.code === "timeout" || r.code === "sso_login_required" ? undefined : r.message;
  }

  /** Names only the actions it asked for, never the whole list: any program can use an agent's name. */
  function unattendedHelp(profile: string, o: { caller: string; policy?: AgentPolicy; security: AgentSecurity }): string {
    if (!o.policy || o.policy.wildcardActions.length) return STOP;
    const later =
      "The user can approve and remember it in MintKeep, so the next run gets it without a prompt. That only works when the next run sends the same policy: if this job runs on a schedule and has no policy file, offer in your report to save exactly this policy in a file next to the job's instructions.";
    const gaps = rememberedGaps(o.security, profile, o.caller, o.policy);
    if (!gaps) return `Why: the user has no remembered policy for you on "${profile}" to compare this with. ${later} ${STOP}`;
    const lines = gaps.map((g) => `- ${g.action} on ${g.resources.join(", ")}: ${g.allowedOn.length ? `remembered only on ${g.allowedOn.join(", ")}` : "not remembered"}`);
    const beyond = `Why: this goes beyond what the user remembered for you on "${profile}":\n${lines.join("\n")}\n`;
    if (!gaps.some((g) => g.allowedOn.length)) return `${beyond}${later} ${STOP}`;
    return `${beyond}If the task works with only what's remembered, narrow the policy to that and request again, once. Otherwise stop and report this to the user. ${later}`;
  }

  /**
   * Deny never asks. Wildcard actions always ask, even under an Allow rule. `undo` takes back the grant this yes made.
   */
  async function approve(
    s: AgentSnapshot,
    p: ProfileSummary,
    o: { caller: string; agentSession?: string; sessionName?: string; reason: string | undefined; via: AgentVia; policy?: AgentPolicy; security: AgentSecurity; wait: boolean },
  ): Promise<{ ok: true; reused?: true; line: string; undo: () => void } | AgentFailure> {
    const sessionName = log.nameOf(o.agentSession, o.sessionName);
    const chat = { ...(o.agentSession ? { agentSession: o.agentSession } : {}), ...(sessionName ? { sessionName } : {}) };
    const line = (decision: AgentDecision, note?: string) =>
      log.record({ profile: p.name, caller: o.caller, ...chat, reason: o.reason, ...(o.policy ? { policy: o.policy.text } : {}), ...(note ? { note } : {}), via: o.via, decision });
    const rule = agentRule(o.security, s.meta, p);
    if (rule === "deny") return line("denied"), fail("agent_denied", `The user doesn't allow agents to use "${p.name}".`);
    const wildcards = o.policy?.wildcardActions ?? [];
    const hasWildcards = wildcards.length > 0;
    const who = await holder(o.caller, o.agentSession, o.security);
    const had = grants.find(p.name, who);
    if (had && grantCovers(had, o.policy)) {
      if (o.via === "aws-cli") return log.used(had, o.agentSession), { ok: true, reused: true, line: had.requestId ?? "", undo: nothingToUndo };
      return { ok: true, reused: true, line: line("granted"), undo: nothingToUndo };
    }
    /** A yes without a prompt: a policy is kept as an hour's grant (shown on the row), so the agent's calls can be scoped. */
    const anHour = (decision: "allowed" | "remembered") => {
      const id = line(decision);
      const g = o.policy ? grants.allow(p.name, who, "hour", o.reason, o.policy, chat) : undefined;
      if (g) g.requestId = id;
      return { ok: true as const, line: id, undo: grants.undoOf(g) };
    };
    if (rule === "allow" && !hasWildcards) return anHour("allowed");
    const kept = o.policy && rememberedFor(o.security, p.name, o.caller, o.policy);
    if (kept) {
      deps.security.used(kept);
      return anHour("remembered");
    }
    // Pre-flight, so the user never approves a policy AWS would refuse (or one the role can't scope).
    const problem = o.policy && (await preflight(s, p, o.policy, scopedDescription(o.caller, o.reason, o.agentSession)));
    if (problem) {
      line("failed", problem);
      return fail("failed", `${problem} Nobody was asked.`);
    }
    if (!o.wait) {
      line("waiting");
      deps.waiting?.(p.name, o.caller);
      return fail("needs_approval", `"${p.name}" needs the user's yes and nobody was asked (unattended). ${unattendedHelp(p.name, o)}`);
    }
    const session = profileSession(p.name, s);
    const outcome = await deps.prompts.ask(
      {
        kind: "agent",
        profile: p.name,
        requestedBy: "cli",
        caller: o.caller,
        ...(who.chat ? { chat: who.chat } : {}),
        ...(sessionName ? { sessionName } : {}),
        reason: o.reason,
        ...(o.policy ? { policy: o.policy.text } : {}),
        ...(had?.policy ? { grantedPolicy: had.policy } : {}),
        ...(had ? { grantedAs: had.grant, grantedUntil: had.until } : {}),
        ...(session ? { session } : {}),
      },
      async (answer): Promise<MfaAnswerResult> => {
        if (!isAgentGrant(answer) || (answer === "session" && !session)) {
          return { ok: false, code: "not_found", message: "Choose one of the Allow buttons." };
        }
        // The switch may have gone on while this prompt was open: a whole-profile yes would outlive it.
        if (!o.policy && (await security()).scopedOnly) {
          return { ok: false, code: "not_found", message: "Scoped credentials only is on now. Deny, and the agent can ask again with a policy." };
        }
        // The session's end as it is now: it may have started while this prompt was open.
        const endsBy = answer === "session" ? profileSession(p.name, await deps.snapshot())?.until : undefined;
        // Merged with the grant as it is now: another answer may have changed it while this prompt was open.
        grants.allow(p.name, who, answer, o.reason, o.policy, { endsBy, ...chat });
        return { ok: true };
      },
    );
    if (outcome.ok) {
      const g = grants.get(p.name, who);
      const id = line(APPROVED_DECISION[g?.grant ?? "once"]);
      if (g) g.requestId = id;
      return { ok: true, line: id, undo: grants.undoOf(g) };
    }
    if (outcome.code === "timeout") return line("timeout"), fail("timeout", "Nobody answered in MintKeep in time.");
    line("refused");
    // A no to wildcards is a "name each action": the agent may ask again without them, unlike a plain no.
    if (hasWildcards) {
      return fail("bad_policy", `The user said no to "${p.name}" with wildcard actions (${wildcards.join(", ")}): name each action the task needs and request again. Named actions can also be remembered, so later requests need no prompt.`);
    }
    return fail("agent_denied", `The user said no to "${p.name}".`);
  }

  async function withSignIn(p: ProfileSummary, run: () => Promise<Outcome>): Promise<Outcome> {
    const r = await run();
    if (r.ok || r.code !== "sso_login_required") return r;
    const login = await deps.ssoLogin(ssoTarget((await deps.snapshot()).profiles, p.name));
    return login.ok ? run() : login;
  }

  /**
   * Reuses the cached credentials while the grant and its policy are unchanged and a minute is left. Gives nothing once
   * the grant is taken away, even while STS was answering.
   */
  async function scopedFor(g: AgentGrantEntry): Promise<{ ok: true; credentials: ProcessCredentials } | AgentFailure> {
    const ended = () => fail("agent_denied", `The grant on "${g.profile}" has ended: request access again.`);
    if (!grants.get(g.profile, g)) return ended();
    const now = deps.now();
    const hit = grants.cached(g);
    if (hit?.Expiration && Date.parse(hit.Expiration) - now > 60_000) return { ok: true, credentials: hit };
    const seconds = Math.floor(grantLeft(g, now) / 1000);
    if (seconds < 1) return ended();
    const kept = grants.watch(g.profile, g);
    const r = await deps.scopeCredentials(g.profile, { ...(g.policy ? { policy: g.policy } : {}), seconds, description: scopedDescription(g.caller, g.reason, g.agentSession) });
    if (!kept()) return ended();
    if (!r.ok) return asAgentFailure(r);
    grants.cache(g, r.credentials);
    return { ok: true, credentials: r.credentials };
  }

  const liveGrants = (): AgentGrantEntry[] => grants.all().map((g) => ({ ...g }));

  async function find(name: string): Promise<{ s: AgentSnapshot; p: ProfileSummary } | undefined> {
    const s = await deps.snapshot();
    const p = s.profiles.find((x) => x.name === name);
    return p && { s, p };
  }

  return {
    list,
    status,

    /** Answers with the profile's new status, never the credentials. */
    async request(name: string, o: { caller?: string; agentSession?: string; sessionName?: string; reason?: string; policy?: string; wait?: boolean }): Promise<AgentResult> {
      const wait = o.wait !== false;
      let policy: AgentPolicy | undefined;
      if (o.policy !== undefined) {
        const checked = checkPolicy(o.policy);
        if (!checked.ok) return fail("bad_policy", `${checked.message} Nobody was asked: fix the policy and request again.`);
        policy = checked.policy;
      }
      if (!(await find(name))) return notFound(name);
      const caller = o.caller ?? UNKNOWN_AGENT;
      const agentSession = cleanAgentText(o.agentSession, MAX_AGENT_SESSION);
      const sessionName = cleanAgentText(o.sessionName, MAX_AGENT_SESSION_NAME);
      const reason = cleanAgentText(o.reason, MAX_AGENT_REASON);
      const chat = { ...(agentSession ? { agentSession } : {}), ...(sessionName ? { sessionName } : {}) };
      const sec = await ensureSecurity(name, wait);
      if (!sec.ok) {
        if (sec.code === "needs_approval") {
          log.record({ profile: name, caller, ...chat, ...(reason ? { reason } : {}), ...(policy ? { policy: policy.text } : {}), note: needsYouTo("unlock the vault"), via: "request", decision: "waiting" });
          deps.waiting?.(name, caller);
        }
        return sec;
      }
      const only = sec.security.scopedOnly;
      if (only && !policy) {
        return fail(
          "bad_policy",
          `The user lets agents have scoped credentials only: add a policy (--policy, or "policy" in request_access) naming just the actions and resources this task needs. Nobody was asked.`,
        );
      }
      // Read after the unlock: it changes what the profile needs.
      const found = await find(name);
      if (!found) return notFound(name);
      const { s, p } = found;
      if (policy && !p.canOpenConsole) {
        const or = only ? "Ask the user to move its keys into the vault." : "Request it without a policy, or ask the user to move its keys into the vault.";
        return fail("failed", `"${name}" can't be scoped: MintKeep scopes vault, SSO and role profiles only. ${or}`);
      }
      const who = await holder(caller, agentSession, sec.security);
      const hadScoped = !!grants.get(name, who)?.policy;
      const ok = await approve(s, p, { caller, ...chat, reason, via: "request", ...(policy ? { policy } : {}), security: sec.security, wait });
      if (!ok.ok) return ok;
      const { undo } = ok;
      const needsUser = (what: string) => {
        log.failLine(ok.line, needsYouTo(what), "waiting");
        deps.waiting?.(name, caller);
        return fail("needs_approval", `"${name}" needs the user to ${what} in MintKeep, and nobody was asked (unattended). ${STOP}`);
      };
      // Profiles the app can't get credentials for (plain keys, another tool's command) are as ready as they get.
      if (p.canOpenConsole) {
        // Unattended: an unlock, MFA code or sign-in needs a person, so it fails now instead of waiting.
        const step = wait ? undefined : agentProfiles({ ...s, security: sec.security, grants: new Map() }).find((x) => x.name === name)?.credentials;
        if (step === "needs-unlock" || step === "needs-mfa" || step === "signed-out") {
          undo();
          return needsUser(step === "needs-unlock" ? "unlock the vault" : step === "needs-mfa" ? "enter an MFA code" : "sign in to SSO");
        }
        // A yes isn't access until the profile has credentials: held back till then, and dropped if that fails.
        const failed = !ok.reused && grants.get(name, who) ? grants.hold(name, who) : undefined;
        const start = () => deps.startSession(name);
        // Unattended never signs in: the browser would open and wait for nobody.
        // A throw is a failure too: it must not leave a usable grant that no row shows.
        const r = await (wait ? withSignIn(p, start) : start()).catch(() => fail("failed", `Couldn't start a session for "${name}".`));
        if (!r.ok) {
          if (failed?.()) undo();
          if (!wait && r.code === "sso_login_required") return needsUser("sign in to SSO");
          log.failLine(ok.line, r.message);
          return asAgentFailure(r);
        }
        grants.show(name, who);
        // A session grant ends with the session that just started (an SSO sign-in can end before the 12-hour cap).
        const g = grants.find(name, who);
        if (g?.grant === "session") g.until = earlier(g.until, profileSession(name, await deps.snapshot())?.until);
        deps.onChange?.();
      }
      // Scoped: the companion profile, and the credentials now, so a problem (a missing permission, an old CLI)
      // shows here and not at the agent's first `aws` call.
      const g = grants.find(name, who);
      if (g && (g.policy || only)) {
        const c = await deps.ensureCompanion(name);
        const sc = c.ok ? await scopedFor(g) : fail("failed", c.message);
        if (!sc.ok) {
          // The yes got the agent nothing: no grant from it (the one it had stays) and its line says why.
          undo();
          log.failLine(ok.line, sc.message);
          return sc;
        }
      }
      const after = await status(name, o.caller, agentSession);
      if (!after) return notFound(name);
      if (!after.useProfile) return fail("failed", `"${name}" still can't be used: ${after.next ?? "MintKeep can't tell why"}.`);
      const grew = !ok.reused && hadScoped && !!policy;
      return { ok: true, profile: after, ...(ok.reused ? { reused: true as const } : {}), ...(grew ? { grew: true as const } : {}) };
    },

    /** A vault profile's `credential_process` call made by an agent. */
    async gate(name: string, caller: string, agentSession?: string): Promise<{ ok: true } | AgentFailure> {
      const found = await find(name);
      if (!found) return notFound(name);
      // shortcut: an AWS CLI's credential_process can't say it's unattended, so this waits for the user like before.
      const sec = await ensureSecurity(name, true);
      if (!sec.ok) return sec;
      // Never the profile's own credentials when scoped only is on: the agent asks with a policy and uses the companion.
      if (sec.security.scopedOnly) {
        log.record({ profile: name, caller, ...(agentSession ? { agentSession } : {}), via: "aws-cli", decision: "denied" });
        return fail(
          "agent_denied",
          `The user lets agents have scoped credentials only: run \`mintkeep request --profile ${name} --policy …\`, then use --profile ${companionName(name)}.`,
        );
      }
      const r = await approve(found.s, found.p, { caller, ...(agentSession ? { agentSession } : {}), reason: undefined, via: "aws-cli", security: sec.security, wait: true });
      return r.ok ? { ok: true } : r;
    },

    async openConsole(name: string, o: { service?: string; caller?: string }): Promise<{ ok: true } | AgentFailure> {
      const found = await find(name);
      if (!found) return notFound(name);
      const { s, p } = found;
      const sec = await ensureSecurity(name, true);
      if (!sec.ok) return sec;
      const rule = agentRule(sec.security, s.meta, p);
      const caller = o.caller ?? UNKNOWN_AGENT;
      const line = (decision: AgentDecision) => log.record({ profile: p.name, caller, via: "console", decision });
      if (rule === "deny") return line("denied"), fail("agent_denied", `The user doesn't allow agents to use "${p.name}".`);
      let destination: string | undefined;
      let label: string | undefined;
      if (o.service) {
        const service = serviceById(o.service.toLowerCase());
        if (!service) return fail("failed", `Unknown service "${o.service}".`);
        destination = service.id === "home" ? undefined : serviceUrl(service, p.partition, p.region);
        label = service.id === "home" ? undefined : service.name;
      }
      line(rule === "allow" ? "allowed" : grants.all().some((g) => g.profile === p.name && g.caller === caller) ? "granted" : "opened");
      const r = await withSignIn(p, () => deps.openConsole({ profile: name, destination, label }));
      return r.ok ? { ok: true } : asAgentFailure(r);
    },

    requests: log.requests,
    seen: log.seen,
    blocked: log.blocked,
    grants: liveGrants,

    state: (security: AgentSecurity | undefined): AgentsState => ({
      defaultRule: security?.defaultRule ?? DEFAULT_AGENT_RULE,
      security: security ?? null,
      requests: log.requests(),
      blocked: log.blocked(),
      edits: log.edits(),
      grants: liveGrants(),
    }),

    async editProblem(touches: Touch[]): Promise<string | undefined> {
      if (!touches.length) return undefined;
      const known = await deps.security.ensure({ wait: true, profile: "", requestedBy: "app", reason: "An agent's change to your profiles" });
      if (!known.ok) return `MintKeep needs the agent rules from the vault to check this change (${known.message}).`;
      return editProblem(known.security, await deps.snapshot(), grants.all(), touches);
    },

    recordEdit: log.recordEdit,
    recordBlock: log.recordBlock,
    policyText: log.policyText,
    blockedCommand: log.blockedCommand,

    /**
     * An agent that the env doesn't name (an MCP client without a marker) gets the newest grant: the user allowed every
     * grant, and each is scoped.
     */
    async scopedCredentials(name: string, caller?: string, agentSession?: string): Promise<{ ok: true; credentials: ProcessCredentials } | AgentFailure> {
      const sec = await security();
      const found = await find(name);
      if (!found) return notFound(name);
      // A rule set to Deny after the yes cuts the grant off too.
      if (agentRule(sec, found.s.meta, found.p) === "deny") {
        log.record({ profile: name, caller: caller ?? UNKNOWN_AGENT, via: "aws-cli", decision: "denied" });
        return fail("agent_denied", `The user doesn't allow agents to use "${name}".`);
      }
      const chat = cleanAgentText(agentSession, MAX_AGENT_SESSION);
      let g = caller ? grants.find(name, await holder(caller, chat, sec)) : undefined;
      if (!g && (!caller || caller === UNKNOWN_AGENT)) g = grants.all().filter((x) => x.profile === name).sort((a, b) => b.at.localeCompare(a.at))[0];
      if (!g) {
        return fail("agent_denied", `There's no live grant on "${name}": run \`mintkeep request --profile ${name} --policy …\` first (it may have ended).`);
      }
      const r = await scopedFor(g);
      if (r.ok) log.used(g, chat);
      return r;
    },

    endGrant: (profile: string, caller: string, chat?: string): boolean => grants.end((g) => g.profile === profile && g.caller === caller && g.chat === chat),

    endProfileGrants(profile: string) {
      grants.end((g) => g.profile === profile);
    },

    endWholeGrants() {
      grants.end((g) => !g.policy);
    },

    clearGrants() {
      grants.end(() => true);
    },
  };
}

export type Agents = ReturnType<typeof createAgents>;
