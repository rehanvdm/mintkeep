import { afterEach, describe, expect, it } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createMockApi } from "../../api/mock";
import { useAppState } from "../../composables/useAppState";
import MfaDialog from "./MfaDialog.vue";

let wrapper: VueWrapper | undefined;
afterEach(() => {
  wrapper?.unmount();
  document.body.innerHTML = "";
});

/** A real prompt from the mock's broker. */
async function setup() {
  const api = createMockApi({ vault: "unlocked" });
  const store = useAppState(api);
  window.__mkMock!.requestCredentials("dev-user");
  await flushPromises();
  await store.refresh();
  const prompt = store.state.value!.prompts[0]!;
  wrapper = mount(MfaDialog, { props: { store, prompt }, attachTo: document.body });
  await flushPromises();
  const input = () => document.querySelector<HTMLInputElement>('[data-testid="mfa-code"]')!;
  const type = async (text: string) => {
    input().value = text;
    input().dispatchEvent(new Event("input"));
    await flushPromises();
  };
  return { store, prompt, input, type };
}

describe("MfaDialog", () => {
  it("keeps digits only and submits on the sixth", async () => {
    const { input, type, store } = await setup();
    await type("12a 3");
    expect(input().value).toBe("123");
    expect(window.__mkMock!.calls).not.toContain("answerMfa");
    await type("1234567");
    expect(input().value).toBe("123456");
    await new Promise((r) => setTimeout(r, 20));
    await flushPromises();
    expect(window.__mkMock!.calls).toContain("answerMfa");
    await store.refresh();
    expect(store.state.value!.prompts).toEqual([]);
    expect(window.__mkMock!.cliResults).toEqual(["ok"]);
  });

  it("shows the error, clears the code and stays open on a wrong code", async () => {
    const { input, type, store } = await setup();
    await type("999999");
    await new Promise((r) => setTimeout(r, 20));
    await flushPromises();
    expect(document.querySelector('[data-testid="mfa-error"]')?.textContent).toContain("wrong or has expired");
    expect(input().value).toBe("");
    await store.refresh();
    expect(store.state.value!.prompts).toHaveLength(1);
  });
});
