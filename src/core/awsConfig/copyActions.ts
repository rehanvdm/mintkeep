import type { Api } from "../../shared/api";
import { BACKUP_SNOOZE_MS, backupDay } from "../../shared/backups";
import { exportPlainFiles } from "../plainFiles";
import type { Prompts } from "../sessions/prompts";
import type { VaultUse } from "../vault/use";
import { backupFiles, deleteBackups, listFolders, writeExports } from "./backups";
import type { AwsPaths } from "./load";

export interface CopyActionDeps {
  paths(): Promise<AwsPaths>;
  now(): number;
  read(): Promise<{ configText: string; credentialsText: string }>;
  vaultUse: Pick<VaultUse, "use" | "vault">;
  prompts: Pick<Prompts, "ask">;
  snooze(until: number): Promise<unknown>;
}

type CopyApi = Pick<Api, "backupAwsFiles" | "listAwsBackupFolders" | "deleteAwsBackups" | "exportPlainAwsFiles" | "snoozeAwsBackups">;

export function createCopyActions(deps: CopyActionDeps): CopyApi {
  const files = async () => {
    const { configFile, credentialsFile } = await deps.paths();
    return [configFile, credentialsFile];
  };
  const today = () => backupDay(new Date(deps.now()));
  const code = (err: unknown) => (err as NodeJS.ErrnoException).code ?? "error";
  return {
    async backupAwsFiles() {
      try {
        return { ok: true, files: await backupFiles(await files(), today()) };
      } catch (err) {
        return { ok: false, code: "write_failed", message: `Couldn't copy your AWS files (${code(err)}).` };
      }
    },
    listAwsBackupFolders: async () => listFolders(await files()),
    async deleteAwsBackups({ paths }) {
      try {
        const { wrong } = await deleteBackups(await files(), paths);
        if (wrong) return { ok: false, code: "invalid", message: `${wrong} isn't a dated copy of your AWS files. Nothing was deleted.` };
        return { ok: true };
      } catch (err) {
        return { ok: false, code: "write_failed", message: `Couldn't delete the copies (${code(err)}).` };
      }
    },
    exportPlainAwsFiles: () =>
      deps.vaultUse.use(async () => {
        const { configFile, credentialsFile } = await deps.paths();
        return exportPlainFiles({
          read: deps.read,
          vault: deps.vaultUse.vault,
          prompts: deps.prompts,
          write: (plain) =>
            writeExports(
              [
                { file: configFile, text: plain.config },
                { file: credentialsFile, text: plain.credentials },
              ],
              today(),
            ),
        });
      }),
    async snoozeAwsBackups() {
      await deps.snooze(deps.now() + BACKUP_SNOOZE_MS);
    },
  };
}
