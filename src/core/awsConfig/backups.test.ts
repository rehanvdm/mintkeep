import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backupDay, backupNames, nextBackupNumber } from "../../shared/backups";
import { backupFiles, deleteBackups, findBackups, listFolders } from "./backups";

describe("dated copies of the AWS files", () => {
  test("copies each file once a day, owner-only, finds and deletes them", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mk-backup-"));
    const config = join(dir, "config");
    const credentials = join(dir, "credentials");
    await writeFile(config, "[default]\n");
    await writeFile(join(dir, "config.notes"), "not a copy");

    expect(backupDay(new Date(2026, 11, 2))).toBe("2026-12-02");
    expect(await backupFiles([config, credentials], "2026-12-02")).toEqual([`${config}.2026-12-02.bak`]);
    if (process.platform !== "win32") expect((await stat(`${config}.2026-12-02.bak`)).mode & 0o777).toBe(0o600);

    await writeFile(config, "[default]\nregion = eu-west-1\n");
    expect(await backupFiles([config], "2026-12-02")).toEqual([`${config}.2026-12-02.1.bak`]);
    expect(await readFile(`${config}.2026-12-02.bak`, "utf8")).toBe("[default]\n");
    expect(await readFile(`${config}.2026-12-02.1.bak`, "utf8")).toBe("[default]\nregion = eu-west-1\n");
    await rm(`${config}.2026-12-02.1.bak`);

    await backupFiles([config], "2026-12-03");
    await mkdir(join(dir, "config.2026-12-04.bak"));
    expect(await findBackups([config, credentials])).toEqual([`${config}.2026-12-02.bak`, `${config}.2026-12-03.bak`]);
    expect(await listFolders([config, credentials])).toEqual([
      { dir, names: ["config", "config.2026-12-02.bak", "config.2026-12-03.bak", "config.2026-12-04.bak/", "config.notes"] },
    ]);

    expect(await deleteBackups([config], [`${config}.2026-12-02.bak`, join(dir, "config.notes")])).toEqual({ wrong: join(dir, "config.notes") });
    expect(await findBackups([config])).toHaveLength(2);
    expect(await deleteBackups([config], [`${config}.2026-12-02.bak`])).toEqual({});
    expect(await findBackups([config, credentials])).toEqual([`${config}.2026-12-03.bak`]);
    expect(await readFile(join(dir, "config.notes"), "utf8")).toBe("not a copy");
  });

  test("backupNames: the copies in the folders, oldest first; nextBackupNumber: one free number for all files", () => {
    const files = ["/h/aws-test/config", "/h/aws-test/credentials"];
    const folder = (names: string[]) => [{ dir: "/h/aws-test", names }];
    expect(backupNames(folder(["config", "credentials", "sso/"]), files)).toEqual([]);
    const names = ["config", "config.2026-12-07.10.bak", "config.2026-12-07.2.bak", "config.2026-12-07.bak", "config.notes", "credentials.2026-12-01.bak"];
    expect(backupNames(folder(names), files)).toEqual(["config.2026-12-07.bak", "config.2026-12-07.2.bak", "config.2026-12-07.10.bak", "credentials.2026-12-01.bak"]);

    const taken = new Set(["/h/aws-test/credentials.2026-12-07.bak", "/h/aws-test/config.2026-12-07.1.bak"]);
    expect(nextBackupNumber(files, "2026-12-07", (p) => taken.has(p))).toBe(2);
    expect(nextBackupNumber(files, "2026-12-08", (p) => taken.has(p))).toBe(0);
  });
});
