// Many commands at once, much output, and the memory.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { exec, startTools, testcli, TESTCLI_FILE, type Started } from "./lib";

const FLOOD = 200 << 20;
let t: Started;
beforeAll(async () => {
  t = await startTools({ tools: { testcli: testcli() }, vm: { extraFiles: [TESTCLI_FILE] }, idleMs: 1500 });
});
afterAll(() => t.stop());

const vmPid = async () => (await exec("/usr/bin/pgrep", ["-P", String(process.pid), "krunhost"], { env: t.env })).out.trim();
/** Physical memory in MB, as Activity Monitor shows it. */
async function memory(pid: string) {
  const { out } = await exec("/usr/bin/footprint", ["-p", pid], { env: t.env });
  const m = /Footprint:\s*([\d.]+) (KB|MB|GB)/.exec(out)!;
  return Number(m[1]) * { KB: 1 / 1024, MB: 1, GB: 1024 }[m[2] as "KB" | "MB" | "GB"];
}

test("20 commands at once", async () => {
  const all = await Promise.all(Array.from({ length: 20 }, () => t.run("gh-mk", ["api", "user", "-q", ".login"])));
  expect(all.every((r) => r.code === 0 && r.out === "octocat\n")).toBe(true);
});

test("a slow reader gets everything and holds up no one", async () => {
  const slow = exec("/bin/sh", ["-c", "testcli-mk flood | (sleep 2; wc -c)"], { cwd: t.work, env: t.env });
  await Bun.sleep(300);
  const r = await t.run("gh-mk", ["--version"]);
  expect(r.ms).toBeLessThan(1000);
  expect((await slow).out.trim()).toBe(String(FLOOD));
});

test("a killed mk command ends the CLI in the VM", async () => {
  const p = spawn(join(t.bin, "gh-mk"), ["issue", "create", "-R", "acme/demo", "-t", "x", "-F", "-"], { cwd: t.work, env: t.env, stdio: ["pipe", "ignore", "ignore"] });
  while ((await t.tools.state()).runs[0]!.state !== "running" || !(await t.lastRun()).command.includes("issue")) await Bun.sleep(20);
  p.kill("SIGKILL");
  while ((await t.lastRun()).state === "running") await Bun.sleep(20);
  expect((await t.lastRun()).code).toBe(137);
});

test("a warm command is fast, and the memory stays small", async () => {
  const times: number[] = [];
  for (let i = 0; i < 20; i++) times.push((await t.run("gh-mk", ["--version"])).ms);
  times.sort((a, b) => a - b);
  const mb = await memory(await vmPid());
  console.log(`gh-mk --version: median ${times[10]} ms. Memory after this file: ${mb.toFixed(0)} MB`);
  expect(times[10]!).toBeLessThan(250);
  expect(mb).toBeLessThan(400);
});

test("the VM stops when nothing runs, and starts again by itself", async () => {
  expect(await vmPid()).not.toBe("");
  await Bun.sleep(2500);
  expect(await vmPid()).toBe("");
  expect((await t.tools.state()).vm).toBe("off");
  const r = await t.run("gh-mk", ["--version"]);
  console.log(`gh-mk --version with a cold start: ${r.ms} ms. Memory at the start: ${(await memory(await vmPid())).toFixed(0)} MB`);
  expect(r.code).toBe(0);
});
