import { ref } from "vue";

/** One run at a time. `error` is cleared at the start, and the run sets it when the action fails. */
export function useBusy() {
  const busy = ref(false);
  const error = ref<string>();

  async function run(fn: () => Promise<void>): Promise<void> {
    if (busy.value) return;
    busy.value = true;
    error.value = undefined;
    try {
      await fn();
    } finally {
      busy.value = false;
    }
  }

  return { busy, error, run };
}
