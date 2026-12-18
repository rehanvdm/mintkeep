<script setup lang="ts">
// The profile's MFA device and its roles stay as they are.
import { computed, ref, watch } from "vue";
import { KeyRound, LoaderCircle } from "lucide-vue-next";
import type { ProfileSettingLine, ProfileSummary } from "../../../shared/types";
import { previewFiles } from "../../../shared/profilePreview";
import { ACCESS_KEY_LINES } from "../../../shared/vault";
import { credentialProcessCommand } from "../../../core/awsConfig/profiles";
import type { AppStore } from "../../composables/useAppState";
import { useBusy } from "../../composables/useBusy";
import { backupFirst, useVaultStep } from "../../composables/useVaultMove";
import ProfilePreview from "../ProfilePreview.vue";
import Button from "../ui/Button.vue";
import ErrorNote from "../ui/ErrorNote.vue";
import Modal from "../ui/Modal.vue";
import BackupOption from "./BackupOption.vue";
import VaultGateForm from "./VaultGateForm.vue";

const open = defineModel<boolean>("open", { default: false });
const props = defineProps<{ store: AppStore; profile?: ProfileSummary }>();
const emit = defineEmits<{ moved: [name: string] }>();

const lines = ref<ProfileSettingLine[]>();
const backup = ref(false);
const { busy, error, run } = useBusy();
const { step, creatingVault, gate, next } = useVaultStep(props.store);

const state = computed(() => props.store.state.value);
/** The credentials file wins, like in the AWS CLI. */
const where = computed(() => (props.profile?.sources.includes("credentials") ? "your credentials file" : "your AWS config file"));
const preview = computed(() => {
  const p = props.profile;
  if (!p || !lines.value || !state.value) return [];
  return previewFiles({
    profile: p.name,
    lines: lines.value,
    changes: { credential_process: credentialProcessCommand(state.value.cliTool.path, p.name) },
    drop: [...ACCESS_KEY_LINES],
    paths: { config: state.value.configFile, credentials: state.value.credentialsFile },
  });
});

watch(open, async (o) => {
  const p = props.profile;
  if (!o || !p) return;
  step.value = "confirm";
  error.value = lines.value = undefined;
  backup.value = false;
  const settings = await props.store.profileSettings(p.name);
  if (settings.ok) lines.value = settings.lines;
  else error.value = settings.message;
});

function move() {
  const p = props.profile;
  if (!p) return;
  return run(async () => {
    if ((error.value = await backupFirst(props.store, backup.value))) return;
    const r = await props.store.importAccessKeys(p.name);
    if (!r.ok) return void (error.value = r.message);
    open.value = false;
    emit("moved", p.name);
  });
}
</script>

<template>
  <Modal
    v-model:open="open"
    :title="step === 'vault' ? (creatingVault ? 'Create your vault' : 'Unlock the vault') : `Move ${profile?.name} to the vault?`"
    :description="step === 'vault' ? `Then MintKeep moves the access keys of ${profile?.name} into it.` : undefined"
    class="w-[min(560px,calc(100vw-32px))]"
    persistent
    data-testid="import-dialog"
  >
    <VaultGateForm v-if="step === 'vault'" ref="gate" :store="store" @done="move" />
    <div v-else class="space-y-3 text-[13px]" data-testid="import-confirm">
      <div class="space-y-2" data-testid="import-reason">
        <p>
          This IAM user's access keys are in plain text in {{ where }}. They don't expire, and any app or script on this computer can
          read that file.
        </p>
        <p>MintKeep keeps the keys encrypted in the vault. For this, it changes your AWS files as shown below.</p>
      </div>
      <ProfilePreview v-if="preview.length" :files="preview" open />
      <BackupOption v-model="backup" :store="store" />
    </div>
    <ErrorNote v-if="error" class="mt-3" data-testid="import-error">{{ error }}</ErrorNote>
    <template #footer>
      <div class="ml-auto flex gap-2">
        <Button variant="outline" @click="open = false">Cancel</Button>
        <Button v-if="step === 'vault'" :disabled="gate?.busy || busy" data-testid="import-vault-continue" @click="gate?.submit()">
          <LoaderCircle v-if="gate?.busy || busy" class="size-4 animate-spin" />
          {{ creatingVault ? "Create vault and move" : "Unlock and move" }}
        </Button>
        <Button v-else :disabled="busy || !lines" data-testid="import-move" @click="next(move)">
          <LoaderCircle v-if="busy" class="size-4 animate-spin" />
          <KeyRound v-else class="size-4" />
          Move to vault
        </Button>
      </div>
    </template>
  </Modal>
</template>
