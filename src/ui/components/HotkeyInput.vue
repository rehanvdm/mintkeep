<script setup lang="ts">
// Emits the accelerator. The parent saves it.
import { computed, ref } from "vue";
import { acceleratorFromKey, hotkeyKeys, isHotkey } from "../../shared/settings";
import { cn, isMac } from "@/lib/utils";
import Kbd from "./ui/Kbd.vue";

const props = defineProps<{ modelValue: string | null; disabled?: boolean }>();
const emit = defineEmits<{ "update:modelValue": [accelerator: string] }>();

const recording = ref(false);
const button = ref<HTMLButtonElement>();
const hint = ref<string>();
const keys = computed(() => (props.modelValue ? hotkeyKeys(props.modelValue, isMac) : []));

function start() {
  // WebKit (macOS) doesn't focus a clicked button, and only the focused button gets the keys.
  button.value?.focus();
  recording.value = true;
  hint.value = undefined;
}

function stop() {
  recording.value = false;
  hint.value = undefined;
}

function onKey(e: KeyboardEvent) {
  if (!recording.value) {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      start();
    }
    return;
  }
  e.preventDefault();
  e.stopPropagation();
  if (e.key === "Escape") return stop();
  const accelerator = acceleratorFromKey(e, isMac);
  if (!accelerator) return;
  if (!isHotkey(accelerator)) {
    hint.value = `Add ${isMac ? "⌘, ⌃ or ⌥" : "Ctrl or Alt"} to the key.`;
    return;
  }
  stop();
  emit("update:modelValue", accelerator);
}
</script>

<template>
  <div>
    <button
      ref="button"
      type="button"
      :disabled="disabled"
      :class="
        cn(
          'flex h-8 min-w-40 items-center gap-1 rounded-md border border-input bg-card px-2.5 text-[13px] shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40 disabled:opacity-60',
          recording && 'border-brand ring-[3px] ring-brand/15',
        )
      "
      :aria-label="recording ? 'Press the new shortcut' : 'Change the shortcut'"
      data-testid="hotkey-input"
      @click="recording ? stop() : start()"
      @keydown="onKey"
      @blur="stop"
    >
      <span v-if="recording" class="text-muted-foreground">Press a shortcut…</span>
      <template v-else-if="keys.length">
        <Kbd v-for="k in keys" :key="k" class="text-foreground">{{ k }}</Kbd>
      </template>
      <span v-else class="text-muted-foreground">Off</span>
    </button>
    <p v-if="hint" class="mt-1 text-xs text-destructive" data-testid="hotkey-hint">{{ hint }}</p>
  </div>
</template>
