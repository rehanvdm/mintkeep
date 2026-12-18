import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { main } from "../../cli/main";
import { appFiles } from "../appPaths";
import { cliToolPath, cliToolState, installCliTool, shimScript } from "../cliTool";
import { ipcRequest } from "./client";
import type { AgentProfile } from "../../shared/agents";
import { parseRequest, type IpcCall, type IpcResponse } from "./protocol";
import { AlreadyRunningError, startIpcServer } from "./server";

const ROOT = join(import.meta.dir, "../../..");
const CREDS = { Version: 1 as const, AccessKeyId: "ASIAFIXTUREFAKE00001", SecretAccessKey: "fixture-fake", SessionToken: "fixture-fake-token" };

async function serve(handle: (c: IpcCall) => Promise<IpcResponse> = async (c) => (c.op === "status" ? { ok: true, status: { vault: "locked" } } : { ok: true, credentials: CREDS })) {
  const dataDir = await mkdtemp(join(tmpdir(), "mk-ipc-"));
  const files = appFiles(dataDir, process.platform);
  const server = await startIpcServer({ socket: files.socket, tokenFile: files.ipcToken, platform: process.platform, handle });
  return { dataDir, files, server, opts: { socket: files.socket, tokenFile: files.ipcToken, timeoutMs: 5000 } };
}

function raw(socket: string, line: string): Promise<string> {
  return new Promise((resolve) => {
    let buf = "";
    const c = createConnection(socket, () => c.write(line));
    c.setEncoding("utf8").on("data", (d: string) => (buf += d));
    c.on("close", () => resolve(buf));
  });
}

describe("ipc server + client", () => {
  test("round trip; socket and token are owner-only", async () => {
    const { files, server, opts } = await serve();
    expect(await ipcRequest({ op: "credentials", profile: "dev" }, opts)).toEqual({ ok: true, credentials: CREDS });
    expect(await ipcRequest({ op: "status" }, opts)).toEqual({ ok: true, status: { vault: "locked" } });
    if (process.platform !== "win32") expect((await stat(files.socket)).mode & 0o777).toBe(0o600);
    if (process.platform !== "win32") expect((await stat(files.ipcToken)).mode & 0o777).toBe(0o600);
    await server.close();
    expect(await ipcRequest({ op: "status" }, opts)).toMatchObject({ ok: false, code: "not_running" });
  });

  test("an agent action with 200 profiles fits in a request", async () => {
    let got: IpcCall | undefined;
    const { server, opts } = await serve(async (c) => ((got = c), { ok: true, action: { ok: true } }));
    const profiles = Array.from({ length: 200 }, (_, i) => ({ name: `${"n".repeat(60)}-${i}`, account_id: "111111111111", role_name: "AdministratorAccess" }));
    const call: IpcCall = { op: "action", action: "create_sso_profiles", args: { session: "acme", region: "eu-west-1", profiles } };
    expect(await ipcRequest(call, opts)).toMatchObject({ ok: true });
    expect(got).toEqual(call);
    await server.close();
  });

  test("a wrong token or junk is refused", async () => {
    const { files, server } = await serve();
    expect(JSON.parse(await raw(files.socket, JSON.stringify({ v: 1, token: "nope", op: "status" }) + "\n"))).toMatchObject({ code: "unauthorized" });
    expect(JSON.parse(await raw(files.socket, "hello\n"))).toMatchObject({ code: "bad_request" });
    const token = (await readFile(files.ipcToken, "utf8")).trim();
    expect(JSON.parse(await raw(files.socket, JSON.stringify({ v: 1, token, op: "credentials", profile: "" }) + "\n"))).toMatchObject({ code: "bad_request" });
    await server.close();
  });

  test("a second server on the same socket is refused; a stale socket file is replaced", async () => {
    const { files, server } = await serve();
    await expect(startIpcServer({ socket: files.socket, tokenFile: files.ipcToken, platform: process.platform, handle: async () => ({ ok: true, status: { vault: "none" } }) })).rejects.toBeInstanceOf(AlreadyRunningError);
    await server.close();
    const again = await startIpcServer({ socket: files.socket, tokenFile: files.ipcToken, platform: process.platform, handle: async () => ({ ok: true, status: { vault: "none" } }) });
    await again.close();
  });
});

describe("mintkeep CLI client", () => {
  const io = () => {
    const out: string[] = [];
    const err: string[] = [];
    return { out, err, io: { out: (t: string) => out.push(t), err: (t: string) => err.push(t) } };
  };

  test("credential-process prints the credential_process JSON; status reports the vault", async () => {
    const { dataDir, server } = await serve();
    const a = io();
    expect(await main(["credential-process", "--profile", "dev"], { MINTKEEP_DATA_DIR: dataDir }, a.io)).toBe(0);
    expect(JSON.parse(a.out.join(""))).toEqual(CREDS);
    const b = io();
    expect(await main(["status"], { MINTKEEP_DATA_DIR: dataDir }, b.io)).toBe(0);
    expect(b.out.join("")).toBe("MintKeep is running (vault locked).\n");
    await server.close();
  });

  test("errors go to stderr with exit 1; bad usage exits 2", async () => {
    const { dataDir, server } = await serve(async () => ({ ok: false, code: "cancelled", message: "MFA cancelled." }));
    const a = io();
    expect(await main(["credential-process", "--profile", "dev"], { MINTKEEP_DATA_DIR: dataDir }, a.io)).toBe(1);
    expect(a.err.join("")).toBe("MintKeep: MFA cancelled.\n");
    expect(a.out).toEqual([]);
    await server.close();
    const b = io();
    expect(await main(["status"], { MINTKEEP_DATA_DIR: dataDir }, b.io)).toBe(1);
    expect(b.err.join("")).toContain("isn't running. Open it and try again.");
    expect(await main(["credential-process"], {}, io().io)).toBe(2);
  });

  test("env prints the window's env vars to stdout and a note to stderr; an unknown shell or no ticket is a usage error", async () => {
    const ticket = "cd".repeat(24);
    const calls: IpcCall[] = [];
    const { dataDir, server } = await serve(async (c) => {
      calls.push(c);
      return { ok: true, env: { text: "export AWS_REGION='eu-west-1'\n", profile: "prod", expiresAt: "2030-01-01T12:00:00Z" } };
    });
    const a = io();
    expect(await main(["env", "--ticket", ticket, "--shell", "fish"], { MINTKEEP_DATA_DIR: dataDir }, a.io)).toBe(0);
    expect(calls).toEqual([{ op: "terminal-env", ticket, shell: "fish" }]);
    expect(a.out.join("")).toBe("export AWS_REGION='eu-west-1'\n");
    expect(a.err.join("")).toMatch(/^MintKeep · prod\nCredentials for this window only, valid until .+\. Type exit to close\.\n/);
    expect(await main(["env", "--ticket", ticket, "--shell", "tcsh"], {}, io().io)).toBe(2);
    expect(await main(["env", "--ticket"], {}, io().io)).toBe(2);
    await server.close();
  });

  test("shell is env for posix; the banner names the region when there is one", async () => {
    const ticket = "ef".repeat(24);
    const calls: IpcCall[] = [];
    const { dataDir, server } = await serve(async (c) => {
      calls.push(c);
      return { ok: true, env: { text: "export AWS_REGION='eu-west-1'\n", profile: "prod", region: "eu-west-1" } };
    });
    const a = io();
    expect(await main(["shell", "--ticket", ticket], { MINTKEEP_DATA_DIR: dataDir }, a.io)).toBe(0);
    expect(calls).toEqual([{ op: "terminal-env", ticket, shell: "posix" }]);
    expect(a.err.join("")).toBe("MintKeep · prod (eu-west-1)\nCredentials for this window only. Type exit to close.\n\n");
    expect(await main(["shell", "--ticket", ticket, "--shell", "fish"], {}, io().io)).toBe(2);
    expect(await main(["shell"], {}, io().io)).toBe(2);
    await server.close();
  });

  test.skipIf(process.platform === "win32")("the shim's shell command evals the exports and execs $SHELL; on failure it waits for Enter", async () => {
    const ticket = "12".repeat(24);
    let used = false;
    const { dataDir, server } = await serve(async () => {
      if (used) return { ok: false, code: "bad_ticket", message: "These credentials were already used or have expired." };
      used = true;
      return { ok: true, env: { text: "export MINTKEEP_PROFILE='prod'\n", profile: "prod" } };
    });
    const path = cliToolPath({ MINTKEEP_BIN_DIR: join(dataDir, "bin") }, process.platform, "/home/x");
    await installCliTool(path, process.platform, { bun: process.execPath, script: join(ROOT, "src/cli/main.ts"), dataDir });
    const fakeShell = join(dataDir, "fake-shell");
    await writeFile(fakeShell, '#!/bin/sh\necho "shell $1 profile=$MINTKEEP_PROFILE"\n', { mode: 0o755 });
    const run = () => spawnSync(path, ["shell", "--ticket", ticket], { encoding: "utf8", env: { PATH: process.env.PATH, SHELL: fakeShell }, input: "\n" });
    const ok = run();
    // Not a terminal here, so no clear-screen codes.
    expect(ok.stdout).toBe("shell -l profile=prod\n");
    expect(ok.stderr).toContain("MintKeep · prod\n");
    const again = run();
    expect(again.status).toBe(1);
    expect(again.stdout).toBe("\nPress Enter to close. ");
    expect(again.stderr).toContain("already used or have expired");
    await server.close();
  });

  test("the installed shim runs the client with the given Bun, from any working directory", async () => {
    const { dataDir, server } = await serve();
    const binDir = join(dataDir, "bin dir");
    const path = cliToolPath({ MINTKEEP_BIN_DIR: binDir }, process.platform, "/home/x");
    await installCliTool(path, process.platform, { bun: process.execPath, script: join(ROOT, "src/cli/main.ts"), dataDir });
    expect(await cliToolState(path, { PATH: ["/usr/bin", binDir].join(delimiter) }, process.platform)).toEqual({ installed: true, path, onPath: true });
    const r = spawnSync(path, ["credential-process", "--profile", "dev"], { encoding: "utf8", cwd: tmpdir(), env: { PATH: process.env.PATH } });
    expect(r.stderr).toBe("");
    expect(JSON.parse(r.stdout)).toEqual(CREDS);
    await server.close();
  });
});

describe("shim script", () => {
  test("posix: quoted paths, data dir and launch command exported", () => {
    const s = shimScript("darwin", { bun: "/Apps/Mint Keep.app/Contents/MacOS/bun", script: "/x/it's.js", dataDir: "/d", launch: ["open", "-a", "/Apps/Mint Keep.app"] });
    expect(s.startsWith("#!/bin/sh\n")).toBe(true);
    expect(s).toContain("MINTKEEP_DATA_DIR='/d'");
    expect(s).toContain(`MINTKEEP_LAUNCH='["open","-a","/Apps/Mint Keep.app"]'`);
    expect(s).toContain(`exec '/Apps/Mint Keep.app/Contents/MacOS/bun' '/x/it'\\''s.js' "$@"`);
    expect(s).toContain(`if [ "$1" = shell ]; then\n  [ -t 1 ] && printf '\\033[H\\033[2J\\033[3J'\n  if out=$('/Apps/Mint Keep.app/Contents/MacOS/bun' '/x/it'\\''s.js' "$@"); then\n    eval "$out"\n    exec "\${SHELL:-/bin/sh}" -l\n`);
  });

  test("windows: a .cmd with CRLF line endings", () => {
    const s = shimScript("win32", { bun: "C:\\App\\bun.exe", script: "C:\\App\\cli.js", dataDir: "C:\\Data" });
    expect(s).toContain('set "MINTKEEP_DATA_DIR=C:\\Data"\r\n');
    expect(s).toContain('"C:\\App\\bun.exe" "C:\\App\\cli.js" %*');
    expect(cliToolPath({ LOCALAPPDATA: "C:\\L" }, "win32", "C:\\Users\\x")).toMatch(/mintkeep\.cmd$/);
  });

  test("windows: the launch command stays JSON the client can parse, with no character cmd would act on", () => {
    const launch = ["C:\\R&D 100%\\Mint^Keep.exe", "--x"];
    const s = shimScript("win32", { bun: "C:\\App\\bun.exe", script: "C:\\App\\cli.js", dataDir: "C:\\Data", launch });
    const value = /set "MINTKEEP_LAUNCH=(.*)"\r\n/.exec(s)![1]!;
    expect(value).not.toMatch(/[&|<>^%]/);
    expect(JSON.parse(value)).toEqual(launch);
  });
});

describe("agent commands", () => {
  const io = () => {
    const out: string[] = [];
    const err: string[] = [];
    return { out, err, io: { out: (t: string) => out.push(t), err: (t: string) => err.push(t) } };
  };
  const PROFILE: AgentProfile = { name: "prod", accountId: "111111111111", access: "granted", credentials: "live", expiresAt: "2030-01-01T00:00:00Z", useProfile: "prod" };

  test("parseRequest: the new ops, optional texts within their limits", () => {
    const line = (o: object) => JSON.stringify({ v: 1, token: "t", ...o });
    expect(parseRequest(line({ op: "list" }))).toEqual({ v: 1, token: "t", op: "list" });
    expect(parseRequest(line({ op: "list", caller: "Codex" }))).toEqual({ v: 1, token: "t", op: "list", caller: "Codex" });
    expect(parseRequest(line({ op: "list", caller: 5 }))).toBeUndefined();
    expect(parseRequest(line({ op: "profile-status", profile: "p", caller: "Codex" }))).toEqual({ v: 1, token: "t", op: "profile-status", profile: "p", caller: "Codex" });
    expect(parseRequest(line({ op: "agent-text", text: "guard-hook" }))).toEqual({ v: 1, token: "t", op: "agent-text", text: "guard-hook" });
    expect(parseRequest(line({ op: "agent-text", text: "nope" }))).toBeUndefined();
    expect(parseRequest(line({ op: "profile-status", profile: "p" }))).toEqual({ v: 1, token: "t", op: "profile-status", profile: "p" });
    expect(parseRequest(line({ op: "request-access", profile: "p", reason: "why", caller: "Claude Code" }))).toEqual({
      v: 1, token: "t", op: "request-access", profile: "p", reason: "why", caller: "Claude Code",
    });
    expect(parseRequest(line({ op: "open-console", profile: "p", service: "s3" }))).toEqual({ v: 1, token: "t", op: "open-console", profile: "p", service: "s3" });
    // An action's args are checked by the app against the action; here only their shape.
    expect(parseRequest(line({ op: "action", action: "list_groups", args: {}, caller: "Codex" }))).toEqual({ v: 1, token: "t", op: "action", action: "list_groups", args: {}, caller: "Codex" });
    for (const bad of [{ action: "x" }, { action: "x", args: [] }, { action: 5, args: {} }, { action: "x".repeat(65), args: {} }]) expect(parseRequest(line({ op: "action", ...bad }))).toBeUndefined();
    expect(parseRequest(line({ op: "credentials", profile: "p", caller: "Codex" }))).toEqual({ v: 1, token: "t", op: "credentials", profile: "p", caller: "Codex" });
    expect(parseRequest(line({ op: "credentials", profile: "p", caller: "Codex", agentSession: "t-1" }))).toMatchObject({ agentSession: "t-1" });
    expect(parseRequest(line({ op: "credentials", profile: "p", agentSession: "x".repeat(65) }))).toBeUndefined();
    expect(parseRequest(line({ op: "profile-status", profile: "p", agentSession: "t-1" }))).toEqual({ v: 1, token: "t", op: "profile-status", profile: "p", agentSession: "t-1" });
    expect(parseRequest(line({ op: "list", agentSession: "t-1" }))).toEqual({ v: 1, token: "t", op: "list", agentSession: "t-1" });
    expect(parseRequest(line({ op: "list", agentSession: "x".repeat(65) }))).toBeUndefined();
    expect(parseRequest(line({ op: "request-access", profile: "p", sessionName: "S3 audit" }))).toEqual({ v: 1, token: "t", op: "request-access", profile: "p", sessionName: "S3 audit" });
    expect(parseRequest(line({ op: "request-access", profile: "p", sessionName: "x".repeat(121) }))).toBeUndefined();
    expect(parseRequest(line({ op: "request-access", profile: "p", caller: 5 }))).toBeUndefined();
    // The agent's name is cleaned on the way in; one that cleans to nothing still counts as an agent.
    expect(parseRequest(line({ op: "list", caller: "Evil\n‮App" }))).toMatchObject({ caller: "Evil App" });
    expect(parseRequest(line({ op: "list", caller: "\n" }))).toMatchObject({ caller: "An agent" });
    expect(parseRequest(line({ op: "request-access", profile: "p", caller: "x".repeat(41) }))).toBeUndefined();
    expect(parseRequest(line({ op: "request-access" }))).toBeUndefined();
    expect(parseRequest(line({ op: "request-access", profile: "p", policy: "{}" }))).toEqual({ v: 1, token: "t", op: "request-access", profile: "p", policy: "{}" });
    expect(parseRequest(line({ op: "request-access", profile: "p", wait: false }))).toEqual({ v: 1, token: "t", op: "request-access", profile: "p", wait: false });
    expect(parseRequest(line({ op: "request-access", profile: "p", wait: true }))).toBeUndefined();
    expect(parseRequest(line({ op: "request-access", profile: "p", policy: { Statement: [] } }))).toBeUndefined();
    expect(parseRequest(line({ op: "request-access", profile: "p", policy: "x".repeat(8193) }))).toBeUndefined();
    expect(parseRequest(line({ op: "guard-blocked", kind: "print", caller: "Claude Code", tool: "Bash", what: "env" }))).toEqual({
      v: 1, token: "t", op: "guard-blocked", kind: "print", caller: "Claude Code", tool: "Bash", what: "env",
    });
    expect(parseRequest(line({ op: "show-window" }))).toEqual({ v: 1, token: "t", op: "show-window" });
    expect(parseRequest(line({ op: "guard-blocked", kind: "path" }))).toEqual({ v: 1, token: "t", op: "guard-blocked", kind: "path" });
    expect(parseRequest(line({ op: "guard-blocked", kind: "nope" }))).toBeUndefined();
    expect(parseRequest(line({ op: "guard-blocked", kind: "env", what: "x".repeat(9000) }))).toBeUndefined();
    expect(parseRequest(line({ op: "guard-blocked", kind: "env", tool: 5 }))).toBeUndefined();
    expect(parseRequest(line({ op: "nope", profile: "p" }))).toBeUndefined();
  });

  test("profiles / status: JSON for agents, a line per profile for people", async () => {
    const calls: IpcCall[] = [];
    const { dataDir, server } = await serve(async (c) => {
      calls.push(c);
      return c.op === "list" ? { ok: true, agentProfiles: [PROFILE] } : { ok: true, agentProfile: PROFILE };
    });
    const env = { MINTKEEP_DATA_DIR: dataDir, CLAUDECODE: "1" };
    const a = io();
    expect(await main(["profiles", "--json"], env, a.io)).toBe(0);
    expect(JSON.parse(a.out.join(""))).toEqual({ profiles: [PROFILE] });
    const b = io();
    expect(await main(["profiles"], env, b.io)).toBe(0);
    expect(b.out.join("")).toBe("prod\tuse prod\tlive until 2030-01-01T00:00:00Z\tgranted\t111111111111\n");
    const c = io();
    expect(await main(["status", "--json", "--profile", "prod"], env, c.io)).toBe(0);
    expect(JSON.parse(c.out.join(""))).toEqual(PROFILE);
    const by = { caller: "Claude Code" };
    expect(calls).toEqual([{ op: "list", ...by }, { op: "list", ...by }, { op: "profile-status", profile: "prod", ...by }]);
    await server.close();
  });

  test("request / console send the agent's name and reason; exit codes say how it went", async () => {
    const calls: IpcCall[] = [];
    const answers: IpcResponse[] = [
      { ok: true, agentProfile: PROFILE },
      { ok: false, code: "agent_denied", message: "The user said no." },
      { ok: false, code: "timeout", message: "Nobody answered." },
      { ok: false, code: "failed", message: "Broken." },
      { ok: true, opened: true },
    ];
    const { dataDir, server } = await serve(async (c) => (calls.push(c), answers.shift()!));
    const env = { MINTKEEP_DATA_DIR: dataDir, CLAUDECODE: "1" };
    const a = io();
    expect(await main(["request", "--profile", "prod", "--reason", "list buckets", "--session-name", "S3 audit"], env, a.io)).toBe(0);
    expect(a.out.join("")).toBe("prod is ready: run `aws --profile prod …`.\n");
    const b = io();
    expect(await main(["request", "--profile", "prod"], env, b.io)).toBe(3);
    expect(b.err.join("")).toBe("MintKeep: The user said no.\n");
    expect(await main(["request", "--profile", "prod"], env, io().io)).toBe(4);
    expect(await main(["request", "--profile", "prod"], env, io().io)).toBe(1);
    const c = io();
    expect(await main(["console", "--profile", "prod", "--service", "s3"], { MINTKEEP_DATA_DIR: dataDir }, c.io)).toBe(0);
    expect(c.out.join("")).toBe("Opened the AWS console for prod in the user's browser.\n");
    expect(calls).toEqual([
      { op: "request-access", profile: "prod", reason: "list buckets", sessionName: "S3 audit", caller: "Claude Code" },
      { op: "request-access", profile: "prod", caller: "Claude Code" },
      { op: "request-access", profile: "prod", caller: "Claude Code" },
      { op: "request-access", profile: "prod", caller: "Claude Code" },
      { op: "open-console", profile: "prod", service: "s3" },
    ]);
    await server.close();
  });

  test("request --policy: JSON or @FILE, checked and minified before it's sent; reused said plainly", async () => {
    const calls: IpcCall[] = [];
    const { dataDir, server } = await serve(async (c) => (calls.push(c), { ok: true, agentProfile: PROFILE, reused: true }));
    const env = { MINTKEEP_DATA_DIR: dataDir, CLAUDECODE: "1" };
    const policy = { Version: "2012-10-17", Statement: [{ Effect: "Allow", Action: "s3:ListBucket", Resource: "arn:aws:s3:::logs" }] };
    const a = io();
    expect(await main(["request", "--profile", "prod", "--policy", JSON.stringify(policy, null, 2)], env, a.io)).toBe(0);
    expect(a.out.join("")).toBe("prod: your grant already covers this, nobody was asked. Run `aws --profile prod …`.\n");
    const file = join(dataDir, "policy.json");
    await writeFile(file, JSON.stringify(policy, null, 4));
    const b = io();
    expect(await main(["request", "--profile", "prod", "--policy", `@${file}`, "--json"], env, b.io)).toBe(0);
    expect(JSON.parse(b.out.join(""))).toEqual({ ...PROFILE, reused: true });
    expect(calls).toEqual([
      { op: "request-access", profile: "prod", policy: JSON.stringify(policy), caller: "Claude Code" },
      { op: "request-access", profile: "prod", policy: JSON.stringify(policy), caller: "Claude Code" },
    ]);
    // Refused here, before the app is asked: a bad policy, a missing file, a file in an AWS folder, a file that isn't JSON.
    const c = io();
    expect(await main(["request", "--profile", "prod", "--policy", '{"Statement": {"Effect": "Allow", "Action": "s3:*"}}'], env, c.io)).toBe(1);
    expect(c.err.join("")).toContain('needs "Resource"');
    expect(c.err.join("")).toContain("Nobody was asked");
    const d = io();
    expect(await main(["request", "--profile", "prod", "--policy", `@${join(dataDir, "nope.json")}`], env, d.io)).toBe(1);
    expect(d.err.join("")).toContain("Couldn't read the policy file");
    const e = io();
    expect(await main(["request", "--profile", "prod", "--policy", `@${join(dataDir, ".aws", "x.json")}`], env, e.io)).toBe(1);
    expect(e.err.join("")).toContain("can't be in a .aws folder");
    const f = io();
    await writeFile(file, "some_key = not-json-at-all");
    expect(await main(["request", "--profile", "prod", "--policy", `@${file}`], env, f.io)).toBe(1);
    expect(f.err.join("")).toBe("MintKeep: The policy isn't valid JSON. Nobody was asked: fix the policy and request again.\n");
    expect(calls.length).toBe(2);
    await server.close();
  });

  test("guard: a block is reported to the app (redacted, Claude Code named); allowed calls and a missing app change nothing", async () => {
    const calls: IpcCall[] = [];
    const { dataDir, server } = await serve(async (c) => (calls.push(c), { ok: true, logged: true }));
    const hook = (input: object, env: Record<string, string> = {}) => {
      const a = io();
      // A fake secret in the agent's env, so `env` counts as a dump of it.
      return main(["guard"], { MINTKEEP_DATA_DIR: dataDir, AWS_SESSION_TOKEN: "fake", ...env }, { ...a.io, readIn: async () => JSON.stringify(input) }).then((code) => ({ code, ...a }));
    };
    const blocked = await hook({ tool_name: "Bash", tool_input: { command: "AWS_SESSION_TOKEN=abc aws sts get-session-token" }, cwd: "/w/shop" });
    expect(blocked.code).toBe(0);
    expect(JSON.parse(blocked.out.join("")).hookSpecificOutput.permissionDecision).toBe("deny");
    expect((await hook({ tool_name: "Bash", tool_input: { command: "ls" } })).out).toEqual([]);
    expect((await hook({ hook_event_name: "beforeShellExecution", command: "env" }, { CURSOR_AGENT: "1" })).code).toBe(2);
    const claude = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "chat-env" };
    await hook({ tool_name: "Bash", tool_input: { command: "env" }, session_id: "chat-json" }, claude);
    await hook({ tool_name: "Bash", tool_input: { command: "env" } }, claude);
    // Each block first asks the app whether the guard is on; the allowed call asks nothing.
    expect(calls.map((c) => c.op)).toEqual(Array(4).fill(["guard-settings", "guard-blocked"]).flat());
    expect(calls.filter((c) => c.op === "guard-blocked")).toEqual([
      { op: "guard-blocked", kind: "print", tool: "Bash", what: "AWS_SESSION_TOKEN=… aws sts get-session-token", folder: "shop", caller: "Claude Code" },
      { op: "guard-blocked", kind: "env", what: "env", caller: "Cursor" },
      { op: "guard-blocked", kind: "env", tool: "Bash", what: "env", caller: "Claude Code", agentSession: "chat-json" },
      { op: "guard-blocked", kind: "env", tool: "Bash", what: "env", caller: "Claude Code", agentSession: "chat-env" },
    ]);
    await server.close();
    const started = Date.now();
    expect((await hook({ tool_name: "Read", tool_input: { file_path: "/x/.aws/config" } })).code).toBe(0);
    expect(Date.now() - started).toBeLessThan(1500);
  });

  test("guard switched off in Settings: the app says so and everything is let through; settings.json and a closed app can't switch it off", async () => {
    let guard = { off: true, scopedOnly: true };
    const blocked: IpcCall[] = [];
    const { dataDir, server } = await serve(async (c) => (c.op === "guard-settings" ? { ok: true, guard } : (blocked.push(c), { ok: true, logged: true })));
    const settings = appFiles(dataDir, process.platform).settings;
    const hook = (input: object) => {
      const a = io();
      return main(["guard"], { MINTKEEP_DATA_DIR: dataDir, AWS_SESSION_TOKEN: "fake" }, { ...a.io, readIn: async () => JSON.stringify(input) }).then((code) => ({ code, ...a }));
    };
    const leak = { tool_name: "Bash", tool_input: { command: "AWS_SESSION_TOKEN=abc aws sts get-session-token" } };
    const cursor = { hook_event_name: "beforeShellExecution", command: "env" };
    const denies = async (input: object) => JSON.parse((await hook(input)).out.join("")).hookSpecificOutput.permissionDecision;
    for (const input of [leak, cursor]) expect(await hook(input)).toMatchObject({ code: 0, out: [], err: [] });
    expect(blocked).toEqual([]);
    guard = { off: false, scopedOnly: true };
    await writeFile(settings, JSON.stringify({ guardHook: false, agentScopedOnly: false }));
    expect(await denies(leak)).toBe("deny");
    expect((await hook(cursor)).code).toBe(2);
    expect(blocked).toHaveLength(2);
    const own = { tool_name: "Bash", tool_input: { command: "aws s3 ls --profile prod" } };
    expect(await denies(own)).toBe("deny");
    guard = { off: false, scopedOnly: false };
    expect((await hook(own)).out).toEqual([]);
    expect(await denies(leak)).toBe("deny");
    await server.close();
    expect(await denies(own)).toBe("deny");
  });

  test("credential-process under an agent says so; the user's own terminal doesn't", async () => {
    const calls: IpcCall[] = [];
    const { dataDir, server } = await serve(async (c) => (calls.push(c), { ok: true, credentials: CREDS }));
    await main(["credential-process", "--profile", "dev"], { MINTKEEP_DATA_DIR: dataDir, MINTKEEP_AGENT: "Robot" }, io().io);
    await main(["credential-process", "--profile", "dev"], { MINTKEEP_DATA_DIR: dataDir }, io().io);
    await main(["credential-process", "--profile", "dev", "--scoped"], { MINTKEEP_DATA_DIR: dataDir, CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "chat-1" }, io().io);
    expect(calls).toEqual([
      { op: "credentials", profile: "dev", caller: "Robot" },
      { op: "credentials", profile: "dev" },
      { op: "credentials", profile: "dev", caller: "Claude Code", agentSession: "chat-1", scoped: true },
    ]);
    await server.close();
  });

  test("actions and do: the list without the app; args checked first; the result as JSON; refused exits 3", async () => {
    const calls: IpcCall[] = [];
    let answer: IpcResponse = { ok: true, action: { ok: true, bookmark: { id: "b1" } } };
    const send = async (c: IpcCall) => (calls.push(c), answer);
    const list = io();
    expect(await main(["actions"], {}, list.io, "darwin", send)).toBe(0);
    expect(JSON.parse(list.out.join("")).actions.find((a: { name: string }) => a.name === "delete_profile")).toMatchObject({ changes: true, arguments: { required: ["profile", "user_request"] } });
    const bad = io();
    expect(await main(["do", "delete_profile", '{"profile":"p"}'], {}, bad.io, "darwin", send)).toBe(1);
    expect(bad.err.join("")).toContain("user_request is required");
    expect(await main(["do", "unlock_vault"], {}, bad.io, "darwin", send)).toBe(1);
    expect(bad.err.join("")).toContain("github.com/rehanvdm/mintkeep/issues");
    expect(calls).toEqual([]);
    const ok = io();
    expect(await main(["do", "save_group", '{"name":"Prod","user_request":"add it"}'], { CLAUDECODE: "1" }, ok.io, "darwin", send)).toBe(0);
    expect(calls).toEqual([{ op: "action", action: "save_group", args: { name: "Prod", user_request: "add it" }, caller: "Claude Code" }]);
    expect(JSON.parse(ok.out.join(""))).toEqual({ ok: true, bookmark: { id: "b1" } });
    answer = { ok: true, action: { ok: false, code: "exists", message: "There's a group with that name." } };
    expect(await main(["do", "save_group", '{"name":"Prod","user_request":"add it"}'], {}, io().io, "darwin", send)).toBe(1);
    answer = { ok: false, code: "agent_denied", message: "Only the user can." };
    expect(await main(["do", "delete_group", '{"id":"g1","user_request":"x"}'], {}, io().io, "darwin", send)).toBe(3);
    for (const argv of [["do"], ["do", "save_group", "{nope"], ["do", "save_group", "[1]"], ["actions", "x"]]) expect(await main(argv, {}, io().io, "darwin", send)).toBe(2);
  });

  test("usage errors", async () => {
    for (const argv of [["profiles", "--profile", "x"], ["status", "--profile"], ["request"], ["request", "--profile", "a", "--profile", "b"], ["console", "--profile", "a", "--json"], ["request", "--profile", "a", "--nope", "1"]]) {
      expect(await main(argv, {}, io().io)).toBe(2);
    }
  });
});
