// The files of the VM. They are not in the app: they are 55 MB, and most people start without them. "Set up" downloads them
// and checks each one against the list in runtime.json, which is part of the signed app.
import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, readdir, readFile, readlink, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { TOOL_IDS, toolCommand, type ToolsState } from "../../shared/tools";
import type { FailureOf } from "../../shared/types";
import { writeFileAtomic } from "../awsConfig/write";
import type { UpstreamFetch } from "./proxy";
import list from "./runtime.json";

export interface RuntimeList {
  version: string;
  cdhash: string;
  files: Record<string, { sha256: string; size: number; download: number }>;
  verity: Record<string, string>;
  tools: Record<string, string>;
}

export const RUNTIME: RuntimeList = list;
export const RUNTIME_URL = `https://github.com/rehanvdm/mintkeep/releases/download/sandbox-${RUNTIME.version}/`;
export const RUNTIME_SIZE = Object.values(RUNTIME.files).reduce((n, f) => n + f.download, 0);

const PROGRAMS = new Set(["krunhost", "mk"]);
const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

export interface RuntimeDeps {
  dataDir: string;
  /** The folder of the `mintkeep` command. */
  binDir: string;
  socket: string;
  /** Starts the app. Absent in a build that is not installed. */
  launch?: string[];
  /** A folder with the files, for development and tests. Absent = download. */
  localDir?: string;
  fetch: UpstreamFetch;
  onChange(): void;
  list?: RuntimeList;
}

export function createRuntime(d: RuntimeDeps) {
  const wanted = d.list ?? RUNTIME;
  const root = join(d.dataDir, "sandbox");
  const dir = join(root, wanted.version);
  const total = Object.values(wanted.files).reduce((n, f) => n + f.download, 0);
  let progress: number | undefined;
  let problem: string | undefined;
  let running: Promise<{ ok: true } | FailureOf<"failed">> | undefined;

  const linkOf = (id: (typeof TOOL_IDS)[number]) => join(d.binDir, toolCommand(id));

  /** All files are there, with the right size. The content is checked after the download, and by the VM at every start. */
  async function installed(): Promise<boolean> {
    const sizes = await Promise.all(Object.entries(wanted.files).map(async ([n, f]) => (await stat(join(dir, n)).catch(() => undefined))?.size === f.size));
    return sizes.every(Boolean);
  }

  async function download(name: string, to: string) {
    const f = wanted.files[name]!;
    const file = PROGRAMS.has(name) ? `${name}.gz` : name;
    const chunks: Uint8Array[] = [];
    let size = 0;
    const add = (b: Uint8Array) => {
      size += b.length;
      if (size > f.download) throw new Error(`${file} is not the expected file.`);
      chunks.push(b);
      progress = (progress ?? 0) + b.length;
      d.onChange();
    };
    if (d.localDir) add(await readFile(join(d.localDir, file)));
    else {
      const res = await d.fetch(RUNTIME_URL + file, {});
      if (!res.ok || !res.body) throw new Error(`The download of ${file} failed (${res.status}).`);
      for await (const b of res.body) add(b);
    }
    const packed = Buffer.concat(chunks);
    const data = file === name ? packed : Buffer.from(Bun.gunzipSync(packed));
    if (sha256(data) !== f.sha256) throw new Error(`${file} is not the expected file.`);
    await writeFile(join(to, name), data);
    await chmod(join(to, name), PROGRAMS.has(name) ? 0o755 : 0o644);
  }

  /** Ours = a link into our own folder. Another program with that name stays. */
  async function isOurs(path: string): Promise<boolean | undefined> {
    const s = await lstat(path).catch(() => undefined);
    if (!s) return undefined;
    return s.isSymbolicLink() && (await readlink(path)).startsWith(`${root}/`);
  }

  /** The commands, and what they need to find the app. Again at every start: the app can move. */
  async function writeLinks() {
    const commands = { git: linkOf("git"), gh: linkOf("gh"), doppler: linkOf("doppler"), depot: linkOf("depot") };
    await writeFileAtomic(join(root, "client.json"), `${JSON.stringify({ Socket: d.socket, ...(d.launch ? { Launch: d.launch } : {}), Commands: commands }, null, 2)}\n`, 0o600);
    await mkdir(d.binDir, { recursive: true });
    for (const id of TOOL_IDS) {
      const path = linkOf(id);
      const ours = await isOurs(path);
      if (ours === false) throw new Error(`${path} is there already, and it is not MintKeep's. Move it away and try again.`);
      if (ours) await rm(path);
      await symlink(join(dir, "mk"), path);
    }
  }

  async function run(): Promise<{ ok: true } | FailureOf<"failed">> {
    const tmp = `${dir}.new`;
    try {
      if (!(await installed())) {
        progress = 0;
        await rm(tmp, { recursive: true, force: true });
        await mkdir(tmp, { recursive: true, mode: 0o700 });
        await Promise.all(Object.keys(wanted.files).map((n) => download(n, tmp)));
        await rm(dir, { recursive: true, force: true });
        await rename(tmp, dir);
      }
      await writeLinks();
      // Older versions.
      for (const n of await readdir(root)) if (n !== wanted.version && n !== "client.json") await rm(join(root, n), { recursive: true, force: true });
      problem = undefined;
      return { ok: true };
    } catch (err) {
      await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
      problem = d.localDir && (err as NodeJS.ErrnoException).code === "ENOENT" ? "The sandbox is not built yet. Run `bun run sandbox:build` first." : (err as Error).message;
      return { ok: false, code: "failed", message: problem };
    } finally {
      progress = undefined;
      running = undefined;
      d.onChange();
    }
  }

  return {
    dir,
    installed,
    async state(): Promise<ToolsState["setup"]> {
      if (progress !== undefined) return { status: "downloading", total, done: progress };
      // The files can be there without the commands.
      if (problem) return { status: "failed", total, message: problem };
      return { status: (await installed()) ? "ready" : "none", total };
    },
    install: () => (running ??= run()),
    /** At the start of the app. */
    async refresh() {
      if (await installed()) await writeLinks().catch((err: Error) => void (problem = err.message));
    },
    async remove() {
      for (const id of TOOL_IDS) if (await isOurs(linkOf(id))) await rm(linkOf(id), { force: true });
      await rm(root, { recursive: true, force: true });
      problem = undefined;
      d.onChange();
    },
  };
}

export type Runtime = ReturnType<typeof createRuntime>;
