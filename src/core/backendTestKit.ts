import { readFile } from "node:fs/promises";
import type { Prompt } from "../shared/types";
import type { Backend } from "./backend";

/** Run the `mintkeep` command without blocking this process (the app answering it runs here too). */
export async function runTool(path: string, args: string[], env: Record<string, string> = {}) {
  const proc = Bun.spawn([path, ...args], { env: { PATH: process.env.PATH, ...env }, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { code: await proc.exited, stdout, stderr };
}

export const promptWaiter = (backend: Backend) => async (kind: Prompt["kind"]) => {
  for (let i = 0; i < 200; i++) {
    const p = (await backend.getState()).prompts.find((x) => x.kind === kind);
    if (p) return p;
    await Bun.sleep(25);
  }
  throw new Error(`no ${kind} prompt`);
};

export const openedIn = (env: { MINTKEEP_OPEN_LOG: string }) => async () => (await readFile(env.MINTKEEP_OPEN_LOG, "utf8").catch(() => "")).trim().split("\n").filter(Boolean);
