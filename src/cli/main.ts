// `mintkeep` command-line client, run by the Bun inside the app through the installed shim:
//   mintkeep credential-process --profile NAME   credentials for the AWS CLI / SDKs (credential_process)
//   mintkeep credential-process --profile NAME --scoped   an agent's companion profile (NAME.agent): its
//                                                   grant's scoped credentials
//   mintkeep status                              is the app running, is the vault unlocked
//   mintkeep shell --ticket T                    the window the CLI button opened: the shim clears the
//                                                   screen, evals the exports this prints and execs the user's shell
//   mintkeep env --ticket T [--shell SHELL]      the same exports for another shell (Windows: PowerShell)
// For coding agents, never printing credentials:
//   mintkeep profiles [--json]                   every profile: rule, access, where its credentials stand
//   mintkeep status --profile NAME [--json]      one profile
//   mintkeep request --profile NAME [--reason TEXT] [--session-name TEXT] [--policy JSON|@FILE] [--no-wait] [--json]
//                                                   ask the user (in the app) and get the profile ready; the policy
//                                                   scopes it down and is checked here before anything is sent
//   mintkeep console --profile NAME [--service ID]   open the console for the user
//   mintkeep actions                             the actions in MintKeep an agent can run, with their arguments
//   mintkeep do ACTION ['JSON']                  run one: bookmarks, groups, profile details, profiles, SSO sessions
//   mintkeep mcp                                 the same as an MCP server on stdio
//   mintkeep guard                               the credential guard hook: an agent's tool call as JSON on stdin;
//                                                   a block is also logged in the app when it's running;
//                                                   switched off in Settings → Agents → Setup, it allows everything
//   mintkeep setup skill|mcp|agents-md|guard-hook   print what a setup prompt from Settings → Agents has the agent
//                                                   install: the skill, the MCP config, the AGENTS.md snippet, the hook
// It only talks to the running app over the local socket; the app does the unlock / MFA / agent prompts.
// Credentials (and env vars) go to stdout only for credential-process / shell / env (that's the credential_process
// contract; the CLI button's window evals them) and nowhere else.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import pkg from "../../package.json";
import { cleanAgentText, GREW_NOTE, MAX_AGENT_REASON, MAX_AGENT_SESSION_NAME, readyLine, SETUP_TEXTS, type AgentProfile } from "../shared/agents";
import { checkPolicy, MAX_POLICY_INPUT } from "../shared/agentPolicy";
import { actionSchema, AGENT_ACTIONS, agentAction, checkArgs, NO_ACTION } from "../shared/agentActions";
import { isEnvShell } from "../shared/envVars";
import { windowBanner } from "../shared/terminal";
import { agentCaller, agentSession } from "../core/agents/callers";
import type { Env } from "../core/env";
import type { IpcCall } from "../core/ipc/protocol";
import { envHasAwsSecrets, runGuard } from "./guard";
import { runMcp } from "./mcp";
import { sender, type Send } from "./send";

const USAGE = `usage: mintkeep credential-process --profile NAME
       mintkeep status
       mintkeep shell --ticket TICKET
       mintkeep env --ticket TICKET [--shell posix|fish|powershell|cmd]
for agents (no credentials are printed; use \`aws --profile NAME\` once a profile is usable):
       mintkeep profiles [--json]
       mintkeep status --profile NAME [--json]
       mintkeep request --profile NAME [--reason TEXT] [--session-name TEXT] [--policy JSON|@FILE] [--no-wait] [--json]
       mintkeep console --profile NAME [--service ID]
       mintkeep actions        (what \`mintkeep do\` can change in MintKeep, with each action's arguments)
       mintkeep do ACTION ['JSON']
       mintkeep mcp            (an MCP server on stdio, for agent clients)
       mintkeep guard          (the credential guard hook for agents)
       mintkeep setup skill|mcp|agents-md|guard-hook   (what an agent installs to use MintKeep)`;

export const EXIT = { ok: 0, error: 1, usage: 2, denied: 3, timeout: 4, needsApproval: 5 } as const;

export interface CliIo {
  out(text: string): void;
  err(text: string): void;
  readIn?(): Promise<string>;
  readFile?(path: string): Promise<string>;
}

/** `local`: text to print without the app. */
export type Command = { call: IpcCall; json: boolean } | { local: string };

/** Each flag at most once. undefined = anything else. */
function flags(args: string[], allowed: string[]): { values: Record<string, string>; json: boolean; noWait: boolean } | undefined {
  const values: Record<string, string> = {};
  let json = false;
  let noWait = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--json" && allowed.includes("json") && !json) json = true;
    else if (a === "--no-wait" && allowed.includes("no-wait") && !noWait) noWait = true;
    else if (a.startsWith("--") && allowed.includes(a.slice(2)) && !(a.slice(2) in values) && args[i + 1] !== undefined && args[i + 1] !== "") values[a.slice(2)] = args[++i]!;
    else return undefined;
  }
  return { values, json, noWait };
}

function parseAgent(argv: string[], caller: string | undefined, agentSession?: string, unattended?: boolean): Command | undefined {
  const [cmd, ...rest] = argv;
  const by = caller ? { caller } : {};
  const chat = agentSession ? { agentSession } : {};
  if (cmd === "profiles") {
    const f = flags(rest, ["json"]);
    return f && !Object.keys(f.values).length ? { call: { op: "list", ...by, ...chat }, json: f.json } : undefined;
  }
  if (cmd === "status") {
    const f = flags(rest, ["profile", "json"]);
    return f?.values.profile && Object.keys(f.values).length === 1 ? { call: { op: "profile-status", profile: f.values.profile, ...by, ...chat }, json: f.json } : undefined;
  }
  if (cmd === "request") {
    const f = flags(rest, ["profile", "reason", "session-name", "policy", "no-wait", "json"]);
    if (!f?.values.profile) return undefined;
    // Cut to what the app takes, as the MCP server does: a long text must not fail as a bad request.
    const why = cleanAgentText(f.values.reason, MAX_AGENT_REASON);
    const chatTitle = cleanAgentText(f.values["session-name"], MAX_AGENT_SESSION_NAME);
    const reason = why ? { reason: why } : {};
    const title = chatTitle ? { sessionName: chatTitle } : {};
    const policy = f.values.policy ? { policy: f.values.policy } : {};
    const wait = f.noWait || unattended ? { wait: false as const } : {};
    return { call: { op: "request-access", profile: f.values.profile, ...reason, ...title, ...policy, ...wait, ...by, ...chat }, json: f.json };
  }
  if (cmd === "setup") {
    const [what] = rest;
    const text = rest.length === 1 && what && Object.hasOwn(SETUP_TEXTS, what) ? SETUP_TEXTS[what] : undefined;
    return text ? { call: { op: "agent-text", text }, json: false } : undefined;
  }
  if (cmd === "actions" && !rest.length) {
    const list = AGENT_ACTIONS.map((a) => ({ name: a.name, description: a.description, changes: a.edit, arguments: actionSchema(a) }));
    return { local: json({ actions: list }) };
  }
  if (cmd === "do" && (rest.length === 1 || rest.length === 2)) {
    let args: unknown = {};
    try {
      if (rest[1] !== undefined) args = JSON.parse(rest[1]);
    } catch {
      return undefined;
    }
    if (!args || typeof args !== "object" || Array.isArray(args)) return undefined;
    return { call: { op: "action", action: rest[0]!, args: args as Record<string, unknown>, ...by, ...chat }, json: true };
  }
  if (cmd === "console") {
    const f = flags(rest, ["profile", "service"]);
    if (!f?.values.profile) return undefined;
    const service = f.values.service ? { service: f.values.service } : {};
    return { call: { op: "open-console", profile: f.values.profile, ...service, ...by }, json: false };
  }
  return undefined;
}

/** Exported for the test of the shipped docs. */
export function parse(argv: string[], caller: string | undefined, agentSession?: string, unattended?: boolean): Command | undefined {
  const call = parseCall(argv, caller, agentSession);
  return call ? { call, json: false } : parseAgent(argv, caller, agentSession, unattended);
}

/** A scheduled run: nobody is there to answer. "0" counts as unset. */
export const isUnattended = (env: Env) => Boolean(env.MINTKEEP_UNATTENDED && env.MINTKEEP_UNATTENDED !== "0");

function parseCall(argv: string[], caller: string | undefined, agentSession?: string): IpcCall | undefined {
  if (argv[0] === "status" && argv.length === 1) return { op: "status" };
  if (argv[0] === "credential-process" && argv[1] === "--profile" && argv[2] && (argv.length === 3 || (argv.length === 4 && argv[3] === "--scoped"))) {
    return { op: "credentials", profile: argv[2], ...(caller ? { caller } : {}), ...(agentSession ? { agentSession } : {}), ...(argv[3] ? { scoped: true as const } : {}) };
  }
  if (argv[0] === "shell" && argv[1] === "--ticket" && argv[2] && argv.length === 3) return { op: "terminal-env", ticket: argv[2], shell: "posix" };
  if (argv[0] === "env" && argv[1] === "--ticket" && argv[2] && (argv.length === 3 || (argv.length === 5 && argv[3] === "--shell"))) {
    const shell = argv[4] ?? "posix";
    return isEnvShell(shell) ? { op: "terminal-env", ticket: argv[2], shell } : undefined;
  }
  return undefined;
}

function profileLine(p: AgentProfile): string {
  const account = p.accountName ?? p.accountId;
  const until = p.expiresAt && p.credentials === "live" ? ` until ${p.expiresAt}` : "";
  return `${p.name}\t${p.useProfile ? `use ${p.useProfile}` : "not usable"}\t${p.credentials}${until}\t${p.access}${account ? `\t${account}` : ""}${p.next ? `\t(${p.next})` : ""}\n`;
}

const json = (v: unknown) => JSON.stringify(v, null, 2) + "\n";

export async function main(argv: string[], env: Env, io: CliIo, platform: NodeJS.Platform = process.platform, send: Send = sender(env, platform)): Promise<number> {
  const caller = agentCaller(env);
  const chat = agentSession(env);
  if (argv.length === 1 && argv[0] === "mcp") return runMcp({ send, caller, ...(chat ? { agentSession: chat } : {}), ...(isUnattended(env) ? { unattended: true } : {}), version: pkg.version });
  if (argv.length === 1 && argv[0] === "guard") {
    const stdin = (await io.readIn?.()) ?? "";
    const envHasSecrets = envHasAwsSecrets(env);
    let r = runGuard(stdin, { scopedOnly: true, envHasSecrets });
    // It would block: ask the app whether the user switched the guard or scoped-only off. The vault has
    // those, so without an answer both stay on.
    if (r.report) {
      const answer = await send({ op: "guard-settings" }).catch(() => undefined);
      if (answer?.ok && "guard" in answer) {
        if (answer.guard.off) return 0;
        r = runGuard(stdin, { scopedOnly: answer.guard.scopedOnly, envHasSecrets });
      }
    }
    if (r.out) io.out(r.out);
    if (r.err) io.err(r.err);
    // Tell the app for Settings → Agents → Activity; never start it, never fail the hook over it.
    if (r.report) {
      const { claudeCode, agentSession: hookChat, ...rest } = r.report;
      const by = caller ?? (claudeCode ? "Claude Code" : undefined);
      const session = hookChat ?? chat;
      await send({ op: "guard-blocked", ...rest, ...(by ? { caller: by } : {}), ...(session ? { agentSession: session } : {}) }).catch(() => undefined);
    }
    return r.code;
  }
  const cmd = parse(argv, caller, chat, isUnattended(env));
  if (!cmd) {
    io.err(USAGE + "\n");
    return EXIT.usage;
  }
  if ("local" in cmd) {
    io.out(cmd.local);
    return 0;
  }
  let { call } = cmd;
  if (call.op === "action") {
    const a = agentAction(call.action);
    const problem = a ? checkArgs(actionSchema(a), call.args) : NO_ACTION;
    if (problem) {
      io.err(`MintKeep: ${problem}\n`);
      return EXIT.error;
    }
  }
  if (call.op === "request-access" && call.policy !== undefined) {
    // Checked here first: a policy the app would refuse never makes anyone wait.
    const policy = await policyText(call.policy, io);
    const checked = policy.ok ? checkPolicy(policy.text) : policy;
    if (!checked.ok) {
      io.err(`MintKeep: ${checked.message} Nobody was asked: fix the policy and request again.\n`);
      return EXIT.error;
    }
    call = { ...call, policy: checked.policy.text };
  }
  const r = await send(call);

  if (!r.ok) {
    const hint = r.code === "not_running" ? " Open it and try again." : "";
    io.err(`MintKeep: ${r.message}${hint}\n`);
    return r.code === "agent_denied" ? EXIT.denied : r.code === "timeout" ? EXIT.timeout : r.code === "needs_approval" ? EXIT.needsApproval : EXIT.error;
  }
  if ("agentProfiles" in r) {
    io.out(cmd.json ? json({ profiles: r.agentProfiles }) : r.agentProfiles.map(profileLine).join("") || "No profiles.\n");
  }
  else if ("agentProfile" in r) {
    const p = r.agentProfile;
    if (cmd.json) io.out(json({ ...p, ...(r.reused ? { reused: true } : {}), ...(r.grew ? { grew: true, note: GREW_NOTE } : {}) }));
    else if (call.op === "request-access") io.out(r.reused || p.useProfile ? `${readyLine(p, r.reused, r.grew)}\n` : profileLine(p));
    else io.out(profileLine(p));
  } else if ("opened" in r) io.out(`Opened the AWS console for ${call.op === "open-console" ? call.profile : "the profile"} in the user's browser.\n`);
  else if ("text" in r) io.out(r.text);
  else if ("action" in r) {
    io.out(json(r.action));
    if ((r.action as { ok?: boolean }).ok === false) return EXIT.error;
  }
  else if ("credentials" in r) io.out(JSON.stringify(r.credentials) + "\n");
  else if ("env" in r) {
    io.out(r.env.text);
    io.err(windowBanner(r.env));
  }
  else if ("status" in r) io.out(`MintKeep is running (vault ${r.status.vault === "none" ? "not set up" : r.status.vault}).\n`);
  return 0;
}

async function policyText(value: string, io: CliIo): Promise<{ ok: true; text: string } | { ok: false; message: string }> {
  if (!value.startsWith("@")) return { ok: true, text: value };
  const path = value.slice(1);
  // Never the AWS files: an error about them could quote what's in them.
  if (/(^|[\\/])\.aws([\\/]|$)/.test(resolve(path))) return { ok: false, message: "A policy file can't be in a .aws folder." };
  try {
    const text = await (io.readFile ?? ((p: string) => readFile(p, "utf8")))(path);
    return text.length > MAX_POLICY_INPUT ? { ok: false, message: `${path} is too big for a policy (at most ${MAX_POLICY_INPUT} characters).` } : { ok: true, text };
  } catch (err) {
    return { ok: false, message: `Couldn't read the policy file ${path} (${(err as NodeJS.ErrnoException).code ?? (err as Error).message}).` };
  }
}

if (import.meta.main) {
  const code = await main(process.argv.slice(2), process.env, {
    out: (t) => process.stdout.write(t),
    err: (t) => process.stderr.write(t),
    readIn: () => new Response(Bun.stdin.stream()).text(),
  });
  process.exit(code);
}
