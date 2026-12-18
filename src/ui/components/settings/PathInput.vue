<script setup lang="ts">
// The parent applies the path.
import type { FilePurpose } from "../../../shared/types";
import type { AppStore } from "../../composables/useAppState";
import Button from "../ui/Button.vue";
import Input from "../ui/Input.vue";

defineOptions({ inheritAttrs: false });
const path = defineModel<string>({ required: true });
const props = defineProps<{ store: AppStore; purpose: FilePurpose; placeholder?: string; invalid?: boolean; label: string }>();

async function choose() {
  const r = await props.store.chooseFile(props.purpose, path.value || null);
  if (r.ok && r.path) path.value = r.path;
}
</script>

<template>
  <div class="flex min-w-0 flex-1 items-center gap-2">
    <Input
      v-model="path"
      :placeholder="placeholder"
      :aria-invalid="invalid"
      :aria-label="label"
      spellcheck="false"
      autocomplete="off"
      class="min-w-0 flex-1 font-mono text-xs"
      v-bind="$attrs"
    />
    <Button
      v-if="store.state.value?.settings.fileDialog"
      type="button"
      variant="outline"
      size="sm"
      :data-testid="`choose-${purpose}`"
      @click="choose"
    >
      Choose…
    </Button>
  </div>
</template>
