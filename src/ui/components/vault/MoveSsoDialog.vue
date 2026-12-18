<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { KeyRound, LoaderCircle } from "lucide-vue-next";
import type { ProfileSettingLine } from "../../../shared/types";
import { previewFiles } from "../../../shared/profilePreview";
import { VAULT_SSO_KEYS } from "../../../shared/vault";
import { credentialProcessCommand } from "../../../core/awsConfig/profiles";
import { ssoMoveTargets } from "../../../core/sso/vaultMove";
import type { AppStore } from "../../composables/useAppState";
import { useBusy } from "../../composables/useBusy";
import { backupFirst, useVaultStep } from "../../composables/useVaultMove";
import ProfilePreview from "../ProfilePreview.vue";
import Button from "../ui/Button.vue";
import Checkbox from "../ui/Checkbox.vue";
import ErrorNote from "../ui/ErrorNote.vue";
import Modal from "../ui/Modal.vue";
import BackupOption from "./BackupOption.vue";
import VaultGateForm from "./VaultGateForm.vue";

const open = defineModel<boolean>("open", { default: false });
const props = defineProps<{ store: AppStore; session?: string; profile?: string }>();
const emit = defineEmits<{ moved: [session: string, signedIn: boolean] }>();

const lines = ref<ProfileSettingLine[]>();
const backup = ref(false);
const deleteCliCache = ref(true);
const { busy, error, run } = useBusy();
const { step, creatingVault, gate, next } = useVaultStep(props.store);

const state = computed(() => props.store.state.value);
const targets = computed(() => (state.value && props.session ? ssoMoveTargets(state.value.profiles, props.session) : { profiles: [], roles: [] }));
const example = computed(() => targets.value.profiles.find((p) => p === props.profile) ?? targets.value.profiles[0]);
/** They share the sign-in, so they move too. */
const together = computed(() => (props.profile && targets.value.profiles.length > 1 ? targets.value.profiles.length : 0));
const preview = computed(() => {
  const name = example.value;
  if (!name || !lines.value || !state.value) return [];
  const own = lines.value.filter((l) => l.file === "config" && l.section !== `sso-session ${props.session}`);
  const changes: Record<string, string | null> = { credential_process: credentialProcessCommand(state.value.cliTool.path, name) };
  for (const [aws, ours] of Object.entries(VAULT_SSO_KEYS)) {
    const line = own.find((l) => l.key === aws);
    if (!line?.value) continue;
    changes[aws] = null;
    changes[ours] = line.value;
  }
  return previewFiles({ profile: name, lines: own, changes, paths: { config: state.value.configFile, credentials: state.value.credentialsFile } });
});
const list = (names: string[]) => (names.length > 4 ? `${names.slice(0, 4).join(", ")} and ${names.length - 4} more` : names.join(", "));

watch(open, async (o) => {
  if (!o) return;
  step.value = "confirm";
  error.value = lines.value = undefined;
  backup.value = false;
  deleteCliCache.value = true;
  if (!example.value) return;
  const r = await props.store.profileSettings(example.value);
  if (r.ok) lines.value = r.lines;
  else error.value = r.message;
});

function move() {
  const session = props.session;
  if (!session) return;
  return run(async () => {
    if ((error.value = await backupFirst(props.store, backup.value))) return;
    const r = await props.store.moveSsoToVault(session, deleteCliCache.value);
    if (!r.ok) return void (error.value = r.message);
    open.value = false;
    emit("moved", session, r.signedIn);
  });
}
</script>

<template>
  <Modal
    v-model:open="open"
    :title="step === 'vault' ? (creatingVault ? 'Create your vault' : 'Unlock the vault') : `Move the ${session} SSO session to the vault?`"
    :description="step === 'vault' ? `Then MintKeep moves the sign-in of ${session} into it.` : undefined"
    class="w-[min(560px,calc(100vw-32px))]"
    data-testid="move-sso-dialog"
  >
    <VaultGateForm v-if="step === 'vault'" ref="gate" :store="store" @done="move" />
    <div v-else class="space-y-3 text-[13px]" data-testid="move-sso-confirm">
      <div class="space-y-2" data-testid="move-sso-reason">
        <p v-if="together" data-testid="move-sso-together">
          {{ profile }} uses the {{ session }} SSO session. Its {{ together }} profiles share one sign-in, so they move together.
        </p>
        <p>
          The AWS CLI keeps your sign-in to {{ session }} in a plain-text file. Any app or script on this computer can read it and use every
          account and role in the session.
        </p>
        <p>MintKeep keeps the sign-in encrypted in the vault. Your profiles then get their credentials through MintKeep.</p>
      </div>
      <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-lg border bg-muted/30 px-3 py-2" data-testid="move-sso-targets">
        <template v-if="targets.profiles.length">
          <dt class="text-muted-foreground">{{ targets.profiles.length === 1 ? "Profile" : `Profiles (${targets.profiles.length})` }}</dt>
          <dd class="selectable min-w-0 truncate" :title="targets.profiles.join(', ')">{{ list(targets.profiles) }}</dd>
        </template>
        <template v-if="targets.roles.length">
          <dt class="text-muted-foreground">{{ targets.roles.length === 1 ? "Role on them" : "Roles on them" }}</dt>
          <dd class="selectable min-w-0 truncate" :title="targets.roles.join(', ')">{{ list(targets.roles) }}</dd>
        </template>
        <template v-if="!targets.profiles.length && !targets.roles.length">
          <dt class="text-muted-foreground">Profiles</dt>
          <dd>None yet. New profiles in this session go into the vault.</dd>
        </template>
      </dl>
      <p v-if="example" class="text-muted-foreground">Your AWS config changes like this for {{ example }}.<template v-if="targets.profiles.length + targets.roles.length > 1"> The other profiles and their roles change the same way.</template></p>
      <ProfilePreview v-if="preview.length" :files="preview" open />
      <label class="flex items-start gap-2" data-testid="move-sso-delete-cache">
        <Checkbox v-model="deleteCliCache" class="mt-0.5" data-testid="move-sso-delete-checkbox" />
        <span>Delete the AWS CLI's saved token and credentials for these profiles</span>
      </label>
      <BackupOption v-model="backup" :store="store" />
    </div>
    <ErrorNote v-if="error" class="mt-3" data-testid="move-sso-error">{{ error }}</ErrorNote>
    <template #footer>
      <div class="ml-auto flex gap-2">
        <Button variant="outline" @click="open = false">Cancel</Button>
        <Button v-if="step === 'vault'" :disabled="gate?.busy || busy" data-testid="move-sso-vault-continue" @click="gate?.submit()">
          <LoaderCircle v-if="gate?.busy || busy" class="size-4 animate-spin" />
          {{ creatingVault ? "Create vault and move" : "Unlock and move" }}
        </Button>
        <Button v-else :disabled="busy || (Boolean(example) && !lines)" data-testid="move-sso-move" @click="next(move)">
          <LoaderCircle v-if="busy" class="size-4 animate-spin" />
          <KeyRound v-else class="size-4" />
          Move to vault
        </Button>
      </div>
    </template>
  </Modal>
</template>
