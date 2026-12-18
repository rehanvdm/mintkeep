// The window's own command runs in /bin/sh with a fake user shell that reports which AWS variables it got.
import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { FIXTURE_VAULT_PASSWORD } from "../../scripts/makeFixtureVault";
import { fixtureEnv as baseFixtureEnv, ROOT } from "../../scripts/fixtureEnv";
import { createBackend, type Backend } from "./backend";
import { fixtureIo } from "./fixtureIo";
import type { LaunchSpec } from "./terminal/launch";

const open: { backend: Backend; close: () => Promise<void> }[] = [];
afterEach(async () => {
  for (const o of open.splice(0)) {
    o.backend.shell.dispose();
    await o.close();
  }
});

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "mk-term-"));
  const env = baseFixtureEnv({ PATH: process.env.PATH, MINTKEEP_FIREFOX: "/nowhere/firefox" }, dir);
  const launched: { spec: LaunchSpec; name: string }[] = [];
  const backend = createBackend({
    mode: "fixture",
    env,
    home: "/nowhere",
    platform: process.platform,
    ...fixtureIo(env),
    launchTerminal: async (spec, name) => (launched.push({ spec, name }), { ok: true }),
    cliTarget: { bun: process.execPath, script: join(ROOT, "src/cli/main.ts") },
  });
  await backend.unlockVault({ password: FIXTURE_VAULT_PASSWORD, lockAfter: null });
  const close = (await backend.shell.startIpc()).close;
  open.push({ backend, close });
  const fakeShell = join(dir, "fake-shell");
  await writeFile(fakeShell, '#!/bin/sh\nenv | grep -E "^(AWS_|MINTKEEP_PROFILE)" | sort\n');
  await chmod(fakeShell, 0o755);
  const runWindow = (spec: LaunchSpec) =>
    spawnSync("/bin/sh", ["-c", spec.cmd], { encoding: "utf8", env: { PATH: process.env.PATH, SHELL: fakeShell, AWS_PROFILE: "should-be-cleared" }, input: "\n" });
  return { env, backend, launched, runWindow };
}

describe.skipIf(process.platform === "win32")("CLI button (fixture mode)", () => {
  test("the window gets the profile's temporary credentials once; the command line only has the ticket", async () => {
    const { backend, launched, runWindow } = await setup();
    // A custom command whose {cmd} is the window's own command, so the test can run it as a terminal would.
    expect(await backend.saveSettings({ terminal: "custom", terminalCommand: "{cmd}" })).toEqual({ ok: true });
    const r = await backend.openTerminal({ profile: "staging-dev" });
    expect(r).toMatchObject({ ok: true, terminal: "your terminal" });
    expect(launched).toHaveLength(1);
    expect((await backend.getState()).recents[0]).toMatchObject({ profile: "staging-dev", label: "Terminal", terminal: true });
    const { spec } = launched[0]!;
    const line = [spec.cmd, ...spec.args].join(" ");
    expect(line).toMatch(/\/mintkeep shell --ticket [0-9a-f]{48}$/);
    expect(line).not.toContain("stub-fake");
    expect(line).not.toContain("ASIA");

    expect(spec.shell).toBe(true);
    const win = runWindow(spec);
    expect(win.stderr).toMatch(/^MintKeep · staging-dev \(us-east-1\)\nCredentials for this window only, valid until \d\d:\d\d.*\. Type exit to close\.\n/);
    const vars = Object.fromEntries(win.stdout.trim().split("\n").map((l) => l.split("=", 2) as [string, string]));
    expect(Object.keys(vars).sort()).toEqual([
      "AWS_ACCESS_KEY_ID",
      "AWS_CREDENTIAL_EXPIRATION",
      "AWS_DEFAULT_REGION",
      "AWS_REGION",
      "AWS_SECRET_ACCESS_KEY",
      "AWS_SESSION_TOKEN",
      "MINTKEEP_PROFILE",
    ]);
    expect(vars.AWS_ACCESS_KEY_ID).toBe("ASIASTUBFAKE00000001");
    expect(vars.AWS_REGION).toBe("us-east-1");
    expect(vars.MINTKEEP_PROFILE).toBe("staging-dev");

    const again = runWindow(spec);
    expect(again.stdout).toContain("Press Enter to close.");
    expect(again.stdout).not.toContain("AWS_ACCESS_KEY_ID");
    expect(again.stderr).toContain("already used or have expired");
  });

  test("Settings' terminal is used; custom needs a command; fixture mode only logs the launch", async () => {
    const { env, backend, launched } = await setup();
    const s = (await backend.getState()).settings;
    expect(s.terminal).toBe("auto");
    expect(s.terminals[0]).toMatchObject({ id: "auto", found: true });
    expect(await backend.saveSettings({ terminal: "custom" })).toMatchObject({ ok: false, code: "invalid" });
    if (process.platform === "darwin") {
      expect(await backend.openTerminal({ profile: "staging-dev" })).toMatchObject({ ok: true, terminal: "Terminal" });
      expect(launched[0]!.spec.cmd).toBe("osascript");
    }
    const logged = createBackend({ mode: "fixture", env, home: "/nowhere", platform: "darwin", ...fixtureIo(env), cliTarget: { bun: process.execPath, script: join(ROOT, "src/cli/main.ts") } });
    expect(await logged.openTerminal({ profile: "staging-dev" })).toMatchObject({ ok: true, terminal: "Terminal" });
    logged.shell.dispose();
    const log = await Bun.file(env.MINTKEEP_OPEN_LOG).text();
    expect(log).toMatch(/^terminal:Terminal \["osascript",/m);
    expect(log).not.toContain("stub-fake");
  });

  test("locking the vault drops credentials still waiting for their window", async () => {
    const { backend, launched } = await setup();
    await backend.saveSettings({ terminal: "custom", terminalCommand: "{cmd}" });
    expect((await backend.openTerminal({ profile: "staging-dev" })).ok).toBe(true);
    await backend.lockVault();
    const ticket = /--ticket ([0-9a-f]{48})/.exec(launched[0]!.spec.cmd)![1]!;
    expect(await backend.shell.handleIpc({ op: "terminal-env", ticket, shell: "posix" })).toMatchObject({ ok: false, code: "bad_ticket" });
  });
});
