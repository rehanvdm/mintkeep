import { onScopeDispose, ref } from "vue";

const now = ref(Date.now());
let users = 0;
let timer: ReturnType<typeof setInterval> | undefined;

/** Ticks every 15 seconds while something uses it. */
export function useNow() {
  if (users++ === 0) timer = setInterval(() => (now.value = Date.now()), 15_000);
  now.value = Date.now();
  onScopeDispose(() => {
    if (--users === 0) clearInterval(timer);
  });
  return now;
}
