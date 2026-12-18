<script setup lang="ts">
import { TriangleAlert } from "lucide-vue-next";
</script>

<template>
  <div class="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-[13px]" role="alert">
    <TriangleAlert class="mt-0.5 size-4 shrink-0 text-destructive" />
    <span class="selectable flex-1"><slot /></span>
  </div>
</template>
