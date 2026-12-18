<script setup lang="ts" generic="T extends string | number | null">
// Native, so keyboard and screen readers just work.
import { computed, type HTMLAttributes } from "vue";
import { ChevronDown } from "lucide-vue-next";
import { cn } from "@/lib/utils";

type Option = { value: T; label: string; disabled?: boolean; group?: string };
defineOptions({ inheritAttrs: false });
const model = defineModel<T>({ required: true });
const props = defineProps<{ options: Option[]; class?: HTMLAttributes["class"] }>();
/** Options with the same `group` in a row share one <optgroup>; options without one stay at the top level. */
const runs = computed(() => {
  const out: { group?: string; options: Option[] }[] = [];
  for (const o of props.options) {
    const last = out.at(-1);
    if (last && last.group === o.group) last.options.push(o);
    else out.push({ group: o.group, options: [o] });
  }
  return out;
});
</script>

<template>
  <div :class="cn('relative', props.class)">
    <select
      v-model="model"
      class="h-8 w-full appearance-none rounded-md border border-input bg-card pr-7 pl-2.5 text-[13px] shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40"
      v-bind="$attrs"
    >
      <template v-for="(r, i) in runs" :key="i">
        <optgroup v-if="r.group" :label="r.group">
          <option v-for="o in r.options" :key="String(o.value)" :value="o.value" :disabled="o.disabled">{{ o.label }}</option>
        </optgroup>
        <template v-else>
          <option v-for="o in r.options" :key="String(o.value)" :value="o.value" :disabled="o.disabled">{{ o.label }}</option>
        </template>
      </template>
    </select>
    <ChevronDown class="pointer-events-none absolute top-1/2 right-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
  </div>
</template>
