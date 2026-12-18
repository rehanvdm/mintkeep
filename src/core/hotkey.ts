// A hotkey that another app holds is refused, never fatal. Browser-safe.
import type { FailureOf } from "../shared/types";

/** null removes it. false = another app has it (and nothing is registered now). */
export type RegisterHotkey = (accelerator: string | null) => boolean;

export function createHotkey(register: RegisterHotkey | undefined) {
  let problem: string | undefined;

  return {
    supported: Boolean(register),
    problem: () => problem,
    start(saved: string | null) {
      if (saved && register && !register(saved)) problem = "Another app already uses this shortcut, so it's off. Choose a different one.";
    },
    /** When `next` is taken, `before` is put back. */
    change(before: string | null, next: string | null): FailureOf<"invalid" | "hotkey_taken"> | undefined {
      if (next === before) return undefined;
      if (!register) return { ok: false, code: "invalid", message: "This build can't use a global hotkey." };
      if (!register(next)) {
        register(before);
        return { ok: false, code: "hotkey_taken", message: "Another app already uses that shortcut. Try a different one." };
      }
      problem = undefined;
      return undefined;
    },
    restore(before: string | null) {
      register?.(before);
    },
  };
}
