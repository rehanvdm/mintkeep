<script setup lang="ts">
// The lock setting sits here too, so the user sees how long the vault stays open.
import { computed, nextTick, ref, watch } from "vue";
import { LoaderCircle } from "lucide-vue-next";
import { LockOpen } from "../icons/locks";
import type { Prompt } from "../../../shared/types";
import type { AppStore } from "../../composables/useAppState";
import { useBusy } from "../../composables/useBusy";
import { useVaultUnlock } from "../../composables/useVaultUnlock";
import { lockOptions } from "../../../shared/vault";
import Button from "../ui/Button.vue";
import ErrorNote from "../ui/ErrorNote.vue";
import PasswordInput from "../ui/PasswordInput.vue";
import Modal from "../ui/Modal.vue";
import NativeSelect from "../ui/NativeSelect.vue";
import VaultKeyField from "./VaultKeyField.vue";

const open = defineModel<boolean>("open", { default: false });
const props = defineProps<{ store: AppStore; prompt?: Prompt }>();
const emit = defineEmits<{ cancel: []; unlocked: [] }>();

const password = ref("");
const vault = useVaultUnlock(props.store);
const ready = computed(() => Boolean(password.value) && !vault.keyProblem);
const { busy, error, run } = useBusy();
const input = ref<InstanceType<typeof PasswordInput>>();
/** The vault keeps this setting: the unlock saves a choice made here. */
const picked = ref<number | null>();
const lockAfter = computed({
  // null = when you quit: `??` would turn it into "after each use".
  get: () => (picked.value === undefined ? props.store.state.value!.vault.autoLockMinutes : picked.value),
  set: (m: number | null) => (picked.value = m),
});
/** Before the first unlock of a run, the setting isn't known. */
const lockKnown = computed(() => Boolean(props.store.state.value!.agents.security));

const why = computed(() => {
  const p = props.prompt;
  if (!p) return "Enter your vault password to use your access-key profiles.";
  if (p.command) return `${p.caller ?? "You"} ran ${p.command.length > 60 ? `${p.command.slice(0, 60)}…` : p.command}. Its login is in the vault.`;
  return p.requestedBy === "cli"
    ? `The AWS CLI asked for the credentials of ${p.profile}.`
    : `${p.reason ?? `Using ${p.profile}`} needs the vault.`;
});

watch(
  open,
  async (o) => {
    password.value = "";
    vault.reset();
    if (!o) return;
    picked.value = undefined;
    error.value = undefined;
    await nextTick();
    input.value?.focus();
  },
  { immediate: true },
);

function unlock() {
  if (!ready.value) return;
  return run(async () => {
    const r = await vault.unlock(password.value, picked.value);
    if (r.ok) {
      password.value = "";
      emit("unlocked");
    } else if (r.code !== "key_needed") {
      error.value = r.message;
      input.value?.focus();
    }
  });
}

function onOpenChange(o: boolean) {
  if (!o) emit("cancel");
}
</script>

<template>
  <Modal :open="open" title="Unlock the vault" :description="why" class="w-[min(440px,calc(100vw-32px))]" persistent data-testid="unlock-dialog" @update:open="onOpenChange">
    <form class="space-y-3" @submit.prevent="unlock">
      <label class="block">
        <span class="text-[13px] font-medium">Vault password</span>
        <PasswordInput
          ref="input"
          v-model="password"
          class="mt-1.5"
          autocomplete="current-password"
          :aria-invalid="Boolean(error)"
          data-testid="unlock-password"
        />
      </label>
      <VaultKeyField v-if="vault.keyNeeded" v-model="vault.vaultKey" :problem="vault.vaultKey ? vault.keyProblem : undefined" />
      <ErrorNote v-if="error" data-testid="unlock-error">{{ error }}</ErrorNote>
      <button type="submit" class="hidden" />
    </form>
    <template #footer>
      <label v-if="lockKnown" class="flex items-center gap-2 text-xs text-muted-foreground">
        Lock
        <NativeSelect v-model="lockAfter" :options="lockOptions(lockAfter)" class="w-36" aria-label="Lock the vault" data-testid="unlock-lock" />
      </label>
      <div class="ml-auto flex gap-2">
        <Button variant="outline" data-testid="unlock-cancel" @click="emit('cancel')">{{ prompt ? "Deny" : "Cancel" }}</Button>
        <!-- Ringed like the agent prompt's answer: Enter in the password field presses it. -->
        <Button class="ring-2 ring-ring ring-offset-2 ring-offset-background" :disabled="!ready || busy" data-testid="unlock-submit" @click="unlock">
          <LoaderCircle v-if="busy" class="size-4 animate-spin" />
          <LockOpen v-else class="size-4" />
          Unlock
        </Button>
      </div>
    </template>
  </Modal>
</template>
