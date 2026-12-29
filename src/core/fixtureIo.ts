// Everything that would touch the real world goes to files in the data folder.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BackendOptions } from "./backend";
import type { Env } from "./env";
import type { FetchLike } from "./http";
import { fixtureOidcFetch, fixturePortalFetch, isOidcUrl, isPortalUrl, type PortalFixture } from "./sso";

/** Env vars fixture mode must set, so nothing can fall back to the user's real files, token cache or CLI. */
export const FIXTURE_ENV = [
  "AWS_CONFIG_FILE",
  "AWS_SHARED_CREDENTIALS_FILE",
  "MINTKEEP_AWS_BIN",
  "MINTKEEP_BIN_DIR",
  "MINTKEEP_CLI_CACHE_DIR",
  "MINTKEEP_DATA_DIR",
  "MINTKEEP_LEGACY_DIR",
  "MINTKEEP_SSO_CACHE_DIR",
  "MINTKEEP_AWS_VAULT_BIN",
  "MINTKEEP_LEAPP_DIR",
  "MINTKEEP_TOOLS_HOME",
  "MINTKEEP_TOOLS_PATH",
] as const;

export const FIXTURE_MACHINE_ID = "fixture-machine-id";

/** Fake keys only. */
export const FIXTURE_KEY_STORE = "fixture-os-vault.json";

export function assertFixtureEnv(env: Env): void {
  const missing = FIXTURE_ENV.filter((k) => !env[k]);
  if (missing.length) throw new Error(`Fixture mode needs ${missing.join(", ")} to be set`);
}

/** Fixture mode never talks to AWS. */
export function fixtureIo(env: Env): Pick<BackendOptions, "fetch" | "openUrl" | "openFirefox" | "launchTerminal" | "readClipboard" | "writeClipboard" | "openPath" | "reg"> {
  const regFile = join(env.MINTKEEP_DATA_DIR ?? ".", "fixture-run-key.json");
  const runKey = (): Record<string, string> => {
    try {
      return JSON.parse(readFileSync(regFile, "utf8")) as Record<string, string>;
    } catch {
      return {};
    }
  };
  let portal: FetchLike | undefined;
  const oidc = fixtureOidcFetch();
  return {
    fetch: async (url, init) => {
      if (isOidcUrl(url)) return oidc(url, init);
      if (isPortalUrl(url)) {
        if (!env.MINTKEEP_SSO_PORTAL_FILE) return { ok: false, status: 500, json: async () => ({}) };
        portal ??= fixturePortalFetch(JSON.parse(readFileSync(env.MINTKEEP_SSO_PORTAL_FILE, "utf8")) as PortalFixture);
        return portal(url, init);
      }
      return { ok: true, status: 200, json: async () => ({ SigninToken: "fixture-signin-token" }) };
    },
    openUrl: (url) => {
      if (env.MINTKEEP_OPEN_LOG) appendFileSync(env.MINTKEEP_OPEN_LOG, url + "\n");
      return true;
    },
    openFirefox: async (_firefox, link) => {
      const params = new URLSearchParams(link.startsWith("ext+container:") ? link.slice("ext+container:".length) : "");
      const url = params.get("url") ?? "";
      const location = url.startsWith("http://127.0.0.1:") && (await fetch(url, { redirect: "manual" })).headers.get("location");
      if (location) params.set("url", location);
      if (env.MINTKEEP_OPEN_LOG) appendFileSync(env.MINTKEEP_OPEN_LOG, (url ? `ext+container:${params}` : link) + "\n");
      return true;
    },
    // The command line holds only the one-time ticket, never credentials.
    launchTerminal: async (spec, name) => {
      if (env.MINTKEEP_OPEN_LOG) appendFileSync(env.MINTKEEP_OPEN_LOG, `terminal:${name} ${JSON.stringify([spec.cmd, ...spec.args])}\n`);
      return { ok: true };
    },
    openPath: (path) => {
      if (env.MINTKEEP_OPEN_LOG) appendFileSync(env.MINTKEEP_OPEN_LOG, `folder:${path}\n`);
      return true;
    },
    reg: async (args) => {
      const name = args[args.indexOf("/v") + 1]!;
      const key = runKey();
      if (args[0] === "query") return { code: name in key ? 0 : 1, stdout: "" };
      if (args[0] === "add") key[name] = args[args.indexOf("/d") + 1]!;
      else delete key[name];
      writeFileSync(regFile, JSON.stringify(key));
      return { code: 0, stdout: "" };
    },
    // Never the real clipboard: a fixed text from the env, if any; copies go to a file in the data dir.
    readClipboard: () => env.MINTKEEP_CLIPBOARD,
    writeClipboard: (text) => {
      writeFileSync(join(env.MINTKEEP_DATA_DIR!, "clipboard.txt"), text, { mode: 0o600 });
      return true;
    },
  };
}
