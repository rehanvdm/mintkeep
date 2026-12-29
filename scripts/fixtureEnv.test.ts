import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixtureEnv, realEnv, ROOT, stubAws } from "./fixtureEnv";

test("fixture env points everything into the data dir / tests and strips real AWS settings", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "mk-"));
  const env = fixtureEnv(
    { PATH: "/bin", AWS_PROFILE: "prod", AWS_ACCESS_KEY_ID: "x", AWS_SECRET_ACCESS_KEY: "y", AWS_SESSION_TOKEN: "z", AWS_CONFIG_FILE: "/real" },
    dataDir,
  );
  expect(env.PATH).toBe("/bin");
  for (const k of ["AWS_PROFILE", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN"]) expect(env).not.toHaveProperty(k);
  expect(env.MINTKEEP_MODE).toBe("fixture");
  expect(env.AWS_CONFIG_FILE).toBe(join(dataDir, "aws/config"));
  expect(env.AWS_SHARED_CREDENTIALS_FILE).toBe(join(dataDir, "aws/credentials"));
  expect(readFileSync(env.AWS_CONFIG_FILE, "utf8")).toBe(readFileSync(join(ROOT, "tests/fixtures/aws-config"), "utf8"));
  expect(env.MINTKEEP_AWS_BIN).toBe(stubAws());
  expect(env.MINTKEEP_DATA_DIR).toBe(dataDir);
  expect(env.MINTKEEP_SSO_CACHE_DIR).toBe(join(dataDir, "sso-cache"));
});

test("the CLI tools get their own home and stub commands, and the last run's logins are gone", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "mk-"));
  writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ hotkey: "F5", toolLogins: { github: { at: "x" } } }));
  const env = fixtureEnv({ MINTKEEP_TOOLS_HOME: "/Users/real" }, dataDir);
  expect(env.MINTKEEP_TOOLS_HOME).toBe(join(dataDir, "tools-home"));
  expect(env.MINTKEEP_TOOLS_PATH).toBe(join(ROOT, "tests/stubs/cli"));
  expect(readFileSync(join(env.MINTKEEP_TOOLS_HOME, ".config/gh/hosts.yml"), "utf8")).toContain("octocat");
  expect(JSON.parse(readFileSync(join(dataDir, "settings.json"), "utf8"))).toEqual({ hotkey: "F5", toolLogins: {} });
  expect(realEnv({ MINTKEEP_TOOLS_HOME: "/x", MINTKEEP_TOOLS_PATH: "/x" })).not.toHaveProperty("MINTKEEP_TOOLS_HOME");
});
