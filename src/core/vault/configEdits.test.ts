import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseProfiles } from "../awsConfig/profiles";
import { planAddAccessKeys, planCreateRoleProfile } from "./configEdits";

const F = join(import.meta.dir, "../../../tests/fixtures");
const config = readFileSync(join(F, "aws-config"), "utf8");
const parsed = parseProfiles(config, readFileSync(join(F, "aws-credentials"), "utf8"));
const TOOL = "/home/u/.local/bin/mintkeep";
const keys = { accessKeyId: "AKIAFIXTUREFAKE00004", secretAccessKey: "fixture-fake-secret-value-0004" };

describe("planAddAccessKeys", () => {
  test("appends a credential_process profile; the keys never go into the file", () => {
    const { text, result } = planAddAccessKeys(config, parsed, { name: "ops", region: "eu-west-1", mfaSerial: "arn:aws:iam::777777777777:mfa/ops", ...keys }, TOOL);
    expect(result).toEqual({ ok: true, name: "ops" });
    expect(text.startsWith(config.trimEnd())).toBe(true);
    expect(text).toEndWith(
      "\n[profile ops]\ncredential_process = /home/u/.local/bin/mintkeep credential-process --profile ops\nregion = eu-west-1\nmfa_serial = arn:aws:iam::777777777777:mfa/ops\n",
    );
    expect(text).not.toContain(keys.accessKeyId);
    expect(text).not.toContain(keys.secretAccessKey);
    expect(parseProfiles(text, "").profiles.find((p) => p.name === "ops")).toMatchObject({ kind: "iam-user", vault: true, mfa: true });
  });

  test("checks name, keys, region and MFA device before writing", () => {
    const req = { name: "ops", region: "eu-west-1", ...keys };
    const cases: [Partial<typeof req> & { mfaSerial?: string; partition?: string }, string, RegExp][] = [
      [{ name: "personal" }, "exists", /already exists/],
      [{ name: "old-keys" }, "exists", /already exists/], // credentials-file only profiles count too
      [{ name: "has space" }, "invalid", /Profile name/],
      [{ accessKeyId: "ASIAFIXTUREFAKE00004" }, "invalid", /temporary key/],
      [{ secretAccessKey: "short" }, "invalid", /secret/],
      [{ region: "moon-1" }, "invalid", /region/],
      [{ mfaSerial: "arn:aws:iam::1:mfa/x" }, "invalid", /MFA device/],
      [{ partition: "aws-us-gov" }, "invalid", /AWS GovCloud \(US\) keys: pick a region there, like us-gov-west-1/],
      [{ region: "cn-north-1" }, "invalid", /AWS keys: pick a region there/],
      [{ partition: "aws-cn", region: "cn-north-1", mfaSerial: "arn:aws:iam::777777777777:mfa/x" }, "invalid", /MFA device must be in AWS China/],
    ];
    for (const [change, code, message] of cases) {
      const { text, result } = planAddAccessKeys(config, parsed, { ...req, ...change }, TOOL);
      expect(text).toBe(config);
      expect(result).toMatchObject({ ok: false, code, message: expect.stringMatching(message) });
    }
  });
});

test("a GovCloud profile gets its partition from the region", () => {
  const req = { name: "gov-ops", region: "us-gov-west-1", partition: "aws-us-gov", mfaSerial: "arn:aws-us-gov:iam::777777777777:mfa/ops", ...keys };
  const { text, result } = planAddAccessKeys(config, parsed, req, TOOL);
  expect(result).toEqual({ ok: true, name: "gov-ops" });
  expect(parseProfiles(text, "").profiles.find((p) => p.name === "gov-ops")).toMatchObject({ partition: "aws-us-gov", accountId: "777777777777", vault: true });
});

describe("planCreateRoleProfile", () => {
  test("role on top of a vault profile", () => {
    const { text, result } = planCreateRoleProfile(config, parsed, {
      name: "dev-readonly",
      roleArn: "arn:aws:iam::777777777777:role/ReadOnly",
      sourceProfile: "dev-user",
      region: "eu-west-1",
    });
    expect(result).toEqual({ ok: true, name: "dev-readonly" });
    expect(text).toEndWith(
      "\n[profile dev-readonly]\nmintkeep_role_arn = arn:aws:iam::777777777777:role/ReadOnly\nmintkeep_source_profile = dev-user\n" +
        "credential_process = mintkeep credential-process --profile dev-readonly\nregion = eu-west-1\n",
    );
  });

  test("rejects bad ARNs, unknown or credential-less sources", () => {
    const req = { name: "r", roleArn: "arn:aws:iam::777777777777:role/X", sourceProfile: "dev-user", region: "eu-west-1" };
    expect(planCreateRoleProfile(config, parsed, { ...req, roleArn: "https://signin.aws.amazon.com/switchrole?account=777777777777&roleName=X" }).result).toMatchObject({ code: "invalid" });
    expect(planCreateRoleProfile(config, parsed, { ...req, roleArn: "arn:aws:iam::7:role/X" }).result).toMatchObject({ code: "invalid" });
    expect(planCreateRoleProfile(config, parsed, { ...req, sourceProfile: "nope" }).result).toMatchObject({ code: "not_found" });
    expect(planCreateRoleProfile(config, parsed, { ...req, sourceProfile: "default" }).result).toMatchObject({ code: "invalid", message: expect.stringContaining("no credentials") });
    expect(planCreateRoleProfile(config, parsed, { ...req, name: "dev-admin" }).result).toMatchObject({ code: "exists" });
  });
});
