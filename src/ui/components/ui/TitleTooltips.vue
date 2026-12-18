<script setup lang="ts">
// Mounted once, in App.vue. While the pointer is on an element its `title` is "", so the native tooltip stays away. It
// is put back after. `data-tip-fast` shows the tooltip sooner.
import { nextTick, onScopeDispose, ref } from "vue";
import { useEventListener } from "@vueuse/core";
import { tooltipClass } from "@/lib/utils";

const DELAY_MS = 1000;
const FAST_MS = 150;
const GAP = 6;
const EDGE = 8;

const text = ref("");
const at = ref({ left: "0px", top: "0px" });
const tip = ref<HTMLElement>();
let el: HTMLElement | undefined;
let title = "";
let timer: ReturnType<typeof setTimeout> | undefined;

// Vue can change or remove the title while the pointer is on it (a countdown, a lock that opens).
const observer = new MutationObserver(() => {
  const next = el?.getAttribute("title");
  if (!el || next === "") return;
  title = next ?? "";
  if (title) el.title = "";
  if (text.value) void show();
});

async function show() {
  if (!el?.isConnected || !title) return hide();
  // The element already says it in full, e.g. a path that isn't cut off.
  if (el.innerText.trim() === title.trim() && el.scrollWidth <= el.clientWidth) return hide();
  text.value = title;
  await nextTick();
  if (!tip.value || !el) return;
  const r = el.getBoundingClientRect();
  const { offsetWidth: w, offsetHeight: h } = tip.value;
  const above = r.top - GAP - h;
  const left = Math.max(EDGE, Math.min(r.left + r.width / 2 - w / 2, window.innerWidth - w - EDGE));
  at.value = { left: `${left}px`, top: `${above >= EDGE ? above : r.bottom + GAP}px` };
}

function hide() {
  clearTimeout(timer);
  text.value = "";
}

function leave() {
  hide();
  observer.disconnect();
  if (title && el?.getAttribute("title") === "") el.title = title;
  el = undefined;
  title = "";
}

function enter(next: HTMLElement) {
  el = next;
  title = next.title;
  next.title = "";
  observer.observe(next, { attributeFilter: ["title"] });
  timer = setTimeout(() => void show(), "tipFast" in next.dataset ? FAST_MS : DELAY_MS);
}

useEventListener(document, "pointerover", (e: PointerEvent) => {
  const next = (e.target as Element).closest<HTMLElement>("[title]") ?? undefined;
  if (next === el) return;
  leave();
  if (next?.title && !e.buttons) enter(next);
});
// Out of the window.
useEventListener(document, "pointerout", (e: PointerEvent) => {
  if (!e.relatedTarget) leave();
});
useEventListener(window, ["pointerdown", "keydown", "scroll", "blur"], hide, { capture: true });
onScopeDispose(leave);
</script>

<template>
  <Teleport to="body">
    <!-- For the eye only: the element keeps its own name for screen readers. No duration-* class: it also animates left/top. -->
    <div
      v-if="text"
      ref="tip"
      aria-hidden="true"
      :class="[tooltipClass, 'pointer-events-none fixed w-max animate-in whitespace-pre-line wrap-anywhere fade-in-0']"
      :style="at"
      data-testid="tooltip"
    >
      {{ text }}
    </div>
  </Teleport>
</template>
