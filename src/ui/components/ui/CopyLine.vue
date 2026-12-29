<script setup lang="ts">
// A command, or a short text, to copy.
import { ref } from "vue";
import { Check, Copy } from "lucide-vue-next";
import type { AppStore } from "../../composables/useAppState";
import Button from "./Button.vue";

/** `what` names it if the copy fails. `prose`: a text and not a command. */
const props = defineProps<{ store: AppStore; text: string; what: string; prose?: boolean }>();
const copied = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;

async function copy() {
  if (!(await props.store.copyText(props.text, props.what))) return;
  copied.value = true;
  clearTimeout(timer);
  timer = setTimeout(() => (copied.value = false), 2000);
}
</script>

<template>
  <div class="flex items-start gap-1 rounded-md border bg-background/60 py-1 pr-1 pl-2.5" data-testid="copy-line">
    <span :class="['selectable min-w-0 flex-1 py-[3px] break-words', prose ? 'text-xs leading-normal' : 'font-mono text-[12px] leading-[18px]']">{{ text }}</span>
    <Button variant="ghost" size="icon" class="size-6 shrink-0 text-muted-foreground" :title="`Copy ${what}`" :aria-label="`Copy ${what}`" :data-copied="copied || undefined" data-testid="copy-line-button" @click="copy">
      <Check v-if="copied" class="size-3.5 text-emerald-500" />
      <Copy v-else class="size-3.5" />
    </Button>
  </div>
</template>
