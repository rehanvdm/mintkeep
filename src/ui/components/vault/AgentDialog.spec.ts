import { afterEach, describe, expect, it } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createMockApi } from "../../api/mock";
import type { MockOptions } from "../../api/mockScenario";
import { useAppState } from "../../composables/useAppState";
import AgentDialog from "./AgentDialog.vue";

let wrapper: VueWrapper | undefined;
afterEach(() => {
  wrapper?.unmount();
  document.body.innerHTML = "";
});

const POLICY = { Version: "2012-10-17", Statement: [{ Effect: "Allow", Action: "s3:ListBucket", Resource: "*" }] };
const tick = async () => {
  await new Promise((r) => setTimeout(r, 20));
  await flushPromises();
};

/** A real agent prompt from the mock: Claude Code asks for prod-admin with a policy. */
async function setup(opts: MockOptions) {
  const api = createMockApi(opts);
  const store = useAppState(api);
  window.__mkMock!.requestAgentAccess("prod-admin", "reason", "Claude Code", POLICY);
  await tick();
  await store.refresh();
  const prompt = store.state.value!.prompts.find((p) => p.kind === "agent")!;
  wrapper = mount(AgentDialog, { props: { store, prompt }, attachTo: document.body });
  await tick();
}
const enter = (repeat: boolean) => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", repeat, cancelable: true }));
const answered = () => window.__mkMock!.calls.some((c) => c.startsWith("answerAgentPrompt"));

describe("AgentDialog", () => {
  it("doesn't offer Remember without a vault", async () => {
    await setup({ vault: "none" });
    expect(document.querySelector('[data-testid="agent-dialog"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="agent-remember"]')).toBeNull();
  });

  it("ignores a held Enter", async () => {
    await setup({ vault: "unlocked" });
    expect(document.querySelector('[data-testid="agent-remember"]')).not.toBeNull();
    (document.activeElement as HTMLElement | null)?.blur();
    enter(true);
    await tick();
    expect(answered()).toBe(false);
    enter(false);
    await tick();
    expect(answered()).toBe(true);
  });

  it("doesn't let Space press an answer button", async () => {
    await setup({ vault: "unlocked" });
    for (const id of ["agent-deny", "agent-allow-once", "agent-allow-hour"]) {
      for (const type of ["keydown", "keyup"]) {
        const e = new KeyboardEvent(type, { key: " ", bubbles: true, cancelable: true });
        document.querySelector(`[data-testid="${id}"]`)!.dispatchEvent(e);
        expect(e.defaultPrevented).toBe(true);
      }
    }
  });
});
