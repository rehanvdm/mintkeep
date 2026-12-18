import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSettingsStore } from "./settingsStore";

const tmp = async () => join(await mkdtemp(join(tmpdir(), "mk-settings-")), "settings.json");

describe("settings store", () => {
  test("`fill` runs on the loaded settings", async () => {
    const store = createSettingsStore({ path: await tmp(), platform: "linux", fill: async (s) => ({ ...s, awsConfigFile: "~/c" }) });
    expect((await store.get()).awsConfigFile).toBe("~/c");
  });

  test("save merges, writes the file and updates get()", async () => {
    const path = await tmp();
    const store = createSettingsStore({ path, platform: "linux" });
    expect(await store.save({ clipboardLinks: false })).toEqual({ ok: true });
    expect((await store.get()).clipboardLinks).toBe(false);
    expect(JSON.parse(await readFile(path, "utf8")).clipboardLinks).toBe(false);
  });

  test("a failed write reports it and keeps the old settings", async () => {
    const blocker = await tmp();
    await writeFile(blocker, "a file, not a folder");
    const store = createSettingsStore({ path: join(blocker, "settings.json"), platform: "linux" });
    const r = await store.save({ clipboardLinks: false });
    expect(r).toMatchObject({ ok: false, code: "write_failed" });
    expect((await store.get()).clipboardLinks).toBe(true);
  });
});
