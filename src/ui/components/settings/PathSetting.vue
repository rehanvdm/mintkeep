<script setup lang="ts">
// Opens by itself while no path is set (e.g. Firefox not found). Test ids: `${id}-change`, `${id}-path`, `${id}-apply`,
// `${id}-cancel`, `${id}-error`.
import { ref, watch } from "vue";
import { LoaderCircle } from "lucide-vue-next";
import type { FilePurpose } from "../../../shared/types";
import type { AppStore } from "../../composables/useAppState";
import Button from "../ui/Button.vue";
import PathInput from "./PathInput.vue";
import SettingsRow from "./SettingsRow.vue";

const props = defineProps<{
  id: string;
  title: string;
  info?: string;
  saved: string;
  purpose: FilePurpose;
  store: AppStore;
  apply: (path: string) => Promise<{ ok: true } | { ok: false; code?: string; message: string }>;
}>();

const editing = ref(!props.saved);
const draft = ref(props.saved);
const error = ref<string>();
const busy = ref(false);
watch(
  () => props.saved,
  (saved) => {
    if (!editing.value) draft.value = saved;
    if (!saved) editing.value = true;
  },
);

function edit() {
  draft.value = props.saved;
  error.value = undefined;
  editing.value = true;
}
function cancel() {
  draft.value = props.saved;
  error.value = undefined;
  editing.value = false;
}
async function use() {
  const path = draft.value.trim();
  if (!path || busy.value) return;
  busy.value = true;
  error.value = undefined;
  const r = await props.apply(path);
  busy.value = false;
  if (!r.ok) {
    if (r.code !== "cancelled") error.value = r.message;
    return;
  }
  editing.value = false;
}
</script>

<template>
  <SettingsRow :title="title" :info="info" :data-testid="`settings-${id}`">
    <template #badge><slot name="badge" /></template>
    <template #description>
      <slot name="description">
        <span v-if="saved" class="selectable block truncate font-mono text-xs" :title="saved" :data-testid="`${id}-saved`">{{ saved }}</span>
      </slot>
    </template>
    <slot />
    <Button v-if="!editing" variant="outline" size="sm" :data-testid="`${id}-change`" @click="edit">Change…</Button>
    <template v-if="editing" #below>
      <form class="space-y-1.5" @submit.prevent="use">
        <div class="flex items-center gap-2">
          <PathInput v-model="draft" :store="store" :purpose="purpose" :label="title" :invalid="Boolean(error)" :data-testid="`${id}-path`" />
          <Button v-if="saved" type="button" variant="ghost" size="sm" :data-testid="`${id}-cancel`" @click="cancel">Cancel</Button>
          <Button type="submit" size="sm" :disabled="busy || !draft.trim() || draft.trim() === saved" :data-testid="`${id}-apply`">
            <LoaderCircle v-if="busy" class="size-3.5 animate-spin" />
            Use
          </Button>
        </div>
        <p v-if="error" class="text-xs text-destructive" :data-testid="`${id}-error`">{{ error }}</p>
      </form>
    </template>
  </SettingsRow>
</template>
