// Never real AWS or the user's files.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fixtureEnv, ROOT, stubAws } from "../../scripts/fixtureEnv";
import { FIXTURE_VAULT_PASSWORD } from "../../scripts/makeFixtureVault";
import { AGENT_ACTIONS } from "../shared/agentActions";
import { openedIn, promptWaiter, runTool } from "./backendTestKit";
import { createBackend, type Backend, type BackendOptions } from "./backend";
import { fixtureIo } from "./fixtureIo";
import { AlreadyRunningError } from "./ipc/server";

const KDF = { name: "scrypt" as const, N: 2 ** 10, r: 8, p: 1 };
const open: { backend: Backend; close?: () => Promise<void> }[] = [];

afterEach(async () => {
  for (const o of open.splice(0)) {
    o.backend.shell.dispose();
    await o.close?.();
  }
});

/** A backend on this env's data folder (a second call = a second copy of the app). */
function makeBackend(env: ReturnType<typeof fixtureEnv>, promptAlert?: BackendOptions["promptAlert"]) {
  return createBackend({
    mode: "fixture",
    env,
    home: "/nowhere",
    platform: process.platform,
    ...fixtureIo(env),
    kdf: KDF,
    promptAlert,
    cliTarget: { bun: process.execPath, script: join(ROOT, "src/cli/main.ts") },
  });
}

/** `scoped` is the app's default. Off for the tests that use profiles' own credentials. */
async function setup({
  ipc = false,
  scoped = false,
  envExtra = {},
  promptAlert,
}: { ipc?: boolean; scoped?: boolean; envExtra?: Record<string, string>; promptAlert?: BackendOptions["promptAlert"] } = {}) {
  const env = fixtureEnv({ PATH: process.env.PATH, MINTKEEP_FIREFOX: "/nowhere/firefox", ...envExtra }, await mkdtemp(join(tmpdir(), "mk-agents-")));
  const backend = makeBackend(env, promptAlert);
  // The rules live in the vault: unlock it for the change, which also reads them, so requests don't stop for an
  // unlock first. It locks again after the change ("after each use", set below).
  const secure = async (change: Parameters<Backend["changeAgentSecurity"]>[0]["change"]) => {
    const locked = (await backend.getState()).vault.status === "locked";
    const saving = backend.changeAgentSecurity({ change });
    if (locked) {
      await prompt("unlock");
      expect(await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD })).toEqual({ ok: true });
    }
    return saving;
  };
  const entry: (typeof open)[number] = { backend };
  open.push(entry);
  if (ipc) entry.close = (await backend.shell.startIpc()).close;
  const prompt = promptWaiter(backend);
  expect(await secure({ kind: "scopedOnly", on: scoped })).toEqual({ ok: true });
  expect(await backend.setAutoLock({ minutes: 0 })).toEqual({ ok: true });
  const rules = async (profiles: Record<string, "allow" | "ask" | "deny">, agentDefault?: "allow" | "ask" | "deny") => {
    for (const [name, rule] of Object.entries(profiles)) expect(await secure({ kind: "rule", target: { scope: "profile", name }, rule })).toEqual({ ok: true });
    if (agentDefault) expect(await secure({ kind: "rule", target: { scope: "default" }, rule: agentDefault })).toEqual({ ok: true });
  };
  const tool = join(env.MINTKEEP_BIN_DIR, process.platform === "win32" ? "mintkeep.cmd" : "mintkeep");
  /** Async, because this process answers the command. */
  const run = (args: string[], extra: Record<string, string> = { CLAUDECODE: "1" }) => runTool(tool, args, extra);
  const opened = openedIn(env);
  return { env, backend, prompt, rules, secure, run, opened };
}

describe("agents (fixture mode)", () => {
  test("list: every profile, its rule and state; nothing secret", async () => {
    const { backend } = await setup();
    const r = await backend.shell.handleIpc({ op: "list" });
    if (!r.ok || !("agentProfiles" in r)) throw new Error("no list");
    const byName = new Map(r.agentProfiles.map((p) => [p.name, p]));
    expect(byName.get("prod-admin")).toMatchObject({ access: "ask", credentials: "signed-out", next: expect.any(String) });
    expect(byName.get("dev-user")).toMatchObject({ credentials: "needs-unlock" });
    const text = JSON.stringify(r);
    for (const s of ["SecretAccessKey", "SessionToken", "aws_secret_access_key", "fixture-fake"]) expect(text).not.toContain(s);
  });

  test("request through the shim: the agent prompt, then unlock and MFA; the agent gets the status, never the keys", async () => {
    const { backend, prompt, run } = await setup({ ipc: true });
    const req = run(["request", "--profile", "dev-user", "--reason", "Check the Lambda logs", "--json"]);
    const ask = await prompt("agent");
    expect(ask).toMatchObject({ profile: "dev-user", caller: "Claude Code", reason: "Check the Lambda logs" });
    expect(await backend.answerAgentPrompt({ id: ask.id, grant: "once" })).toEqual({ ok: true });
    await prompt("unlock");
    await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD });
    await backend.answerMfa({ id: (await prompt("mfa")).id, code: "123456" });
    const r = await req;
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ name: "dev-user", access: "granted", credentials: "live", useProfile: "dev-user" });
    expect(r.stdout + r.stderr).not.toMatch(/SessionToken|SecretAccessKey|ASIA/);

    const creds = await run(["credential-process", "--profile", "dev-user"]);
    expect(creds.code).toBe(0);
    expect(JSON.parse(creds.stdout)).toMatchObject({ Version: 1, SessionToken: expect.any(String) });

    await backend.lockVault();
    const again = run(["credential-process", "--profile", "dev-user"]);
    await backend.cancelPrompt({ id: (await prompt("agent")).id });
    const denied = await again;
    expect(denied.code).toBe(3);
    expect(denied.stderr).toContain("MintKeep: The user said no");
  });

  test("Deny: request exits 3 and credential_process is refused for the agent, not for the user", async () => {
    const { backend, prompt, rules, run } = await setup({ ipc: true });
    await rules({ "dev-user": "deny" });
    const r = await run(["request", "--profile", "dev-user"]);
    expect(r.code).toBe(3);
    expect(r.stderr).toContain("doesn't allow agents");
    expect((await run(["credential-process", "--profile", "dev-user"])).stderr).toContain("doesn't allow agents");
    const mine = run(["credential-process", "--profile", "dev-user"], {});
    await backend.cancelPrompt({ id: (await prompt("unlock")).id });
    expect((await mine).stderr).toContain("Unlock cancelled");
  });

  // The sign-in-and-retry path is covered in agents.test.ts and the E2E: the stub `aws` doesn't need a token.
  test("Allow on an SSO profile: the session starts, the others stay as they were", async () => {
    const { backend, rules, run } = await setup({ ipc: true });
    await rules({}, "allow");
    const r = await run(["request", "--profile", "prod-admin", "--json"]);
    expect(r.stderr).toBe("");
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ name: "prod-admin", access: "allowed", credentials: "live", useProfile: "prod-admin" });
    const s = await backend.shell.handleIpc({ op: "profile-status", profile: "staging-dev" });
    expect(s).toMatchObject({ ok: true, agentProfile: { access: "allowed", credentials: "signed-out", next: expect.any(String) } });
  });

  test("an agent's console and request write no \"export as\" profile; the user's console does", async () => {
    const { env, backend, prompt, rules, run } = await setup({ ipc: true });
    const saving = backend.setExportAs({ profile: "staging-dev", name: "staging-tmp" });
    await prompt("unlock");
    await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD });
    expect(await saving).toMatchObject({ ok: true });
    await rules({ "staging-dev": "allow" });
    const exported = async () => (await readFile(env.AWS_SHARED_CREDENTIALS_FILE!, "utf8")).includes("[staging-tmp]");
    expect(await backend.shell.handleIpc({ op: "open-console", profile: "staging-dev", caller: "Claude Code" })).toMatchObject({ ok: true });
    expect((await run(["request", "--profile", "staging-dev"])).code).toBe(0);
    expect(await exported()).toBe(false);
    expect(await backend.openConsole({ profile: "staging-dev" })).toMatchObject({ ok: true, exportedAs: "staging-tmp" });
    expect(await exported()).toBe(true);
  });

  test("switching scoped only on ends the whole-profile grants at once; a long reason is cut, not refused", async () => {
    const { backend, prompt, secure, run } = await setup({ ipc: true });
    const req = run(["request", "--profile", "prod-admin", "--reason", "x".repeat(2000)]);
    await backend.answerAgentPrompt({ id: (await prompt("agent")).id, grant: "hour" });
    expect((await req).code).toBe(0);
    expect((await backend.getState()).agents.grants).toHaveLength(1);
    expect(await secure({ kind: "scopedOnly", on: true })).toEqual({ ok: true });
    expect((await backend.getState()).agents.grants).toEqual([]);
  });

  test("stopping the profile's session ends the agent's grant on it", async () => {
    const { backend, prompt, run } = await setup({ ipc: true });
    const req = run(["request", "--profile", "prod-admin", "--json"]);
    await backend.answerAgentPrompt({ id: (await prompt("agent")).id, grant: "once" });
    expect((await req).code).toBe(0);
    const status = () => backend.shell.handleIpc({ op: "profile-status", profile: "prod-admin", caller: "Claude Code" });
    expect(await status()).toMatchObject({ ok: true, agentProfile: { access: "granted" } });
    expect(await backend.stopSession({ profile: "prod-admin" })).toEqual({ ok: true });
    expect(await status()).toMatchObject({ ok: true, agentProfile: { access: "ask" } });
    // Deleting the profile ends them too: a new profile of that name doesn't inherit them.
    const again = run(["request", "--profile", "prod-admin", "--json"]);
    await backend.answerAgentPrompt({ id: (await prompt("agent")).id, grant: "once" });
    expect((await again).code).toBe(0);
    expect(await backend.deleteProfile({ name: "prod-admin" })).toMatchObject({ ok: true });
    expect((await backend.getState()).agents.grants).toEqual([]);
  });

  test("per-chat grants through the shim: another chat asks again; changing the setting ends every grant", async () => {
    const { backend, prompt, run, secure } = await setup({ ipc: true });
    const chat = (id: string) => ({ CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: id });
    const req = run(["request", "--profile", "prod-admin", "--json"], chat("chat-1"));
    await backend.answerAgentPrompt({ id: (await prompt("agent")).id, grant: "hour" });
    expect((await req).code).toBe(0);
    const access = async (id: string) => JSON.parse((await run(["status", "--profile", "prod-admin", "--json"], chat(id))).stdout).access;
    expect(await access("chat-1")).toBe("granted");
    expect(await access("chat-2")).toBe("ask");
    expect((await backend.getState()).agents.grants).toMatchObject([{ caller: "Claude Code", chat: "chat-1" }]);
    expect(await secure({ kind: "perChat", on: false })).toEqual({ ok: true });
    expect((await backend.getState()).agents.grants).toEqual([]);
    expect((await backend.getState()).agents.security?.perChat).toBe(false);
  });

  test("a policy through the shim: the prompt shows it, a covered request is reused, wildcard actions are held", async () => {
    const { backend, prompt, rules, run } = await setup({ ipc: true });
    await rules({ "staging-dev": "allow" });
    const read = { Statement: [{ Effect: "Allow", Action: ["s3:ListBucket", "s3:GetObject"], Resource: ["arn:aws:s3:::logs", "arn:aws:s3:::logs/*"] }] };
    const list = { Statement: [{ Effect: "Allow", Action: "s3:ListBucket", Resource: "arn:aws:s3:::logs" }] };
    // cmd.exe cuts an argument at a newline, so through mintkeep.cmd an inline policy must be one line (a file works).
    const indent = process.platform === "win32" ? 0 : 2;
    const first = run(["request", "--profile", "prod-admin", "--reason", "Read the logs", "--policy", JSON.stringify(read, null, indent), "--json"]);
    const ask = await prompt("agent");
    expect(JSON.parse(ask.policy!)).toEqual({ ...read, Version: "2012-10-17" });
    expect(await backend.answerAgentPrompt({ id: ask.id, grant: "once" })).toEqual({ ok: true });
    const r = await first;
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ name: "prod-admin", access: "granted", grantedPolicy: { ...read, Version: "2012-10-17" } });

    const again = await run(["request", "--profile", "prod-admin", "--policy", JSON.stringify(list)]);
    expect(again.code).toBe(0);
    expect(again.stdout).toContain("your grant already covers this, nobody was asked");
    expect((await backend.getState()).prompts).toEqual([]);

    const star = run(["request", "--profile", "staging-dev", "--policy", JSON.stringify({ Statement: [{ Effect: "Allow", Action: "s3:*", Resource: "*" }] })]);
    const held = await prompt("agent");
    expect(held).toMatchObject({ profile: "staging-dev" });
    await backend.cancelPrompt({ id: held.id });
    const refused = await star;
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("name each action the task needs");
    expect(r.stdout + again.stdout + refused.stderr).not.toMatch(/SessionToken|SecretAccessKey|ASIA/);
  });

  test("scoped only: a policy is needed; the companion profile gets scoped credentials through the stub aws", async () => {
    const { env, backend, prompt, run } = await setup({ ipc: true, scoped: true });
    const none = await run(["request", "--profile", "prod-admin"]);
    expect(none.code).toBe(1);
    expect(none.stderr).toContain("scoped credentials only");

    const read = { Statement: [{ Effect: "Allow", Action: "s3:ListBucket", Resource: "arn:aws:s3:::logs" }] };
    const req = run(["request", "--profile", "prod-admin", "--reason", "List the logs", "--policy", JSON.stringify(read), "--json"]);
    await backend.answerAgentPrompt({ id: (await prompt("agent")).id, grant: "once" });
    const r = await req;
    expect(r.stderr).toBe("");
    expect(JSON.parse(r.stdout)).toMatchObject({ name: "prod-admin", useProfile: "prod-admin.agent" });
    const config = await readFile(env.AWS_CONFIG_FILE, "utf8");
    expect(config).toContain("[profile prod-admin.agent]");
    expect(config).toMatch(/credential_process = \S*mintkeep(\.cmd")? credential-process --profile prod-admin --scoped/);
    const list = await backend.shell.handleIpc({ op: "list" });
    expect(list.ok && "agentProfiles" in list && list.agentProfiles.map((p) => p.name)).not.toContain("prod-admin.agent");

    // The agent's AWS CLI on the companion: the stub runs our credential_process like botocore, and gets scoped keys.
    const aws = Bun.spawn([stubAws(), "configure", "export-credentials", "--profile", "prod-admin.agent", "--format", "process"], {
      env: { ...env, CLAUDECODE: "1" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err] = await Promise.all([new Response(aws.stdout).text(), new Response(aws.stderr).text()]);
    expect(err).toBe("");
    expect(JSON.parse(out).AccessKeyId).toStartWith("ASIASCOP");
    const { agents } = await backend.getState();
    expect(agents.requests.map((x) => x.via)).toEqual(["request"]);
    expect(agents.grants[0]).toMatchObject({ caller: "Claude Code", usedAt: expect.any(String) });

    const own = await run(["credential-process", "--profile", "dev-user"]);
    expect(own.code).toBe(3);
    expect(own.stderr).toContain("--profile dev-user.agent");
    const codex = await run(["credential-process", "--profile", "prod-admin", "--scoped"], { CODEX_SANDBOX: "seatbelt" });
    expect(codex.code).toBe(3);
    expect(codex.stderr).toContain("no live grant");
  });

  test("a role without sts:GetScopedCredentials, or an AWS CLI without the command: the agent hears why", async () => {
    const read = JSON.stringify({ Statement: [{ Effect: "Allow", Action: "s3:ListBucket", Resource: "arn:aws:s3:::logs" }] });
    for (const [extra, said] of [
      [{ MINTKEEP_FIXTURE_SCOPED_DENY: "1" }, "sts:GetScopedCredentials"],
      [{ MINTKEEP_FIXTURE_SCOPED_OLD: "1" }, "too old for scoped credentials"],
    ] as const) {
      const { rules, run, backend } = await setup({ ipc: true, scoped: true, envExtra: extra });
      await rules({ "prod-admin": "allow" });
      const r = await run(["request", "--profile", "prod-admin", "--policy", read]);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain(said);
      const { agents } = await backend.getState();
      expect(agents.requests.map((x) => x.decision)).toEqual(["failed"]);
      expect(agents.grants).toEqual([]);
    }
  });

  test("console opens for the user, on a catalogue service; an unknown profile is not_found", async () => {
    const { rules, run, opened } = await setup({ ipc: true });
    await rules({}, "allow");
    const r = await run(["console", "--profile", "staging-dev", "--service", "lambda"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe("Opened the AWS console for staging-dev in the user's browser.\n");
    const urls = await opened();
    expect(urls.length).toBe(1);
    expect(decodeURIComponent(urls[0]!)).toContain("lambda/home?region=us-east-1");
    const missing = await run(["status", "--profile", "nope"]);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain(`There's no profile "nope"`);
  });
});

const toolPath = (env: { MINTKEEP_BIN_DIR: string }) => join(env.MINTKEEP_BIN_DIR, process.platform === "win32" ? "mintkeep.cmd" : "mintkeep");

describe("MCP server through the shim", () => {
  const mcp = async (tool: string, messages: object[], extra: Record<string, string> = {}) => {
    const proc = Bun.spawn([tool, "mcp"], { env: { PATH: process.env.PATH, ...extra }, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    for (const m of messages) proc.stdin.write(JSON.stringify(m) + "\n");
    await proc.stdin.end();
    const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    expect(await proc.exited).toBe(0);
    expect(err).toBe("");
    return out.trim().split("\n").map((l) => JSON.parse(l) as { id?: number; result?: Record<string, unknown>; error?: unknown });
  };
  const hello = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-code", version: "2.0.0" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
  ];
  const call = (id: number, name: string, args: object = {}) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });

  test("handshake, tools, a Deny and an Allow; the requests show up with the client's name; no secrets", async () => {
    const { env, backend, rules } = await setup({ ipc: true });
    await rules({ "dev-user": "deny", "prod-admin": "allow" });
    const out = await mcp(toolPath(env), [
      ...hello,
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      call(3, "list_profiles"),
      call(4, "request_access", { profile: "dev-user", reason: "Check the Lambda logs" }),
      call(5, "request_access", { profile: "prod-admin", reason: "Read the alarms" }),
    ]);
    const byId = new Map(out.map((m) => [m.id, m]));
    expect(byId.get(1)?.result).toMatchObject({ protocolVersion: "2025-06-18", serverInfo: { name: "mintkeep" } });
    expect((byId.get(2)?.result?.tools as unknown[]).length).toBe(4 + AGENT_ACTIONS.length);
    const list = byId.get(3)?.result as { structuredContent: { profiles: { name: string }[] } };
    expect(list.structuredContent.profiles.map((p) => p.name)).toContain("dev-user");
    expect(byId.get(4)?.result).toMatchObject({ isError: true });
    expect(JSON.stringify(byId.get(4))).toContain("doesn't allow agents");
    expect(byId.get(5)?.result).toMatchObject({ structuredContent: { name: "prod-admin", access: "allowed", credentials: "live", useProfile: "prod-admin" } });
    expect(JSON.stringify(out)).not.toMatch(/SecretAccessKey|SessionToken|aws_secret_access_key|ASIA|fixture-fake/i);
    const requests = (await backend.getState()).agents.requests;
    expect(requests.map((r) => [r.profile, r.caller, r.decision]).sort()).toEqual([
      ["dev-user", "Claude Code", "denied"],
      ["prod-admin", "Claude Code", "allowed"],
    ]);
  });

  test("actions: a bookmark is saved and listed; a role change on an Allow profile is refused; Activity shows both", async () => {
    const { env, backend, rules } = await setup({ ipc: true });
    await rules({ "prod-admin": "allow" });
    const asked = { user_request: "bookmark the Lambda console" };
    const out = await mcp(toolPath(env), [
      ...hello,
      call(2, "save_bookmark", { name: "Lambda", url: "https://us-east-1.console.aws.amazon.com/lambda/home", ...asked }),
      call(4, "update_profile", { profile: "prod-admin", set: { sso_role_name: "Admin" }, ...asked }),
    ]);
    const byId = new Map(out.map((m) => [m.id, m]));
    expect(byId.get(2)?.result).toMatchObject({ structuredContent: { ok: true, bookmark: { name: "Lambda" } } });
    // Tool calls run side by side: list in a second run, after the save.
    const listed = (await mcp(toolPath(env), [...hello, call(3, "list_bookmarks")])).find((m) => m.id === 3);
    expect((listed?.result as { structuredContent: { bookmarks: { name: string }[] } }).structuredContent.bookmarks.map((b) => b.name)).toContain("Lambda");
    expect(byId.get(4)?.result).toMatchObject({ isError: true });
    expect(JSON.stringify(byId.get(4))).toContain("only the user can make this change");
    const edits = (await backend.getState()).agents.edits;
    expect(edits.map((e) => [e.what, e.result, e.caller]).sort()).toEqual([
      ['Added bookmark "Lambda"', "done", "Claude Code"],
      ["Edited prod-admin", "refused", "Claude Code"],
    ]);
  });

  test("the app not running: a tool error that says so, not a crash", async () => {
    const { env } = await setup();
    await setupShim(env);
    const out = await mcp(toolPath(env), [...hello, call(2, "list_profiles")]);
    const list = out.find((m) => m.id === 2);
    expect(list?.result).toMatchObject({ isError: true });
    expect(JSON.stringify(list)).toContain("isn't running");
  });
});

async function setupShim(env: { MINTKEEP_BIN_DIR: string; MINTKEEP_DATA_DIR: string }) {
  const { installCliTool } = await import("./cliTool");
  await installCliTool(toolPath(env), process.platform, { bun: process.execPath, script: join(ROOT, "src/cli/main.ts"), dataDir: env.MINTKEEP_DATA_DIR });
}

describe("one copy at a time", () => {
  test("a second copy is refused before it touches the command, and brings the running copy to the front", async () => {
    const { env, backend } = await setup({ ipc: true });
    const shim = await readFile(toolPath(env), "utf8");
    const events: boolean[] = [];
    backend.onChange((e) => events.push(e.attention));
    const second = makeBackend(env);
    try {
      await writeFile(toolPath(env), shim + "# untouched\n");
      await expect(second.shell.startIpc()).rejects.toBeInstanceOf(AlreadyRunningError);
      expect(await readFile(toolPath(env), "utf8")).toBe(shim + "# untouched\n");
      expect(await second.shell.showRunningCopy()).toBe(true);
      expect(events).toContain(true);
    } finally {
      second.shell.dispose();
    }
  });

  test("nothing running: showRunningCopy says so", async () => {
    const { backend } = await setup();
    expect(await backend.shell.showRunningCopy()).toBe(false);
  });
});

describe("texts for agents: setup prompts, `mintkeep setup`", () => {
  test("`mintkeep setup …` prints what the prompts install; the guard hook it prints blocks through the shim", async () => {
    const { env, run, backend } = await setup({ ipc: true });
    const tool = toolPath(env);
    const skill = await run(["setup", "skill"]);
    expect(skill.code).toBe(0);
    expect(skill.stdout.startsWith("---\nname: mintkeep\n")).toBe(true);
    expect(skill.stdout).toContain(`\`${tool}\``);
    expect(JSON.parse((await run(["setup", "mcp"])).stdout).mcpServers.mintkeep.args).toContain("mcp");
    expect((await run(["setup", "agents-md"])).stdout).toContain("mintkeep profiles --json");
    expect((await run(["setup", "nope"])).code).toBe(2);
    expect((await run(["setup"])).code).toBe(2);

    const guardText = (await run(["setup", "guard-hook"])).stdout;
    const settings = JSON.parse(/```json\n([\s\S]+?)\n```/.exec(guardText)![1]!);
    const command: string = settings.hooks.PreToolUse[0].hooks[0].command;
    const hook = async (input: object) => {
      const proc = Bun.spawn(["sh", "-c", command], { env: { PATH: process.env.PATH }, stdin: "pipe", stdout: "pipe" });
      proc.stdin.write(JSON.stringify(input));
      await proc.stdin.end();
      const out = await new Response(proc.stdout).text();
      expect(await proc.exited).toBe(0);
      return out;
    };
    const blocked = JSON.parse(await hook({ tool_name: "Bash", tool_input: { command: "aws sts get-session-token" } }));
    expect(blocked.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(await hook({ tool_name: "Bash", tool_input: { command: "aws --profile prod-admin s3 ls" } })).toBe("");
    expect((await backend.getState()).agents.blocked.map(({ caller, kind, tool, what, count }) => ({ caller, kind, tool, what, count }))).toEqual([
      { caller: "Claude Code", kind: "print", tool: "Bash", what: "aws sts get-session-token", count: 1 },
    ]);
  });

  test("the prompts: the command's path, the `setup` step, plan first and wait for a yes", async () => {
    const { env, backend } = await setup();
    const tool = toolPath(env);
    for (const [text, step] of [
      ["skill-prompt", "setup skill"],
      ["mcp-prompt", "setup mcp"],
      ["agents-md-prompt", "setup agents-md"],
    ] as const) {
      const r = await backend.agentText({ text });
      if (!r.ok) throw new Error(r.message);
      expect(r.text).toContain(`${tool} ${step}`);
      expect(r.text.trim().endsWith("Don't make any change until I explicitly say yes.")).toBe(true);
    }
  });

  test("the texts Settings shows: the skill, the MCP config, the snippet, with the command's path", async () => {
    const { env, backend } = await setup();
    const tool = toolPath(env);
    const skill = await backend.agentText({ text: "skill" });
    expect(skill.ok && skill.text).toContain(`\`${tool}\``);
    expect(skill.ok && skill.text.startsWith("---\nname: mintkeep\n")).toBe(true);
    const md = await backend.agentText({ text: "agents-md" });
    expect(md.ok && md.text).toContain("mintkeep profiles --json");
    expect(await backend.agentText({ text: "x" as never })).toMatchObject({ ok: false });
  });

  test("Copy: installs the command first; the text with its path on the clipboard", async () => {
    const { env, backend } = await setup();
    const clip = () => readFile(join(env.MINTKEEP_DATA_DIR, "clipboard.txt"), "utf8");
    expect(await Bun.file(toolPath(env)).exists()).toBe(false);
    expect(await backend.copyAgentText({ text: "skill-prompt" })).toEqual({ ok: true });
    expect(await clip()).toContain(`${toolPath(env)} setup skill`);
    expect(await Bun.file(toolPath(env)).exists()).toBe(true);
    expect(await backend.copyAgentText({ text: "mcp-config" })).toEqual({ ok: true });
    expect(JSON.parse(await clip()).mcpServers.mintkeep.command).toBe(process.platform === "win32" ? "cmd" : toolPath(env));
    expect(await backend.copyAgentText({ text: "agents-md" })).toEqual({ ok: true });
    expect(await clip()).toContain("mintkeep profiles --json");
    expect(await backend.copyAgentText({ text: "nope" as never })).toMatchObject({ ok: false, code: "invalid" });
  });

  test("rules set through the Api end up in the vault and apply", async () => {
    const { backend, env, prompt, secure } = await setup();
    const deny = { kind: "rule", target: { scope: "default" }, rule: "deny" } as const;
    const allow = { kind: "rule", target: { scope: "profile", name: "prod-admin" }, rule: "allow" } as const;
    const cancelled = backend.changeAgentSecurity({ change: deny });
    await backend.cancelPrompt({ id: (await prompt("unlock")).id });
    expect(await cancelled).toMatchObject({ ok: false, code: "cancelled" });
    expect(await secure(deny)).toEqual({ ok: true });
    expect(await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD })).toMatchObject({ ok: true });
    expect(await backend.changeAgentSecurity({ change: allow })).toEqual({ ok: true });
    expect(await backend.changeAgentSecurity({ change: { kind: "rule", target: { scope: "profile", name: "nope" }, rule: "deny" } })).toMatchObject({ ok: false, code: "not_found" });
    expect((await backend.getState()).agents.defaultRule).toBe("deny");
    const r = await backend.shell.handleIpc({ op: "list" });
    if (!r.ok || !("agentProfiles" in r)) throw new Error("no list");
    expect(r.agentProfiles.find((p) => p.name === "prod-admin")?.access).toBe("allowed");
    expect(r.agentProfiles.find((p) => p.name === "staging-dev")?.access).toBe("denied");
    // Nothing in the plain files an agent could edit.
    expect(await readFile(join(env.MINTKEEP_DATA_DIR, "meta.json"), "utf8")).not.toContain("allow");
  });

  test("Remember: without an unlock the prompt stays; then the same agent needs no prompt, another agent does", async () => {
    const { backend, prompt, run } = await setup({ ipc: true, scoped: true });
    const policy = JSON.stringify({ Statement: [{ Effect: "Allow", Action: "s3:ListBucket", Resource: "arn:aws:s3:::logs" }] });
    const ask = (extra?: Record<string, string>) => run(["request", "--profile", "prod-admin", "--reason", "List logs", "--policy", policy, "--json"], extra);
    const first = ask();
    const p = await prompt("agent");
    const locked = backend.answerAgentPrompt({ id: p.id, grant: "once", remember: true });
    await backend.cancelPrompt({ id: (await prompt("unlock")).id });
    expect(await locked).toMatchObject({ ok: false, code: "cancelled" });
    expect((await backend.getState()).prompts).toHaveLength(1);
    await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD });
    expect(await backend.answerAgentPrompt({ id: p.id, grant: "once", remember: true })).toEqual({ ok: true });
    expect((await first).code).toBe(0);
    expect((await backend.getState()).agents.security?.remembered).toMatchObject([{ profile: "prod-admin", caller: "Claude Code" }]);
    backend.endAgentGrant({ profile: "prod-admin", caller: "Claude Code" });
    const again = await ask({ CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "run-2" });
    expect(again.code).toBe(0);
    expect((await backend.getState()).agents.requests[0]).toMatchObject({ decision: "remembered" });
    const other = ask({ MINTKEEP_AGENT: "Bot" });
    const p2 = await prompt("agent");
    expect(p2.caller).toBe("Bot");
    await backend.cancelPrompt({ id: p2.id });
    expect((await other).code).toBe(3);
  });

  test("unattended: exit 5 at once, the user approves and remembers from Activity, the next run passes", async () => {
    const { backend, run } = await setup({ ipc: true, scoped: true });
    const policy = JSON.stringify({ Statement: [{ Effect: "Allow", Action: "s3:ListBucket", Resource: "arn:aws:s3:::logs" }] });
    const first = await run(["request", "--profile", "prod-admin", "--policy", policy, "--no-wait", "--json"]);
    expect(first.code).toBe(5);
    expect(first.stderr).toContain("unattended");
    const state = await backend.getState();
    expect(state.prompts).toEqual([]);
    const line = state.agents.requests[0]!;
    expect(line).toMatchObject({ decision: "waiting", profile: "prod-admin" });
    await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD });
    expect(await backend.rememberRequest({ id: line.id })).toEqual({ ok: true });
    expect((await backend.getState()).agents.requests[0]).toMatchObject({ id: line.id, seen: true });
    // Signed out, a run can't go on without the user either.
    const signedOut = await run(["request", "--profile", "prod-admin", "--policy", policy, "--no-wait", "--json"]);
    expect(signedOut.code).toBe(5);
    expect(signedOut.stderr).toContain("sign in to SSO");
    expect(await backend.startSession({ profile: "prod-admin" })).toMatchObject({ ok: true });
    const next = await run(["request", "--profile", "prod-admin", "--policy", policy, "--json"], { CLAUDECODE: "1", MINTKEEP_UNATTENDED: "1" });
    expect(next.code).toBe(0);
    expect(JSON.parse(next.stdout).useProfile).toBe("prod-admin.agent");
  });

  test("a blocked unattended run plays one sound and counts until it's seen; both can be off", async () => {
    const sounds: string[] = [];
    let badge = 0;
    const { backend, run } = await setup({ ipc: true, promptAlert: { sound: (why) => sounds.push(why), badge: (n) => (badge = n) } });
    const blocked = async (reason: string) => {
      expect((await run(["request", "--profile", "prod-admin", "--reason", reason, "--no-wait"])).code).toBe(5);
      await Bun.sleep(20);
    };
    await blocked("nightly");
    expect({ sounds, badge }).toEqual({ sounds: ["blocked"], badge: 1 });
    await blocked("nightly");
    expect({ sounds, badge }).toEqual({ sounds: ["blocked"], badge: 1 });
    await blocked("weekly");
    expect({ sounds, badge }).toEqual({ sounds: ["blocked", "blocked"], badge: 2 });
    await backend.seenAgentRequests({ ids: (await backend.getState()).agents.requests.map((r) => r.id) });
    await Bun.sleep(20);
    expect(badge).toBe(0);

    await backend.saveSettings({ promptSound: false, promptBadge: false });
    await blocked("weekly");
    expect({ sounds, badge }).toEqual({ sounds: ["blocked", "blocked"], badge: 0 });
  });
});
