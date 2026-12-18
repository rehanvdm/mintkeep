<script setup lang="ts">
import { CircleAlert, Info, X } from "lucide-vue-next";
import { dismissToast, toasts } from "../composables/toasts";
import Button from "./ui/Button.vue";
</script>

<template>
  <div class="pointer-events-none fixed right-4 bottom-12 z-[60] flex w-[360px] flex-col gap-2" aria-live="polite" data-toaster>
    <TransitionGroup
      enter-from-class="opacity-0 translate-y-2"
      enter-active-class="transition duration-200"
      leave-to-class="opacity-0"
      leave-active-class="transition duration-150"
    >
      <div
        v-for="t in toasts"
        :key="t.id"
        class="pointer-events-auto flex items-start gap-2.5 rounded-lg border bg-popover p-3 text-[13px] text-popover-foreground shadow-lg"
        :data-testid="`toast-${t.kind}`"
        role="status"
      >
        <CircleAlert v-if="t.kind === 'error'" class="mt-px size-4 shrink-0 text-destructive" />
        <Info v-else class="mt-px size-4 shrink-0 text-muted-foreground" />
        <div class="min-w-0 flex-1">
          <p class="font-medium">{{ t.title }}</p>
          <p v-if="t.description" class="selectable mt-0.5 text-muted-foreground">{{ t.description }}</p>
          <Button
            v-if="t.action"
            class="mt-2"
            variant="outline"
            size="sm"
            data-testid="toast-action"
            @click="(dismissToast(t.id), t.action.run())"
          >
            {{ t.action.label }}
          </Button>
        </div>
        <button class="rounded p-0.5 text-muted-foreground hover:text-foreground" aria-label="Dismiss" @click="dismissToast(t.id)">
          <X class="size-3.5" />
        </button>
      </div>
    </TransitionGroup>
  </div>
</template>
