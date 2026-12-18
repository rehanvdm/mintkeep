// `mintkeep mcp`: a stdio MCP server, hand-written JSON-RPC 2.0, one message per line. Each tool uses the same IPC op
// as the CLI command, so its output never holds credentials. Only JSON-RPC may go to stdout.
import { cleanAgentText, MAX_AGENT_REASON, MAX_AGENT_SESSION_NAME, readyLine } from "../shared/agents";
import { checkPolicy, MAX_POLICY_CHARS } from "../shared/agentPolicy";
import { actionSchema, AGENT_ACTIONS, agentAction, checkArgs, ISSUES_URL, NO_ACTION, type AgentAction } from "../shared/agentActions";
import { agentFromClient, UNKNOWN_AGENT } from "../core/agents/callers";
import type { IpcCall, IpcResponse } from "../core/ipc/protocol";
import type { Send } from "./send";

/** Newest first. */
export const MCP_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;
/** `structuredContent` came with this version. */
const STRUCTURED_SINCE = "2025-06-18";

const PROGRESS_MS = 10_000;

type Id = string | number;
interface Message {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

const ERR = { parse: -32700, invalidRequest: -32600, methodNotFound: -32601, invalidParams: -32602 } as const;

const INSTRUCTIONS = `Use the user's AWS profiles without ever seeing credentials. list_profiles shows every profile with access, useProfile and next. A profile with useProfile works now: run \`aws --profile <useProfile> …\` or set AWS_PROFILE to it yourself. Without useProfile, next says what has to happen; usually call request_access with a short reason, a session_name (before the first request in a chat, look up the chat's title as its description says; don't invent one when the lookup works) and a policy naming only what the task needs: the user has 5 minutes to answer in MintKeep. Don't show the request or the policy in the chat. The user sees your reason and policy in MintKeep when they have to approve. Show them only when the user asks to see them. Never print or export credentials. If the user says no, don't ask again for that profile. Before you write a policy, read the project's agent instructions (AGENTS.md or similar) for AWS notes from earlier chats.

The other tools work on MintKeep itself, as the user would in its window: bookmarks, groups, profile details, profiles and SSO sessions. Call a tool that changes something only when the user asked for that change in this chat, and pass their words as user_request; when it isn't clear, ask them first. A change that would let agents use a profile without asking is refused: only the user can make it. Only the user can do these, in the MintKeep window: anything that needs the vault password or vault key (unlock, Settings → Vault), access keys, MFA codes, the agent rules and switches in Settings → Agents, and the app's settings. When no tool does what the user wants, tell them they can do it in the MintKeep window, or open an issue at ${ISSUES_URL} to ask for it.`;

const profileArg = { type: "string", description: "The profile name, as list_profiles shows it." };
const TOOLS = [
  {
    name: "list_profiles",
    title: "List AWS profiles",
    description:
      "Every AWS profile the user has, with account, role, region, group and note, whether an agent may use it (access: allowed / granted / ask / denied), where its credentials stand (live / ready / signed-out / needs-unlock / needs-mfa / unknown / unavailable), useProfile (the profile to run with, only when it works now) or next (what has to happen first). Never returns credentials.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "profile_status",
    title: "AWS profile status",
    description: "One profile, as list_profiles shows it.",
    inputSchema: { type: "object", properties: { profile: profileArg }, required: ["profile"], additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "request_access",
    title: "Ask the user for an AWS profile",
    description:
      "Ask the user, in the MintKeep app, to let you use a profile, then get it ready (vault unlock, MFA, SSO sign-in in the browser, as needed). The user has 5 minutes to answer (then it fails as unanswered; an MFA code or SSO sign-in after a yes can take a few more). On success, run `aws --profile <useProfile> …` yourself, as the answer says; you never get the credentials. If the user says no, don't ask again for this profile.",
    inputSchema: {
      type: "object",
      properties: {
        profile: profileArg,
        reason: { type: "string", description: "One sentence the user sees: what you will do with the profile.", maxLength: MAX_AGENT_REASON },
        session_name: {
          type: "string",
          description:
            "Required. This chat's title, exactly as the user's app shows it. Before your first request in this chat, look it up; don't invent a title when the lookup returns one. Claude Code: run `grep -o '\"customTitle\":\"[^\"]*\"' ${CLAUDE_CONFIG_DIR:-~/.claude}/projects/*/$CLAUDE_CODE_SESSION_ID.jsonl | tail -1`. Other apps: use their tools for the chat or thread title. Invent 3 to 5 words only when the lookup returns nothing. Later requests in this chat reuse that title without a new lookup.",
          maxLength: MAX_AGENT_SESSION_NAME,
        },
        policy: {
          type: "object",
          description: `A scope-down IAM policy for this task (STS GetScopedCredentials): {"Version": "2012-10-17", "Statement": [...]}. Name only what the task needs: each action exactly (no wildcard actions like s3:* or s3:Get*), each resource by ARN ("*" only for actions that take no resource, e.g. ec2:DescribeInstances), read-only unless the task changes something. At most ${MAX_POLICY_CHARS} characters as minified JSON. No Principal, and no NotAction / NotResource in Allow statements. Ask once for every action the task needs, including paging and follow-up calls. S3: s3:ListBucket on the bucket ARN, s3:GetObject / s3:PutObject on object ARNs (arn:aws:s3:::bucket/prefix/*). KMS-encrypted data also needs kms:Decrypt on the key. sts:GetCallerIdentity needs no permission. Wildcard actions always make the user answer, even on profiles agents may use. Named actions and resources let the user remember the approval, so your next request for them needs no prompt. If list_profiles shows a grantedPolicy that already covers the task, you don't need to ask again. On AccessDenied, ask again with only the missing actions: the grant grows. Amazon MemoryDB, CloudSearch, older Neptune and some OpenSearch versions don't take these credentials.`,
        },
        wait: {
          type: "boolean",
          description:
            "false when you run unattended (a scheduled task, nobody at the screen): MintKeep answers at once instead of waiting for the user. What the user allowed or remembered still goes through; anything that needs the user fails with what to do: narrow the policy to what the user remembered, or stop and tell them. A job that runs on a schedule keeps its policy in a file and sends exactly that each time.",
        },
      },
      required: ["profile", "session_name"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "open_console",
    title: "Open the AWS console for the user",
    description: "Open the AWS console for a profile in the user's browser, optionally on a service (e.g. lambda, s3, cloudwatch). You don't get the page.",
    inputSchema: {
      type: "object",
      properties: { profile: profileArg, service: { type: "string", description: "A console service id, e.g. lambda. Leave out for the console home." } },
      required: ["profile"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
] as const;

type Tool = (typeof TOOLS)[number];

const ACTION_TOOLS = AGENT_ACTIONS.map((a: AgentAction) => ({
  name: a.name,
  title: a.title,
  description: a.description,
  inputSchema: actionSchema(a),
  annotations: a.edit ? { readOnlyHint: false, destructiveHint: a.name.startsWith("delete_"), openWorldHint: false } : { readOnlyHint: true, openWorldHint: false },
}));

export interface McpServerDeps {
  send: Send;
  /** The agent the env names; else the client's own name from `initialize`. */
  caller?: string;
  agentSession?: string;
  unattended?: boolean;
  version: string;
  write(line: string): void;
  progressMs?: number;
}

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean; structuredContent?: object };

const AFTER: Record<string, string> = {
  agent_denied: " Don't ask again for this profile; tell the user.",
  timeout: " Ask the user before trying again.",
  not_running: " Ask the user to open MintKeep.",
};

export function createMcpServer(deps: McpServerDeps) {
  let version: string = MCP_VERSIONS[0];
  let client: string | undefined;
  const pending = new Set<Promise<void>>();
  const inflight = new Set<Id>();
  const cancelled = new Set<Id>();

  const write = (msg: object) => deps.write(JSON.stringify({ jsonrpc: "2.0", ...msg }));
  const reply = (id: Id, result: object) => {
    if (!cancelled.delete(id)) write({ id, result });
  };
  const error = (id: Id | null, code: number, message: string) => write({ id, error: { code, message } });
  const caller = () => deps.caller ?? client ?? UNKNOWN_AGENT;

  function toolError(message: string): ToolResult {
    return { content: [{ type: "text", text: message }], isError: true };
  }
  function toolOk(text: string, data: object): ToolResult {
    return {
      content: [{ type: "text", text }],
      ...(version >= STRUCTURED_SINCE ? { structuredContent: data } : {}),
    };
  }
  // Minified: the text is what most clients hand the model, and indents cost tokens.
  const text = (v: unknown) => JSON.stringify(v);

  function callFor({ name, inputSchema }: Tool, args: Record<string, unknown>): IpcCall | string {
    const extra = Object.keys(args).filter((k) => !Object.hasOwn(inputSchema.properties, k));
    if (extra.length) return `Unknown argument ${extra.map((k) => `"${k}"`).join(", ")}.`;
    const chat = deps.agentSession ? { agentSession: deps.agentSession } : {};
    if (name === "list_profiles") return { op: "list", caller: caller(), ...chat };
    const { profile, reason: why, session_name: title, service, policy: scope, wait: waits } = args;
    if (typeof profile !== "string" || !profile || profile.length > 128) return "Give the profile's name (list_profiles shows them).";
    const by = { caller: caller() };
    if (name === "profile_status") return { op: "profile-status", profile, ...by, ...chat };
    if (name === "request_access") {
      if (why !== undefined && typeof why !== "string") return "The reason must be text.";
      const reason = cleanAgentText(why, MAX_AGENT_REASON);
      if (title !== undefined && typeof title !== "string") return "The session_name must be text.";
      const sessionName = cleanAgentText(title, MAX_AGENT_SESSION_NAME);
      let policy: string | undefined;
      if (scope !== undefined) {
        // Checked here first: a policy the app would refuse never makes anyone wait. A JSON string works too.
        const checked = checkPolicy(scope);
        if (!checked.ok) return `MintKeep: ${checked.message} Nobody was asked: fix the policy and call request_access again.`;
        policy = checked.policy.text;
      }
      if (waits !== undefined && typeof waits !== "boolean") return "wait must be true or false.";
      const wait = waits === false || deps.unattended ? { wait: false as const } : {};
      return { op: "request-access", profile, ...(reason ? { reason } : {}), ...(sessionName ? { sessionName } : {}), ...(policy ? { policy } : {}), ...wait, ...by, ...chat };
    }
    if (service !== undefined && (typeof service !== "string" || service.length > 64)) return "The service must be a console service id, e.g. lambda.";
    return { op: "open-console", profile, ...(service ? { service } : {}), ...by };
  }

  function actionCall(a: AgentAction, args: Record<string, unknown>): IpcCall | string {
    const problem = checkArgs(actionSchema(a), args);
    if (problem) return `MintKeep: ${problem}`;
    return { op: "action", action: a.name, args, caller: caller(), ...(deps.agentSession ? { agentSession: deps.agentSession } : {}) };
  }

  function resultOf(call: IpcCall, r: IpcResponse): ToolResult {
    if (!r.ok) return toolError(`MintKeep: ${r.message}${call.op === "action" && r.code !== "not_running" ? "" : (AFTER[r.code] ?? "")}`);
    if ("action" in r) {
      const out = r.action as { ok?: boolean; message?: string };
      return out.ok === false ? toolError(`MintKeep: ${out.message ?? "It failed."}`) : toolOk(text(r.action), r.action);
    }
    if ("agentProfiles" in r) {
      const body = { profiles: r.agentProfiles };
      return toolOk(text(body), body);
    }
    if ("agentProfile" in r) {
      const p = r.agentProfile;
      if (call.op === "request-access") {
        const extra = { ...(r.reused ? { reused: true } : {}), ...(r.grew ? { grew: true } : {}) };
        return toolOk(`${readyLine(p, r.reused, r.grew)}\n${text(p)}`, { ...p, ...extra });
      }
      return toolOk(text(p), p);
    }
    if ("opened" in r && call.op === "open-console") return toolOk(`Opened the AWS console for ${call.profile} in the user's browser.`, { opened: true });
    // credentials / env / status are never asked for here; never echo them.
    return toolError("MintKeep answered something unexpected.");
  }

  async function callTool(id: Id, params: Record<string, unknown>) {
    const { name } = params;
    const tool = TOOLS.find((t) => t.name === name);
    const action = tool ? undefined : agentAction(name);
    if (!tool && !action) return error(id, ERR.invalidParams, `Unknown tool: ${typeof name === "string" ? name : "(none)"}. ${NO_ACTION}`);
    const args = params.arguments ?? {};
    if (typeof args !== "object" || args === null || Array.isArray(args)) return reply(id, toolError("The arguments must be an object."));
    const call = tool ? callFor(tool, args as Record<string, unknown>) : actionCall(action!, args as Record<string, unknown>);
    if (typeof call === "string") return reply(id, toolError(call));

    const token = (params._meta as { progressToken?: unknown } | undefined)?.progressToken;
    let timer: ReturnType<typeof setInterval> | undefined;
    if (tool?.name === "request_access" && (typeof token === "string" || typeof token === "number")) {
      let progress = 0;
      timer = setInterval(() => {
        if (cancelled.has(id)) return;
        write({ method: "notifications/progress", params: { progressToken: token, progress: ++progress, message: "Waiting for the user to answer in MintKeep…" } });
      }, deps.progressMs ?? PROGRESS_MS);
    }
    inflight.add(id);
    try {
      const r = await deps.send(call);
      reply(id, resultOf(call, r));
    } catch (err) {
      reply(id, toolError(`MintKeep: ${(err as Error).message}`));
    } finally {
      inflight.delete(id);
      cancelled.delete(id);
      if (timer) clearInterval(timer);
    }
  }

  async function dispatch(m: Message) {
    const isRequest = typeof m.id === "string" || typeof m.id === "number";
    const id = m.id as Id;
    if (typeof m.method !== "string" || m.jsonrpc !== "2.0") {
      if (isRequest) error(id, ERR.invalidRequest, "Not a JSON-RPC 2.0 request.");
      return;
    }
    const params = (m.params && typeof m.params === "object" && !Array.isArray(m.params) ? m.params : {}) as Record<string, unknown>;
    if (!isRequest) {
      if (m.method === "notifications/cancelled") {
        const r = params.requestId;
        if ((typeof r === "string" || typeof r === "number") && inflight.has(r)) cancelled.add(r);
      }
      return; // notifications/initialized and anything else: nothing to answer
    }
    switch (m.method) {
      case "initialize": {
        const asked = params.protocolVersion;
        version = MCP_VERSIONS.find((v) => v === asked) ?? MCP_VERSIONS[0];
        client = agentFromClient(params.clientInfo);
        return reply(id, {
          protocolVersion: version,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "mintkeep", title: "MintKeep", version: deps.version },
          instructions: INSTRUCTIONS,
        });
      }
      case "ping":
        return reply(id, {});
      case "tools/list":
        return reply(id, { tools: [...TOOLS, ...ACTION_TOOLS] });
      case "tools/call":
        return callTool(id, params);
      default:
        return error(id, ERR.methodNotFound, `Method not found: ${m.method}`);
    }
  }

  return {
    /** Tool calls run in the background, so a ping is answered while the user decides. */
    handle(line: string) {
      const text = line.trim();
      if (!text) return;
      let m: unknown;
      try {
        m = JSON.parse(text);
      } catch {
        return error(null, ERR.parse, "Parse error.");
      }
      if (!m || typeof m !== "object" || Array.isArray(m)) return error(null, ERR.invalidRequest, "Send one JSON-RPC message per line.");
      const run = dispatch(m as Message).catch(() => undefined);
      pending.add(run);
      void run.finally(() => pending.delete(run));
    },
    async idle() {
      while (pending.size) await Promise.all([...pending]);
    },
  };
}

export async function runMcp(deps: Omit<McpServerDeps, "write">): Promise<number> {
  const server = createMcpServer({ ...deps, write: (line) => process.stdout.write(line + "\n") });
  let buf = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin as AsyncIterable<string>) {
    buf += chunk;
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      server.handle(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
    }
  }
  server.handle(buf);
  await server.idle();
  return 0;
}
