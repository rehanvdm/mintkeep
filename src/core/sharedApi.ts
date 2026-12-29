// What the backend and the UI mock do the same way, written once so the two can't drift. Browser-safe.
import { splitSettings } from "../shared/agentSecurity";
import type { Api } from "../shared/api";
import { settingsUpdate } from "../shared/settings";
import type { ConfigErrorCode, FailureOf, ProfileSummary } from "../shared/types";
import type { createAgents } from "./agents";
import type { createSecurity } from "./agents/security";
import type { ParsedProfiles } from "./awsConfig/profiles";
import type { ConfigEdit } from "./awsConfig/write";
import { copyAgentPolicy } from "./copyText";
import type { createExports } from "./exports";
import type { createHotkey } from "./hotkey";
import type { createMetaActions } from "./meta";
import type { createProfileActions } from "./profileActions";
import type { createSessionTracker } from "./sessions/activity";
import type { createPrompts } from "./sessions/prompts";
import type { Settings } from "./settings";
import { planCreateProfiles, planSaveSession, planUpgradeSso } from "./sso/configEdits";
import type { createTicketStore } from "./terminal/open";
import type { Vault } from "./vault/types";
import { planCreateRoleProfile } from "./vault/configEdits";

type Agents = ReturnType<typeof createAgents>;
type Security = ReturnType<typeof createSecurity>;

export function createProfileCleanup(d: {
  /** Late-bound: the agents are made after the profile actions. */
  endGrants: (profile: string) => void;
  security: Pick<Security, "profileRenamed">;
  tracker: ReturnType<typeof createSessionTracker>;
  meta: Pick<ReturnType<typeof createMetaActions>, "profileRenamed" | "profileDeleted">;
  exporter: Pick<ReturnType<typeof createExports>, "renamed" | "deleting" | "stop">;
}) {
  return {
    async afterRename(from: string, to: string) {
      d.endGrants(from);
      await d.security.profileRenamed(from, to);
      d.tracker.forget(from);
      await d.meta.profileRenamed(from, to);
      await d.exporter.renamed(from, to).catch(() => undefined);
    },
    async afterDelete(name: string) {
      d.endGrants(name);
      await d.security.profileRenamed(name, undefined);
      d.tracker.forget(name);
      await d.exporter.deleting(name).catch(() => undefined);
      await d.meta.profileDeleted(name);
    },
    /** true = there was one. */
    async stopSession(p: ProfileSummary) {
      d.endGrants(p.name);
      const stopped = await d.tracker.stopIfLive(p);
      await d.exporter.stop(p.name).catch(() => undefined);
      return stopped;
    },
    async stop(p: ProfileSummary) {
      d.endGrants(p.name);
      await d.tracker.stop(p);
      await d.exporter.stop(p.name);
    },
  };
}

export interface SharedApiDeps {
  loadProfiles(): Promise<ParsedProfiles>;
  editConfig<R>(plan: (text: string, parsed: ParsedProfiles) => ConfigEdit<R>): Promise<R | FailureOf<ConfigErrorCode>>;
  ensureCliTool(): Promise<{ ok: true; path: string } | { ok: false; message: string }>;
  vault: Pick<Vault, "status">;
  security: Pick<Security, "now" | "get" | "change" | "reset" | "groupDeleted">;
  meta: Pick<ReturnType<typeof createMetaActions>, "deleteGroup">;
  agents: Pick<Agents, "clearGrants" | "policyText">;
  prompts: Pick<ReturnType<typeof createPrompts>, "list">;
  cleanup: Pick<ReturnType<typeof createProfileCleanup>, "stop">;
  profiles: Pick<ReturnType<typeof createProfileActions>, "lockVault" | "resetVault">;
  tickets: Pick<ReturnType<typeof createTicketStore>, "clear">;
  vaultSso: { clear(): void };
  tools: { locked(): void; reset(): Promise<void> };
  hotkey: ReturnType<typeof createHotkey>;
  savedHotkey(): Promise<string | null>;
  saveSettings(update: Partial<Settings>): Promise<{ ok: true } | FailureOf<"write_failed">>;
  autoUpdateOn(): void;
  promptBadgeChanged?(): void;
  writeClipboard(text: string): boolean | Promise<boolean>;
}

export function createSharedApi(d: SharedApiDeps) {
  return {
    async stopSession({ profile }) {
      const p = (await d.loadProfiles()).profiles.find((x) => x.name === profile);
      if (!p) return { ok: false, code: "profile_not_found", message: `Profile "${profile}" isn't in your AWS config.` };
      try {
        await d.cleanup.stop(p);
      } catch (err) {
        return { ok: false, code: "failed", message: `Couldn't remove the cached credentials (${(err as NodeJS.ErrnoException).code ?? err}).` };
      }
      return { ok: true };
    },
    async deleteGroup(req) {
      const r = await d.meta.deleteGroup(req);
      if (r.ok) await d.security.groupDeleted(req.id);
      return r;
    },
    // A remembered approval's policy too.
    async copyAgentPolicy({ id }) {
      const text = d.agents.policyText(id, d.prompts.list()) ?? (await d.security.get())?.remembered.find((r) => r.id === id)?.policy;
      return copyAgentPolicy(text, d.writeClipboard);
    },
    async saveSettings(req) {
      const r = settingsUpdate(req, d.security.now().settings.terminalCommand);
      if (!r.ok) return r;
      const { set: kept, rest } = splitSettings(r.update);
      if (kept) {
        const changed = await d.security.change({ kind: "settings", set: kept });
        if (!changed.ok) return changed;
      }
      const before = await d.savedHotkey();
      const next = r.update.hotkey;
      const taken = next === undefined ? undefined : d.hotkey.change(before, next);
      if (taken) return taken;
      const saved = await d.saveSettings(rest);
      if (!saved.ok && next !== undefined) d.hotkey.restore(before);
      if (saved.ok && r.update.autoUpdate) d.autoUpdateOn();
      if (saved.ok && r.update.promptBadge !== undefined) d.promptBadgeChanged?.();
      return saved;
    },
    async saveSsoSession(req) {
      // A new session goes into the vault when there is one.
      const inVault = req.create && (await d.vault.status()) !== "none";
      return d.editConfig((text, parsed) => planSaveSession(text, parsed, req, inVault));
    },
    upgradeSso(req) {
      return d.editConfig((text, parsed) => planUpgradeSso(text, parsed, req));
    },
    async createSsoProfiles(req) {
      // Profiles in a session in the vault run the `mintkeep` command.
      let program = "mintkeep";
      if ((await d.loadProfiles()).ssoSessions.find((s) => s.name === req.session)?.vault) {
        const tool = await d.ensureCliTool();
        if (!tool.ok) return { ok: false, code: "write_failed", message: tool.message };
        program = tool.path;
      }
      return d.editConfig((text, parsed) => planCreateProfiles(text, parsed, req, program));
    },
    createRoleProfile(req) {
      return d.editConfig((text, parsed) => planCreateRoleProfile(text, parsed, req));
    },
    async lockVault() {
      d.tickets.clear();
      d.agents.clearGrants();
      d.vaultSso.clear();
      d.tools.locked();
      await d.profiles.lockVault();
    },
    async resetVault() {
      d.tickets.clear();
      d.agents.clearGrants();
      d.security.reset();
      d.vaultSso.clear();
      await d.tools.reset();
      return d.profiles.resetVault();
    },
  } satisfies Partial<Api>;
}
