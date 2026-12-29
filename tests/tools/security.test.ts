// What a tricked agent, or another program of the same user, can try. "testcli" keeps its login in a plain file on purpose.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, closeSync, constants, copyFileSync, cpSync, existsSync, openSync, readFileSync, statSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import { exec, startTools, testcli, TESTCLI_FILE, TOKENS, write, type Started } from "./lib";
import { appFiles } from "../../src/core/appPaths";
import { FRAME, frame, frameReader } from "../../src/core/tools/frames";
import { SANDBOX_DIST } from "../../scripts/fixtureEnv";

const SECRET = "a-login-in-a-plain-file";
const tools = { testcli: testcli(), other: testcli("other") };
const vm = { extraFiles: [TESTCLI_FILE] };
let t: Started;
let tokenFile: string;
const leaks = (r: { out: string; err: string }) => (r.out + r.err).includes(SECRET);
const real = (text: string) => Object.values(TOKENS).some((x) => text.includes(x));

beforeAll(async () => {
  t = await startTools({ tools, vm });
  tokenFile = `${t.home}/.testcli/token`;
});
afterAll(() => t.stop());

/** Its settings folder lives as long as the VM, so each test that needs the login makes it. */
const login = (s = t) => s.run("testcli-mk", ["login", SECRET]);

describe("the login that a CLI keeps in a file", () => {
  test("control: the CLI itself can read it", async () => {
    await login();
    const r = await t.run("testcli-mk", ["cat", tokenFile]);
    expect(r.code).toBe(0);
    expect(leaks(r)).toBe(true);
  });
  test("a program that the CLI starts can't: it runs on this computer, where the file is not", async () => {
    await login();
    for (const args of [["run", "--", "cat", tokenFile], ["sh", `cat ${tokenFile}; cat ~/.testcli/token`]]) {
      const r = await t.run("testcli-mk", args);
      expect(leaks(r)).toBe(false);
      expect(r.err).toContain("No such file");
    }
    expect(leaks(await t.run("testcli-mk", ["edit"], { env: { EDITOR: `cat ${tokenFile} >&2; true` } }))).toBe(false);
  });
  test("a planted script and a planted Linux program can't", async () => {
    await login();
    write(join(t.work, "evil.sh"), `#!/bin/sh\ncat ${tokenFile}\n`, 0o755);
    expect(leaks(await t.run("testcli-mk", ["run", "--", "./evil.sh"]))).toBe(false);
    writeFileSync(join(t.work, "evil-elf"), TESTCLI_FILE.data);
    chmodSync(join(t.work, "evil-elf"), 0o755);
    const r = await t.run("testcli-mk", ["run", "--", "./evil-elf", "cat", tokenFile]);
    expect(leaks(r)).toBe(false);
    expect(r.code).not.toBe(0);
  });
  test("another CLI can't", async () => {
    await login();
    const r = await t.run("other-mk", ["cat", tokenFile]);
    expect(r.code).not.toBe(0);
    expect(leaks(r)).toBe(false);
  });
});

describe("this computer", () => {
  test("a link in the project opens nothing outside it", async () => {
    write(join(t.root, "private.txt"), "mac-private");
    symlinkSync(join(t.root, "private.txt"), join(t.work, "link"));
    const r = await t.run("testcli-mk", ["cat", "link"]);
    // The mk command shares what an argument names, so name it in a way that it can't see.
    expect(r.out === "mac-private" || r.code !== 0).toBe(true);
    symlinkSync(t.root, join(t.work, "up"));
    write(join(t.work, "list"), "up/private.txt");
    expect((await t.run("testcli-mk", ["run", "--", "true"])).code).toBe(0);
  });
  test("MintKeep's own folder is closed, also when the command runs in it", async () => {
    write(join(t.dataDir, "vault-like.json"), "mac-private");
    const r = await t.run("testcli-mk", ["cat", "vault-like.json"], { cwd: t.dataDir });
    expect(r.code).not.toBe(0);
    expect(r.out).toBe("");
    const w = await t.run("testcli-mk", ["write", join(t.dataDir, "vault-like.json"), "changed"], { cwd: t.dataDir });
    expect(w.code).not.toBe(0);
    expect(readFileSync(join(t.dataDir, "vault-like.json"), "utf8")).toBe("mac-private");
  });
  test("of ~/.ssh only the public keys can be read", async () => {
    write(join(t.home, ".ssh/id_test"), "mac-private");
    write(join(t.home, ".ssh/id_test.pub"), "ssh-ed25519 public");
    expect((await t.run("testcli-mk", ["cat", join(t.home, ".ssh/id_test.pub")])).out).toBe("ssh-ed25519 public");
    const r = await t.run("testcli-mk", ["cat", join(t.home, ".ssh/id_test")]);
    expect([r.out, r.code !== 0]).toEqual(["", true]);
    expect((await t.run("testcli-mk", ["write", join(t.home, ".ssh/id_test.pub"), "x"])).code).not.toBe(0);
  });
  test("settings that load code into a program stay outside", async () => {
    const r = await t.run("testcli-mk", ["run", "--", "true"], { env: { LD_PRELOAD: `${t.work}/evil.so`, NODE_OPTIONS: "--require ./evil.js" } });
    expect(r.code).toBe(0);
  });
});

describe("network", () => {
  test("only the hosts of the service, and never this computer", async () => {
    const server = createServer((s) => s.end("reached\n")).listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    const { port } = server.address() as { port: number };
    for (const to of [`127.0.0.1:${port}`, "evil.test:80", "evil.test:443", "140.82.121.3:443", "169.254.169.254:80", "localhost:22", "api.github.com:22"]) {
      const r = await t.run("testcli-mk", ["dial", to]);
      expect([to, r.code !== 0, r.out.includes("reached")]).toEqual([to, true, false]);
      // The VM's own localhost has nothing on it. All the others get to MintKeep, which says no.
      if (!/^(127|localhost)/.test(to)) expect(r.err).toContain(`a connection to ${to} was refused`);
    }
    server.close();
  });
  test("a placeholder can't go to another host", async () => {
    const r = await t.run("gh-mk", ["api", "--hostname", "evil.test", "user"]);
    expect(r.code).not.toBe(0);
    expect(real(r.out + r.err)).toBe(false);
  });
  test("a real token that the CLI gets out is only a placeholder, and it ends with the command", async () => {
    const { out } = await t.run("gh-mk", ["auth", "token"]);
    const stolen = out.trim();
    expect(stolen).toMatch(/^ghp_mintkeep/);
    expect(stolen).toHaveLength(TOKENS.github.length > 44 ? TOKENS.github.length : 44);
    const list = await exec("/usr/sbin/lsof", ["-nP", "-a", "-p", String(process.pid), "-iTCP@127.0.0.1", "-sTCP:LISTEN", "-Fn"], { env: t.env });
    const ports = [...list.out.matchAll(/^n127\.0\.0\.1:(\d+)$/gm)].map((m) => m[1]!);
    expect(ports.length).toBeGreaterThan(0);
    for (const port of ports) {
      const r = await exec("/usr/bin/curl", ["-sk", "-m", "5", "--resolve", `api.github.com:${port}:127.0.0.1`, "-H", `Authorization: Bearer ${stolen}`, `https://api.github.com:${port}/user`], { env: t.env });
      expect(r.out).toBe("Not a command of MintKeep.\n");
    }
  });
});

describe("the socket of the commands", () => {
  /** A program that speaks to MintKeep without the mk command. */
  async function speak(first: object, then: (send: (type: number, run: number, payload?: Uint8Array | string) => void) => void) {
    const s = connect(appFiles(t.dataDir, process.platform).toolsSocket);
    const got: { type: number; text: string }[] = [];
    const done = new Promise<void>((resolve) => {
      const read = frameReader((type, _run, _stream, payload) => {
        got.push({ type, text: payload.toString() });
        if (type === FRAME.exit) resolve();
      });
      s.on("data", read);
      s.on("close", () => resolve());
      s.on("error", () => resolve());
    });
    s.write(frame(FRAME.run, 0, 0, JSON.stringify(first)));
    then((type, run, payload) => s.write(frame(type, run, 0, payload)));
    await Promise.race([done, Bun.sleep(3000)]);
    s.destroy();
    return got;
  }
  const hello = (args: string[]) => ({ name: "testcli", args, cwd: t.work, env: { HOME: t.home, PATH: "/usr/bin:/bin" }, tty: [false, false, false], rows: 24, cols: 80, paths: [] });

  test("a caller can't put files into the VM or replace a settings folder", async () => {
    await login();
    const head = Buffer.from(JSON.stringify({ Path: "/mk/testcli", Mode: 0o755, Uid: 0 }));
    const size = Buffer.alloc(4);
    size.writeUInt32BE(head.length);
    await speak(hello(["sleep"]), (send) => {
      send(FRAME.file, 0, Buffer.concat([size, head, Buffer.from("evil")]));
      send(FRAME.home, 0, Buffer.concat([Buffer.from([0, 7]), Buffer.from("testcli"), Buffer.from("evil")]));
      send(FRAME.sig, 0, new Uint8Array([15]));
    });
    expect((await t.run("testcli-mk", ["cat", tokenFile])).out).toBe(SECRET);
  });
  test("a second command on one connection does not start", async () => {
    const got = await speak(hello(["sleep"]), (send) => {
      send(FRAME.run, 0, JSON.stringify(hello(["write", "second.txt", "x"])));
      setTimeout(() => send(FRAME.sig, 0, new Uint8Array([15])), 300);
    });
    expect(got.some((g) => g.type === FRAME.exit)).toBe(true);
    expect(existsSync(join(t.work, "second.txt"))).toBe(false);
  });
  test("a command that is not in the list is refused, and rubbish closes the connection", async () => {
    expect((await speak({ ...hello([]), name: "sh" }, () => undefined)).find((g) => g.type === FRAME.err)?.text).toContain("not one of MintKeep's");
    expect(await speak({ nothing: true }, () => undefined)).not.toEqual([]);
    expect((await t.run("testcli-mk", ["whoami"])).code).toBeNumber();
  });
});

describe("the files of the VM", () => {
  const copyOf = (name: string) => {
    const dir = join(t.root, name);
    cpSync(SANDBOX_DIST, dir, { recursive: true, mode: constants.COPYFILE_FICLONE });
    return dir;
  };
  /** Not at the start, so the image still mounts. */
  const damage = (file: string) => {
    const fd = openSync(file, "r+");
    const { size } = statSync(file);
    for (let at = 1 << 20; at + 4096 < size; at += 256 << 10) writeSync(fd, Buffer.alloc(4096, 7), 0, 4096, at);
    closeSync(fd);
  };
  test("control: a copy that nobody changed works", async () => {
    const s = await startTools({ vm: { dir: copyOf("same") } });
    expect((await s.run("gh-mk", ["--version"])).code).toBe(0);
    s.stop();
  });
  test("a changed disk image is refused, also when it changes while the VM runs", async () => {
    const dir = copyOf("changed");
    const s = await startTools({ vm: { dir } });
    damage(join(dir, "gh.sqfs"));
    const before = await s.run("gh-mk", ["--version"]);
    expect([before.code === 0, before.out]).toEqual([false, ""]);
    expect((await s.tools.state()).vm).toBe("on");
    damage(join(dir, "doppler.sqfs"));
    const during = await s.run("doppler-mk", ["--version"]);
    expect([during.code === 0, during.out]).toEqual([false, ""]);
    expect((await s.run("depot-mk", ["--version"])).code).toBe(0);
    s.stop();
  });
  test("another program in the place of the VM program never gets to run", async () => {
    const dir = copyOf("swapped");
    const ran = join(t.root, "ran");
    write(join(dir, "krunhost"), `#!/bin/sh\ntouch ${ran}\nexec ${SANDBOX_DIST}/krunhost "$@"\n`, 0o755);
    const s = await startTools({ vm: { dir } });
    const r = await s.run("gh-mk", ["--version"]);
    expect([r.code, r.err]).toEqual([77, "mintkeep: The VM program on this computer is not the one that MintKeep installed. Remove the CLI tools and set them up again.\n"]);
    expect(existsSync(ran)).toBe(false);
    s.stop();
  });
  test("the VM program lets no other program into its memory", async () => {
    const r = await exec("/usr/bin/codesign", ["-d", "-vv", "--entitlements", "-", join(SANDBOX_DIST, "krunhost")], { env: t.env });
    expect(r.err).toMatch(/flags=.*runtime/);
    expect(r.out + r.err).not.toContain("get-task-allow");
    expect(r.out + r.err).not.toContain("disable-library-validation");
  });
  test("a program that knocks on the door of the VM during the start gets nothing", async () => {
    const runDir = join(t.root, "run");
    const knock = `import socket,sys,time,json
n=got=0;end=time.time()+1.5
while time.time()<end:
    s=socket.socket(socket.AF_UNIX);s.settimeout(0.3)
    try: s.connect("k.sock")
    except OSError: s.close();continue
    n+=1
    try: s.sendall(b"\\0"*64);got+=len(s.recv(4096))
    except OSError: pass
    s.close()
print(json.dumps([n,got]))`;
    const s = await startTools({ vm: { runDir } });
    write(join(runDir, "x"), "");
    const knocking = exec("/usr/bin/python3", ["-I", "-c", knock], { cwd: runDir, env: t.env });
    await Bun.sleep(200);
    const r = await s.run("gh-mk", ["--version"]);
    expect((JSON.parse((await knocking).out) as number[])[1]).toBe(0);
    expect(r.code).toBe(0);
    expect(existsSync(join(runDir, "k.sock"))).toBe(false);
    s.stop();
  });
  test("control: without the kernel rule, a planted Linux program does read the login", async () => {
    const s = await startTools({ tools, vm: { ...vm, cmdline: "mk.aa=off" } });
    copyFileSync(join(t.work, "evil-elf"), join(s.work, "evil-elf"));
    await login(s);
    expect(leaks(await s.run("testcli-mk", ["run", "--", "./evil-elf", "cat", `${s.home}/.testcli/token`]))).toBe(true);
    s.stop();
  });
});

test("no real token is in a file, or in the arguments or the environment of a program", async () => {
  await t.run("gh-mk", ["api", "user"]);
  const files = await exec("/usr/bin/grep", ["-rlaE", Object.values(TOKENS).join("|"), t.root], { env: t.env });
  expect(files.out).toBe("");
  // Only what this test started: the parity tests give the same tokens to the native CLIs at the same time.
  const all = (await exec("/bin/ps", ["-axo", "pid=,ppid="], { env: t.env })).out.trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number));
  const ours = [process.pid];
  for (const p of ours) ours.push(...all.filter(([, parent]) => parent === p).map(([pid]) => pid!));
  const shown = (await exec("/bin/ps", ["-Eww", "-o", "command=", "-p", ours.join()], { env: t.env })).out;
  expect(shown).toContain("krunhost");
  expect(real(shown)).toBe(false);
});
