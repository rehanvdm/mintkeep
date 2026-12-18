import { describe, expect, test } from "bun:test";
import { trayMenu } from "./trayMenu";

const visit = (n: number) => ({ profile: `p${n}`, url: `https://console.aws.amazon.com/s3/home?n=${n}`, label: `Page ${n}`, at: "2026-11-11T10:00:00Z" });
const base = { recents: [], vault: { status: "none" as const, keyNeeded: false, autoLockMinutes: null, sessions: [] }, update: { status: "idle" as const, currentVersion: "0.1.0" } };
const labels = (items: ReturnType<typeof trayMenu>) => items.map((i) => (i.type === "divider" ? "—" : i.label));

describe("trayMenu", () => {
  test("no vault, no recents: open, palette, quit", () => {
    expect(labels(trayMenu(base))).toEqual(["Open MintKeep", "Command palette…", "—", "Quit MintKeep"]);
  });

  test("recent pages (newest five), vault lock / unlock, a ready update", () => {
    const items = trayMenu({
      ...base,
      recents: [1, 2, 3, 4, 5, 6].map(visit),
      vault: { ...base.vault, status: "unlocked" },
      update: { status: "ready", currentVersion: "0.1.0", version: "0.2.0" },
    });
    expect(labels(items)).toEqual([
      "Open MintKeep",
      "Command palette…",
      "—",
      "Recent",
      "Page 1 · p1",
      "Page 2 · p2",
      "Page 3 · p3",
      "Page 4 · p4",
      "Page 5 · p5",
      "—",
      "Lock vault",
      "—",
      "Restart to update to 0.2.0",
      "Quit MintKeep",
    ]);
    expect(items[3]).toMatchObject({ enabled: false });
    expect(items[4]).toMatchObject({ action: "recent", data: visit(1) });
    expect(labels(trayMenu({ ...base, vault: { ...base.vault, status: "locked" } }))).toContain("Unlock vault…");
  });
});
