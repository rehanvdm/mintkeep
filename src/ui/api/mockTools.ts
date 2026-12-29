// The CLI tools (gh-mk, ...) without a VM. The rules, the prompts and the grants are the real ones.
// window.__mkMock.runTool({ tool: "gh", args: ["pr", "create"], caller: "Claude Code", kind: "change", what: "POST /repos/acme/demo/pulls" })
// plays a command. Its result ("done" or the reason of a refusal) lands in window.__mkMock.toolResults.
import type { Api } from "../../shared/api";
import type { AgentSecurity } from "../../shared/agentSecurity";
import { SERVICES, serviceOf, shownCommand, tokenProblem, type ConnectToolResult, type ServiceId, type ToolRun, type ToolsState } from "../../shared/tools";
import { createAccess } from "../../core/tools/access";
import type { Prompts } from "../../core/sessions/prompts";
import { ensureUnlocked, UNLOCK_FAILED, type VaultUse } from "../../core/vault/use";
import type { MockLog, MockToolRun } from "./mockLog";
import type { MockOptions } from "./mockScenario";

const TOTAL = 55_359_965;
const WHO: Record<ServiceId, string> = { github: "octocat", doppler: "Acme", depot: "Acme" };
const FOLDER = "/Users/sam/code/demo";
type ToolsApi = Pick<Api, "setUpTools" | "removeTools" | "connectTool" | "moveToolLogin" | "disconnectTool" | "answerToolPrompt" | "endToolGrant" | "stopToolVm">;

export interface MockToolsDeps {
  scenario: NonNullable<MockOptions["tools"]>;
  log: MockLog;
  delay: number;
  prompts: Prompts;
  vaultUse: VaultUse;
  security: { now(): AgentSecurity };
  notify(): void;
  needsLogin(service: ServiceId): void;
}

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

/** What the page shows after some use. */
function usedRuns(): ToolRun[] {
  const run = (id: string, minutes: number, r: Partial<ToolRun> & Pick<ToolRun, "tool" | "command">): ToolRun => ({ id, at: ago(minutes), folder: FOLDER, state: "done", code: 0, ms: 840, requests: [], started: [], ...r });
  return [
    run("t6", 2, {
      tool: "gh",
      command: "gh-mk pr create --title 'Add retries' --body …",
      caller: "Claude Code",
      agentSession: "5f0c2a1e-7d1b-4a63-9a55-0b8a6f0d9c21",
      approved: "asked",
      ms: 9400,
      requests: [
        { what: "POST /graphql", host: "api.github.com", status: 200, decision: "passed" },
        { what: "GraphQL PullRequestCreate", host: "api.github.com", status: 200, decision: "asked" },
      ],
      started: ["git rev-parse HEAD"],
    }),
    run("t5", 3, { tool: "git", command: "git-mk push -q origin retries", caller: "Claude Code", approved: "asked", ms: 2100, requests: [{ what: "Push to acme/demo", host: "github.com", status: 200, decision: "asked" }] }),
    run("t4", 14, { tool: "gh", command: "gh-mk repo delete acme/demo --yes", caller: "Codex", state: "refused", code: 1, why: "Denied in MintKeep.", requests: [{ what: "DELETE /repos/acme/demo", host: "api.github.com", decision: "refused" }] }),
    run("t3", 32, { tool: "doppler", command: "doppler-mk run -- npm start", requests: [{ what: "The secrets of demo/dev", host: "api.doppler.com", status: 200, decision: "passed" }], started: ["npm start"], ms: 61_000 }),
    run("t2", 51, { tool: "gh", command: "gh-mk pr list", caller: "Claude Code", requests: [{ what: "POST /graphql", host: "api.github.com", status: 200, decision: "passed" }] }),
  ];
}

export function createMockTools({ scenario, log, delay, prompts, vaultUse, security, notify, needsLogin }: MockToolsDeps) {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const on = scenario === "on" || scenario === "refused";
  const access = createAccess({ prompts, security: () => security.now(), now: Date.now, onChange: () => notify() });
  let setup: ToolsState["setup"] =
    scenario === "none" || scenario === "failed" || scenario === "unsupported"
      ? { status: "none", total: TOTAL }
      : scenario === "downloading"
        ? { status: "downloading", total: TOTAL, done: TOTAL * 0.4 }
        : { status: "ready", total: TOTAL };
  let vm: ToolsState["vm"] = "off";
  let logins: ToolsState["logins"] = on ? { github: { who: WHO.github, at: ago(3 * 24 * 60), ...(scenario === "refused" ? { refused: true } : {}) }, doppler: { who: WHO.doppler, at: ago(2 * 24 * 60) } } : {};
  let runs: ToolRun[] = on ? usedRuns() : [];
  let seq = 0;

  async function write(service: ServiceId, reason: string, token?: string): Promise<ConnectToolResult> {
    return vaultUse.use(async () => {
      const open = await ensureUnlocked(vaultUse.vault, prompts, { profile: "", requestedBy: "app", reason });
      if (open === "no_vault") return { ok: false, code: "no_vault", message: "There is no vault yet." };
      if (open !== "ok") return { ok: false, code: "locked", message: UNLOCK_FAILED[open] };
      const now = (await vaultUse.vault.getTools()) ?? { homeKey: "", logins: {} };
      const { [service]: _, ...rest } = now.logins;
      await vaultUse.vault.setTools({ ...now, logins: token ? { ...rest, [service]: token } : rest });
      const { [service]: _old, ...others } = logins;
      logins = token ? { ...others, [service]: { who: WHO[service], at: new Date().toISOString() } } : others;
      return { ok: true, who: WHO[service] };
    });
  }

  async function play({ tool, args, caller, kind = "run", what, unattended = false }: MockToolRun) {
    const service = serviceOf(tool);
    const command = shownCommand(tool, args);
    const id = `m${++seq}`;
    const patch = (p: Partial<ToolRun>) => {
      runs = runs.map((r) => (r.id === id ? { ...r, ...p } : r));
      notify();
    };
    const end = (p: Partial<ToolRun>, result: string) => {
      patch(p);
      log.toolResults.push(result);
    };
    runs = [{ id, at: new Date().toISOString(), tool, command, folder: FOLDER, ...(caller ? { caller } : {}), state: "running", requests: [], started: [] }, ...runs];
    vm = "on";
    notify();
    if (!logins[service]) {
      if (!caller) needsLogin(service);
      return end({ state: "refused", code: 77, why: `${SERVICES[service].name} is not connected. Open MintKeep, then CLI tools, and connect it.` }, "not connected");
    }
    const started = Date.now();
    const about = { service, tool, command, folder: FOLDER };
    const r = await access.check({ key: id, about, ...(caller ? { caller } : {}), unattended, waiting: (w) => patch({ state: w ? "waiting" : "running" }) }, kind, what);
    const request = what ? { requests: [{ what, host: service === "github" ? "api.github.com" : `api.${service}.${service === "depot" ? "dev" : "com"}`, decision: r.ok ? (r.asked ? ("asked" as const) : ("passed" as const)) : ("refused" as const), ...(r.ok ? { status: 200 } : {}) }] } : {};
    if (!r.ok) return end({ state: "refused", code: 77, why: r.message, ...request }, r.message);
    end({ state: "done", code: 0, ms: Date.now() - started, ...(r.asked ? { approved: "asked" } : {}), ...request }, "done");
  }
  log.runTool = (run) => void play(run);

  const api: ToolsApi = {
    async setUpTools() {
      log.calls.push("setUpTools");
      for (const part of [0, 0.25, 0.5, 0.75, 1]) {
        setup = { status: "downloading", total: TOTAL, done: TOTAL * part };
        notify();
        await sleep(delay * 3);
        if (scenario === "failed" && part === 0.5) {
          const message = "The download stopped. Check the connection and try again.";
          setup = { status: "failed", total: TOTAL, message };
          notify();
          return { ok: false, code: "failed", message };
        }
      }
      setup = { status: "ready", total: TOTAL };
      return { ok: true };
    },
    async removeTools() {
      log.calls.push("removeTools");
      setup = { status: "none", total: TOTAL };
      vm = "off";
      runs = [];
      access.clear();
    },
    async connectTool({ service, token }) {
      log.calls.push(`connectTool:${service}`);
      await sleep(delay * 3);
      const problem = tokenProblem(token.trim());
      if (problem) return { ok: false, code: "bad_token", message: `${problem}.` };
      if (token.includes("bad")) return { ok: false, code: "bad_token", message: `${SERVICES[service].name} does not accept this token. Make a new one and try again.` };
      return write(service, `Saving the ${SERVICES[service].name} login`, token.trim());
    },
    async moveToolLogin({ service }) {
      log.calls.push(`moveToolLogin:${service}`);
      await sleep(delay * 3);
      return write(service, `Saving the ${SERVICES[service].name} login`, "mock-token");
    },
    async disconnectTool({ service }) {
      log.calls.push(`disconnectTool:${service}`);
      const r = await write(service, `Removing the ${SERVICES[service].name} login`);
      if (!r.ok) return { ok: false, code: r.code === "no_vault" ? "no_vault" : "locked", message: r.message };
      access.clear(service);
      return { ok: true };
    },
    async answerToolPrompt({ id, grant }) {
      log.calls.push(`answerToolPrompt:${grant}`);
      return prompts.answer(id, grant);
    },
    async endToolGrant({ id }) {
      log.calls.push(`endToolGrant:${id}`);
      access.end(id);
    },
    async stopToolVm() {
      log.calls.push("stopToolVm");
      vm = "off";
    },
  };

  return {
    api,
    state: (): ToolsState => ({
      ...(scenario === "unsupported" ? { unsupported: "The CLI tools need a Mac with Apple silicon." } : {}),
      setup,
      vm,
      logins,
      // gh on this computer has a login, as in fixture mode.
      nativeLogins: scenario === "unsupported" ? [] : ["github"],
      grants: access.grants(),
      runs,
    }),
    locked: () => access.clear(),
    async reset() {
      access.clear();
      logins = {};
    },
    ruleChanged: (service: ServiceId) => access.clear(service),
  };
}
