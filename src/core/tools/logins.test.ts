import { describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServiceId, ServiceLogin } from "../../shared/tools";
import { createPrompts } from "../sessions/prompts";
import { createMemoryVault } from "../vault/memoryVault";
import { createVaultUse } from "../vault/use";
import { createLogins } from "./logins";

const GOOD = "ghp_fixture";

async function setup(o: { vault?: "none" | "locked"; lockAfter?: number | null } = {}) {
  const home = await mkdtemp(join(tmpdir(), "mk-logins-"));
  const bin = join(home, "bin");
  await mkdir(bin);
  const vault = createMemoryVault(o.vault === "none" ? undefined : { password: "1234", keys: {} });
  if (o.vault !== "none" && o.vault !== "locked") await vault.unlock("1234");
  const prompts = createPrompts({ onChange: () => undefined });
  const vaultUse = createVaultUse({ vault, lockAfter: () => (o.lockAfter === undefined ? null : o.lockAfter) });
  let shown: Partial<Record<ServiceId, ServiceLogin>> = {};
  let answer = () => Response.json({ login: "octocat" });
  const asked: { url: string; auth: string | null }[] = [];
  let now = 1_000_000;
  const logins = createLogins({
    vault: vaultUse.vault,
    vaultUse,
    prompts,
    fetch: async (url, init) => {
      const auth = new Headers(init.headers).get("authorization");
      asked.push({ url, auth });
      return auth?.endsWith(GOOD) ? answer() : new Response("{}", { status: 401 });
    },
    env: { PATH: "/usr/bin", MINTKEEP_TOOLS_PATH: bin },
    home,
    platform: "darwin",
    shown: { get: async () => shown, set: async (n) => void (shown = n) },
    now: () => now,
    onChange: () => undefined,
  });
  const run = (over = {}) => logins.forRun({ service: "github", command: "gh-mk pr list", unattended: false, ...over });
  return { home, bin, vault, prompts, logins, asked, run, shown: () => shown, setAnswer: (a: typeof answer) => (answer = a), later: (ms: number) => (now += ms) };
}

describe("connect", () => {
  test("the token is checked with the service and goes into the vault, and the list has only the name", async () => {
    const x = await setup();
    expect(await x.logins.connect("github", ` ${GOOD}\n`)).toEqual({ ok: true, who: "octocat" });
    expect(x.asked).toEqual([{ url: "https://api.github.com/user", auth: `Bearer ${GOOD}` }]);
    expect((await x.vault.getTools())!.logins).toEqual({ github: GOOD });
    expect(JSON.stringify(x.shown())).not.toContain(GOOD);
    expect(x.shown().github!.who).toBe("octocat");
  });

  test("a token that the service refuses is not kept", async () => {
    const x = await setup();
    expect(await x.logins.connect("github", "ghp_other")).toMatchObject({ ok: false, code: "bad_token" });
    expect(await x.logins.connect("github", "two words")).toMatchObject({ ok: false, code: "bad_token" });
    x.setAnswer(() => new Response("", { status: 503 }));
    expect(await x.logins.connect("github", GOOD)).toMatchObject({ ok: false, code: "offline", message: expect.stringContaining("503") });
    x.setAnswer(() => {
      throw new Error("offline");
    });
    expect(await x.logins.connect("github", GOOD)).toMatchObject({ ok: false, code: "offline" });
    expect(await x.vault.getTools()).toBeUndefined();
    expect(x.shown()).toEqual({});
  });

  test("without a vault the UI makes one first", async () => {
    expect(await (await setup({ vault: "none" })).logins.connect("github", GOOD)).toMatchObject({ ok: false, code: "no_vault" });
  });

  test("a locked vault asks once, and says why", async () => {
    const x = await setup({ vault: "locked", lockAfter: 0 });
    const connecting = x.logins.connect("github", GOOD);
    while (!x.prompts.list().length) await new Promise((r) => setTimeout(r, 1));
    expect(x.prompts.list()[0]).toMatchObject({ kind: "unlock", reason: "Saving the GitHub login" });
    await x.vault.unlock("1234");
    x.prompts.resolveKind("unlock");
    expect(await connecting).toMatchObject({ ok: true });
    expect(await x.vault.status()).toBe("locked");
  });
});

describe("for a command", () => {
  test("the login stays an hour after a lock by itself, and goes with a lock by the user", async () => {
    const x = await setup();
    await x.logins.connect("github", GOOD);
    x.vault.lock();
    expect(await x.run()).toMatchObject({ ok: true, secrets: { token: GOOD } });
    x.logins.forget();
    expect(await x.run({ unattended: true })).toMatchObject({ ok: false, message: expect.stringContaining("unattended") });
    await x.vault.unlock("1234");
    expect(await x.run()).toMatchObject({ ok: true });
    x.vault.lock();
    x.later(3600_001);
    expect(await x.run({ unattended: true })).toMatchObject({ ok: false });
  });

  test("no vault and no login are the same: not connected", async () => {
    expect(await (await setup({ vault: "none" })).run()).toEqual({ ok: true, secrets: {} });
    const x = await setup();
    await x.logins.connect("github", GOOD);
    const r = await x.run({ service: "depot" });
    expect(r.ok && "token" in r.secrets).toBe(false);
  });

  test("another vault without the login takes the name off the list", async () => {
    const x = await setup();
    await x.logins.connect("github", GOOD);
    await x.vault.setTools({ homeKey: "00", logins: {} });
    x.logins.forget();
    await x.run();
    expect(x.shown()).toEqual({});
  });

  test("refused shows until the next login", async () => {
    const x = await setup();
    await x.logins.connect("github", GOOD);
    x.logins.refused("github");
    expect((await x.logins.shown()).github!.refused).toBe(true);
    await x.logins.connect("github", GOOD);
    expect((await x.logins.shown()).github!.refused).toBeUndefined();
  });
});

describe("the CLI on this computer", () => {
  const stub = async (bin: string, name: string, body: string) => {
    await writeFile(join(bin, name), `#!/bin/sh\n${body}\n`);
    await chmod(join(bin, name), 0o755);
  };

  test("move takes its login, and never with a token from the environment", async () => {
    const x = await setup();
    expect(await x.logins.move("github")).toMatchObject({ ok: false, code: "not_found", message: expect.stringContaining("not on this computer") });
    await stub(x.bin, "gh", `[ "$*" = "auth token --hostname github.com" ] && [ -z "$GH_TOKEN$GITHUB_TOKEN" ] && echo ${GOOD}`);
    expect(await x.logins.move("github")).toEqual({ ok: true, who: "octocat" });
    await stub(x.bin, "gh", "exit 1");
    expect(await x.logins.move("github")).toMatchObject({ ok: false, code: "not_found", message: expect.stringContaining("no GitHub login") });
  });

  test("native finds a login in the files", async () => {
    const x = await setup();
    expect(await x.logins.native()).toEqual([]);
    await mkdir(join(x.home, ".config/gh"), { recursive: true });
    await mkdir(join(x.home, ".doppler"), { recursive: true });
    await writeFile(join(x.home, ".config/gh/hosts.yml"), "github.com:\n    user: octocat\n");
    await writeFile(join(x.home, ".doppler/.doppler.yaml"), "scoped: {}\n");
    expect(await x.logins.native()).toEqual(["github"]);
  });
});

test("disconnect and reset", async () => {
  const x = await setup();
  await x.logins.connect("github", GOOD);
  expect(await x.logins.disconnect("github")).toMatchObject({ ok: true });
  expect((await x.vault.getTools())!.logins).toEqual({});
  expect(x.shown()).toEqual({});
  await x.logins.connect("github", GOOD);
  await x.logins.reset();
  expect(x.shown()).toEqual({});
});
