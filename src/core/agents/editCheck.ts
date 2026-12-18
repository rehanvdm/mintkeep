import type { Touch } from "../../shared/agentActions";
import type { AgentGrantEntry } from "../../shared/agents";
import { ruleFor, type AgentSecurity } from "../../shared/agentSecurity";
import { groupOf } from "../meta";
import type { AgentSnapshot } from ".";

const RANK = { deny: 0, ask: 1, allow: 2 } as const;
const ONLY = "so only the user can make this change, in MintKeep.";

/**
 * Why the edit may not go through: afterwards an agent could use a profile without asking (its rule is Allow, it
 * has a remembered approval or a live grant), a Deny profile's access gets a new name, or the change points such a
 * profile at other credentials. undefined = it may.
 */
export function editProblem(sec: AgentSecurity, s: AgentSnapshot, live: AgentGrantEntry[], touches: Touch[]): string | undefined {
  const find = (name: string) => s.profiles.find((p) => p.name === name);
  const free = (name: string, group: string | undefined) =>
    ruleFor(sec, name, group) === "allow" || sec.remembered.some((r) => r.profile === name) || live.some((g) => g.profile === name);
  const freeNow = (name: string) => {
    const p = find(name);
    return Boolean(p && free(p.name, groupOf(s.meta, p)));
  };
  for (const t of touches) {
    if (t.kind === "profile" && freeNow(t.name)) return `Agents may use ${t.name} without asking, ${ONLY}`;
    if (t.kind === "sso-session") {
      const used = s.profiles.find((p) => p.ssoSession === t.name && freeNow(p.name));
      if (used) return `Agents may use ${used.name}, which signs in with ${t.name}, without asking, ${ONLY}`;
    }
    if (t.kind === "new") {
      const from = t.from ? find(t.from) : undefined;
      const group = groupOf(s.meta, { name: t.name, accountId: t.accountId ?? from?.accountId });
      if (free(t.name, group)) return `Agents could use ${t.name} without asking, ${ONLY}`;
      // A rename takes its rule along; a copy doesn't.
      if (t.copies && from && ruleFor(sec, from.name, groupOf(s.meta, from)) === "deny" && ruleFor(sec, t.name, group) !== "deny") {
        return `Agents may not use ${from.name}, and ${t.name} would give them its access, ${ONLY}`;
      }
    }
    if (t.kind === "group-delete" && sec.groups[t.id]) return `The group has its own agent rule, ${ONLY}`;
    if (t.kind === "group") {
      const p = find(t.profile);
      const target = t.group === null ? undefined : s.meta.groups.find((g) => g.name === t.group)?.id;
      if (!p || (t.group !== null && !target)) continue;
      // The group can be stored on the account, so every profile of the account may move.
      for (const x of p.accountId ? s.profiles.filter((y) => y.accountId === p.accountId) : [p]) {
        if (RANK[ruleFor(sec, x.name, target)] > RANK[ruleFor(sec, x.name, groupOf(s.meta, x))]) return `In that group agents get more access to ${x.name}, ${ONLY}`;
      }
    }
  }
  return undefined;
}
