import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { blockedRequests, cleanAgentText, lineGrant, redactGuardText, type AgentGrantEntry, type AgentProfile } from "../../shared/agents";
import { checkPolicy, policyCovers } from "../../shared/agentPolicy";
import { DEFAULT_SECURITY, type AgentSecurity, type RememberedApproval } from "../../shared/agentSecurity";
import type { ActiveSession, OpenConsoleRequest, SsoLoginResult, SsoLoginTarget, LegacySsoSummary, SsoSessionSummary, VaultStatus } from "../../shared/types";
import { parseProfiles } from "../awsConfig/profiles";
import { emptyMeta, parseMeta, type AppMeta } from "../meta";
import { createPrompts } from "../sessions/prompts";
import { profileSession } from "./status";
import { agentCaller, agentProfiles, agentRule, createAgents, type AgentsDeps, type AgentSnapshot, type ScopeResult } from ".";
import { agentSession, withoutAgentMarkers } from "./callers";
import { answerAction } from "./actions";
import { ISSUES_URL } from "../../shared/agentActions";
import type { ApiRequestHandlers } from "../../shared/api";

const FIXTURES = join(import.meta.dir, "../../../tests/fixtures");
const parsed = parseProfiles(readFileSync(join(FIXTURES, "aws-config"), "utf8"), readFileSync(join(FIXTURES, "aws-credentials"), "utf8"));
const profiles = parsed.profiles;
const SIGNED_IN: SsoSessionSummary = { name: "acme", login: { status: "signed-in", expiresAt: "2030-01-01T08:00:00.000Z" }, profileCount: 4 };
const SIGNED_OUT: SsoSessionSummary = { name: "acme", login: { status: "signed-out" }, profileCount: 4 };
const LEGACY: LegacySsoSummary[] = [
  { startUrl: "https://legacy.awsapps.com/start", region: "us-west-2", login: { status: "signed-in", expiresAt: "2030-01-01T09:00:00.000Z" }, profiles: ["legacy-sso"] },
];

const security = (o: Partial<AgentSecurity> = {}): AgentSecurity => ({ ...DEFAULT_SECURITY, scopedOnly: false, ...o });

function view(o: { meta?: AppMeta; security?: Partial<AgentSecurity>; sessions?: ActiveSession[]; sso?: SsoSessionSummary; vault?: VaultStatus; grants?: Map<string, { until: string; policy?: string }> } = {}) {
  const list = agentProfiles({
    profiles,
    meta: o.meta ?? emptyMeta(),
    security: security(o.security),
    sessions: o.sessions ?? [],
    ssoSessions: [o.sso ?? SIGNED_IN],
    legacySso: LEGACY,
    vault: o.vault ?? "locked",
    grants: o.grants ?? new Map(),
  });
  return (name: string) => list.find((p) => p.name === name)!;
}

describe("agentCaller", () => {
  test("known markers, MINTKEEP_AGENT first, nothing for the user's own terminal", () => {
    expect(agentCaller({ CLAUDECODE: "1" })).toBe("Claude Code");
    expect(agentCaller({ GEMINI_CLI: "1" })).toBe("Gemini CLI");
    expect(agentCaller({ CODEX_SANDBOX: "seatbelt" })).toBe("Codex");
    expect(agentCaller({ MINTKEEP_AGENT: "  My\nBot  ", CLAUDECODE: "1" })).toBe("My Bot");
    expect(agentCaller({ CLAUDECODE: "0", PATH: "/usr/bin" })).toBeUndefined();
    expect(agentCaller({})).toBeUndefined();
    expect(agentCaller({ AMP_THREAD_ID: "T-1" })).toBe("Amp");
    expect(agentCaller({ GOOSE_SESSION_ID: "g" })).toBe("Goose");
    expect(agentCaller({ CODEX_THREAD_ID: "t" })).toBe("Codex");
    expect(agentCaller({ CLAUDE_CODE_SESSION_ID: "s" })).toBe("Claude Code");
  });

  test("agentSession: the agent's chat ID from its own vars, cleaned and capped", () => {
    expect(agentSession({ CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "6f1c-77" })).toBe("6f1c-77");
    expect(agentSession({ CODEX_SANDBOX: "seatbelt", CODEX_THREAD_ID: "t-1" })).toBe("t-1");
    expect(agentSession({ AMP_THREAD_ID: "T-0a\n1" })).toBe("T-0a 1");
    expect(agentSession({ CLAUDECODE: "1" })).toBeUndefined();
    expect(agentSession({ CLAUDECODE: "1", CODEX_THREAD_ID: "t" })).toBeUndefined();
    expect(agentSession({ MINTKEEP_AGENT: "Bot", CLAUDE_CODE_SESSION_ID: "s" })).toBeUndefined();
    expect(agentSession({ GOOSE_SESSION_ID: "x".repeat(100) })).toHaveLength(64);
  });

  test("withoutAgentMarkers: the app the command starts doesn't count as the agent", () => {
    const env = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "s", CODEX_SANDBOX: "x", CODEX_THREAD_ID: "t", AMP_THREAD_ID: "a", GOOSE_SESSION_ID: "g", GEMINI_CLI: "1", CURSOR_AGENT: "1", MINTKEEP_AGENT: "Bot", PATH: "/usr/bin" };
    const clean = withoutAgentMarkers(env);
    expect(clean as Record<string, string>).toEqual({ PATH: "/usr/bin" });
    expect(agentCaller(clean)).toBeUndefined();
    expect(env.CLAUDECODE).toBe("1");
  });

  test("cleanAgentText drops control and bidi characters and caps the length", () => {
    expect(cleanAgentText("a‮b\u0007c", 10)).toBe("a b c");
    expect(cleanAgentText("x".repeat(20), 5)).toBe("xxxxx");
    expect(cleanAgentText("  \n ", 5)).toBeUndefined();
  });
});

describe("agentRule", () => {
  test("profile, else its group (by account or its own), else the default, else Ask", () => {
    const meta = parseMeta(
      JSON.stringify({
        version: 1,
        groups: [{ id: "g1", name: "Prod" }, { id: "g2", name: "Dev" }],
        accounts: { "111111111111": { group: "g1" } },
        profiles: { tooling: { group: "g2" } },
      }),
    );
    const sec = security({ defaultRule: "allow", groups: { g1: "deny" }, profiles: { "prod-readonly": "allow" } });
    const p = (name: string) => profiles.find((x) => x.name === name)!;
    expect(agentRule(sec, meta, p("prod-readonly"))).toBe("allow");
    expect(agentRule(sec, meta, p("prod-admin"))).toBe("deny");
    expect(agentRule(sec, meta, p("tooling"))).toBe("allow");
    expect(agentRule(security(), emptyMeta(), p("tooling"))).toBe("ask");
    // Rules in meta.json count for nothing.
    const old = parseMeta(JSON.stringify({ version: 1, agentDefault: "allow", profiles: { tooling: { agent: "allow" } } }));
    expect(old).toEqual(emptyMeta());
  });
});

describe("agentProfiles", () => {
  test("where each kind's credentials stand, with the vault locked and SSO signed in", () => {
    const p = view();
    expect(p("prod-admin")).toMatchObject({ credentials: "ready", expiresAt: "2030-01-01T08:00:00.000Z", access: "ask" });
    expect(p("prod-admin").useProfile).toBeUndefined();
    expect(p("dev-user")).toMatchObject({ credentials: "needs-unlock" });
    expect(p("dev-admin")).toMatchObject({ credentials: "needs-unlock" }); // a role
    expect(p("ci-deployer")).toMatchObject({ credentials: "ready" }); // a role on plain keys in the credentials file
    expect(p("tooling")).toMatchObject({ credentials: "unknown" }); // credential_process
    expect(p("legacy-sso")).toMatchObject({ credentials: "ready", expiresAt: "2030-01-01T09:00:00.000Z" }); // token by start URL
    expect(p("prod-admin").next).toBe("request access so the user can allow it");
  });

  test("signed out, unlocked, no vault, live sessions", () => {
    expect(view({ sso: SIGNED_OUT })("staging-dev")).toMatchObject({ credentials: "signed-out" });
    expect(view({ vault: "unlocked" })("dev-user")).toMatchObject({ credentials: "needs-mfa" });
    expect(view({ vault: "none" })("dev-user")).toMatchObject({ credentials: "unavailable" });
    const live = view({ sessions: [{ profile: "dev-user", expiresAt: "2030-01-01T00:00:00.000Z" }] });
    expect(live("dev-user")).toMatchObject({ credentials: "live", expiresAt: "2030-01-01T00:00:00.000Z" });
    // The role on it: the CLI assumes it with the user's live session, no prompt.
    expect(live("dev-admin")).toMatchObject({ credentials: "ready" });
  });

  test("useProfile only when access (Allow, or a grant) and credentials need nobody; else next", () => {
    const p = view({ security: { profiles: { "prod-admin": "allow", "dev-user": "allow", tooling: "deny" } }, grants: new Map([["staging-dev", { until: "2030-01-01T00:10:00.000Z" }]]) });
    expect(p("prod-admin")).toMatchObject({ access: "allowed", useProfile: "prod-admin" });
    expect(p("prod-admin").next).toBeUndefined();
    expect(p("staging-dev")).toMatchObject({ access: "granted", grantedUntil: "2030-01-01T00:10:00.000Z", useProfile: "staging-dev" });
    expect(p("dev-user")).toMatchObject({ access: "allowed", next: expect.stringContaining("unlocks the vault") });
    expect(p("dev-user").useProfile).toBeUndefined();
    expect(p("tooling")).toMatchObject({ access: "denied", next: expect.stringContaining("don't ask") });
    expect(p("tooling").useProfile).toBeUndefined();
  });

  test("names, groups and notes from the app; never anything secret", () => {
    const meta = parseMeta(readFileSync(join(FIXTURES, "meta.json"), "utf8"));
    const all = agentProfiles({ profiles, meta, security: security(), sessions: [], ssoSessions: [SIGNED_IN], legacySso: LEGACY, vault: "unlocked", grants: new Map() });
    const text = JSON.stringify(all);
    for (const secret of ["SecretAccessKey", "SessionToken", "AccessKeyId", "aws_secret_access_key", "AKIA", "fixture-fake"]) expect(text).not.toContain(secret);
    const named = all.find((p) => p.accountName);
    expect(named?.accountId).toBeDefined();
    const keys = new Set(all.flatMap((p) => Object.keys(p)));
    const allowed: (keyof AgentProfile)[] = [
      "name", "accountId", "accountName", "roleName", "region", "partition", "group", "note",
      "access", "grantedUntil", "grantedPolicy", "useProfile", "credentials", "expiresAt", "next",
    ];
    expect([...keys].filter((k) => !allowed.includes(k as keyof AgentProfile))).toEqual([]);
  });
});

function harness(
  o: {
    meta?: AppMeta;
    security?: Partial<AgentSecurity>;
    startResults?: ({ ok: true } | { ok: false; code: string; message: string })[];
    timeoutMs?: number;
    onChange?: () => void;
    scopedOnly?: boolean;
    perChat?: boolean;
    scopeResults?: ScopeResult[];
    companion?: { ok: true; name: string } | { ok: false; message: string };
    scopedCliProblem?: string;
    ssoLogin?: () => Promise<SsoLoginResult>;
  } = {},
) {
  let t = Date.parse("2030-01-01T00:00:00Z");
  const started: string[] = [];
  const opened: OpenConsoleRequest[] = [];
  const logins: SsoLoginTarget[] = [];
  const prompts = createPrompts({ onChange: () => undefined, timeoutMs: o.timeoutMs });
  const results = [...(o.startResults ?? [])];
  const sessions: ActiveSession[] = [];
  const scopes: { profile: string; policy?: string; seconds: number; description: string }[] = [];
  const companions: string[] = [];
  const scopeResults = [...(o.scopeResults ?? [])];
  const sec = security({ scopedOnly: o.scopedOnly ?? false, perChat: o.perChat ?? true, ...o.security });
  const used: RememberedApproval[] = [];
  const waiting: string[] = [];
  const deps: AgentsDeps = {
    snapshot: async (): Promise<AgentSnapshot> => ({ profiles, meta: o.meta ?? emptyMeta(), security: sec, sessions, ssoSessions: [SIGNED_IN], legacySso: LEGACY, vault: "locked" }),
    prompts,
    async startSession(profile) {
      started.push(profile);
      const r = results.shift() ?? { ok: true };
      if (r.ok) sessions.push({ profile, expiresAt: new Date(t + 3_600_000).toISOString() });
      return r;
    },
    async openConsole(req) {
      opened.push(req);
      return { ok: true };
    },
    async ssoLogin(target) {
      logins.push(target);
      return o.ssoLogin?.() ?? { ok: true };
    },
    now: () => t,
    onChange: o.onChange,
    security: { get: async () => sec, ensure: async () => ({ ok: true, security: sec }), used: (r) => void used.push(r) },
    waiting: (profile, caller) => void waiting.push(`${caller}:${profile}`),
    async scopeCredentials(profile, s) {
      scopes.push({ profile, ...s });
      return (
        scopeResults.shift() ?? {
          ok: true,
          credentials: { Version: 1, AccessKeyId: `ASIASCOPED${scopes.length}`, SecretAccessKey: "s", SessionToken: "t", Expiration: new Date(t + s.seconds * 1000).toISOString() },
        }
      );
    },
    scopedCliProblem: async () => o.scopedCliProblem,
    async ensureCompanion(profile) {
      companions.push(profile);
      return o.companion ?? { ok: true, name: `${profile}.agent` };
    },
  };
  const agents = createAgents(deps);
  const prompt = async () => {
    for (let i = 0; i < 50; i++) {
      const p = prompts.list().find((x) => x.kind === "agent");
      if (p) return p;
      await Bun.sleep(1);
    }
    throw new Error("no agent prompt");
  };
  return { agents, deps, sec, used, waiting, prompts, prompt, started, opened, logins, scopes, companions, advance: (ms: number) => (t += ms) };
}

const allow = (name: string, rule: "allow" | "ask" | "deny" = "allow"): Partial<AgentSecurity> => ({ profiles: { [name]: rule } });

describe("createAgents", () => {
  test("Allow: no prompt, the session starts, the answer is the new status", async () => {
    let changes = 0;
    const h = harness({ security: allow("dev-user"), onChange: () => changes++ });
    const r = await h.agents.request("dev-user", { caller: "Claude Code" });
    expect(r).toMatchObject({ ok: true, profile: { name: "dev-user", credentials: "live", useProfile: "dev-user" } });
    expect(h.started).toEqual(["dev-user"]);
    expect(changes).toBe(2);
    expect(h.prompts.list()).toEqual([]);
  });

  test("Deny: refused without asking or starting anything", async () => {
    const h = harness({ security: allow("prod-admin", "deny") });
    expect(await h.agents.request("prod-admin", {})).toMatchObject({ ok: false, code: "agent_denied" });
    expect(await h.agents.gate("prod-admin", "Codex")).toMatchObject({ ok: false, code: "agent_denied" });
    expect(await h.agents.openConsole("prod-admin", {})).toMatchObject({ ok: false, code: "agent_denied" });
    expect(h.started).toEqual([]);
    expect(h.opened).toEqual([]);
  });

  test("Ask: the prompt names the agent and its reason; Allow once lasts 10 minutes, then it asks again", async () => {
    const h = harness();
    const pending = h.agents.request("prod-admin", { caller: "Claude Code", reason: "List the‮ S3 buckets" });
    const p = await h.prompt();
    expect(p).toMatchObject({ kind: "agent", profile: "prod-admin", requestedBy: "cli", caller: "Claude Code", reason: "List the S3 buckets" });
    expect(await h.prompts.answer(p.id, "forever")).toMatchObject({ ok: false });
    expect(await h.prompts.answer(p.id, "once")).toEqual({ ok: true });
    expect(await pending).toMatchObject({ ok: true, profile: { access: "granted", useProfile: expect.any(String) } });

    h.advance(9 * 60_000);
    expect(await h.agents.request("prod-admin", { caller: "Claude Code" })).toMatchObject({ ok: true });
    expect(await h.agents.gate("prod-admin", "Claude Code")).toEqual({ ok: true });
    expect(h.agents.requests()[0]).toMatchObject({ via: "request", decision: "granted" });
    expect(h.agents.grants()[0]?.usedAt).toBe("2030-01-01T00:09:00.000Z");
    h.advance(2 * 60_000);
    expect((await h.agents.status("prod-admin", "Claude Code"))?.access).toBe("ask");
    const again = h.agents.gate("prod-admin", "Claude Code");
    const p2 = await h.prompt();
    expect(p2.reason).toBeUndefined();
    await h.prompts.answer(p2.id, "hour");
    expect(await again).toEqual({ ok: true });
    h.advance(59 * 60_000);
    expect((await h.agents.status("prod-admin", "Claude Code"))?.access).toBe("granted");
    h.agents.clearGrants();
    expect((await h.agents.status("prod-admin", "Claude Code"))?.access).toBe("ask");
  });

  test("grants are per agent: another agent gets its own prompt and sees no grant", async () => {
    const h = harness();
    const first = h.agents.request("prod-admin", { caller: "Claude Code", reason: "List buckets" });
    await h.prompts.answer((await h.prompt()).id, "once");
    await first;
    expect((await h.agents.status("prod-admin", "Claude Code"))?.access).toBe("granted");
    expect((await h.agents.status("prod-admin", "Codex"))?.access).toBe("ask");
    expect((await h.agents.list())?.find((p) => p.name === "prod-admin")?.access).toBe("ask");

    h.advance(60_000);
    const second = h.agents.gate("prod-admin", "Codex");
    const asked = await h.prompt();
    expect(asked.caller).toBe("Codex");
    await h.prompts.answer(asked.id, "hour");
    expect(await second).toEqual({ ok: true });

    const live = h.agents.grants();
    expect(live.map(({ caller, grant, reason }) => ({ caller, grant, reason }))).toEqual([
      { caller: "Codex", grant: "hour", reason: undefined },
      { caller: "Claude Code", grant: "once", reason: "List buckets" },
    ]);
    expect(live[1]).toMatchObject({ profile: "prod-admin", at: "2030-01-01T00:00:00.000Z" });
    expect(Date.parse(live[1]!.until) - Date.parse(live[1]!.at)).toBe(10 * 60_000);
    expect(Object.keys(live[0]!)).not.toContain("reason");
    const lines = h.agents.requests();
    expect(lines.find((r) => r.id === live[0]!.requestId)).toMatchObject({ caller: "Codex", decision: "approved-hour", via: "aws-cli" });
    expect(lines.find((r) => r.id === live[1]!.requestId)).toMatchObject({ caller: "Claude Code", decision: "approved-once", via: "request" });

    h.advance(10 * 60_000);
    expect(h.agents.grants().map((g) => g.caller)).toEqual(["Codex"]);
  });

  test("two agents asking at once get a prompt each: a yes to one isn't a yes to the other", async () => {
    const h = harness();
    const claude = h.agents.gate("prod-admin", "Claude Code");
    const codex = h.agents.gate("prod-admin", "Codex");
    await h.prompt();
    expect(h.prompts.list().map((p) => p.caller)).toEqual(["Claude Code", "Codex"]);
    await h.prompts.answer(h.prompts.list()[0]!.id, "once");
    expect(await claude).toEqual({ ok: true });
    expect(h.prompts.list().map((p) => p.caller)).toEqual(["Codex"]);
    expect(h.agents.grants().map((g) => g.caller)).toEqual(["Claude Code"]);
    h.prompts.cancel((await h.prompt()).id);
    expect(await codex).toMatchObject({ ok: false, code: "agent_denied" });
  });

  test("one agent asking twice at once shares a prompt; both lines say what the user chose", async () => {
    const h = harness();
    const first = h.agents.gate("prod-admin", "Codex");
    const second = h.agents.request("prod-admin", { caller: "Codex", reason: "List buckets" });
    await h.prompt();
    expect(h.prompts.list().length).toBe(1);
    await h.prompts.answer((await h.prompt()).id, "hour");
    expect(await first).toEqual({ ok: true });
    expect(await second).toMatchObject({ ok: true });
    expect(h.agents.requests().map((r) => r.decision)).toEqual(["approved-hour", "approved-hour"]);
  });

  test("ending a grant from the row: that agent asks again, others keep theirs; lock ends all", async () => {
    let changes = 0;
    const h = harness({ onChange: () => changes++ });
    for (const caller of ["Claude Code", "Codex"]) {
      const r = h.agents.request("prod-admin", { caller });
      await h.prompts.answer((await h.prompt()).id, "once");
      await r;
    }
    changes = 0;
    expect(h.agents.endGrant("prod-admin", "Claude Code")).toBe(true);
    expect(changes).toBe(1);
    expect(h.agents.endGrant("prod-admin", "Claude Code")).toBe(false);
    expect(changes).toBe(1);
    expect(h.agents.grants().map((g) => g.caller)).toEqual(["Codex"]);
    expect(await h.agents.gate("prod-admin", "Codex")).toEqual({ ok: true });
    const again = h.agents.gate("prod-admin", "Claude Code");
    h.prompts.cancel((await h.prompt()).id);
    expect(await again).toMatchObject({ ok: false, code: "agent_denied" });
    h.agents.clearGrants();
    expect(h.agents.grants()).toEqual([]);
    expect(changes).toBeGreaterThan(1);
  });

  test("stopping a profile's session ends every agent's grant on it, not on other profiles", async () => {
    const h = harness();
    for (const [profile, caller] of [["prod-admin", "Claude Code"], ["prod-admin", "Codex"], ["dev-user", "Codex"]] as const) {
      const r = h.agents.request(profile, { caller });
      await h.prompts.answer((await h.prompt()).id, "once");
      await r;
    }
    h.agents.endProfileGrants("prod-admin");
    expect(h.agents.grants().map((g) => `${g.profile}/${g.caller}`)).toEqual(["dev-user/Codex"]);
  });

  test("Deny in the prompt, nobody answering, an unknown profile", async () => {
    const h = harness({ timeoutMs: 30 });
    const pending = h.agents.request("prod-admin", {});
    h.prompts.cancel((await h.prompt()).id);
    expect(await pending).toMatchObject({ ok: false, code: "agent_denied" });
    expect(await h.agents.request("prod-admin", {})).toMatchObject({ ok: false, code: "timeout" });
    expect(await h.agents.request("nope", {})).toMatchObject({ ok: false, code: "not_found" });
    expect(await h.agents.status("nope")).toBeUndefined();
    expect(h.started).toEqual([]);
  });

  test("an expired SSO sign-in signs in and starts again; a cancelled unlock is a no", async () => {
    const h = harness({
      security: { defaultRule: "allow" },
      startResults: [{ ok: false, code: "sso_login_required", message: "expired" }, { ok: true }, { ok: false, code: "cancelled", message: "Unlock cancelled." }],
    });
    expect(await h.agents.request("staging-dev", {})).toMatchObject({ ok: true });
    expect(h.logins).toEqual([{ session: "acme" }]);
    expect(h.started).toEqual(["staging-dev", "staging-dev"]);
    expect(await h.agents.request("dev-user", {})).toMatchObject({ ok: false, code: "agent_denied", message: "The user cancelled." });
  });

  test("a yes is no grant until the SSO sign-in is done; a cancelled sign-in leaves none", async () => {
    let finish!: (r: SsoLoginResult) => void;
    const expired = { ok: false as const, code: "sso_login_required", message: "expired" };
    const h = harness({ startResults: [expired, expired], ssoLogin: () => new Promise((r) => (finish = r)) });
    const signingIn = async (n: number) => {
      while (h.logins.length < n) await Bun.sleep(1);
      expect(h.agents.grants()).toEqual([]);
      expect((await h.agents.status("staging-dev", "Claude Code"))?.access).toBe("ask");
    };

    const first = h.agents.request("staging-dev", { caller: "Claude Code" });
    await h.prompts.answer((await h.prompt()).id, "hour");
    await signingIn(1);
    finish({ ok: false, code: "cancelled", message: "Sign-in cancelled." });
    expect(await first).toMatchObject({ ok: false, code: "agent_denied" });
    expect(h.agents.grants()).toEqual([]);
    expect(h.agents.requests()[0]).toMatchObject({ decision: "failed", note: "Sign-in cancelled." });

    const second = h.agents.request("staging-dev", { caller: "Claude Code" });
    await h.prompts.answer((await h.prompt()).id, "hour");
    await signingIn(2);
    finish({ ok: true });
    expect(await second).toMatchObject({ ok: true });
    expect(h.agents.grants().map((g) => g.caller)).toEqual(["Claude Code"]);
  });

  test("per-chat grants: a chat's yes isn't access in its list while it signs in, also when another chat has a grant", async () => {
    let finish: (r: SsoLoginResult) => void = () => undefined;
    const expired = { ok: false as const, code: "sso_login_required", message: "expired" };
    const h = harness({ startResults: [{ ok: true }, expired], ssoLogin: () => new Promise((r) => (finish = r)) });
    const first = h.agents.request("staging-dev", { caller: "Claude Code", agentSession: "chat-1" });
    await h.prompts.answer((await h.prompt()).id, "hour");
    expect(await first).toMatchObject({ ok: true });
    const second = h.agents.request("staging-dev", { caller: "Claude Code", agentSession: "chat-2" });
    await h.prompts.answer((await h.prompt()).id, "hour");
    while (h.logins.length < 1) await Bun.sleep(1);
    expect(await h.agents.status("staging-dev", "Claude Code", "chat-2")).toMatchObject({ access: "ask" });
    expect(await h.agents.status("staging-dev", "Claude Code", "chat-1")).toMatchObject({ access: "granted" });
    finish({ ok: true });
    expect(await second).toMatchObject({ ok: true });
    expect(await h.agents.status("staging-dev", "Claude Code", "chat-2")).toMatchObject({ access: "granted" });
  });

  test("a second request while the first signs in: success shows the grant to both; one failure doesn't drop it", async () => {
    const finish: ((r: SsoLoginResult) => void)[] = [];
    const expired = { ok: false as const, code: "sso_login_required", message: "expired" };
    const cancelled = { ok: false as const, code: "cancelled" as const, message: "Sign-in cancelled." };
    const signingIn = () => new Promise<SsoLoginResult>((r) => finish.push(r));
    const until = async (n: number) => {
      while (finish.length < n) await Bun.sleep(1);
    };

    // The second request reuses the held grant and its session starts first.
    const a = harness({ startResults: [expired], ssoLogin: signingIn });
    const first = a.agents.request("staging-dev", { caller: "Codex" });
    await a.prompts.answer((await a.prompt()).id, "hour");
    await until(1);
    expect(await a.agents.request("staging-dev", { caller: "Codex" })).toMatchObject({ ok: true, reused: true });
    finish[0]!(cancelled);
    expect(await first).toMatchObject({ ok: false });
    expect(a.agents.grants().map((g) => g.caller)).toEqual(["Codex"]);

    // Both were asked and both wait: the grant goes only when the last one fails.
    finish.length = 0;
    const b = harness({ startResults: [expired, expired], ssoLogin: signingIn });
    const one = b.agents.request("staging-dev", { caller: "Codex" });
    const two = b.agents.request("staging-dev", { caller: "Codex" });
    while (b.prompts.list().length < 1) await Bun.sleep(1);
    await b.prompts.answer(b.prompts.list()[0]!.id, "hour");
    while (finish.length < 2) {
      const next = b.prompts.list()[0];
      if (next) await b.prompts.answer(next.id, "hour");
      await Bun.sleep(1);
    }
    finish[0]!(cancelled);
    finish[1]!(cancelled);
    expect(await Promise.all([one, two])).toMatchObject([{ ok: false }, { ok: false }]);
    expect(b.agents.grants()).toEqual([]);
    expect((await b.agents.status("staging-dev", "Codex"))?.access).toBe("ask");
  });

  test("a session start that throws leaves no hidden grant", async () => {
    const h = harness({ startResults: [{ ok: false, code: "sso_login_required", message: "expired" }], ssoLogin: () => Promise.reject(new Error("boom")) });
    const asked = h.agents.request("staging-dev", { caller: "Codex" });
    await h.prompts.answer((await h.prompt()).id, "hour");
    expect(await asked).toMatchObject({ ok: false, code: "failed" });
    expect(h.agents.grants()).toEqual([]);
    expect((await h.agents.status("staging-dev", "Codex"))?.access).toBe("ask");
  });

  test("profiles the app can't start are left as they are", async () => {
    const h = harness({ security: { defaultRule: "allow" } });
    expect(await h.agents.request("personal", {})).toMatchObject({ ok: true, profile: { credentials: "ready", useProfile: "personal" } });
    expect(h.started).toEqual([]);
  });

  test("console: home or a catalogue service in the profile's region; an unknown service fails", async () => {
    const h = harness();
    expect(await h.agents.openConsole("prod-admin", {})).toEqual({ ok: true });
    expect(await h.agents.openConsole("prod-admin", { service: "Lambda" })).toEqual({ ok: true });
    expect(await h.agents.openConsole("prod-admin", { service: "nope" })).toMatchObject({ ok: false, code: "failed" });
    expect(h.opened).toEqual([
      { profile: "prod-admin", destination: undefined, label: undefined },
      { profile: "prod-admin", destination: "https://console.aws.amazon.com/lambda/home?region=eu-west-1#/functions", label: "Lambda" },
    ]);
  });
});

const LOGS = "arn:aws:s3:::logs";
const scope = (...Statement: object[]) => JSON.stringify({ Version: "2012-10-17", Statement });
const listLogs = scope({ Effect: "Allow", Action: "s3:ListBucket", Resource: LOGS });
const readLogs = scope({ Effect: "Allow", Action: ["s3:ListBucket", "s3:GetObject"], Resource: [LOGS, `${LOGS}/*`] });
const minified = (text: string) => JSON.stringify({ ...JSON.parse(text), Version: "2012-10-17" });
const checked = (text: string) => {
  const r = checkPolicy(text);
  if (!r.ok) throw new Error(r.message);
  return r.policy;
};

describe("scope-down policies", () => {
  test("a bad policy is refused before anyone is asked, with the fix", async () => {
    const h = harness();
    const r = await h.agents.request("prod-admin", { caller: "Claude Code", policy: scope({ Effect: "Allow", NotAction: "iam:*", Resource: "*" }) });
    expect(r).toMatchObject({ ok: false, code: "bad_policy" });
    expect(r.ok ? "" : r.message).toContain("Nobody was asked: fix the policy");
    expect(h.prompts.list()).toEqual([]);
    expect(h.agents.requests()).toEqual([]);
    expect(h.started).toEqual([]);
  });

  test("the prompt carries the policy; the grant holds it; a covered request is reused without asking", async () => {
    const h = harness();
    const asked = h.agents.request("prod-admin", { caller: "Claude Code", reason: "Read the logs", policy: readLogs });
    const p = await h.prompt();
    expect(p.policy).toBe(minified(readLogs));
    expect(p.grantedPolicy).toBeUndefined();
    await h.prompts.answer(p.id, "once");
    expect(await asked).toMatchObject({ ok: true, profile: { access: "granted", grantedPolicy: JSON.parse(minified(readLogs)) } });
    expect(h.agents.grants()[0]).toMatchObject({ policy: minified(readLogs) });
    expect((await asked).ok && "reused" in (await asked)).toBe(false);

    const again = await h.agents.request("prod-admin", { caller: "Claude Code", reason: "List the logs", policy: listLogs });
    expect(again).toMatchObject({ ok: true, reused: true });
    expect(h.prompts.list()).toEqual([]);
    expect(h.agents.requests()[0]).toMatchObject({ decision: "granted", policy: minified(listLogs), reason: "List the logs" });
    const codex = h.agents.request("prod-admin", { caller: "Codex", policy: listLogs });
    h.prompts.cancel((await h.prompt()).id);
    expect(await codex).toMatchObject({ ok: false, code: "agent_denied" });
  });

  test("asking for more widens the grant: the prompt shows the old policy, a yes merges them, the later end stays", async () => {
    const h = harness();
    const first = h.agents.request("prod-admin", { caller: "Claude Code", policy: listLogs });
    await h.prompts.answer((await h.prompt()).id, "hour");
    await first;
    const more = scope({ Effect: "Allow", Action: "logs:GetLogEvents", Resource: "arn:aws:logs:eu-west-1:111122223333:log-group:app:*" });
    const wider = h.agents.request("prod-admin", { caller: "Claude Code", policy: more });
    const p = await h.prompt();
    expect(p).toMatchObject({ policy: minified(more), grantedPolicy: minified(listLogs), grantedAs: "hour", grantedUntil: "2030-01-01T01:00:00.000Z" });
    await h.prompts.answer(p.id, "once");
    expect(await wider).toMatchObject({ ok: true, grew: true });
    // A request the grant covers didn't grow it; neither did the first yes.
    expect(await h.agents.request("prod-admin", { caller: "Claude Code", policy: more })).not.toHaveProperty("grew");
    expect(await first).not.toHaveProperty("grew");
    const g = h.agents.grants()[0]!;
    expect(g.grant).toBe("hour");
    expect(Date.parse(g.until) - Date.parse("2030-01-01T00:00:00Z")).toBe(60 * 60_000);
    expect(policyCovers(checked(g.policy!), checked(listLogs))).toBe(true);
    expect(policyCovers(checked(g.policy!), checked(more))).toBe(true);
  });

  test("a grant without a policy covers any; a request without one widens a scoped grant to the whole profile", async () => {
    const h = harness();
    const whole = h.agents.request("prod-admin", { caller: "Claude Code" });
    await h.prompts.answer((await h.prompt()).id, "once");
    await whole;
    expect(await h.agents.request("prod-admin", { caller: "Claude Code", policy: readLogs })).toMatchObject({ ok: true, reused: true });

    const h2 = harness();
    const scoped = h2.agents.request("prod-admin", { caller: "Claude Code", policy: listLogs });
    await h2.prompts.answer((await h2.prompt()).id, "once");
    await scoped;
    const all = h2.agents.request("prod-admin", { caller: "Claude Code" });
    const p = await h2.prompt();
    expect(p.policy).toBeUndefined();
    expect(p.grantedPolicy).toBe(minified(listLogs));
    await h2.prompts.answer(p.id, "once");
    await all;
    expect(h2.agents.grants()[0]!.policy).toBeUndefined();
  });

  test("two requests at once with different policies get a prompt each", async () => {
    const h = harness();
    const a = h.agents.request("prod-admin", { caller: "Claude Code", policy: listLogs });
    const b = h.agents.request("prod-admin", { caller: "Claude Code", policy: readLogs });
    await h.prompt();
    for (let i = 0; i < 50 && h.prompts.list().length < 2; i++) await Bun.sleep(1);
    expect(h.prompts.list().map((p) => p.policy)).toEqual([minified(listLogs), minified(readLogs)]);
    for (const p of h.prompts.list()) await h.prompts.answer(p.id, "once");
    await Promise.all([a, b]);
    expect(policyCovers(checked(h.agents.grants()[0]!.policy!), checked(readLogs))).toBe(true);
  });

  test("wildcard actions: asked even under Allow, a no says to name each action", async () => {
    const star = scope({ Effect: "Allow", Action: "s3:Get*", Resource: `${LOGS}/*` });
    const h = harness({ security: allow("dev-user") });
    const asked = h.agents.request("dev-user", { caller: "Claude Code", policy: star });
    const p = await h.prompt();
    expect(await h.prompts.answer(p.id, "forever")).toMatchObject({ ok: false });
    expect(await h.prompts.answer(p.id, "once")).toEqual({ ok: true });
    expect(await asked).toMatchObject({ ok: true });
    expect(await h.agents.request("dev-user", { caller: "Claude Code", policy: star })).toMatchObject({ ok: true, reused: true });

    const refused = h.agents.request("prod-admin", { caller: "Codex", policy: star });
    h.prompts.cancel((await h.prompt()).id);
    const r = await refused;
    expect(r).toMatchObject({ ok: false, code: "bad_policy" });
    expect(r.ok ? "" : r.message).toContain("(s3:Get*): name each action");

    expect(await h.agents.request("dev-user", { caller: "Codex", policy: scope({ Effect: "Allow", Action: "ec2:DescribeInstances", Resource: "*" }) })).toMatchObject({ ok: true });
    expect(h.prompts.list()).toEqual([]);
  });

  test("agent session, per-chat grants off: the asking chat in the CloudTrail description; other chats share its credentials and join the line", async () => {
    const h = harness({ perChat: false });
    const asked = h.agents.request("prod-admin", { caller: "Claude Code", agentSession: "chat-1", reason: "Read the logs", policy: listLogs });
    await h.prompts.answer((await h.prompt()).id, "once");
    expect(await asked).toMatchObject({ ok: true });
    expect(h.scopes.map((s) => s.description)).toEqual(["Claude Code chat-1: Read the logs", "Claude Code chat-1: Read the logs"]);
    expect(h.agents.requests()[0]).toMatchObject({ caller: "Claude Code", agentSessions: ["chat-1"] });
    // Every chat reuses the one set: no new STS call. The line lists each chat once.
    for (const chat of ["chat-1", "chat-2", "chat-2", undefined]) {
      expect(await h.agents.scopedCredentials("prod-admin", "Claude Code", chat)).toMatchObject({ credentials: { AccessKeyId: "ASIASCOPED2" } });
    }
    expect(h.scopes).toHaveLength(2);
    expect(h.agents.requests()[0]?.agentSessions).toEqual(["chat-1", "chat-2"]);
    h.advance(9 * 60_000 + 30_000);
    await h.agents.scopedCredentials("prod-admin", "Claude Code", "chat-2");
    expect(h.scopes.at(-1)!.description).toBe("Claude Code chat-1: Read the logs");
  });

  test("per-chat grants: a new chat of the same agent asks again; a grant no chat holds serves every chat", async () => {
    const h = harness();
    const first = h.agents.request("prod-admin", { caller: "Claude Code", agentSession: "chat-1", reason: "Read the logs", policy: listLogs });
    await h.prompts.answer((await h.prompt()).id, "hour");
    expect(await first).toMatchObject({ ok: true, profile: { access: "granted" } });
    expect(h.agents.grants()).toMatchObject([{ caller: "Claude Code", chat: "chat-1" }]);
    expect(await h.agents.scopedCredentials("prod-admin", "Claude Code", "chat-1")).toMatchObject({ ok: true });
    expect(await h.agents.scopedCredentials("prod-admin", "Claude Code", "chat-2")).toMatchObject({ ok: false, code: "agent_denied" });
    expect(await h.agents.scopedCredentials("prod-admin", "Claude Code")).toMatchObject({ ok: false, code: "agent_denied" });
    expect(await h.agents.status("prod-admin", "Claude Code", "chat-2")).toMatchObject({ access: "ask" });
    expect(await h.agents.status("prod-admin", "Claude Code", "chat-1")).toMatchObject({ access: "granted" });

    const second = h.agents.request("prod-admin", { caller: "Claude Code", agentSession: "chat-2", reason: "Tail the logs", policy: listLogs });
    await h.prompts.answer((await h.prompt()).id, "once");
    expect(await second).toMatchObject({ ok: true });
    expect(h.agents.grants().map((g) => g.chat)).toEqual(["chat-1", "chat-2"]);

    expect(h.agents.endGrant("prod-admin", "Claude Code", "chat-1")).toBe(true);
    expect(h.agents.grants().map((g) => g.chat)).toEqual(["chat-2"]);

    // An agent without a chat ID holds the grant itself: every chat of it may use it.
    const codex = h.agents.request("prod-admin", { caller: "Codex", reason: "List logs", policy: listLogs });
    await h.prompts.answer((await h.prompt()).id, "once");
    expect(await codex).toMatchObject({ ok: true });
    expect(await h.agents.scopedCredentials("prod-admin", "Codex", "t-9")).toMatchObject({ ok: true });
  });

  test("scoped credentials: the companion, STS with the policy for the grant's time, cached, widened, ended", async () => {
    const h = harness();
    const asked = h.agents.request("prod-admin", { caller: "Claude Code", reason: "Read the logs", policy: listLogs });
    await h.prompts.answer((await h.prompt()).id, "once");
    const r = await asked;
    expect(r).toMatchObject({ ok: true, profile: { useProfile: "prod-admin.agent", grantedPolicy: JSON.parse(minified(listLogs)) } });
    expect(h.companions).toEqual(["prod-admin"]);
    // The pre-flight (SSO signed in: nobody needed), then the grant's own.
    expect(h.scopes).toEqual([
      { profile: "prod-admin", policy: minified(listLogs), seconds: 60, description: "Claude Code: Read the logs" },
      { profile: "prod-admin", policy: minified(listLogs), seconds: 600, description: "Claude Code: Read the logs" },
    ]);
    const lines = h.agents.requests().length;
    const first = await h.agents.scopedCredentials("prod-admin", "Claude Code");
    expect(first).toMatchObject({ ok: true, credentials: { AccessKeyId: "ASIASCOPED2" } });
    expect(h.agents.requests().length).toBe(lines);
    expect(h.agents.grants()[0]?.usedAt).toBe("2030-01-01T00:00:00.000Z");
    h.advance(5 * 60_000);
    expect(await h.agents.scopedCredentials("prod-admin", "Claude Code")).toMatchObject({ credentials: { AccessKeyId: "ASIASCOPED2" } });
    expect(h.agents.requests().length).toBe(lines);
    expect(h.agents.grants()[0]?.usedAt).toBe("2030-01-01T00:05:00.000Z");
    h.advance(4 * 60_000 + 30_000);
    expect(await h.agents.scopedCredentials("prod-admin", "Claude Code")).toMatchObject({ credentials: { AccessKeyId: "ASIASCOPED3" } });
    expect(h.scopes.at(-1)!.seconds).toBe(30);
    expect(await h.agents.scopedCredentials("prod-admin")).toMatchObject({ ok: true });
    expect(await h.agents.scopedCredentials("prod-admin", "Codex")).toMatchObject({ ok: false, code: "agent_denied" });

    const more = scope({ Effect: "Allow", Action: "s3:GetObject", Resource: `${LOGS}/*` });
    const wider = h.agents.request("prod-admin", { caller: "Claude Code", policy: more });
    await h.prompts.answer((await h.prompt()).id, "once");
    await wider;
    expect(policyCovers(checked(h.scopes.at(-1)!.policy!), checked(more))).toBe(true);
    expect(policyCovers(checked(h.scopes.at(-1)!.policy!), checked(listLogs))).toBe(true);

    h.agents.endGrant("prod-admin", "Claude Code");
    expect(await h.agents.scopedCredentials("prod-admin", "Claude Code")).toMatchObject({ ok: false, code: "agent_denied", message: expect.stringContaining("--policy") });
    expect((await h.agents.status("prod-admin", "Claude Code"))?.useProfile).toBeUndefined();
  });

  test("Allow with a policy keeps it as an hour's grant, so it can be scoped; without one nothing changes", async () => {
    const h = harness({ security: allow("dev-user") });
    expect(await h.agents.request("dev-user", { caller: "Codex", policy: listLogs })).toMatchObject({ ok: true, profile: { access: "allowed", useProfile: "dev-user.agent" } });
    expect(h.agents.grants()).toMatchObject([{ profile: "dev-user", caller: "Codex", grant: "hour", policy: minified(listLogs) }]);
    expect(h.agents.requests()[0]).toMatchObject({ decision: "allowed", policy: minified(listLogs) });
    expect(h.prompts.list()).toEqual([]);
    const plain = await h.agents.request("dev-user", { caller: "Claude Code" });
    expect(plain.ok && plain.profile.useProfile).toBe("dev-user");
  });

  test("pre-flight: AWS refusing the policy or the scoping fails before anyone is asked", async () => {
    const h = harness({ scopeResults: [{ ok: false, code: "access_denied", message: "AWS denied sts:GetScopedCredentials: the role or user needs it allowed." }] });
    const r = await h.agents.request("prod-admin", { caller: "Claude Code", policy: listLogs });
    expect(r).toMatchObject({ ok: false, code: "failed" });
    expect(r.ok ? "" : r.message).toContain("sts:GetScopedCredentials");
    expect(r.ok ? "" : r.message).toContain("Nobody was asked.");
    expect(h.prompts.list()).toEqual([]);
    // No pre-flight when getting the credentials needs someone (a locked vault): the error comes after the yes.
    const v = harness({ security: allow("dev-user"), scopeResults: [{ ok: false, code: "sts_failed", message: "AWS refused the policy: MalformedPolicyDocument" }] });
    expect(await v.agents.request("dev-user", { caller: "Codex", policy: listLogs })).toMatchObject({ ok: false, code: "failed", message: expect.stringContaining("MalformedPolicyDocument") });
    expect(v.scopes.map((x) => x.seconds)).toEqual([3600]);
  });

  test("a yes that can't be scoped: one line saying why, and no grant from it (an earlier one stays)", async () => {
    const denied = { ok: false as const, code: "access_denied", message: "AWS denied sts:GetScopedCredentials." };
    const fine = { ok: true as const, credentials: { Version: 1 as const, AccessKeyId: "ASIAOK", SecretAccessKey: "s", SessionToken: "t", Expiration: "2030-01-01T01:00:00Z" } };
    // The first yes is scoped; the second passes the pre-flight and AWS refuses it after the yes.
    const h = harness({ scopeResults: [fine, fine, denied] });
    const first = h.agents.request("dev-user", { caller: "Codex", policy: listLogs });
    await h.prompts.answer((await h.prompt()).id, "once");
    expect(await first).toMatchObject({ ok: true });
    const more = scope({ Effect: "Allow", Action: "s3:GetObject", Resource: `${LOGS}/*` });
    const wider = h.agents.request("dev-user", { caller: "Codex", policy: more });
    await h.prompts.answer((await h.prompt()).id, "hour");
    expect(await wider).toMatchObject({ ok: false, code: "failed", message: denied.message });
    expect(h.agents.requests().map((r) => [r.decision, r.note])).toEqual([
      ["failed", denied.message],
      ["approved-once", undefined],
    ]);
    expect(h.agents.grants()).toMatchObject([{ grant: "once", policy: minified(listLogs) }]);
  });

  test("an AWS CLI without get-scoped-credentials fails before anyone is asked, session or not", async () => {
    const h = harness({ scopedCliProblem: "This AWS CLI is too old for scoped credentials." });
    const r = await h.agents.request("dev-user", { caller: "Codex", policy: listLogs });
    expect(r).toMatchObject({ ok: false, code: "failed", message: expect.stringContaining("Nobody was asked.") });
    expect(h.prompts.list()).toEqual([]);
    expect(h.agents.requests()).toMatchObject([{ decision: "failed", note: "This AWS CLI is too old for scoped credentials." }]);
    expect(h.agents.grants()).toEqual([]);
  });

  test("a companion that can't be written fails the request with why", async () => {
    const h = harness({ security: allow("dev-user"), companion: { ok: false, message: 'A profile named "dev-user.agent" already exists and isn\'t MintKeep\'s.' } });
    expect(await h.agents.request("dev-user", { caller: "Codex", policy: listLogs })).toMatchObject({ ok: false, code: "failed", message: expect.stringContaining("isn't MintKeep's") });
  });

  test("scoped only: a policy is needed, the profile's own credentials are refused, plain keys can't be scoped", async () => {
    const h = harness({ scopedOnly: true, security: allow("dev-user") });
    const none = await h.agents.request("prod-admin", { caller: "Claude Code" });
    expect(none).toMatchObject({ ok: false, code: "bad_policy", message: expect.stringContaining("scoped credentials only") });
    expect(h.prompts.list()).toEqual([]);
    const gate = await h.agents.gate("dev-user", "Claude Code");
    expect(gate).toMatchObject({ ok: false, code: "agent_denied", message: expect.stringContaining("--profile dev-user.agent") });
    expect(await h.agents.request("personal", { caller: "Claude Code", policy: listLogs })).toMatchObject({ ok: false, code: "failed", message: expect.stringContaining("can't be scoped") });
    const before = await h.agents.status("dev-user", "Claude Code");
    expect(before).toMatchObject({ access: "allowed", next: expect.stringContaining("with a policy") });
    expect(await h.agents.request("dev-user", { caller: "Claude Code", policy: listLogs })).toMatchObject({ ok: true, profile: { useProfile: "dev-user.agent" } });
    const plain = await h.agents.status("personal", "Claude Code");
    expect(plain?.next).toContain("only vault, SSO and role profiles can be scoped");
  });

  async function granted(h: ReturnType<typeof harness>, o: { policy?: string; grant?: string } = {}) {
    const r = h.agents.request("prod-admin", { caller: "Claude Code", ...(o.policy ? { policy: o.policy } : {}) });
    await h.prompts.answer((await h.prompt()).id, o.grant ?? "once");
    expect(await r).toMatchObject({ ok: true });
  }

  test("Deny set after the yes stops the companion's credentials too", async () => {
    const h = harness();
    await granted(h, { policy: listLogs });
    h.sec.defaultRule = "deny";
    expect(await h.agents.scopedCredentials("prod-admin", "Claude Code")).toMatchObject({ ok: false, code: "agent_denied", message: expect.stringContaining("doesn't allow") });
    expect(h.agents.requests()[0]).toMatchObject({ via: "aws-cli", decision: "denied" });
  });

  test("a grant ended while STS answers gets nothing, and the next call asks for a new one", async () => {
    let end = () => {};
    const h = harness();
    await granted(h, { policy: listLogs });
    // Past the cache's last minute, so STS is called again; End lands during that call.
    const scope = h.deps.scopeCredentials;
    h.deps.scopeCredentials = (p, o) => (end(), scope(p, o));
    h.advance(9.5 * 60_000);
    end = () => void h.agents.endGrant("prod-admin", "Claude Code");
    expect(await h.agents.scopedCredentials("prod-admin", "Claude Code")).toMatchObject({ ok: false, code: "agent_denied" });
    expect(h.agents.grants()).toEqual([]);
  });

  test("a failed widening doesn't bring back a grant the user ended meanwhile", async () => {
    const denied = { ok: false as const, code: "access_denied", message: "AWS denied it." };
    const h = harness();
    await granted(h, { policy: listLogs });
    const more = scope({ Effect: "Allow", Action: "s3:GetObject", Resource: `${LOGS}/*` });
    const wider = h.agents.request("prod-admin", { caller: "Claude Code", policy: more });
    const p = await h.prompt();
    h.agents.clearGrants();
    // The profile has a live session by now, so scoping after the yes is what fails.
    h.deps.scopeCredentials = async () => denied;
    await h.prompts.answer(p.id, "once");
    expect(await wider).toMatchObject({ ok: false, code: "failed" });
    expect(h.agents.grants()).toEqual([]);
  });

  test("switching scoped only on ends whole-profile grants", async () => {
    const h = harness();
    await granted(h);
    h.sec.scopedOnly = true;
    h.agents.endWholeGrants();
    expect(await h.agents.scopedCredentials("prod-admin", "Claude Code")).toMatchObject({ ok: false, code: "agent_denied" });
    expect(h.agents.grants()).toEqual([]);
  });
});

describe("concurrent and late answers", () => {
  const getObject = scope({ Effect: "Allow", Action: "s3:GetObject", Resource: `${LOGS}/*` });
  const twoPrompts = async (h: ReturnType<typeof harness>) => {
    await h.prompt();
    for (let i = 0; i < 50 && h.prompts.list().length < 2; i++) await Bun.sleep(1);
    return h.prompts.list();
  };

  test("two chats asking at once get a prompt each and a grant each", async () => {
    const h = harness();
    const a = h.agents.request("prod-admin", { caller: "Claude Code", agentSession: "chat-a", policy: listLogs });
    const b = h.agents.request("prod-admin", { caller: "Claude Code", agentSession: "chat-b", policy: listLogs });
    const asked = await twoPrompts(h);
    expect(asked.map((p) => p.chat)).toEqual(["chat-a", "chat-b"]);
    for (const p of asked) await h.prompts.answer(p.id, "once");
    expect([await a, await b]).toMatchObject([{ ok: true }, { ok: true }]);
    expect(h.agents.grants().map((g) => g.chat).sort()).toEqual(["chat-a", "chat-b"]);
  });

  test("a request that fails after another succeeded leaves that one's grant", async () => {
    const h = harness();
    const first = h.agents.request("prod-admin", { caller: "Claude Code", policy: listLogs });
    const second = h.agents.request("prod-admin", { caller: "Claude Code", policy: getObject });
    const [a, b] = await twoPrompts(h);
    await h.prompts.answer(a!.id, "once");
    expect(await first).toMatchObject({ ok: true });
    h.deps.scopeCredentials = async () => ({ ok: false, code: "access_denied", message: "AWS refused." });
    await h.prompts.answer(b!.id, "once");
    expect(await second).toMatchObject({ ok: false, code: "failed" });
    expect(h.agents.grants()).toMatchObject([{ policy: minified(listLogs) }]);
  });

  test("unattended: a sign-in AWS asks for after all opens no browser", async () => {
    const h = harness({ security: allow("prod-admin"), startResults: [{ ok: false, code: "sso_login_required", message: "Sign in." }] });
    expect(await h.agents.request("prod-admin", { wait: false })).toMatchObject({ ok: false, code: "needs_approval" });
    expect(h.logins).toEqual([]);
    expect(h.agents.requests()[0]).toMatchObject({ decision: "waiting" });
  });

  test("a whole-profile yes given after scoped only was switched on grants nothing", async () => {
    const h = harness();
    const pending = h.agents.request("prod-admin", {});
    const p = await h.prompt();
    h.sec.scopedOnly = true;
    expect(await h.prompts.answer(p.id, "hour")).toMatchObject({ ok: false });
    h.prompts.cancel(p.id);
    expect(await pending).toMatchObject({ ok: false });
    expect(h.agents.grants()).toEqual([]);
  });
});

describe("lineGrant", () => {
  const line = { id: "r1", profile: "p", caller: "Codex", at: "2030-01-01T00:00:00.000Z", decision: "approved-hour" } as const;
  const grant: AgentGrantEntry = { profile: "p", caller: "Codex", grant: "hour", at: line.at, until: "2030-01-01T01:00:00.000Z", requestId: "r1" };
  const at = (min: number) => Date.parse(line.at) + min * 60_000;

  test("running, expired, ended early", () => {
    expect(lineGrant(line, [grant], at(1))).toEqual({ running: grant });
    expect(lineGrant(line, [], at(61))).toEqual({ until: "2030-01-01T01:00:00.000Z", early: false });
    expect(lineGrant(line, [], at(1))).toEqual({ until: "2030-01-01T01:00:00.000Z", early: true });
    expect(lineGrant({ ...line, decision: "refused" }, [grant], at(1))).toBeUndefined();
  });

  test("a line that used an earlier grant shows it while it runs, matched by caller and chat", () => {
    const used = { ...line, id: "r2", decision: "granted" as const, at: "2030-01-01T00:05:00.000Z", agentSessions: ["a"] };
    expect(lineGrant(used, [{ ...grant, chat: "a" }], at(6))).toEqual({ running: { ...grant, chat: "a" } });
    expect(lineGrant(used, [{ ...grant, chat: "b" }], at(6))).toBeUndefined();
    expect(lineGrant({ ...used, caller: "Claude Code" }, [grant], at(6))).toBeUndefined();
  });
});

describe("recent requests", () => {
  test("every decision, newest first; repeats in a row count up; at most 100", async () => {
    const h = harness({ security: { profiles: { "dev-user": "allow", tooling: "deny" } } });
    await h.agents.request("dev-user", { caller: "Claude Code", reason: "Read logs" });
    await h.agents.gate("dev-user", "Claude Code");
    await h.agents.gate("dev-user", "Claude Code");
    await h.agents.request("tooling", { caller: "Codex" });
    const asked = h.agents.request("prod-admin", { caller: "Claude Code", reason: "List buckets" });
    await h.prompts.answer((await h.prompt()).id, "hour");
    await asked;
    await h.agents.openConsole("prod-admin", { caller: "Claude Code" });
    const refused = h.agents.request("staging-dev", {});
    h.prompts.cancel((await h.prompt()).id);
    await refused;
    await h.agents.openConsole("staging-dev", {});
    const rows = h.agents.requests().map(({ profile, caller, via, decision, count, reason }) => ({ profile, caller, via, decision, count, reason }));
    expect(rows).toEqual([
      { profile: "staging-dev", caller: "An agent", via: "console", decision: "opened", count: 1, reason: undefined },
      { profile: "staging-dev", caller: "An agent", via: "request", decision: "refused", count: 1, reason: undefined },
      { profile: "prod-admin", caller: "Claude Code", via: "console", decision: "granted", count: 1, reason: undefined },
      { profile: "prod-admin", caller: "Claude Code", via: "request", decision: "approved-hour", count: 1, reason: "List buckets" },
      { profile: "tooling", caller: "Codex", via: "request", decision: "denied", count: 1, reason: undefined },
      { profile: "dev-user", caller: "Claude Code", via: "aws-cli", decision: "allowed", count: 2, reason: undefined },
      { profile: "dev-user", caller: "Claude Code", via: "request", decision: "allowed", count: 1, reason: "Read logs" },
    ]);
    expect(Object.keys(h.agents.requests()[1]!)).not.toContain("reason");
    for (let i = 0; i < 120; i++) await h.agents.request(i % 2 ? "dev-user" : "tooling", { caller: "Claude Code" });
    expect(h.agents.requests().length).toBe(100);
  });

  test("a timeout is logged as no answer", async () => {
    const h = harness({ timeoutMs: 5 });
    expect(await h.agents.request("prod-admin", { caller: "Cursor" })).toMatchObject({ ok: false, code: "timeout" });
    expect(h.agents.requests()[0]).toMatchObject({ decision: "timeout", caller: "Cursor" });
  });
});

describe("chat titles", () => {
  test("a chat ID keeps its latest title: on the prompt, the lines, the grant and the chat's blocks", async () => {
    const h = harness({ security: allow("dev-user") });
    h.agents.recordBlock({ kind: "env", caller: "Claude Code", agentSession: "chat-1" });
    const asked = h.agents.request("prod-admin", { caller: "Claude Code", agentSession: "chat-1", sessionName: "S3‮ bucket audit", reason: "List" });
    expect(await h.prompt()).toMatchObject({ caller: "Claude Code", sessionName: "S3 bucket audit" });
    await h.prompts.answer((await h.prompt()).id, "once");
    expect(await asked).toMatchObject({ ok: true });
    await h.agents.request("dev-user", { caller: "Claude Code", agentSession: "chat-1" });
    expect(await h.agents.gate("dev-user", "Claude Code", "chat-1")).toEqual({ ok: true });
    h.agents.recordBlock({ kind: "print", caller: "Claude Code", agentSession: "chat-1" });
    expect(h.agents.requests().map((r) => r.sessionName)).toEqual(["S3 bucket audit", "S3 bucket audit", "S3 bucket audit"]);
    expect(h.agents.blocked().map((b) => b.sessionName)).toEqual(["S3 bucket audit", undefined]);
    await h.agents.request("dev-user", { caller: "Claude Code", agentSession: "chat-1", sessionName: "Bucket cleanup" });
    expect(h.agents.requests()[0]!.sessionName).toBe("Bucket cleanup");
    expect(h.agents.grants().find((g) => g.profile === "prod-admin")).toMatchObject({ agentSession: "chat-1", sessionName: "S3 bucket audit" });
  });

  test("a title without a chat ID stays on its own line; neither leaves both out", async () => {
    const h = harness({ security: allow("dev-user") });
    await h.agents.request("dev-user", { caller: "Codex", sessionName: "Fix deploy" });
    await h.agents.request("dev-user", { caller: "Codex", sessionName: "  " });
    await h.agents.request("dev-user", { caller: "Codex", agentSession: "chat-2" });
    const lines = h.agents.requests().map(({ agentSessions, sessionName }) => ({ agentSessions, sessionName }));
    expect(lines).toEqual([{ agentSessions: ["chat-2"], sessionName: undefined }, { agentSessions: undefined, sessionName: undefined }, { agentSessions: undefined, sessionName: "Fix deploy" }]);
  });
});

describe("guard blocks", () => {
  test("newest first; repeats in a row count up; texts cleaned and redacted again; at most 100", () => {
    const h = harness();
    h.agents.recordBlock({ kind: "path", caller: "Claude Code", tool: "Read", what: "/Users/x/.aws/credentials", folder: "shop", agentSession: "chat-1" });
    h.agents.recordBlock({ kind: "print", caller: "Claude Code", tool: "Bash", what: "aws sts get-session-token" });
    h.agents.recordBlock({ kind: "print", caller: "Claude Code", tool: "Bash", what: "aws sts get-session-token" });
    h.agents.recordBlock({ kind: "env", what: "echo x --session-token IQoJb3JpZ2luX2VjEEXAMPLEtoken1234567890abcdefXYZ‮" });
    const rows = h.agents.blocked().map(({ id: _id, at: _at, ...rest }) => rest);
    expect(rows).toEqual([
      { caller: "An agent", kind: "env", what: "echo x --session-token …", count: 1 },
      { caller: "Claude Code", kind: "print", tool: "Bash", what: "aws sts get-session-token", count: 2 },
      { caller: "Claude Code", kind: "path", tool: "Read", what: "/Users/x/.aws/credentials", folder: "shop", agentSession: "chat-1", count: 1 },
    ]);
    for (let i = 0; i < 120; i++) h.agents.recordBlock({ kind: "env", what: `cmd ${i}` });
    expect(h.agents.blocked().length).toBe(100);
    expect(h.agents.requests()).toEqual([]);
  });
});

describe("redactGuardText", () => {
  const cases: [string, string][] = [
    ["AWS_SESSION_TOKEN=abc123 aws sts get-caller-identity", "AWS_SESSION_TOKEN=… aws sts get-caller-identity"],
    ['export AWS_SECRET_ACCESS_KEY="wJalrXUtnFEMI/K7MDENG"; env', "export AWS_SECRET_ACCESS_KEY=…; env"],
    ["aws configure set aws_secret_access_key wJalrXUtnFEMI/K7MDENG", "aws configure set aws_secret_access_key …"],
    ["aws configure get aws_secret_access_key --profile prod", "aws configure get aws_secret_access_key --profile prod"],
    ["curl --token=abc https://x", "curl --token=… https://x"],
    ["echo AKIAIOSFODNN7EXAMPLE", "echo …"],
    ["echo wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY | cat", "echo … | cat"],
    ["cat /Users/someone/Projects/SomethingLong2026/abcdefghij", "cat /Users/someone/Projects/SomethingLong2026/abcdefghij"],
    ["echo $AWS_SECRET_ACCESS_KEY", "echo $AWS_SECRET_ACCESS_KEY"],
  ];
  for (const [input, out] of cases) test(input, () => expect(redactGuardText(input)).toBe(out));
  test("lines kept (cleaned one by one), capped at 4000, nothing for nothing", () => {
    expect(redactGuardText("cd app &&\n  AWS_SESSION_TOKEN=abc   make \u202edeploy\n\n\n\n\nexit")).toBe("cd app &&\nAWS_SESSION_TOKEN=… make deploy\n\n\nexit");
    expect(redactGuardText("x".repeat(5000))!.length).toBe(4000);
    expect(redactGuardText(undefined)).toBeUndefined();
  });
});

describe("agentFromClient", () => {
  test("known MCP clients by name, else their own (cleaned) name", async () => {
    const { agentFromClient } = await import("./callers");
    expect(agentFromClient({ name: "claude-code", version: "2" })).toBe("Claude Code");
    expect(agentFromClient({ name: "claude-ai" })).toBe("Claude");
    expect(agentFromClient({ name: "cursor-vscode" })).toBe("Cursor");
    expect(agentFromClient({ name: "Visual Studio Code" })).toBe("GitHub Copilot");
    expect(agentFromClient({ name: "my-tool", title: "My‮ Tool" })).toBe("My Tool");
    expect(agentFromClient(undefined)).toBeUndefined();
    expect(agentFromClient({ name: 5 })).toBeUndefined();
  });
});

describe("Until session ends", () => {
  test("profileSession: the vault root's session or the SSO sign-in; nothing for profiles without one", () => {
    const input = { profiles, sessions: [] as ActiveSession[], ssoSessions: [SIGNED_IN], legacySso: LEGACY };
    expect(profileSession("prod-admin", input)).toEqual({ until: "2030-01-01T08:00:00.000Z" });
    expect(profileSession("legacy-sso", input)).toEqual({ until: "2030-01-01T09:00:00.000Z" });
    // Signed out, or a refresh token the CLI renews with: a session, end unknown.
    expect(profileSession("staging-dev", { ...input, ssoSessions: [SIGNED_OUT] })).toEqual({});
    expect(profileSession("staging-dev", { ...input, ssoSessions: [{ ...SIGNED_IN, login: { status: "signed-in" } }] })).toEqual({});
    expect(profileSession("dev-user", input)).toEqual({});
    const live = { ...input, sessions: [{ profile: "dev-user", expiresAt: "2030-01-01T05:00:00Z" }] };
    expect(profileSession("dev-admin", live)).toEqual({ until: "2030-01-01T05:00:00Z" });
    expect(profileSession("tooling", input)).toBeUndefined();
    expect(profileSession("ci-deployer", input)).toBeUndefined();
  });

  test("SSO: the grant ends with the sign-in, and the request line says so", async () => {
    const h = harness();
    const pending = h.agents.request("prod-admin", { caller: "Claude Code" });
    const p = await h.prompt();
    expect(p.session).toEqual({ until: "2030-01-01T08:00:00.000Z" });
    expect(await h.prompts.answer(p.id, "session")).toEqual({ ok: true });
    expect(await pending).toMatchObject({ ok: true, profile: { access: "granted", grantedUntil: "2030-01-01T08:00:00.000Z" } });
    expect(h.agents.grants()[0]).toMatchObject({ grant: "session", until: "2030-01-01T08:00:00.000Z" });
    expect(h.agents.requests()[0]).toMatchObject({ decision: "approved-session" });
  });

  test("vault: 12 hours at most, cut to the session that starts after the yes", async () => {
    const h = harness();
    // Its AWS CLI asks: the session starts after the gate, so the 12-hour cap stands.
    const gate = h.agents.gate("dev-user", "Codex");
    const g = await h.prompt();
    expect(g.session).toEqual({});
    await h.prompts.answer(g.id, "session");
    expect(await gate).toEqual({ ok: true });
    expect(h.agents.grants()[0]).toMatchObject({ caller: "Codex", until: "2030-01-01T12:00:00.000Z" });
    // `request` starts the session itself (1 hour in the harness): the grant ends with it.
    const pending = h.agents.request("dev-user", { caller: "Claude Code" });
    await h.prompts.answer((await h.prompt()).id, "session");
    expect(await pending).toMatchObject({ ok: true });
    expect(h.agents.grants().find((x) => x.caller === "Claude Code")?.until).toBe("2030-01-01T01:00:00.000Z");
  });

  test("not offered without a session, and the answer is refused", async () => {
    const h = harness();
    const pending = h.agents.request("tooling", { caller: "Claude Code" });
    const p = await h.prompt();
    expect(p.session).toBeUndefined();
    expect(await h.prompts.answer(p.id, "session")).toMatchObject({ ok: false });
    await h.prompts.answer(p.id, "once");
    expect(await pending).toMatchObject({ ok: true });
  });
});

describe("remembered approvals and unattended requests", () => {
  const remembered = (policy: string, caller = "Claude Code", profile = "prod-admin"): RememberedApproval => ({ id: "m1", profile, caller, policy: minified(policy), at: "2026-12-01T00:00:00.000Z" });

  test("a remembered policy lets that agent through with no prompt; a smaller one too", async () => {
    const h = harness({ security: { remembered: [remembered(readLogs)] } });
    expect(await h.agents.request("prod-admin", { caller: "Claude Code", agentSession: "run-2", policy: listLogs })).toMatchObject({ ok: true });
    expect(h.prompts.list()).toEqual([]);
    expect(h.agents.requests()[0]).toMatchObject({ decision: "remembered", policy: minified(listLogs) });
    expect(h.used.map((r) => r.id)).toEqual(["m1"]);
    expect(h.agents.grants()[0]).toMatchObject({ profile: "prod-admin", caller: "Claude Code", grant: "hour", policy: minified(listLogs) });
  });

  test("another agent, another profile, more actions or no policy still ask", async () => {
    const h = harness({ timeoutMs: 20, security: { remembered: [remembered(listLogs)] } });
    expect(await h.agents.request("prod-admin", { caller: "Codex", policy: listLogs })).toMatchObject({ ok: false, code: "timeout" });
    expect(await h.agents.request("staging-dev", { caller: "Claude Code", policy: listLogs })).toMatchObject({ ok: false, code: "timeout" });
    expect(await h.agents.request("prod-admin", { caller: "Claude Code", policy: readLogs })).toMatchObject({ ok: false, code: "timeout" });
    expect(await h.agents.request("prod-admin", { caller: "Claude Code" })).toMatchObject({ ok: false, code: "timeout" });
    expect(h.used).toEqual([]);
  });

  test("two remembered policies together cover a request that needs both", async () => {
    const get = scope({ Effect: "Allow", Action: "s3:GetObject", Resource: `${LOGS}/*` });
    const both = scope({ Effect: "Allow", Action: "s3:ListBucket", Resource: LOGS }, { Effect: "Allow", Action: "s3:GetObject", Resource: `${LOGS}/*` });
    const h = harness({ security: { remembered: [remembered(listLogs), { ...remembered(get), id: "m2" }] } });
    expect(await h.agents.request("prod-admin", { caller: "Claude Code", policy: both })).toMatchObject({ ok: true });
    expect(h.agents.requests()[0]).toMatchObject({ decision: "remembered" });
  });

  test("Deny beats a remembered policy", async () => {
    const h = harness({ security: { profiles: { "prod-admin": "deny" }, remembered: [remembered(listLogs)] } });
    expect(await h.agents.request("prod-admin", { caller: "Claude Code", policy: listLogs })).toMatchObject({ ok: false, code: "agent_denied" });
  });

  test("unattended: nobody is asked, the line waits, the user is told; what's remembered still goes through", async () => {
    const h = harness({ security: { remembered: [remembered(listLogs)] } });
    const r = await h.agents.request("prod-admin", { caller: "Claude Code", policy: readLogs, wait: false });
    expect(r.ok ? "" : r.message).toContain("- s3:GetObject on ");
    expect(r).toMatchObject({ ok: false, code: "needs_approval", message: expect.stringContaining("approve and remember") });
    expect(h.prompts.list()).toEqual([]);
    expect(h.agents.requests()[0]).toMatchObject({ decision: "waiting", policy: minified(readLogs) });
    expect(h.waiting).toEqual(["Claude Code:prod-admin"]);
    expect(h.started).toEqual([]);
    expect(await h.agents.request("prod-admin", { caller: "Claude Code", policy: listLogs, wait: false })).toMatchObject({ ok: true });
  });

  test("unattended: a remembered yes on a profile that needs an unlock fails at once, with no grant left", async () => {
    const h = harness({ security: { remembered: [remembered(listLogs, "Claude Code", "dev-user")] } });
    const r = await h.agents.request("dev-user", { caller: "Claude Code", policy: listLogs, wait: false });
    expect(r).toMatchObject({ ok: false, code: "needs_approval", message: expect.stringContaining("unlock the vault") });
    expect(h.started).toEqual([]);
    expect(h.agents.grants()).toEqual([]);
    expect(h.agents.requests()[0]).toMatchObject({ decision: "waiting", note: "It needs you to unlock the vault." });
    expect(h.waiting).toEqual(["Claude Code:dev-user"]);
  });

  test("unattended, wider than what's remembered: the error says where the action is remembered, and only for the actions asked", async () => {
    const secret = scope({ Effect: "Allow", Action: "secretsmanager:GetSecretValue", Resource: "arn:aws:secretsmanager:eu-west-1:1:secret:db" });
    const h = harness({ security: { remembered: [remembered(listLogs), { ...remembered(secret), id: "m2" }] } });
    const wide = scope({ Effect: "Allow", Action: "s3:ListBucket", Resource: "*" });
    const ask = async (policy: string, caller = "Claude Code") => {
      const r = await h.agents.request("prod-admin", { caller, policy, wait: false });
      return r.ok ? "" : r.message;
    };
    const message = await ask(wide);
    expect(message).toContain(`- s3:ListBucket on *: remembered only on ${LOGS}`);
    expect(message).toContain("request again, once");
    expect(message).not.toContain("secretsmanager");
    expect(message).toContain("offer in your report to save exactly this policy");
    const unknown = await ask(scope({ Effect: "Allow", Action: "ec2:DescribeInstances", Resource: "*" }));
    expect(unknown).toContain("- ec2:DescribeInstances on *: not remembered");
    expect(unknown).toContain("don't retry in this run");
    expect(unknown).not.toContain("request again, once");
    const other = await ask(wide, "Codex");
    expect(other).toContain('no remembered policy for you on "prod-admin"');
    expect(other).toContain("offer in your report to save exactly this policy");
    expect(other).toContain("don't retry in this run");
    expect(other).not.toContain(LOGS);
  });

  test("the banner's requests: gone once seen or once the same chat got through; blocked again shows again", async () => {
    const h = harness({ security: { remembered: [remembered(listLogs)] } });
    const ask = (agentSession: string, policy: string) => h.agents.request("prod-admin", { caller: "Claude Code", agentSession, policy, wait: false });
    const shown = () => blockedRequests(h.agents.requests()).map((r) => r.agentSessions?.[0]);
    await ask("run-1", readLogs);
    await ask("run-2", readLogs);
    expect(shown()).toEqual(["run-2", "run-1"]);
    await ask("run-1", listLogs);
    expect(shown()).toEqual(["run-2"]);
    await ask("run-3", readLogs);
    h.agents.seen(h.agents.requests().map((r) => r.id));
    expect(shown()).toEqual([]);
    await ask("run-3", readLogs);
    expect(h.agents.requests()[0]).toMatchObject({ count: 2 });
    expect(shown()).toEqual(["run-3"]);
  });

  test("before the vault's first unlock: every profile is Ask, scoped only, and says why", () => {
    const list = agentProfiles({ profiles, meta: emptyMeta(), security: undefined, sessions: [], ssoSessions: [SIGNED_IN], legacySso: LEGACY, vault: "locked", grants: new Map() });
    const p = list.find((x) => x.name === "prod-admin")!;
    expect(p).toMatchObject({ access: "ask", next: expect.stringContaining("agent rules are kept") });
    expect(p.useProfile).toBeUndefined();
  });

  test("an unknown rule set needs the unlock first; unattended fails at once", async () => {
    const h = harness();
    h.deps.security = { ...h.deps.security, ensure: async (o) => (o.wait ? { ok: false, code: "cancelled", message: "Unlock cancelled." } : { ok: false, code: "unlock_needed", message: "The vault is locked." }) };
    expect(await h.agents.request("prod-admin", { caller: "Claude Code", wait: false })).toMatchObject({ ok: false, code: "needs_approval", message: expect.stringContaining("don't retry in this run") });
    expect(h.agents.requests()).toMatchObject([{ decision: "waiting", profile: "prod-admin", note: "It needs you to unlock the vault." }]);
    expect(h.waiting).toEqual(["Claude Code:prod-admin"]);
    expect(await h.agents.request("prod-admin", { caller: "Claude Code" })).toMatchObject({ ok: false, code: "agent_denied" });
    expect(h.prompts.list()).toEqual([]);
  });
});

describe("agent actions in MintKeep", () => {
  const META = parseMeta(
    JSON.stringify({ version: 1, groups: [{ id: "g1", name: "Open" }, { id: "g2", name: "Shut" }], accounts: { "111111111111": { name: "Prod" } }, profiles: { "prod-readonly": { note: "old note" } } }),
  );
  function fakeApi(answers: Record<string, object> = {}) {
    const calls: [string, unknown][] = [];
    const state = { profiles, groups: META.groups, accounts: META.accounts, profileMeta: META.profiles, bookmarks: [], ssoSessions: [SIGNED_IN] };
    const api = new Proxy({} as ApiRequestHandlers, {
      get: (_, k: string) => async (req: unknown) => {
        if (k === "getState") return state;
        calls.push([k, req]);
        return answers[k] ?? { ok: true };
      },
    });
    return { api, calls };
  }
  const run = (h: ReturnType<typeof harness>, api: ApiRequestHandlers, action: string, args: Record<string, unknown>) =>
    answerAction(api, h.agents, { op: "action", action, args, caller: "Claude Code", agentSession: "chat-1" });
  const asked = { user_request: "please do it" };

  test("an unknown action points at the window and the issues page; nothing runs", async () => {
    const { api, calls } = fakeApi();
    const r = await run(harness(), api, "reset_vault", {});
    expect(r).toMatchObject({ ok: false, code: "bad_request" });
    expect((r as { message: string }).message).toContain(ISSUES_URL);
    expect(calls).toEqual([]);
  });

  test("an agent can't start a session outside request_access", async () => {
    const { api, calls } = fakeApi();
    expect(await run(harness({ security: allow("prod-admin", "deny") }), api, "start_session", { profile: "prod-admin", ...asked })).toMatchObject({ ok: false, code: "bad_request" });
    expect(calls).toEqual([]);
  });

  test("a copy of a Deny profile under a name agents could ask for is refused", async () => {
    const h = harness({ security: { profiles: { personal: "deny" } } });
    const { api, calls } = fakeApi();
    expect(await run(h, api, "duplicate_profile", { from: "personal", name: "copy", set: {}, ...asked })).toMatchObject({ ok: false, code: "agent_denied" });
    const role = { name: "new-role", role_arn: "arn:aws:iam::111111111111:role/R", source_profile: "personal", region: "eu-west-1" };
    expect(await run(h, api, "create_role_profile", { ...role, ...asked })).toMatchObject({ ok: false, code: "agent_denied" });
    expect(calls).toEqual([]);
  });

  test("args are checked against the schema; an edit needs user_request, a read doesn't", async () => {
    const h = harness();
    const { api, calls } = fakeApi();
    expect(await run(h, api, "delete_bookmark", { id: "b1" })).toMatchObject({ ok: false, message: "user_request is required." });
    expect(await run(h, api, "save_bookmark", { name: "x", url: 5, ...asked })).toMatchObject({ ok: false, message: "url must be text." });
    expect(await run(h, api, "save_group", { name: "x", extra: 1, ...asked })).toMatchObject({ ok: false, message: 'Unknown argument "extra" in arguments.' });
    expect(calls).toEqual([]);
    expect(await run(h, api, "list_groups", {})).toEqual({ ok: true, action: { groups: [{ id: "g1", name: "Open" }, { id: "g2", name: "Shut" }] } });
    expect(h.agents.state(undefined).edits).toEqual([]);
  });

  test("an edit runs the UI's handler and shows in Activity with the user's words", async () => {
    const h = harness();
    const { api, calls } = fakeApi({ deleteBookmark: { ok: false, code: "not_found", message: "No such bookmark." } });
    expect(await run(h, api, "save_bookmark", { name: "Logs", url: "https://console.aws.amazon.com/", profile: "personal", ...asked })).toEqual({ ok: true, action: { ok: true } });
    expect(calls).toEqual([["saveBookmark", { name: "Logs", url: "https://console.aws.amazon.com/", profile: "personal" }]]);
    expect(await run(h, api, "delete_bookmark", { id: "b9", ...asked })).toEqual({ ok: true, action: { ok: false, code: "not_found", message: "No such bookmark." } });
    const [failed, done] = h.agents.state(undefined).edits;
    expect(done).toMatchObject({ caller: "Claude Code", agentSession: "chat-1", what: 'Added bookmark "Logs"', userRequest: "please do it", result: "done" });
    expect(failed).toMatchObject({ what: "Deleted bookmark b9", result: "failed", note: "No such bookmark." });
  });

  test("save_profile_details changes only the fields given; a group goes by name", async () => {
    const { api, calls } = fakeApi();
    await run(harness(), api, "save_profile_details", { profile: "prod-readonly", group: "Shut", ...asked });
    expect(calls[0]).toEqual(["saveProfileDetails", { profile: "prod-readonly", accountName: "Prod", group: "g2", note: "old note" }]);
    expect(await run(harness(), api, "save_profile_details", { profile: "prod-readonly", group: "Nope", ...asked })).toMatchObject({ ok: true, action: { ok: false, code: "not_found" } });
  });

  test("refused when an agent could then use a profile without asking; Ask and Deny profiles can change", async () => {
    const h = harness({ meta: META, security: { profiles: { "prod-readonly": "allow" }, groups: { g1: "allow", g2: "deny" } } });
    const { api, calls } = fakeApi();
    const role = { role_arn: "arn:aws:iam::999999999999:role/Admin" };
    expect(await run(h, api, "update_profile", { profile: "prod-readonly", set: { sso_role_name: "Admin" }, ...asked })).toMatchObject({ ok: false, code: "agent_denied" });
    expect(await run(h, api, "update_profile", { profile: "prod-readonly", name: "x", set: {}, ...asked })).toMatchObject({ ok: false, code: "agent_denied" });
    expect(await run(h, api, "update_profile", { profile: "prod-readonly", set: { region: "eu-west-1" }, ...asked })).toMatchObject({ ok: true });
    expect(await run(h, api, "update_profile", { profile: "dev-admin", set: role, ...asked })).toMatchObject({ ok: true });
    expect(await run(h, api, "save_sso_session", { name: "acme", start_url: "https://x.awsapps.com/start", region: "eu-west-1", create: false, ...asked })).toMatchObject({ ok: false, code: "agent_denied" });
    expect(await run(h, api, "save_profile_details", { profile: "personal", group: "Open", ...asked })).toMatchObject({ ok: false, code: "agent_denied" });
    expect(await run(h, api, "save_profile_details", { profile: "personal", group: "Shut", ...asked })).toMatchObject({ ok: true });
    expect(await run(h, api, "delete_group", { id: "g2", ...asked })).toMatchObject({ ok: false, code: "agent_denied" });
    expect(calls.map(([k]) => k)).toEqual(["updateProfile", "updateProfile", "saveProfileDetails"]);
    expect(h.agents.state(undefined).edits.filter((e) => e.result === "refused")).toHaveLength(5);
    expect(h.agents.state(undefined).edits[0]!.note).toContain("only the user can make this change");
  });

  test("a new profile whose rule would be Allow is refused; a remembered approval counts as Allow", async () => {
    const { api } = fakeApi();
    const role = { name: "new-role", role_arn: "arn:aws:iam::111111111111:role/R", source_profile: "personal", region: "eu-west-1", ...asked };
    expect(await run(harness({ security: { defaultRule: "allow" } }), api, "create_role_profile", role)).toMatchObject({ ok: false, code: "agent_denied" });
    expect(await run(harness(), api, "create_role_profile", role)).toMatchObject({ ok: true });
    const sso = { session: "acme", region: "eu-west-1", profiles: [{ name: "a", account_id: "222222222222", role_name: "R" }], ...asked };
    expect(await run(harness({ meta: parseMeta(JSON.stringify({ version: 1, groups: [{ id: "g1", name: "Open" }], accounts: { "222222222222": { group: "g1" } } })), security: { groups: { g1: "allow" } } }), api, "create_sso_profiles", sso)).toMatchObject({ ok: false });
    const remembered = { remembered: [{ id: "r1", profile: "personal", caller: "Claude Code", policy: "{}", at: "2030-01-01T00:00:00Z" } as RememberedApproval] };
    expect(await run(harness({ security: remembered }), api, "update_profile", { profile: "personal", set: { mfa_serial: null }, ...asked })).toMatchObject({ ok: false, code: "agent_denied" });
  });

  test("an account whose group is Allow: a profile can't get there by a padded ARN, an edit or a rename", async () => {
    const meta = parseMeta(JSON.stringify({ version: 1, groups: [{ id: "g1", name: "Open" }], accounts: { "222222222222": { group: "g1" } } }));
    const h = harness({ meta, security: { groups: { g1: "allow" }, profiles: { later: "allow" } } });
    const { api, calls } = fakeApi();
    const arn = " arn:aws:iam::222222222222:role/R ";
    const refused = { ok: false, code: "agent_denied" };
    expect(await run(h, api, "create_role_profile", { name: "n", role_arn: arn, source_profile: "personal", region: "eu-west-1", ...asked })).toMatchObject(refused);
    expect(await run(h, api, "duplicate_profile", { from: "dev-admin", name: "n", set: { role_arn: arn }, ...asked })).toMatchObject(refused);
    expect(await run(h, api, "update_profile", { profile: "dev-admin", set: { role_arn: arn }, ...asked })).toMatchObject(refused);
    expect(await run(h, api, "update_profile", { profile: "dev-admin", set: { sso_account_id: "222222222222" }, ...asked })).toMatchObject(refused);
    expect(await run(h, api, "update_profile", { profile: "dev-admin", name: "later", set: {}, ...asked })).toMatchObject(refused);
    expect(calls).toEqual([]);
  });

  test("no unlock, no check: the change waits for the rules and fails without them", async () => {
    const h = harness();
    h.deps.security.ensure = async () => ({ ok: false, code: "cancelled", message: "Cancelled." });
    const { api, calls } = fakeApi();
    expect(await run(h, api, "delete_group", { id: "g1", ...asked })).toMatchObject({ ok: false, message: expect.stringContaining("agent rules from the vault") });
    expect(await run(h, api, "save_bookmark", { name: "x", url: "https://console.aws.amazon.com/", ...asked })).toMatchObject({ ok: true });
    expect(calls.map(([k]) => k)).toEqual(["saveBookmark"]);
  });
});
