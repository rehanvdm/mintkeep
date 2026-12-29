// The tests that start the real VM and the real CLIs, against fake services: bun run test:tools [name ...]
// Each file gets its own VM and its own process. They use the Bun of the app, because its web server is part of the test.
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ROOT, SANDBOX_DIST } from "./fixtureEnv";

if (process.platform !== "darwin" || process.arch !== "arm64") {
  console.log("The CLI tools run only on a Mac with Apple silicon, so there is nothing to test here.");
  process.exit(0);
}
if (!existsSync(join(SANDBOX_DIST, "krunhost"))) {
  console.error("The sandbox is not built yet. Run `bun run sandbox:build` first (docs/TESTING.md).");
  process.exit(1);
}
const { objects } = (await Bun.file(join(ROOT, ".hutch/dependencies.lock")).json()) as { objects: { toolchain?: string; relativeRoot: string }[] };
const bun = join(homedir(), ".hutch", objects.find((o) => o.toolchain === "bun")!.relativeRoot, "bun");
const dir = join(ROOT, "tests/tools");
const wanted = process.argv.slice(2);
const files = readdirSync(dir).filter((f) => f.endsWith(".test.ts") && (!wanted.length || wanted.some((w) => f.includes(w))));

const at = performance.now();
const results = await Promise.all(
  files.map(async (f) => {
    const p = Bun.spawn([bun, "test", "--timeout", "60000", `./tests/tools/${f}`], { cwd: ROOT, stdout: "pipe", stderr: "pipe", env: { ...process.env, FORCE_COLOR: "0" } });
    const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
    return { f, code: await p.exited, text: out + err };
  }),
);
for (const r of results) console.log(`\n===== ${r.f}\n${r.text.trim()}`);
const failed = results.filter((r) => r.code);
console.log(`\n${failed.length ? `FAILED: ${failed.map((r) => r.f).join(", ")}` : `All ${files.length} files passed`} in ${((performance.now() - at) / 1000).toFixed(1)} s`);
process.exit(failed.length ? 1 : 0);
