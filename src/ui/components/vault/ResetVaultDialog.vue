<script setup lang="ts">
// Without the password and vault key nothing can decrypt the access keys, so they are lost. The profiles stay.
import { computed, ref, watch } from "vue";
import { LoaderCircle } from "lucide-vue-next";
import { SERVICE_IDS, SERVICES } from "../../../shared/tools";
import type { AppStore } from "../../composables/useAppState";
import { useBusy } from "../../composables/useBusy";
import { plural } from "@/lib/utils";
import Button from "../ui/Button.vue";
import Checkbox from "../ui/Checkbox.vue";
import ErrorNote from "../ui/ErrorNote.vue";
import Modal from "../ui/Modal.vue";

const open = defineModel<boolean>("open", { default: false });
const props = defineProps<{ store: AppStore }>();
const emit = defineEmits<{ done: [] }>();

const understood = ref(false);
const { busy, error, run } = useBusy();
const vaultProfiles = computed(() => (props.store.state.value?.profiles ?? []).filter((p) => p.vault).map((p) => p.name));
const logins = computed(() => SERVICE_IDS.filter((s) => props.store.state.value?.tools.logins[s]).map((s) => SERVICES[s].name));

watch(open, (o) => {
  if (!o) return;
  understood.value = false;
  error.value = undefined;
});

function reset() {
  if (!understood.value) return;
  return run(async () => {
    const r = await props.store.resetVault();
    if (!r.ok) {
      error.value = r.message;
      return;
    }
    open.value = false;
    emit("done");
  });
}
</script>

<template>
  <Modal
    v-model:open="open"
    title="Start a new vault?"
    description="Without the vault password and the vault key, nobody can decrypt the vault. MintKeep can't either."
    class="w-[min(480px,calc(100vw-32px))]"
    data-testid="reset-vault-dialog"
  >
    <div class="space-y-3 text-[13px]">
      <ul class="list-disc space-y-1 pl-5 text-muted-foreground">
        <li v-if="vaultProfiles.length" data-testid="reset-profiles">
          The access keys of {{ plural(vaultProfiles.length, "profile", "profiles") }} are lost: {{ vaultProfiles.join(", ") }}. {{ vaultProfiles.length === 1 ? "The profile stays." : "The profiles stay." }}
        </li>
        <li v-if="vaultProfiles.length">To use one again, create new access keys in AWS IAM. Delete the profile (its roles first), then add it again.</li>
        <li v-if="logins.length" data-testid="reset-logins">The CLI tools lose their login for {{ logins.join(", ") }}. Connect again with a new token.</li>
        <li>Found your password and vault key? Cancel and unlock instead.</li>
      </ul>
      <label class="flex items-center gap-2">
        <Checkbox v-model="understood" data-testid="reset-understood" />
        I understand that all that is in the vault is lost
      </label>
      <ErrorNote v-if="error" data-testid="reset-error">{{ error }}</ErrorNote>
    </div>
    <template #footer>
      <div class="ml-auto flex gap-2">
        <Button variant="outline" @click="open = false">Cancel</Button>
        <Button variant="destructive" :disabled="!understood || busy" data-testid="reset-submit" @click="reset">
          <LoaderCircle v-if="busy" class="size-4 animate-spin" />
          Start a new vault
        </Button>
      </div>
    </template>
  </Modal>
</template>
