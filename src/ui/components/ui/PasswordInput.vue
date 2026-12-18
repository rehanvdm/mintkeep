<script setup lang="ts">
// The eye is in place of a "repeat it" field.
import type { HTMLAttributes } from "vue";
import { ref } from "vue";
import { Eye, EyeOff } from "lucide-vue-next";
import { cn } from "@/lib/utils";
import Input from "./Input.vue";

defineOptions({ inheritAttrs: false });
const props = defineProps<{ class?: HTMLAttributes["class"] }>();
const model = defineModel<string>({ default: "" });
const visible = ref(false);
const input = ref<InstanceType<typeof Input>>();
defineExpose({ focus: () => input.value?.focus() });
</script>

<template>
  <div :class="cn('relative', props.class)">
    <Input ref="input" v-model="model" v-bind="$attrs" :type="visible ? 'text' : 'password'" spellcheck="false" class="pr-8" />
    <button
      type="button"
      class="absolute inset-y-0 right-0 flex w-8 items-center justify-center rounded-r-md text-muted-foreground outline-none hover:text-foreground focus-visible:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/40"
      :aria-label="visible ? 'Hide password' : 'Show password'"
      :aria-pressed="visible"
      data-testid="password-visibility"
      @click="visible = !visible"
    >
      <EyeOff v-if="visible" class="size-3.5" />
      <Eye v-else class="size-3.5" />
    </button>
  </div>
</template>
