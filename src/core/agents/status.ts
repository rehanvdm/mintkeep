import {
  type AgentAccess,
  type AgentCredentials,
  type AgentProfile,
  type AgentRule,
} from "../../shared/agents";
import type { ActiveSession, LegacySsoSummary, ProfileSummary, SsoSessionSummary, VaultStatus } from "../../shared/types";
import { DEFAULT_SECURITY, ruleFor, type AgentSecurity } from "../../shared/agentSecurity";
import { sourceRoot } from "../../shared/vault";
import { companionName } from "../awsConfig/profiles";
import { groupOf, type AppMeta } from "../meta";

/** The profile's own, else its group's, else the default. */
export function agentRule(security: AgentSecurity, meta: AppMeta, p: Pick<ProfileSummary, "name" | "accountId">): AgentRule {
  return ruleFor(security, p.name, groupOf(meta, p));
}

export interface AgentStatusInput {
  profiles: ProfileSummary[];
  meta: AppMeta;
  security: AgentSecurity | undefined;
  sessions: ActiveSession[];
  ssoSessions: SsoSessionSummary[];
  legacySso: LegacySsoSummary[];
  vault: VaultStatus;
  grants: ReadonlyMap<string, { until: string; policy?: string }>;
}

type SessionInput = Pick<AgentStatusInput, "profiles" | "sessions" | "ssoSessions" | "legacySso">;

function ssoLogin(root: ProfileSummary, input: SessionInput) {
  return root.ssoSession
    ? input.ssoSessions.find((s) => s.name === root.ssoSession)?.login
    : input.legacySso.find((g) => g.profiles.includes(root.name))?.login;
}

/** undefined: no such session (plain keys, another tool's command). `until` absent: not started or signed in now. */
export function profileSession(name: string, input: SessionInput): { until?: string } | undefined {
  const self = input.profiles.find((p) => p.name === name);
  // A role the app assumes itself has its own session.
  const root = self?.appRole ? self : sourceRoot(input.profiles, name);
  if (root?.vault || root?.appRole) {
    const live = input.sessions.find((s) => s.profile === root.name);
    return live ? { until: live.expiresAt } : {};
  }
  if (root?.kind !== "sso") return undefined;
  const login = ssoLogin(root, input);
  if (!login) return undefined;
  return login.status === "signed-in" && login.expiresAt ? { until: login.expiresAt } : {};
}

function credentialsOf(p: ProfileSummary, input: AgentStatusInput): { credentials: AgentCredentials; expiresAt?: string } {
  const live = input.sessions.find((s) => s.profile === p.name);
  if (live) return { credentials: "live", expiresAt: live.expiresAt };
  if (p.legacy) return { credentials: "unavailable" };
  const root = sourceRoot(input.profiles, p.name);
  if (!root) return { credentials: "unknown" };
  if (root.vault && root.kind !== "sso") {
    if (input.vault === "none") return { credentials: "unavailable" };
    // A role on a vault user: the user's live session is enough, the AWS CLI assumes the role itself. A role the
    // app assumes itself needs its own AssumeRole (and MFA code).
    if (root !== p && !p.appRole && input.sessions.some((s) => s.profile === root.name)) return { credentials: "ready" };
    if (input.vault === "locked") return { credentials: "needs-unlock" };
    return { credentials: root.mfa || (p.appRole && p.mfa) ? "needs-mfa" : "ready" };
  }
  if (root.kind === "sso") {
    const login = ssoLogin(root, input);
    if (!login) return { credentials: "unknown" };
    return login.status === "signed-in" ? { credentials: "ready", expiresAt: login.expiresAt } : { credentials: "signed-out" };
  }
  if (root.kind === "iam-user") return { credentials: "ready" };
  return { credentials: "unknown" };
}

const SCOPED_NEXT = "request access with a policy (agents get scoped credentials only)";
const UNSCOPABLE_NEXT = "agents can't use this profile: only vault, SSO and role profiles can be scoped (ask the user to move its keys into the vault)";

const NEXT: Partial<Record<AgentCredentials | AgentAccess | "rules", string>> = {
  ask: "request access so the user can allow it",
  denied: "the user doesn't allow agents to use this profile; don't ask",
  "signed-out": "request access: the user signs in to SSO in the browser",
  "needs-unlock": "request access: the user unlocks the vault in MintKeep",
  rules: "request access: the user unlocks the vault in MintKeep, where the agent rules are kept",
  "needs-mfa": "request access: the user enters an MFA code in MintKeep",
  unavailable: "the user has to fix this profile in MintKeep first",
};

export function agentProfiles(input: AgentStatusInput): AgentProfile[] {
  const { meta } = input;
  // Before the first unlock the rules aren't known: every profile is Ask, scoped only, and a request unlocks first.
  const security = input.security ?? DEFAULT_SECURITY;
  const scopedOnly = security.scopedOnly;
  return input.profiles.map((p): AgentProfile => {
    const rule = agentRule(security, meta, p);
    // Under Allow, a grant only exists for a policy; under Ask, it's the user's yes.
    const grant = rule !== "deny" ? input.grants.get(p.name) : undefined;
    const grantedUntil = grant?.until;
    const access: AgentAccess = rule === "allow" ? "allowed" : rule === "deny" ? "denied" : grantedUntil ? "granted" : "ask";
    const companion = Boolean(grant && (grant.policy || scopedOnly));
    const scopedMissing = Boolean(scopedOnly && !grant && rule !== "deny");
    const { credentials, expiresAt } = credentialsOf(p, input);
    const accessOk = (access === "allowed" || access === "granted") && !scopedMissing;
    const credentialsOk = credentials === "live" || credentials === "ready" || credentials === "unknown";
    const own = meta.profiles[p.name];
    const groupId = groupOf(meta, p);
    const accountName = p.accountId ? meta.accounts[p.accountId]?.name : undefined;
    const nextStep = () => {
      if (!input.security && !grant) return NEXT.rules;
      if (scopedMissing) return p.canOpenConsole ? SCOPED_NEXT : UNSCOPABLE_NEXT;
      if (!accessOk) return NEXT[access];
      return credentialsOk ? undefined : NEXT[credentials];
    };
    const next = nextStep();
    return {
      name: p.name,
      ...(p.accountId ? { accountId: p.accountId } : {}),
      ...(accountName ? { accountName } : {}),
      ...(p.roleName ? { roleName: p.roleName } : {}),
      ...(p.region ? { region: p.region } : {}),
      ...(p.partition ? { partition: p.partition } : {}),
      ...(groupId ? { group: meta.groups.find((g) => g.id === groupId)?.name } : {}),
      ...(own?.note ? { note: own.note } : {}),
      access,
      ...(grantedUntil ? { grantedUntil } : {}),
      ...(grant?.policy ? { grantedPolicy: JSON.parse(grant.policy) as Record<string, unknown> } : {}),
      ...(accessOk && credentialsOk ? { useProfile: companion ? companionName(p.name) : p.name } : {}),
      credentials,
      ...(expiresAt ? { expiresAt } : {}),
      ...(next ? { next } : {}),
    };
  });
}
