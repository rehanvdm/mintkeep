import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, readlink, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TOOL_IDS } from "../../shared/tools";
import { unsupported } from "./index";
import { createRuntime, RUNTIME, RUNTIME_URL, type RuntimeList } from "./runtime";

const DATA: Record<string, Buffer<ArrayBuffer>> = { mk: Buffer.from("the mk command"), krunhost: Buffer.from("the host"), "base.sqfs": Buffer.from("an image") };
const packed = (n: string) => (n.endsWith(".sqfs") ? DATA[n]! : Buffer.from(Bun.gzipSync(DATA[n]!)));
const LIST: RuntimeList = {
  version: "9",
  cdhash: "00",
  verity: {},
  tools: {},
  files: Object.fromEntries(Object.entries(DATA).map(([n, b]) => [n, { sha256: createHash("sha256").update(b).digest("hex"), size: b.length, download: packed(n).length }])),
};
const fileOf = (n: string) => (n.endsWith(".sqfs") ? n : `${n}.gz`);

async function setup(o: { local?: boolean; answer?: (name: string) => Response } = {}) {
  const root = await mkdtemp(join(tmpdir(), "mk-runtime-"));
  const localDir = join(root, "dist");
  await mkdir(localDir);
  for (const n of Object.keys(DATA)) await writeFile(join(localDir, fileOf(n)), packed(n));
  const urls: string[] = [];
  const runtime = createRuntime({
    dataDir: join(root, "data"),
    binDir: join(root, "bin"),
    socket: join(root, "s"),
    ...(o.local === false ? {} : { localDir }),
    fetch: async (url) => {
      urls.push(url);
      const name = url.slice(RUNTIME_URL.length);
      return o.answer?.(name) ?? new Response(packed(name.replace(/\.gz$/, "")) as unknown as BodyInit);
    },
    onChange: () => undefined,
    list: LIST,
  });
  return { root, localDir, runtime, urls, bin: join(root, "bin") };
}

describe("install", () => {
  test("downloads each file, checks it, and puts the commands in place", async () => {
    const x = await setup({ local: false });
    expect((await x.runtime.state()).status).toBe("none");
    expect(await x.runtime.install()).toEqual({ ok: true });
    expect(x.urls.sort()).toEqual(Object.keys(DATA).map((n) => RUNTIME_URL + fileOf(n)).sort());
    expect(await readFile(join(x.runtime.dir, "mk"), "utf8")).toBe("the mk command");
    expect((await stat(join(x.runtime.dir, "mk"))).mode & 0o777).toBe(0o755);
    expect((await readdir(x.bin)).sort()).toEqual(TOOL_IDS.map((t) => `${t}-mk`).sort());
    expect(await readlink(join(x.bin, "gh-mk"))).toBe(join(x.runtime.dir, "mk"));
    expect((await x.runtime.state()).status).toBe("ready");
  });

  test("a changed or a longer file is refused, and nothing stays", async () => {
    for (const body of ["an imagE", "an image with more"]) {
      const x = await setup({ local: false, answer: (n) => (n === "base.sqfs" ? new Response(body) : new Response(packed(n.replace(/\.gz$/, "")) as unknown as BodyInit)) });
      expect(await x.runtime.install()).toMatchObject({ ok: false, message: "base.sqfs is not the expected file." });
      expect((await x.runtime.state()).status).toBe("failed");
      expect(existsSync(x.runtime.dir) || existsSync(join(x.bin, "gh-mk"))).toBe(false);
    }
  });

  test("a failed download can be tried again", async () => {
    let fail = true;
    const x = await setup({ local: false, answer: (n) => (fail ? new Response("", { status: 404 }) : new Response(packed(n.replace(/\.gz$/, "")) as unknown as BodyInit)) });
    expect(await x.runtime.install()).toMatchObject({ ok: false, message: expect.stringContaining("404") });
    fail = false;
    expect(await x.runtime.install()).toEqual({ ok: true });
  });

  test("a command of someone else stays", async () => {
    const x = await setup();
    await mkdir(x.bin);
    await writeFile(join(x.bin, "gh-mk"), "mine");
    expect(await x.runtime.install()).toMatchObject({ ok: false, message: expect.stringContaining("not MintKeep's") });
    expect(await readFile(join(x.bin, "gh-mk"), "utf8")).toBe("mine");
    expect(await x.runtime.state()).toMatchObject({ status: "failed", message: expect.stringContaining("gh-mk is there already") });
    await rm(join(x.bin, "gh-mk"));
    await x.runtime.install();
    expect((await x.runtime.state()).status).toBe("ready");
  });

  test("the start of the app puts a missing command back", async () => {
    const x = await setup();
    await x.runtime.install();
    await rm(join(x.bin, "gh-mk"));
    await x.runtime.refresh();
    expect(await readlink(join(x.bin, "gh-mk"))).toBe(join(x.runtime.dir, "mk"));
  });

  test("an older version goes, and a build that is not there says what to do", async () => {
    const x = await setup();
    await mkdir(join(x.runtime.dir, "..", "8"), { recursive: true });
    await x.runtime.install();
    expect((await readdir(join(x.runtime.dir, ".."))).sort()).toEqual(["9", "client.json"]);
    const y = await setup();
    await rm(y.localDir, { recursive: true });
    expect(await y.runtime.install()).toMatchObject({ ok: false, message: expect.stringContaining("sandbox:build") });
  });
});

test("remove takes only our own commands", async () => {
  const x = await setup();
  await x.runtime.install();
  await rm(join(x.bin, "git-mk"));
  await symlink("/usr/bin/true", join(x.bin, "git-mk"));
  await x.runtime.remove();
  expect(await readdir(x.bin)).toEqual(["git-mk"]);
  expect(existsSync(x.runtime.dir)).toBe(false);
});

test("the list in the app has a check for every file and image", () => {
  const images = Object.keys(RUNTIME.files).filter((n) => n.endsWith(".sqfs")).map((n) => n.slice(0, -5));
  expect(images.sort()).toEqual(["base", "depot", "doppler", "gh"]);
  expect(Object.keys(RUNTIME.verity).sort()).toEqual(images);
  for (const f of Object.values(RUNTIME.files)) expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
  expect(RUNTIME.cdhash).toMatch(/^[0-9a-f]{40}$/);
});

test("which computers can run them", () => {
  expect(unsupported("darwin", "arm64", "23.0.0")).toBeUndefined();
  expect(unsupported("darwin", "arm64", "22.6.0")).toContain("macOS 14");
  expect(unsupported("darwin", "x64", "25.0.0")).toContain("Apple silicon");
  expect(unsupported("linux", "arm64", "6.8.0")).toContain("Mac");
  expect(unsupported("win32", "x64", "10.0")).toContain("Mac");
});
