// MintKeep never restores these copies. The UI asks each day to delete them, because they can hold access keys in plain
// text.
import { constants } from "node:fs";
import { chmod, copyFile, readdir, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { backupPath, isBackupOf, nextBackupNumber } from "../../shared/backups";

async function namesNear(files: string[]): Promise<Set<string>> {
  const taken = new Set<string>();
  for (const dir of new Set(files.map((f) => dirname(f)))) for (const name of await readdir(dir).catch(() => [])) taken.add(join(dir, name));
  return taken;
}

/** A copy is never overwritten: the next one the same day gets the next number. */
export async function backupFiles(files: string[], day: string): Promise<string[]> {
  const taken = await namesNear(files);
  const n = nextBackupNumber(files, day, (p) => taken.has(p));
  const made: string[] = [];
  for (const file of files) {
    const to = backupPath(file, day, n);
    try {
      await copyFile(file, to, constants.COPYFILE_EXCL);
      await chmod(to, 0o600);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw err;
    }
    made.push(to);
  }
  return made;
}

/** Owner-only. Never over an existing file. */
export async function writeExports(texts: { file: string; text: string }[], day: string): Promise<string[]> {
  const files = texts.map((t) => t.file);
  const taken = await namesNear(files);
  const n = nextBackupNumber(files, day, (p) => taken.has(p), "export");
  const made: string[] = [];
  for (const { file, text } of texts) {
    const to = backupPath(file, day, n, "export");
    await writeFile(to, text, { mode: 0o600, flag: "wx" });
    await chmod(to, 0o600);
    made.push(to);
  }
  return made;
}

export async function findBackups(files: string[]): Promise<string[]> {
  const found = new Set<string>();
  for (const file of files) {
    const entries = await readdir(dirname(file), { withFileTypes: true }).catch(() => []);
    for (const e of entries) if (e.isFile() && isBackupOf(basename(file), e.name)) found.add(join(dirname(file), e.name));
  }
  return [...found].sort();
}

/** Folders end in "/". */
export async function listFolders(files: string[]): Promise<{ dir: string; names: string[] }[]> {
  return Promise.all(
    [...new Set(files.map((f) => dirname(f)))].map(async (dir) => {
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      return { dir, names: entries.map((e) => (e.isDirectory() ? `${e.name}/` : e.name)).sort() };
    }),
  );
}

/**
 * Each path must be a dated copy next to the files, or nothing is deleted (`wrong`). No force or recursive: a path that
 * changed meanwhile fails.
 */
export async function deleteBackups(files: string[], paths: string[]): Promise<{ wrong?: string }> {
  const known = new Set(await findBackups(files));
  const wrong = paths.find((p) => !known.has(p));
  if (wrong) return { wrong };
  for (const p of paths) await rm(p);
  return {};
}
