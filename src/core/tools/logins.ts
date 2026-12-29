// The logins of the CLI tools: tokens in the vault, that the user pastes or moves from the CLI on this computer.
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { SERVICE_IDS, SERVICES, TOOL_GRANT_MS, tokenProblem, type ServiceId, type ServiceLogin } from "../../shared/tools";
import type { ConnectToolResult } from "../../shared/tools";
import type { FailureOf } from "../../shared/types";
import { isExecutableFile, pathDirs } from "../awsCli";
import type { Env } from "../env";
import type { Prompts } from "../sessions/prompts";
import type { ToolSecrets, Vault } from "../vault/types";
import { ensureUnlocked, UNLOCK_FAILED, type VaultUse } from "../vault/use";
import type { RunSecrets } from "./broker";
import { SERVICE_SPECS } from "./catalog";
import { newHomeKey } from "./homes";
import type { UpstreamFetch } from "./proxy";

/** Where a CLI on this computer keeps its login, and the command that prints it. */
const NATIVE: Record<ServiceId, { file(env: Env, home: string): string; hasLogin: RegExp; args: string[] }> = {
  github: {
    file: (env, home) => join(env.GH_CONFIG_DIR ?? join(env.XDG_CONFIG_HOME ?? join(home, ".config"), "gh"), "hosts.yml"),
    hasLogin: /^\s+(user|oauth_token):\s*\S/m,
    args: ["auth", "token", "--hostname", "github.com"],
  },
  doppler: { file: (_env, home) => join(home, ".doppler", ".doppler.yaml"), hasLogin: /^\s+token:\s*\S/m, args: ["configure", "get", "token", "--plain", "--scope", "/"] },
  // It has no command that prints it.
  depot: { file: (_env, home) => join(home, "Library", "Application Support", "depot", "depot.yaml"), hasLogin: /^api_token:\s*["']?([^\s"']+)/m, args: [] },
};

const CHECK_TIMEOUT_MS = 15_000;
const NATIVE_TIMEOUT_MS = 10_000;

export interface LoginDeps {
  vault: Pick<Vault, "status" | "getTools" | "setTools">;
  vaultUse: Pick<VaultUse, "use">;
  prompts: Pick<Prompts, "ask">;
  fetch: UpstreamFetch;
  /** For the CLIs on this computer. */
  env: Env;
  home: string;
  platform: NodeJS.Platform;
  /** Not secret: shown while the vault is locked. */
  shown: { get(): Promise<Partial<Record<ServiceId, ServiceLogin>>>; set(next: Partial<Record<ServiceId, ServiceLogin>>): Promise<unknown> };
  now(): number;
  onChange(): void;
}

export function createLogins(d: LoginDeps) {
  /**
   * With "lock after each use" the vault locks again at once. An AWS session lives on for an hour then, and so does this.
   * A lock by the user or by the timer clears it.
   */
  let kept: { secrets: ToolSecrets; until: number } | undefined;
  const refused = new Set<ServiceId>();

  async function read(reason: { command?: string; caller?: string; reason?: string }, wait = true): Promise<{ ok: true; secrets: ToolSecrets } | FailureOf<"no_vault" | "locked">> {
    if (kept && kept.until > d.now()) return { ok: true, secrets: kept.secrets };
    if (!wait && (await d.vault.status()) === "locked") return { ok: false, code: "locked", message: "The vault is locked, and the command runs unattended." };
    return d.vaultUse.use(async () => {
      const open = await ensureUnlocked(d.vault, d.prompts, { profile: "", requestedBy: reason.command ? "cli" : "app", ...reason });
      if (open === "no_vault") return { ok: false, code: "no_vault", message: "There is no vault yet. Open MintKeep and set it up." };
      if (open !== "ok") return { ok: false, code: "locked", message: UNLOCK_FAILED[open] };
      const secrets = (await d.vault.getTools()) ?? { homeKey: newHomeKey(), logins: {} };
      kept = { secrets, until: d.now() + TOOL_GRANT_MS };
      return { ok: true, secrets };
    });
  }

  async function write(reason: string, change: (s: ToolSecrets) => ToolSecrets): Promise<{ ok: true } | FailureOf<"no_vault" | "locked" | "write_failed">> {
    return d.vaultUse.use(async () => {
      kept = undefined;
      const r = await read({ reason });
      if (!r.ok) return r;
      const next = change(r.secrets);
      try {
        await d.vault.setTools(next);
      } catch (err) {
        return { ok: false, code: "write_failed", message: (err as Error).message };
      }
      kept = { secrets: next, until: d.now() + TOOL_GRANT_MS };
      return { ok: true };
    });
  }

  /** Asks the service who it is. Never logged. */
  async function check(service: ServiceId, token: string): Promise<{ ok: true; who?: string } | FailureOf<"bad_token" | "offline">> {
    const { whoami } = SERVICE_SPECS[service];
    const { name } = SERVICES[service];
    let res: Response;
    try {
      res = await d.fetch(whoami.url, { ...whoami.init(token), signal: AbortSignal.timeout(CHECK_TIMEOUT_MS), redirect: "manual" });
    } catch {
      return { ok: false, code: "offline", message: `Can't reach ${name}. Check the connection and try again.` };
    }
    if (res.status === 401 || res.status === 403) return { ok: false, code: "bad_token", message: `${name} does not accept this token. Make a new one and try again.` };
    if (!res.ok) return { ok: false, code: "offline", message: `${name} answered with an error (${res.status}). Try again later.` };
    const who = whoami.who(await res.json().catch(() => undefined));
    return { ok: true, ...(who ? { who } : {}) };
  }

  async function connect(service: ServiceId, raw: string): Promise<ConnectToolResult> {
    const token = raw.trim();
    const problem = tokenProblem(token);
    if (problem) return { ok: false, code: "bad_token", message: `${problem}.` };
    const checked = await check(service, token);
    if (!checked.ok) return checked;
    const saved = await write(`Saving the ${SERVICES[service].name} login`, (s) => ({ ...s, logins: { ...s.logins, [service]: token } }));
    if (!saved.ok) return saved;
    refused.delete(service);
    await d.shown.set({ ...(await d.shown.get()), [service]: { ...(checked.who ? { who: checked.who } : {}), at: new Date(d.now()).toISOString() } });
    d.onChange();
    return { ok: true, ...(checked.who ? { who: checked.who } : {}) };
  }

  async function unlist(service: ServiceId) {
    const { [service]: gone, ...rest } = await d.shown.get();
    if (!gone) return;
    await d.shown.set(rest);
    d.onChange();
  }

  /** The app starts with a short PATH, so the usual folders too. */
  function nativeCommand(service: ServiceId): string | undefined {
    const name = SERVICES[service].native.command;
    const extra = d.env.MINTKEEP_TOOLS_PATH ? [] : ["/opt/homebrew/bin", "/usr/local/bin", join(d.home, ".local", "bin")];
    const dirs = d.env.MINTKEEP_TOOLS_PATH ? [d.env.MINTKEEP_TOOLS_PATH] : pathDirs(d.env, d.platform);
    return [...dirs, ...extra].map((p) => join(p, name)).find(isExecutableFile);
  }

  function output(path: string, args: string[]): Promise<string> {
    const { GH_TOKEN: _a, GITHUB_TOKEN: _b, DOPPLER_TOKEN: _c, ...env } = d.env;
    return new Promise((resolve) => {
      let out = "";
      const p = spawn(path, args, { env: { ...env, HOME: d.home } as NodeJS.ProcessEnv, stdio: ["ignore", "pipe", "ignore"], timeout: NATIVE_TIMEOUT_MS });
      p.stdout.on("data", (b: Buffer) => (out += b.toString()));
      p.on("error", () => resolve(""));
      p.on("close", (code) => resolve(code === 0 ? out.trim() : ""));
    });
  }

  const nativeFile = (service: ServiceId) => readFile(NATIVE[service].file(d.env, d.home), "utf8").catch(() => "");

  return {
    async forRun(o: { service: ServiceId; command: string; caller?: string; unattended: boolean }): Promise<{ ok: true; secrets: RunSecrets } | { ok: false; message: string }> {
      const r = await read({ command: o.command, ...(o.caller ? { caller: o.caller } : {}) }, !o.unattended);
      // No vault, so no login. The command says how to connect one.
      if (!r.ok) return r.code === "no_vault" ? { ok: true, secrets: {} } : r;
      const token = r.secrets.logins[o.service];
      // Another vault than the one that the UI's list was made for, e.g. after a restore of the file.
      if (!token) await unlist(o.service);
      return { ok: true, secrets: { homeKey: Buffer.from(r.secrets.homeKey, "hex"), ...(token ? { token } : {}) } };
    },
    connect,
    async move(service: ServiceId): Promise<ConnectToolResult> {
      const { name, native } = SERVICES[service];
      const { args, hasLogin } = NATIVE[service];
      let token: string;
      if (args.length) {
        const path = nativeCommand(service);
        if (!path) return { ok: false, code: "not_found", message: `The ${native.command} command is not on this computer. Paste a token instead.` };
        token = await output(path, args);
      } else token = hasLogin.exec(await nativeFile(service))?.[1] ?? "";
      if (!token) return { ok: false, code: "not_found", message: `The ${native.command} command has no ${name} login. Paste a token instead.` };
      return connect(service, token);
    },
    async disconnect(service: ServiceId) {
      const r = await write(`Removing the ${SERVICES[service].name} login`, (s) => {
        const { [service]: _, ...logins } = s.logins;
        return { ...s, logins };
      });
      if (!r.ok) return r;
      refused.delete(service);
      await unlist(service);
      return r;
    },
    /** The services whose own CLI has a login too. Only looks if there is one: the text is not kept. */
    async native(): Promise<ServiceId[]> {
      const found = await Promise.all(SERVICE_IDS.map(async (s) => NATIVE[s].hasLogin.test(await nativeFile(s))));
      return SERVICE_IDS.filter((_, i) => found[i]);
    },
    async shown(): Promise<Partial<Record<ServiceId, ServiceLogin>>> {
      const all = await d.shown.get();
      return Object.fromEntries(Object.entries(all).map(([k, v]) => [k, refused.has(k as ServiceId) ? { ...v, refused: true } : v]));
    },
    refused(service: ServiceId) {
      if (refused.has(service)) return;
      refused.add(service);
      d.onChange();
    },
    /** The vault locked. */
    forget() {
      kept = undefined;
    },
    /** The vault is new and empty. */
    async reset() {
      kept = undefined;
      refused.clear();
      await d.shown.set({});
    },
  };
}

export type Logins = ReturnType<typeof createLogins>;
