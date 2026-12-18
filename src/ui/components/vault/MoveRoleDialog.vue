<script setup lang="ts">
// When the IAM user still has plain keys, that one moves first (`moveSource`).
import { computed, ref, watch } from "vue";
import { ArrowRight, KeyRound, LoaderCircle } from "lucide-vue-next";
import type { ProfileSettingLine, ProfileSummary } from "../../../shared/types";
import { roleConfigChanges } from "../../../shared/profileSettings";
import { previewFiles } from "../../../shared/profilePreview";
import { credentialProcessCommand } from "../../../core/awsConfig/profiles";
import type { AppStore } from "../../composables/useAppState";
import { useBusy } from "../../composables/useBusy";
import { backupFirst } from "../../composables/useVaultMove";
import ProfilePreview from "../ProfilePreview.vue";
import Button from "../ui/Button.vue";
import ErrorNote from "../ui/ErrorNote.vue";
import Modal from "../ui/Modal.vue";
import BackupOption from "./BackupOption.vue";

const open = defineModel<boolean>("open", { default: false });
const props = defineProps<{ store: AppStore; profile?: ProfileSummary }>();
const emit = defineEmits<{ moveSource: [source: string, role: string] }>();

const { busy, error, run } = useBusy();
const lines = ref<ProfileSettingLine[]>();
const backup = ref(false);

const source = computed(() => props.store.state.value?.profiles.find((p) => p.name === props.profile?.sourceProfile));
const sourceFirst = computed(() => Boolean(source.value && !source.value.vault && !source.value.appRole));
/** A source without long-term keys (SSO, or a role): the role's session is 1 hour at most. */
const ssoSource = computed(() => source.value?.kind === "sso");
const oneHour = computed(() => ssoSource.value || Boolean(source.value?.appRole));

watch(open, async (o) => {
  if (!o || !props.profile) return;
  error.value = undefined;
  lines.value = undefined;
  backup.value = false;
  const r = await props.store.profileSettings(props.profile.name);
  if (r.ok) lines.value = r.lines;
  else error.value = r.message;
});

const config = computed(() => Object.fromEntries((lines.value ?? []).filter((l) => l.file === "config").map((l) => [l.key, l.value])));
const preview = computed(() => {
  const p = props.profile;
  const state = props.store.state.value;
  if (!p || !lines.value || !state) return [];
  const { changes } = roleConfigChanges(p, {}, config.value, state.profiles, credentialProcessCommand(state.cliTool.path, p.name));
  return previewFiles({ profile: p.name, lines: lines.value, changes, paths: { config: state.configFile, credentials: state.credentialsFile } });
});

function moveSource() {
  if (!props.profile || !source.value) return;
  open.value = false;
  emit("moveSource", source.value.name, props.profile.name);
}

function move() {
  const p = props.profile;
  if (!p) return;
  return run(async () => {
    if ((error.value = await backupFirst(props.store, backup.value))) return;
    // Saving the role as it is moves it: on a vault source the backend writes it for MintKeep to assume.
    const r = await props.store.updateProfile({ profile: p.name, set: {} });
    if (!r.ok) return void (error.value = r.message);
    open.value = false;
  });
}
</script>

<template>
  <Modal
    v-model:open="open"
    :title="sourceFirst ? `Move ${source?.name} to the vault first` : `Move ${profile?.name} to the vault?`"
    class="w-[min(560px,calc(100vw-32px))]"
    data-testid="move-role-dialog"
  >
    <p v-if="sourceFirst" class="text-[13px]" data-testid="move-role-source-first">
      This role depends on the IAM user ({{ source?.name }}). The IAM user must move into the vault first, before this role can
      move.
    </p>
    <div v-else class="space-y-3 text-[13px]">
      <div class="space-y-2" data-testid="move-role-reason">
        <p>
          The {{ ssoSource ? "SSO profile" : source?.appRole ? "source role" : "IAM user" }} ({{ source?.name }}) is in the vault, so the AWS CLI only gets temporary keys for
          it. AWS treats a role assumed with temporary keys as role chaining, and limits it to 1 hour.
        </p>
        <p v-if="oneHour">
          MintKeep assumes this role itself, so its credentials stay out of the AWS CLI's cache files. Its session is 1 hour. For
          this, it changes your AWS files as shown below.
        </p>
        <p v-else>
          To assume this role for its full duration, MintKeep must use the access keys from the vault directly. For this, it
          changes your AWS files as shown below.
        </p>
      </div>
      <ProfilePreview v-if="preview.length" :files="preview" open />
      <BackupOption v-model="backup" :store="store" />
    </div>
    <ErrorNote v-if="error" class="mt-3" data-testid="move-role-error">{{ error }}</ErrorNote>
    <template #footer>
      <div class="ml-auto flex gap-2">
        <Button variant="outline" @click="open = false">Cancel</Button>
        <Button v-if="sourceFirst" data-testid="move-role-source" @click="moveSource">
          Move {{ source?.name }} <ArrowRight class="size-4" />
        </Button>
        <Button v-else :disabled="busy || !lines" data-testid="move-role-submit" @click="move">
          <LoaderCircle v-if="busy" class="size-4 animate-spin" />
          <KeyRound v-else class="size-4" />
          Move to vault
        </Button>
      </div>
    </template>
  </Modal>
</template>
