<script setup lang="ts">
// The other tool's files and keychain items stay as they are.
import { computed, ref, watch } from "vue";
import { KeyRound, LoaderCircle, Route, UserRound } from "lucide-vue-next";
import { plural } from "@/lib/utils";
import { importLabel } from "../../../shared/imports";
import type { ImportItem, ImportSource } from "../../../shared/types";
import type { AppStore } from "../../composables/useAppState";
import { showToast } from "../../composables/toasts";
import { useBusy } from "../../composables/useBusy";
import { backupFirst } from "../../composables/useVaultMove";
import Button from "../ui/Button.vue";
import ErrorNote from "../ui/ErrorNote.vue";
import Modal from "../ui/Modal.vue";
import BackupOption from "../vault/BackupOption.vue";
import VaultGateForm from "../vault/VaultGateForm.vue";

const open = defineModel<boolean>("open", { default: false });
/** `profile`: just that profile, from its row. */
const props = defineProps<{ store: AppStore; source: ImportSource; profile?: string }>();

const step = ref<"list" | "vault">("list");
const items = ref<ImportItem[]>();
const backup = ref(false);
const { busy, error, run } = useBusy();
const gate = ref<InstanceType<typeof VaultGateForm>>();

const label = computed(() => importLabel(props.source));
const coming = computed(() => (items.value ?? []).filter((i) => !i.skip));
const skipped = computed(() => (items.value ?? []).filter((i) => i.skip));
const keys = computed(() => coming.value.filter((i) => i.kind === "keys").length);
const creatingVault = computed(() => (props.store.state.value?.vault.status ?? "none") === "none");
const KIND = { keys: { icon: KeyRound, text: "Access keys into the vault" }, sso: { icon: UserRound, text: "SSO, signs in through MintKeep" }, role: { icon: Route, text: "Role" } };
const prompts = computed(() =>
  !keys.value
    ? undefined
    : props.source === "aws-vault"
      ? "aws-vault may ask for its keychain password."
      : `Your computer may ask you to allow MintKeep to read ${plural(keys.value, "key", "keys")} from the keychain. Click Allow.`,
);

/** Which opening a preview belongs to: aws-vault's can take minutes, and must not land in the next one. */
let opening = 0;
watch(open, async (o) => {
  const mine = ++opening;
  if (!o) return;
  step.value = "list";
  items.value = error.value = undefined;
  backup.value = false;
  const r = await props.store.previewImport(props.source, props.profile);
  if (mine !== opening) return;
  if (r.ok) items.value = r.items;
  else error.value = r.message;
});

function submit() {
  if ((props.store.state.value?.vault.status ?? "none") !== "unlocked") return void (step.value = "vault");
  return run(async () => {
    if ((error.value = await backupFirst(props.store, backup.value))) return;
    const r = await props.store.runImport(props.source, props.profile);
    if (!r.ok) {
      error.value = r.message;
      if (r.code === "locked") step.value = "vault";
      return;
    }
    open.value = false;
    const title = `Imported ${plural(r.profiles.length, "profile", "profiles")} from ${label.value}`;
    const [session] = r.signIn;
    const notes = [
      ...(r.skipped.length ? [`Not imported: ${r.skipped.join(". ")}.`] : []),
      ...(session ? [`Sign in to ${r.signIn.join(", ")} from MintKeep to use its profiles.`] : []),
    ];
    showToast({
      kind: r.skipped.length ? "error" : "info",
      title,
      description: notes.join(" ") || "They get their credentials through MintKeep.",
      ...(session ? { action: { label: "Sign in", run: () => void props.store.ssoLogin({ session }) } } : {}),
    });
  });
}

function vaultReady() {
  step.value = "list";
  void submit();
}
</script>

<template>
  <Modal
    v-model:open="open"
    :title="step === 'vault' ? (creatingVault ? 'Create your vault' : 'Unlock the vault') : profile ? `Import ${profile} from ${label}` : `Import from ${label}`"
    :description="step === 'vault' ? `The keys from ${label} go into your vault.` : `Your ${label} files and keychain items stay as they are.`"
    class="w-[min(520px,calc(100vw-32px))]"
    data-testid="import-dialog"
    :data-source="source"
  >
    <VaultGateForm v-if="step === 'vault'" ref="gate" :store="store" @done="vaultReady" />

    <div v-else class="space-y-3 text-[13px]">
      <div v-if="!items && !error" class="flex items-center gap-2 py-4 text-muted-foreground" data-testid="import-reading">
        <LoaderCircle class="size-4 animate-spin" /> Reading {{ label }}…
      </div>
      <ul v-if="coming.length" class="max-h-72 divide-y overflow-y-auto rounded-lg border bg-card shadow-xs" data-testid="import-items">
        <li v-for="i in coming" :key="i.profile" class="flex items-center gap-3 px-3 py-2" data-testid="import-item">
          <component :is="KIND[i.kind].icon" class="size-4 shrink-0 text-muted-foreground" />
          <span class="min-w-0 flex-1 truncate font-medium">{{ i.profile }}</span>
          <span class="shrink-0 text-xs text-muted-foreground">{{ KIND[i.kind].text }}</span>
        </li>
      </ul>
      <p v-else-if="items" class="py-2 text-muted-foreground" data-testid="import-nothing">{{ label }} has nothing MintKeep can import.</p>
      <div v-if="skipped.length" class="rounded-lg border border-dashed px-3 py-2" data-testid="import-skipped">
        <p class="text-xs font-medium text-muted-foreground">Stays with {{ label }}</p>
        <p v-for="i in skipped" :key="i.profile" class="mt-0.5 text-xs text-muted-foreground">
          <span class="font-medium text-foreground">{{ i.profile }}</span>: {{ i.skip }}
        </p>
      </div>
      <p v-if="prompts" class="text-xs text-muted-foreground" data-testid="import-prompts">{{ prompts }}</p>
      <BackupOption v-if="coming.length" v-model="backup" :store="store" />
    </div>

    <ErrorNote v-if="error && step === 'list'" class="mt-3" data-testid="import-error">{{ error }}</ErrorNote>

    <template #footer>
      <div class="ml-auto flex gap-2">
        <Button variant="ghost" @click="open = false">Cancel</Button>
        <Button v-if="step === 'vault'" :disabled="gate?.busy" data-testid="import-vault-continue" @click="gate?.submit()">
          <LoaderCircle v-if="gate?.busy" class="size-4 animate-spin" />
          {{ creatingVault ? "Create vault and import" : "Unlock and import" }}
        </Button>
        <Button v-else :disabled="busy || !coming.length" data-testid="import-submit" @click="submit">
          <LoaderCircle v-if="busy && items" class="size-4 animate-spin" />
          Import {{ coming.length ? plural(coming.length, "profile", "profiles") : "" }}
        </Button>
      </div>
    </template>
  </Modal>
</template>
