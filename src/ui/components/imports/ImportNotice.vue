<script setup lang="ts">
import { PackageOpen, X } from "lucide-vue-next";
import { importLabel } from "../../../shared/imports";
import type { ImportSource } from "../../../shared/types";
import Button from "../ui/Button.vue";

defineProps<{ source: ImportSource }>();
const emit = defineEmits<{ import: []; dismiss: [] }>();
</script>

<template>
  <div class="flex items-center gap-3 rounded-lg border border-brand/30 bg-brand/5 px-3 py-2 text-[13px] shadow-xs" data-testid="import-notice" :data-source="source">
    <PackageOpen class="size-4 shrink-0 text-brand" />
    <p class="min-w-0 flex-1">
      <span class="font-medium">From {{ importLabel(source) }}:</span>
      <span class="ml-1 text-muted-foreground">move its profiles and keys into MintKeep.</span>
    </p>
    <Button size="sm" variant="outline" data-testid="import-open" @click="emit('import')">Import…</Button>
    <Button size="icon" variant="ghost" class="size-7" aria-label="Dismiss" data-testid="import-dismiss" @click="emit('dismiss')">
      <X class="size-4" />
    </Button>
  </div>
</template>
