import { describe, expect, it } from "bun:test";
import { copyText } from "./copyText";

describe("copyText", () => {
  it("copies short single-line text only", async () => {
    const copied: string[] = [];
    const w = (t: string) => (copied.push(t), true);
    expect(await copyText("prod-admin", w)).toEqual({ ok: true });
    expect((await copyText("a\nb", w)).ok).toBe(false);
    expect(copied).toEqual(["prod-admin"]);
  });

  it("says when the clipboard fails", async () => {
    const r = await copyText("x", () => {
      throw new Error("no clipboard");
    });
    expect(r).toMatchObject({ ok: false, code: "clipboard_failed" });
  });
});
