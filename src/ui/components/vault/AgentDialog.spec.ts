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
async function setup(opts: MockOptions, policy: object = POLICY) {
  const api = createMockApi(opts);
  const store = useAppState(api);
  window.__mkMock!.requestAgentAccess("prod-admin", "reason", "Claude Code", policy);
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

  it("shows the policy with whole action names and ARNs, and wildcards marked", async () => {
    const arn = "arn:aws:ssm:*:111111111111:session/a*";
    await setup({ vault: "none" }, { Version: "2012-10-17", Statement: [{ Effect: "Allow", Action: ["ssm:StartSession", "kms:Decrypt"], Resource: [arn, "*"] }] });
    const all = (id: string) => [...document.querySelectorAll(`[data-testid="${id}"]`)];
    expect(all("agent-policy-action").map((e) => e.textContent)).toEqual(["ssm:StartSession", "kms:Decrypt"]);
    expect(all("agent-policy-resource").map((e) => e.textContent)).toEqual([arn, "any resource"]);
    expect([...all("agent-policy-resource")[0]!.querySelectorAll('[class*="amber"]')].map((e) => e.textContent)).toEqual(["*", "*"]);
  });

  it("marks the verb of an allowed action that can change something, not of a denied one", async () => {
    const Resource = "arn:aws:s3:::logs/a";
    await setup(
      { vault: "none" },
      { Version: "2012-10-17", Statement: [{ Effect: "Allow", Action: ["s3:GetObject", "s3:DeleteObject"], Resource }, { Effect: "Deny", Action: "s3:PutObject", Resource }] },
    );
    const text = (id: string) => [...document.querySelectorAll(`[data-testid="${id}"]`)].map((e) => e.textContent);
    expect(text("agent-policy-action")).toEqual(["s3:GetObject", "s3:DeleteObject", "s3:PutObject"]);
    expect(text("agent-policy-verb")).toEqual(["Delete"]);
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

  it("gives the other answers from the menu; not on Space or a held Enter", async () => {
    await setup({ vault: "unlocked" });
    const get = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    expect(get("agent-allow-once")).toBeNull();
    get("agent-allow-more")!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    await tick();
    enter(false);
    await tick();
    for (const init of [{ key: " " }, { key: "Enter", repeat: true }]) {
      get("agent-allow-once")!.dispatchEvent(new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true }));
      await tick();
      expect(answered()).toBe(false);
    }
    get("agent-allow-once")!.click();
    await tick();
    expect(window.__mkMock!.calls).toContain("answerAgentPrompt:once");
  });

  it("doesn't let Space press an answer button", async () => {
    await setup({ vault: "unlocked" });
    for (const id of ["agent-deny", "agent-allow-hour"]) {
      for (const type of ["keydown", "keyup"]) {
        const e = new KeyboardEvent(type, { key: " ", bubbles: true, cancelable: true });
        document.querySelector(`[data-testid="${id}"]`)!.dispatchEvent(e);
        expect(e.defaultPrevented).toBe(true);
      }
    }
  });
});
