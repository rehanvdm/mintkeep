import { reactive } from "vue";

export function useToggleSet() {
  const ids = reactive(new Set<string>());
  return {
    isOpen: (id: string) => ids.has(id),
    open: (id: string) => void ids.add(id),
    toggle: (id: string) => void (ids.delete(id) || ids.add(id)),
  };
}
