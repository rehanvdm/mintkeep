import { describe, expect, test } from "bun:test";
import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createAwsCli, detectAwsCli, findAwsCli, parseCliVersion } from ".";
import { stubAws } from "../../../scripts/fixtureEnv";

const STUB = stubAws();
const FIXTURES = join(import.meta.dir, "../../../tests/fixtures");
const baseEnv = {
  PATH: process.env.PATH,
  AWS_CONFIG_FILE: join(FIXTURES, "aws-config"),
  AWS_SHARED_CREDENTIALS_FILE: join(FIXTURES, "aws-credentials"),
};

// These expect macOS / Linux paths or programs; Windows can't provide them.
const posixTest = test.skipIf(process.platform === "win32");

describe("parseCliVersion", () => {
  test("v2, v1, junk", () => {
    expect(parseCliVersion("aws-cli/2.31.0 Python/3.13.7 Darwin/25.0.0 exe/arm64")).toEqual({ version: "2.31.0", major: 2 });
    expect(parseCliVersion("aws-cli/1.29.0 Python/3.8 botocore/1.31.0")).toEqual({ version: "1.29.0", major: 1 });
    expect(parseCliVersion("command not found")).toBeUndefined();
  });
});

describe("findAwsCli", () => {
  const home = "/home/u";
  test("MINTKEEP_AWS_BIN wins", () => {
    expect(findAwsCli({ env: { MINTKEEP_AWS_BIN: "/stub/aws", PATH: "/bin" }, platform: "linux", home, isExecutable: () => true })).toBe("/stub/aws");
  });

  test("the path chosen in Settings is used as it is, even over MINTKEEP_AWS_BIN", () => {
    expect(findAwsCli({ env: { MINTKEEP_AWS_BIN: "/stub/aws" }, platform: "linux", home, isExecutable: () => true, override: "/opt/aws/aws" })).toBe("/opt/aws/aws");
    expect(findAwsCli({ env: { PATH: "/bin" }, platform: "linux", home, isExecutable: (p) => p !== "/gone/aws", override: "/gone/aws" })).toBeUndefined();
  });

  posixTest("Linux also looks in /snap/bin", () => {
    expect(findAwsCli({ env: { PATH: "" }, platform: "linux", home, isExecutable: (p) => p === "/snap/bin/aws" })).toBe("/snap/bin/aws");
    expect(findAwsCli({ env: { PATH: "" }, platform: "darwin", home, isExecutable: (p) => p === "/snap/bin/aws" })).toBeUndefined();
  });

  test("MINTKEEP_AWS_BIN that doesn't exist means missing (no silent fallback to a real CLI)", () => {
    expect(
      findAwsCli({ env: { MINTKEEP_AWS_BIN: "/nope", PATH: "/bin" }, platform: "linux", home, isExecutable: (p) => p !== "/nope" }),
    ).toBeUndefined();
  });

  posixTest("PATH first, then well-known dirs (GUI apps get a minimal PATH)", () => {
    const seen: string[] = [];
    const found = findAwsCli({
      env: { PATH: "/a:/b" },
      platform: "darwin",
      home,
      isExecutable: (p) => (seen.push(p), p === "/opt/homebrew/bin/aws"),
    });
    expect(found).toBe("/opt/homebrew/bin/aws");
    expect(seen.slice(0, 3)).toEqual(["/a/aws", "/b/aws", "/opt/homebrew/bin/aws"]);
  });

  test("Windows uses Path, .exe and the default install dir", () => {
    const found = findAwsCli({
      env: { Path: "C:\\Windows", ProgramFiles: "C:\\Program Files" },
      platform: "win32",
      home: "C:\\Users\\u",
      isExecutable: (p) => p === "C:\\Program Files\\Amazon\\AWSCLIV2\\aws.exe",
    });
    expect(found).toBe("C:\\Program Files\\Amazon\\AWSCLIV2\\aws.exe");
  });

  test("nothing found", () => {
    expect(findAwsCli({ env: { PATH: "/a" }, platform: "linux", home, isExecutable: () => false })).toBeUndefined();
  });
});

describe("createAwsCli with the stub", () => {
  test("passes args without a shell and logs them", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mk-"));
    const log = join(dir, "log");
    const cli = createAwsCli(STUB, { ...baseEnv, AWS_STUB_LOG: log });
    const keys = { AWS_ACCESS_KEY_ID: "AKIAFIXTUREFAKE00009", AWS_SECRET_ACCESS_KEY: "fixture-fake-secret" };
    const r = await cli.run(["sts", "get-caller-identity", "--profile", "it's; $(echo hi)"], { env: keys });
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout).Account).toBe("777777777777");
    const logged = JSON.parse((await readFile(log, "utf8")).trim());
    expect(logged.argv).toEqual(["sts", "get-caller-identity", "--profile", "it's; $(echo hi)"]);
  });

  test("per-call env adds variables and undefined removes them", async () => {
    const cli = createAwsCli(STUB, { ...baseEnv, AWS_ACCESS_KEY_ID: "AKIAFIXTUREFAKE00009", AWS_SECRET_ACCESS_KEY: "fixture-fake-secret" });
    expect((await cli.run(["sts", "get-caller-identity"])).code).toBe(0);
    const r = await cli.run(["sts", "get-caller-identity"], { env: { AWS_ACCESS_KEY_ID: undefined } });
    expect(r.code).toBe(253);
    expect(r.stderr).toContain("Unable to locate credentials");
  });

  test("non-zero exit and stderr are returned", async () => {
    const r = await createAwsCli(STUB, baseEnv).run(["nonsense"]);
    expect(r.code).toBe(252);
    expect(r.stderr).toContain("no canned response");
  });

  test("missing binary resolves with an error instead of throwing", async () => {
    const r = await createAwsCli("/definitely/not/here/aws", baseEnv).run(["--version"]);
    expect(r.code).toBe(-1);
    expect(r.stderr).toContain("ENOENT");
  });

  posixTest("timeout kills the process", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mk-"));
    const slow = join(dir, "aws");
    await writeFile(slow, "#!/bin/sh\nsleep 5\n");
    await chmod(slow, 0o755);
    const r = await createAwsCli(slow, baseEnv).run(["x"], { timeoutMs: 100 });
    expect(r.timedOut).toBe(true);
  });
});

describe("detectAwsCli", () => {
  const opts = (env: Record<string, string | undefined>) => ({ env: { ...baseEnv, ...env }, platform: process.platform, home: "/nowhere" });

  test("v2 is ok and returns a runner", async () => {
    const r = await detectAwsCli(opts({ MINTKEEP_AWS_BIN: STUB }));
    expect(r.status).toEqual({ status: "ok", version: "2.31.0", path: STUB });
    expect(r.cli?.path).toBe(STUB);
  });

  test("v1 is detected from stderr", async () => {
    const r = await detectAwsCli(opts({ MINTKEEP_AWS_BIN: STUB, AWS_STUB_VERSION: "1.29.0" }));
    expect(r.status).toEqual({ status: "v1", version: "1.29.0", path: STUB });
    expect(r.cli).toBeUndefined();
  });

  test("missing", async () => {
    const r = await detectAwsCli({ env: { MINTKEEP_AWS_BIN: "/no/aws" }, platform: "linux", home: "/nowhere" });
    expect(r.status).toEqual({ status: "missing" });
  });

  test("broken CLI is an error", async () => {
    const r = await detectAwsCli(opts({ MINTKEEP_AWS_BIN: STUB, AWS_STUB_FAIL: "1" }));
    expect(r.status).toEqual({ status: "error", message: "stub: forced failure" });
  });
});
