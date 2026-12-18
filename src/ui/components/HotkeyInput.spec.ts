import { afterEach, expect, it } from "vitest";
import { mount, type VueWrapper } from "@vue/test-utils";
import HotkeyInput from "./HotkeyInput.vue";

let wrapper: VueWrapper | undefined;

afterEach(() => {
  wrapper?.unmount();
  document.body.innerHTML = "";
});

it("a click focuses the recorder, so it gets the keys (WebKit doesn't focus clicked buttons)", async () => {
  wrapper = mount(HotkeyInput, { props: { modelValue: null }, attachTo: document.body });
  const button = wrapper.get<HTMLButtonElement>('[data-testid="hotkey-input"]');
  await button.trigger("click");
  expect(document.activeElement).toBe(button.element);
  expect(button.text()).toBe("Press a shortcut…");
});
