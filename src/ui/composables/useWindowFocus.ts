// WKWebView doesn't fire `focus` when the app is re-activated, so the shell also sends a native event
// (ChangeEvent.focused). Both can arrive for one switch, so calls close together count once.
import { onScopeDispose } from "vue";
import { useEventListener } from "@vueuse/core";
import type { Api } from "../../shared/api";

const SAME_SWITCH_MS = 300;

export function useWindowFocus(api: Pick<Api, "onChange">, fn: () => void) {
  let last = -Infinity;
  const fire = () => {
    const now = Date.now();
    if (now - last < SAME_SWITCH_MS) return;
    last = now;
    fn();
  };
  useEventListener(window, "focus", fire);
  const off = api.onChange((e) => {
    if (e.focused) fire();
  });
  onScopeDispose(off);
}
