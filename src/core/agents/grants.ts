// Memory only. Browser-safe. Why: docs/architectural-design-records/0003-agents-ask-for-access.md
import { GRANT_MS, grantLeft, type AgentGrant, type AgentGrantEntry } from "../../shared/agents";
import { checkPolicy, mergePolicies, policyCovers, type AgentPolicy } from "../../shared/agentPolicy";
import type { ProcessCredentials } from "../sts";

const grantPolicy = (g: AgentGrantEntry): AgentPolicy | undefined => {
  const r = g.policy ? checkPolicy(g.policy) : undefined;
  return r?.ok ? r.policy : undefined;
};

/** A grant without a policy is the whole profile. */
export function grantCovers(g: AgentGrantEntry, wanted: AgentPolicy | undefined): boolean {
  if (!g.policy) return true;
  const had = grantPolicy(g);
  return !!had && !!wanted && policyCovers(had, wanted);
}

/** No policy = the whole profile. More on a scoped grant = both, merged when they fit. */
function grantedAfterYes(had: AgentGrantEntry | undefined, wanted: AgentPolicy | undefined): string | undefined {
  if (!wanted) return undefined;
  const old = had && grantPolicy(had);
  return (old && mergePolicies(old, wanted))?.text ?? wanted.text;
}

/** In `toISOString` format, so grants compare as strings. */
export const earlier = (a: string, b: string | undefined) => (b && Date.parse(b) < Date.parse(a) ? new Date(b).toISOString() : a);

export type GrantHolder = Pick<AgentGrantEntry, "caller" | "chat">;

export function createGrants(now: () => number, onChange: () => void) {
  /** `${profile}\n${caller}\n${chat}` → grant. */
  const grants = new Map<string, AgentGrantEntry>();
  const key = (profile: string, who: GrantHolder) => `${profile}\n${who.caller}\n${who.chat ?? ""}`;
  const scoped = new Map<string, { policy?: string; until: string; credentials: ProcessCredentials }>();
  /** How often each grant was taken away (End, Stop, lock, …), so nothing brings one back or serves it afterwards. */
  const taken = new Map<string, number>();
  /** Grants that wait for the profile's credentials, by number of waiting requests. Not shown yet. */
  const held = new Map<string, number>();
  /** Each grant's way back to what the holder had before it, for a yes that comes to nothing. */
  const undos = new WeakMap<AgentGrantEntry, () => void>();

  function prune() {
    const t = now();
    for (const [k, g] of grants) if (grantLeft(g, t) <= 0) grants.delete(k);
    for (const k of scoped.keys()) if (!grants.has(k)) scoped.delete(k);
  }

  function get(profile: string, who: GrantHolder): AgentGrantEntry | undefined {
    prune();
    return grants.get(key(profile, who));
  }

  /** Its own grant, else the agent's grant that no chat holds. */
  function find(profile: string, who: GrantHolder): AgentGrantEntry | undefined {
    return get(profile, who) ?? (who.chat ? get(profile, { caller: who.caller }) : undefined);
  }

  /** Longest first. The entries themselves, not copies. */
  function all(): AgentGrantEntry[] {
    prune();
    return [...grants.values()].filter((g) => !held.has(key(g.profile, g))).sort((a, b) => b.until.localeCompare(a.until));
  }

  /** The result returns false once this grant has been taken away. */
  function watch(profile: string, who: GrantHolder): () => boolean {
    const k = key(profile, who);
    const seen = taken.get(k);
    return () => taken.get(k) === seen;
  }

  function end(which: (g: AgentGrantEntry) => boolean): boolean {
    let had = false;
    for (const [k, g] of [...grants]) {
      if (!which(g)) continue;
      grants.delete(k);
      scoped.delete(k);
      held.delete(k);
      taken.set(k, (taken.get(k) ?? 0) + 1);
      had = true;
    }
    if (had) onChange();
    return had;
  }

  return {
    get,
    find,
    all,
    watch,
    end,

    /** A shorter yes doesn't cut a longer grant. `endsBy`: the session's end, for a session grant. */
    allow(
      profile: string,
      who: GrantHolder,
      grant: AgentGrant,
      reason: string | undefined,
      wanted: AgentPolicy | undefined,
      { endsBy, agentSession, sessionName }: { endsBy?: string; agentSession?: string; sessionName?: string } = {},
    ): AgentGrantEntry {
      const t = now();
      const had = find(profile, who);
      const policy = grantedAfterYes(had, wanted);
      const asked = earlier(new Date(t + GRANT_MS[grant]).toISOString(), endsBy);
      const longer = had && had.until > asked ? had : undefined;
      const g: AgentGrantEntry = {
        profile,
        caller: who.caller,
        ...(who.chat ? { chat: who.chat } : {}),
        grant: longer?.grant ?? grant,
        at: new Date(t).toISOString(),
        until: longer?.until ?? asked,
        ...(reason ? { reason } : {}),
        ...(policy ? { policy } : {}),
        ...(agentSession ? { agentSession } : {}),
        ...(sessionName ? { sessionName } : {}),
      };
      const k = key(profile, who);
      // A held grant isn't one to go back to: it has no credentials yet.
      const before = held.has(k) ? undefined : get(profile, who);
      const kept = watch(profile, who);
      undos.set(g, () => {
        if (before && kept()) grants.set(k, before);
        else grants.delete(k);
      });
      grants.set(k, g);
      return g;
    },

    /** Puts back what the holder had before `g`. Requests that share `g`'s prompt share the undo. */
    undoOf: (g: AgentGrantEntry | undefined): (() => void) => (g && undos.get(g)) ?? (() => undefined),

    /**
     * Keep the agent's grant off the rows (and from an unnamed agent) until the profile has credentials (`show`).
     * Call the returned function when this request fails: true when no other request waits and none got credentials,
     * so the grant has to go.
     */
    hold(profile: string, who: GrantHolder): () => boolean {
      const k = key(profile, who);
      held.set(k, (held.get(k) ?? 0) + 1);
      onChange();
      return () => {
        const waiting = held.get(k);
        if (waiting === undefined) return false;
        if (waiting > 1) return held.set(k, waiting - 1), false;
        return held.delete(k);
      };
    },
    show(profile: string, who: GrantHolder) {
      held.delete(key(profile, who));
    },

    cached(g: AgentGrantEntry): ProcessCredentials | undefined {
      const hit = scoped.get(key(g.profile, g));
      return hit && hit.policy === g.policy && hit.until === g.until ? hit.credentials : undefined;
    },
    cache(g: AgentGrantEntry, credentials: ProcessCredentials) {
      scoped.set(key(g.profile, g), { ...(g.policy ? { policy: g.policy } : {}), until: g.until, credentials });
    },
  };
}
