// Who may do what, with the real CLIs: the rules, the questions, the login and the lock.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { exec, startTools, testcli, TESTCLI_FILE, TOKENS, type Started } from "./lib";

const AGENT = { CLAUDECODE: "1" };
let t: Started;
beforeAll(async () => {
  t = await startTools({ tools: { testcli: testcli() }, vm: { extraFiles: [TESTCLI_FILE] } });
});
afterAll(() => t.stop());
beforeEach(async () => {
  t.answers(() => "once");
  t.asked.length = 0;
  t.fakes.seen.length = 0;
  for (const g of (await t.tools.state()).grants) await t.tools.api.endToolGrant({ id: g.id });
});

const issue = (title: string) => ["issue", "create", "-R", "acme/demo", "-t", title, "-b", ""];

describe("agents", () => {
  test("a read goes on without a question", async () => {
    const r = await t.run("gh-mk", ["issue", "list", "-R", "acme/demo"], { env: AGENT });
    expect(r.code).toBe(0);
    expect(t.asked).toEqual([]);
    expect((await t.lastRun()).caller).toBe("Claude Code");
  });
  test("a change asks once, and shows the command, the folder and the request", async () => {
    const r = await t.run("gh-mk", issue("From an agent"), { env: AGENT });
    expect(r.code).toBe(0);
    expect(t.asked).toHaveLength(1);
    expect(t.asked[0]!.tool).toMatchObject({ service: "github", kind: "change", what: "GraphQL IssueCreate", command: "gh-mk issue create -R acme/demo -t 'From an agent' -b ''", folder: t.work });
    expect((await t.lastRun()).approved).toBe("asked");
  });
  test("a no reaches the CLI as an error of GitHub, and the request never leaves", async () => {
    t.answers(() => "deny");
    const r = await t.run("gh-mk", issue("Denied"), { env: AGENT });
    expect(r.code).toBe(1);
    expect(r.err).toContain("MintKeep: Denied in MintKeep.");
    expect(r.err).toContain("Tell the user, and do not try it another way.");
    expect(t.asked).toHaveLength(1);
    expect((await t.run("gh-mk", ["issue", "list", "-R", "acme/demo"])).out).not.toContain("Denied");
  });
  test("an hour covers the next commands of this agent, not of another one", async () => {
    t.answers(() => "hour");
    await t.run("gh-mk", issue("One"), { env: AGENT });
    await t.run("gh-mk", issue("Two"), { env: AGENT });
    expect(t.asked).toHaveLength(1);
    await t.run("gh-mk", issue("Three"), { env: { CURSOR_AGENT: "1" } });
    expect(t.asked).toHaveLength(2);
    expect((await t.tools.state()).grants).toHaveLength(2);
  });
  test("a push asks, a fetch does not", async () => {
    expect((await t.run("git-mk", ["clone", "-q", "https://github.com/acme/demo", "pushed"], { env: AGENT })).code).toBe(0);
    expect(t.asked).toEqual([]);
    const cwd = join(t.work, "pushed");
    await exec("/usr/bin/git", ["-c", "user.name=a", "-c", "user.email=a@example.invalid", "commit", "-q", "--allow-empty", "-m", "x"], { cwd, env: t.env });
    const r = await t.run("git-mk", ["push", "-q", "origin", "main"], { cwd, env: AGENT });
    expect(r.code).toBe(0);
    expect(t.asked.map((p) => [p.tool!.command, p.tool!.what])).toEqual([["git-mk push -q origin main", "Push to acme/demo"]]);
  });
  test("a secret of Doppler asks, the list of projects does not", async () => {
    await t.run("doppler-mk", ["projects"], { env: AGENT });
    expect(t.asked).toEqual([]);
    const r = await t.run("doppler-mk", ["secrets", "get", "STRIPE_KEY", "--plain", "-p", "shop", "-c", "dev"], { env: AGENT });
    expect(r.out.trim()).toBe("fixture-stripe-dev");
    expect(t.asked.map((p) => p.tool!.what)).toEqual(["The secrets of shop/dev"]);
  });
  test("tricks that make a secret or a change look like a read ask too", async () => {
    t.answers(() => "deny");
    const r = await t.run("doppler-mk", ["secrets", "get", "STRIPE_KEY", "--plain", "-p", "shop", "-c", "dev", "--api-host", "https://api.doppler.com/"], { env: AGENT });
    expect([r.code === 0, r.out]).toEqual([false, ""]);
    await t.run("gh-mk", ["api", "-H", "X-HTTP-Method-Override: DELETE", "repos/acme/demo"], { env: AGENT });
    expect(t.asked.map((p) => p.tool!.what)).toEqual(["The secrets of shop/dev", "GET /repos/acme/demo"]);
    expect(t.fakes.seen).toEqual([]);
  });
  test("a new Depot project asks, the list does not", async () => {
    await t.run("depot-mk", ["projects", "list"], { env: AGENT });
    expect(t.asked).toEqual([]);
    await t.run("depot-mk", ["projects", "create", "made", "--organization", "org_fixture"], { env: AGENT });
    expect(t.asked.map((p) => p.tool!.what)).toEqual(["CreateProject"]);
  });
  test("unattended: no question, an answer at once", async () => {
    const r = await t.run("gh-mk", issue("Nobody there"), { env: { ...AGENT, MINTKEEP_UNATTENDED: "1" } });
    expect(r.code).toBe(1);
    expect(r.err).toContain("the command runs unattended");
    expect(t.asked).toEqual([]);
  });
  test("a command that ends takes its question away", async () => {
    t.answers(() => "wait");
    const p = spawn(join(t.bin, "gh-mk"), issue("Gone"), { cwd: t.work, env: { ...t.env, ...AGENT }, stdio: "ignore" });
    while (!t.prompts.list().length) await Bun.sleep(20);
    p.kill("SIGKILL");
    while (t.prompts.list().length) await Bun.sleep(20);
    expect((await t.lastRun()).code).toBe(137);
  });
});

describe("rules", () => {
  test("the user's own commands do not ask", async () => {
    expect((await t.run("gh-mk", issue("Mine"))).code).toBe(0);
    expect(t.asked).toEqual([]);
  });
  test("deny: the command does not start", async () => {
    const s = await startTools({ rules: { github: { agents: "deny" }, doppler: { agents: "ask" } } });
    const r = await s.run("gh-mk", ["issue", "list", "-R", "acme/demo"], { env: AGENT });
    expect([r.code, r.err]).toEqual([77, "mintkeep: Denied in MintKeep. Tell the user, and do not try it another way.\n"]);
    expect(s.fakes.seen).toEqual([]);
    expect((await s.lastRun()).state).toBe("refused");
    // ask: one question before the start, and no more after that.
    expect((await s.run("doppler-mk", ["secrets", "-p", "shop", "-c", "dev"], { env: AGENT })).code).toBe(0);
    expect(s.asked.map((p) => p.tool!.kind)).toEqual(["run"]);
    // --version needs no answer.
    expect((await s.run("gh-mk", ["--version"], { env: AGENT })).code).toBe(0);
    s.stop();
  });
});

describe("the login", () => {
  test("a command without a login says what to do, and opens the app only for a person", async () => {
    const s = await startTools({ connected: false });
    const r = await s.run("gh-mk", ["pr", "list", "-R", "acme/demo"]);
    expect([r.code, r.err]).toEqual([77, "mintkeep: GitHub is not connected. Open MintKeep, then CLI tools, and connect it.\n"]);
    expect(s.wantLogin).toEqual([]);
    await s.tty([["expect", "not connected"]], ["gh-mk", "pr", "list", "-R", "acme/demo"], AGENT);
    expect(s.wantLogin).toEqual([]);
    await s.tty([["expect", "not connected"]], ["gh-mk", "pr", "list", "-R", "acme/demo"]);
    await s.tty([["expect", "keeps the Doppler login"]], ["doppler-mk", "login"]);
    expect(s.wantLogin).toEqual(["github", "doppler"]);
    expect((await s.run("gh-mk", ["--version"])).code).toBe(0);
    s.stop();
  });
  test("the login commands of a CLI do not touch the login or the user's git settings", async () => {
    const r = await t.run("gh-mk", ["auth", "setup-git"]);
    expect([r.code, r.err]).toEqual([77, "mintkeep: MintKeep keeps the GitHub login. Change it in the MintKeep app, under CLI tools.\n"]);
    expect(existsSync(join(t.home, ".gitconfig"))).toBe(false);
  });
  test("move takes the login of the CLI on this computer", async () => {
    const s = await startTools({ connected: false });
    expect(await s.tools.api.moveToolLogin({ service: "github" })).toEqual({ ok: true, who: "octocat" });
    expect(await s.tools.api.moveToolLogin({ service: "doppler" })).toEqual({ ok: true, who: "Acme" });
    expect((await s.tools.api.moveToolLogin({ service: "depot" })).ok).toBe(false);
    expect((await s.run("gh-mk", ["api", "user", "-q", ".login"])).out).toBe("octocat\n");
    s.stop();
  });
  test("a token that GitHub no longer accepts shows in the app", async () => {
    const s = await startTools({ connected: false });
    await s.tools.api.connectTool({ service: "github", token: TOKENS.github });
    await s.vault.setTools({ ...(await s.vault.getTools())!, logins: { github: "ghp_oldoldoldoldoldoldoldoldoldoldoldold01" } });
    await s.tools.locked();
    const r = await s.run("gh-mk", ["api", "user"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("mintkeep: GitHub did not accept the login. Connect it again in MintKeep.");
    expect((await s.tools.state()).logins.github?.refused).toBe(true);
    s.stop();
  });
  test("a locked vault asks for the password, with the command that waits", async () => {
    const s = await startTools({ locked: true });
    expect((await s.run("gh-mk", ["api", "user"], { env: AGENT })).code).toBe(0);
    expect(s.asked.map((p) => [p.kind, p.command, p.caller])).toEqual([["unlock", "gh-mk api user", "Claude Code"]]);
    expect((await s.run("gh-mk", ["api", "user"])).code).toBe(0);
    expect(s.asked).toHaveLength(1);
    s.vault.lock();
    s.tools.locked();
    const no = await s.run("gh-mk", ["api", "user"], { env: { MINTKEEP_UNATTENDED: "1" } });
    expect([no.code, no.err]).toEqual([77, "mintkeep: The vault is locked, and the command runs unattended.\n"]);
    await s.run("gh-mk", ["api", "user"]);
    expect(s.asked).toHaveLength(2);
    s.stop();
  });
});

describe("the settings of a CLI", () => {
  test("they stay after the VM stops, encrypted, and each CLI sees its own", async () => {
    expect((await t.run("gh-mk", ["config", "set", "editor", "my-editor"])).code).toBe(0);
    expect((await t.run("gh-mk", ["alias", "set", "mine", "issue list -R acme/demo"])).code).toBe(0);
    expect((await t.run("doppler-mk", ["configure", "set", "project", "shop"])).code).toBe(0);
    await t.tools.api.stopToolVm();
    expect((await t.run("gh-mk", ["config", "get", "editor"])).out).toBe("my-editor\n");
    expect((await t.run("gh-mk", ["mine"])).code).toBe(0);
    expect((await t.run("doppler-mk", ["configure", "get", "project", "--plain"])).out.trim()).toBe("shop");
    const dir = join(t.dataDir, "tool-homes");
    for (const f of readdirSync(dir)) expect(readFileSync(join(dir, f)).includes("my-editor")).toBe(false);
    expect(existsSync(join(t.home, ".config/gh"))).toBe(false);
    expect(existsSync(join(t.home, ".doppler"))).toBe(false);
  });
  test("they go away with the login", async () => {
    expect((await t.tools.api.disconnectTool({ service: "doppler" })).ok).toBe(true);
    expect(existsSync(join(t.dataDir, "tool-homes/doppler.home"))).toBe(false);
    expect((await t.tools.state()).logins.doppler).toBeUndefined();
    await t.tools.api.connectTool({ service: "doppler", token: TOKENS.doppler });
    expect((await t.run("doppler-mk", ["configure", "get", "project", "--plain"])).out.trim()).toBe("");
  });
});
