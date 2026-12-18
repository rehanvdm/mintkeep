// Only expiry times are kept here. Browser-safe.
import type { ActiveSession, ProfileSummary } from "../../shared/types";

export interface CliCachePort {
  /** Profiles without any are left out. */
  expiries(profiles: string[]): Promise<Map<string, string>>;
  /** false = there was nothing to delete. */
  remove(profile: string): Promise<boolean>;
}

export interface SessionTrackerDeps {
  cache: CliCachePort;
  vaultSessions(): ActiveSession[];
  forgetVault(profile: string): void;
  now(): number;
}

export function createSessionTracker(deps: SessionTrackerDeps) {
  /** For profiles the CLI doesn't cache: credentials the app fetched itself. */
  const observed = new Map<string, string>();
  const live = (iso: string | undefined) => (iso && Date.parse(iso) > deps.now() ? iso : undefined);

  return {
    observe(profile: string, expiresAt: string | undefined) {
      if (expiresAt) observed.set(profile, expiresAt);
    },
    /** Soonest expiry first. */
    async list(profiles: ProfileSummary[]): Promise<ActiveSession[]> {
      const vault = new Map(deps.vaultSessions().map((s) => [s.profile, s.expiresAt]));
      const usable = profiles.filter((p) => p.canOpenConsole);
      // The app holds the session, not the CLI.
      const appHeld = (p: ProfileSummary) => p.vault || p.appRole;
      const cached = await deps.cache.expiries(usable.filter((p) => !appHeld(p)).map((p) => p.name)).catch(() => new Map<string, string>());
      return usable
        .flatMap((p): ActiveSession[] => {
          // The CLI's cache wins over what the app saw: a terminal may have refreshed the credentials since.
          const expiresAt = appHeld(p) ? live(vault.get(p.name)) : (live(cached.get(p.name)) ?? live(observed.get(p.name)));
          return expiresAt ? [{ profile: p.name, expiresAt }] : [];
        })
        .sort((a, b) => a.expiresAt.localeCompare(b.expiresAt) || a.profile.localeCompare(b.profile));
    },
    /** The credentials stay valid at AWS until they expire. */
    async stop(profile: ProfileSummary): Promise<void> {
      observed.delete(profile.name);
      if (profile.vault || profile.appRole) deps.forgetVault(profile.name);
      else await deps.cache.remove(profile.name);
    },
    /** true = it had one. */
    async stopIfLive(profile: ProfileSummary): Promise<boolean> {
      const live = (await this.list([profile])).length > 0;
      if (live) await this.stop(profile);
      return live;
    },
    forget(name: string) {
      observed.delete(name);
    },
  };
}

export type SessionTracker = ReturnType<typeof createSessionTracker>;

/** For the UI mock. */
export function memoryCliCache(): CliCachePort & { set(profile: string, expiresAt: string): void; get(profile: string): string | undefined } {
  const m = new Map<string, string>();
  return {
    set: (profile, expiresAt) => void m.set(profile, expiresAt),
    get: (profile) => m.get(profile),
    expiries: async (profiles) => new Map(profiles.flatMap((p): [string, string][] => (m.has(p) ? [[p, m.get(p)!]] : []))),
    remove: async (profile) => m.delete(profile),
  };
}
