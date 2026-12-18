// Spawn wrapper for the AWS CLI v2. Never uses a shell; args are passed as an array.
// Callers must not log stdout of credential commands.
import { spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";
import type { CliStatus } from "../../shared/types";
import type { Env } from "../env";

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
  aborted?: boolean;
}

export interface RunOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  /** `undefined` removes a variable. Used to pass vault keys (never in args). */
  env?: Env;
}

export interface AwsCli {
  readonly path: string;
  run(args: string[], opts?: RunOptions): Promise<RunResult>;
}

export interface FindOptions {
  env: Env;
  platform: NodeJS.Platform;
  home: string;
  isExecutable?: (path: string) => boolean;
  override?: string;
}

export function isExecutableFile(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export const pathDirs = (env: Env, platform: NodeJS.Platform) => (env.PATH ?? env.Path ?? "").split(platform === "win32" ? ";" : delimiter).filter(Boolean);

/** Checks the usual install locations too, because GUI apps on macOS start with a minimal PATH. */
export function findAwsCli({ env, platform, home, isExecutable = isExecutableFile, override }: FindOptions): string | undefined {
  if (override) return isExecutable(override) ? override : undefined;
  if (env.MINTKEEP_AWS_BIN) return isExecutable(env.MINTKEEP_AWS_BIN) ? env.MINTKEEP_AWS_BIN : undefined;

  const win = platform === "win32";
  const dirs = pathDirs(env, platform);
  if (win) {
    const pf = env.ProgramFiles ?? "C:\\Program Files";
    dirs.push(`${pf}\\Amazon\\AWSCLIV2`);
  } else {
    dirs.push("/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", join(home, ".local", "bin"));
    if (platform === "linux") dirs.push("/snap/bin");
    if (platform === "darwin") dirs.push("/usr/local/aws-cli");
  }
  const names = win ? ["aws.exe", "aws.cmd"] : ["aws"];
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = win ? `${dir.replace(/[\\/]+$/, "")}\\${name}` : join(dir, name);
      if (isExecutable(candidate)) return candidate;
    }
  }
  return undefined;
}

export function createAwsCli(path: string, baseEnv: Env): AwsCli {
  const env: Env = { ...baseEnv, AWS_PAGER: "", AWS_CLI_AUTO_PROMPT: "off" };
  return {
    path,
    run(args, { timeoutMs = 30_000, signal, env: extra } = {}) {
      return new Promise((resolve) => {
        if (signal?.aborted) {
          resolve({ code: -1, stdout: "", stderr: "", aborted: true });
          return;
        }
        let stdout = "";
        let stderr = "";
        let child;
        try {
          const callEnv = Object.fromEntries(Object.entries({ ...env, ...extra }).filter((e): e is [string, string] => e[1] !== undefined));
          child = spawn(path, args, { env: callEnv, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
        } catch (err) {
          resolve({ code: -1, stdout: "", stderr: String(err) });
          return;
        }
        const proc = child;
        // Timeout and abort resolve right away: grandchildren can keep the pipes (and "close") open after kill.
        const timer = setTimeout(() => finish({ code: -1, stdout, stderr, timedOut: true }, true), timeoutMs);
        const onAbort = () => finish({ code: -1, stdout, stderr, aborted: true }, true);
        function finish(result: RunResult, kill = false) {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          if (kill) proc.kill();
          resolve(result);
        }
        signal?.addEventListener("abort", onAbort, { once: true });
        child.stdout.setEncoding("utf8").on("data", (d: string) => (stdout += d));
        child.stderr.setEncoding("utf8").on("data", (d: string) => (stderr += d));
        child.on("error", (err) => finish({ code: -1, stdout, stderr: stderr || err.message }));
        child.on("close", (code) => finish({ code: code ?? -1, stdout, stderr }));
      });
    },
  };
}

/** e.g. "aws-cli/2.31.0 Python/3.13.7 Darwin/25.0.0 exe/arm64" */
export function parseCliVersion(text: string): { version: string; major: number } | undefined {
  const m = /aws-cli\/(\d+)\.(\d+)\.(\d+)/.exec(text);
  return m ? { version: `${m[1]}.${m[2]}.${m[3]}`, major: Number(m[1]) } : undefined;
}

export type DetectedCli =
  | { status: Extract<CliStatus, { status: "ok" }>; cli: AwsCli }
  | { status: Exclude<CliStatus, { status: "ok" }>; cli?: undefined };

/** Find the CLI and check it is v2 (v1 lacks `configure export-credentials` and sso-session support). */
export async function detectAwsCli(opts: FindOptions): Promise<DetectedCli> {
  const path = findAwsCli(opts);
  if (!path) return { status: { status: "missing" } };
  const cli = createAwsCli(path, opts.env);
  const r = await cli.run(["--version"], { timeoutMs: 15_000 });
  // CLI v1 prints its version to stderr.
  const parsed = parseCliVersion(r.stdout) ?? parseCliVersion(r.stderr);
  if (r.code !== 0 || !parsed) {
    return { status: { status: "error", message: (r.stderr || r.stdout || `exit code ${r.code}`).trim().slice(0, 300) } };
  }
  if (parsed.major < 2) return { status: { status: "v1", version: parsed.version, path } };
  return { status: { status: "ok", version: parsed.version, path }, cli };
}
