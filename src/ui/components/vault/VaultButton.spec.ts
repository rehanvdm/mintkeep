import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import type { VaultState } from "../../../shared/types";
import VaultButton from "./VaultButton.vue";

const NOW = Date.parse("2026-12-16T10:00:00Z");
async function click(vault: Partial<VaultState>, settingsKnown = true) {
  const w = mount(VaultButton, { props: { vault: { status: "locked", keyNeeded: false, autoLockMinutes: 60, sessions: [], ...vault }, settingsKnown, now: NOW } });
  await w.trigger("click");
  return { title: w.attributes("title"), emitted: Object.keys(w.emitted()).filter((e) => e !== "click") };
}

describe("VaultButton", () => {
  it("locked: unlocks", async () => {
    expect(await click({})).toEqual({ title: "Vault locked. Click to unlock.", emitted: ["unlock"] });
  });

  it("unlocked: says when it locks, locks", async () => {
    expect(await click({ status: "unlocked", locksAt: "2026-12-16T10:12:00Z" })).toEqual({ title: "Vault unlocked, locks in 12m. Click to lock.", emitted: ["lock"] });
    expect(await click({ status: "unlocked", autoLockMinutes: null })).toEqual({ title: "Vault unlocked. Click to lock.", emitted: ["lock"] });
  });

  it("locks after each use: opens the settings, but unlocks while the setting isn't known yet", async () => {
    expect((await click({ autoLockMinutes: 0 })).emitted).toEqual(["settings"]);
    expect((await click({ autoLockMinutes: 0 }, false)).emitted).toEqual(["unlock"]);
  });
});
