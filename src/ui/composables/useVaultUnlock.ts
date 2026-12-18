import { computed, reactive, ref } from "vue";
import { vaultKeyProblem } from "../../shared/vault";
import type { AppStore } from "./useAppState";

export function useVaultUnlock(store: AppStore) {
  const vaultKey = ref("");
  /** The backend said the key is needed, even if the state didn't (yet). */
  const asked = ref(false);
  const keyNeeded = computed(() => asked.value || Boolean(store.state.value?.vault.keyNeeded));
  const keyProblem = computed(() => (keyNeeded.value ? vaultKeyProblem(vaultKey.value) : undefined));

  function reset() {
    vaultKey.value = "";
    asked.value = false;
  }

  /** A "key_needed" answer shows the key field; the caller has no error to report for it. */
  async function unlock(password: string, lockAfter?: number | null) {
    const r = await store.unlockVault(password, keyNeeded.value ? vaultKey.value : undefined, lockAfter);
    if (r.ok) vaultKey.value = "";
    else if (r.code === "key_needed") asked.value = true;
    return r;
  }

  return reactive({ vaultKey, keyNeeded, keyProblem, reset, unlock });
}
