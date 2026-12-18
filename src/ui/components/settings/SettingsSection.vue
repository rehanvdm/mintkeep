<script setup lang="ts">
defineProps<{ title: string }>();
</script>

<template>
  <section>
    <h3 class="mb-2.5 px-1 text-[15px] font-semibold tracking-tight">{{ title }}</h3>
    <div class="divide-y rounded-lg border bg-card shadow-xs">
      <slot />
    </div>
    <p v-if="$slots.note" class="mt-2 px-1 text-xs text-muted-foreground"><slot name="note" /></p>
  </section>
</template>
