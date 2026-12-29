import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canShare, projectRoot, sharedFolders } from "./folders";
import { FRAME, frame, frameReader } from "./frames";
import { createHomes, newHomeKey, openHome, sealHome } from "./homes";

describe("shared folders", () => {
  const git = (p: string) => p === "/Users/sam/code/demo/.git";
  test("the project of the current folder", () => {
    expect(projectRoot("/Users/sam/code/demo/src/a", git)).toBe("/Users/sam/code/demo");
    expect(projectRoot("/Users/sam/other", git)).toBe("/Users/sam/other");
  });
  test("a path inside another one is not named twice, and a neighbour with the same start is", () => {
    expect(sharedFolders("/Users/sam/code/demo/src", ["/Users/sam/code/demo/x.txt", "/Users/sam/code/demo2", "/etc/passwd"], git)).toEqual(["/Users/sam/code/demo", "/Users/sam/code/demo2"]);
  });
  test("never the system, the root or the VM's own folder", () => {
    for (const p of ["/", "/Users", "/etc", "/usr/bin", "/opt/tools/gh", "/Users/sam/../../etc"]) expect(canShare(p)).toBe(false);
    for (const p of ["/Users/sam", "/private/tmp/x", "/opt/homebrew/x"]) expect(canShare(p)).toBe(true);
  });
});

describe("frames", () => {
  test("one byte at a time, and many in one piece", () => {
    const bytes = Buffer.concat([frame(FRAME.out, 1, 2, "hello"), frame(FRAME.inEof, 3, 0), frame(FRAME.err, 1, 0, "x".repeat(300))]);
    for (const size of [1, 7, bytes.length]) {
      const got: [number, number, number, string][] = [];
      const read = frameReader((t, r, s, p) => got.push([t, r, s, p.toString()]));
      for (let i = 0; i < bytes.length; i += size) read(bytes.subarray(i, i + size));
      expect(got).toEqual([[FRAME.out, 1, 2, "hello"], [FRAME.inEof, 3, 0, ""], [FRAME.err, 1, 0, "x".repeat(300)]]);
    }
  });
  test("a message that is too long is an error before it arrives", () => {
    const read = frameReader(() => undefined, 10);
    expect(() => read(frame(FRAME.out, 1, 0, "x".repeat(11)).subarray(0, 13))).toThrow("too long");
  });
});

describe("the settings folder of a CLI", () => {
  const key = Buffer.from(newHomeKey(), "hex");
  test("opens only with its own key, name and content", () => {
    const f = sealHome(key, "gh", Buffer.from("settings"));
    expect(openHome(key, "gh", f)?.toString()).toBe("settings");
    expect(openHome(key, "doppler", f)).toBeUndefined();
    expect(openHome(Buffer.from(newHomeKey(), "hex"), "gh", f)).toBeUndefined();
    f[15]! ^= 1;
    expect(openHome(key, "gh", f)).toBeUndefined();
    expect(openHome(key, "gh", Buffer.from("short"))).toBeUndefined();
  });
  test("on disk it is encrypted and for the user only", async () => {
    const dir = join(await mkdtemp(join(tmpdir(), "mk-homes-")), "tool-homes");
    const homes = createHomes(dir);
    expect(await homes.load(key, "gh")).toBeUndefined();
    await homes.save(key, "gh", Buffer.from("oauth_token: secret"));
    const file = join(dir, "gh.home");
    expect((await readFile(file)).includes("oauth_token")).toBe(false);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await homes.load(key, "gh"))?.toString()).toBe("oauth_token: secret");
    await homes.remove("gh");
    expect(await homes.load(key, "gh")).toBeUndefined();
  });
});
