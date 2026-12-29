// Work that needs the keys runs inside `use()`. When the last one finishes, the vault locks again. Browser-safe.
import type { Prompts } from "../sessions/prompts";
import type { Prompt } from "../../shared/types";
import type { Vault } from "./types";

/** Auto-lock setting: 0 = after each use, a number = that many minutes after unlocking, null = never. */
export const LOCK_EACH_USE = 0;

/**
 * How long a dialog's own unlock keeps the key for the dialog's next call. The end of that call locks the vault at
 * once.
 */
export const HANDOFF_MS = 60_000;

export interface VaultUseDeps {
  vault: Vault;
  /** Read on every release, so a change applies at once. */
  lockAfter(): number | null;
  /** Called before anything can lock again. */
  onUnlock?(): Promise<void>;
  onLock?(): void;
  handoffMs?: number;
}

export function createVaultUse({ vault, lockAfter, onUnlock, onLock, handoffMs = HANDOFF_MS }: VaultUseDeps) {
  let holders = 0;
  let handoff: ReturnType<typeof setTimeout> | undefined;
  /** The keys were read or written since the dialog's unlock: its work is done. */
  let touched = false;

  async function opening<R extends { ok: boolean }>(result: Promise<R>): Promise<R> {
    const r = await result;
    if (r.ok) await onUnlock?.();
    return r;
  }

  /** Records that the keys were used. */
  const tracked: Vault = {
    status: () => vault.status(),
    keyNeeded: () => vault.keyNeeded(),
    create: (p, k) => opening(vault.create(p, k)),
    unlock: (p, k) => opening(vault.unlock(p, k)),
    showKey: (p) => vault.showKey(p),
    reset: () => vault.reset(),
    lock: () => vault.lock(),
    changePassword: (c, n) => opening(vault.changePassword(c, n)),
    changeKey: (p, k) => opening(vault.changeKey(p, k)),
    get: (profile) => ((touched = true), vault.get(profile)),
    set: (profile, secret) => ((touched = true), vault.set(profile, secret)),
    remove: (profile) => ((touched = true), vault.remove(profile)),
    getSso: (session) => ((touched = true), vault.getSso(session)),
    setSso: (session, secret) => ((touched = true), vault.setSso(session, secret)),
    getTools: () => ((touched = true), vault.getTools()),
    setTools: (tools) => ((touched = true), vault.setTools(tools)),
    getAgents: () => vault.getAgents(),
    setAgents: (security) => vault.setAgents(security),
  };

  const eachUse = () => lockAfter() === LOCK_EACH_USE;

  function clearHandoff() {
    if (handoff) clearTimeout(handoff);
    handoff = undefined;
  }

  async function lockNow() {
    clearHandoff();
    if ((await vault.status()) !== "unlocked") return;
    vault.lock();
    onLock?.();
  }

  /**
   * Each-use mode only. A dialog's unlock is kept until work actually used the keys, so a try that failed first doesn't
   * ask again.
   */
  function release() {
    if (holders === 0 && eachUse() && (!handoff || touched)) void lockNow();
  }

  return {
    /** Pass this to the code that reads the keys (instead of the vault itself). */
    vault: tracked,
    /**
     * Counted from before any unlock prompt, so requests that share one prompt all get to use the key before it is
     * dropped.
     */
    async use<T>(work: () => Promise<T>): Promise<T> {
      holders++;
      try {
        return await work();
      } finally {
        holders--;
        release();
      }
    },
    /**
     * In each-use mode, waiting work locks the vault when it ends. With nothing waiting, it stays open for the dialog's
     * next call, at most `handoffMs`.
     */
    unlocked() {
      if (!eachUse() || holders > 0) return;
      clearHandoff();
      touched = false;
      handoff = setTimeout(() => void lockNow(), handoffMs);
      (handoff as { unref?: () => void }).unref?.();
    },
    /** Each-use mode: lock now unless work is running. */
    settle() {
      clearHandoff();
      release();
    },
    /** Switching to each-use locks an idle vault. */
    settingChanged() {
      if (eachUse() && holders === 0) void lockNow();
    },
    stop: clearHandoff,
    get holders() {
      return holders;
    },
  };
}

export type VaultUse = ReturnType<typeof createVaultUse>;

export const UNLOCK_FAILED = { cancelled: "Unlock cancelled.", timeout: "Timed out waiting for the vault to be unlocked." } as const;

export async function ensureUnlocked(
  vault: Pick<Vault, "status">,
  prompts: Pick<Prompts, "ask">,
  ask: Omit<Prompt, "id" | "kind">,
): Promise<"ok" | "no_vault" | "cancelled" | "timeout"> {
  const status = await vault.status();
  if (status !== "locked") return status === "none" ? "no_vault" : "ok";
  const r = await prompts.ask({ kind: "unlock", ...ask });
  return r.ok ? "ok" : r.code;
}
