import { ref } from "vue";
import type { AppStore } from "./useAppState";

/** Resolves to the name, or nothing when it didn't work. A cancelled sign-in / unlock shows no error. */
export function useAccountLookup(store: AppStore) {
  const looking = ref(false);
  const error = ref<string>();

  /** A lookup can wait for a sign-in: once the dialog moved on, its answer is for another profile. */
  let latest = 0;
  function reset() {
    latest++;
    looking.value = false;
    error.value = undefined;
  }

  async function lookUp(profile: string): Promise<string | undefined> {
    if (looking.value) return undefined;
    const mine = ++latest;
    looking.value = true;
    error.value = undefined;
    try {
      const r = await store.lookupAccountName(profile);
      if (mine !== latest) return undefined;
      if (r.ok) return r.name;
      if (r.code !== "cancelled") error.value = r.message;
      return undefined;
    } finally {
      if (mine === latest) looking.value = false;
    }
  }

  return { looking, error, lookUp, reset };
}
