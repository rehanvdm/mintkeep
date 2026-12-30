import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { normaliseConsoleUrl } from "../../../shared/consoleUrl";
import { createMockApi } from "../../api/mock";
import { useAppState } from "../../composables/useAppState";
import CopyBookmarkDialog from "./CopyBookmarkDialog.vue";

let wrapper: VueWrapper | undefined;
afterEach(() => {
  wrapper?.unmount();
  document.body.innerHTML = "";
});

const settle = async () => {
  await new Promise((r) => setTimeout(r, 20));
  await flushPromises();
};
const save = () => document.querySelector<HTMLButtonElement>('[data-testid="copy-bookmark-save"]')!;

describe("CopyBookmarkDialog", () => {
  it("a retry after a failure copies only what is left", async () => {
    const api = createMockApi();
    const store = useAppState(api);
    await store.refresh();
    const real = api.saveBookmark;
    const calls: string[] = [];
    api.saveBookmark = async (req) => {
      calls.push(req.profile!);
      return calls.length === 2 ? { ok: false, code: "write_failed", message: "Disk full" } : real(req);
    };
    const page = normaliseConsoleUrl("https://eu-west-1.console.aws.amazon.com/sqs/v3/home");
    if (!page.ok) throw new Error("not a console link");
    const bookmark = { id: "x", name: "Queues", url: page.url };
    wrapper = mount(CopyBookmarkDialog, { props: { store, bookmark, open: false }, attachTo: document.body });
    await wrapper.setProps({ open: true });
    await settle();
    for (const name of ["prod-admin", "prod-readonly"]) document.querySelector<HTMLElement>(`[data-profile="${name}"] button`)!.click();
    await settle();
    save().click();
    // Each save is several mock calls in a row, which can outlast settle() on a slow CI runner.
    await vi.waitFor(() => expect(save().textContent?.trim()).toBe("Copy to 1"));
    save().click();
    await vi.waitFor(() => expect(wrapper!.emitted("update:open")).toEqual([[false]]));
    expect(calls).toEqual(["prod-admin", "prod-readonly", "prod-readonly"]);
  });
});
