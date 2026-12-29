import { describe, expect, test } from "bun:test";
import { DEFAULT_SECURITY, type AgentSecurity } from "../../shared/agentSecurity";
import { TOOL_GRANT_MS } from "../../shared/tools";
import { createPrompts } from "../sessions/prompts";
import { createAccess, verdict, type AccessRun } from "./access";

const tick = () => new Promise((r) => setTimeout(r, 0));

function setup(sec: Partial<AgentSecurity> = {}) {
  let now = 1_000_000;
  let seq = 0;
  const security: AgentSecurity = { ...DEFAULT_SECURITY, ...sec };
  const prompts = createPrompts({ onChange: () => undefined });
  const access = createAccess({ prompts, security: () => security, now: () => now, onChange: () => undefined });
  const run = (o: Partial<AccessRun> = {}): AccessRun => ({ key: `r${++seq}`, about: { service: "github", tool: "gh", command: "gh-mk x", folder: "/Users/sam" }, caller: "Claude Code", unattended: false, waiting: () => undefined, ...o });
  const answer = async (how: string) => {
    await tick();
    return prompts.answer(prompts.list()[0]!.id, how);
  };
  return { access, prompts, run, answer, later: (ms: number) => (now += ms) };
}

test("what each rule says", () => {
  const all = (["allow", "changes", "ask", "deny"] as const).map((r) => (["run", "change", "secret"] as const).map((k) => verdict(r, k)).join(" "));
  expect(all).toEqual(["yes yes yes", "yes ask ask", "ask yes yes", "no no no"]);
});

describe("an answer", () => {
  test("once counts for this command only", async () => {
    const { access, prompts, run, answer } = setup();
    const a = run();
    const first = access.check(a, "change", "x");
    await answer("once");
    expect(await first).toEqual({ ok: true, asked: true });
    expect(await access.check(a, "change", "y")).toEqual({ ok: true, asked: true });
    void access.check(run(), "change", "x");
    await tick();
    expect(prompts.list()).toHaveLength(1);
  });

  test("an hour covers this caller and service, and answers the ones that wait", async () => {
    const { access, prompts, run, answer, later } = setup();
    const waiting = [run(), run()].map((r) => access.check(r, "change", "x"));
    const other = run({ caller: "Codex" });
    void access.check(other, "change", "x");
    await tick();
    expect(prompts.list()).toHaveLength(3);
    await answer("hour");
    expect((await Promise.all(waiting)).every((r) => r.ok)).toBe(true);
    expect(prompts.list().map((p) => p.caller)).toEqual(["Codex"]);
    access.ended(other);
    expect(await access.check(run(), "secret", "x")).toMatchObject({ ok: true });
    later(TOOL_GRANT_MS + 1);
    expect(access.grants()).toEqual([]);
    expect(await access.check(run({ unattended: true }), "change", "x")).toMatchObject({ ok: false });
  });

  test("no counts for the rest of the command", async () => {
    const { access, prompts, run } = setup();
    const a = run();
    const first = access.check(a, "change", "x");
    await tick();
    prompts.cancel(prompts.list()[0]!.id);
    expect(await first).toEqual({ ok: false, message: "Denied in MintKeep." });
    expect(await access.check(a, "change", "x")).toMatchObject({ ok: false });
    expect(prompts.list()).toEqual([]);
  });

  test("another word is not an answer", async () => {
    const { access, prompts, run, answer } = setup();
    void access.check(run(), "change", "x");
    expect(await answer("forever")).toMatchObject({ ok: false });
    expect(prompts.list()).toHaveLength(1);
  });
});

test("with a grant per chat, another chat asks again", async () => {
  const { access, run, answer } = setup({ perChat: true });
  const first = access.check(run({ chat: "one" }), "change", "x");
  await answer("hour");
  await first;
  expect(await access.check(run({ chat: "one", unattended: true }), "change", "x")).toMatchObject({ ok: true });
  expect(await access.check(run({ chat: "two", unattended: true }), "change", "x")).toMatchObject({ ok: false });
});

test("a grant for an agent is not one for a command without an agent, and clear ends it", async () => {
  const { access, run, answer } = setup({ tools: { github: { you: "changes" } } });
  const first = access.check(run(), "change", "x");
  await answer("hour");
  await first;
  expect(await access.check(run({ caller: undefined, unattended: true }), "change", "x")).toMatchObject({ ok: false });
  access.clear("depot");
  expect(access.grants()).toHaveLength(1);
  access.clear("github");
  expect(access.grants()).toEqual([]);
});
