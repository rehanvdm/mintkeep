import { describe, expect, test } from "bun:test";
import { applyChange, DEFAULT_SECURITY, readSecurity } from "./agentSecurity";
import { agentToolsText, readToolRules, SERVICE_IDS, SERVICES, serviceOf, shownCommand, tokenProblem, TOOL_IDS, toolRule } from "./tools";

test("every tool belongs to one service", () => {
  expect(SERVICE_IDS.flatMap((s) => SERVICES[s].tools).sort()).toEqual([...TOOL_IDS].sort());
  expect(serviceOf("git")).toBe("github");
});

describe("tokenProblem", () => {
  test("only what can go into a header", () => {
    expect(tokenProblem("ghp_abc")).toBeUndefined();
    expect(tokenProblem("")).toBe("Paste the token");
    for (const bad of ["a b", "a\nb", "a\r\nX-Other: 1", "é"]) expect(tokenProblem(bad)).toContain("no spaces");
    expect(tokenProblem("x".repeat(5000))).toContain("too long");
  });
});

describe("shownCommand", () => {
  const cases: [Parameters<typeof shownCommand>, string][] = [
    [["gh", ["pr", "create", "--title", "Add it", "--body", "long text"]], "gh-mk pr create --title 'Add it' --body …"],
    [["gh", ["secret", "set", "NPM", "-b", "npm_value"]], "gh-mk secret set NPM -b …"],
    [["doppler", ["secrets", "set", "KEY=value"]], "doppler-mk secrets set KEY=…"],
    [["doppler", ["--token", "dp.pt.abcdefghijkl"]], "doppler-mk --token …"],
    [["depot", ["build", "--build-arg", "NPM_TOKEN=abc", "."]], "depot-mk build --build-arg NPM_TOKEN=… ."],
    [["git", ["clone", "https://ghp_abcdefghijklmnop@github.com/a/b"]], "git-mk clone https://…@github.com/a/b"],
  ];
  test.each(cases)("%p", ([tool, args], shown) => expect(shownCommand(tool, args)).toBe(shown));
});

describe("rules", () => {
  test("the defaults: an agent asks before a change, the user does not", () => {
    expect(toolRule(undefined, "github", "agents")).toBe("changes");
    expect(toolRule({ github: { agents: "deny" } }, "github", "you")).toBe("allow");
  });

  test("only known services, callers and rules come from a file", () => {
    expect(readToolRules({ github: { agents: "allow", you: "yes", other: "deny" }, gitlab: { agents: "deny" }, depot: null })).toEqual({ github: { agents: "allow" } });
    expect(readToolRules("x")).toEqual({});
  });

  test("a change goes into the vault's settings, and a wrong one does not", () => {
    const change = (service: string, rule: string) => applyChange(DEFAULT_SECURITY, { kind: "tool", service, caller: "agents", rule } as never, { now: 0 } as never);
    const r = change("github", "deny");
    expect(r.ok && r.next.tools).toEqual({ github: { agents: "deny" } });
    expect(r.ok && readSecurity(JSON.parse(JSON.stringify(r.next))).tools).toEqual({ github: { agents: "deny" } });
    expect(change("__proto__", "deny").ok).toBe(false);
    expect(change("github", "always").ok).toBe(false);
  });
});

test("the text for agents names the commands of the connected services", () => {
  expect(agentToolsText(["github", "depot"])).toStartWith("Use `gh-mk`, `git-mk` and `depot-mk` in place of `gh`, `git` and `depot`");
});
