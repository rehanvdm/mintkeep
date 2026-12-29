// The terminal, and the programs that a CLI starts: they must run on this computer, as if there is no VM.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { exec, read, startTools, testcli, TESTCLI_FILE, write, type Started, type Step } from "./lib";

let t: Started;
let programs: string;
beforeAll(async () => {
  t = await startTools({ tools: { testcli: testcli() }, vm: { extraFiles: [TESTCLI_FILE] } });
  programs = join(t.root, "programs");
  write(join(programs, "npm"), `#!/bin/sh\necho "npm on $(uname -s): secret=$FAKE_SECRET home=$HOME args=$*"\nif test -t 1; then echo child-has-a-terminal; fi\nenv > "${t.root}/child-env"\nexit 5\n`, 0o755);
  write(join(programs, "fake-editor"), `#!/bin/sh\nif test -t 0; then t=yes; else t=no; fi\necho "edited on $(uname -s) tty=$t" > "$1"\n`, 0o755);
  t.env.PATH = `${t.bin}:${programs}:/usr/bin:/bin`;
});
afterAll(() => t.stop());

describe("terminal", () => {
  test("the CLI sees a terminal of the right size", async () => {
    const r = await t.tty([], ["testcli-mk", "size"]);
    expect(r.out).toContain("size 80x24 tty true true true term xterm-256color");
  });
  test("a window resize reaches the CLI", async () => {
    const r = await t.tty([["expect", "80x24"], ["resize", 50, 133], ["expect", "133x50"]], ["testcli-mk", "size", "wait"]);
    expect([r.fail, r.code]).toEqual([null, 0]);
  });
  test("a password prompt works and is not shown", async () => {
    const r = await t.tty([["expect", "Password: "], ["send", "hunter2\r"], ["expect", "got 7"]], ["testcli-mk", "password"]);
    expect(r.fail).toBeNull();
    expect(r.out).not.toContain("hunter2");
  });
  test("a question works", async () => {
    expect((await t.tty([["expect", "Name"], ["send", "Bob\r"], ["expect", "hello Bob"]], ["testcli-mk", "ask"])).fail).toBeNull();
  });
  test("Ctrl-C stops the CLI, and the terminal is as before", async () => {
    const r = await t.tty([["expect", "sleeping"], ["send", "\x03"]], ["testcli-mk", "sleep"]);
    expect([r.code, r.sameTerminal]).toEqual([130, true]);
  });
  test("Ctrl-Z and fg", async () => {
    const r = await t.tty(
      [["expect", "\\$ "], ["send", "testcli-mk tick\r"], ["expect", "tick 3"], ["send", "\x1a"], ["expect", "(Stopped|suspended)[\\s\\S]*\\$ "], ["send", "echo shell-is-back\r"], ["expect", "shell-is-back[\\s\\S]*shell-is-back"], ["send", "fg\r"], ["expect", "tick \\d+[\\s\\S]*tick \\d+"], ["send", "\x03"], ["expect", "\\$ "], ["send", "exit\r"]],
      ["/bin/bash", "--norc", "-i"],
      { PS1: "$ ", BASH_SILENCE_DEPRECATION_WARNING: "1" },
    );
    expect(r.fail).toBeNull();
  });
  test("the questions and the menu of the real gh work", async () => {
    // After each question gh asks the terminal for the place of the cursor, and it loses what is typed before the answer.
    const wait: Step = ["sleep", 0.3];
    const r = await t.tty(
      [["expect", "Title"], wait, ["send", "From a menu\r"], ["expect", "Body"], wait, ["send", "\r"], ["expect", "What's next"], wait, ["send", "\x1b[B\x1b[A\r"], ["expect", "acme/demo/issues/\\d+"]],
      ["gh-mk", "issue", "create", "-R", "acme/demo"],
    );
    expect([r.fail, r.code]).toEqual([null, 0]);
  });
});

describe("programs on this computer", () => {
  test("`run -- npm start` runs npm here, with the secret and the exit code", async () => {
    const r = await t.run("testcli-mk", ["run", "--", "npm", "start", "--x"]);
    expect(r.code).toBe(5);
    expect(r.out).toContain(`npm on Darwin: secret=from-the-vault home=${t.home} args=start --x`);
    const env = read(join(t.root, "child-env"));
    // The caller's own settings, and none of the VM.
    expect(env).toContain(`PATH=${t.env.PATH}`);
    expect(env).not.toMatch(/SSL_CERT_FILE|DBUS|TMPDIR=\/tmp$|USER=user/m);
  });
  test("the child gets the real terminal", async () => {
    const r = await t.tty([["expect", "child-has-a-terminal"]], ["testcli-mk", "run", "--", "npm", "start"]);
    expect([r.fail, r.code]).toEqual([null, 5]);
  });
  test("piped input reaches the child", async () => {
    expect((await t.run("testcli-mk", ["run", "--", "tr", "a-z", "A-Z"], { stdin: "through the child\n" })).out).toBe("THROUGH THE CHILD\n");
  });
  test("a script in the project runs here", async () => {
    write(join(t.work, "start.sh"), "#!/bin/sh\necho script on $(uname -s) $FAKE_SECRET $1\n", 0o755);
    expect((await t.run("testcli-mk", ["run", "--", "./start.sh", "arg1"])).out).toBe("script on Darwin from-the-vault arg1\n");
  });
  test("$EDITOR opens here with a temporary file of the VM", async () => {
    const r = await t.tty([["expect", "message: "]], ["testcli-mk", "edit"], { EDITOR: "fake-editor" });
    expect(r.out).toContain("message: edited on Darwin tty=yes");
  });
  test("the real vim works", async () => {
    const r = await t.tty([["expect", "message.txt"], ["send", "ccfrom real vim\x1b:wq\r"], ["expect", "message: from real vim"]], ["testcli-mk", "edit"], { EDITOR: "/usr/bin/vim -u NONE" });
    expect(r.fail).toBeNull();
  });
  test("the log has the programs that a command started", async () => {
    await t.run("doppler-mk", ["run", "-p", "shop", "-c", "dev", "--", "npm", "start"]);
    expect((await t.lastRun()).started).toEqual(["npm start"]);
  });
});

describe("pipes", () => {
  const sh = (line: string) => exec("/bin/sh", ["-c", line], { cwd: t.work, env: t.env });
  test("`| head` ends a CLI that writes 200 MB", async () => {
    const r = await sh("testcli-mk flood | head -1 | wc -c");
    expect(r.out.trim()).toBe("1024");
    expect(r.ms).toBeLessThan(5000);
  });
  test("a CLI in a `while read` loop leaves the input of the loop alone", async () => {
    const r = await sh("printf 'a\\nb\\nc\\n' | while read l; do testcli-mk whoami >/dev/null 2>&1; echo $l; done");
    expect(r.out).toBe("a\nb\nc\n");
  });
});

describe("folders", () => {
  test("a command writes into the folder of the caller", async () => {
    await t.run("testcli-mk", ["write", "made.txt", "hello"]);
    expect(read(join(t.work, "made.txt"))).toBe("hello");
  });
  test("the next command sees a change at once", async () => {
    for (let i = 0; i < 5; i++) {
      write(join(t.work, "live.txt"), `v${i}`);
      expect((await t.run("testcli-mk", ["cat", "live.txt"])).out).toBe(`v${i}`);
    }
  });
  test("a file that an argument names is there, and its neighbours are not", async () => {
    write(join(t.root, "docs/given.txt"), "given");
    write(join(t.root, "docs/other.txt"), "other");
    expect((await t.run("testcli-mk", ["cat", join(t.root, "docs/given.txt")])).out).toBe("given");
    const r = await t.run("testcli-mk", ["run", "--", "true"]);
    expect(r.code).toBe(0);
    expect(existsSync(join(t.root, "docs/other.txt"))).toBe(true);
  });
});
