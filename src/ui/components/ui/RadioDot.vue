<script setup lang="ts">
// The option itself carries role="radio" / aria-checked.
defineProps<{ checked: boolean }>();
</script>

<template>
  <span :class="['flex size-4 shrink-0 items-center justify-center rounded-full border', checked && 'border-brand']" aria-hidden="true">
    <span v-if="checked" class="size-2 rounded-full bg-brand" />
  </span>
</template>
