// Cancelling the unlock prompt shows nothing. A change that didn't happen bumps `reverted`: key a NativeSelect on it,
// or it keeps showing the choice.
import { ref } from "vue";

export function useAttempt() {
  const error = ref<string>();
  const reverted = ref(0);
  async function attempt<R extends { ok: true } | { ok: false; code?: string; message: string }>(run: Promise<R>): Promise<R> {
    error.value = undefined;
    const r = await run;
    if (!r.ok) {
      reverted.value++;
      if (r.code !== "cancelled") error.value = r.message;
    }
    return r;
  }
  return { error, attempt, reverted };
}
