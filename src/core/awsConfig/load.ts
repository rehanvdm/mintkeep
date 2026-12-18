import { readFile, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import type { Env } from "../env";
import { parseProfiles, type ParsedProfiles } from "./profiles";

export interface AwsPaths {
  configFile: string;
  credentialsFile: string;
}

export function expandHome(p: string, home: string): string {
  return p === "~" || p.startsWith("~/") || p.startsWith("~\\") ? join(home, p.slice(1)) : p;
}

/** The reverse of expandHome: `<home>/x/y` → `~/x/y`. */
export function tildeHome(p: string, home: string, separator: string = sep): string {
  if (!home || home === separator) return p;
  return p === home ? "~" : p.startsWith(home + separator) ? `~${separator}${p.slice(home.length + 1)}` : p;
}

/** null / missing = the default for that file. */
export interface AwsPathOverrides {
  configFile?: string | null;
  credentialsFile?: string | null;
}

/** Same rules as the AWS CLI. A file chosen in Settings wins. */
export function resolveAwsPaths(env: Env, home: string, overrides: AwsPathOverrides = {}): AwsPaths {
  const defaultDir = join(home, ".aws");
  const pick = (chosen: string | null | undefined, fromEnv: string | undefined, name: string) =>
    chosen ? expandHome(chosen, home) : fromEnv ? expandHome(fromEnv, home) : join(defaultDir, name);
  return {
    configFile: pick(overrides.configFile, env.AWS_CONFIG_FILE, "config"),
    credentialsFile: pick(overrides.credentialsFile, env.AWS_SHARED_CREDENTIALS_FILE, "credentials"),
  };
}

/** The AWS CLI we run must read the same files as the app. */
export function awsPathsEnv(paths: AwsPaths): Env {
  return { AWS_CONFIG_FILE: paths.configFile, AWS_SHARED_CREDENTIALS_FILE: paths.credentialsFile };
}

/** `path` must be resolved already. */
export function isInside(path: string, dir: string): boolean {
  const r = relative(dir, path);
  return r === "" || (!r.startsWith("..") && !isAbsolute(r));
}

/**
 * The file may not exist yet (the app creates it on the first save), but its folder must. `insideDir` (fixture mode)
 * keeps it in that folder.
 */
export async function awsFileProblem(input: string, home: string, insideDir?: string): Promise<string | undefined> {
  const path = expandHome(input, home);
  if (!isAbsolute(path)) return "Use a full path, e.g. ~/aws-test/config.";
  if (insideDir && !isInside(path, insideDir)) return `Fixture mode only uses files in ${insideDir}.`;
  const kind = async (p: string) => {
    try {
      return (await stat(p)).isDirectory() ? "dir" : "file";
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      return code === "ENOENT" || code === "ENOTDIR" ? "missing" : `error:${code ?? String(err)}`;
    }
  };
  const self = await kind(path);
  if (self === "dir") return "That's a folder. Add the file name, e.g. …/config.";
  if (self.startsWith("error:")) return `Can't read ${path} (${self.slice(6)}).`;
  if (self === "missing" && (await kind(dirname(path))) !== "dir") return `The folder ${dirname(path)} doesn't exist.`;
  return undefined;
}

async function readIfExists(path: string, warnings: string[]): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") warnings.push(`Can't read ${path}: ${code ?? String(err)}`);
    return "";
  }
}

export async function readAwsFiles(paths: AwsPaths): Promise<{ configText: string; credentialsText: string; warnings: string[] }> {
  const warnings: string[] = [];
  const [configText, credentialsText] = await Promise.all([
    readIfExists(paths.configFile, warnings),
    readIfExists(paths.credentialsFile, warnings),
  ]);
  return { configText, credentialsText, warnings };
}

export async function loadProfiles(paths: AwsPaths): Promise<ParsedProfiles> {
  const { configText, credentialsText, warnings } = await readAwsFiles(paths);
  const parsed = parseProfiles(configText, credentialsText);
  return { ...parsed, warnings: [...warnings, ...parsed.warnings] };
}
