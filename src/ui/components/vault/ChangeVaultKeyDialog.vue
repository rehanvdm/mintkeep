<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { LoaderCircle } from "lucide-vue-next";
import { newVaultKey } from "../../../shared/vault";
import type { AppStore } from "../../composables/useAppState";
import { useBusy } from "../../composables/useBusy";
import Button from "../ui/Button.vue";
import ErrorNote from "../ui/ErrorNote.vue";
import Modal from "../ui/Modal.vue";
import PasswordInput from "../ui/PasswordInput.vue";
import NewVaultKey from "./NewVaultKey.vue";

const open = defineModel<boolean>("open", { default: false });
const props = defineProps<{ store: AppStore }>();

const password = ref("");
const vaultKey = ref(newVaultKey());
const saved = ref(false);
const showErrors = ref(false);
const { busy, error, run } = useBusy();
const first = ref<InstanceType<typeof PasswordInput>>();

const problems = computed(() => ({
  password: password.value ? undefined : "Enter your vault password",
  saved: saved.value ? undefined : "Save your new vault key first",
}));
const show = (k: keyof typeof problems.value) => (showErrors.value ? problems.value[k] : undefined);

watch(open, async (o) => {
  password.value = "";
  if (!o) return;
  vaultKey.value = newVaultKey();
  saved.value = false;
  showErrors.value = false;
  error.value = undefined;
  await nextTick();
  first.value?.focus();
});

function save() {
  showErrors.value = true;
  if (Object.values(problems.value).some(Boolean)) return;
  return run(async () => {
    const r = await props.store.changeVaultKey(password.value, vaultKey.value);
    if (!r.ok) {
      error.value = r.message;
      return;
    }
    open.value = false;
  });
}
</script>

<template>
  <Modal
    v-model:open="open"
    title="Change vault key"
    description="Your access keys are encrypted again with a new vault key. The old vault key stops working. The vault password stays the same."
    class="w-[min(480px,calc(100vw-32px))]"
    persistent
    data-testid="change-key-dialog"
  >
    <form class="space-y-4" @submit.prevent="save">
      <label class="block">
        <span class="text-[13px] font-medium">Vault password</span>
        <PasswordInput ref="first" v-model="password" class="mt-1.5" autocomplete="current-password" :aria-invalid="Boolean(show('password'))" data-testid="change-key-password" />
        <span v-if="show('password')" class="mt-1 block text-xs text-destructive">{{ show("password") }}</span>
      </label>
      <div class="space-y-1.5">
        <span class="block text-[13px] font-medium">New vault key</span>
        <NewVaultKey v-model:saved="saved" :store="store" :vault-key="vaultKey" :problem="show('saved')" />
      </div>
      <ErrorNote v-if="error" data-testid="change-key-error">{{ error }}</ErrorNote>
      <button type="submit" class="hidden" />
    </form>
    <template #footer>
      <div class="ml-auto flex gap-2">
        <Button variant="outline" @click="open = false">Cancel</Button>
        <Button :disabled="busy" data-testid="change-key-save" @click="save">
          <LoaderCircle v-if="busy" class="size-4 animate-spin" />
          Change vault key
        </Button>
      </div>
    </template>
  </Modal>
</template>
