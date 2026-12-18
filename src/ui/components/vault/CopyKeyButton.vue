<script setup lang="ts">
import { Check, Copy } from "lucide-vue-next";
import { ref } from "vue";
import type { AppStore } from "../../composables/useAppState";
import Button from "../ui/Button.vue";

const props = defineProps<{ store: AppStore; vaultKey: string }>();
const copied = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;

async function copy() {
  if (!(await props.store.copyText(props.vaultKey, "the vault key"))) return;
  copied.value = true;
  clearTimeout(timer);
  timer = setTimeout(() => (copied.value = false), 2000);
}
</script>

<template>
  <Button type="button" variant="outline" size="sm" class="w-[5.5rem]" :data-copied="copied || undefined" @click="copy">
    <Check v-if="copied" class="size-3.5 text-emerald-500" />
    <Copy v-else class="size-3.5" />
    <span aria-live="polite">{{ copied ? "Copied" : "Copy" }}</span>
  </Button>
</template>
