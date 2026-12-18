<script setup lang="ts">
import { SwitchRoot, SwitchThumb } from "reka-ui";

const checked = defineModel<boolean>({ default: false });
defineProps<{ disabled?: boolean }>();
</script>

<template>
  <SwitchRoot
    v-model="checked"
    :disabled="disabled"
    class="inline-flex h-5 w-9 shrink-0 items-center rounded-full border border-transparent bg-input shadow-xs outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50 data-[state=checked]:bg-brand"
  >
    <SwitchThumb
      class="pointer-events-none block size-4 translate-x-0.5 rounded-full bg-white shadow-sm ring-0 transition-transform data-[state=checked]:translate-x-[18px] dark:bg-foreground/80 dark:data-[state=checked]:bg-white"
    />
  </SwitchRoot>
</template>
