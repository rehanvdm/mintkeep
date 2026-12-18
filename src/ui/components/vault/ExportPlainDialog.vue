<script setup lang="ts">
// The vault's access keys go in plain text, so it warns first. The daily reminder (BackupsNotice) covers the exports
// too.
import { computed, ref, watch } from "vue";
import { FileOutput, LoaderCircle, TriangleAlert } from "lucide-vue-next";
import { plural, shortHome } from "@/lib/utils";
import { backupDay } from "../../../shared/backups";
import { hasVaultKeys } from "../../../shared/vault";
import type { AppStore } from "../../composables/useAppState";
import { useBusy } from "../../composables/useBusy";
import Button from "../ui/Button.vue";
import ErrorNote from "../ui/ErrorNote.vue";
import Modal from "../ui/Modal.vue";
import VaultGateForm from "./VaultGateForm.vue";

const open = defineModel<boolean>("open", { default: false });
const props = defineProps<{ store: AppStore }>();

const { busy, error, run } = useBusy();
const done = ref<{ files: string[]; keys: string[] }>();
// The unlock step sits in this dialog: the app's unlock prompt can't open over Settings.
const step = ref<"confirm" | "vault">("confirm");
const gate = ref<InstanceType<typeof VaultGateForm>>();
const state = computed(() => props.store.state.value);
const keyProfiles = computed(() => (state.value?.profiles ?? []).filter(hasVaultKeys).map((p) => p.name));
const ssoInVault = computed(() => (state.value?.profiles ?? []).some((p) => p.kind === "sso" && p.vault));
/** Their keys aren't in this computer's vault, so the export has none for them. */
const missing = computed(() => keyProfiles.value.filter((p) => !done.value?.keys.includes(p)));
const folder = computed(() => {
  const f = state.value?.configFile ?? "";
  return f.slice(0, Math.max(f.lastIndexOf("/"), f.lastIndexOf("\\")));
});

watch(open, (o) => {
  if (!o) return;
  done.value = error.value = undefined;
  step.value = "confirm";
});

function exportFiles() {
  if (keyProfiles.value.length && state.value?.vault.status === "locked") return void (step.value = "vault");
  return run(async () => {
    const r = await props.store.exportPlainAwsFiles();
    if (!r.ok) {
      error.value = r.message;
      if (r.code === "locked") step.value = "vault";
      return;
    }
    done.value = { files: r.files, keys: r.keys };
  });
}

function vaultReady() {
  step.value = "confirm";
  void exportFiles();
}
</script>

<template>
  <Modal
    v-model:open="open"
    :title="done ? 'Your plain AWS files are ready' : step === 'vault' ? 'Unlock the vault' : 'Export plain AWS files?'"
    :description="done ? 'Your AWS files did not change.' : step === 'vault' ? 'The access keys for the export come from your vault.' : 'MintKeep writes both AWS files as the AWS CLI reads them without MintKeep. Your AWS files do not change.'"
    class="w-[min(520px,calc(100vw-32px))]"
    persistent
    data-testid="export-plain-dialog"
  >
    <div v-if="done" class="space-y-3 text-[13px]" data-testid="export-plain-done">
      <ul class="selectable space-y-0.5 rounded-lg border bg-card px-3 py-2 font-mono text-xs shadow-xs" data-testid="export-plain-files">
        <li v-for="f in done.files" :key="f">{{ shortHome(f) }}</li>
      </ul>
      <ErrorNote v-if="missing.length" data-testid="export-plain-missing">No keys for {{ missing.join(", ") }}: they aren't in your vault. Add them before you stop using MintKeep.</ErrorNote>
      <p class="text-muted-foreground">To stop using MintKeep, replace your config and credentials files with these two files.</p>
      <p v-if="done.keys.length" class="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-400" data-testid="export-plain-reminder">
        <TriangleAlert class="mt-px size-3.5 shrink-0" />
        <span>Delete the files when you no longer need them. MintKeep reminds you each day while they exist.</span>
      </p>
    </div>

    <VaultGateForm v-else-if="step === 'vault'" ref="gate" :store="store" @done="vaultReady" />

    <div v-else class="space-y-3 text-[13px]">
      <ul class="divide-y rounded-lg border bg-card shadow-xs">
        <li class="flex items-start gap-3 px-3 py-2.5">
          <FileOutput class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <span>
            <span class="font-medium">Two new files next to your AWS files</span>
            <span class="block text-xs text-muted-foreground">
              In {{ shortHome(folder) }}, with today's date in the name, for example <span class="font-mono">credentials.{{ backupDay(new Date()) }}.export</span>
            </span>
          </span>
        </li>
        <li v-if="keyProfiles.length" class="px-3 py-2.5" data-testid="export-plain-keys">
          <span class="font-medium">{{ plural(keyProfiles.length, "profile", "profiles") }} with access keys in plain text</span>
          <span class="block font-mono text-xs text-muted-foreground">{{ keyProfiles.join(", ") }}</span>
        </li>
        <li v-if="ssoInVault" class="px-3 py-2.5 text-muted-foreground" data-testid="export-plain-sso">
          SSO profiles get their AWS settings back. Your SSO sign-in stays in the vault, so run
          <span class="font-mono text-xs">aws sso login</span> once.
        </li>
      </ul>
      <p v-if="keyProfiles.length" class="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-400" data-testid="export-plain-warning">
        <TriangleAlert class="mt-px size-3.5 shrink-0" />
        <span>Security risk: the exported credentials file holds access keys in plain text. Delete it as soon as you can. MintKeep reminds you each day while it exists.</span>
      </p>
    </div>

    <ErrorNote v-if="error && step === 'confirm'" class="mt-3" data-testid="export-plain-error">{{ error }}</ErrorNote>

    <template #footer>
      <div class="ml-auto flex gap-2">
        <Button v-if="done" data-testid="export-plain-close" @click="open = false">Done</Button>
        <template v-else>
          <Button variant="outline" @click="open = false">Cancel</Button>
          <Button v-if="step === 'vault'" :disabled="gate?.busy" data-testid="export-plain-unlock" @click="gate?.submit()">
            <LoaderCircle v-if="gate?.busy" class="size-4 animate-spin" />
            Unlock and export
          </Button>
          <Button v-else :disabled="busy" data-testid="export-plain-confirm" @click="exportFiles">
            <LoaderCircle v-if="busy" class="size-4 animate-spin" />
            Export
          </Button>
        </template>
      </div>
    </template>
  </Modal>
</template>
