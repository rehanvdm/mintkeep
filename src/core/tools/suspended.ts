// Starts a program that waits, before its first instruction, until the caller checked what it really is. A check of the
// file first is not enough: another program could change it between the check and the start, or put in one that hands on
// to the real one with other arguments. macOS only. Bun.spawn can't do this, so it calls the system directly.
import { CString, dlopen, FFIType, ptr } from "bun:ffi";

const { i32, u64, pointer, i16 } = FFIType;

const load = () =>
  dlopen("/usr/lib/libSystem.B.dylib", {
    pipe: { args: [pointer], returns: i32 },
    close: { args: [i32], returns: i32 },
    // Only for FIOCLEX, which has no third argument: a call with "..." arguments does not work from here.
    ioctl: { args: [i32, u64], returns: i32 },
    kill: { args: [i32, i32], returns: i32 },
    waitpid: { args: [i32, pointer, i32], returns: i32 },
    strerror: { args: [i32], returns: pointer },
    posix_spawnattr_init: { args: [pointer], returns: i32 },
    posix_spawnattr_setflags: { args: [pointer, i16], returns: i32 },
    posix_spawnattr_destroy: { args: [pointer], returns: i32 },
    posix_spawn_file_actions_init: { args: [pointer], returns: i32 },
    posix_spawn_file_actions_adddup2: { args: [pointer, i32, i32], returns: i32 },
    posix_spawn_file_actions_destroy: { args: [pointer], returns: i32 },
    posix_spawn: { args: [pointer, pointer, pointer, pointer, pointer, pointer], returns: i32 },
  }).symbols;
let lib: ReturnType<typeof load> | undefined;

const FIOCLEX = 0x20006601n;
const START_SUSPENDED = 0x0080;
const CLOEXEC_DEFAULT = 0x4000;
const SIGCONT = 19;
const SIGKILL = 9;
const WNOHANG = 1;

export interface SuspendedProcess {
  pid: number;
  write(data: Uint8Array | string): void;
  /** The program sees the end of its input. */
  end(): Promise<void>;
  stdout: ReadableStream<Uint8Array>;
  resume(): void;
  kill(): void;
  /** After stdout ended: takes the exit code, so that the process does not stay behind, and closes the pipes. */
  reap(): Promise<void>;
}

const text = (s: string) => Buffer.from(`${s}\0`);

/** It has no stderr. Throws when it can't start. */
export function spawnSuspended(path: string, args: string[], env: Record<string, string>): SuspendedProcess {
  const c = (lib ??= load());
  const pair = () => {
    const fds = new Int32Array(2);
    if (c.pipe(ptr(fds))) throw new Error("no more pipes");
    for (const fd of fds) c.ioctl(fd, FIOCLEX);
    return [fds[0]!, fds[1]!] as const;
  };
  const list = (items: string[]) => {
    const kept = items.map(text);
    return { kept, array: new BigUint64Array([...kept.map((b) => BigInt(ptr(b))), 0n]) };
  };
  const [childIn, toChild] = pair();
  const [fromChild, childOut] = pair();
  const [attr, actions, pid] = [new BigUint64Array(1), new BigUint64Array(1), new Int32Array(1)];
  const [argv, envp, file] = [list([path, ...args]), list(Object.entries(env).map(([k, v]) => `${k}=${v}`)), text(path)];
  c.posix_spawnattr_init(ptr(attr));
  c.posix_spawnattr_setflags(ptr(attr), START_SUSPENDED | CLOEXEC_DEFAULT);
  c.posix_spawn_file_actions_init(ptr(actions));
  c.posix_spawn_file_actions_adddup2(ptr(actions), childIn, 0);
  c.posix_spawn_file_actions_adddup2(ptr(actions), childOut, 1);
  const err = c.posix_spawn(ptr(pid), ptr(file), ptr(actions), ptr(attr), ptr(argv.array), ptr(envp.array));
  c.posix_spawnattr_destroy(ptr(attr));
  c.posix_spawn_file_actions_destroy(ptr(actions));
  c.close(childIn);
  c.close(childOut);
  if (err) {
    c.close(toChild);
    c.close(fromChild);
    throw new Error(`${path}: ${new CString(c.strerror(err)!)}`);
  }
  const id = pid[0]!;
  let gone = false;
  let ended = false;
  let closed = false;
  // Bun closes neither of these two.
  const input = Bun.file(toChild).writer();
  const end = async () => {
    if (ended) return;
    ended = true;
    await Promise.resolve(input.end()).catch(() => undefined); // the program can be gone already
    c.close(toChild);
  };
  return {
    pid: id,
    write(data) {
      if (ended) return;
      input.write(data);
      void Promise.resolve(input.flush()).catch(() => undefined);
    },
    end,
    stdout: Bun.file(fromChild).stream(),
    resume: () => void c.kill(id, SIGCONT),
    kill: () => {
      if (!gone) c.kill(id, SIGKILL);
    },
    async reap() {
      const status = new Int32Array(1);
      while (!gone) {
        if (c.waitpid(id, ptr(status), WNOHANG) !== 0) gone = true;
        else await Bun.sleep(5);
      }
      await end();
      if (!closed) c.close(fromChild);
      closed = true;
    },
  };
}
