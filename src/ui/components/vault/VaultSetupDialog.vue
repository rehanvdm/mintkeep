<script setup lang="ts">
// Opened by the app store (`vaultSetup`), which saves the change after it.
import { computed, ref } from "vue";
import { LoaderCircle } from "lucide-vue-next";
import type { AppStore } from "../../composables/useAppState";
import Button from "../ui/Button.vue";
import Modal from "../ui/Modal.vue";
import VaultGateForm from "./VaultGateForm.vue";

const props = defineProps<{ store: AppStore }>();
const open = computed({
  get: () => Boolean(props.store.vaultSetup.value),
  set: (o: boolean) => {
    if (!o) props.store.vaultSetup.value?.(false);
  },
});
const gate = ref<InstanceType<typeof VaultGateForm>>();
</script>

<template>
  <Modal
    v-model:open="open"
    title="Create your vault"
    description="MintKeep keeps your logins and settings in the vault, so an agent can't read or change them."
    class="w-[min(560px,calc(100vw-32px))]"
    persistent
    data-testid="vault-setup-dialog"
  >
    <VaultGateForm ref="gate" :store="store" @done="store.vaultSetup.value?.(true)" />
    <template #footer>
      <div class="ml-auto flex gap-2">
        <Button variant="outline" @click="open = false">Cancel</Button>
        <Button :disabled="gate?.busy" data-testid="vault-setup-create" @click="gate?.submit()">
          <LoaderCircle v-if="gate?.busy" class="size-4 animate-spin" />
          Create vault
        </Button>
      </div>
    </template>
  </Modal>
</template>
