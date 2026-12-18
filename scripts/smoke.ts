// Shell smoke test: build the native app, launch it in fixture mode, wait until the UI pings the
// Bun process over RPC (ready()), then let it quit. Proves the real Electrobun app starts.
//   bun scripts/smoke.ts [--no-build] [--timeout=60]
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadProfiles, resolveAwsPaths } from "../src/core/awsConfig";
import { fixtureEnv, ROOT } from "./fixtureEnv";

const args = process.argv.slice(2);
const timeoutSec = Number(args.find((a) => a.startsWith("--timeout="))?.split("=")[1] ?? 60);

if (!args.includes("--no-build")) {
  const r = spawnSync("bun", ["scripts/app.ts", "build", "--env=dev"], { cwd: ROOT, stdio: "inherit", shell: process.platform === "win32" });
  if (r.status !== 0) {
    console.error("smoke: build failed");
    process.exit(1);
  }
}

function findLauncher(buildDir: string, platform = process.platform): string | undefined {
  if (!existsSync(buildDir)) return undefined;
  const os = platform === "darwin" ? "macos" : platform === "win32" ? "win" : "linux";
  const sub = readdirSync(buildDir).find((d) => d.startsWith(`dev-${os}-`));
  if (!sub) return undefined;
  const dir = join(buildDir, sub);
  const launcherIn = (entry: string) =>
    os === "macos"
      ? join(dir, entry, "Contents", "MacOS", "launcher")
      : join(dir, entry, "bin", os === "win" ? "launcher.exe" : "launcher");
  return readdirSync(dir).map(launcherIn).find((p) => existsSync(p));
}

const launcher = findLauncher(join(ROOT, "build"));
if (!launcher) {
  console.error("smoke: no built dev app found under build/");
  process.exit(1);
}

const tmp = mkdtempSync(join(tmpdir(), "mk-smoke-"));
const readyFile = join(tmp, "ready.json");
const env = { ...fixtureEnv(process.env, join(tmp, "app-data")), MINTKEEP_SMOKE_READY_FILE: readyFile, MINTKEEP_SMOKE_QUIT: "1" };

console.log(`smoke: launching ${launcher}`);
const child = spawn(launcher, [], { cwd: join(launcher, ".."), env, stdio: "inherit" });
let exited: number | null | undefined;
child.on("exit", (code) => (exited = code));

const deadline = Date.now() + timeoutSec * 1000;
while (Date.now() < deadline && !existsSync(readyFile) && exited === undefined) await Bun.sleep(250);

if (!existsSync(readyFile)) {
  console.error(`smoke: FAILED, no ready ping within ${timeoutSec}s (app exit code: ${exited ?? "still running"})`);
  child.kill();
  process.exit(1);
}
const ready = JSON.parse(readFileSync(readyFile, "utf8"));
console.log(
  `smoke: ready ping received (mode=${ready.mode}, profiles=${ready.profiles}, cli=${ready.cli}, vault=${ready.vault}, mintkeep status → ${ready.cliToolStatus})`,
);
console.log(`smoke: tray=${ready.tray} (${(ready.trayItems ?? []).join(" | ")}), hotkey=${ready.hotkey}, updates=${ready.update}`);

const quitDeadline = Date.now() + 15_000;
while (exited === undefined && Date.now() < quitDeadline) await Bun.sleep(200);
if (exited === undefined) {
  console.error("smoke: app didn't quit on its own; killing it");
  child.kill();
  process.exit(1);
}
const expected = (await loadProfiles(resolveAwsPaths(env, tmp) /* never the real home */)).profiles.length;
if (ready.mode !== "fixture" || ready.profiles !== expected || ready.cli !== "ok") {
  console.error(`smoke: FAILED, expected fixture mode with ${expected} profiles and the stub CLI`);
  process.exit(1);
}
if (ready.vault !== "locked" || ready.cliToolStatus !== "0: MintKeep is running (vault locked).") {
  console.error("smoke: FAILED, expected the fixture vault (locked) and a working `mintkeep status` over the socket");
  process.exit(1);
}
if (process.platform === "darwin" && (ready.tray !== true || ready.trayItems?.[0] !== "Open MintKeep")) {
  console.error("smoke: FAILED, expected the menu bar icon with its menu");
  process.exit(1);
}
if (ready.update !== "unsupported") {
  console.error(`smoke: FAILED, a dev build in fixture mode must not update (got ${ready.update})`);
  process.exit(1);
}
console.log("smoke: OK");
