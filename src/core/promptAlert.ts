import { blockedRequests, type AgentRequestEntry } from "../shared/agents";
import type { Prompt } from "../shared/types";

export interface PromptAlertPort {
  sound(why: "prompt" | "blocked"): void;
  badge(count: number): void;
}

export function createPromptAlert(d: {
  port?: PromptAlertPort;
  prompts(): Prompt[];
  requests(): AgentRequestEntry[];
  settings(): Promise<{ promptSound: boolean; promptBadge: boolean }>;
}) {
  /** What waited at the last alert: a higher count is a new one, so it plays the sound. */
  let alerted = { prompts: 0, blocked: 0 };
  return async () => {
    if (!d.port) return;
    const last = alerted;
    // Kept before the await: one request changes the agents' state more than once, and must play one sound.
    alerted = { prompts: d.prompts().filter((p) => p.requestedBy === "cli").length, blocked: blockedRequests(d.requests()).length };
    const why = alerted.prompts > last.prompts ? "prompt" : alerted.blocked > last.blocked ? "blocked" : undefined;
    const s = await d.settings();
    if (s.promptSound && why) d.port.sound(why);
    d.port.badge(s.promptBadge ? alerted.prompts + alerted.blocked : 0);
  };
}
