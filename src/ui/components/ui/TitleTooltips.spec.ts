import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import TitleTooltips from "./TitleTooltips.vue";

let w: VueWrapper;
const $ = (s: string) => document.querySelector<HTMLElement>(s);
const shown = () => $('[data-testid="tooltip"]')?.textContent?.trim();
const over = (s: string) => $(s)!.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
async function wait(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
  await nextTick();
}

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = `<button id="a" title="Lock it" data-tip-fast><i id="icon"></i></button><button id="b" title="Settings"></button><p id="same" title="Full text">Full text</p><p id="none">x</p>`;
  w = mount(TitleTooltips, { attachTo: document.body });
});
afterEach(() => {
  w.unmount();
  vi.useRealTimers();
});

describe("TitleTooltips", () => {
  it("shows after the delay, without the native tooltip, and puts the title back", async () => {
    over("#icon");
    expect($("#a")!.title).toBe("");
    await wait(140);
    expect(shown()).toBeUndefined();
    await wait(20);
    expect(shown()).toBe("Lock it");
    over("#b");
    expect($("#a")!.title).toBe("Lock it");
    await wait(990);
    expect(shown()).toBeUndefined();
    await wait(20);
    expect(shown()).toBe("Settings");
    over("#none");
    await wait(1100);
    expect(shown()).toBeUndefined();
    expect($("#b")!.title).toBe("Settings");
  });

  it("follows a title that changes or goes while the pointer is on it", async () => {
    over("#a");
    await wait(310);
    $("#a")!.title = "Unlock it";
    await wait(1);
    expect(shown()).toBe("Unlock it");
    expect($("#a")!.title).toBe("");
    $("#a")!.removeAttribute("title");
    await wait(1);
    expect(shown()).toBeUndefined();
    over("#none");
    expect($("#a")!.hasAttribute("title")).toBe(false);
  });

  it("a click hides it; text that is already there in full shows none", async () => {
    over("#a");
    await wait(310);
    $("#a")!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    await wait(1000);
    expect(shown()).toBeUndefined();
    over("#same");
    await wait(1100);
    expect(shown()).toBeUndefined();
  });
});
