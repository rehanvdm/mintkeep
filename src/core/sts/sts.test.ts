import { describe, expect, test } from "bun:test";
import type { AwsCli } from "../awsCli";
import { callerIdentity, checkAccessKeys, classifyStsError, federatedName, getScopedCredentials, getSessionToken, listMfaDevices, stsRegion } from ".";
import { fixtureStsRun } from "./fixtureSts";

const cli: AwsCli = { path: "/fake", run: async (args, o) => fixtureStsRun(args, o?.env ?? {}, Date.now())! };
const keys = (id: string) => ({ accessKeyId: id, secretAccessKey: "fixture-fake-secret-value" });

describe("sts", () => {
  test("caller identity and MFA devices", async () => {
    expect(await callerIdentity(cli, keys("AKIAFIXTUREFAKE00003"), "us-east-1")).toEqual({
      ok: true,
      identity: { accountId: "777777777777", arn: "arn:aws:iam::777777777777:user/user-00003", userName: "user-00003" },
    });
    expect(await listMfaDevices(cli, keys("AKIAFIXTUREFAKE00003"), "us-east-1")).toEqual(["arn:aws:iam::777777777777:mfa/user-00003"]);
    expect(await listMfaDevices(cli, keys("AKIAFIXTURENOMFA0003"), "us-east-1")).toEqual([]);
    expect(await callerIdentity(cli, keys("AKIAFIXTUREINVALID03"), "us-east-1")).toMatchObject({ ok: false, code: "invalid_keys" });
  });

  test("session token without MFA, and a wrong code", async () => {
    const r = await getSessionToken(cli, keys("AKIAFIXTUREFAKE00003"), { region: "eu-west-1" });
    expect(r).toMatchObject({ ok: true, credentials: { Version: 1, SessionToken: expect.any(String) } });
    const bad = await getSessionToken(cli, keys("AKIAFIXTUREFAKE00003"), { region: "eu-west-1", mfa: { serial: "arn:aws:iam::777777777777:mfa/x", code: "999999" } });
    expect(bad).toMatchObject({ ok: false, code: "invalid_code" });
  });

  test("error classification keeps only the first line", () => {
    expect(classifyStsError("An error occurred (SignatureDoesNotMatch) when calling …")).toMatchObject({ code: "invalid_keys" });
    expect(classifyStsError("\nAn error occurred (AccessDenied) when calling the GetFederationToken operation: no\nmore")).toEqual({
      ok: false,
      code: "access_denied",
      message: "AWS denied the request: An error occurred (AccessDenied) when calling the GetFederationToken operation: no",
    });
    expect(classifyStsError("Could not connect to the endpoint URL")).toMatchObject({ code: "sts_failed" });
  });

  test("a failed GetScopedCredentials says what to do", async () => {
    const failing = (stderr: string): AwsCli => ({ path: "/fake", run: async () => ({ code: 254, stdout: "", stderr }) });
    const aws = (code: string, message: string) => `\nAn error occurred (${code}) when calling the GetScopedCredentials operation: ${message}\n`;
    const message = async (stderr: string) => {
      const r = await getScopedCredentials(failing(stderr), keys("ASIAFIXTUREFAKE00003"), { region: "eu-west-1", seconds: 60 });
      return r.ok ? "" : r.message;
    };
    expect(await message(aws("AccessDenied", "not authorized to perform: sts:GetScopedCredentials"))).toContain('"sts:GetScopedCredentials", "Resource": "*"');
    expect(await message(aws("MalformedPolicyDocument", "Syntax errors in policy."))).toStartWith("AWS refused the policy: ");
    expect(await message(aws("PackedPolicyTooLarge", "x"))).toContain("too large once AWS packs it");
    expect(await message(aws("InsufficientSessionLifetime", "x"))).toContain("ends too soon");
    expect(await message("\naws: [ERROR]: argument operation: Found invalid choice 'get-scoped-credentials'\n")).toContain("too old");
  });

  test("GovCloud and China keys are checked in their own partition", async () => {
    const detected = { status: { status: "ok" as const, version: "2.31.0", path: "/fake" }, cli };
    const gov = { accessKeyId: "AKIAFAKEGOVCLOUD0007", secretAccessKey: "fixture-fake-secret-value" };
    // The default (commercial) partition doesn't know GovCloud keys, like real AWS.
    expect(await checkAccessKeys(detected, gov)).toMatchObject({ ok: false, code: "invalid_keys" });
    expect(await checkAccessKeys(detected, { ...gov, partition: "aws-us-gov" })).toEqual({
      ok: true,
      identity: { accountId: "777777777777", arn: "arn:aws-us-gov:iam::777777777777:user/user-d0007", userName: "user-d0007" },
      mfaDevices: ["arn:aws-us-gov:iam::777777777777:mfa/user-d0007"],
    });
    const china = { accessKeyId: "AKIAFAKECHINA0000008", secretAccessKey: "fixture-fake-secret-value", partition: "aws-cn" };
    expect(await checkAccessKeys(detected, china)).toMatchObject({ ok: true, identity: { arn: "arn:aws-cn:iam::777777777777:user/user-00008" } });
    // Commercial keys fail in GovCloud; an unknown partition is refused before calling AWS.
    expect(await checkAccessKeys(detected, { ...keys("AKIAFIXTUREFAKE00003"), partition: "aws-us-gov" })).toMatchObject({ code: "invalid_keys" });
    expect(await checkAccessKeys(detected, { ...keys("AKIAFIXTUREFAKE00003"), partition: "aws-iso" })).toMatchObject({ code: "invalid" });
  });

  test("regions and federated names", () => {
    expect(stsRegion("eu-west-1", "aws")).toBe("eu-west-1");
    expect(stsRegion(undefined, "aws-us-gov")).toBe("us-gov-west-1");
    expect(stsRegion(undefined, undefined)).toBe("us-east-1");
    expect(stsRegion(undefined, "aws-cn")).toBe("cn-north-1");
    expect(federatedName("dev user/with:odd chars and a very long name indeed")).toBe("dev-user-with-odd-chars-and-a-ve");
    expect(federatedName("x")).toBe("mk-x");
  });
});
