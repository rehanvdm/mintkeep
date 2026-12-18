<script setup lang="ts">
// A quiet text button that reads as a link.
</script>

<template>
  <button type="button" class="rounded text-xs text-muted-foreground underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/40">
    <slot />
  </button>
</template>
