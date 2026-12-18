import { ref, type Ref } from "vue";
import type VaultGateForm from "../components/vault/VaultGateForm.vue";
import type { AppStore } from "./useAppState";

/** `next` runs the move, or shows the vault step first. */
export function useVaultStep(store: AppStore) {
  const step = ref<"confirm" | "vault">("confirm");
  const creatingVault = ref(false);
  const gate: Ref<InstanceType<typeof VaultGateForm> | undefined> = ref();

  function next(move: () => unknown) {
    const status = store.state.value?.vault.status ?? "none";
    if (status === "unlocked") return void move();
    creatingVault.value = status === "none";
    step.value = "vault";
  }

  return { step, creatingVault, gate, next };
}

/** Returns why it failed: then don't move. */
export async function backupFirst(store: AppStore, wanted: boolean): Promise<string | undefined> {
  if (!wanted) return;
  const r = await store.backupAwsFiles();
  if (!r.ok) return r.message;
}
