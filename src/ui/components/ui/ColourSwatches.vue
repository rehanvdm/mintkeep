<script setup lang="ts">
// A radio group: arrow keys move, the label is the colour's name.
import { Check } from "lucide-vue-next";
import { COLOURS, type ColourId } from "../../../shared/colours";

const model = defineModel<ColourId | null>({ default: null });
withDefaults(defineProps<{ label: string; noneLabel?: string }>(), { noneLabel: "No colour" });

const options: { id: ColourId | null; label: string; hex?: string }[] = [{ id: null, label: "" }, ...COLOURS.map((c) => ({ id: c.id, label: c.label, hex: c.hex }))];

function move(e: KeyboardEvent, i: number) {
  const by = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
  if (!by) return;
  e.preventDefault();
  const next = (i + by + options.length) % options.length;
  model.value = options[next]!.id;
  ((e.currentTarget as HTMLElement).parentElement?.children[next] as HTMLElement | undefined)?.focus();
}
</script>

<template>
  <div role="radiogroup" :aria-label="label" class="flex flex-wrap items-center gap-1.5" data-testid="colour-swatches">
    <button
      v-for="(o, i) in options"
      :key="o.id ?? 'none'"
      type="button"
      role="radio"
      :aria-checked="model === o.id"
      :aria-label="o.id ? o.label : noneLabel"
      :title="o.id ? o.label : noneLabel"
      :tabindex="model === o.id ? 0 : -1"
      :class="[
        'flex size-6 items-center justify-center rounded-full outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
        model === o.id ? 'ring-2 ring-foreground/70 ring-offset-2 ring-offset-background' : 'hover:scale-110',
        o.id ? '' : 'border border-dashed border-muted-foreground/60 text-muted-foreground',
      ]"
      :style="o.hex ? { background: o.hex } : undefined"
      :data-colour="o.id ?? 'none'"
      data-testid="colour-swatch"
      @click="model = o.id"
      @keydown="move($event, i)"
    >
      <Check v-if="model === o.id && o.id" class="size-3.5 text-white" />
      <span v-else-if="!o.id" class="block h-px w-3 rotate-45 bg-current" />
    </button>
  </div>
</template>
