// Every command the shipped texts teach must parse with the real CLI parser.
import { describe, expect, test } from "bun:test";
import agentsMd from "./AGENTS.md" with { type: "text" };
import skillMd from "./SKILL.md" with { type: "text" };
import { isUnattended, parse as parseCommand } from "../cli/main";
import { checkPolicy, MAX_POLICY_CHARS } from "../shared/agentPolicy";
import { AGENT_TEXTS } from "../shared/agents";
import { actionSchema, agentAction, checkArgs } from "../shared/agentActions";
import { agentsMdPrompt, agentTextFor, fillAgentText, GUARD_MATCHER, guardHook, mcpCommand, mcpConfig, mcpPrompt, PLAN_FIRST, skillPrompt } from "./texts";

const parse = (...a: Parameters<typeof parseCommand>) => {
  const c = parseCommand(...a);
  return c && ("call" in c ? c : { call: undefined, local: c.local });
};

/** `mintkeep …` in code blocks and inline code; the ones the "Never" lists name are meant not to be run. */
function commands(md: string): string[] {
  const found = [...md.matchAll(/(?:^|`)(mintkeep [^`\n]+)/gm)].map((m) => m[1]!.trim());
  return found.filter((c) => !c.startsWith("mintkeep credential-process"));
}

/** Shell words, with "…" quoting; <placeholders> become a value. */
function words(cmd: string): string[] {
  return [...cmd.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => (m[1] ?? m[2] ?? m[3]!).replace(/<[^>]+>/g, "x"));
}

describe.each([
  ["SKILL.md", skillMd],
  ["AGENTS.md", agentsMd],
])("%s", (_name, md) => {
  const cmds = commands(md);

  test("teaches every agent command", () => {
    const ops = cmds.map((c) => words(c)[1]);
    for (const op of ["profiles", "request", "console", "actions", "do"]) expect(ops).toContain(op);
  });

  test.each(cmds)("%s parses", (cmd) => {
    const [tool, ...argv] = words(cmd);
    expect(tool).toBe("mintkeep");
    expect(parse(argv, "Claude Code")).toBeDefined();
  });

  test("the command's full path goes in place of the placeholder", () => {
    expect(md).toContain("{{mintkeep}}");
    const filled = fillAgentText(md, "/Users/x/.local/bin/mintkeep");
    expect(filled).not.toContain("{{");
    expect(filled).toContain("`/Users/x/.local/bin/mintkeep`");
  });

  test("reads the AWS notes, and offers one only after the user says yes", () => {
    expect(md).toContain("AWS notes");
    expect(md).toContain("ask the user if you may");
    expect(md).toContain("only after a yes");
  });

  test("tells the agent to use --profile and never to print credentials", () => {
    expect(md).toContain("aws --profile <name>");
    expect(md).toMatch(/[Nn]ever print/);
  });
});

test("every `mintkeep do` the texts teach names an action and fits its arguments", () => {
  const dos = [...commands(skillMd), ...commands(agentsMd)].filter((c) => c.startsWith("mintkeep do "));
  expect(dos.length).toBeGreaterThan(1);
  for (const c of dos) {
    const call = parse(words(c).slice(1), "Claude Code")?.call;
    expect(call?.op).toBe("action");
    if (call?.op !== "action") continue;
    const a = agentAction(call.action);
    expect(a && checkArgs(actionSchema(a), call.args)).toBeUndefined();
  }
});

test("SKILL.md has the frontmatter Claude Code needs", () => {
  const front = /^---\nname: mintkeep\ndescription: (.+)\n---\n/.exec(skillMd);
  expect(front).not.toBeNull();
  expect(front![1]!.length).toBeLessThan(1024);
});

test("status --profile is in the skill", () => {
  expect(commands(skillMd).some((c) => c.startsWith("mintkeep status --profile"))).toBe(true);
});

test("MCP config: the command and `mcp`; `cmd /c` for the Windows shim", () => {
  expect(JSON.parse(mcpConfig("/u/bin/mintkeep", "darwin"))).toEqual({ mcpServers: { mintkeep: { command: "/u/bin/mintkeep", args: ["mcp"] } } });
  expect(mcpCommand("C:\\x\\mintkeep.cmd", "win32")).toEqual(["cmd", "/c", "C:\\x\\mintkeep.cmd", "mcp"]);
});

describe("setup prompts", () => {
  const cli = "/Users/x/.local/bin/mintkeep";
  const prompts = { skill: skillPrompt(cli), mcp: mcpPrompt(cli, "darwin"), "agents-md": agentsMdPrompt(cli) };

  test.each(Object.entries(prompts))("%s: runs `mintkeep setup` by its full path; that command parses", (what, prompt) => {
    expect(prompt).toContain(`\`${cli} setup ${what}\``);
    for (const m of prompt.matchAll(new RegExp(`\`${cli} (setup [^\`]+)\``, "g"))) expect(parse(words(m[1]!), undefined)).toBeDefined();
  });

  test.each(Object.entries(prompts))("%s: ends with plan first, change nothing until the user says yes", (_what, prompt) => {
    expect(prompt.trim().endsWith(PLAN_FIRST)).toBe(true);
    expect(PLAN_FIRST).toContain("explicitly say yes");
  });

  test("a path with spaces is quoted", () => {
    expect(skillPrompt("/Users/x/My Apps/mintkeep")).toContain('`"/Users/x/My Apps/mintkeep" setup skill`');
  });

  test("every prompt adds the guard hook for any agent with hooks, unless it's left out", () => {
    for (const p of Object.values(prompts)) {
      expect(p).toContain("setup guard-hook");
      expect(p).toContain("If you support hooks");
      expect(p).toContain("If you don't support hooks, say so in your plan");
    }
    for (const p of [skillPrompt(cli, { guard: false }), mcpPrompt(cli, "darwin", { guard: false }), agentsMdPrompt(cli, { guard: false })]) {
      expect(p).not.toContain("guard");
      expect(p.trim().endsWith(PLAN_FIRST)).toBe(true);
    }
    expect(mcpPrompt(cli, "darwin", { guard: false })).toContain("\n3. Tell me if I need to restart you");
  });

  test("the guard hook text: the command, how it blocks, Claude Code's exact settings", () => {
    const text = guardHook(cli);
    expect(text).toContain(`Command: "${cli}" guard`);
    expect(text).toContain("exit 2");
    const json = /```json\n([\s\S]+?)\n```/.exec(text)![1]!;
    expect(JSON.parse(json).hooks.PreToolUse[0]).toEqual({ matcher: GUARD_MATCHER, hooks: [{ type: "command", command: `"${cli}" guard`, timeout: 10 }] });
  });

  test("`mintkeep setup` takes one known name", () => {
    expect(parse(["setup", "skill"], undefined)?.call).toEqual({ op: "agent-text", text: "skill" });
    expect(parse(["setup", "mcp"], undefined)?.call).toEqual({ op: "agent-text", text: "mcp-config" });
    for (const bad of [["setup"], ["setup", "skill-prompt"], ["setup", "constructor"], ["setup", "skill", "x"]]) expect(parse(bad, undefined)).toBeUndefined();
  });

  test("agentTextFor covers every text", () => {
    for (const t of AGENT_TEXTS) expect(agentTextFor(t, { cli, platform: "darwin", skillMd, agentsMd }).length).toBeGreaterThan(20);
  });
});

describe("the scoped-credentials rules in the texts agree with the checks", () => {
  test.each([
    ["SKILL.md", skillMd],
    ["AGENTS.md", agentsMd],
  ])("%s: limits, forbidden keys, wildcards, useProfile, a policy on request", (_name, md) => {
    expect(md).toContain(String(MAX_POLICY_CHARS));
    for (const key of ["Principal", "NotAction", "NotResource", "s3:*", "useProfile", "grantedPolicy", "--policy @policy.json", "<name>.agent"]) {
      expect(md).toContain(key);
    }
    for (const service of ["MemoryDB", "CloudSearch", "Neptune", "OpenSearch"]) expect(md).toContain(service);
    for (const c of commands(md).filter((x) => x.startsWith("mintkeep request"))) expect(c).toContain("--policy");
  });

  test("the skill's example policies pass the checks, with no wildcard actions", () => {
    const examples = [...skillMd.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => m[1]!);
    expect(examples.length).toBe(2);
    for (const text of examples) {
      const r = checkPolicy(text);
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.policy.wildcardActions).toEqual([]);
    }
  });
});

test("unattended: --no-wait or MINTKEEP_UNATTENDED send wait false; nothing else does", () => {
  const call = (argv: string[], unattended?: boolean) => parse(argv, "Claude Code", undefined, unattended)?.call;
  expect(call(["request", "--profile", "p", "--no-wait"])).toMatchObject({ op: "request-access", wait: false });
  expect(call(["request", "--profile", "p"], true)).toMatchObject({ wait: false });
  expect(call(["request", "--profile", "p"])).not.toHaveProperty("wait");
  expect(call(["request", "--profile", "p", "--no-wait", "--no-wait"])).toBeUndefined();
  expect(call(["profiles", "--no-wait"])).toBeUndefined();
  expect(isUnattended({ MINTKEEP_UNATTENDED: "1" })).toBe(true);
  expect(isUnattended({ MINTKEEP_UNATTENDED: "0" })).toBe(false);
  expect(isUnattended({})).toBe(false);
});
