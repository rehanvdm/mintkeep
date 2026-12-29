import { useEventListener } from "@vueuse/core";

/**
 * Enter gives a prompt's main answer. The Mac app's WebKit can leave a button without focus, so Enter is caught on the
 * window too. A focused button, link or field handles its own Enter (a password field submits its form).
 */
export function useEnterAnswer(open: () => boolean, answer: () => void) {
  useEventListener(window, "keydown", (e: KeyboardEvent) => {
    if (!open() || e.key !== "Enter") return;
    // A held Enter must not answer the next queued request before it is read.
    if (e.repeat) return e.preventDefault();
    if (e.defaultPrevented || (e.target as Element | null)?.closest?.("button, a, input, textarea")) return;
    e.preventDefault();
    answer();
  });
}
