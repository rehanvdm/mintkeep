import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createMockApi } from "../api/mock";
import { useAppState } from "../composables/useAppState";
import ProfileEditDialog from "./ProfileEditDialog.vue";

let wrapper: VueWrapper | undefined;
afterEach(() => {
  wrapper?.unmount();
  document.body.innerHTML = "";
});

const settle = async () => {
  await new Promise((r) => setTimeout(r, 20));
  await flushPromises();
};
const el = <T extends HTMLElement = HTMLInputElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`)!;
function type(id: string, value: string) {
  const input = el(id);
  input.value = value;
  input.dispatchEvent(new Event("input"));
}

async function setup() {
  const api = createMockApi();
  const store = useAppState(api);
  await store.refresh();
  const profile = store.state.value!.profiles.find((p) => p.name === "prod-admin")!;
  wrapper = mount(ProfileEditDialog, { props: { store, profile, open: false }, attachTo: document.body });
  await wrapper.setProps({ open: true });
  await settle();
  const meta = () => store.state.value!.profileMeta["prod-admin"]!;
  return { api, store, meta };
}

describe("ProfileEditDialog", () => {
  it("a note changed elsewhere while it is open survives Save", async () => {
    const { api, store, meta } = await setup();
    await api.saveProfileDetails({ profile: "prod-admin", accountName: "Production", group: meta().group ?? null, note: "From the agent", colour: null });
    await store.refresh();
    await settle();
    expect(el("details-note").value).toBe("From the agent");
    expect(el("details-account-name").value).toBe("Production");
    type("set-region", "us-east-2");
    await settle();
    el("edit-save").click();
    // Save is several mock calls in a row, which can outlast settle() on a slow CI runner.
    await vi.waitFor(() => expect(store.state.value!.profiles.find((p) => p.name === "prod-admin")!.region).toBe("us-east-2"));
    expect(meta().note).toBe("From the agent");
  });

  it("a failure after a saved step says what was saved", async () => {
    const { api } = await setup();
    api.saveProfileDetails = async () => ({ ok: false, code: "write_failed", message: "Disk full" });
    type("set-region", "us-east-2");
    type("details-note", "New note");
    await settle();
    el("edit-save").click();
    await vi.waitFor(() => expect(el("edit-error").textContent).toContain("Saved the AWS settings, but not the details: Disk full"));
  });
});
