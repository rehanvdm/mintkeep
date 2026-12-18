import { describe, expect, test } from "bun:test";
import { COLOUR_IDS, COLOURS, groupColour, groupImageProblem, hashColour, initials, isColour } from "./colours";

describe("colours", () => {
  test("the ids are Firefox's container colours, each with a swatch", () => {
    expect([...COLOUR_IDS]).toEqual(["blue", "turquoise", "green", "yellow", "orange", "red", "pink", "purple"]);
    expect(COLOURS.map((c) => c.id)).toEqual([...COLOUR_IDS]);
    expect(isColour("pink")).toBe(true);
    expect(isColour("Pink")).toBe(false);
    expect(isColour(undefined)).toBe(false);
  });

  test("a group without a colour gets a stable one from its id", () => {
    expect(groupColour({ id: "g1" }).id).toBe(hashColour("g1"));
    expect(groupColour({ id: "g1", colour: "green" }).id).toBe("green");
    expect(new Set(["a", "b", "c", "d", "e", "f", "g", "h"].map(hashColour)).size).toBeGreaterThan(3);
  });

  test("initials", () => {
    expect(initials("Acme")).toBe("A");
    expect(initials("client a")).toBe("CA");
    expect(initials("  Work  stuff here ")).toBe("WS");
    expect(initials("acme-prod")).toBe("AP");
    expect(initials("🏠 Home")).toBe("🏠H");
    expect(initials("")).toBe("?");
  });

  test("pictures: PNG / JPEG / WebP data URLs only", () => {
    expect(groupImageProblem("data:image/png;base64,iVBO")).toBeUndefined();
    expect(groupImageProblem("data:image/webp;base64,UklGRg==")).toBeUndefined();
    expect(groupImageProblem("data:image/svg+xml;base64,PHN2Zz4=")).toBeDefined();
    expect(groupImageProblem("https://example.com/a.png")).toBeDefined();
    expect(groupImageProblem('data:image/png;base64,x" onerror="y')).toBeDefined();
  });
});
