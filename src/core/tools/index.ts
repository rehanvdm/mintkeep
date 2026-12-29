// The CLI tools (gh-mk, git-mk, ...) as one part of the backend.
// Why a VM: docs/architectural-design-records/0006-cli-tools-run-in-a-vm.md
import { lookup } from "node:dns/promises";
import { realpathSync } from "node:fs";
import { release, tmpdir } from "node:os";
import { join } from "node:path";
import type { Api } from "../../shared/api";
import { isServiceId, isToolGrant, NO_TOOLS, TOOL_IDS, type ServiceId, type ToolsState } from "../../shared/tools";
import type { AppMode, FailureOf } from "../../shared/types";
import type { Security } from "../agents/security";
import type { Env } from "../env";
import type { Prompts } from "../sessions/prompts";
import type { SettingsStore } from "../settingsStore";
import type { VaultUse } from "../vault/use";
import { createAccess } from "./access";
import { createBroker, isPublicAddress, TOOL_UIDS, type Broker, type BrokerDeps } from "./broker";
import { SERVICE_SPECS, TOOL_SPECS } from "./catalog";
import { makeCerts } from "./certs";
import { createFixtureServices, type FixtureServices } from "./fixtureServices";
import { createHomes } from "./homes";
import { createLogins } from "./logins";
import { createProxy, type Proxy, type UpstreamFetch } from "./proxy";
import { createRuntime, RUNTIME, type RuntimeList } from "./runtime";
import { createVm, type Vm, type VmSpec } from "./vm";

export interface ToolsDeps {
  mode: Exclude<AppMode, "mock">;
  env: Env;
  home: string;
  platform: NodeJS.Platform;
  dataDir: string;
  /** The folder of the `mintkeep` command. */
  binDir: string;
  socket: string;
  /** Starts the app. Installed builds only. */
  launch?: string[];
  vaultUse: VaultUse;
  prompts: Prompts;
  security: Pick<Security, "now" | "ensure">;
  settings: Pick<SettingsStore, "get" | "save">;
  now(): number;
  onChange(): void;
  /** The user typed a command, and its service has no login. */
  needsLogin(service: ServiceId): void;
}

/** For the tests in tests/tools. */
export interface ToolsTestOptions {
  idleMs?: number;
  vm?: Partial<VmSpec>;
  tools?: BrokerDeps["extraTools"];
  dial?: BrokerDeps["dial"];
  list?: RuntimeList;
}

/** The version of Darwin in macOS 14. */
const MIN_DARWIN = 23;
/** A command can change the state many times in a moment. */
const CHANGE_MS = 150;

export function unsupported(platform: NodeJS.Platform, arch: string, version: string): string | undefined {
  if (platform !== "darwin" || arch !== "arm64") return "The CLI tools need a Mac with Apple silicon.";
  if (parseInt(version) < MIN_DARWIN) return "The CLI tools need macOS 14 or later.";
  return undefined;
}

/** Looked up here, and the CLI connects to that address: a name can't point it at this computer or its network. */
async function publicDial(host: string, port: number) {
  const { address } = await lookup(host);
  return isPublicAddress(address) ? { host: address, port } : undefined;
}

/** The kernel compares real paths, and the temp folder of macOS is behind a link. */
function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** Other programs keep their logins here. A project folder can never have one of these in it, so no command needs them. */
const PRIVATE = [".aws", ".gnupg", ".kube", ".docker", ".doppler", ".config/gh", "Library/Keychains", "Library/Application Support/depot"];

export type ToolsApi = Pick<Api, "setUpTools" | "removeTools" | "connectTool" | "moveToolLogin" | "disconnectTool" | "answerToolPrompt" | "endToolGrant" | "stopToolVm">;

export function createTools(d: ToolsDeps, test: ToolsTestOptions = {}) {
  const problem = unsupported(d.platform, process.arch, release());
  let vmState: ToolsState["vm"] = "off";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const changed = () => {
    timer ??= setTimeout(() => {
      timer = undefined;
      d.onChange();
    }, CHANGE_MS);
  };

  let services: FixtureServices | undefined;
  /** Made at the first request, because it makes a git repository. */
  const fakes = () => (services ??= createFixtureServices(d.dataDir));
  const upstream: UpstreamFetch =
    d.mode === "fixture"
      ? async (url, init) => {
          const { hostname } = new URL(url);
          const res = await fakes().request(hostname, new Request(url, init as RequestInit));
          if (!res) throw new Error(`fixture mode has no ${hostname}`);
          return res;
        }
      : (url, init) => fetch(url, init as RequestInit);

  // The CLIs on this computer. Fixture mode has its own home folder and stub commands.
  const ownHome = d.env.MINTKEEP_TOOLS_HOME;
  const logins = createLogins({
    vault: d.vaultUse.vault,
    vaultUse: d.vaultUse,
    prompts: d.prompts,
    fetch: upstream,
    env: ownHome ? { PATH: d.env.PATH, MINTKEEP_TOOLS_PATH: d.env.MINTKEEP_TOOLS_PATH } : d.env,
    home: ownHome ?? d.home,
    platform: d.platform,
    shown: { get: async () => (await d.settings.get()).toolLogins, set: (toolLogins) => d.settings.save({ toolLogins }) },
    now: d.now,
    onChange: changed,
  });
  const access = createAccess({ prompts: d.prompts, security: () => d.security.now(), now: d.now, onChange: changed });
  const homes = createHomes(join(d.dataDir, "tool-homes"));
  const list = test.list ?? RUNTIME;
  const runtime = createRuntime({
    dataDir: d.dataDir,
    binDir: d.binDir,
    socket: d.socket,
    launch: d.launch,
    localDir: d.env.MINTKEEP_SANDBOX_DIR,
    fetch: (url, init) => fetch(url, init as RequestInit),
    onChange: changed,
    list,
  });

  let parts: { proxy: Proxy; vm: Vm; broker: Broker } | undefined;

  const vmSpec = (caPem: string): VmSpec => ({
    dir: runtime.dir,
    cdhash: list.cdhash,
    verity: list.verity,
    images: TOOL_IDS.flatMap((id) => TOOL_SPECS[id].image ?? []),
    users: TOOL_IDS.map((id) => ({ name: id, uid: TOOL_UIDS[id] })),
    denied: [d.dataDir, ...PRIVATE.map((p) => join(d.home, p))].map(real),
    publicKeysOnly: [real(join(d.home, ".ssh"))],
    // Not in the data folder, because the VM can't read that.
    runDir: join(tmpdir(), `mintkeep-vm-${Bun.hash(d.dataDir).toString(36)}`),
    caPem,
    ...test.vm,
  });

  function make() {
    const hosts = Object.values(SERVICE_SPECS).flatMap((s) => [...s.swap, ...(d.mode === "fixture" ? s.hosts.filter((h) => h.startsWith("*.")) : [])]);
    const certs = makeCerts([...new Set(hosts)], d.now());
    const proxy = createProxy({ certs, fetch: upstream });
    const vm = createVm(
      () => vmSpec(certs.ca),
      {
        frame: (...a) => parts?.broker.fromVm(...a),
        state(s) {
          vmState = s;
          if (s === "off") parts?.broker.vmGone();
          changed();
        },
      },
      test.idleMs,
    );
    const broker = createBroker({
      socket: d.socket,
      vm,
      proxy,
      access,
      secrets: async (run) => {
        // Not connected: the answer is no, so don't ask for the vault password first.
        if (!(await logins.shown())[run.service]) return { ok: true, secrets: {} };
        // One lease for both, so "lock after each use" asks for the password once.
        return d.vaultUse.use(async () => {
          const rules = await d.security.ensure({ wait: !run.unattended, profile: "", command: run.command, ...(run.caller ? { caller: run.caller } : {}) });
          if (rules.ok) return logins.forRun(run);
          return { ok: false, message: rules.code === "unlock_needed" ? "The vault is locked, and the command runs unattended." : rules.message };
        });
      },
      homes,
      allThroughProxy: d.mode === "fixture",
      dial: test.dial ?? (d.mode === "fixture" ? async () => undefined : publicDial),
      loginProblem(service, why, interactive) {
        if (why === "refused") logins.refused(service);
        else if (interactive) d.needsLogin(service);
      },
      now: d.now,
      onChange: changed,
      extraTools: test.tools,
    });
    return { proxy, vm, broker };
  }

  /** Only a computer that has the tools pays for the certificates and the port. */
  async function serve() {
    if (problem || parts || !(await runtime.installed())) return;
    parts = make();
    await parts.broker.listen();
  }

  function stop(why: string) {
    const p = parts;
    parts = undefined;
    if (!p) return;
    p.broker.close(why);
    p.vm.stop();
    p.proxy.stop();
    vmState = "off";
  }

  const forService = <T>(service: ServiceId, work: () => Promise<T>): Promise<T | FailureOf<"not_found">> =>
    isServiceId(service) ? work() : Promise.resolve({ ok: false, code: "not_found", message: "MintKeep does not know that service." });

  const api: ToolsApi = {
    async setUpTools() {
      if (problem) return { ok: false, code: "failed", message: problem };
      const r = await runtime.install();
      if (r.ok) await serve();
      changed();
      return r;
    },
    async removeTools() {
      stop("The CLI tools were removed.");
      await runtime.remove();
      await homes.removeAll();
    },
    connectTool: ({ service, token }) => forService(service, () => logins.connect(service, String(token))),
    moveToolLogin: ({ service }) => forService(service, () => logins.move(service)),
    disconnectTool: ({ service }) =>
      forService(service, async () => {
        const r = await logins.disconnect(service);
        if (!r.ok) return r;
        access.clear(service);
        await Promise.all(TOOL_IDS.filter((id) => TOOL_SPECS[id].service === service).map(homes.remove));
        // Its settings are in the VM's memory too.
        if (!parts?.broker.busy) parts?.vm.stop();
        return r;
      }),
    async answerToolPrompt({ id, grant }) {
      return isToolGrant(grant) ? d.prompts.answer(id, grant) : { ok: false, code: "not_found", message: "That is not an answer to this question." };
    },
    async endToolGrant({ id }) {
      access.end(id);
    },
    async stopToolVm() {
      parts?.broker.stopAll("You stopped the VM in MintKeep.");
      parts?.vm.stop();
    },
  };

  return {
    api,
    async state(): Promise<ToolsState> {
      if (problem) return { ...NO_TOOLS, unsupported: problem };
      const [setup, shown, nativeLogins] = await Promise.all([runtime.state(), logins.shown(), logins.native()]);
      return { setup, vm: vmState, logins: shown, nativeLogins, grants: access.grants(), runs: parts?.broker.runs() ?? [] };
    },
    /** Call it when this is the only copy of the app. */
    async start() {
      if (problem) return;
      await runtime.refresh();
      await serve();
    },
    /** By the user or the timer. Commands that run now go on. */
    locked() {
      logins.forget();
      access.clear();
      if (!parts?.broker.busy) parts?.vm.stop();
    },
    /** The vault with the logins is gone. */
    async reset() {
      access.clear();
      parts?.broker.stopAll("The vault was removed.");
      parts?.vm.stop();
      await logins.reset();
      await homes.removeAll();
    },
    /** An answer for the old rule does not count for the new one. */
    ruleChanged: (service: ServiceId) => access.clear(service),
    /** For the tests. */
    fakes,
    renewFakes: () => void (services = undefined),
    dir: runtime.dir,
    dispose() {
      clearTimeout(timer);
      timer = undefined;
      stop("MintKeep closed.");
    },
  };
}

export type Tools = ReturnType<typeof createTools>;
