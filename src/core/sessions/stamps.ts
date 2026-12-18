// "Did a lock or a forget happen while this work ran?": if so, its result isn't kept. Pure, browser-safe.

export function createStamps() {
  const counts = new Map<string, number>();
  let all = 0;
  const at = (key: string) => `${all}.${counts.get(key) ?? 0}`;
  return {
    watch(key: string): () => boolean {
      const started = at(key);
      return () => at(key) === started;
    },
    bump: (key: string) => void counts.set(key, (counts.get(key) ?? 0) + 1),
    bumpAll: () => void all++,
  };
}
