<script setup lang="ts">
// The error wins over the hint.
defineProps<{
  label: string;
  hint?: string;
  error?: string;
}>();
</script>

<template>
  <label class="block min-w-0">
    <span class="text-[13px] font-medium">{{ label }}</span>
    <div class="mt-1.5"><slot /></div>
    <span v-if="error" class="mt-1 block text-xs text-destructive" data-testid="field-error">{{ error }}</span>
    <span v-else-if="hint || $slots.hint" class="mt-1 block text-xs text-muted-foreground"><slot name="hint">{{ hint }}</slot></span>
  </label>
</template>
