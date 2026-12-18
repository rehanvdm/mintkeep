import { describe, expect, test } from "bun:test";
import { localLink } from "./localLink";

describe("localLink", () => {
  test("only the random path answers, and only once", async () => {
    let status: number[] = [];
    let location: string | null = null;
    const r = await localLink({ location: "https://example.com/EXAMPLE" }, async (url) => {
      const wrong = await fetch(new URL("/guess", url), { redirect: "manual" });
      const post = await fetch(url, { method: "POST", redirect: "manual" });
      const first = await fetch(url, { redirect: "manual" });
      location = first.headers.get("location");
      const again = await fetch(url, { redirect: "manual" }).then((x) => x.status, () => 0);
      status = [wrong.status, post.status, first.status, again];
      return true;
    });
    expect(r).toBe("opened");
    expect(location as string | null).toBe("https://example.com/EXAMPLE");
    expect(status.slice(0, 3)).toEqual([404, 404, 302]);
    expect([0, 404]).toContain(status[3]!);
  });

  test("a browser that didn't start: not_opened, and the link is gone", async () => {
    let link = "";
    expect(await localLink({ html: "x" }, (url) => ((link = url), false))).toBe("not_opened");
    expect(await fetch(link).then(() => "up", () => "closed")).toBe("closed");
  });
});
