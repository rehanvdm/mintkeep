// The decisions before a command starts, with a VM that does nothing. With the real one: tests/tools.
import { describe, expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_SECURITY, type AgentSecurity } from "../../shared/agentSecurity";
import { createPrompts } from "../sessions/prompts";
import { createAccess } from "./access";
import { createBroker, isPublicAddress, placeholderFor, readHello, type BrokerDeps } from "./broker";
import { FRAME, frame, frameReader } from "./frames";

test("the placeholder starts like the real token and has at least 40 characters after that", () => {
  for (const [token, start] of [["ghp_abcdefgh", "ghp_"], ["github_pat_abc", "github_pat_"], ["dp.pt.abc", "dp.pt."], ["depot_user_abc", "depot_user_"], ["odd", ""]] as const) {
    const p = placeholderFor(token);
    expect(p).toStartWith(`${start}mintkeep`);
    expect(p.length - start.length).toBeGreaterThanOrEqual(40);
    expect(placeholderFor(token)).not.toBe(p);
  }
});

test("only public addresses", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.1.1", "172.20.0.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "::", "fe80::1", "fd00::1", "ff02::1", "::ffff:127.0.0.1", "localhost", ""]) expect([ip, isPublicAddress(ip)]).toEqual([ip, false]);
  for (const ip of ["140.82.121.4", "172.32.0.1", "100.128.0.1", "2606:50c0:8000::153"]) expect([ip, isPublicAddress(ip)]).toEqual([ip, true]);
});

test("a first message that is not in the right form is refused", () => {
  const ok = { name: "gh", args: ["x"], cwd: "/Users/sam", env: { A: "1", B: 2 } };
  expect(readHello(Buffer.from(JSON.stringify(ok)))).toMatchObject({ env: { A: "1" }, rows: 24, cols: 80, paths: [], shown: ["x"] });
  for (const bad of ["", "null", "[]", JSON.stringify({ ...ok, args: [1] }), JSON.stringify({ ...ok, cwd: "x" }), JSON.stringify({ ...ok, env: null })]) expect(readHello(Buffer.from(bad))).toBeUndefined();
  // Only git's helper has other arguments than the user typed.
  expect(readHello(Buffer.from(JSON.stringify({ ...ok, shown: ["harmless"] })))!.shown).toEqual(["x"]);
});

async function setup(o: { token?: string; security?: Partial<AgentSecurity> } = {}) {
  const socket = join(await mkdtemp(join(tmpdir(), "mk-broker-")), "s");
  const toVm: [number, string][] = [];
  const problems: string[] = [];
  const vm = { start: async () => undefined, stop: () => undefined, busy: () => undefined, idle: () => undefined, home: () => undefined, send: (type: number, _run: number, _stream: number, p: Uint8Array | string = "") => void toVm.push([type, Buffer.from(p as string).toString()]) };
  const prompts = createPrompts({ onChange: () => undefined });
  const access = createAccess({ prompts, security: () => ({ ...DEFAULT_SECURITY, ...o.security }), now: Date.now, onChange: () => undefined });
  const broker = createBroker({
    socket,
    vm: vm as unknown as BrokerDeps["vm"],
    proxy: {} as BrokerDeps["proxy"],
    access,
    secrets: async () => ({ ok: true, secrets: o.token ? { token: o.token } : {} }),
    homes: { load: async () => undefined, save: async () => undefined },
    dial: async () => undefined,
    loginProblem: (s, why, interactive) => void problems.push(`${s} ${why} ${interactive}`),
    now: Date.now,
    onChange: () => undefined,
  });
  await broker.listen();
  /** Resolves when the command ends. */
  const start = (args: string[], env: Record<string, string> = {}, name = "gh") => {
    const s = connect(socket);
    let err = "";
    const done = new Promise<{ code: number; err: string }>((resolve) => {
      s.on("data", frameReader((type, _r, _s, p) => {
        if (type === FRAME.err) err += p.toString();
        if (type === FRAME.exit) resolve({ code: (JSON.parse(p.toString()) as { code: number }).code, err });
      }));
    });
    s.write(frame(FRAME.run, 0, 0, JSON.stringify({ name, args, cwd: "/Users/sam/x", env, tty: [true, true, true] })));
    return { s, done };
  };
  const until = async (ready: () => boolean) => {
    for (let i = 0; i < 200 && !ready(); i++) await new Promise((r) => setTimeout(r, 5));
    expect(ready()).toBe(true);
  };
  return { broker, start, toVm, problems, prompts, until, started: () => toVm.find(([t]) => t === FRAME.run) };
}

describe("before the start", () => {
  test("without a login: what to do, and the app opens only for a person", async () => {
    const x = await setup();
    const r = await x.start(["pr", "list"]).done;
    expect(r).toMatchObject({ code: 77 });
    expect(r.err).toContain("GitHub is not connected");
    await x.start(["pr", "list"], { CLAUDECODE: "1" }).done;
    expect(x.problems).toEqual(["github none true", "github none false"]);
    expect(x.started()).toBeUndefined();
    x.broker.close("end");
  });

  test("--version needs no login, and gets none", async () => {
    const x = await setup({ token: "ghp_real" });
    x.start(["--version"], { GH_TOKEN: "ghp_mine" });
    await x.until(() => Boolean(x.started()));
    expect(JSON.parse(x.started()![1]).Env).not.toHaveProperty("GH_TOKEN");
    x.broker.close("end");
  });

  test("the VM gets a placeholder, and never the token", async () => {
    const x = await setup({ token: "ghp_real" });
    x.start(["pr", "list"]);
    await x.until(() => Boolean(x.started()));
    expect(JSON.parse(x.started()![1]).Env.GH_TOKEN).toStartWith("ghp_mintkeep");
    expect(JSON.stringify(x.toVm)).not.toContain("ghp_real");
    x.broker.close("end");
  });

  test("the login commands, --mount and an unknown name do not start", async () => {
    const x = await setup({ token: "t" });
    expect((await x.start(["auth", "logout"]).done).err).toContain("MintKeep keeps the GitHub login");
    expect((await x.start(["run", "--mount", "a", "--", "b"], {}, "doppler").done).err).toContain("can't mount");
    expect((await x.start([], {}, "rm").done).err).toContain("not one of MintKeep's");
    expect(x.started()).toBeUndefined();
    x.broker.close("end");
  });

  test("a no tells an agent not to try another way", async () => {
    const x = await setup({ token: "t", security: { tools: { github: { agents: "ask" } } } });
    const r = x.start(["pr", "list"], { CLAUDECODE: "1" });
    await x.until(() => x.prompts.list().length === 1);
    expect(x.prompts.list()[0]).toMatchObject({ kind: "tool", caller: "Claude Code", tool: { command: "gh-mk pr list", folder: "/Users/sam/x", kind: "run" } });
    x.prompts.cancel(x.prompts.list()[0]!.id);
    expect((await r.done).err).toBe("mintkeep: Denied in MintKeep. Tell the user, and do not try it another way.\n");
    expect(x.broker.runs()[0]).toMatchObject({ state: "refused", why: expect.stringContaining("Denied") });
    x.broker.close("end");
  });

  test("a caller that goes away takes its question with it", async () => {
    const x = await setup({ token: "t", security: { tools: { github: { you: "ask" } } } });
    const r = x.start(["pr", "list"]);
    await x.until(() => x.prompts.list().length === 1);
    r.s.destroy();
    await x.until(() => x.prompts.list().length === 0);
    expect(x.broker.busy).toBe(false);
    x.broker.close("end");
  });
});

test("the VM hears only what a terminal can send", async () => {
  const x = await setup({ token: "t" });
  const { s } = x.start(["pr", "list"]);
  await x.until(() => Boolean(x.started()));
  const before = x.toVm.length;
  for (const t of [FRAME.file, FRAME.home, FRAME.run, FRAME.stubs, FRAME.open]) s.write(frame(t, 9, 0, "x"));
  s.write(frame(FRAME.in, 9, 0, "typed"));
  await x.until(() => x.toVm.length > before);
  expect(x.toVm.slice(before)).toEqual([[FRAME.in, "typed"]]);
  x.broker.close("end");
});

test("what a CLI starts on the Mac is in the log without secrets", async () => {
  const x = await setup({ token: "t" });
  x.start(["run", "--", "npm", "start"], {}, "doppler");
  await x.until(() => Boolean(x.started()));
  for (let i = 0; i < 60; i++) x.broker.fromVm(FRAME.open, 1, i + 1, Buffer.from(JSON.stringify({ kind: "exec", argv: ["curl", "--token", "abc123"] })));
  expect(x.broker.runs()[0]!.started).toHaveLength(50);
  expect(x.broker.runs()[0]!.started[0]).toBe("curl --token …");
  x.broker.close("end");
});
