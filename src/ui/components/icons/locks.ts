// Open, the shackle swings to the side, so the two states differ without colour at 16px. Lucide's own pair differs by a
// few pixels.
import { createLucideIcon } from "lucide-vue-next";

export const LockClosed = createLucideIcon("lock-closed", [
  ["circle", { cx: "12", cy: "16", r: "1", key: "hole" }],
  ["rect", { x: "5", y: "11", width: "14", height: "10", rx: "2", key: "body" }],
  ["path", { d: "M8 11V7a4 4 0 0 1 8 0v4", key: "shackle" }],
]);

export const LockOpen = createLucideIcon("lock-open", [
  ["circle", { cx: "9", cy: "16", r: "1", key: "hole" }],
  ["rect", { x: "2", y: "11", width: "14", height: "10", rx: "2", key: "body" }],
  ["path", { d: "M13 11V7a4 4 0 0 1 8 0v4", key: "shackle" }],
]);
