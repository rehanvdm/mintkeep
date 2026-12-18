<script setup lang="ts">
// The keys leave the UI when the dialog closes. `changed` holds the new keys for Save.
import { computed, ref, watch } from "vue";
import { Eye, EyeOff, LoaderCircle } from "lucide-vue-next";
import { accessKeyIdProblem, secretProblem } from "../../../shared/vault";
import type { AppStore } from "../../composables/useAppState";
import { useBusy } from "../../composables/useBusy";
import ErrorNote from "../ui/ErrorNote.vue";
import FormField from "../ui/FormField.vue";
import Input from "../ui/Input.vue";

type Field = "accessKeyId" | "secretAccessKey";
type Keys = Record<Field, string>;

const props = defineProps<{ store: AppStore; profile: string }>();
/** undefined = unchanged. */
const changed = defineModel<Keys>("changed");

const FIELDS: { key: Field; label: string; testid: string; problem: (v: string) => string | undefined }[] = [
  { key: "accessKeyId", label: "Access key ID", testid: "edit-keys-id", problem: accessKeyIdProblem },
  { key: "secretAccessKey", label: "Secret access key", testid: "edit-keys-secret", problem: secretProblem },
];
const MASK = "•".repeat(20);
const saved = ref<Keys>();
const draft = ref<Keys>({ accessKeyId: "", secretAccessKey: "" });
const visible = ref<Record<Field, boolean>>({ accessKeyId: false, secretAccessKey: false });
const { busy, error, run } = useBusy();

const trimmed = computed<Keys>(() => ({ accessKeyId: draft.value.accessKeyId.trim(), secretAccessKey: draft.value.secretAccessKey.trim() }));
const problems = computed(() => Object.fromEntries(FIELDS.map((f) => [f.key, saved.value && f.problem(trimmed.value[f.key])])) as Record<Field, string | undefined>);

watch(trimmed, (t) => {
  const s = saved.value;
  changed.value = s && (t.accessKeyId !== s.accessKeyId || t.secretAccessKey !== s.secretAccessKey) ? t : undefined;
});

watch(
  () => props.profile,
  () => {
    saved.value = undefined;
    draft.value = { accessKeyId: "", secretAccessKey: "" };
    visible.value = { accessKeyId: false, secretAccessKey: false };
    error.value = undefined;
  },
);

function toggle(field: Field) {
  if (saved.value) {
    visible.value[field] = !visible.value[field];
    return;
  }
  return run(async () => {
    const r = await props.store.showAccessKeys(props.profile);
    if (!r.ok) {
      if (r.code !== "cancelled") error.value = r.message;
      return;
    }
    saved.value = { accessKeyId: r.accessKeyId, secretAccessKey: r.secretAccessKey };
    draft.value = { ...saved.value };
    visible.value[field] = true;
  });
}
</script>

<template>
  <div class="space-y-2" data-testid="edit-keys">
    <div class="grid grid-cols-[1fr_1.4fr] gap-3">
      <FormField
        v-for="f in FIELDS"
        :key="f.key"
        :label="f.label"
        :error="problems[f.key]"
        :hint="!saved && f.key === 'accessKeyId' ? 'Show a key to change it.' : undefined"
      >
        <div class="relative">
          <Input
            v-if="saved"
            v-model="draft[f.key]"
            :type="visible[f.key] ? 'text' : 'password'"
            class="pr-8 font-mono text-[12.5px]"
            spellcheck="false"
            autocomplete="off"
            :aria-invalid="Boolean(problems[f.key])"
            :data-testid="f.testid"
          />
          <Input v-else :model-value="MASK" readonly class="pr-8 font-mono text-[12.5px]" :data-testid="f.testid" />
          <button
            type="button"
            class="absolute inset-y-0 right-0 flex w-8 items-center justify-center rounded-r-md text-muted-foreground outline-none hover:text-foreground focus-visible:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/40"
            :aria-label="`${visible[f.key] ? 'Hide' : 'Show'} ${f.label.toLowerCase()}`"
            :aria-pressed="visible[f.key]"
            :disabled="busy"
            :data-testid="`${f.testid}-eye`"
            @click="toggle(f.key)"
          >
            <LoaderCircle v-if="busy" class="size-3.5 animate-spin" />
            <EyeOff v-else-if="visible[f.key]" class="size-3.5" />
            <Eye v-else class="size-3.5" />
          </button>
        </div>
      </FormField>
    </div>
    <ErrorNote v-if="error" data-testid="edit-keys-error">{{ error }}</ErrorNote>
  </div>
</template>
