<script setup lang="ts">
import { Copy } from "lucide-vue-next";
import type { AppStore } from "../../composables/useAppState";
import Button from "../ui/Button.vue";

defineProps<{ store: AppStore; id: string }>();
</script>

<template>
  <div class="flex items-center gap-1">
    <p class="selectable min-w-0 font-mono text-[12.5px] break-all" data-testid="agents-session">{{ id }}</p>
    <Button
      variant="ghost"
      size="icon"
      class="size-6 shrink-0 text-muted-foreground"
      title="Copy the session ID"
      aria-label="Copy the session ID"
      data-testid="agents-session-copy"
      @click="store.copyText(id, 'the session ID')"
    >
      <Copy class="size-3.5" />
    </Button>
  </div>
</template>
