import { reactive } from "vue";

export interface Toast {
  id: number;
  kind: "error" | "info";
  title: string;
  description?: string;
  /** Clicking it also dismisses the toast. */
  action?: { label: string; run: () => void };
}

let nextId = 1;
export const toasts = reactive<Toast[]>([]);

export function dismissToast(id: number) {
  const i = toasts.findIndex((t) => t.id === id);
  if (i >= 0) toasts.splice(i, 1);
}

export function showToast(t: Omit<Toast, "id">, ms = t.kind === "error" ? 10_000 : 4_000): number {
  const id = nextId++;
  toasts.push({ ...t, id });
  if (toasts.length > 4) toasts.shift();
  setTimeout(() => dismissToast(id), ms);
  return id;
}
