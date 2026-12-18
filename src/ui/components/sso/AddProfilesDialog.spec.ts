import { afterEach, describe, expect, it } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createMockApi } from "../../api/mock";
import { useAppState } from "../../composables/useAppState";
import AddProfilesDialog from "./AddProfilesDialog.vue";

let wrapper: VueWrapper | undefined;
afterEach(() => {
  wrapper?.unmount();
  document.body.innerHTML = "";
});

const tick = async () => {
  await new Promise((r) => setTimeout(r, 30));
  await flushPromises();
};
const el = (selector: string) => document.querySelector<HTMLElement>(selector)!;
const click = async (selector: string) => {
  el(selector).click();
  await tick();
};

describe("AddProfilesDialog", () => {
  it("drops the ticked roles when you go back and pick another session", async () => {
    const api = createMockApi({ vault: "none" });
    const store = useAppState(api);
    await store.refresh();
    await store.saveSsoSession({ name: "beta", startUrl: "https://beta.awsapps.com/start", region: "eu-west-1", create: true });
    wrapper = mount(AddProfilesDialog, { props: { store, open: false }, attachTo: document.body });
    await wrapper.setProps({ open: true });
    await tick();

    await click('[data-testid="method-sso"]');
    await click('[data-session="acme"]');
    await click('[data-testid="session-continue"]');
    await click('[data-testid="role-checkbox"]:not([disabled])');
    expect(el('[data-testid="create-profiles"]').textContent).toContain("Create 1 profile");

    await click('[data-testid="add-back"]');
    await click('[data-session="beta"]');
    await click('[data-testid="session-continue"]');
    await click('[data-testid="sign-in-start"]');
    expect(el('[data-testid="create-profiles"]').textContent).toContain("Create profiles");
  });
});
