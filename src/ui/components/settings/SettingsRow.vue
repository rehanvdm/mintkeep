<script setup lang="ts">
// Longer explanations go in `info`. Anything that needs more room goes in `below`. `badge` sits next to the title.
import InfoTip from "../ui/InfoTip.vue";

defineProps<{ title: string; description?: string; info?: string }>();
</script>

<template>
  <div class="px-4 py-3">
    <div class="flex items-center gap-4">
      <div class="min-w-0 flex-1">
        <p class="flex items-center gap-1.5 font-medium">
          {{ title }}
          <InfoTip v-if="info" :text="info" data-testid="settings-info" />
          <slot name="badge" />
        </p>
        <div v-if="description || $slots.description" class="mt-0.5 text-[13px] text-muted-foreground">
          <slot name="description">{{ description }}</slot>
        </div>
      </div>
      <div v-if="$slots.default" class="flex shrink-0 items-center gap-2"><slot /></div>
    </div>
    <div v-if="$slots.below" class="mt-3"><slot name="below" /></div>
  </div>
</template>
