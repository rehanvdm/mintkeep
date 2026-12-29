import { chmod, mkdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export interface ConfigEdit<R> {
  text: string;
  result: R;
}

/**
 * Temp file + rename in the same folder, so there is never a half-written file. Sets `mode` regardless of the umask.
 */
export async function writeFileAtomic(target: string, text: string | Uint8Array, mode: number): Promise<void> {
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  const tmp = `${target}.mintkeep-${process.pid}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}.tmp`;
  try {
    await writeFile(tmp, text, { mode, flag: "wx" });
    await chmod(tmp, mode); // writeFile's mode is filtered by the umask
    await rename(tmp, target);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}

/**
 * Follows a symlinked config (dotfile managers) and keeps the file's permissions. New files are owner-only. Writes are
 * serialised, so two quick saves can't lose each other's changes.
 */
export function createConfigWriter() {
  let queue: Promise<unknown> = Promise.resolve();

  async function apply<R>(path: string, edit: (text: string) => ConfigEdit<R>): Promise<R> {
    const target = await realpath(path).catch(() => path);
    let text = "";
    let mode = 0o600;
    try {
      [text, mode] = await Promise.all([readFile(target, "utf8"), stat(target).then((s) => s.mode & 0o777)]);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
    const { text: next, result } = edit(text);
    if (next === text) return result;
    await writeFileAtomic(target, next, mode);
    return result;
  }

  return {
    update<R>(path: string, edit: (text: string) => ConfigEdit<R>): Promise<R> {
      const run = queue.then(() => apply(path, edit));
      queue = run.catch(() => undefined);
      return run;
    },
  };
}

export type ConfigWriter = ReturnType<typeof createConfigWriter>;
