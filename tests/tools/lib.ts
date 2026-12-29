// Runs the real thing without the app window: the core code, the VM and the `gh-mk` commands, against the fake services.
// Needs `bun run sandbox:build` once, a Mac with Apple silicon, and the Bun of the app (scripts/testTools.ts starts it).
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { appFiles } from "../../src/core/appPaths";
import { createSecurity } from "../../src/core/agents/security";
import { createPrompts } from "../../src/core/sessions/prompts";
import { createSettingsStore } from "../../src/core/settingsStore";
import { createTools, type ToolsTestOptions } from "../../src/core/tools";
import { FIXTURE_TOKENS } from "../../src/core/tools/fixtureServices";
import { createMemoryVault } from "../../src/core/vault/memoryVault";
import { createVaultUse } from "../../src/core/vault/use";
import { SERVICE_IDS, type ToolGrant, type ToolRulesByService } from "../../src/shared/tools";
import type { Prompt } from "../../src/shared/types";
import { DEFAULT_SECURITY } from "../../src/shared/agentSecurity";
import { SANDBOX_DIST } from "../../scripts/fixtureEnv";

export const PASSWORD = "tools-test-password";
export const TOKENS = FIXTURE_TOKENS;

export interface Output {
  code: number | null;
  signal: string | null;
  out: string;
  err: string;
  ms: number;
}

export interface RunOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
  stdin?: string | Uint8Array;
  timeoutMs?: number;
}

/** Nothing of the caller's own environment: no login of the user can get in. */
export function cleanEnv(home: string, path: string): Record<string, string> {
  return { HOME: home, PATH: path, TERM: "xterm-256color", LANG: "en_US.UTF-8", TMPDIR: tmpdir(), USER: "tester", SHELL: "/bin/sh" };
}

export function exec(file: string, args: string[], o: RunOptions & { env: Record<string, string | undefined> }): Promise<Output> {
  const at = performance.now();
  return new Promise((resolve, reject) => {
    const p = spawn(file, args, { cwd: o.cwd, env: Object.fromEntries(Object.entries(o.env).filter((e): e is [string, string] => e[1] !== undefined)), stdio: ["pipe", "pipe", "pipe"], detached: true });
    // Also what it started, because that can keep the output open.
    const late = setTimeout(() => process.kill(-p.pid!, "SIGKILL"), o.timeoutMs ?? 15_000);
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    p.stdout.on("data", (b: Buffer) => out.push(b));
    p.stderr.on("data", (b: Buffer) => err.push(b));
    p.on("error", reject);
    p.stdin.on("error", () => undefined);
    p.stdin.end(o.stdin ?? "");
    p.on("close", (code, signal) => {
      clearTimeout(late);
      resolve({ code, signal, out: Buffer.concat(out).toString(), err: Buffer.concat(err).toString(), ms: Math.round(performance.now() - at) });
    });
  });
}

export type Step = ["expect", string] | ["send", string] | ["resize", number, number] | ["sleep", number];
export interface Screen {
  code: number | null;
  /** The text that did not come. */
  fail: string | null;
  sameTerminal: boolean | null;
  out: string;
}
/** In a real terminal of 80 x 24. */
export async function terminal(steps: Step[], command: string[], o: { cwd: string; env: Record<string, string | undefined> }): Promise<Screen> {
  const r = await exec("/usr/bin/python3", ["-I", join(import.meta.dir, "term.py"), JSON.stringify(steps), ...command], { ...o, timeoutMs: 40_000 });
  return JSON.parse(r.out) as Screen;
}

/** A made-up CLI in the VM (sandbox/go/testcli), with one command for each thing that real CLIs do. */
export const testcli = (id = "testcli"): NonNullable<ToolsTestOptions["tools"]>[string] => ({
  id: id as never,
  service: "github",
  bin: "/mk/testcli",
  strict: true,
  login: { FAKE_TOKEN: "{{placeholder}}" },
  pass: [],
  offline: () => false,
  changesLogin: () => false,
});
export const TESTCLI_FILE = { path: "/mk/testcli", data: new Uint8Array(readFileSync(join(SANDBOX_DIST, "../linux/testcli"))) };

export interface StartOptions extends ToolsTestOptions {
  /** How the "user" answers each question. Default: allow this command. */
  answer?: (p: Prompt) => ToolGrant | "deny" | "wait";
  rules?: ToolRulesByService;
  /** Which services have a login. Default: all. */
  connected?: boolean;
  locked?: boolean;
}

export async function startTools(o: StartOptions = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "mk-tools-")));
  const [dataDir, home, work] = [join(root, "data"), join(root, "home"), join(root, "work")];
  for (const p of [dataDir, home, work]) mkdirSync(p, { recursive: true });
  const asked: Prompt[] = [];
  let answer = o.answer ?? (() => "once" as const);
  const prompts = createPrompts({
    onChange() {
      for (const p of prompts.list()) {
        if (asked.some((a) => a.id === p.id)) continue;
        asked.push(p);
        if (p.kind === "unlock") {
          void vaultUse.vault.unlock(PASSWORD).then(() => prompts.resolveKind("unlock"));
          continue;
        }
        const a = answer(p);
        if (a === "deny") queueMicrotask(() => prompts.cancel(p.id));
        else if (a !== "wait") queueMicrotask(() => void prompts.answer(p.id, a));
      }
    },
  });
  const vault = createMemoryVault({ password: PASSWORD, keys: {}, agents: { ...structuredClone(DEFAULT_SECURITY), ...(o.rules ? { tools: o.rules } : {}) } });
  const vaultUse = createVaultUse({ vault, lockAfter: () => null });
  const security = createSecurity({ vault: vaultUse.vault, prompts, use: (w) => vaultUse.use(w), now: Date.now, onChange: () => undefined });
  if (!o.locked) await vaultUse.vault.unlock(PASSWORD);
  const files = appFiles(dataDir, process.platform);
  const wantLogin: string[] = [];
  const bin = join(dataDir, "bin");
  const tools = createTools(
    {
      mode: "fixture",
      env: { PATH: process.env.PATH, MINTKEEP_SANDBOX_DIR: SANDBOX_DIST, MINTKEEP_TOOLS_HOME: home, MINTKEEP_TOOLS_PATH: join(import.meta.dir, "../stubs/cli") },
      home,
      platform: process.platform,
      dataDir,
      binDir: bin,
      socket: files.toolsSocket,
      vaultUse,
      prompts,
      security,
      settings: createSettingsStore({ path: files.settings, platform: process.platform }),
      now: Date.now,
      onChange: () => undefined,
      needsLogin: (s) => wantLogin.push(s),
    },
    o,
  );
  const setUp = await tools.api.setUpTools();
  if (!setUp.ok) throw new Error(setUp.message);
  if (o.connected !== false)
    for (const service of SERVICE_IDS) {
      const r = await tools.api.connectTool({ service, token: FIXTURE_TOKENS[service] });
      if (!r.ok) throw new Error(`${service}: ${r.message}`);
    }
  if (o.locked) vault.lock();
  // The made-up CLIs get a command too.
  for (const n of Object.keys(o.tools ?? {})) symlinkSync(join(tools.dir, "mk"), join(bin, `${n}-mk`));
  const env = cleanEnv(home, `${bin}:/usr/bin:/bin`);
  const fakes = tools.fakes();
  fakes.seen.length = 0;
  asked.length = 0;
  return {
    root,
    dataDir,
    home,
    work,
    bin,
    env,
    tools,
    fakes,
    prompts,
    asked,
    wantLogin,
    vault,
    /** From now on. */
    answers: (next: NonNullable<StartOptions["answer"]>) => void (answer = next),
    tty: (steps: Step[], command: string[], extra: Record<string, string> = {}) => terminal(steps, command, { cwd: work, env: { ...env, ...extra } }),
    run: (command: string, args: string[], r: RunOptions = {}) => exec(join(bin, command), args, { cwd: work, ...r, env: { ...env, ...r.env } }),
    async lastRun() {
      return (await tools.state()).runs[0]!;
    },
    stop() {
      tools.dispose();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

export type Started = Awaited<ReturnType<typeof startTools>>;

export const write = (path: string, text: string, mode?: number) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, mode ? { mode } : {});
};
export const read = (path: string) => readFileSync(path, "utf8");
