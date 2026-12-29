// The whole way, as in the app in fixture mode: set up, move a login into the vault, run the command, answer the question.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixtureEnv } from "../../scripts/fixtureEnv";
import { createBackend } from "../../src/core/backend";
import { fixtureIo } from "../../src/core/fixtureIo";
import type { Prompt } from "../../src/shared/types";
import { cleanEnv, exec } from "./lib";

const root = realpathSync(mkdtempSync(join(tmpdir(), "mk-app-")));
const work = join(root, "work");
const env = fixtureEnv({ PATH: process.env.PATH, MINTKEEP_FIREFOX: "/nowhere/firefox" }, join(root, "data"));
const app = createBackend({ mode: "fixture", env, home: "/nowhere", platform: process.platform, ...fixtureIo(env) });
let ipc: { close(): unknown };

beforeAll(async () => {
  mkdirSync(work);
  ipc = await app.shell.startIpc();
});
afterAll(() => {
  app.shell.dispose();
  ipc.close();
  rmSync(root, { recursive: true, force: true });
});

const run = (command: string, args: string[], extra: Record<string, string> = {}) => exec(join(env.MINTKEEP_BIN_DIR, command), args, { cwd: work, env: { ...cleanEnv(env.MINTKEEP_TOOLS_HOME, `${env.MINTKEEP_BIN_DIR}:/usr/bin:/bin`), ...extra } });
async function prompt(kind: Prompt["kind"]): Promise<Prompt> {
  for (;;) {
    const p = (await app.getState()).prompts.find((x) => x.kind === kind);
    if (p) return p;
    await Bun.sleep(20);
  }
}
const newest = async () => (await app.getState()).tools.runs[0]!;

test("set up, connect, and run each command", async () => {
  expect(await app.setUpTools()).toMatchObject({ ok: true });
  expect(readdirSync(env.MINTKEEP_BIN_DIR).filter((f) => f.endsWith("-mk")).sort()).toEqual(["depot-mk", "doppler-mk", "gh-mk", "git-mk"]);

  // The vault is locked now, but there is no login in it to ask the password for.
  expect(await run("gh-mk", ["pr", "list"])).toMatchObject({ code: 77, out: "", err: "mintkeep: GitHub is not connected. Open MintKeep, then CLI tools, and connect it.\n" });

  await app.unlockVault({ password: "1234", lockAfter: null });
  for (const service of ["github", "doppler", "depot"] as const) expect(await app.moveToolLogin({ service })).toMatchObject({ ok: true });
  const list = await run("gh-mk", ["pr", "list", "-R", "acme/demo"]);
  expect([list.code, list.err]).toEqual([0, ""]);
  expect(list.out).toContain("Start faster");
  expect((await run("doppler-mk", ["secrets", "get", "STRIPE_KEY", "--plain", "-p", "shop", "-c", "dev"])).code).toBe(0);
  expect((await run("depot-mk", ["projects", "list"])).code).toBe(0);
  expect((await run("git-mk", ["ls-remote", "https://github.com/acme/demo.git"])).code).toBe(0);
});

test("an agent's change waits for the user, and a no is a no", async () => {
  const agent = { CLAUDECODE: "1" };
  const create = ["issue", "create", "-R", "acme/demo", "--title", "From an agent", "--body", "x"];
  const yes = run("gh-mk", create, agent);
  const p = await prompt("tool");
  expect(p.tool).toMatchObject({ service: "github", kind: "change" });
  expect(await app.answerToolPrompt({ id: p.id, grant: "once" })).toMatchObject({ ok: true });
  expect((await yes).code).toBe(0);
  expect(await newest()).toMatchObject({ state: "done", approved: "asked", caller: "Claude Code" });

  const no = run("gh-mk", create, agent);
  await app.cancelPrompt({ id: (await prompt("tool")).id });
  const refused = await no;
  expect(refused.code).not.toBe(0);
  expect(refused.err).toContain("do not try it another way");
});

test("a locked vault asks for the password first", async () => {
  await app.lockVault();
  const waiting = run("gh-mk", ["pr", "list", "-R", "acme/demo"]);
  await prompt("unlock");
  await app.unlockVault({ password: "1234", lockAfter: null });
  expect((await waiting).out).toContain("Start faster");
});

test("a stop during the start of the VM is a stop, and the next command starts it again", async () => {
  await app.stopToolVm();
  const early = run("gh-mk", ["--version"]);
  while ((await app.getState()).tools.vm !== "starting") await Bun.sleep(1);
  await app.stopToolVm();
  expect((await early).code).not.toBe(0);
  await Bun.sleep(300);
  expect((await app.getState()).tools.vm).toBe("off");
  expect((await run("gh-mk", ["--version"])).code).toBe(0);
});

test("remove takes the commands away, and the logins stay", async () => {
  await app.removeTools();
  expect(readdirSync(env.MINTKEEP_BIN_DIR).filter((f) => f.endsWith("-mk"))).toEqual([]);
  expect(Object.keys((await app.getState()).tools.logins)).toEqual(["github", "doppler", "depot"]);
});
