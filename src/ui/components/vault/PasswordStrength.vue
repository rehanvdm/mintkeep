<script setup lang="ts">
import { computed } from "vue";
import { CHARACTER_TYPES, passwordStrength } from "../../../shared/vault";

const props = defineProps<{ password: string }>();
const s = computed(() => passwordStrength(props.password));
const length = computed(() => [...props.password].length);
// Each level fills one third of the bar: weak 0–40 bits, fair 40–65, strong 65–100.
const fill = computed(() => {
  const b = Math.min(s.value.bits, 100);
  const [from, to, third] = b < 40 ? [0, 40, 0] : b < 65 ? [40, 65, 1] : [65, 100, 2];
  return `${((third + (b - from) / (to - from)) / 3) * 100}%`;
});
const tone = computed(
  () =>
    ({
      weak: { bar: "bg-amber-500", text: "text-amber-700 dark:text-amber-400" },
      fair: { bar: "bg-sky-500", text: "text-sky-700 dark:text-sky-400" },
      strong: { bar: "bg-emerald-500", text: "text-emerald-700 dark:text-emerald-400" },
    })[s.value.level],
);
</script>

<template>
  <div class="mt-2 space-y-1.5" data-testid="password-strength" :data-level="password ? s.level : undefined">
    <div class="h-1 overflow-hidden rounded-full bg-muted" aria-hidden="true">
      <div :class="['h-full rounded-full transition-[width] duration-200', tone.bar]" :style="{ width: password ? fill : '0%' }" />
    </div>
    <div class="flex items-center gap-2 text-xs">
      <span :class="['min-w-0 flex-1 truncate font-medium', tone.text]" data-testid="password-strength-label">{{ password ? s.label : "" }}</span>
      <span class="tabular-nums text-muted-foreground">{{ length }} {{ length === 1 ? "character" : "characters" }}</span>
      <span class="flex gap-1" title="Character types used. Words and patterns are easier to guess.">
        <span
          v-for="(t, i) in CHARACTER_TYPES"
          :key="t.label"
          :class="['rounded px-1 font-mono text-[10px] leading-4', s.types[i] ? 'bg-foreground/10 text-foreground' : 'text-muted-foreground/50']"
          >{{ t.label }}</span
        >
      </span>
    </div>
    <p class="sr-only" aria-live="polite">{{ password ? `${s.label}, ${length} characters` : "" }}</p>
  </div>
</template>
