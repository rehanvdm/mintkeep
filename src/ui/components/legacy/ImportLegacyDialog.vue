<script setup lang="ts">
// Bookmarks alone need neither password.
import { computed, nextTick, ref, watch } from "vue";
import { Bookmark as BookmarkIcon, KeyRound, LoaderCircle } from "lucide-vue-next";
import type { AppStore } from "../../composables/useAppState";
import { showToast } from "../../composables/toasts";
import { useBusy } from "../../composables/useBusy";
import { backupFirst } from "../../composables/useVaultMove";
import { plural } from "@/lib/utils";
import Button from "../ui/Button.vue";
import ErrorNote from "../ui/ErrorNote.vue";
import Input from "../ui/Input.vue";
import Modal from "../ui/Modal.vue";
import BackupOption from "../vault/BackupOption.vue";
import VaultGateForm from "../vault/VaultGateForm.vue";

const open = defineModel<boolean>("open", { default: false });
const props = defineProps<{ store: AppStore }>();

const step = ref<"vault" | "import">("import");
const password = ref("");
const showErrors = ref(false);
const backup = ref(false);
const { busy, error, run } = useBusy();
const gate = ref<InstanceType<typeof VaultGateForm>>();
const passwordInput = ref<InstanceType<typeof Input>>();

const state = computed(() => props.store.state.value);
const legacy = computed(() => state.value?.legacy);
const profiles = computed(() => legacy.value?.profiles ?? []);
const needsPassword = computed(() => profiles.value.length > 0);
const passwordProblem = computed(() => (needsPassword.value && !password.value ? "Enter the old app's master password" : undefined));

const creatingVault = computed(() => (state.value?.vault.status ?? "none") === "none");
const title = computed(() => (step.value === "vault" ? (creatingVault.value ? "Create your vault" : "Unlock the vault") : "Import from CloudGlance"));
const description = computed(() =>
  step.value === "vault"
    ? "The old app's keys move into the new vault, encrypted with your vault password."
    : "A one-time move. The old app's files are left as they are.",
);

watch(open, async (o) => {
  password.value = "";
  if (!o) return;
  showErrors.value = false;
  backup.value = false;
  error.value = undefined;
  const status = state.value?.vault.status ?? "none";
  step.value = needsPassword.value && status !== "unlocked" ? "vault" : "import";
  await focusPassword();
});

async function focusPassword() {
  await nextTick();
  passwordInput.value?.focus();
}

async function vaultReady() {
  step.value = "import";
  await focusPassword();
}

function submit() {
  showErrors.value = true;
  if (passwordProblem.value) return;
  return run(async () => {
    if ((error.value = await backupFirst(props.store, backup.value && needsPassword.value))) return;
    const r = await props.store.importLegacy(needsPassword.value ? password.value : undefined);
    if (!r.ok) {
      error.value = r.message;
      if (r.code === "locked") step.value = "vault";
      return;
    }
    open.value = false;
    if (!r.skipped.length) return;
    const parts = [
      r.profiles.length && plural(r.profiles.length, "profile", "profiles"),
      plural(r.bookmarks, "bookmark", "bookmarks"),
    ].filter(Boolean);
    showToast({ kind: "error", title: `Imported ${parts.join(" and ")}`, description: `Not imported: ${r.skipped.join("; ")}` });
  });
}
</script>

<template>
  <Modal v-model:open="open" :title="title" :description="description" data-testid="legacy-dialog">
    <VaultGateForm v-if="step === 'vault'" ref="gate" :store="store" @done="vaultReady" />

    <form v-else-if="legacy" class="space-y-4" data-testid="legacy-form" @submit.prevent="submit">
      <ul class="divide-y rounded-lg border bg-card text-[13px] shadow-xs">
        <li v-if="profiles.length" class="flex items-start gap-3 px-3 py-2.5" data-testid="legacy-profiles">
          <KeyRound class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <span>
            <span class="font-medium">{{ plural(profiles.length, "profile", "profiles") }} with encrypted keys</span>
            <span class="block font-mono text-xs text-muted-foreground">{{ profiles.join(", ") }}</span>
          </span>
        </li>
        <li v-if="legacy.bookmarks" class="flex items-start gap-3 px-3 py-2.5" data-testid="legacy-bookmarks">
          <BookmarkIcon class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <span>
            <span class="font-medium">{{ plural(legacy.bookmarks, "bookmark", "bookmarks") }}</span>
            <span class="block text-xs text-muted-foreground">Each stays pinned to its profile if that profile still exists. Links you already saved are skipped.</span>
          </span>
        </li>
      </ul>
      <label v-if="needsPassword" class="block">
        <span class="text-[13px] font-medium">The old app's master password</span>
        <Input
          ref="passwordInput"
          v-model="password"
          type="password"
          class="mt-1.5"
          autocomplete="off"
          :aria-invalid="Boolean(showErrors && passwordProblem)"
          data-testid="legacy-password"
        />
        <span v-if="showErrors && passwordProblem" class="mt-1 block text-xs text-destructive">{{ passwordProblem }}</span>
        <span v-else class="mt-1 block text-xs text-muted-foreground">Used once to decrypt the keys. MintKeep doesn't keep it.</span>
      </label>
      <!-- The profiles' keys change in the AWS files; bookmarks alone don't touch them. -->
      <BackupOption v-if="needsPassword" v-model="backup" :store="store" />
      <button type="submit" class="hidden" />
    </form>

    <ErrorNote v-if="error && step === 'import'" class="mt-3" data-testid="legacy-error">{{ error }}</ErrorNote>

    <template #footer>
      <div class="ml-auto flex gap-2">
        <Button variant="ghost" @click="open = false">Cancel</Button>
        <Button v-if="step === 'vault'" :disabled="gate?.busy" data-testid="legacy-vault-continue" @click="gate?.submit()">
          <LoaderCircle v-if="gate?.busy" class="size-4 animate-spin" />
          {{ creatingVault ? "Create vault" : "Unlock" }}
        </Button>
        <Button v-else :disabled="busy" data-testid="legacy-submit" @click="submit">
          <LoaderCircle v-if="busy" class="size-4 animate-spin" />
          Import
        </Button>
      </div>
    </template>
  </Modal>
</template>
