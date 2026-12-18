<script setup lang="ts">
// The key leaves the UI when the dialog closes.
import { nextTick, ref, watch } from "vue";
import { LoaderCircle } from "lucide-vue-next";
import type { AppStore } from "../../composables/useAppState";
import { useBusy } from "../../composables/useBusy";
import Button from "../ui/Button.vue";
import ErrorNote from "../ui/ErrorNote.vue";
import Modal from "../ui/Modal.vue";
import PasswordInput from "../ui/PasswordInput.vue";
import CopyKeyButton from "./CopyKeyButton.vue";

const open = defineModel<boolean>("open", { default: false });
const props = defineProps<{ store: AppStore }>();

const password = ref("");
const vaultKey = ref<string>();
const { busy, error, run } = useBusy();
const input = ref<InstanceType<typeof PasswordInput>>();

watch(open, async (o) => {
  password.value = "";
  vaultKey.value = undefined;
  error.value = undefined;
  if (!o) return;
  await nextTick();
  input.value?.focus();
});

function show() {
  if (!password.value) return;
  return run(async () => {
    const r = await props.store.showVaultKey(password.value);
    password.value = "";
    if (r.ok) vaultKey.value = r.vaultKey;
    else error.value = r.message;
  });
}
</script>

<template>
  <Modal
    v-model:open="open"
    title="Your vault key"
    description="You need it to open your vault on another computer."
    class="w-[min(480px,calc(100vw-32px))]"
    persistent
    data-testid="show-key-dialog"
  >
    <div v-if="vaultKey" class="space-y-2 text-[13px]">
      <div class="flex items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2.5">
        <code class="selectable min-w-0 flex-1 break-all font-mono text-xs" data-testid="show-key-value">{{ vaultKey }}</code>
        <CopyKeyButton :store="store" :vault-key="vaultKey" data-testid="show-key-copy" />
      </div>
      <p class="text-muted-foreground">Keep it in your password manager. Anyone with it and your vault password can open a copy of your vault.</p>
    </div>
    <form v-else class="space-y-3" @submit.prevent="show">
      <label class="block">
        <span class="text-[13px] font-medium">Vault password</span>
        <PasswordInput ref="input" v-model="password" class="mt-1.5" autocomplete="current-password" :aria-invalid="Boolean(error)" data-testid="show-key-password" />
      </label>
      <ErrorNote v-if="error" data-testid="show-key-error">{{ error }}</ErrorNote>
    </form>
    <template #footer>
      <div class="ml-auto flex gap-2">
        <Button v-if="vaultKey" data-testid="show-key-done" @click="open = false">Done</Button>
        <template v-else>
          <Button variant="outline" @click="open = false">Cancel</Button>
          <Button :disabled="!password || busy" data-testid="show-key-submit" @click="show">
            <LoaderCircle v-if="busy" class="size-4 animate-spin" />
            Show vault key
          </Button>
        </template>
      </div>
    </template>
  </Modal>
</template>
