<script setup lang="ts">
import { computed, watch } from "vue";
import { LoaderCircle, Trash2 } from "lucide-vue-next";
import type { ProfileSummary } from "../../shared/types";
import { hasVaultKeys } from "../../shared/vault";
import type { AppStore } from "../composables/useAppState";
import { useBusy } from "../composables/useBusy";
import Button from "./ui/Button.vue";
import ErrorNote from "./ui/ErrorNote.vue";
import Modal from "./ui/Modal.vue";

const open = defineModel<boolean>("open", { default: false });
const props = defineProps<{ store: AppStore; profile?: ProfileSummary }>();

const { busy, error, run } = useBusy();

const profiles = computed(() => props.store.state.value?.profiles ?? []);
const users = computed(() => profiles.value.filter((p) => props.profile && p.sourceProfile === props.profile.name).map((p) => p.name));
const pinCount = computed(() => (props.store.state.value?.bookmarks ?? []).filter((b) => props.profile && b.profile === props.profile.name).length);

const effects = computed(() => {
  const p = props.profile;
  if (!p) return [];
  const out: string[] = [];
  if (hasVaultKeys(p)) out.push("Its access keys are removed from the vault.");
  if (p.kind === "iam-user" && !p.vault) out.push("Its access keys are deleted from the credentials file. Keep a copy if you still need them.");
  if (p.kind === "sso") out.push("The SSO session and your other SSO profiles stay.");
  if (pinCount.value) out.push(`${pinCount.value === 1 ? "Its bookmark stays" : `Its ${pinCount.value} bookmarks stay`}, for any profile.`);
  return out;
});

watch(open, (o) => {
  if (o) error.value = undefined;
});

function submit() {
  const p = props.profile;
  if (!p || users.value.length) return;
  return run(async () => {
    const r = await props.store.deleteProfile(p.name);
    if (!r.ok) {
      if (r.code !== "cancelled") error.value = r.message;
      return;
    }
    open.value = false;
  });
}
</script>

<template>
  <Modal
    v-model:open="open"
    :title="`Delete ${profile?.name}?`"
    description="The profile is removed from your AWS config and credentials files."
    class="w-[min(480px,calc(100vw-32px))]"
    data-testid="profile-delete-dialog"
  >
    <div v-if="users.length" data-testid="delete-blocked">
      <ErrorNote>
        {{ users.join(", ") }} {{ users.length === 1 ? "uses" : "use" }} {{ profile?.name }} as source profile. Delete or change
        {{ users.length === 1 ? "it" : "them" }} first.
      </ErrorNote>
    </div>
    <ul v-else-if="effects.length" class="list-disc space-y-1 pl-5 text-[13px] text-muted-foreground" data-testid="delete-effects">
      <li v-for="e in effects" :key="e">{{ e }}</li>
    </ul>
    <ErrorNote v-if="error" class="mt-3" data-testid="delete-error">{{ error }}</ErrorNote>
    <template #footer>
      <div class="ml-auto flex gap-2">
        <Button variant="outline" @click="open = false">Cancel</Button>
        <Button variant="destructive" :disabled="busy || users.length > 0" data-testid="delete-submit" @click="submit">
          <LoaderCircle v-if="busy" class="size-4 animate-spin" />
          <Trash2 v-else class="size-4" />
          Delete
        </Button>
      </div>
    </template>
  </Modal>
</template>
