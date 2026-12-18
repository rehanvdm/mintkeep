<script setup lang="ts">
// The dialog's footer button calls submit(). `done` fires once the vault is unlocked. Creating also sets up the vault
// key.
import { computed, nextTick, onMounted, reactive, ref } from "vue";
import { KeyRound } from "lucide-vue-next";
import { LockClosed } from "../icons/locks";
import { newVaultKey, passwordProblem, vaultKeyProblem } from "../../../shared/vault";
import type { AppStore } from "../../composables/useAppState";
import { useBusy } from "../../composables/useBusy";
import { useVaultUnlock } from "../../composables/useVaultUnlock";
import ErrorNote from "../ui/ErrorNote.vue";
import Input from "../ui/Input.vue";
import LinkButton from "../ui/LinkButton.vue";
import PasswordInput from "../ui/PasswordInput.vue";
import NewVaultKey from "./NewVaultKey.vue";
import PasswordStrength from "./PasswordStrength.vue";
import VaultKeyField from "./VaultKeyField.vue";

const props = defineProps<{ store: AppStore }>();
const emit = defineEmits<{ done: [] }>();

const form = reactive({ password: "", keyChoice: "new" as "new" | "existing", saved: false, existingKey: "" });
const generated = newVaultKey();
const showErrors = ref(false);
const vault = useVaultUnlock(props.store);
const { busy, error, run } = useBusy();
const first = ref<InstanceType<typeof PasswordInput>>();

const creating = computed(() => (props.store.state.value?.vault.status ?? "none") === "none");
const problems = computed(() => ({
  password: creating.value ? passwordProblem(form.password) : form.password ? undefined : "Enter your vault password",
  saved: creating.value && form.keyChoice === "new" && !form.saved ? "Save your vault key first" : undefined,
  existingKey: creating.value && form.keyChoice === "existing" ? vaultKeyProblem(form.existingKey) : undefined,
  enteredKey: creating.value ? undefined : vault.keyProblem,
}));
const show = (k: keyof typeof problems.value) => (showErrors.value ? problems.value[k] : undefined);

onMounted(async () => {
  await nextTick();
  first.value?.focus();
});

function submit(): Promise<void> | undefined {
  showErrors.value = true;
  if (Object.values(problems.value).some(Boolean)) return;
  return run(async () => {
    const r = creating.value
      ? await props.store.createVault(form.password, form.keyChoice === "new" ? generated : form.existingKey)
      : await vault.unlock(form.password);
    if (!r.ok) {
      if (r.code !== "key_needed") error.value = r.message;
      return;
    }
    Object.assign(form, { password: "", existingKey: "" });
    emit("done");
  });
}

defineExpose({ submit, busy });
</script>

<template>
  <form class="space-y-5" data-testid="vault-gate" @submit.prevent="submit">
    <section v-if="creating" class="space-y-2" data-testid="vault-key-section">
      <div>
        <span class="flex items-center gap-1.5 text-[13px] font-medium"><KeyRound class="size-3.5 text-muted-foreground" /> Vault key</span>
        <p class="mt-1 text-xs text-muted-foreground">
          You set it once. After that, MintKeep keeps it on this computer and reads it in the background. Without it, a copy of your vault can't be
          opened, even with the password. Save it in your password manager.
        </p>
      </div>
      <NewVaultKey v-if="form.keyChoice === 'new'" v-model:saved="form.saved" :store="store" :vault-key="generated" :problem="show('saved')" />
      <label v-else class="block">
        <Input
          v-model="form.existingKey"
          class="font-mono text-xs"
          placeholder="mintkeep_…"
          autocomplete="off"
          spellcheck="false"
          aria-label="Your vault key"
          :aria-invalid="Boolean(show('existingKey'))"
          data-testid="vault-key-existing-input"
        />
        <span v-if="show('existingKey')" class="mt-1 block text-xs text-destructive">{{ show("existingKey") }}</span>
        <span v-else class="mt-1 block text-xs text-muted-foreground">Use the same vault key on all your computers.</span>
      </label>
      <div class="flex justify-end">
        <LinkButton v-if="form.keyChoice === 'new'" data-testid="vault-key-existing" @click="form.keyChoice = 'existing'">I already have a vault key</LinkButton>
        <LinkButton v-else data-testid="vault-key-new" @click="form.keyChoice = 'new'">Create a new vault key instead</LinkButton>
      </div>
    </section>

    <section v-if="creating" class="space-y-2" data-testid="vault-password-section">
      <div>
        <span id="vault-password-label" class="flex items-center gap-1.5 text-[13px] font-medium"><LockClosed class="size-3.5 text-muted-foreground" /> Vault password</span>
        <p id="vault-password-help" class="mt-1 text-xs text-muted-foreground">
          MintKeep uses it with the vault key to encrypt and decrypt long-term secrets, like the access keys of an IAM user. MintKeep never
          stores it. Use at least 4 characters. We recommend 12 or more. A longer password gives stronger encryption, so the length is your
          choice. You can change it later.
        </p>
      </div>
      <PasswordInput
        ref="first"
        v-model="form.password"
        autocomplete="new-password"
        aria-labelledby="vault-password-label"
        aria-describedby="vault-password-help"
        :aria-invalid="Boolean(show('password'))"
        data-testid="vault-password"
      />
      <span v-if="show('password')" class="block text-xs text-destructive">{{ show("password") }}</span>
      <PasswordStrength :password="form.password" />
    </section>
    <template v-else>
      <label class="block">
        <span class="text-[13px] font-medium">Vault password</span>
        <PasswordInput ref="first" v-model="form.password" class="mt-1.5" autocomplete="current-password" :aria-invalid="Boolean(show('password'))" data-testid="vault-password" />
        <span v-if="show('password')" class="mt-1 block text-xs text-destructive">{{ show("password") }}</span>
      </label>
      <VaultKeyField v-if="vault.keyNeeded" v-model="vault.vaultKey" :problem="show('enteredKey')" />
    </template>
    <ErrorNote v-if="error" data-testid="vault-gate-error">{{ error }}</ErrorNote>
    <button type="submit" class="hidden" />
  </form>
</template>
