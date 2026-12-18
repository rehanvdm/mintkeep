import { afterEach, describe, expect, it } from "vitest";
import { mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import configText from "../../../tests/fixtures/aws-config?raw";
import credentialsText from "../../../tests/fixtures/aws-credentials?raw";
import { parseProfiles } from "../../core/awsConfig/profiles";
import metaText from "../../../tests/fixtures/meta.json?raw";
import { parseMeta } from "../../core/meta";
import type { Bookmark, RecentVisit } from "../../shared/types";
import CommandPalette from "./CommandPalette.vue";

const { profiles } = parseProfiles(configText, credentialsText);
const { bookmarks: fixtureBookmarks } = parseMeta(metaText);
let wrapper: VueWrapper | undefined;

afterEach(() => {
  wrapper?.unmount();
  document.body.innerHTML = "";
});

async function openPalette(opts: { bookmarks?: Bookmark[]; recents?: RecentVisit[] } = {}) {
  wrapper = mount(CommandPalette, { props: { profiles, bookmarks: [], recents: [], ...opts, open: false }, attachTo: document.body });
  await wrapper.setProps({ open: true });
  await nextTick();
  await nextTick();
  const input = document.querySelector<HTMLInputElement>('[data-testid="palette-input"]')!;
  return { input, items: () => [...document.querySelectorAll<HTMLElement>('[data-testid="palette-item"]')] };
}

async function type(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event("input"));
  await nextTick();
}

function key(input: HTMLInputElement, k: string) {
  input.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
  return nextTick();
}

describe("CommandPalette", () => {
  it("lists only profiles that can open the console", async () => {
    const { items } = await openPalette();
    const names = items().map((el) => el.querySelector(".font-medium")?.textContent);
    // Vault profiles can (dev-user, dev-admin); access keys in the plain credentials file can't (personal, old-keys).
    expect(names).toEqual(["ci-deployer", "dev-admin", "dev-user", "expired-sso", "gov-audit", "legacy-sso", "prod-admin", "prod-readonly", "staging-dev", "tooling"]);
  });

  it("filters, wraps arrow navigation, and emits on Enter", async () => {
    const { input, items } = await openPalette();
    await type(input, "prod");
    expect(items()).toHaveLength(2);
    expect(items()[0]!.getAttribute("data-active")).toBe("true");

    await key(input, "ArrowUp");
    expect(items()[1]!.getAttribute("data-active")).toBe("true");
    // Focus stays in the input: screen readers read the selected result through it.
    expect(input.getAttribute("aria-activedescendant")).toBe(items()[1]!.id);
    await key(input, "Enter");

    expect(wrapper!.emitted("openConsole")).toEqual([["prod-readonly"]]);
    expect(wrapper!.emitted("update:open")).toEqual([[false]]);
  });

  it("resets the selection when the query changes and shows an empty state", async () => {
    const { input, items } = await openPalette();
    await key(input, "ArrowDown");
    expect(items()[1]!.getAttribute("data-active")).toBe("true");
    await type(input, "s");
    expect(items()[0]!.getAttribute("data-active")).toBe("true");
    await type(input, "zzz");
    expect(document.querySelector('[data-testid="palette-empty"]')).not.toBeNull();
    await key(input, "Enter");
    expect(wrapper!.emitted("openConsole")).toBeUndefined();
  });

  it("click opens the console for that item", async () => {
    const { items } = await openPalette();
    (items()[4] as HTMLElement).click();
    await nextTick();
    expect(wrapper!.emitted("openConsole")).toEqual([["gov-audit"]]);
  });

  it("a recent terminal opens a terminal, not the console; console items show no kind badge", async () => {
    const { items } = await openPalette({ recents: [{ profile: "prod-admin", url: "", label: "Terminal", at: "2026-11-11T10:00:00Z", terminal: true }] });
    expect(document.querySelector('[data-testid="kind-badge"]')).toBeNull();
    items()[0]!.click();
    await nextTick();
    expect(wrapper!.emitted("openTerminal")).toEqual([["prod-admin"]]);
    expect(wrapper!.emitted("openConsole")).toBeUndefined();
  });

  it("“prod lambda” opens a Lambda bookmark for a prod profile, with the destination and a label", async () => {
    const { input, items } = await openPalette({ bookmarks: fixtureBookmarks });
    await type(input, "prod lambda");
    const titles = items().map((el) => `${el.dataset.kind}:${el.querySelector('[data-testid="palette-title"]')?.textContent}`);
    expect(titles).toEqual(["bookmark:Orders API", "bookmark:Lambda functions", "bookmark:Lambda functions"]);
    expect([...document.querySelectorAll('[role="listbox"] section > p')].map((p) => p.textContent)).toEqual(["Bookmarks"]);
    await key(input, "ArrowUp");
    await key(input, "Enter");
    const lambda = fixtureBookmarks.find((b) => b.name === "Lambda functions")!;
    expect(wrapper!.emitted("openConsole")).toEqual([["prod-readonly", lambda.url, "Lambda functions"]]);
  });
});
