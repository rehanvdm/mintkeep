import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAwsCli, type DetectedCli } from "../awsCli";
import { loadProfiles } from "../awsConfig";
import { FIXTURE_ACCOUNT_NAME } from "../sts/fixtureSts";
import { classifyAccountError, lookupAccountName } from "./accountName";
import { stubAws } from "../../../scripts/fixtureEnv";

const ROOT = join(import.meta.dir, "../../..");
const STUB = stubAws();
const files = { configFile: join(ROOT, "tests/fixtures/aws-config"), credentialsFile: join(ROOT, "tests/fixtures/aws-credentials") };
const { profiles } = await loadProfiles(files);

function cli(extra: Record<string, string> = {}) {
  const log = join(mkdtempSync(join(tmpdir(), "mk-account-")), "calls.jsonl");
  const env = { PATH: process.env.PATH, AWS_CONFIG_FILE: files.configFile, AWS_SHARED_CREDENTIALS_FILE: files.credentialsFile, AWS_STUB_LOG: log, ...extra };
  const detected: DetectedCli = { status: { status: "ok", version: "2.31.0", path: STUB }, cli: createAwsCli(STUB, env) };
  const calls = () => readFileSync(log, "utf8").trim().split("\n").map((l) => (JSON.parse(l) as { argv: string[] }).argv);
  return { detected, calls };
}

describe("lookupAccountName", () => {
  test("asks the Account API with the profile's temporary credentials, never on the command line", async () => {
    const { detected, calls } = cli();
    expect(await lookupAccountName("staging-dev", { cli: detected, profiles })).toEqual({ ok: true, name: FIXTURE_ACCOUNT_NAME });
    const [exported, account] = calls();
    expect(exported).toEqual(["configure", "export-credentials", "--profile", "staging-dev", "--format", "process"]);
    // Global API: the partition's main region, not the profile's (us-east-1 here either way).
    expect(account).toEqual(["account", "get-account-information", "--region", "us-east-1", "--output", "json"]);
    expect(JSON.stringify(calls())).not.toContain("STUBFAKE");
  });

  test("GovCloud profiles ask GovCloud's region", async () => {
    const { detected, calls } = cli();
    await lookupAccountName("gov-audit", { cli: detected, profiles });
    expect(calls().find((a) => a[0] === "account")).toContain("us-gov-west-1");
  });

  test("denied → a message that says what's missing and what to do", async () => {
    const { detected } = cli({ MINTKEEP_FIXTURE_ACCOUNT_DENY: "1" });
    const r = await lookupAccountName("staging-dev", { cli: detected, profiles });
    expect(r).toMatchObject({ ok: false, code: "access_denied" });
    expect(!r.ok && r.message).toContain("account:GetAccountInformation");
  });

  test("credential problems come back as for the console", async () => {
    const { detected } = cli();
    expect(await lookupAccountName("expired-sso", { cli: detected, profiles })).toMatchObject({ ok: false, code: "sso_login_required" });
    expect(await lookupAccountName("nope", { cli: detected, profiles })).toMatchObject({ ok: false, code: "profile_not_found" });
    expect(await lookupAccountName("staging-dev", { cli: { status: { status: "missing" } }, profiles })).toMatchObject({ ok: false, code: "cli_missing" });
  });

  test("other errors keep the CLI's first line", () => {
    expect(classifyAccountError("\nCould not connect to the endpoint URL\nmore")).toEqual({
      ok: false,
      code: "lookup_failed",
      message: "Couldn't look up the account name: Could not connect to the endpoint URL",
    });
  });
});
