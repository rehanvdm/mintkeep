import { describe, expect, it } from "vitest";
import { useAccountLookup } from "./useAccountLookup";
import type { AppStore } from "./useAppState";

describe("useAccountLookup", () => {
  it("drops the answer of a lookup the dialog moved on from, and allows a new one", async () => {
    const answers: ((name: string) => void)[] = [];
    const store = { lookupAccountName: () => new Promise((resolve) => answers.push((name) => resolve({ ok: true, name }))) } as unknown as AppStore;
    const { looking, lookUp, reset } = useAccountLookup(store);
    const first = lookUp("a");
    reset();
    expect(looking.value).toBe(false);
    const second = lookUp("b");
    answers[0]!("Account A");
    expect(await first).toBeUndefined();
    expect(looking.value).toBe(true);
    answers[1]!("Account B");
    expect(await second).toBe("Account B");
    expect(looking.value).toBe(false);
  });
});
