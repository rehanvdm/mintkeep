<script setup lang="ts">
import type { HTMLAttributes } from "vue";
import { DialogClose, DialogContent, DialogDescription, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from "reka-ui";
import { X } from "lucide-vue-next";
import { cn } from "@/lib/utils";

defineOptions({ inheritAttrs: false });
const open = defineModel<boolean>("open", { default: false });
const props = defineProps<{ title: string; description?: string; class?: HTMLAttributes["class"]; persistent?: boolean }>();

/** Clicking a toast isn't "outside": keep the dialog open. `persistent` keeps it open for any outside click. */
function keepOpen(e: Event) {
  if (props.persistent || (e.target as Element | null)?.closest?.("[data-toaster]")) e.preventDefault();
}
</script>

<template>
  <DialogRoot v-model:open="open">
    <DialogPortal>
      <DialogOverlay
        class="fixed inset-0 z-40 bg-black/25 data-[state=open]:animate-in data-[state=open]:fade-in-0 dark:bg-black/50"
      />
      <DialogContent
        :class="
          cn(
            'fixed inset-0 z-50 m-auto flex h-fit max-h-[calc(100vh-48px)] w-[min(560px,calc(100vw-32px))] flex-col overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-2xl outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[0.98]',
            props.class,
          )
        "
        v-bind="$attrs"
        @interact-outside="keepOpen"
      >
        <header class="flex shrink-0 items-start gap-3 border-b px-5 pt-4 pb-3.5">
          <div class="min-w-0 flex-1">
            <DialogTitle class="text-[15px] font-semibold tracking-tight">{{ title }}</DialogTitle>
            <DialogDescription :class="description ? 'mt-0.5 text-[13px] text-muted-foreground' : 'sr-only'">
              {{ description ?? title }}
            </DialogDescription>
            <slot name="subtitle" />
          </div>
          <DialogClose
            class="-mr-1.5 rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
            aria-label="Close"
            data-testid="modal-close"
          >
            <X class="size-4" />
          </DialogClose>
        </header>
        <!-- flex-auto: the 0% basis of flex-1 collapses the body in the Linux webview (WebKitGTK). -->
        <div class="min-h-0 flex-auto overflow-y-auto px-5 py-4">
          <slot />
        </div>
        <footer v-if="$slots.footer" class="flex shrink-0 items-center gap-2 border-t bg-card/50 px-5 py-3">
          <slot name="footer" />
        </footer>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
