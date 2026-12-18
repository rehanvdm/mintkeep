<script setup lang="ts">
// "Don't ask again" stores a cleared name, so the row stops asking.
import { computed, nextTick, ref, watch } from "vue";
import { LoaderCircle, Search } from "lucide-vue-next";
import type { ProfileSummary } from "../../shared/types";
import { displayName } from "../../shared/profileListing";
import type { AppStore } from "../composables/useAppState";
import { useAccountLookup } from "../composables/useAccountLookup";
import { useBusy } from "../composables/useBusy";
import { formatAccountId, plural } from "@/lib/utils";
import Button from "./ui/Button.vue";
import ErrorNote from "./ui/ErrorNote.vue";
import FormField from "./ui/FormField.vue";
import Input from "./ui/Input.vue";
import Modal from "./ui/Modal.vue";

const open = defineModel<boolean>("open", { default: false });
const props = defineProps<{ store: AppStore; profile?: ProfileSummary }>();

const name = ref("");
const input = ref<InstanceType<typeof Input>>();
const { busy, error, run } = useBusy();
const { looking, error: lookupError, lookUp: lookUpName, reset: resetLookup } = useAccountLookup(props.store);

const state = computed(() => props.store.state.value);
const accountId = computed(() => props.profile?.accountId);
const inAccount = computed(() =>
  (state.value?.profiles ?? []).filter((p) => p.accountId && p.accountId === accountId.value).map((p) => displayName({ profileMeta: state.value?.profileMeta ?? {} }, p)),
);
const canLookUp = computed(() => Boolean(props.profile?.canOpenConsole));

watch(open, async (o) => {
  if (!o) return;
  name.value = "";
  resetLookup();
  error.value = undefined;
  await nextTick();
  input.value?.focus();
});

async function lookUp() {
  if (!props.profile) return;
  name.value = (await lookUpName(props.profile.name)) ?? name.value;
  input.value?.focus();
}

function save(value: string) {
  const id = accountId.value;
  if (!id) return;
  return run(async () => {
    const r = await props.store.setAccountName(id, value);
    if (!r.ok) {
      error.value = r.message;
      return;
    }
    open.value = false;
  });
}

function submit() {
  const v = name.value.trim();
  if (!v) {
    error.value = "Type a name, or use Look up.";
    return;
  }
  return save(v);
}
</script>

<template>
  <Modal
    v-model:open="open"
    title="Name this account"
    :description="inAccount.length > 1 ? `Shown for its ${plural(inAccount.length, 'profile', 'profiles')}: ${inAccount.join(', ')}.` : `Shown with ${inAccount[0] ?? profile?.name}.`"
    class="w-[min(460px,calc(100vw-32px))]"
    data-testid="account-name-dialog"
  >
    <form class="space-y-3" @submit.prevent="submit">
      <FormField label="Account name" :error="lookupError">
        <div class="flex gap-2">
          <Input ref="input" v-model="name" maxlength="60" autocomplete="off" placeholder="e.g. Production" data-testid="account-name-input" />
          <Button
            v-if="canLookUp"
            type="button"
            variant="outline"
            :disabled="looking || busy"
            :title="`Ask AWS with ${profile?.name}'s credentials`"
            data-testid="account-name-lookup"
            @click="lookUp"
          >
            <LoaderCircle v-if="looking" class="size-3.5 animate-spin" />
            <Search v-else class="size-3.5" />
            Look up
          </Button>
        </div>
        <template #hint>
          Account <span class="selectable font-mono">{{ accountId ? formatAccountId(accountId) : "" }}</span
          ><template v-if="canLookUp">. Look up asks AWS, using {{ profile?.name }}.</template>
        </template>
      </FormField>
      <ErrorNote v-if="error" data-testid="account-name-error">{{ error }}</ErrorNote>
    </form>
    <template #footer>
      <Button variant="ghost" class="-ml-2 text-muted-foreground" :disabled="busy" data-testid="account-name-skip" @click="save('')">Don't ask again</Button>
      <div class="ml-auto flex gap-2">
        <Button variant="outline" @click="open = false">Cancel</Button>
        <Button :disabled="busy || looking" data-testid="account-name-save" @click="submit">
          <LoaderCircle v-if="busy" class="size-4 animate-spin" />
          Save
        </Button>
      </div>
    </template>
  </Modal>
</template>
