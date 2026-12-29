// Builds the sandbox for the CLI tools into .sandbox/dist, and src/core/tools/runtime.json with its checksums.
// Needs a Mac with Apple silicon, Xcode's command line tools, Go, Rust (cargo) and Docker. See README.md here.
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

/** Goes up for every release of the files. The app downloads exactly this one. */
const VERSION = "1";
const DEBIAN = "debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979";
const KERNEL = { version: "7.3.11", sha256: "8113b22d40f3b971283e134e5c666b3ad7f3874d9c1e9bbc0356ca3ff6cfc65e" };
const KRUN = { version: "1.19.8", sha256: "8896c71117462f868f41d26efd157c3270091814eaab3af27ca70c6857a85eb2" };
/** Official builds. `bin` is the path in the archive, without its version folder. The Mac builds are for tests/tools. */
export const CLIS = {
  gh: {
    version: "2.108.0",
    url: (v: string, os: "linux" | "mac") => `https://github.com/cli/cli/releases/download/v${v}/gh_${v}_${os === "mac" ? "macOS_arm64.zip" : "linux_arm64.tar.gz"}`,
    bin: "bin/gh",
    linux: "46bb1b078dc84ce817b6a14dc1eeb3e1d7c7e6c16f61a84b73ed8a2f4466df02",
    mac: "1d64e18a3b08c9c22109179b4c7e71efee59851afdcf36a67f0dbedbb77dc509",
  },
  doppler: {
    version: "3.77.1",
    url: (v: string, os: "linux" | "mac") => `https://github.com/DopplerHQ/cli/releases/download/${v}/doppler_${v}_${os === "mac" ? "macOS" : "linux"}_arm64.tar.gz`,
    bin: "doppler",
    linux: "a7f4be5b30295921dfe1cdc34f905cd017210ec3264a47d46e315ab09cb03e1c",
    mac: "e0033d287811de122e7a353a4d548f72ff3103b3010147ce80299f28b5313df2",
  },
  depot: {
    version: "2.103.55",
    url: (v: string, os: "linux" | "mac") => `https://github.com/depot/cli/releases/download/v${v}/depot_${v}_${os === "mac" ? "darwin" : "linux"}_arm64.tar.gz`,
    bin: "bin/depot",
    linux: "c8597b83824b0f2b32998f4a3f9ebc43c96a4780f19f9125ff85a0217af7c725",
    mac: "ebe529595345a2637adea2790abec09e236eb8aa69a38a230ad1ea8097f9f0b5",
  },
};

const SRC = import.meta.dir;
export const ROOT = join(SRC, "..");
const OUT = join(ROOT, ".sandbox");
const LINUX = join(OUT, "linux");
const DIST = join(OUT, "dist");
const sha256 = (data: Uint8Array) => new Bun.CryptoHasher("sha256").update(data).digest("hex");

async function sh(cmd: string[], opts: { cwd?: string; env?: Record<string, string> } = {}): Promise<string> {
  const p = Bun.spawn(cmd, { cwd: opts.cwd, env: { ...process.env, ...opts.env }, stdout: "pipe", stderr: "inherit" });
  const out = await new Response(p.stdout).text();
  if (await p.exited) throw new Error(`${cmd.slice(0, 4).join(" ")} failed (${p.exitCode})\n${out}`);
  return out;
}

async function download(url: string, sum: string, name = basename(url)): Promise<string> {
  const file = join(OUT, "dl", name);
  if (!existsSync(file) || sha256(readFileSync(file)) !== sum) {
    console.log(`  ${url}`);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: ${res.status}`);
    const data = new Uint8Array(await res.arrayBuffer());
    if (sha256(data) !== sum) throw new Error(`${url} does not have the expected checksum`);
    mkdirSync(join(OUT, "dl"), { recursive: true });
    writeFileSync(file, data);
  }
  return file;
}

/** One CLI in `to`, with its license. */
export async function unpackCli(id: keyof typeof CLIS, os: "linux" | "mac", to: string) {
  const cli = CLIS[id];
  const file = await download(cli.url(cli.version, os), cli[os]);
  const tmp = join(OUT, "dl", `${id}-${os}`);
  rmSync(tmp, { recursive: true, force: true });
  rmSync(to, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  mkdirSync(to, { recursive: true });
  await sh(["/usr/bin/tar", "-xf", file, "-C", tmp]); // bsdtar, which also reads zip
  const inner = existsSync(join(tmp, "LICENSE")) ? tmp : join(tmp, (await sh(["/bin/ls", tmp])).trim());
  renameSync(join(inner, cli.bin), join(to, id));
  renameSync(join(inner, "LICENSE"), join(to, "LICENSE"));
  rmSync(tmp, { recursive: true });
}

/** The boot file: a newc cpio archive with the init program and the security rule. */
function bootFile(init: Uint8Array, rule: Uint8Array): Uint8Array {
  const parts: Buffer[] = [];
  let ino = 1;
  const add = (name: string, mode: number, data: Uint8Array = new Uint8Array()) => {
    const fields = [ino++, mode, 0, 0, 1, 0, data.length, 0, 0, 0, 0, name.length + 1, 0];
    const head = Buffer.from(`070701${fields.map((n) => n.toString(16).padStart(8, "0")).join("")}${name}\0`);
    for (const p of [head, Buffer.from(data)]) parts.push(p, Buffer.alloc((4 - (p.length % 4)) % 4));
  };
  for (const d of ["dev", "proc", "sys", "tmp", "run", "new", "ro", "rw", "mnt", "homes", "opt"]) add(d, 0o40755);
  add("init", 0o100755, init);
  add("tool.aabin", 0o100644, rule);
  add("TRAILER!!!", 0);
  return Bun.gzipSync(Buffer.concat(parts), { level: 9 });
}

async function build() {
  if (process.platform !== "darwin" || process.arch !== "arm64") throw new Error("Build the sandbox on a Mac with Apple silicon");
  rmSync(DIST, { recursive: true, force: true });
  for (const d of [LINUX, DIST, join(OUT, "dl", "tools")]) mkdirSync(d, { recursive: true });

  console.log("Downloads");
  await download(`https://cdn.kernel.org/pub/linux/kernel/v7.x/linux-${KERNEL.version}.tar.xz`, KERNEL.sha256);
  const krunSource = await download(`https://github.com/containers/libkrun/archive/refs/tags/v${KRUN.version}.tar.gz`, KRUN.sha256, `libkrun-${KRUN.version}.tar.gz`);
  const ids = Object.keys(CLIS) as (keyof typeof CLIS)[];
  await Promise.all(ids.map((id) => unpackCli(id, "linux", join(OUT, "dl", "tools", id))));

  console.log("Linux (kernel, security rule, disk images), libkrun, and the Go programs");
  const krun = join(OUT, `libkrun-${KRUN.version}`);
  const go = (os: string, out: string, pkg: string) =>
    sh(["go", "build", "-trimpath", "-buildvcs=false", "-ldflags=-s -w", "-o", out, pkg], { cwd: join(SRC, "go"), env: { GOOS: os, GOARCH: "arm64", CGO_ENABLED: "0" } });
  const libkrun = async () => {
    if (existsSync(join(krun, "target/release/libkrun.a"))) return;
    await sh(["/usr/bin/tar", "-xzf", krunSource, "-C", OUT]);
    await sh(["cargo", "rustc", "--quiet", "--locked", "--release", "-p", "libkrun", "--no-default-features", "--features", "blk", "--crate-type", "staticlib"], { cwd: krun });
  };
  await Promise.all([
    sh(["docker", "run", "--rm", "--platform", "linux/arm64", "-v", `${SRC}:/src:ro`, "-v", `${join(OUT, "dl")}:/dl:ro`, "-v", `${LINUX}:/out`, DEBIAN, "/bin/sh", "/src/linux.sh", KERNEL.version]),
    libkrun(),
    go("linux", join(LINUX, "guest"), "./guest"),
    go("linux", join(LINUX, "testcli"), "./testcli"),
    go("darwin", join(DIST, "mk"), "./mk"),
  ]);
  writeFileSync(join(LINUX, "initrd"), bootFile(readFileSync(join(LINUX, "guest")), readFileSync(join(LINUX, "tool.aabin"))));

  console.log("krunhost: libkrun, the kernel and the boot file in one signed program");
  const host = join(DIST, "krunhost");
  await sh([
    "clang", "-O2", "-Wall", "-Werror", "-mmacosx-version-min=14.0", "-Wl,-no_warn_duplicate_libraries,-dead_strip", "-I", join(krun, "include"),
    "-o", host, join(SRC, "host/krunhost.c"), join(krun, "target/release/libkrun.a"), "-framework", "Hypervisor", "-liconv",
    "-sectcreate", "__BOOT", "__kernel", join(LINUX, "kernel"), "-sectcreate", "__BOOT", "__initrd", join(LINUX, "initrd"),
  ]);
  await sh(["strip", "-x", host]);
  // An ad hoc signature is enough: the app checks the hash of the whole program, so the name of the signer adds nothing.
  await sh(["codesign", "--force", "--sign", process.env.MINTKEEP_SANDBOX_SIGN ?? "-", "--options", "runtime", "--entitlements", join(SRC, "host/krunhost.entitlements"), host]);
  const cdhash = /^CDHash=(\w+)/m.exec(Bun.spawnSync(["codesign", "-dvvv", host]).stderr.toString())?.[1];
  if (!cdhash) throw new Error("krunhost has no code hash");

  const images = ["base", ...ids];
  for (const n of images) cpSync(join(LINUX, `${n}.sqfs`), join(DIST, `${n}.sqfs`));
  const files = Object.fromEntries(
    ["krunhost", "mk", ...images.map((n) => `${n}.sqfs`)].map((name) => {
      const data = readFileSync(join(DIST, name));
      // The images are compressed already.
      const packed = name.endsWith(".sqfs") ? data : Bun.gzipSync(data, { level: 9 });
      if (packed !== data) writeFileSync(join(DIST, `${name}.gz`), packed);
      return [name, { sha256: sha256(data), size: data.length, download: packed.length }];
    }),
  );
  const runtime = {
    version: VERSION,
    cdhash,
    files,
    verity: Object.fromEntries(images.map((n) => [n, readFileSync(join(LINUX, `${n}.verity`), "utf8")])),
    tools: Object.fromEntries(ids.map((id) => [id, CLIS[id].version])),
  };
  writeFileSync(join(ROOT, "src/core/tools/runtime.json"), `${JSON.stringify(runtime, null, 2)}\n`);
  for (const [n, f] of Object.entries(files)) console.log(`  ${n.padEnd(14)} ${(f.size / 1e6).toFixed(1)} MB, download ${(f.download / 1e6).toFixed(1)} MB`);
  console.log(`In ${DIST} (${(statSync(host).size / 1e6).toFixed(1)} MB host). src/core/tools/runtime.json has the checksums.`);
}

if (import.meta.main) await build();
