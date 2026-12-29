// The same command with the native CLI and with its -mk command, both against a fresh copy of the fake services. Compared:
// the output, the error output, the exit code, the files it leaves, and the requests that the service got.
// docs/CLI_TOOLS.md has the list of gaps, from the `gap` texts in parityCases.ts.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createServer as createHttp2 } from "node:http2";
import { connect, createServer } from "node:net";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import { CLIS, unpackCli } from "../../sandbox/build";
import { SANDBOX_DIST } from "../../scripts/fixtureEnv";
import { makeCerts } from "../../src/core/tools/certs";
import { createFixtureServices } from "../../src/core/tools/fixtureServices";
import { CASES } from "./parityCases";
import { cleanEnv, exec, startTools, terminal, TOKENS, write, type Output, type Step } from "./lib";

export interface Case {
  name: string;
  /** Without "-mk". */
  cli: "gh" | "git" | "doppler" | "depot";
  args: string[];
  /** Commands of the git of this computer that come first, in the work folder. */
  before?: string[][];
  cwd?: string;
  stdin?: string;
  env?: Record<string, string>;
  files?: Record<string, string>;
  /** In a real terminal. */
  steps?: Step[];
  /** A known difference, and why. It must differ: a gap that closes fails the test, so the list stays true. */
  gap?: string;
  /** Text that differs for a reason that has nothing to do with the VM. */
  mask?: [RegExp, string][];
}

export interface Side {
  code: number | null;
  out: string;
  err: string;
  files: Record<string, string>;
  requests: string[];
}

const NATIVE = join(SANDBOX_DIST, "../native");

/** The official Mac builds of the same versions, not the ones that are installed on this computer. */
async function nativeClis(): Promise<string> {
  for (const id of Object.keys(CLIS) as (keyof typeof CLIS)[]) {
    const dir = join(NATIVE, `${id}-${CLIS[id].version}`);
    if (!existsSync(join(dir, id))) await unpackCli(id, "mac", dir);
  }
  return NATIVE;
}

/** The fakes as plain web servers on this computer, because the native CLIs do not trust the proxy's certificates. */
async function nativeWorld(root: string) {
  const dataDir = join(root, "fakes");
  mkdirSync(dataDir, { recursive: true });
  const fakes = createFixtureServices(dataDir);
  const serve = (host: string | undefined, listen: { unix: string } | { port: number; hostname: string; tls?: { key: string; cert: string } }) =>
    Bun.serve({
      ...listen,
      fetch: async (req: Request) => (await fakes.request(host ?? new URL(req.url).hostname, req)) ?? new Response("no such host\n", { status: 502 }),
    } as Parameters<typeof Bun.serve>[0]);
  const socket = join(root, "gh.sock");
  const local = (host: string) => serve(host, { port: 0, hostname: "127.0.0.1" });
  const { key, cert } = makeCerts(["github.com"], Date.now());
  const git = serve("github.com", { port: 0, hostname: "127.0.0.1", tls: { key, cert } });
  const doppler = local("api.doppler.com");
  const servers = [serve(undefined, { unix: socket }), doppler, git];
  // depot speaks HTTP/2 to an http address.
  const depot = createHttp2((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (b: Buffer) => chunks.push(b));
    req.on("end", () => {
      const headers = Object.entries(req.headers).filter((h): h is [string, string] => !h[0].startsWith(":") && typeof h[1] === "string");
      void fakes.request("api.depot.dev", new Request(`https://api.depot.dev${req.url}`, { method: req.method, headers, body: Buffer.concat(chunks) })).then(async (r) => {
        res.writeHead(r!.status, Object.fromEntries(r!.headers));
        res.end(Buffer.from(await r!.arrayBuffer()));
      });
    });
  });
  depot.listen(0, "127.0.0.1");
  // For git: its address stays https://github.com/, and every connection goes to the fake one.
  const proxy = createServer((from) => {
    from.once("data", () => {
      const to = connect(git.port!, "127.0.0.1");
      from.write("HTTP/1.1 200 OK\r\n\r\n");
      from.pipe(to).pipe(from);
      for (const s of [from, to]) s.on("error", () => (from.destroy(), to.destroy()));
    });
  }).listen(0, "127.0.0.1");
  await Promise.all([proxy, depot].map((s) => s.listening || new Promise((r) => s.once("listening", r))));
  const at = (port: number | undefined) => `http://127.0.0.1:${port}`;
  const portOf = (s: { address(): unknown }) => (s.address() as { port: number }).port;
  return { fakes, socket, proxy: at(portOf(proxy)), doppler: at(doppler.port), depot: at(portOf(depot)), stop: () => (proxy.close(), depot.close(), servers.forEach((s) => s.stop(true))) };
}

function filesIn(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const n of readdirSync(d).sort()) {
      const p = join(d, n);
      const s = lstatSync(p);
      const name = relative(dir, p);
      // The index has times in it, and the log of git has the time of now.
      if (/(^|\/)\.git\/(.*\/)?(index|logs|FETCH_HEAD|ORIG_HEAD)$/.test(name)) continue;
      if (s.isFIFO()) out[name] = "pipe";
      else if (s.isSymbolicLink()) out[name] = `link ${readlinkSync(p)}`;
      else if (s.isDirectory()) walk(p);
      else out[name] = `${(s.mode & 0o777).toString(8)} ${name.includes("/objects/") ? "" : readFileSync(p, "latin1")}`;
    }
  };
  walk(dir);
  return out;
}

export async function startParity() {
  const native = await nativeClis();
  const t = await startTools();
  const root = realpathSync(t.root);
  let n = 0;

  async function side(c: Case, mk: boolean): Promise<Side> {
    // The same path for both, because a CLI can print it.
    const work = join(root, `case-${n}`, "work");
    rmSync(join(root, `case-${n}`), { recursive: true, force: true });
    mkdirSync(work, { recursive: true });
    for (const [f, text] of Object.entries(c.files ?? {})) write(join(work, f), text);
    const home = join(root, `case-${n}`, "home");
    write(join(home, ".gitconfig"), "[user]\n\tname = Tester\n\temail = tester@example.invalid\n[init]\n\tdefaultBranch = main\n[advice]\n\tdetachedHead = false\n");
    const dates = { GIT_AUTHOR_DATE: "2026-01-16T10:00:00Z", GIT_COMMITTER_DATE: "2026-01-16T10:00:00Z" };
    const world = mk ? undefined : await nativeWorld(join(root, `case-${n}`));
    const seen = world ? world.fakes.seen : (t.tools.renewFakes(), t.tools.fakes().seen);
    const env: Record<string, string> = { ...cleanEnv(home, `${t.bin}:/usr/bin:/bin`), ...dates };
    if (world) {
      env.PATH = `${join(native, `gh-${CLIS.gh.version}`)}:${join(native, `doppler-${CLIS.doppler.version}`)}:${join(native, `depot-${CLIS.depot.version}`)}:/usr/bin:/bin`;
      write(join(home, ".config/gh/config.yml"), `version: "1"\nhttp_unix_socket: ${world.socket}\naliases:\n    co: pr checkout\n`);
      // The login, in the way that each CLI documents for a script.
      Object.assign(env, { GH_TOKEN: TOKENS.github, DOPPLER_TOKEN: TOKENS.doppler, DEPOT_TOKEN: TOKENS.depot, DOPPLER_API_HOST: world.doppler, DEPOT_API_URL: world.depot });
      Object.assign(env, { GH_NO_UPDATE_NOTIFIER: "1", DEPOT_NO_UPDATE_NOTIFIER: "1", DEPOT_ERROR_TELEMETRY: "0", DEPOT_DISABLE_OTEL: "1", DOPPLER_ENABLE_VERSION_CHECK: "false" });
      const basic = Buffer.from(`x-access-token:${TOKENS.github}`).toString("base64");
      write(join(home, ".gitconfig"), `${readFileSync(join(home, ".gitconfig"), "utf8")}[http]\n\tproxy = ${world.proxy}\n\tsslVerify = false\n[http "https://github.com/"]\n\textraHeader = Authorization: Basic ${basic}\n`);
    }
    Object.assign(env, c.env);
    const command = (cli: string) => (mk ? `${cli}-mk` : cli);
    for (const b of c.before ?? []) {
      const [first, ...rest] = b;
      const r = await exec(first === "git" ? join(mk ? t.bin : "/usr/bin", command("git")) : `/usr/bin/${first}`, rest, { cwd: work, env });
      if (r.code) throw new Error(`${c.name}: ${b.join(" ")}: ${r.err}`);
    }
    seen.length = 0;
    const cwd = join(work, c.cwd ?? "");
    let r: Pick<Output, "code" | "out" | "err">;
    if (c.steps) {
      const s = await terminal(c.steps, [command(c.cli), ...c.args], { cwd, env });
      r = { code: s.code, out: s.out + (s.fail ? `\n[did not show: ${s.fail}]` : ""), err: "" };
    } else r = await exec("/usr/bin/env", [command(c.cli), ...c.args], { cwd, env, stdin: c.stdin });
    const clean = (text: string) =>
      [
        [/http:\/\/127\.0\.0\.1:\d+/g, "https://service"] as [RegExp, string],
        [/https:\/\/(api\.doppler\.com|api\.depot\.dev)/g, "https://service"] as [RegExp, string],
        // The native side has it so that a test never asks the real Doppler for its version.
        [/Using DOPPLER_ENABLE_VERSION_CHECK .*\n/g, ""] as [RegExp, string],
        [new RegExp(TOKENS.github, "g"), "<token>"] as [RegExp, string],
        [/gh[a-z]_mintkeep\w+/g, "<token>"] as [RegExp, string],
        [/\*{20,}/g, "****"] as [RegExp, string],
        ...(c.mask ?? []),
      ].reduce((s, [re, to]) => s.replace(re, to), text);
    const requests = seen.map((q) => `${q.method} ${q.host}${q.path}${q.token ? "" : " (no login)"}`);
    const result = { code: r.code, out: clean(r.out), err: clean(r.err), files: Object.fromEntries(Object.entries(filesIn(work)).map(([k, v]) => [k, clean(v)])), requests: requests.sort() };
    world?.stop();
    return result;
  }

  return {
    async compare(c: Case) {
      n++;
      const native = await side(c, false);
      const mk = await side(c, true);
      return { native, mk };
    },
    stop: t.stop,
  };
}

/** One test file per CLI, so that they run at the same time. */
export function compareAll(cli: Case["cli"]) {
  let p: Awaited<ReturnType<typeof startParity>>;
  beforeAll(async () => {
    p = await startParity();
  });
  afterAll(() => p.stop());
  for (const c of CASES.filter((x) => x.cli === cli))
    test(c.gap ? `${c.name} (gap: ${c.gap})` : c.name, async () => {
      const { native, mk } = await p.compare(c);
      if (c.gap) expect(mk).not.toEqual(native);
      else expect(mk).toEqual(native);
    });
}
