import { afterEach, describe, expect, it } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createMockApi } from "../api/mock";
import type { MockOptions } from "../api/mockScenario";
import { useAppState } from "../composables/useAppState";
import FirefoxSetupDialog from "./FirefoxSetupDialog.vue";

let wrapper: VueWrapper | undefined;
afterEach(() => {
  wrapper?.unmount();
  document.body.innerHTML = "";
});

async function setup(firefox: MockOptions["firefox"]) {
  const store = useAppState(createMockApi({ firefox }));
  await store.refresh();
  let opens = 0;
  store.firefoxSetup.value = async () => void opens++;
  wrapper = mount(FirefoxSetupDialog, { props: { store }, attachTo: document.body });
  await flushPromises();
  const el = (id: string) => document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
  const click = async (id: string) => {
    el(id)!.click();
    await new Promise((r) => setTimeout(r, 20));
    await flushPromises();
  };
  return { store, el, click, opens: () => opens, choice: () => store.state.value!.settings.consoleBrowser };
}

describe("FirefoxSetupDialog", () => {
  it("Open console waits for a passed check", async () => {
    const { el, click, opens, choice } = await setup("unchecked");
    expect(el("firefox-open-console")!.disabled).toBe(true);
    await click("firefox-check");
    expect(choice()).toBe("firefox");
    expect(el("firefox-plain")).toBeNull();
    await click("firefox-open-console");
    expect(opens()).toBe(1);
    expect(el("firefox-setup-dialog")).toBeNull();
  });

  it("a failed check offers Firefox without containers, which opens the console", async () => {
    const { el, click, opens, choice } = await setup("no-addon");
    expect(el("firefox-plain")).toBeNull();
    await click("firefox-check");
    expect(el("firefox-check-failed")!.textContent).toContain("did not respond");
    expect(el("firefox-open-console")!.disabled).toBe(true);
    await click("firefox-plain");
    expect(choice()).toBe("firefox-plain");
    expect(opens()).toBe(1);
  });

  it("closing it opens nothing and saves nothing", async () => {
    const { store, click, opens, choice } = await setup("missing");
    await click("modal-close");
    expect(store.firefoxSetup.value).toBeUndefined();
    expect(opens()).toBe(0);
    expect(choice()).toBe("ask");
  });
});
