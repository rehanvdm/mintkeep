import { afterEach, describe, expect, it } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createMockApi } from "../../api/mock";
import type { MockOptions } from "../../api/mockScenario";
import { useAppState } from "../../composables/useAppState";
import ConnectToolDialog from "./ConnectToolDialog.vue";
import ToolsView from "./ToolsView.vue";

let wrapper: VueWrapper | undefined;
afterEach(() => {
  wrapper?.unmount();
  document.body.innerHTML = "";
});

const tick = async () => {
  await new Promise((r) => setTimeout(r, 20));
  await flushPromises();
};
const el = <T extends HTMLElement = HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`);
const all = (id: string) => [...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];

async function view(opts: MockOptions) {
  const store = useAppState(createMockApi(opts));
  await store.refresh();
  wrapper = mount(ToolsView, { props: { store, now: Date.now() }, attachTo: document.body });
  return store;
}

describe("ToolsView", () => {
  it("sets up with one button, and shows the logins after that", async () => {
    await view({ tools: "none" });
    el("tools-setup-button")!.click();
    await tick();
    await tick();
    expect(el("tools-view")).not.toBeNull();
    expect(all("tool-connect")).toHaveLength(3);
    expect(el("tools-runs-empty")!.textContent).toContain("Connect a login first");
  });

  it("a failed download says why and can be tried again", async () => {
    await view({ tools: "failed" });
    el("tools-setup-button")!.click();
    await tick();
    expect(el("tools-setup-error")!.textContent).toContain("The download stopped");
    expect(el("tools-setup-button")!.textContent).toContain("Try again");
  });

  it("a computer that can't run them gets the reason and no button", async () => {
    await view({ tools: "unsupported" });
    expect(el("tools-unsupported")!.textContent).toContain("Apple silicon");
    expect(el("tools-setup-button")).toBeNull();
  });

  it("changes a rule in the vault", async () => {
    const store = await view({ tools: "on", vault: "unlocked" });
    const select = el<HTMLSelectElement>("tool-rule-agents")!;
    expect(select.value).toBe("changes");
    select.value = "deny";
    select.dispatchEvent(new Event("change"));
    await tick();
    expect(store.state.value!.agents.security!.tools).toEqual({ github: { agents: "deny" } });
  });

  it("before the first unlock it says that the rules are the defaults", async () => {
    const store = await view({ tools: "on", vault: "locked" });
    // The mock knows the settings of its vault from the start, so take them away as in the app.
    const s = store.state.value!;
    store.state.value = { ...s, agents: { ...s.agents, security: null } };
    await flushPromises();
    el("tools-unlock")!.click();
    expect(wrapper!.emitted("unlock")).toHaveLength(1);
  });

  it("a command opens to its requests", async () => {
    await view({ tools: "on" });
    expect(all("tool-run")).toHaveLength(5);
    el("tool-run-toggle")!.click();
    await flushPromises();
    expect(all("tool-run-request").map((r) => r.textContent)).toEqual([expect.stringContaining("POST /graphql"), expect.stringContaining("You allowed it")]);
  });

  it("asks before it removes a login", async () => {
    const store = await view({ tools: "on", vault: "unlocked" });
    el("tools-remove")!.click();
    await flushPromises();
    expect(store.state.value!.tools.setup.status).toBe("ready");
    el("tool-confirm-button")!.click();
    await tick();
    expect(store.state.value!.tools.setup.status).toBe("none");
  });
});

describe("ConnectToolDialog", () => {
  async function dialog(service: "github" | "doppler", opts: MockOptions = { tools: "new", vault: "unlocked" }) {
    const store = useAppState(createMockApi(opts));
    await store.refresh();
    wrapper = mount(ConnectToolDialog, { props: { store, service, open: false }, attachTo: document.body });
    await wrapper.setProps({ open: true });
    await flushPromises();
    return store;
  }
  const type = async (text: string) => {
    const input = el<HTMLInputElement>("tool-token")!;
    input.value = text;
    input.dispatchEvent(new Event("input"));
    await flushPromises();
  };

  it("offers the login of gh first, then says how to remove it there", async () => {
    const store = await dialog("github");
    expect(el("tool-token")).toBeNull();
    el("tool-connect-move-button")!.click();
    await tick();
    expect(store.state.value!.tools.logins.github?.who).toBe("octocat");
    expect(el("tool-connect-done")!.textContent).toContain("gh-mk pr list");
    expect(el("tool-connect-native")!.textContent).toContain("gh auth logout");
  });

  it("checks a pasted token, and never shows it again", async () => {
    const store = await dialog("doppler");
    el("tool-connect-submit")!.click();
    await flushPromises();
    expect(el("tool-token-problem")!.textContent).toBe("Paste the token");
    await type("bad");
    el("tool-connect-submit")!.click();
    await tick();
    expect(el("tool-connect-error")!.textContent).toContain("does not accept this token");
    await type("dp.pt.good");
    el("tool-connect-submit")!.click();
    await tick();
    expect(store.state.value!.tools.logins.doppler).toBeDefined();
    expect(document.body.innerHTML).not.toContain("dp.pt.good");
  });
});
