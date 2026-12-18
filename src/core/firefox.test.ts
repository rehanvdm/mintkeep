import { describe, expect, test } from "bun:test";
import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { containerColour, containerUrl } from "./console/container";
import { findFirefox, firefoxCandidates, firefoxCommand, openInFirefox } from "./firefox";

// These expect macOS / Linux paths, which node:path only produces on those hosts.
const posixTest = test.skipIf(process.platform === "win32");

describe("finding Firefox", () => {
  test("MINTKEEP_FIREFOX wins (fixture mode, tests)", () => {
    expect(firefoxCandidates({ MINTKEEP_FIREFOX: "/x/firefox" }, "darwin", "/Users/u")).toEqual(["/x/firefox"]);
  });

  posixTest("macOS app bundles, system then user Applications", () => {
    const c = firefoxCandidates({}, "darwin", "/Users/u");
    expect(c[0]).toBe("/Applications/Firefox.app");
    expect(c).toContain("/Users/u/Applications/Firefox.app");
    expect(findFirefox({}, "darwin", "/Users/u", (p) => p === "/Users/u/Applications/Firefox Nightly.app")).toBe("/Users/u/Applications/Firefox Nightly.app");
  });

  test("Windows program folders", () => {
    const c = firefoxCandidates({ ProgramFiles: "D:\\Apps", LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" }, "win32", "C:\\Users\\u");
    expect(c[0]).toContain("Mozilla Firefox");
    expect(c[0]!.startsWith("D:")).toBe(true);
  });

  test("Windows: Developer Edition and Nightly folders too", () => {
    const c = firefoxCandidates({ ProgramFiles: "C:\\Program Files" }, "win32", "C:\\Users\\u");
    expect(c.some((p) => p.includes("Firefox Developer Edition"))).toBe(true);
    expect(c.some((p) => p.includes("Firefox Nightly"))).toBe(true);
  });

  test("the path chosen in Settings wins when it exists, and nothing else is tried", () => {
    expect(findFirefox({}, "linux", "/home/u", (p) => p === "/opt/librewolf/firefox", "/opt/librewolf/firefox")).toBe("/opt/librewolf/firefox");
    expect(findFirefox({}, "linux", "/home/u", (p) => p === "/usr/bin/firefox", "/gone/firefox")).toBeUndefined();
  });

  posixTest("Linux: PATH first, then the usual places; nothing found → undefined", () => {
    const c = firefoxCandidates({ PATH: "/opt/ff:/usr/local/bin" }, "linux", "/home/u");
    expect(c.slice(0, 2)).toEqual(["/opt/ff/firefox", "/usr/local/bin/firefox"]);
    expect(c).toContain("/snap/bin/firefox");
    expect(c).toContain("/home/u/.local/share/flatpak/exports/bin/org.mozilla.firefox");
    expect(findFirefox({ PATH: "" }, "linux", "/home/u", () => false)).toBeUndefined();
  });
});

describe("container links", () => {
  test("ext+container link carries the name, the encoded URL, a stable colour and an icon", () => {
    const link = containerUrl("https://signin.aws.amazon.com/federation?Action=login&Destination=x", "prod admin");
    expect(link.startsWith("ext+container:")).toBe(true);
    const params = new URLSearchParams(link.slice("ext+container:".length));
    expect(params.get("name")).toBe("prod admin");
    expect(params.get("url")).toBe("https://signin.aws.amazon.com/federation?Action=login&Destination=x");
    expect(params.get("color")).toBe(containerColour("prod admin"));
    expect(params.get("icon")).toBe("fingerprint");
  });

  test("colours are stable and spread out", () => {
    expect(containerColour("prod-admin")).toBe(containerColour("prod-admin"));
    const colours = new Set(["a", "b", "c", "d", "e", "f", "g", "h", "prod", "staging"].map((n) => containerColour(n)));
    expect(colours.size).toBeGreaterThan(3);
  });

  test("the profile's own colour wins over the hashed one", () => {
    const other = containerColour("prod-admin") === "pink" ? "purple" : "pink";
    expect(containerColour("prod-admin", other)).toBe(other);
    const params = new URLSearchParams(containerUrl("https://x", "prod-admin", other).slice("ext+container:".length));
    expect(params.get("color")).toBe(other);
  });

  test("macOS bundles go through `open -a`; executables get the link directly", () => {
    expect(firefoxCommand("/Applications/Firefox.app", "darwin", "ext+container:x")).toEqual({ cmd: "open", args: ["-a", "/Applications/Firefox.app", "ext+container:x"] });
    expect(firefoxCommand("/usr/bin/firefox", "linux", "ext+container:x")).toEqual({ cmd: "/usr/bin/firefox", args: ["ext+container:x"] });
  });
});

describe("openInFirefox", () => {
  test("starts the program with the link, and reports a missing program", async () => {
    if (process.platform === "win32") return;
    const dir = await mkdtemp(join(tmpdir(), "mk-ff-"));
    const fake = join(dir, "firefox");
    const out = join(dir, "args");
    await writeFile(fake, `#!/bin/sh\nprintf '%s' "$1" > "${out}"\n`);
    await chmod(fake, 0o755);
    expect(await openInFirefox(fake, "linux", "ext+container:name=a&url=b")).toBe(true);
    for (let i = 0; i < 50; i++) {
      const text = await readFile(out, "utf8").catch(() => "");
      if (text) break;
      await Bun.sleep(20);
    }
    expect(await readFile(out, "utf8")).toBe("ext+container:name=a&url=b");
    expect(await openInFirefox(join(dir, "missing"), "linux", "x")).toBe(false);
  });
});
