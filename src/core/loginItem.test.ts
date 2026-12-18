import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { autostartDesktop, createLoginItem, launchAgentPlist, windowsRunValue } from "./loginItem";

describe("open at login", () => {
  test("macOS: a LaunchAgent that runs `open -a` at login; off removes it", async () => {
    const home = await mkdtemp(join(tmpdir(), "mk-home-"));
    const item = createLoginItem({ platform: "darwin", home, env: {}, launch: ["open", "-a", "/Applications/MintKeep.app"] });
    expect(item.location).toBe(join(home, "Library/LaunchAgents/dev.mintkeep.app.plist"));
    expect(await item.isOn()).toBe(false);
    await item.set(true);
    expect(await item.isOn()).toBe(true);
    const plist = await readFile(item.location, "utf8");
    expect(plist).toContain("<string>/Applications/MintKeep.app</string>");
    expect(plist).toContain("<key>RunAtLoad</key>");
    await item.set(false);
    expect(await item.isOn()).toBe(false);
    await item.set(false); // already off: fine
  });

  test("another data folder: its own entry that starts that copy", async () => {
    const home = await mkdtemp(join(tmpdir(), "mk-home-"));
    const item = createLoginItem({ platform: "darwin", home, env: {}, launch: ["open", "-a", "/A.app"], customDataDir: "/tmp/mk" });
    expect(item.location).toMatch(/dev\.mintkeep\.app-[0-9a-f]{8}\.plist$/);
    await item.set(true);
    expect(await readFile(item.location, "utf8")).toContain("<string>MINTKEEP_DATA_DIR=/tmp/mk</string>");
  });

  test("Linux: an XDG autostart entry (XDG_CONFIG_HOME respected), Exec quoted", async () => {
    const config = await mkdtemp(join(tmpdir(), "mk-xdg-"));
    const item = createLoginItem({ platform: "linux", home: "/nowhere", env: { XDG_CONFIG_HOME: config }, launch: ["/opt/Mint Keep/launcher"] });
    await item.set(true);
    expect(item.location).toBe(join(config, "autostart/mintkeep.desktop"));
    expect(await readFile(item.location, "utf8")).toContain('Exec="/opt/Mint Keep/launcher"\n');
    // Windows has no Unix file modes.
    if (process.platform !== "win32") expect((await stat(item.location)).mode & 0o777).toBe(0o644);
    expect(autostartDesktop("X", ["/usr/bin/env", "MINTKEEP_DATA_DIR=/a b", "/l"])).toContain('Exec=/usr/bin/env "MINTKEEP_DATA_DIR=/a b" /l');
  });

  test("Windows: a Run value through reg.exe; with another data folder, through cmd", async () => {
    const calls: string[][] = [];
    const values = new Map<string, string>();
    const reg = async (args: string[]) => {
      calls.push(args);
      const name = args[args.indexOf("/v") + 1]!;
      if (args[0] === "query") return { code: values.has(name) ? 0 : 1, stdout: "" };
      if (args[0] === "add") values.set(name, args[args.indexOf("/d") + 1]!);
      else values.delete(name);
      return { code: 0, stdout: "" };
    };
    const item = createLoginItem({ platform: "win32", home: "C:\\Users\\u", env: {}, launch: ["C:\\Program Files\\CG\\launcher.exe"], reg });
    expect(await item.isOn()).toBe(false);
    await item.set(true);
    expect(values.get("MintKeep")).toBe('"C:\\Program Files\\CG\\launcher.exe"');
    expect(await item.isOn()).toBe(true);
    await item.set(false);
    expect(await item.isOn()).toBe(false);
    expect(calls[1]!.slice(0, 2)).toEqual(["add", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run"]);
    expect(windowsRunValue(["C:\\CG\\launcher.exe"], "D:\\cg test")).toBe('cmd.exe /c set "MINTKEEP_DATA_DIR=D:\\cg test" && start "" C:\\CG\\launcher.exe');
  });

  test("XML in paths is escaped", () => {
    expect(launchAgentPlist("l", ["/A&B <x>.app"])).toContain("<string>/A&amp;B &lt;x&gt;.app</string>");
  });
});
