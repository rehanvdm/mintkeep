import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAwsStore } from "./store";
import { createConfigWriter } from "./write";

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "mk-store-"));
  const paths = { configFile: join(dir, "config"), credentialsFile: join(dir, "credentials") };
  await writeFile(paths.configFile, "[profile a]\n");
  return { paths, store: createAwsStore(async () => paths, createConfigWriter()), config: () => readFile(paths.configFile, "utf8") };
}

describe("AWS file store", () => {
  test("a failed credentials write puts the config back", async () => {
    const { paths, store, config } = await setup();
    await mkdir(paths.credentialsFile);
    const failed = await store.write({ configText: "[profile a]\n", credentialsText: "" }, { config: "[profile b]\n", credentials: "[b]\n" });
    expect(failed).toMatchObject({ ok: false, code: "write_failed", message: expect.stringContaining(paths.credentialsFile) });
    expect(await config()).toBe("[profile a]\n");
  });

  test("a file changed since it was read is refused", async () => {
    const { store, config } = await setup();
    const failed = await store.write({ configText: "[profile old]\n", credentialsText: "" }, { config: "[profile b]\n", credentials: "" });
    expect(failed).toMatchObject({ ok: false, message: expect.stringContaining("changed while saving") });
    expect(await config()).toBe("[profile a]\n");
  });
});
