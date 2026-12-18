// The app gets the credentials first, so unlock / MFA / SSO errors show here and no window opens on failure. The
// terminal gets only a one-time ticket. Browser-safe.
import type { EnvCredentials } from "../../shared/envVars";
import type { OpenTerminalResult } from "../../shared/types";
import type { CredentialsResult } from "../sessions/broker";
import { credentialTarget, profileCredentials, type OpenConsoleDeps } from "../console";

/** How long a ticket can wait for its terminal: a first start may ask to allow controlling the terminal app. */
export const TICKET_TTL_MS = 2 * 60_000;

export interface TerminalGrant {
  profile: string;
  region?: string;
  creds: EnvCredentials;
}

export interface TicketStore {
  issue(grant: TerminalGrant): string;
  /** Works once: a used, revoked or expired ticket gives undefined. */
  take(ticket: string): TerminalGrant | undefined;
  revoke(ticket: string): void;
  clear(): void;
  size(): number;
}

export function createTicketStore(opts: { now?: () => number; ttlMs?: number } = {}): TicketStore {
  const now = opts.now ?? Date.now;
  const ttl = opts.ttlMs ?? TICKET_TTL_MS;
  const tickets = new Map<string, { grant: TerminalGrant; expires: number }>();
  const sweep = () => {
    for (const [t, e] of tickets) if (e.expires <= now()) tickets.delete(t);
  };
  return {
    issue(grant) {
      sweep();
      const bytes = crypto.getRandomValues(new Uint8Array(24));
      const ticket = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
      tickets.set(ticket, { grant, expires: now() + ttl });
      return ticket;
    },
    take(ticket) {
      sweep();
      const e = tickets.get(ticket);
      tickets.delete(ticket);
      return e?.grant;
    },
    revoke: (ticket) => void tickets.delete(ticket),
    clear: () => tickets.clear(),
    size: () => (sweep(), tickets.size),
  };
}

export type PreparedTerminal =
  | { ok: true; name: string; start(ticket: string): Promise<{ ok: true } | { ok: false; message: string }> }
  | { ok: false; message: string };

export interface OpenTerminalDeps extends Pick<OpenConsoleDeps, "cli" | "profiles" | "onCredentials"> {
  /** An MFA session, or a session without MFA. Never the keys. */
  vaultCredentials(profile: string): Promise<CredentialsResult>;
  tickets: Pick<TicketStore, "issue" | "revoke">;
  /** Checked before any credentials are fetched. */
  terminal(): Promise<PreparedTerminal>;
}

export async function openTerminal(req: { profile: string }, deps: OpenTerminalDeps): Promise<OpenTerminalResult> {
  const target = credentialTarget(req.profile, deps, "Opening a terminal");
  if (!target.ok) return target;
  const terminal = await deps.terminal();
  if (!terminal.ok) return { ok: false, code: "terminal_failed", message: terminal.message };
  const { profile, cli } = target;
  const creds = await profileCredentials(profile, deps, cli);
  if (!creds.ok) return creds;
  const exportedTo = (await deps.onCredentials?.(profile.name, creds.creds)) || {};
  const ticket = deps.tickets.issue({ profile: profile.name, region: profile.region, creds: creds.creds });
  const started = await terminal.start(ticket);
  if (!started.ok) {
    deps.tickets.revoke(ticket);
    return { ok: false, code: "terminal_failed", message: started.message };
  }
  return { ok: true, terminal: terminal.name, expiresAt: creds.creds.expiration, ...exportedTo };
}
