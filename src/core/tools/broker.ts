// Runs the commands: takes one from `gh-mk` and the others, decides, starts it in the VM, and carries everything between
// the two: the terminal, the programs that start on this computer, and the connections.
import { existsSync, readdirSync, statSync } from "node:fs";
import { chmod, rm } from "node:fs/promises";
import { isIP, connect, createServer, type Server, type Socket } from "node:net";
import { randomUUID } from "node:crypto";
import { isToolId, MAX_RUN_REQUESTS, MAX_TOOL_RUNS, SERVICES, shownCommand, TOOL_IDS, type ServiceId, type ToolId, type ToolRequestEntry, type ToolRun } from "../../shared/tools";
import { agentCaller, agentSession } from "../agents/callers";
import { redactGuardText } from "../../shared/agents";
import type { Access, AccessRun } from "./access";
import { hostAllowed, passedEnv, SERVICE_SPECS, TOOL_SPECS, type ToolSpec } from "./catalog";
import { canShare, sharedFolders } from "./folders";
import { FRAME, frame, frameReader, u32 } from "./frames";
import type { Proxy, ProxyClient } from "./proxy";
import type { Vm } from "./vm";

/** What the vault gives for one command. */
export interface RunSecrets {
  /** Absent = not connected. */
  token?: string;
  homeKey?: Buffer;
}

export interface BrokerDeps {
  socket: string;
  vm: Vm;
  proxy: Proxy;
  access: Access;
  /** Before the start: the rules and the login. Asks to unlock the vault when it must. */
  secrets(run: { tool: ToolId; service: ServiceId; command: string; caller?: string; unattended: boolean }): Promise<{ ok: true; secrets: RunSecrets } | { ok: false; message: string }>;
  homes: { load(key: Buffer, tool: ToolId): Promise<Buffer | undefined>; save(key: Buffer, tool: ToolId, data: Uint8Array): Promise<void> };
  /** Fixture mode: every host is a fake one, behind the proxy. */
  allThroughProxy?: boolean;
  /** undefined = no connection. */
  dial(host: string, port: number): Promise<{ host: string; port: number } | undefined>;
  /** Not connected, or the service did not accept the login. */
  loginProblem(service: ServiceId, why: "none" | "refused", interactive: boolean): void;
  now(): number;
  onChange(): void;
  /** For the tests: more CLIs, that are not in the catalogue. */
  extraTools?: Record<string, ToolSpec>;
}

/** Each CLI is its own Linux user, so one can't read the settings of another. */
export const TOOL_UIDS = Object.fromEntries(TOOL_IDS.map((id, i) => [id, 2001 + i])) as Record<ToolId, number>;

const WINDOW = 1 << 20;
const CHUNK = 64 << 10;
const MAX_HELLO = 32 << 20;
/** The exit code of a command that MintKeep did not start (sysexits: no permission). */
export const REFUSED = 77;
/** Linux programs that have no file on a Mac. The mk command knows what to start for them. */
const LINUX_NAMES = ["xdg-open", "x-www-browser", "www-browser", "sensible-browser", "xclip", "xsel", "wl-copy"];

/** All that a terminal sends. So a caller can't write files into the VM, or speak for another command. */
const FROM_CLIENT: ReadonlySet<number> = new Set([FRAME.in, FRAME.inEof, FRAME.winch, FRAME.sig, FRAME.data, FRAME.eof, FRAME.closed, FRAME.ack]);

interface Hello {
  name: string;
  args: string[];
  /** What the user typed. Only for git, whose helper gets other arguments. */
  shown: string[];
  cwd: string;
  env: Record<string, string>;
  tty: [boolean, boolean, boolean];
  rows: number;
  cols: number;
  paths: string[];
}

/** A connection of the CLI. A program that it starts on this computer has no entry: the mk command has that side. */
interface Stream {
  socket?: Socket;
  /** What the CLI sent before the connection was there. */
  early: { type: number; payload: Buffer }[];
  /** How much more the VM can take now. */
  left: number;
}

interface Run extends AccessRun, ProxyClient {
  id: number;
  tool: string;
  spec: ToolSpec;
  entry: ToolRun;
  secrets?: RunSecrets;
  streams: Map<number, Stream>;
  /** The VM has it. */
  launched: boolean;
  startedAt: number;
  /** Shown when the command ends. */
  notes: Set<string>;
  toClient(type: number, stream: number, payload?: Uint8Array | string): void;
}

const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

export function readHello(payload: Buffer): Hello | undefined {
  let v: Partial<Hello> | null;
  try {
    v = JSON.parse(payload.toString()) as Partial<Hello> | null;
  } catch {
    return undefined;
  }
  if (!v || typeof v.name !== "string" || !strings(v.args) || typeof v.cwd !== "string" || !v.cwd.startsWith("/") || !v.env || typeof v.env !== "object") return undefined;
  const size = (n: unknown, other: number) => (typeof n === "number" && n > 0 && n < 65536 ? Math.floor(n) : other);
  return {
    name: v.name,
    args: v.args,
    shown: v.name === "git" && strings(v.shown) && v.shown.length ? v.shown : v.args,
    cwd: v.cwd,
    env: Object.fromEntries(Object.entries(v.env).filter((e): e is [string, string] => typeof e[1] === "string")),
    tty: [0, 1, 2].map((i) => v.tty?.[i] === true) as Hello["tty"],
    rows: size(v.rows, 24),
    cols: size(v.cols, 80),
    paths: strings(v.paths) ? v.paths : [],
  };
}

/**
 * It has the form of the real token, so a CLI that looks at the start or the length of its token does the same as always.
 * It works for one command, and only through the proxy.
 */
export function placeholderFor(token: string): string {
  const start = /^(gh[a-z]_|github_pat_|dp\.[a-z]+\.|depot_(?:[a-z]+_)?)/.exec(token)?.[0] ?? "";
  const random = `mintkeep${randomUUID().replaceAll("-", "")}${randomUUID().replaceAll("-", "")}`;
  // At least 32 random characters after the mark.
  return start + random.slice(0, Math.max(40, Math.min(token.length - start.length, random.length)));
}

const isPrivate = (ip: string) => /^(0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|22[4-9]\.|2[3-5]\d\.|::1?$|f[c-f]|::ffff:)/i.test(ip);
/** A CLI in the VM can't use this computer's place in the network: no localhost, home or office addresses. */
export const isPublicAddress = (ip: string) => isIP(ip) !== 0 && !isPrivate(ip);

export function createBroker(d: BrokerDeps) {
  const running = new Map<number, Run>();
  const history: ToolRun[] = [];
  /** The CLIs whose settings folder is in the VM now. */
  const homesIn = new Map<string, Promise<void>>();
  const stubs = new Set<string>();
  let saves: Promise<unknown>[] = [];
  let next = 1;
  let server: Server | undefined;

  const specOf = (name: string): ToolSpec | undefined => (isToolId(name) ? TOOL_SPECS[name] : d.extraTools?.[name]);

  function logRequest(run: Run, entry: ToolRequestEntry) {
    const { requests } = run.entry;
    const last = requests.at(-1);
    // A CLI that waits for something asks the same again and again.
    const same = last && last.what === entry.what && last.host === entry.host && last.decision === entry.decision;
    if (same) last.status = entry.status;
    else if (requests.length < MAX_RUN_REQUESTS) requests.push(entry);
    else run.entry.moreRequests = (run.entry.moreRequests ?? 0) + 1;
    d.onChange();
  }

  function newRun(hello: Hello, spec: ToolSpec, toClient: Run["toClient"]): Run {
    const caller = agentCaller(hello.env);
    const chat = caller ? agentSession(hello.env) : undefined;
    const command = isToolId(hello.name) ? shownCommand(hello.name, hello.shown) : hello.name;
    const id = next++;
    const entry: ToolRun = {
      id: String(id),
      at: new Date(d.now()).toISOString(),
      tool: hello.name as ToolId,
      command,
      folder: hello.cwd,
      ...(caller ? { caller } : {}),
      ...(chat ? { agentSession: chat } : {}),
      state: "waiting",
      requests: [],
      started: [],
    };
    const run: Run = {
      id,
      key: String(id),
      tool: hello.name,
      spec,
      service: SERVICE_SPECS[spec.service],
      about: { service: spec.service, tool: hello.name as ToolId, command, folder: hello.cwd },
      ...(caller ? { caller } : {}),
      ...(chat ? { chat } : {}),
      unattended: Boolean(hello.env.MINTKEEP_UNATTENDED && hello.env.MINTKEEP_UNATTENDED !== "0"),
      entry,
      placeholder: "",
      ended: false,
      launched: false,
      streams: new Map(),
      startedAt: d.now(),
      notes: new Set(),
      toClient,
      ask: (asks) => requestAccess(run, asks),
      log: (e) => logRequest(run, e),
      badLogin() {
        run.notes.add(`${SERVICES[spec.service].name} did not accept the login. Connect it again in MintKeep.`);
        d.loginProblem(spec.service, "refused", false);
      },
      waiting(on) {
        if (run.ended) return;
        entry.state = on || !run.launched ? "waiting" : "running";
        d.onChange();
      },
    };
    return run;
  }

  const advice = (run: Run) => (run.caller ? " Tell the user, and do not try it another way." : "");

  async function requestAccess(run: Run, asks: { kind: "change" | "secret"; what: string }) {
    const r = await d.access.check(run, asks.kind, asks.what);
    noteApproval(run);
    if (r.ok) return r;
    run.notes.add(`"${asks.what}" was refused: ${r.message}${advice(run)}`);
    return { ok: false as const, message: `MintKeep: ${r.message}` };
  }

  function noteApproval(run: Run) {
    if (run.allowed) run.entry.approved = run.allowed === "once" ? "asked" : "grant";
    d.onChange();
  }

  function keep(entry: ToolRun) {
    history.unshift(entry);
    if (history.length > MAX_TOOL_RUNS) history.length = MAX_TOOL_RUNS;
    d.onChange();
  }

  /** Before it starts. A text = why it does not. */
  async function admit(run: Run, args: string[], interactive: boolean): Promise<string | undefined> {
    if (run.spec.offline(args)) return undefined;
    const { service } = run.spec;
    const problem = run.spec.cannot?.(args);
    if (problem) return problem;
    if (run.spec.changesLogin(args)) {
      d.loginProblem(service, "none", interactive);
      return `MintKeep keeps the ${SERVICES[service].name} login. Change it in the MintKeep app, under CLI tools.`;
    }
    const got = await d.secrets({ tool: run.entry.tool, service, command: run.entry.command, caller: run.caller, unattended: run.unattended });
    if (!got.ok) return got.message;
    if (run.ended) return "ended";
    if (!got.secrets.token) {
      d.loginProblem(service, "none", interactive);
      return `${SERVICES[service].name} is not connected. Open MintKeep, then CLI tools, and connect it.`;
    }
    const allowed = await d.access.check(run, "run");
    noteApproval(run);
    if (!allowed.ok) return `${allowed.message}${advice(run)}`;
    run.secrets = got.secrets;
    run.token = got.secrets.token;
    run.placeholder = placeholderFor(got.secrets.token);
    return undefined;
  }

  /** The names of the programs that the caller has. The VM gets a stub for each, so that they start on this computer. */
  function stubsFor(path: string): string {
    const dirs = path.split(":").filter((p) => p.startsWith("/") && existsSync(p));
    const id = Bun.hash(dirs.map((p) => p + statSync(p).mtimeMs).join()).toString(36);
    if (!stubs.has(id)) {
      const names = new Set(LINUX_NAMES);
      for (const p of dirs) {
        try {
          for (const f of readdirSync(p)) names.add(f);
        } catch {
          // Not readable, so nothing in it can start.
        }
      }
      d.vm.send(FRAME.stubs, 0, 0, JSON.stringify({ ID: id, Names: [...names] }));
      stubs.add(id);
    }
    return id;
  }

  function loadHome(run: Run): Promise<void> {
    const key = run.secrets?.homeKey;
    if (!key || !isToolId(run.tool)) return Promise.resolve();
    const { tool } = run;
    let loading = homesIn.get(tool);
    if (!loading) {
      loading = d.homes.load(key, tool).then((data) => {
        if (data) d.vm.home(tool, data);
      });
      homesIn.set(tool, loading);
    }
    return loading;
  }

  function saveHome(name: string, data: Buffer) {
    if (!isToolId(name)) return;
    // The key of any command of this CLI: there is one per vault.
    const key = [...running.values()].find((r) => r.tool === name && r.secrets)?.secrets?.homeKey;
    if (key) saves.push(d.homes.save(key, name, data).catch(() => undefined));
  }

  async function launch(run: Run, hello: Hello) {
    await d.vm.start();
    await loadHome(run);
    if (run.ended) return;
    const { spec } = run;
    const binds = sharedFolders(hello.cwd, hello.paths);
    const home = hello.env.HOME ?? "";
    // A shared folder that has the home folder in it would hide the CLI's own settings.
    const hidden = !canShare(home) || binds.some((b) => home === b || home.startsWith(`${b}/`));
    const fill = (s: string) => s.replace("{{placeholder}}", () => run.placeholder).replace("{{basic}}", () => Buffer.from(`x-access-token:${run.placeholder}`).toString("base64"));
    const own = run.token ? { ...spec.env, ...spec.login } : { ...spec.env };
    const env = { ...passedEnv(spec, hello.env, hello.args), ...Object.fromEntries(Object.entries(own).map(([k, v]) => [k, fill(v)])) };
    run.launched = true;
    run.waiting(false);
    run.toClient(FRAME.ready, 0);
    d.vm.send(
      FRAME.run,
      run.id,
      0,
      JSON.stringify({
        Name: run.tool,
        Bin: spec.bin,
        Cwd: hello.cwd,
        Home: hidden ? `/home/${run.tool}` : home,
        Share: "",
        StubID: stubsFor(hello.env.PATH ?? ""),
        Args: [...(spec.args ?? []), ...hello.args],
        Env: env,
        Files: {},
        Uid: isToolId(run.tool) ? TOOL_UIDS[run.tool] : 2100,
        Tty: hello.tty,
        Rows: hello.rows,
        Cols: hello.cols,
        Strict: spec.strict,
        Binds: binds,
      }),
    );
  }

  /** `code` undefined = it was refused. */
  function finish(run: Run, code: number | undefined, why?: string) {
    if (run.ended) return;
    run.ended = true;
    running.delete(run.id);
    d.access.ended(run);
    for (const s of run.streams.values()) s.socket?.destroy();
    run.streams.clear();
    run.entry.state = code === undefined ? "refused" : "done";
    if (code !== undefined) run.entry.code = code;
    if (why) run.entry.why = why;
    run.entry.ms = d.now() - run.startedAt;
    const notes = why ? [why, ...run.notes] : [...run.notes];
    for (const n of notes) run.toClient(FRAME.err, 0, `mintkeep: ${n}\n`);
    run.toClient(FRAME.exit, 0, JSON.stringify({ code: code ?? REFUSED }));
    // It has no login after this.
    run.token = undefined;
    run.secrets = undefined;
    if (!running.size) d.vm.idle();
    d.onChange();
  }

  function accept(socket: Socket) {
    let run: Run | undefined;
    let gone = false;
    socket.on("error", () => socket.destroy());
    socket.on("close", () => {
      gone = true;
      if (!run || run.ended) return;
      // The terminal closed, or the mk command was killed.
      if (run.launched) d.vm.send(FRAME.sig, run.id, 0, new Uint8Array([9]));
      else finish(run, 130);
    });
    const toClient: Run["toClient"] = (type, stream, payload) => {
      if (!gone) socket.write(frame(type, 0, stream, payload));
    };
    const read = frameReader((type, _run, stream, payload) => {
      if (run) {
        if (run.ended || !FROM_CLIENT.has(type)) return;
        if (run.launched) d.vm.send(type, run.id, stream, payload);
        else if (type === FRAME.sig) finish(run, 130);
        return;
      }
      const hello = type === FRAME.run ? readHello(payload) : undefined;
      const spec = hello && specOf(hello.name);
      if (!hello || !spec) {
        toClient(FRAME.err, 0, "mintkeep: this command is not one of MintKeep's.\n");
        toClient(FRAME.exit, 0, JSON.stringify({ code: REFUSED }));
        return socket.end();
      }
      run = begin(hello, spec, toClient);
    }, MAX_HELLO);
    socket.on("data", (chunk: Buffer) => {
      try {
        read(chunk);
      } catch {
        socket.destroy();
      }
    });
  }

  function begin(hello: Hello, spec: ToolSpec, toClient: Run["toClient"]): Run {
    const run = newRun(hello, spec, toClient);
    running.set(run.id, run);
    d.vm.busy();
    if (isToolId(run.tool)) keep(run.entry);
    void (async () => {
      // The VM starts while the user answers, so the first command does not wait for both.
      const warm = d.vm.start().catch(() => undefined);
      const no = await admit(run, hello.args, hello.tty[2] && !run.caller);
      if (no) return finish(run, undefined, no);
      await warm;
      // Launch starts the VM when it is off, and nobody waits for it now.
      if (run.ended) return;
      await launch(run, hello);
    })().catch((err: unknown) => finish(run, undefined, (err as Error).message));
    return run;
  }

  /** A connection that the CLI opens. */
  async function open(run: Run, stream: number, host: string, port: number) {
    const x: Stream = { early: [], left: WINDOW };
    run.streams.set(stream, x);
    const known = run.service.swap.includes(host) || hostAllowed(run.service, host, port);
    const swap = port === 443 && known && (run.service.swap.includes(host) || Boolean(d.allThroughProxy));
    let to: { host: string; port: number } | undefined;
    // Without a login it is a command such as --version, which needs no connection.
    if (run.token && swap) to = { host: "127.0.0.1", port: d.proxy.port };
    else if (run.token && known) to = await d.dial(host, port).catch(() => undefined);
    if (run.ended || run.streams.get(stream) !== x) return;
    const what = `Connect to ${host}:${port}`;
    if (!to) {
      run.streams.delete(stream);
      logRequest(run, { what, host, decision: "refused" });
      run.notes.add(`a connection to ${host}:${port} was refused. It is not one of the addresses of ${SERVICES[run.spec.service].name}.`);
      return d.vm.send(FRAME.closed, run.id, stream);
    }
    if (!swap) logRequest(run, { what, host, decision: "passed" });
    const s = connect({ port: to.port, host: to.host });
    x.socket = s;
    let localPort = 0;
    s.on("connect", () => {
      localPort = s.localPort ?? 0;
      if (swap) d.proxy.claim(localPort, run, host);
      for (const e of x.early.splice(0)) toSocket(run, stream, x, e.type, e.payload);
    });
    s.on("data", (data: Buffer) => {
      for (let i = 0; i < data.length; i += CHUNK) d.vm.send(FRAME.data, run.id, stream, data.subarray(i, i + CHUNK));
      x.left -= data.length;
      if (x.left <= 0) s.pause();
    });
    s.on("end", () => d.vm.send(FRAME.eof, run.id, stream));
    s.on("error", () => s.destroy());
    s.on("close", () => {
      if (swap) d.proxy.release(localPort);
      if (run.streams.get(stream) !== x) return;
      run.streams.delete(stream);
      d.vm.send(FRAME.closed, run.id, stream);
    });
  }

  function toSocket(run: Run, stream: number, x: Stream, type: number, payload: Buffer) {
    const s = x.socket;
    // The proxy must know whose connection it is before the first byte arrives there.
    if (!s || s.connecting) return void x.early.push({ type, payload });
    if (type === FRAME.data) s.write(payload, () => d.vm.send(FRAME.ack, run.id, stream, u32(payload.length)));
    else if (type === FRAME.eof) s.end();
    else if (type === FRAME.closed) s.destroySoon();
    else if (type === FRAME.ack) {
      x.left += payload.readUInt32BE(0);
      if (x.left > 0) s.resume();
    }
  }

  /** The VM's messages are not trusted more than the CLI's: a run can only speak for itself. */
  function fromVm(type: number, id: number, stream: number, payload: Buffer) {
    if (type === FRAME.home) {
      const n = payload.readUInt16BE(0);
      return saveHome(payload.subarray(2, 2 + n).toString(), payload.subarray(2 + n));
    }
    const run = running.get(id);
    if (!run) return;
    if (type === FRAME.open) {
      const q = JSON.parse(payload.toString()) as { kind?: string; host?: string; port?: number; argv?: string[] };
      if (q.kind === "tcp") return void open(run, stream, String(q.host).toLowerCase(), Number(q.port));
      if (run.entry.started.length < MAX_RUN_REQUESTS) run.entry.started.push(redactGuardText((q.argv ?? []).join(" ")) ?? "a program");
      d.onChange();
      return run.toClient(FRAME.open, stream, payload);
    }
    const x = run.streams.get(stream);
    if (x) return toSocket(run, stream, x, type, payload);
    if (type === FRAME.exit) {
      const { code } = JSON.parse(payload.toString()) as { code: number };
      // The settings folder came just before this. The next command must find it on disk.
      const waiting = saves;
      saves = [];
      return void Promise.all(waiting).then(() => finish(run, code));
    }
    run.toClient(type, stream, payload);
  }

  return {
    fromVm,
    vmGone() {
      homesIn.clear();
      stubs.clear();
      for (const r of [...running.values()]) if (r.launched) finish(r, 137, "The VM stopped.");
    },
    async listen(): Promise<void> {
      await rm(d.socket, { force: true });
      server = createServer(accept);
      await new Promise<void>((resolve, reject) => {
        server!.once("error", reject);
        server!.listen(d.socket, resolve);
      });
      await chmod(d.socket, 0o600);
    },
    runs: () => history,
    get busy() {
      return running.size > 0;
    },
    stopAll(why: string) {
      for (const r of [...running.values()]) finish(r, 137, why);
    },
    close(why: string) {
      this.stopAll(why);
      server?.close();
    },
  };
}

export type Broker = ReturnType<typeof createBroker>;
