import { afterEach, describe, expect, it } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createMockApi } from "../../api/mock";
import type { MockToolRun } from "../../api/mockLog";
import { useAppState } from "../../composables/useAppState";
import PromptHost from "./PromptHost.vue";

let wrapper: VueWrapper | undefined;
afterEach(() => {
  wrapper?.unmount();
  document.body.innerHTML = "";
});

const tick = async () => {
  await new Promise((r) => setTimeout(r, 20));
  await flushPromises();
};
const el = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const CHANGE: MockToolRun = { tool: "gh", args: ["pr", "create", "--title", "Add it"], caller: "Claude Code", kind: "change", what: "GraphQL PullRequestCreate" };

async function setup(...runs: MockToolRun[]) {
  const store = useAppState(createMockApi({ vault: "unlocked" }));
  await store.refresh();
  wrapper = mount(PromptHost, { props: { store }, attachTo: document.body });
  for (const r of runs) window.__mkMock!.runTool(r);
  await tick();
  return store;
}
const enter = (repeat = false) => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", repeat, cancelable: true }));
const results = () => window.__mkMock!.toolResults;

describe("ToolDialog", () => {
  it("shows who asks, the request, the command and the folder", async () => {
    await setup(CHANGE);
    expect(el("tool-dialog")!.textContent).toContain("Allow Claude Code to make this change in GitHub?");
    expect(el("tool-what")!.textContent).toBe("GraphQL PullRequestCreate");
    expect(el("tool-command")!.textContent).toBe("gh-mk pr create --title 'Add it'");
    expect(el("tool-folder")!.textContent).toBe("in ~/code/demo");
    expect(el("tool-git-note")).toBeNull();
  });

  it("Enter allows this command only; a held Enter does nothing", async () => {
    await setup(CHANGE);
    (document.activeElement as HTMLElement | null)?.blur();
    enter(true);
    await tick();
    expect(results()).toEqual([]);
    enter();
    await tick();
    expect(results()).toEqual(["done"]);
    expect(window.__mkMock!.calls).toContain("answerToolPrompt:once");
    window.__mkMock!.runTool(CHANGE);
    await tick();
    expect(el("tool-dialog")).not.toBeNull();
  });

  it("an hour covers the next command of this agent, and not one of another agent", async () => {
    const store = await setup(CHANGE);
    el("tool-allow-hour")!.click();
    await tick();
    window.__mkMock!.runTool(CHANGE);
    await tick();
    expect(results()).toEqual(["done", "done"]);
    expect(store.state.value!.tools.grants).toMatchObject([{ service: "github", caller: "Claude Code" }]);
    window.__mkMock!.runTool({ ...CHANGE, caller: "Codex" });
    await tick();
    expect(el("tool-dialog")!.textContent).toContain("Allow Codex to");
  });

  it("Deny refuses, and Space presses no button", async () => {
    await setup(CHANGE);
    for (const id of ["tool-deny", "tool-allow-once", "tool-allow-hour"]) {
      const e = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
      el(id)!.dispatchEvent(e);
      expect(e.defaultPrevented).toBe(true);
    }
    el("tool-deny")!.click();
    await tick();
    expect(results()).toEqual(["Denied in MintKeep."]);
  });

  it("git before the start: says what a yes gives", async () => {
    const store = await setup();
    await store.changeAgentSecurity({ kind: "tool", service: "github", caller: "agents", rule: "ask" });
    window.__mkMock!.runTool({ tool: "git", args: ["push"], caller: "Claude Code" });
    await tick();
    expect(el("tool-dialog")!.textContent).toContain("run this with your GitHub login");
    expect(el("tool-git-note")).not.toBeNull();
  });
});
