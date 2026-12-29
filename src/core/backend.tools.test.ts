// The logins of the CLI tools through the whole backend, in fixture mode. With the VM: tests/tools.
import { expect, test } from "bun:test";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixtureEnv } from "../../scripts/fixtureEnv";
import { createBackend } from "./backend";
import { fixtureIo } from "./fixtureIo";
import { FIXTURE_TOKENS } from "./tools/fixtureServices";

const canRun = process.platform === "darwin" && process.arch === "arm64";

async function setup() {
  const env = fixtureEnv({ PATH: process.env.PATH, MINTKEEP_FIREFOX: "/nowhere/firefox" }, await mkdtemp(join(tmpdir(), "mk-")));
  const backend = createBackend({ mode: "fixture", env, home: "/nowhere", platform: process.platform, ...fixtureIo(env), kdf: { name: "scrypt", N: 2 ** 10, r: 8, p: 1 } });
  await backend.unlockVault({ password: "1234", lockAfter: null });
  const file = (name: string) => readFile(join(env.MINTKEEP_DATA_DIR, name), "utf8");
  return { api: backend, shell: backend.shell, file, tools: async () => (await backend.getState()).tools };
}

test.skipIf(!canRun)("connect, lock, rules, remove", async () => {
  const { api, tools, file, shell } = await setup();
  expect(await tools()).toMatchObject({ setup: { status: "none" }, vm: "off", logins: {}, nativeLogins: ["github", "doppler", "depot"], runs: [] });

  expect(await api.connectTool({ service: "github", token: "ghp_wrong" })).toMatchObject({ ok: false, code: "bad_token" });
  expect(await api.connectTool({ service: "github", token: FIXTURE_TOKENS.github })).toEqual({ ok: true, who: "octocat" });
  expect(await api.moveToolLogin({ service: "depot" })).toMatchObject({ ok: true });
  expect(await api.connectTool({ service: "gitlab" as never, token: "x" })).toMatchObject({ ok: false, code: "not_found" });
  for (const name of ["settings.json", "vault.json"]) expect(await file(name)).not.toContain(FIXTURE_TOKENS.github);

  await api.lockVault();
  expect(Object.keys((await tools()).logins)).toEqual(["github", "depot"]);
  await api.unlockVault({ password: "1234" });

  expect(await api.changeAgentSecurity({ change: { kind: "tool", service: "github", caller: "agents", rule: "deny" } })).toMatchObject({ ok: true });
  expect((await api.getState()).agents.security?.tools).toEqual({ github: { agents: "deny" } });

  expect(await api.disconnectTool({ service: "github" })).toMatchObject({ ok: true });
  expect(Object.keys((await tools()).logins)).toEqual(["depot"]);
  await api.resetVault();
  expect((await tools()).logins).toEqual({});
  shell.dispose();
});

test.skipIf(canRun)("another computer says why it can't", async () => {
  const { api, tools, shell } = await setup();
  expect((await tools()).unsupported).toBeString();
  expect(await api.setUpTools()).toMatchObject({ ok: false });
  shell.dispose();
});
