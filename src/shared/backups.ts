// Dated copies and plain exports can both hold access keys in plain text, so one reminder covers both. The file work is
// in core/awsConfig/backups.ts.

export const BACKUP_SNOOZE_MS = 24 * 60 * 60 * 1000;
export const backupsToRemind = (found: string[], snoozedUntil: number | null, now: number) => (snoozedUntil && snoozedUntil > now ? [] : found);
/** Local date, YYYY-MM-DD. */
export const backupDay = (d: Date) => [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
/** `bak`: a copy of the file as it is. `export`: the file as the AWS CLI reads it without MintKeep. */
export type CopyKind = "bak" | "export";
/** e.g. `credentials.2026-12-02.bak`, next to the file. More copies that day: `credentials.2026-12-02.1.bak`, `.2.bak`. */
export const backupPath = (file: string, day: string, n = 0, kind: CopyKind = "bak") => `${file}.${day}${n ? `.${n}` : ""}.${kind}`;
export const isBackupOf = (file: string, path: string) => path.startsWith(`${file}.`) && /^\.\d{4}-\d{2}-\d{2}(\.\d+)?\.(bak|export)$/.test(path.slice(file.length));
/** Free for all `files`, so one save gives each file the same name ending. */
export function nextBackupNumber(files: string[], day: string, taken: (path: string) => boolean, kind: CopyKind = "bak"): number {
  let n = 0;
  while (files.some((f) => taken(backupPath(f, day, n, kind)))) n++;
  return n;
}

/** Oldest first: `config.2026-12-02.bak` before `config.2026-12-02.1.bak`. */
const order = (name: string) => name.replace(/(\d{4}-\d{2}-\d{2})\.(bak|export)$/, "$1.0.$2");

export function backupNames(folders: { dir: string; names: string[] }[], files: string[]): string[] {
  return files
    .flatMap((f) => {
      const i = Math.max(f.lastIndexOf("/"), f.lastIndexOf("\\"));
      const [dir, file] = [f.slice(0, i), f.slice(i + 1)];
      return (folders.find((x) => x.dir === dir)?.names ?? []).filter((n) => isBackupOf(file, n));
    })
    .sort((a, b) => order(a).localeCompare(order(b), undefined, { numeric: true }));
}
