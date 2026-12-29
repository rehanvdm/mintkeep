// The small Linux VM that runs the CLIs: starts when a command needs it, and stops a minute after the last one.
import { chmod, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { FRAME, frame, frameReader, named, u32 } from "./frames";
import { spawnSuspended, type SuspendedProcess } from "./suspended";

export const VM_IDLE_MS = 60_000;
const START_TIMEOUT_MS = 20_000;
const MEMORY_MB = 512;
const CPUS = 2;

export interface VmSpec {
  /** With krunhost and the disk images. */
  dir: string;
  /** The code hash of krunhost. */
  cdhash: string;
  /** Image name → "<blocks>:<root hash>:<salt>". The kernel refuses every block that doesn't match. */
  verity: Record<string, string>;
  /** The images after the base. */
  images: string[];
  /** Each CLI is its own Linux user. */
  users: { name: string; uid: number }[];
  /** Folders of this computer that the VM can never read. */
  denied: string[];
  /** The same, but the public keys in it (*.pub) can be read, for `gh ssh-key add`. */
  publicKeysOnly: string[];
  /** For its socket and its log. Its path must be short. */
  runDir: string;
  caPem: string;
  /** For the tests: programs to put into the VM. */
  extraFiles?: { path: string; data: Uint8Array }[];
  /** For the tests: more for the kernel command line. */
  cmdline?: string;
}

export interface VmEvents {
  frame(type: number, run: number, stream: number, payload: Buffer): void;
  /** "off": every command in it is lost. */
  state(state: "off" | "starting" | "on"): void;
}

async function isGenuine(pid: number, cdhash: string): Promise<boolean> {
  const p = Bun.spawn(["/usr/bin/codesign", "--verify", "--strict", `-R=cdhash H"${cdhash}"`, String(pid)], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  return (await p.exited) === 0;
}

export function createVm(spec: () => VmSpec, events: VmEvents, idleMs = VM_IDLE_MS) {
  let proc: SuspendedProcess | undefined;
  /** Suspended, until MintKeep knows that it is the right program. */
  let checking: SuspendedProcess | undefined;
  /** Goes up at each stop, so a start that was still busy knows that it is over. */
  let turn = 0;
  let starting: Promise<void> | undefined;
  let ready: (() => void) | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;

  const send = (type: number, run: number, stream: number, payload?: Uint8Array | string) => proc?.write(frame(type, run, stream, payload));

  /** `append`: after what the image has at that path. */
  function file(path: string, data: Uint8Array | string, mode: number, append = false) {
    const head = Buffer.from(JSON.stringify({ Path: path, Mode: mode, Uid: 0, Append: append }));
    send(FRAME.file, 0, 0, Buffer.concat([u32(head.length), head, typeof data === "string" ? Buffer.from(data) : data]));
  }

  async function boot(mine: number): Promise<void> {
    const goOn = () => {
      if (turn !== mine) throw new Error("The VM was stopped.");
    };
    const s = spec();
    await mkdir(s.runDir, { recursive: true, mode: 0o700 });
    await chmod(s.runDir, 0o700);
    const images = ["base", ...s.images];
    const cmdline = [
      "console=ttyAMA0 quiet lsm=landlock,yama,apparmor mk.root=disk",
      `mk.tools=${s.images.join(",")}`,
      ...images.map((n, i) => `mk.verity${i}=${s.verity[n]}`),
      s.cmdline ?? "",
    ].join(" ");
    goOn();
    const p = spawnSuspended(
      join(s.dir, "krunhost"),
      [s.runDir, String(MEMORY_MB), String(CPUS), cmdline, ...s.denied.flatMap((d) => ["-d", d]), ...s.publicKeysOnly.flatMap((d) => ["-p", d]), ...images.map((n) => join(s.dir, `${n}.sqfs`))],
      // Without it, libkrun's copy of the kernel stays in memory (39 MB).
      { MallocLargeCache: "0" },
    );
    checking = p;
    const genuine = await isGenuine(p.pid, s.cdhash);
    if (checking === p) checking = undefined;
    if (!genuine || turn !== mine) {
      p.kill();
      void p.reap();
      goOn();
      throw new Error("The VM program on this computer is not the one that MintKeep installed. Remove the CLI tools and set them up again.");
    }
    const up = new Promise<void>((resolve, reject) => {
      ready = resolve;
      setTimeout(() => reject(new Error("The VM did not start.")), START_TIMEOUT_MS).unref?.();
      void listen(p).then(() => reject(new Error("The VM did not start.")));
    });
    proc = p;
    p.resume();
    await up;
    goOn();
    file("/etc/mintkeep-ca.pem", s.caPem, 0o644);
    file("/etc/ssl/certs/ca-certificates.crt", s.caPem, 0o644, true);
    file("/etc/passwd", s.users.map((u) => `user:x:${u.uid}:${u.uid}:${u.name}:/home/${u.name}:/none\n`).join(""), 0o644, true);
    file("/etc/group", s.users.map((u) => `${u.name}:x:${u.uid}:\n`).join(""), 0o644, true);
    for (const f of s.extraFiles ?? []) file(f.path, f.data, 0o755);
  }

  /** Ends when the VM does. */
  async function listen(p: SuspendedProcess) {
    const read = frameReader((type, run, stream, payload) => {
      if (type === FRAME.ready && run === 0) return ready?.();
      if (proc === p) events.frame(type, run, stream, payload);
    });
    try {
      for await (const chunk of p.stdout) read(chunk);
    } catch {
      p.kill(); // it sent something that is not a message
    }
    await p.reap();
    if (proc !== p) return;
    proc = undefined;
    starting = undefined;
    events.state("off");
  }

  function stop() {
    turn++;
    clearTimeout(idle);
    if (!proc && !starting) return;
    proc?.kill();
    checking?.kill();
    proc = checking = starting = undefined;
    events.state("off");
  }

  return {
    send,
    home: (tool: string, data: Uint8Array) => send(FRAME.home, 0, 0, named(tool, data)),
    get on() {
      return Boolean(proc);
    },
    /** Resolves when it can take commands. */
    start(): Promise<void> {
      clearTimeout(idle);
      if (!starting) {
        events.state("starting");
        const mine = turn;
        starting = boot(mine).then(
          () => events.state("on"),
          (err: unknown) => {
            // After a stop, there can be a newer one that must go on.
            if (turn === mine) stop();
            throw err;
          },
        );
      }
      return starting;
    },
    /** Call it when no command runs. */
    idle() {
      clearTimeout(idle);
      if (starting) idle = setTimeout(stop, idleMs);
      (idle as { unref?: () => void } | undefined)?.unref?.();
    },
    busy: () => clearTimeout(idle),
    stop,
  };
}

export type Vm = ReturnType<typeof createVm>;
