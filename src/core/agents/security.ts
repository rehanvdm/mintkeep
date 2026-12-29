// What the vault keeps so an agent can't change it by editing a file. Read at each unlock and kept in memory until the
// app quits. Browser-safe. Why: docs/architectural-design-records/0004-security-settings-in-the-vault.md
import {
  applyChange,
  DEFAULT_SECURITY,
  groupDeleted,
  profileRenamed,
  type AgentSecurity,
  type AgentSecurityChange,
  type RememberedApproval,
  type SecurityChange,
  type SecurityChangeResult,
} from "../../shared/agentSecurity";
import type { AgentGrant } from "../../shared/agents";
import { exportNameProblem } from "../../shared/exports";
import type { ServiceId } from "../../shared/tools";
import type { MfaAnswerResult, OrganiseResult, ProfileSummary, SetExportAsRequest, SetExportAsResult } from "../../shared/types";
import { isValidAutoLock } from "../../shared/vault";
import type { AppMeta } from "../meta";
import type { Prompts } from "../sessions/prompts";
import type { Vault } from "../vault/types";

export interface SecurityDeps {
  vault: Vault;
  prompts: Prompts;
  use?<T>(work: () => Promise<T>): Promise<T>;
  now(): number;
  onChange(): void;
  /**
   * The settings as if the vault had been read already. shortcut: the UI mock only, so its E2E scenarios don't start
   * with an unlock; the app always reads the vault.
   */
  initial?: AgentSecurity;
}

export type SecurityWait = { ok: false; code: "cancelled" | "timeout" | "unlock_needed"; message: string };

export function createSecurity(deps: SecurityDeps) {
  /** undefined until the first unlock of this run. */
  let cached: AgentSecurity | undefined = deps.initial;
  /** A rename or delete changed `cached` while the vault was locked: written at the next unlock. */
  let dirty = false;
  /** In memory, saved with the next write. */
  const usedAt = new Map<string, string>();
  let seq = 0;
  const use = <T>(work: () => Promise<T>) => (deps.use ? deps.use(work) : work());

  const withUse = (s: AgentSecurity): AgentSecurity => ({
    ...s,
    remembered: s.remembered.map((r) => (usedAt.has(r.id) ? { ...r, usedAt: usedAt.get(r.id) } : r)),
  });

  async function read(): Promise<AgentSecurity | undefined> {
    if (dirty && cached) {
      const r = await deps.vault.setAgents(withUse(cached));
      if (r.ok) dirty = false;
      return cached;
    }
    try {
      cached = (await deps.vault.getAgents()) ?? DEFAULT_SECURITY;
    } catch {
      // Locked meanwhile: keep what we had.
    }
    return cached;
  }

  async function load(): Promise<AgentSecurity | undefined> {
    const status = await deps.vault.status();
    if (status === "none") return DEFAULT_SECURITY;
    return status === "unlocked" ? use(read) : cached;
  }

  return {
    async get(): Promise<AgentSecurity | undefined> {
      const s = !cached || dirty ? await load() : cached;
      return s && withUse(s);
    },

    now: (): AgentSecurity => cached ?? DEFAULT_SECURITY,

    /** Read before anything can lock the vault again. Auto-lock is one of the settings, so this takes no lease. */
    async opened() {
      await read();
    },

    async ensure(o: { wait: boolean; profile: string; reason?: string; requestedBy?: "cli" | "app"; command?: string; caller?: string }): Promise<{ ok: true; security: AgentSecurity } | SecurityWait> {
      const known = cached ?? (await load());
      if (known) return { ok: true, security: withUse(known) };
      if (!o.wait) return { ok: false, code: "unlock_needed", message: "The vault is locked, so MintKeep doesn't know the agent rules yet." };
      return use(async () => {
        if ((await deps.vault.status()) !== "unlocked") {
          const r = await deps.prompts.ask({ kind: "unlock", profile: o.profile, requestedBy: o.requestedBy ?? "cli", ...(o.reason ? { reason: o.reason } : {}), ...(o.command ? { command: o.command } : {}), ...(o.caller ? { caller: o.caller } : {}) });
          if (!r.ok) return r;
        }
        const s = await load();
        return s ? { ok: true as const, security: withUse(s) } : { ok: false as const, code: "cancelled" as const, message: "The vault locked again." };
      });
    },

    reset() {
      cached = undefined;
      dirty = false;
      usedAt.clear();
      deps.onChange();
    },

    async change(c: SecurityChange, reason = "Changing this setting"): Promise<SecurityChangeResult> {
      if ((await deps.vault.status()) === "none") return { ok: false, code: "no_vault", message: "Set up the vault first. MintKeep keeps this setting in it." };
      return use(async () => {
        if ((await deps.vault.status()) !== "unlocked") {
          const r = await deps.prompts.ask({ kind: "unlock", profile: "", requestedBy: "app", reason });
          if (!r.ok) return r;
        }
        const current = cached ?? (await read());
        if (!current) return { ok: false, code: "locked", message: "The vault locked again. Try once more." };
        const r = applyChange(withUse(current), c, { now: deps.now(), id: () => `m${deps.now().toString(36)}${++seq}` });
        if (!r.ok) return { ok: false, code: "invalid", message: r.message };
        const saved = await deps.vault.setAgents(r.next);
        if (!saved.ok) return saved;
        cached = r.next;
        dirty = false;
        deps.onChange();
        return { ok: true };
      });
    },

    used(r: RememberedApproval) {
      usedAt.set(r.id, new Date(deps.now()).toISOString());
    },

    async profileRenamed(from: string, to: string | undefined) {
      await rewrite((s) => profileRenamed(s, from, to));
    },
    async groupDeleted(id: string) {
      await rewrite((s) => groupDeleted(s, id));
    },
    /** "Still needed" on the review banner: hidden for 30 days. No unlock: a lost write only shows the banner again. */
    async reviewed() {
      await rewrite((s) => ({ ...s, reviewedAt: deps.now() }));
    },
  };

  /** Written now when the vault is open, else at the next unlock. */
  async function rewrite(fn: (s: AgentSecurity) => AgentSecurity) {
    // shortcut: before the first unlock of a run a rename can't move the rule; it stays under the old name.
    if (!cached) return;
    cached = fn(cached);
    dirty = true;
    if ((await deps.vault.status()) === "unlocked") await load();
    deps.onChange();
  }
}

export type Security = ReturnType<typeof createSecurity>;

/** An agent can edit meta.json, so the vault has the last word. */
export async function exportRefusal(security: Pick<Security, "ensure">, profile: string, name: string): Promise<string | undefined> {
  const r = await security.ensure({ wait: true, profile, requestedBy: "app", reason: `Exporting ${profile} as ${name}` });
  if (!r.ok) return `The credentials weren't exported to ${name}: the vault is locked.`;
  if (r.security.exports[profile] === name) return undefined;
  return `The credentials weren't exported: ${name} wasn't set in MintKeep. Set the export name again in Edit profile.`;
}

/** The vault is held meanwhile, so "after each use" doesn't lock it before the new setting is saved. */
export async function unlockAndSet<R extends { ok: boolean }>(
  use: <T>(work: () => Promise<T>) => Promise<T>,
  unlock: () => Promise<R>,
  setAutoLock: (req: { minutes: number | null }) => Promise<unknown>,
  lockAfter: number | null | undefined,
): Promise<R> {
  if (lockAfter === undefined) return unlock();
  return use(async () => {
    const r = await unlock();
    if (r.ok) await setAutoLock({ minutes: lockAfter });
    return r;
  });
}

export interface SecurityApiDeps {
  security: Security;
  agents: { requests(): { id: string; profile: string; caller: string; policy?: string }[]; seen(ids: string[]): void; clearGrants(): void; endWholeGrants(): void };
  prompts: Pick<Prompts, "list" | "answer">;
  tools: { ruleChanged(service: ServiceId): void };
  read(): Promise<{ profiles: ProfileSummary[]; meta: AppMeta }>;
  setExportAs(req: SetExportAsRequest): Promise<OrganiseResult>;
  autoLockChanged(): void;
}

export function createSecurityApi(d: SecurityApiDeps) {
  async function setAutoLock(minutes: number | null): Promise<SecurityChangeResult> {
    if (!isValidAutoLock(minutes)) return { ok: false, code: "invalid", message: "Auto-lock must be between 1 minute and 24 hours." };
    const r = await d.security.change({ kind: "settings", set: { autoLockMinutes: minutes } }, "Changing when the vault locks");
    if (r.ok) d.autoLockChanged();
    return r;
  }

  async function change(c: AgentSecurityChange): Promise<SecurityChangeResult> {
    if (c.kind === "rule") {
      const { profiles, meta } = await d.read();
      const t = c.target;
      if (t.scope === "group" && !meta.groups.some((g) => g.id === t.id)) return { ok: false, code: "not_found", message: "That group no longer exists." };
      if (t.scope === "profile" && !profiles.some((p) => p.name === t.name)) return { ok: false, code: "not_found", message: `Profile "${t.name}" isn't in your AWS config.` };
    }
    const r = await d.security.change(c);
    // Grants made the other way would serve the wrong chats.
    if (r.ok && c.kind === "perChat") d.agents.clearGrants();
    if (r.ok && c.kind === "scopedOnly" && c.on) d.agents.endWholeGrants();
    if (r.ok && c.kind === "tool") d.tools.ruleChanged(c.service);
    return r;
  }

  return {
    changeAgentSecurity: ({ change: c }: { change: AgentSecurityChange }) => change(c),

    /** "Remember" saves its policy first, so a failure leaves the prompt open. */
    async answerAgentPrompt({ id, grant, remember }: { id: string; grant: AgentGrant; remember?: boolean }): Promise<MfaAnswerResult | SecurityChangeResult> {
      if (remember) {
        const p = d.prompts.list().find((x) => x.id === id && x.kind === "agent");
        if (!p) return { ok: false, code: "not_found", message: "That request is no longer waiting." };
        if (!p.policy || !p.caller) return { ok: false, code: "invalid", message: "Only a request with a policy can be remembered." };
        const saved = await change({ kind: "remember", profile: p.profile, caller: p.caller, policy: p.policy });
        if (!saved.ok) return saved;
      }
      return d.prompts.answer(id, grant);
    },

    async rememberRequest({ id }: { id: string }): Promise<SecurityChangeResult> {
      const r = d.agents.requests().find((x) => x.id === id);
      if (!r?.policy) return { ok: false, code: "not_found", message: "That request is no longer in the list." };
      const saved = await change({ kind: "remember", profile: r.profile, caller: r.caller, policy: r.policy });
      if (saved.ok) d.agents.seen([id]);
      return saved;
    },

    reviewedRemembered: () => d.security.reviewed(),
    setAutoLock: ({ minutes }: { minutes: number | null }) => setAutoLock(minutes),

    /** Edit profile's export name: the vault says it's allowed, meta.json has the copy the UI shows. */
    async setExportAs(req: SetExportAsRequest): Promise<SetExportAsResult> {
      const { profiles, meta } = await d.read();
      const name = req.name.trim();
      const problem = name && exportNameProblem(name, req.profile, profiles, meta.profiles);
      if (problem) return { ok: false, code: "invalid", message: `${problem}.` };
      const r = await d.security.change({ kind: "export", profile: req.profile, name }, "Changing the export name");
      return r.ok ? d.setExportAs({ profile: req.profile, name }) : r;
    },
  };
}
