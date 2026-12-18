// Cross-platform dev/build entry (works the same on macOS, Windows and Linux; Electrobun builds for the host OS).
//   bun scripts/app.ts dev   --fixtures | --real
//   bun scripts/app.ts build --env=dev|canary|stable
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fixtureEnv, realEnv, ROOT } from "./fixtureEnv";

const [command, ...rest] = process.argv.slice(2);
const real = rest.includes("--real");
const fixtures = rest.includes("--fixtures");
const win = process.platform === "win32";

if (command !== "dev" && command !== "build") {
  console.error("usage: bun scripts/app.ts dev --fixtures|--real  |  build --env=dev|canary|stable");
  process.exit(2);
}
if (command === "dev" && real === fixtures) {
  console.error("dev needs exactly one of --fixtures or --real");
  process.exit(2);
}

const env = real ? realEnv() : fixtures ? fixtureEnv() : { ...process.env };

function run(cmd: string, args: string[], opts: { quiet?: boolean } = {}) {
  return spawnSync(cmd, args, {
    cwd: ROOT,
    env,
    stdio: opts.quiet ? "ignore" : "inherit",
    shell: win && cmd.endsWith(".cmd"),
  });
}

function mustRun(cmd: string, args: string[]) {
  const r = run(cmd, args);
  if (r.status !== 0) {
    console.error(`${cmd} ${args.join(" ")} failed (${r.signal ? `signal ${r.signal}` : `exit ${r.status}`})`);
    process.exit(r.status || 1);
  }
}

// Electrobun 2.x: the npm bin forwards to Hutch, which fetches the matching toolchain on first use. `sync` puts the
// SDK in .hutch/devkit, which the Vite build imports.
// which(): on Windows Bun installs bins as .exe, npm as .cmd.
const bin = (name: string) => Bun.which(name, { PATH: join(ROOT, "node_modules", ".bin") }) ?? name;
const electrobun = bin("electrobun");
mustRun(electrobun, ["sync"]);
mustRun(bin("vite"), ["build", "--mode", "app"]);
mustRun(process.execPath, ["build", "src/cli/main.ts", "--target=bun", "--outfile=dist/cli/mintkeep.js"]);
const envFlag = rest.find((a) => a.startsWith("--env=")) ?? "--env=dev";
mustRun(electrobun, command === "dev" ? ["dev"] : ["build", envFlag]);
