// The .md files hold `{{mintkeep}}` where the command's full path goes. Browser-safe: the backend loads them as text
// (Bun), the UI mock with Vite's `?raw`.
import type { AgentText } from "../shared/agents";

export const MCP_SERVER_NAME = "mintkeep";

export const fillAgentText = (raw: string, cli: string) => raw.replaceAll("{{mintkeep}}", cli);

/** A Windows .cmd shim needs `cmd /c` to be spawned. */
export function mcpCommand(cli: string, platform: string): string[] {
  return platform === "win32" ? ["cmd", "/c", cli, "mcp"] : [cli, "mcp"];
}

export function mcpConfig(cli: string, platform: string): string {
  const [command, ...args] = mcpCommand(cli, platform);
  return JSON.stringify({ mcpServers: { [MCP_SERVER_NAME]: { command, args } } }, null, 2) + "\n";
}

export const GUARD_MATCHER = "Bash|PowerShell|Read|Grep|Glob|Edit|Write|NotebookEdit";
/** Full path: hooks run with the agent's PATH, which may not have the shim. */
export const guardCommand = (cli: string) => `"${cli}" guard`;

export function claudeGuardSettings(cli: string): string {
  const hook = { hooks: { PreToolUse: [{ matcher: GUARD_MATCHER, hooks: [{ type: "command", command: guardCommand(cli), timeout: 10 }] }] } };
  return JSON.stringify(hook, null, 2);
}

export function guardHook(cli: string): string {
  return [
    "# MintKeep guard hook",
    "",
    `Command: ${guardCommand(cli)}`,
    "",
    "Run it before every shell command and file read (or before every tool call). It reads the tool call as JSON on stdin and finds the command and the file paths in it, whichever agent sent it. It blocks reading anything in ~/.aws (the config, the credentials, the token caches), commands that print AWS credentials or tokens, and dumping secret environment variables, so AWS access goes through MintKeep and `aws --profile <name>`.",
    "",
    "- Allowed: exit 0, nothing printed.",
    '- Blocked: exit 2 with the reason on stderr, and {"decision":"deny","permission":"deny","reason":"…"} on stdout.',
    "- Claude Code's PreToolUse input: exit 0 with Claude Code's own deny decision on stdout.",
    "",
    "Claude Code: merge this into settings.json in your config folder (CLAUDE_CONFIG_DIR if it's set, else ~/.claude):",
    "",
    "```json",
    claudeGuardSettings(cli),
    "```",
    "",
    "Other agents: add the command as a user-level hook that runs before shell commands and file reads, in your own hook settings. If your hooks expect another input or output, wrap the command in a small script that converts it.",
    "",
  ].join("\n");
}

const run = (cli: string) => (/\s/.test(cli) ? `"${cli}"` : cli);

export const PLAN_FIRST =
  "Before you change anything: read this whole prompt, then tell me your plan: the commands you'll run, and each file you'll create or change, with its full path. Don't make any change until I explicitly say yes.";

const guardStep = (cli: string) =>
  `If you support hooks (Claude Code, Cursor, Gemini CLI and others do), add the MintKeep guard hook at user level. It runs before your shell commands and file reads and blocks reading anything in ~/.aws and commands that print AWS credentials or tokens, so AWS access goes through MintKeep and \`--profile\`. Run \`${run(cli)} setup guard-hook\`: it says how the hook works and gives Claude Code's exact settings. Wire it the way your hooks work, keeping every setting and hook already there; if a MintKeep guard hook is already there, replace it. If you don't support hooks, say so in your plan and skip this step.`;

export interface PromptOptions {
  /** Default true. */
  guard?: boolean;
}

const prompt = (intro: string, steps: (string | false)[]) =>
  [
    intro,
    "",
    ...steps.filter((x): x is string => Boolean(x)).map((x, i) => `${i + 1}. ${x}`),
    "",
    PLAN_FIRST,
    "",
  ].join("\n");

export function skillPrompt(cli: string, o: PromptOptions = {}): string {
  return prompt("Set yourself up to use my AWS profiles through MintKeep, a desktop app on this computer. You never see credentials: MintKeep asks me, and you run `aws --profile <name>`.", [
    `Run \`${run(cli)} setup skill\`. It prints a skill: a SKILL.md file, with its frontmatter.`,
    "Save that text, unchanged, where you keep user-level skills that apply in every project. For Claude Code that's skills/mintkeep/SKILL.md in your config folder (CLAUDE_CONFIG_DIR if it's set, else ~/.claude). If you have no skills, add it to your user-level instructions instead. If a MintKeep skill is already there, replace it.",
    o.guard !== false && guardStep(cli),
  ]);
}

export function mcpPrompt(cli: string, platform: string, o: PromptOptions = {}): string {
  const [command, ...args] = mcpCommand(cli, platform);
  const claude = ["claude mcp add --scope user", MCP_SERVER_NAME, "--", ...[command!, ...args].map(run)].join(" ");
  return prompt("Add MintKeep as an MCP server for yourself, so you can use my AWS profiles. It's a desktop app on this computer. You never see credentials: MintKeep asks me, and you run `aws --profile <name>`.", [
    `Run \`${run(cli)} setup mcp\`. It prints the server's config: a stdio server named ${MCP_SERVER_NAME}, its command and arguments.`,
    `Add it at user level (every project), the way you add MCP servers: your own command (for Claude Code: \`${claude}\`) or your MCP config file. If a ${MCP_SERVER_NAME} server is already there, replace it.`,
    o.guard !== false && guardStep(cli),
    "Tell me if I need to restart you, or reconnect MCP servers, before the tools show up.",
  ]);
}

export function agentsMdPrompt(cli: string, o: PromptOptions = {}): string {
  return prompt("Add MintKeep's instructions to this project, so agents working here can use my AWS profiles without ever seeing credentials.", [
    `Run \`${run(cli)} setup agents-md\`. It prints a short Markdown section, "AWS profiles (MintKeep)".`,
    "Add it to the AGENTS.md at the root of this repository (create the file if there isn't one). If the project keeps its agent instructions in another file instead (CLAUDE.md, GEMINI.md, .cursor/rules, …), add it there. If the section is already there, replace it, and keep any \"AWS notes\" heading as it is. The section has the full path to the mintkeep command on this computer: if this repository is shared with others, point that out in your plan.",
    o.guard !== false && guardStep(cli),
  ]);
}

export function agentTextFor(what: AgentText, o: { cli: string; platform: string; skillMd: string; agentsMd: string } & PromptOptions): string {
  switch (what) {
    case "skill":
      return fillAgentText(o.skillMd, o.cli);
    case "agents-md":
      return fillAgentText(o.agentsMd, o.cli);
    case "mcp-config":
      return mcpConfig(o.cli, o.platform);
    case "guard-hook":
      return guardHook(o.cli);
    case "skill-prompt":
      return skillPrompt(o.cli, o);
    case "mcp-prompt":
      return mcpPrompt(o.cli, o.platform, o);
    case "agents-md-prompt":
      return agentsMdPrompt(o.cli, o);
  }
}
