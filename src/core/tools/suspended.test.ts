import { expect, test } from "bun:test";
import { spawnSuspended } from "./suspended";

const mac = process.platform === "darwin" ? test : test.skip;

mac("the program does nothing until it may go on, and then talks over its pipes", async () => {
  const p = spawnSuspended("/bin/sh", ["-c", 'echo "$A $1"; cat', "sh", "two words"], { A: "one" });
  const state = () => Bun.spawnSync(["/bin/ps", "-o", "state=", "-p", String(p.pid)]).stdout.toString().trim();
  expect(state()).toStartWith("T");
  p.resume();
  p.write("from here");
  await p.end();
  expect(await new Response(p.stdout).text()).toBe("one two words\nfrom here");
  await p.reap();
  expect(state()).toBe("");
});

mac("a program that never went on can be stopped", async () => {
  const p = spawnSuspended("/bin/sh", ["-c", "echo ran"], {});
  p.kill();
  expect(await new Response(p.stdout).text()).toBe("");
  await p.reap();
});

mac("a missing program is an error", () => {
  expect(() => spawnSuspended("/nothing/here", [], {})).toThrow("No such file");
});
