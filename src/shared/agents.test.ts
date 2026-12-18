import { describe, expect, test } from "bun:test";
import { groupActivity, type AgentBlockEntry, type AgentRequestEntry } from "./agents";

const req = (id: string, at: string, o: Partial<AgentRequestEntry> = {}): AgentRequestEntry => ({
  id,
  at: `2026-12-06T10:${at}:00.000Z`,
  profile: "dev",
  caller: "Claude Code",
  via: "request",
  decision: "allowed",
  count: 1,
  ...o,
});
const block = (id: string, at: string, o: Partial<AgentBlockEntry> = {}): AgentBlockEntry => ({ id, at: `2026-12-06T10:${at}:00.000Z`, caller: "Claude Code", kind: "env", count: 1, ...o });
const ids = (g: ReturnType<typeof groupActivity>[number]) => g.lines.map((l) => (l.kind === "request" ? l.r.id : l.kind === "block" ? l.b.id : l.e.id));

describe("groupActivity", () => {
  test("by chat ID, by agent and title, by agent alone; newest group first, lines newest first", () => {
    const groups = groupActivity(
      [
        req("r5", "05", { agentSessions: ["chat-a", "chat-b"], sessionName: "S3 audit" }),
        req("r4", "04", { sessionName: "No ID chat" }),
        req("r3", "03"),
        req("r2", "02", { agentSessions: ["chat-a"] }),
        req("r1", "01", { caller: "Codex" }),
      ],
      [block("b2", "06", { agentSession: "chat-a" }), block("b1", "00")],
    );
    expect(groups.map((g) => [g.caller, g.agentSession, g.sessionName, ids(g)])).toEqual([
      ["Claude Code", "chat-a", "S3 audit", ["b2", "r5", "r2"]],
      ["Claude Code", undefined, "No ID chat", ["r4"]],
      ["Claude Code", undefined, undefined, ["r3", "b1"]],
      ["Codex", undefined, undefined, ["r1"]],
    ]);
    expect(groups[0]!.at).toBe("2026-12-06T10:06:00.000Z");
  });

  test("the same chat ID under two agents is two groups", () => {
    const groups = groupActivity([req("r2", "02", { agentSessions: ["x"] }), req("r1", "01", { caller: "Codex", agentSessions: ["x"] })], []);
    expect(groups.map((g) => g.caller)).toEqual(["Claude Code", "Codex"]);
  });

  test("nothing yet: no groups", () => {
    expect(groupActivity([], [])).toEqual([]);
  });
});
