<script setup lang="ts">
import { CheckboxIndicator, CheckboxRoot } from "reka-ui";
import { Check } from "lucide-vue-next";

const checked = defineModel<boolean>({ default: false });
defineProps<{ disabled?: boolean }>();
</script>

<template>
  <CheckboxRoot
    v-model="checked"
    :disabled="disabled"
    class="peer flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-input bg-card shadow-xs outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50 data-[state=checked]:border-brand data-[state=checked]:bg-brand data-[state=checked]:text-white"
  >
    <CheckboxIndicator>
      <Check class="size-3" stroke-width="3" />
    </CheckboxIndicator>
  </CheckboxRoot>
</template>
