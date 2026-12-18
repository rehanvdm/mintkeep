<script setup lang="ts">
import { ChevronRight, Info } from "lucide-vue-next";

defineProps<{ warnings: string[] }>();
</script>

<template>
  <details
    v-if="warnings.length"
    class="group rounded-lg border bg-card px-3 py-2 text-[13px] shadow-xs"
    data-testid="warnings"
  >
    <summary class="flex cursor-default list-none items-center gap-2 font-medium">
      <Info class="size-4 text-muted-foreground" />
      {{ warnings.length }} {{ warnings.length === 1 ? "problem" : "problems" }} in your AWS config files
      <ChevronRight class="ml-auto size-4 text-muted-foreground transition-transform group-open:rotate-90" />
    </summary>
    <ul class="selectable mt-2 list-disc space-y-1 pl-6 text-muted-foreground">
      <li v-for="w in warnings" :key="w">{{ w }}</li>
    </ul>
  </details>
</template>
