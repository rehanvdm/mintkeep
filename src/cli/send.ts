import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { withoutAgentMarkers } from "../core/agents/callers";
import { appDataDir, appFiles } from "../core/appPaths";
import type { Env } from "../core/env";
import { ipcRequest } from "../core/ipc/client";
import type { IpcCall, IpcResponse } from "../core/ipc/protocol";
import { PROMPT_CHAIN_MS } from "../core/sessions/prompts";

const LAUNCH_WAIT_MS = 30_000;
/** `guard` asks for its settings and reports a block only if the app answers right away: the agent's tool call waits on the hook. */
export const GUARD_REPORT_MS = 1500;
/** `request` / `console` can wait for the agent prompt, an unlock, an MFA code and an SSO sign-in in turn. */
export const AGENT_WAIT_MS = 30 * 60_000;

function launchApp(env: Env): boolean {
  let cmd: string[];
  try {
    cmd = JSON.parse(env.MINTKEEP_LAUNCH ?? "");
  } catch {
    return false;
  }
  if (!Array.isArray(cmd) || !cmd.length || !cmd.every((c) => typeof c === "string")) return false;
  try {
    spawn(cmd[0]!, cmd.slice(1), { detached: true, stdio: "ignore", env: withoutAgentMarkers(process.env) }).unref();
    return true;
  } catch {
    return false;
  }
}

export type Send = (call: IpcCall) => Promise<IpcResponse>;

export function sender(env: Env, platform: NodeJS.Platform = process.platform): Send {
  const files = appFiles(appDataDir(env, platform, homedir()), platform);
  return async (call) => {
    const guards = call.op === "guard-blocked" || call.op === "guard-settings";
    // Prompts can take a while; give the user a bit longer than the app waits.
    const waitMs = call.op === "request-access" || call.op === "open-console" ? AGENT_WAIT_MS : guards ? GUARD_REPORT_MS : PROMPT_CHAIN_MS + 30_000;
    const opts = { socket: files.socket, tokenFile: files.ipcToken, timeoutMs: waitMs };
    const launches = call.op !== "status" && call.op !== "terminal-env" && !guards;
    let r = await ipcRequest(call, opts);
    if (!r.ok && r.code === "not_running" && launches && launchApp(env)) {
      const deadline = Date.now() + LAUNCH_WAIT_MS;
      while (!r.ok && r.code === "not_running" && Date.now() < deadline) {
        await new Promise((res) => setTimeout(res, 500));
        r = await ipcRequest(call, opts);
      }
    }
    return r;
  };
}
