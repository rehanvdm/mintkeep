import { describe, expect, test } from "bun:test";
import { appDataDir, appFiles, defaultDataDir, isCustomDataDir } from "./appPaths";
import { cliToolPath, launchFor } from "./cliTool";

// These expect macOS / Linux paths, which node:path only produces on those hosts.
const posixTest = test.skipIf(process.platform === "win32");

describe("data folder", () => {
  posixTest("MINTKEEP_DATA_DIR wins, with ~ expanded; blank means the default", () => {
    expect(appDataDir({ MINTKEEP_DATA_DIR: "~/mk-test" }, "darwin", "/Users/u")).toBe("/Users/u/mk-test");
    expect(appDataDir({ MINTKEEP_DATA_DIR: "  " }, "darwin", "/Users/u")).toBe("/Users/u/Library/Application Support/MintKeep");
    expect(defaultDataDir({ XDG_CONFIG_HOME: "/x" }, "linux", "/home/u")).toBe("/x/mintkeep");
  });

  posixTest("custom only when it points somewhere else than the default", () => {
    expect(isCustomDataDir({}, "darwin", "/Users/u")).toBe(false);
    expect(isCustomDataDir({ MINTKEEP_DATA_DIR: "/Users/u/Library/Application Support/MintKeep" }, "darwin", "/Users/u")).toBe(false);
    expect(isCustomDataDir({ MINTKEEP_DATA_DIR: "/tmp/mk" }, "darwin", "/Users/u")).toBe(true);
  });

  posixTest("another data folder gets its own command-line tool; MINTKEEP_BIN_DIR still wins", () => {
    expect(cliToolPath({}, "darwin", "/Users/u")).toBe("/Users/u/.local/bin/mintkeep");
    expect(cliToolPath({}, "darwin", "/Users/u", "/tmp/mk")).toBe("/tmp/mk/bin/mintkeep");
    expect(cliToolPath({ MINTKEEP_BIN_DIR: "/b" }, "darwin", "/Users/u", "/tmp/mk")).toBe("/b/mintkeep");
  });

  posixTest("the two sockets are in the data folder, or in the temp folder when the path is too long", () => {
    expect(appFiles("/tmp/mk", "darwin")).toMatchObject({ socket: "/tmp/mk/mk.sock", toolsSocket: "/tmp/mk/tools.sock" });
    const long = appFiles(`/tmp/${"x".repeat(100)}`, "darwin");
    expect(long.toolsSocket.length).toBeLessThan(104);
    expect(long.toolsSocket).not.toBe(long.socket);
  });

  test("the tool starts the right copy: `open -n --env` on macOS, the launcher inherits the variable elsewhere", () => {
    const open = ["open", "-a", "/Applications/MintKeep.app"];
    expect(launchFor(open, undefined)).toEqual(open);
    expect(launchFor(open, "/tmp/mk")).toEqual(["open", "-n", "--env", "MINTKEEP_DATA_DIR=/tmp/mk", "-a", "/Applications/MintKeep.app"]);
    expect(launchFor(["/opt/cg/launcher"], "/tmp/mk")).toEqual(["/opt/cg/launcher"]);
  });
});
