// With the real VM: tests/tools.
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createVm, type VmSpec } from "./vm";

const mac = process.platform === "darwin" ? test : test.skip;

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "mk-vm-"));
  writeFileSync(join(dir, "krunhost"), "#!/bin/sh\nsleep 60\n", { mode: 0o755 });
  const spec: VmSpec = { dir, cdhash: "0".repeat(40), verity: {}, images: [], users: [], denied: [], publicKeysOnly: [], runDir: join(dir, "run"), caPem: "" };
  const left = () => Bun.spawnSync(["/usr/bin/pgrep", "-f", join(dir, "krunhost")]).stdout.toString().trim();
  return { spec, left };
}

mac("another program in its place is refused, and does not stay", async () => {
  const { spec, left } = setup();
  const states: string[] = [];
  const vm = createVm(() => spec, { frame: () => undefined, state: (s) => void states.push(s) });
  expect(await vm.start().then(() => "started", (e: Error) => e.message)).toContain("not the one that MintKeep installed");
  await Bun.sleep(50);
  expect([states, left(), vm.on]).toEqual([["starting", "off"], "", false]);
});

mac("MintKeep can quit at any moment of the start, and no program stays behind", async () => {
  // It waits suspended while MintKeep checks it, so it would stay for ever.
  const quit = (spec: VmSpec, ms: number) =>
    `import { createVm } from ${JSON.stringify(join(import.meta.dir, "vm.ts"))};
     const vm = createVm(() => (${JSON.stringify(spec)}), { frame() {}, state() {} });
     vm.start().catch(() => {});
     setTimeout(() => { vm.stop(); process.exit(0); }, ${ms});`;
  const all = await Promise.all(
    [0, 2, 4, 6, 8, 10, 12, 15].map(async (ms) => {
      const { spec, left } = setup();
      await Bun.spawn([process.execPath, "-e", quit(spec, ms)], { stdout: "ignore", stderr: "ignore" }).exited;
      await Bun.sleep(100);
      return left();
    }),
  );
  expect(all.filter(Boolean)).toEqual([]);
});
