import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import { ref } from "vue";
import { DEFAULT_SECURITY } from "../../shared/agentSecurity";
import type { AgentRequestEntry } from "../../shared/agents";
import type { AppStore } from "../composables/useAppState";
import AgentBlockedNotice from "./AgentBlockedNotice.vue";
import AgentRequestLine from "./settings/AgentRequestLine.vue";

const policy = (Resource: string) => JSON.stringify({ Version: "2012-10-17", Statement: [{ Effect: "Allow", Action: "s3:ListBucket", Resource }] });
const line = (o: Partial<AgentRequestEntry> = {}): AgentRequestEntry => ({
  id: "r1", at: new Date().toISOString(), profile: "prod-admin", caller: "Claude Code", sessionName: "Nightly report", policy: policy("*"), via: "request", decision: "waiting", count: 1, ...o,
});

describe("AgentBlockedNotice", () => {
  it("shows the newest; Review opens that one, Dismiss hides all", async () => {
    const w = mount(AgentBlockedNotice, { props: { requests: [line({ id: "r2", note: "It needs you to unlock the vault." }), line()] } });
    expect(w.text()).toContain("Claude Code was blocked on prod-admin at");
    expect(w.text()).toContain("Nightly report · It needs you to unlock the vault. · 1 more blocked");
    await w.find('[data-testid="agent-blocked-review"]').trigger("click");
    await w.find('[data-testid="agent-blocked-dismiss"]').trigger("click");
    expect(w.emitted("review")).toEqual([["r2"]]);
    expect(w.emitted("dismiss")).toEqual([[["r2", "r1"]]]);
  });
});

describe("AgentRequestLine, blocked", () => {
  const remembered = [{ id: "m1", profile: "prod-admin", caller: "Claude Code", policy: policy("arn:aws:s3:::logs"), at: "2026-12-01T00:00:00Z" }];
  const store = { state: ref({ agents: { security: { ...DEFAULT_SECURITY, remembered } } }) } as unknown as AppStore;
  const open = (r: AgentRequestEntry) => mount(AgentRequestLine, { props: { store, r, open: true } });

  it("shows what goes beyond the remembered policy, above the button", () => {
    const w = open(line());
    expect(w.find('[data-testid="agents-request-gaps"]').text()).toMatch(/s3:ListBucket on any resource\s*You remembered it on arn:aws:s3:::logs/);
    expect(w.find('[data-testid="agents-request-remember-button"]').exists()).toBe(true);
  });

  it("a run that needed an unlock has nothing to approve", () => {
    const w = open(line({ note: "It needs you to unlock the vault." }));
    expect(w.find('[data-testid="agents-request-note"]').text()).toContain("unlock the vault");
    expect(w.find('[data-testid="agents-request-remember"]').exists()).toBe(false);
  });
});
