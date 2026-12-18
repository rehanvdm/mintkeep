import type { Api } from "../../shared/api";
import { BACKUP_SNOOZE_MS, backupDay, backupPath, backupsToRemind, nextBackupNumber, type CopyKind } from "../../shared/backups";
import { exportPlainFiles, type ExportPlainDeps } from "../../core/plainFiles";
import type { VaultUse } from "../../core/vault/use";
import type { MockLog } from "./mockLog";

interface MockCopyDeps {
  log: MockLog;
  paths(): { configFile: string; credentialsFile: string };
  vaultUse: Pick<VaultUse, "use" | "vault">;
  prompts: ExportPlainDeps["prompts"];
}

export function createMockCopies({ log, paths, vaultUse, prompts }: MockCopyDeps) {
  let snoozedUntil: number | null = null;

  /** Like the backend's: another copy the same day gets the next number, and a missing file is skipped. */
  function save(texts: { file: string; text: string }[], kind: CopyKind) {
    const day = backupDay(new Date());
    const n = nextBackupNumber(texts.map((t) => t.file), day, (p) => p in log.backups, kind);
    return texts.map(({ file, text }) => {
      const to = backupPath(file, day, n, kind);
      log.backups[to] = text;
      return to;
    });
  }

  function copy() {
    const { configFile, credentialsFile } = paths();
    const texts = [
      { file: configFile, text: log.configText },
      { file: credentialsFile, text: log.credentialsText },
    ];
    return save(texts.filter((t) => t.text), "bak");
  }

  const api: Pick<Api, "backupAwsFiles" | "listAwsBackupFolders" | "deleteAwsBackups" | "exportPlainAwsFiles" | "snoozeAwsBackups"> = {
    async backupAwsFiles() {
      log.calls.push("backupAwsFiles");
      return { ok: true, files: copy() };
    },
    async listAwsBackupFolders() {
      const { configFile, credentialsFile } = paths();
      const files = [configFile, credentialsFile, ...Object.keys(log.backups)];
      const dirs = [...new Set(files.map((f) => f.slice(0, f.lastIndexOf("/"))))];
      // A real folder has more in it: these must stay.
      const extra = ["cli/", "sso/"];
      return dirs.map((dir) => ({
        dir,
        names: [...extra, ...files.filter((f) => f.startsWith(`${dir}/`)).map((f) => f.slice(dir.length + 1))].sort(),
      }));
    },
    async deleteAwsBackups({ paths }) {
      log.calls.push(`deleteAwsBackups:${paths.length}`);
      const wrong = paths.find((p) => !(p in log.backups));
      if (wrong) return { ok: false, code: "invalid", message: `${wrong} isn't a dated copy of your AWS files. Nothing was deleted.` };
      for (const p of paths) delete log.backups[p];
      return { ok: true };
    },
    exportPlainAwsFiles() {
      log.calls.push("exportPlainAwsFiles");
      return vaultUse.use(() =>
        exportPlainFiles({
          read: async () => ({ configText: log.configText, credentialsText: log.credentialsText }),
          vault: vaultUse.vault,
          prompts,
          write: async (plain) => {
            const { configFile, credentialsFile } = paths();
            return save(
              [
                { file: configFile, text: plain.config },
                { file: credentialsFile, text: plain.credentials },
              ],
              "export",
            );
          },
        }),
      );
    },
    async snoozeAwsBackups() {
      log.calls.push("snoozeAwsBackups");
      snoozedUntil = Date.now() + BACKUP_SNOOZE_MS;
    },
  };

  return { api, copy, reminded: () => backupsToRemind(Object.keys(log.backups).sort(), snoozedUntil, Date.now()) };
}
