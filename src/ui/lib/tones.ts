export const TONE = {
  ok: "border-emerald-600/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  wait: "border-amber-600/25 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  no: "border-red-600/25 bg-red-500/10 text-red-700 dark:text-red-300",
};

export const DIFF = {
  removed: "bg-red-500/12 text-red-800 dark:bg-red-500/15 dark:text-red-300",
  added: "bg-emerald-500/12 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300",
  same: "text-muted-foreground",
};
export const diffMark = (change?: "removed" | "added") => (change === "removed" ? "-" : change === "added" ? "+" : " ");
