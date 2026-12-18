import { describe, expect, test } from "bun:test";
import { GREW_NOTE, type AgentProfile } from "../shared/agents";
import type { IpcCall, IpcResponse } from "../core/ipc/protocol";
import { AGENT_ACTIONS, ISSUES_URL } from "../shared/agentActions";
import { createMcpServer, MCP_VERSIONS } from "./mcp";

const PROFILE: AgentProfile = {
  name: "prod-admin",
  accountId: "111111111111",
  access: "granted",
  credentials: "live",
  useProfile: "prod-admin",
};

function harness(answer: (call: IpcCall) => IpcResponse | Promise<IpcResponse> = () => ({ ok: true, agentProfiles: [PROFILE] }), caller?: string, unattended?: boolean) {
  const out: Record<string, unknown>[] = [];
  const calls: IpcCall[] = [];
  const server = createMcpServer({
    send: async (call) => (calls.push(call), answer(call)),
    caller,
    unattended,
    version: "9.9.9",
    write: (line) => out.push(JSON.parse(line)),
    progressMs: 10,
  });
  let id = 0;
  const send = async (method: string, params?: unknown) => {
    const n = ++id;
    server.handle(JSON.stringify({ jsonrpc: "2.0", id: n, method, ...(params ? { params } : {}) }));
    await server.idle();
    return out.find((m) => m.id === n) as { result?: Record<string, unknown>; error?: { code: number; message: string } } | undefined;
  };
  const tool = async (name: string, args?: unknown, meta?: object) =>
    (await send("tools/call", { name, ...(args !== undefined ? { arguments: args } : {}), ...(meta ? { _meta: meta } : {}) }))?.result as {
      content: { type: string; text: string }[];
      isError?: boolean;
      structuredContent?: Record<string, unknown>;
    };
  const init = (protocolVersion: string = MCP_VERSIONS[0], clientInfo: object = { name: "claude-code", version: "2.0" }) =>
    send("initialize", { protocolVersion, capabilities: {}, clientInfo });
  return { server, out, calls, send, tool, init };
}

describe("MCP handshake", () => {
  test("initialize: the client's version when we speak it, tools, server info, instructions", async () => {
    const h = harness();
    const r = await h.init("2025-06-18");
    expect(r?.result).toMatchObject({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "mintkeep", version: "9.9.9" } });
    expect(String(r?.result?.instructions)).toContain("without ever seeing credentials");
  });

  test("an unknown version gets our newest; an old one is spoken as is", async () => {
    expect((await harness().init("1999-01-01"))?.result?.protocolVersion).toBe(MCP_VERSIONS[0]);
    expect((await harness().init("2024-11-05"))?.result?.protocolVersion).toBe("2024-11-05");
  });

  test("notifications get no answer; ping does; unknown methods are errors", async () => {
    const h = harness();
    h.server.handle(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
    await h.server.idle();
    expect(h.out).toEqual([]);
    expect((await h.send("ping"))?.result).toEqual({});
    expect((await h.send("resources/list"))?.error?.code).toBe(-32601);
  });

  test("garbage: parse error / invalid request, and the server keeps going", async () => {
    const h = harness();
    h.server.handle("{nope");
    h.server.handle("[1]");
    h.server.handle(JSON.stringify({ id: 5, method: "ping" }));
    await h.server.idle();
    expect(h.out.map((m) => (m.error as { code: number }).code)).toEqual([-32700, -32600, -32600]);
    expect((await h.send("ping"))?.result).toEqual({});
  });

  test("tools/list: the four profile tools, then the actions, each with a schema", async () => {
    const tools = (await harness().send("tools/list"))?.result?.tools as { name: string; inputSchema: object }[];
    expect(tools.map((t) => t.name)).toEqual(["list_profiles", "profile_status", "request_access", "open_console", ...AGENT_ACTIONS.map((a) => a.name)]);
    for (const t of tools) expect(t.inputSchema).toMatchObject({ type: "object" });
  });
});

describe("MCP tools", () => {
  test("list_profiles: the same JSON as the CLI, structured for new clients only", async () => {
    const h = harness();
    await h.init();
    const r = await h.tool("list_profiles", {});
    expect(h.calls).toEqual([{ op: "list", caller: "Claude Code" }]);
    expect(JSON.parse(r.content[0]!.text)).toEqual({ profiles: [PROFILE] });
    expect(r.structuredContent).toEqual({ profiles: [PROFILE] });
    const old = harness();
    await old.init("2025-03-26");
    expect((await old.tool("list_profiles")).structuredContent).toBeUndefined();
  });

  test("request_access: the caller from clientInfo, a cleaned reason, a ready message", async () => {
    const h = harness(() => ({ ok: true, agentProfile: PROFILE }));
    await h.init(MCP_VERSIONS[0], { name: "cursor-vscode", version: "1" });
    const r = await h.tool("request_access", { profile: "prod-admin", reason: "  List‮ the\nbuckets " });
    expect(h.calls).toEqual([{ op: "request-access", profile: "prod-admin", reason: "List the buckets", caller: "Cursor" }]);
    expect(r.isError).toBeUndefined();
    expect(r.content[0]!.text).toStartWith("prod-admin is ready: run `aws --profile prod-admin …`.");
  });

  test("request_access unattended: wait false from the tool or MINTKEEP_UNATTENDED; the app's message says what to do", async () => {
    const h = harness(() => ({ ok: false, code: "needs_approval", message: "Nobody was asked." }), "Claude Code");
    await h.init();
    const r = await h.tool("request_access", { profile: "prod-admin", wait: false });
    expect(r.content[0]!.text).toBe("MintKeep: Nobody was asked.");
    await h.tool("request_access", { profile: "prod-admin", wait: true });
    expect((await h.tool("request_access", { profile: "prod-admin", wait: "no" })).content[0]!.text).toBe("wait must be true or false.");
    const u = harness(() => ({ ok: true, agentProfile: PROFILE }), "Claude Code", true);
    await u.init();
    await u.tool("request_access", { profile: "prod-admin" });
    expect([...h.calls, ...u.calls].map((c) => ("wait" in c ? c.wait : "waits"))).toEqual([false, "waits", false]);
  });

  test("request_access: session_name is cleaned and capped; not text is refused", async () => {
    const h = harness(() => ({ ok: true, agentProfile: PROFILE }));
    await h.init();
    await h.tool("request_access", { profile: "prod-admin", session_name: ` S3\n${"x".repeat(80)}` });
    await h.tool("request_access", { profile: "prod-admin", session_name: " " });
    expect(h.calls).toEqual([
      { op: "request-access", profile: "prod-admin", sessionName: `S3 ${"x".repeat(57)}`, caller: "Claude Code" },
      { op: "request-access", profile: "prod-admin", caller: "Claude Code" },
    ]);
    expect((await h.tool("request_access", { profile: "prod-admin", session_name: 5 })).content[0]!.text).toBe("The session_name must be text.");
  });

  test("request_access that grew the grant: the hint to offer an AGENTS.md note", async () => {
    const h = harness(() => ({ ok: true, agentProfile: PROFILE, grew: true }), "Claude Code");
    await h.init();
    const r = await h.tool("request_access", { profile: "prod-admin", session_name: "S3" });
    expect(r.content[0]!.text).toContain(GREW_NOTE);
    expect(r.structuredContent).toMatchObject({ grew: true });
    const plain = harness(() => ({ ok: true, agentProfile: PROFILE }), "Claude Code");
    await plain.init();
    expect((await plain.tool("request_access", { profile: "prod-admin", session_name: "S3" })).content[0]!.text).not.toContain("grant grew");
  });

  test("request_access with a policy: an object or a string, checked and minified here; reused said plainly", async () => {
    const h = harness(() => ({ ok: true, agentProfile: PROFILE, reused: true }), "Claude Code");
    await h.init();
    const policy = { Version: "2012-10-17", Statement: [{ Effect: "Allow", Action: "s3:ListBucket", Resource: "arn:aws:s3:::logs" }] };
    const r = await h.tool("request_access", { profile: "prod-admin", policy });
    expect(r.content[0]!.text).toStartWith("prod-admin: your grant already covers this, nobody was asked.");
    expect(r.structuredContent).toMatchObject({ reused: true });
    await h.tool("request_access", { profile: "prod-admin", policy: JSON.stringify(policy, null, 2) });
    expect(h.calls).toEqual([
      { op: "request-access", profile: "prod-admin", policy: JSON.stringify(policy), caller: "Claude Code" },
      { op: "request-access", profile: "prod-admin", policy: JSON.stringify(policy), caller: "Claude Code" },
    ]);
    const bad = await h.tool("request_access", { profile: "prod-admin", policy: { Statement: [{ Effect: "Allow", Action: "s3:*", Resource: "*", Principal: "*" }] } });
    expect(bad).toMatchObject({ isError: true });
    expect(bad.content[0]!.text).toContain("names a Principal");
    expect(bad.content[0]!.text).toContain("Nobody was asked: fix the policy and call request_access again.");
    expect(h.calls.length).toBe(2);
    const tools = (await h.send("tools/list"))!.result!.tools as { name: string; inputSchema: { properties: Record<string, { description?: string }> } }[];
    const description = tools.find((t) => t.name === "request_access")!.inputSchema.properties.policy!.description!;
    for (const rule of ["no wildcard actions", "2048 characters", "No Principal", "grantedPolicy"]) expect(description).toContain(rule);
  });

  test("the env's agent marker wins over clientInfo", async () => {
    const h = harness(() => ({ ok: true, agentProfile: PROFILE }), "Claude Code");
    await h.init(MCP_VERSIONS[0], { name: "something-else" });
    await h.tool("profile_status", { profile: "prod-admin" });
    await h.tool("open_console", { profile: "prod-admin", service: "lambda" });
    expect(h.calls).toEqual([{ op: "profile-status", profile: "prod-admin", caller: "Claude Code" }, { op: "open-console", profile: "prod-admin", service: "lambda", caller: "Claude Code" }]);
  });

  test("refusals are tool errors that say what to do next", async () => {
    const answers: IpcResponse[] = [
      { ok: false, code: "agent_denied", message: 'The user said no to "prod-admin".' },
      { ok: false, code: "timeout", message: "Nobody answered in MintKeep in time." },
      { ok: false, code: "not_running", message: "MintKeep isn't running." },
    ];
    const h = harness(() => answers.shift()!);
    await h.init();
    const denied = await h.tool("request_access", { profile: "prod-admin" });
    expect(denied).toMatchObject({ isError: true });
    expect(denied.content[0]!.text).toBe(`MintKeep: The user said no to "prod-admin". Don't ask again for this profile; tell the user.`);
    expect((await h.tool("request_access", { profile: "prod-admin" })).content[0]!.text).toContain("Ask the user before trying again");
    expect((await h.tool("list_profiles")).content[0]!.text).toContain("Ask the user to open MintKeep");
  });

  test("bad arguments are tool errors; an unknown tool is a protocol error", async () => {
    const h = harness();
    await h.init();
    expect(await h.tool("profile_status", {})).toMatchObject({ isError: true });
    expect(await h.tool("profile_status", { profile: 7 })).toMatchObject({ isError: true });
    expect(await h.tool("request_access", { profile: "x", reason: 5 })).toMatchObject({ isError: true });
    expect(await h.tool("list_profiles", { extra: 1 })).toMatchObject({ isError: true });
    expect(await h.tool("list_profiles", [])).toMatchObject({ isError: true });
    expect(h.calls).toEqual([]);
    expect((await h.send("tools/call", { name: "get_credentials" }))?.error?.code).toBe(-32602);
  });

  test("never passes credentials on, whatever the app answers", async () => {
    const h = harness(() => ({ ok: true, credentials: { Version: 1, AccessKeyId: "ASIAFAKE", SecretAccessKey: "FAKE", SessionToken: "FAKE", Expiration: "x" } }));
    await h.init();
    const r = await h.tool("list_profiles");
    expect(r.isError).toBe(true);
    expect(JSON.stringify(h.out)).not.toMatch(/ASIA|SecretAccessKey|SessionToken/);
  });
});

describe("MCP while the user decides", () => {
  test("progress notifications for request_access with a progressToken; ping still answers", async () => {
    let release!: (r: IpcResponse) => void;
    const h = harness(() => new Promise<IpcResponse>((r) => (release = r)));
    await h.init();
    h.server.handle(JSON.stringify({ jsonrpc: "2.0", id: "req", method: "tools/call", params: { name: "request_access", arguments: { profile: "prod-admin" }, _meta: { progressToken: "t1" } } }));
    await Bun.sleep(40);
    h.server.handle(JSON.stringify({ jsonrpc: "2.0", id: "p", method: "ping" }));
    await Bun.sleep(5);
    expect(h.out.find((m) => m.id === "p")).toMatchObject({ result: {} });
    const progress = h.out.filter((m) => m.method === "notifications/progress");
    expect(progress.length).toBeGreaterThan(0);
    expect(progress[0]).toMatchObject({ params: { progressToken: "t1", progress: 1 } });
    release({ ok: true, agentProfile: PROFILE });
    await h.server.idle();
    expect(h.out.find((m) => m.id === "req")).toMatchObject({ result: { content: [{ type: "text" }] } });
    const count = h.out.filter((m) => m.method === "notifications/progress").length;
    await Bun.sleep(30);
    expect(h.out.filter((m) => m.method === "notifications/progress").length).toBe(count);
  });

  test("a cancelled call gets no answer", async () => {
    let release!: (r: IpcResponse) => void;
    const h = harness(() => new Promise<IpcResponse>((r) => (release = r)));
    await h.init();
    h.server.handle(JSON.stringify({ jsonrpc: "2.0", id: 42, method: "tools/call", params: { name: "request_access", arguments: { profile: "prod-admin" } } }));
    await Bun.sleep(5);
    h.server.handle(JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 42 } }));
    release({ ok: true, agentProfile: PROFILE });
    await h.server.idle();
    expect(h.out.find((m) => m.id === 42)).toBeUndefined();
    h.server.handle(JSON.stringify({ jsonrpc: "2.0", id: 42, method: "ping" }));
    await h.server.idle();
    expect(h.out.find((m) => m.id === 42)).toMatchObject({ result: {} });
  });
});

describe("MCP actions in MintKeep", () => {
  test("an edit requires user_request and is marked; a read is read-only", async () => {
    const tools = (await harness().send("tools/list"))!.result!.tools as { name: string; inputSchema: { required: string[] }; annotations: Record<string, boolean> }[];
    const del = tools.find((t) => t.name === "delete_profile")!;
    expect(del.inputSchema.required).toEqual(["profile", "user_request"]);
    expect(del.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(tools.find((t) => t.name === "list_bookmarks")!.annotations).toMatchObject({ readOnlyHint: true });
  });

  test("a call goes to the app as the action op, with the agent and its chat", async () => {
    const h = harness(() => ({ ok: true, action: { ok: true, bookmark: { id: "b1" } } }), "Claude Code");
    const r = await h.tool("save_bookmark", { name: "Logs", url: "https://console.aws.amazon.com/", user_request: "save it" });
    expect(h.calls).toEqual([{ op: "action", action: "save_bookmark", args: { name: "Logs", url: "https://console.aws.amazon.com/", user_request: "save it" }, caller: "Claude Code" }]);
    expect(r.isError).toBeUndefined();
    expect(JSON.parse(r.content[0]!.text)).toEqual({ ok: true, bookmark: { id: "b1" } });
  });

  test("bad args fail before the app; a refusal or a failed handler is an error the agent reads", async () => {
    const refused = harness(() => ({ ok: false, code: "agent_denied", message: "Only the user can." }));
    expect((await refused.tool("delete_bookmark", { id: "b1" })).content[0]!.text).toBe("MintKeep: user_request is required.");
    expect(refused.calls).toEqual([]);
    const r = await refused.tool("delete_bookmark", { id: "b1", user_request: "x" });
    expect(r).toMatchObject({ isError: true, content: [{ text: "MintKeep: Only the user can." }] });
    const failed = harness(() => ({ ok: true, action: { ok: false, code: "not_found", message: "No such bookmark." } }));
    expect(await failed.tool("delete_bookmark", { id: "b1", user_request: "x" })).toMatchObject({ isError: true, content: [{ text: "MintKeep: No such bookmark." }] });
  });

  test("an unknown tool and the instructions point at the window and the issues page", async () => {
    const h = harness();
    expect((await h.send("tools/call", { name: "unlock_vault", arguments: {} }))?.error?.message).toContain(ISSUES_URL);
    const instructions = String((await h.init())?.result?.instructions);
    for (const s of [ISSUES_URL, "user_request", "vault password", "Settings → Agents"]) expect(instructions).toContain(s);
  });
});
