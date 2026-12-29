// Kept in the encrypted vault, so an agent can't change it by editing a file. Pure and browser-safe.
import { DEFAULT_AGENT_RULE, isAgentGrant, isAgentRule, MAX_AGENT_CALLER, type AgentGrant, type AgentRule, type AgentRuleTarget } from "./agents";
import { checkPolicy, policyCovers, policyGaps, type AgentPolicy, type PolicyGap } from "./agentPolicy";
import { terminalCommandProblem } from "./terminal";
import { isServiceId, isToolRule, readToolRules, TOOL_CALLERS, type ServiceId, type ToolCaller, type ToolRule, type ToolRulesByService } from "./tools";
import type { Result, SettingsUpdate, VaultErrorCode } from "./types";
import { isValidAutoLock } from "./vault";

/** For one profile and one agent. No chat: each run of an agent is a new one. */
export interface RememberedApproval {
  id: string;
  profile: string;
  caller: string;
  /** Minified, as checked. */
  policy: string;
  /** ISO 8601. */
  at: string;
  /** ISO 8601. */
  usedAt?: string;
}

/** Until the vault's first unlock of a run, the defaults apply. */
export interface ProtectedSettings {
  /** false = `mintkeep guard` lets every tool call through. */
  guardHook: boolean;
  /** The agent dialog's primary answer. */
  agentDefaultGrant: AgentGrant;
  /** In minutes. 0 = after each use, null = when the app quits. Default: 12 hours. */
  autoLockMinutes: number | null;
  /** null = the one found automatically. */
  awsCli: string | null;
  /** null = the one found automatically. */
  firefox: string | null;
  /** Contains {cmd} and gets credentials. null = none. */
  terminalCommand: string | null;
}

export const DEFAULT_PROTECTED: ProtectedSettings = { guardHook: true, agentDefaultGrant: "hour", autoLockMinutes: 720, awsCli: null, firefox: null, terminalCommand: null };

export interface AgentSecurity {
  /** Absent = Ask. */
  defaultRule?: AgentRule;
  /** Group id → rule. */
  groups: Record<string, AgentRule>;
  /** Profile name → rule. */
  profiles: Record<string, AgentRule>;
  scopedOnly: boolean;
  perChat: boolean;
  remembered: RememberedApproval[];
  /** In ms. */
  reviewedAt?: number;
  /** Profile name → the name its credentials may be exported under. meta.json has the copy the UI shows. */
  exports: Record<string, string>;
  /** The rules for the CLI tools. Absent = the defaults. */
  tools?: ToolRulesByService;
  settings: ProtectedSettings;
}

export const DEFAULT_SECURITY: AgentSecurity = { groups: {}, profiles: {}, scopedOnly: true, perChat: true, remembered: [], exports: {}, settings: DEFAULT_PROTECTED };

export type AgentSecurityChange =
  | { kind: "rule"; target: AgentRuleTarget; rule: AgentRule | null }
  | { kind: "scopedOnly"; on: boolean }
  | { kind: "perChat"; on: boolean }
  | { kind: "remember"; profile: string; caller: string; policy: string }
  | { kind: "forget"; id: string }
  | { kind: "tool"; service: ServiceId; caller: ToolCaller; rule: ToolRule };

/** The app settings come through their own requests, which check them first. */
export type SecurityChange = AgentSecurityChange | { kind: "settings"; set: Partial<ProtectedSettings> } | { kind: "export"; profile: string; name: string };

/** `cancelled` / `timeout`: the user didn't unlock the vault. */
export type SecurityErrorCode = VaultErrorCode | "cancelled" | "timeout" | "invalid" | "not_found";
export type SecurityChangeResult = Result<SecurityErrorCode>;

export const REVIEW_REMEMBERED_MS = 30 * 24 * 3600_000;

const record = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const rules = (v: unknown): Record<string, AgentRule> =>
  Object.fromEntries(Object.entries(record(v)).filter((e): e is [string, AgentRule] => isAgentRule(e[1])));
const isText = (v: unknown): v is string => typeof v === "string" && v.length > 0;

/** Anything missing or odd falls back to the default (the strict one). */
export function readSecurity(v: unknown): AgentSecurity {
  const d = record(v);
  const remembered = (Array.isArray(d.remembered) ? d.remembered : []).flatMap((x): RememberedApproval[] => {
    const r = record(x);
    if (!isText(r.id) || !isText(r.profile) || !isText(r.caller) || !isText(r.policy) || !isText(r.at)) return [];
    return [{ id: r.id, profile: r.profile, caller: r.caller, policy: r.policy, at: r.at, ...(isText(r.usedAt) ? { usedAt: r.usedAt } : {}) }];
  });
  const s = record(d.settings);
  const tools = readToolRules(d.tools);
  return {
    ...(isAgentRule(d.defaultRule) && d.defaultRule !== DEFAULT_AGENT_RULE ? { defaultRule: d.defaultRule } : {}),
    groups: rules(d.groups),
    profiles: rules(d.profiles),
    scopedOnly: d.scopedOnly !== false,
    perChat: d.perChat !== false,
    remembered,
    ...(typeof d.reviewedAt === "number" ? { reviewedAt: d.reviewedAt } : {}),
    exports: Object.fromEntries(Object.entries(record(d.exports)).filter((e): e is [string, string] => isText(e[1]))),
    ...(Object.keys(tools).length ? { tools } : {}),
    settings: {
      guardHook: s.guardHook !== false,
      agentDefaultGrant: isAgentGrant(s.agentDefaultGrant) ? s.agentDefaultGrant : DEFAULT_PROTECTED.agentDefaultGrant,
      autoLockMinutes: isValidAutoLock(s.autoLockMinutes) ? s.autoLockMinutes : DEFAULT_PROTECTED.autoLockMinutes,
      awsCli: isText(s.awsCli) ? s.awsCli : null,
      firefox: isText(s.firefox) ? s.firefox : null,
      terminalCommand: terminalCommandProblem(s.terminalCommand) ? null : (s.terminalCommand as string),
    },
  };
}

export function splitSettings({ guardHook, agentDefaultGrant, terminalCommand, ...rest }: SettingsUpdate) {
  const set: Partial<ProtectedSettings> = {
    ...(guardHook === undefined ? {} : { guardHook }),
    ...(agentDefaultGrant === undefined ? {} : { agentDefaultGrant }),
    ...(terminalCommand === undefined ? {} : { terminalCommand }),
  };
  return { set: Object.keys(set).length ? set : undefined, rest };
}

/** The profile's own, else its group's, else the default. */
export function ruleFor(sec: AgentSecurity, profile: string, group: string | undefined): AgentRule {
  return sec.profiles[profile] ?? (group ? sec.groups[group] : undefined) ?? sec.defaultRule ?? DEFAULT_AGENT_RULE;
}

function setRule(sec: AgentSecurity, t: AgentRuleTarget, rule: AgentRule | null): AgentSecurity {
  if (t.scope === "default") {
    const { defaultRule: _, ...rest } = sec;
    return { ...rest, ...(rule && rule !== DEFAULT_AGENT_RULE ? { defaultRule: rule } : {}) };
  }
  const key = t.scope === "group" ? "groups" : "profiles";
  const name = t.scope === "group" ? t.id : t.name;
  const { [name]: _, ...rest } = sec[key];
  return { ...sec, [key]: rule ? { ...rest, [name]: rule } : rest };
}

export type ChangeResult = { ok: true; next: AgentSecurity } | { ok: false; message: string };

export function applyChange(sec: AgentSecurity, c: SecurityChange, ctx: { now: number; id: () => string }): ChangeResult {
  switch (c.kind) {
    case "rule": {
      if (c.rule !== null && !isAgentRule(c.rule)) return { ok: false, message: "Pick Allow, Ask or Deny." };
      if (c.target.scope === "default" && c.rule === null) return { ok: false, message: "The default needs a rule." };
      return { ok: true, next: setRule(sec, c.target, c.rule) };
    }
    case "scopedOnly":
      return { ok: true, next: { ...sec, scopedOnly: c.on } };
    case "perChat":
      return { ok: true, next: { ...sec, perChat: c.on } };
    case "remember": {
      const checked = checkPolicy(c.policy);
      if (!checked.ok) return { ok: false, message: checked.message };
      if (checked.policy.wildcardActions.length) return { ok: false, message: "A policy with wildcard actions can't be remembered." };
      const caller = c.caller.slice(0, MAX_AGENT_CALLER);
      const entry: RememberedApproval = { id: ctx.id(), profile: c.profile, caller, policy: checked.policy.text, at: new Date(ctx.now).toISOString() };
      // The same policy again replaces the old entry, so the list doesn't repeat.
      const others = sec.remembered.filter((r) => !(r.profile === c.profile && r.caller === caller && r.policy === entry.policy));
      return { ok: true, next: { ...sec, remembered: [...others, entry] } };
    }
    case "forget":
      return { ok: true, next: { ...sec, remembered: sec.remembered.filter((r) => r.id !== c.id) } };
    case "tool":
      if (!isServiceId(c.service) || !TOOL_CALLERS.includes(c.caller) || !isToolRule(c.rule)) return { ok: false, message: "Pick a rule from the list." };
      return { ok: true, next: { ...sec, tools: { ...sec.tools, [c.service]: { ...sec.tools?.[c.service], [c.caller]: c.rule } } } };
    case "settings":
      return { ok: true, next: { ...sec, settings: { ...sec.settings, ...c.set } } };
    case "export": {
      const { [c.profile]: _, ...exports } = sec.exports;
      return { ok: true, next: { ...sec, exports: c.name ? { ...exports, [c.profile]: c.name } : exports } };
    }
  }
}

/** `to` undefined = deleted. */
export function profileRenamed(sec: AgentSecurity, from: string, to: string | undefined): AgentSecurity {
  const { [from]: rule, ...profiles } = sec.profiles;
  const { [from]: exported, ...exports } = sec.exports;
  return {
    ...sec,
    exports: exported && to ? { ...exports, [to]: exported } : exports,
    profiles: rule && to ? { ...profiles, [to]: rule } : profiles,
    remembered: sec.remembered.flatMap((r) => (r.profile !== from ? [r] : to ? [{ ...r, profile: to }] : [])),
  };
}

export function groupDeleted(sec: AgentSecurity, id: string): AgentSecurity {
  const { [id]: _, ...groups } = sec.groups;
  return { ...sec, groups };
}

function rememberedPolicies(sec: AgentSecurity, profile: string, caller: string): { r: RememberedApproval; p: AgentPolicy }[] {
  return sec.remembered.flatMap((r) => {
    if (r.profile !== profile || r.caller !== caller) return [];
    const p = checkPolicy(r.policy);
    return p.ok ? [{ r, p: p.policy }] : [];
  });
}

const allowsOnly = ({ p }: { p: AgentPolicy }) => p.statements.every((s) => s.effect === "Allow");

/**
 * One approval that covers the request alone, else the first of this agent's policies when their Allow statements
 * together cover it.
 */
export function rememberedFor(sec: AgentSecurity, profile: string, caller: string, wanted: AgentPolicy): RememberedApproval | undefined {
  if (wanted.wildcardActions.length) return undefined;
  const mine = rememberedPolicies(sec, profile, caller);
  const alone = mine.find(({ p }) => policyCovers(p, wanted));
  if (alone) return alone.r;
  // Statements only: policyCovers reads the text only for a policy with a Deny, and those are left out here.
  const allowOnly = mine.filter(allowsOnly);
  const union: AgentPolicy = { text: "", statements: allowOnly.flatMap(({ p }) => p.statements), wildcardActions: [], wildcardResources: [] };
  return allowOnly.length > 1 && policyCovers(union, wanted) ? allowOnly[0]!.r : undefined;
}

/** undefined when there are none to compare with. Policies with a Deny are left out, as in rememberedFor. */
export function rememberedGaps(sec: AgentSecurity, profile: string, caller: string, wanted: AgentPolicy): PolicyGap[] | undefined {
  const mine = rememberedPolicies(sec, profile, caller).filter(allowsOnly);
  return mine.length ? policyGaps(mine.flatMap(({ p }) => p.statements), wanted) : undefined;
}

/** Counts from the last review, or from the oldest approval. */
export function reviewDue(sec: AgentSecurity | undefined, now: number): boolean {
  if (!sec?.remembered.length) return false;
  const oldest = Math.min(...sec.remembered.map((r) => Date.parse(r.at)));
  return now - Math.max(oldest, sec.reviewedAt ?? 0) >= REVIEW_REMEMBERED_MS;
}
