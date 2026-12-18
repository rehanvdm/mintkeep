<script setup lang="ts">
// Shows the text exactly as it's copied.
import { ref, watch } from "vue";
import { Copy } from "lucide-vue-next";
import type { AgentText } from "../../../shared/agents";
import type { AppStore } from "../../composables/useAppState";
import Button from "../ui/Button.vue";

const props = defineProps<{
  store: AppStore;
  text: AgentText;
  /** Names it if the copy fails: "the skill". */
  what: string;
  file?: string;
  /** A setup prompt: with the guard hook step (default) or without. */
  guard?: boolean;
}>();
const body = ref<string>();
const error = ref<string>();

watch(
  () => [props.text, props.guard] as const,
  async ([text, guard], _, onCleanup) => {
    let stale = false;
    onCleanup(() => (stale = true));
    const r = await props.store.agentText(text, guard);
    if (stale) return;
    body.value = r.ok ? r.text : undefined;
    error.value = r.ok ? undefined : r.message;
  },
  { immediate: true },
);
</script>

<template>
  <div class="overflow-hidden rounded-lg border bg-card shadow-xs" :data-testid="`agent-text-${text}`">
    <div class="flex h-10 items-center gap-2 border-b bg-muted/40 pr-1.5 pl-3">
      <span class="min-w-0 flex-1 truncate text-xs text-muted-foreground" :title="file">{{ file }}</span>
      <Button
        variant="ghost"
        size="icon"
        class="size-7 text-muted-foreground"
        :disabled="!body"
        :title="`Copy ${file}`"
        :aria-label="`Copy ${file}`"
        :data-testid="`agent-text-copy-${text}`"
        @click="store.copyAgentText(text, what, guard)"
      >
        <Copy class="size-3.5" />
      </Button>
    </div>
    <pre
      v-if="body"
      class="selectable max-h-[260px] overflow-auto px-3.5 py-3 font-mono text-[11.5px] leading-[1.6] break-words whitespace-pre-wrap text-foreground/90"
      data-testid="agent-text-body"
      >{{ body }}</pre
    >
    <p v-else-if="error" class="px-4 py-6 text-center text-[13px] text-destructive">{{ error }}</p>
    <p v-else class="px-4 py-6 text-center text-[13px] text-muted-foreground">Loading…</p>
  </div>
</template>
