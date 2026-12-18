// Offers each link once, unless it's saved already. ⌘V outside a text field adds the pasted link.
import { computed, onMounted, ref, type Ref } from "vue";
import { useEventListener } from "@vueuse/core";
import type { Api } from "../../shared/api";
import type { Bookmark } from "../../shared/types";
import { consoleLinkFromText } from "../../shared/consoleUrl";
import type { AppStore } from "./useAppState";
import { useWindowFocus } from "./useWindowFocus";

export function useConsoleLinkOffer(api: Pick<Api, "onChange">, store: AppStore, bookmarks: Ref<Bookmark[]>, onPaste: (url: string) => void) {
  const clipboardUrl = ref<string>();
  const dismissed = new Set<string>();

  const offer = computed(() => {
    const url = clipboardUrl.value;
    return url && !bookmarks.value.some((b) => b.url === url) ? url : undefined;
  });

  /** The backend only ever sends a console link, never other clipboard text. */
  async function check() {
    const url = await store.clipboardLink();
    clipboardUrl.value = url && !dismissed.has(url) ? url : undefined;
  }

  function dismiss() {
    if (clipboardUrl.value) dismissed.add(clipboardUrl.value);
    clipboardUrl.value = undefined;
  }

  onMounted(() => void check());
  useWindowFocus(api, () => void check());
  useEventListener(window, "paste", (e: ClipboardEvent) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest("input, textarea, [contenteditable]") || document.querySelector('[role="dialog"]')) return;
    const url = consoleLinkFromText(e.clipboardData?.getData("text/plain"));
    if (!url) return;
    e.preventDefault();
    onPaste(url);
  });

  return { offer, dismiss };
}
