import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import type { ProtectedSettings, SecurityChangeResult } from "../shared/agentSecurity";
import type { SetAwsFilesRequest, SetAwsFilesResult, SetToolsRequest, SetToolsResult } from "../shared/types";
import { detectAwsCli } from "./awsCli";
import { awsFileProblem, expandHome, isInside, resolveAwsPaths, tildeHome } from "./awsConfig";
import type { Env } from "./env";
import { writeSettings, type Settings } from "./settings";
import type { SettingsStore } from "./settingsStore";

export interface ToolContext {
  mode: "fixture" | "real";
  env: Env;
  home: string;
  platform: NodeJS.Platform;
  dataDir: string;
}

/** Fixture mode never uses AWS files outside its data dir, whatever settings.json says. */
export const allowedFile = (c: ToolContext, p: string | null) => (p && (c.mode !== "fixture" || isInside(expandHome(p, c.home), c.dataDir)) ? p : null);

/** Fixture mode only runs programs inside its data dir, or the stub. */
export function allowedTool(c: ToolContext, p: string | null): string | undefined {
  if (!p) return undefined;
  const path = expandHome(p, c.home);
  return c.mode !== "fixture" || isInside(path, c.dataDir) || path === c.env.MINTKEEP_AWS_BIN ? path : undefined;
}

/**
 * Settings never shows "default" / "automatic": each path setting that's still empty gets what's found now and is
 * saved.
 */
export async function fillPaths(c: ToolContext, settingsFile: string, s: Settings): Promise<Settings> {
  const fill: Partial<Settings> = {};
  const found = resolveAwsPaths(c.env, c.home);
  const keep = (p: string) => tildeHome(p, c.home);
  if (!s.awsConfigFile && allowedFile(c, found.configFile)) fill.awsConfigFile = keep(found.configFile);
  if (!s.awsCredentialsFile && allowedFile(c, found.credentialsFile)) fill.awsCredentialsFile = keep(found.credentialsFile);
  if (!Object.keys(fill).length) return s;
  const next = { ...s, ...fill };
  // Not saved (read-only folder)? Still used for this run, and tried again on the next start.
  await writeSettings(settingsFile, next).catch(() => undefined);
  return next;
}

/**
 * `onSaved`: the AWS CLI has to be detected again. `saveTools` keeps the programs in the vault, because they get
 * credentials.
 */
export function createToolSettings(
  c: ToolContext,
  store: SettingsStore,
  onSaved: () => void,
  saveTools: (set: Partial<Pick<ProtectedSettings, "awsCli" | "firefox">>) => Promise<SecurityChangeResult>,
) {
  async function setTools(req: SetToolsRequest): Promise<SetToolsResult> {
    const invalid = (field: keyof SetToolsRequest, message: string) => ({ ok: false as const, code: "invalid" as const, field, message });
    const pick = (v: unknown) => (v === undefined ? undefined : typeof v === "string" ? v.trim() : null);
    const awsCli = pick(req.awsCli);
    const firefox = pick(req.firefox);
    if (awsCli === null) return invalid("awsCli", "Expected a path.");
    if (firefox === null) return invalid("firefox", "Expected a path.");
    if (awsCli === "") return invalid("awsCli", "Choose the aws program.");
    if (firefox === "") return invalid("firefox", "Choose Firefox.");
    if (awsCli) {
      const path = expandHome(awsCli, c.home);
      if (!isAbsolute(path)) return invalid("awsCli", "Use a full path, e.g. /usr/local/bin/aws.");
      if (!allowedTool(c, path)) return invalid("awsCli", "Fixture mode only runs programs inside its data folder.");
      const st = (await detectAwsCli({ env: c.env, platform: c.platform, home: c.home, override: path })).status;
      if (st.status === "missing") return invalid("awsCli", "There's no program there, or it can't be run.");
      if (st.status === "error") return invalid("awsCli", `It didn't answer \`--version\` like the AWS CLI: ${st.message}`);
      if (st.status === "v1") return invalid("awsCli", `That's AWS CLI ${st.version}. MintKeep needs version 2.`);
    }
    if (firefox) {
      const path = expandHome(firefox, c.home);
      if (!isAbsolute(path)) return invalid("firefox", "Use a full path.");
      const info = await stat(path).catch(() => undefined);
      if (!info) return invalid("firefox", "There's nothing at that path.");
      const bundle = c.platform === "darwin" && /\.app\/?$/.test(path);
      if (info.isDirectory() && !bundle) return invalid("firefox", c.platform === "darwin" ? "Choose the app (Firefox.app) or its program." : "That's a folder. Choose the program.");
    }
    const kept = saved(await saveTools({ ...(awsCli && { awsCli }), ...(firefox && { firefox }) }));
    // The hint after it: a cancelled unlock must not make every start ask for one.
    if (!kept.ok) return kept;
    // Another Firefox can have other add-ons: check it before its first sign-in.
    const recheck = firefox && (await store.get()).consoleBrowser !== "default";
    return store.save({ ownTools: true, ...(recheck && { consoleBrowser: "ask" }) });
  }

  async function setAwsFiles(req: SetAwsFilesRequest): Promise<SetAwsFilesResult> {
    const update: Pick<Settings, "awsConfigFile" | "awsCredentialsFile"> = { awsConfigFile: null, awsCredentialsFile: null };
    const fields = [
      ["configFile", "awsConfigFile"],
      ["credentialsFile", "awsCredentialsFile"],
    ] as const;
    for (const [field, key] of fields) {
      const value = req[field];
      if (typeof value !== "string") return { ok: false, code: "invalid", field, message: "Expected a path." };
      const path = value.trim();
      // Never blank: there's no "default" to fall back to in Settings.
      if (!path) return { ok: false, code: "invalid", field, message: "Choose a file." };
      const problem = await awsFileProblem(path, c.home, c.mode === "fixture" ? c.dataDir : undefined);
      if (problem) return { ok: false, code: "invalid", field, message: problem };
      update[key] = path;
    }
    return saved(await store.save(update));
  }

  function saved<R extends { ok: boolean }>(r: R): R {
    if (r.ok) onSaved();
    return r;
  }

  return { setTools, setAwsFiles };
}
