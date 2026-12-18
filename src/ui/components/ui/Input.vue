<script setup lang="ts">
import type { HTMLAttributes } from "vue";
import { ref } from "vue";
import { cn, NO_PASSWORD_MANAGER } from "@/lib/utils";

const props = defineProps<{ class?: HTMLAttributes["class"] }>();
const model = defineModel<string>({ default: "" });
const el = ref<HTMLInputElement>();
defineExpose({ focus: () => el.value?.focus(), el });
</script>

<template>
  <input
    ref="el"
    v-model="model"
    v-bind="NO_PASSWORD_MANAGER"
    :class="
      cn(
        'h-8 w-full min-w-0 rounded-md border border-input bg-card px-2.5 text-[13px] shadow-xs outline-none transition-[color,box-shadow] placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40 disabled:bg-muted disabled:text-muted-foreground aria-[invalid=true]:border-destructive aria-[invalid=true]:ring-destructive/20',
        props.class,
      )
    "
  />
</template>
