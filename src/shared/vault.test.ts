import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseProfiles } from "../core/awsConfig";
import { accessKeyIdProblem, accessKeysProblem, isMfaCode, locksAt, mfaSerialProblem, newVaultKey, parseRoleInput, parseVaultKey, passwordProblem, passwordStrength, secretProblem, ssoTarget, VAULT_KEY, vaultKeyProblem, vaultSource } from "./vault";

const F = join(import.meta.dir, "../../tests/fixtures");
const { profiles } = parseProfiles(readFileSync(join(F, "aws-config"), "utf8"), readFileSync(join(F, "aws-credentials"), "utf8"));

describe("parseRoleInput", () => {
  test("role ARNs, with paths and other partitions", () => {
    expect(parseRoleInput(" arn:aws:iam::123456789012:role/Admin ")).toEqual({ roleArn: "arn:aws:iam::123456789012:role/Admin", accountId: "123456789012", roleName: "Admin" });
    expect(parseRoleInput("arn:aws-us-gov:iam::123456789012:role/team/Dev")).toMatchObject({ roleName: "Dev" });
  });

  test("switch-role links from the console", () => {
    expect(parseRoleInput("https://signin.aws.amazon.com/switchrole?roleName=Admin&account=123456789012&displayName=Prod%20EU")).toEqual({
      roleArn: "arn:aws:iam::123456789012:role/Admin",
      accountId: "123456789012",
      roleName: "Admin",
      displayName: "Prod EU",
    });
    expect(parseRoleInput("https://signin.aws.amazon.com/switchrole#/?account=123456789012&roleName=team/Dev")).toMatchObject({
      roleArn: "arn:aws:iam::123456789012:role/team/Dev",
      roleName: "Dev",
    });
    expect(parseRoleInput("https://signin.amazonaws-us-gov.com/switchrole?account=123456789012&roleName=Audit")).toMatchObject({
      roleArn: "arn:aws-us-gov:iam::123456789012:role/Audit",
    });
  });

  test("explains what's wrong", () => {
    expect(parseRoleInput("")).toEqual({ problem: "Paste a role ARN or a switch-role link" });
    expect(parseRoleInput("https://signin.aws.amazon.com/switchrole?account=my-alias&roleName=Admin")).toEqual({
      problem: "The link uses an account alias. Paste the role ARN instead",
    });
    expect(parseRoleInput("https://evil.example.com/switchrole?account=123456789012&roleName=Admin")).toHaveProperty("problem");
    expect(parseRoleInput("arn:aws:iam::123456789012:user/bob")).toHaveProperty("problem");
  });
});

describe("form checks", () => {
  test("keys, passwords, codes", () => {
    expect(accessKeyIdProblem("AKIAFIXTUREFAKE00003")).toBeUndefined();
    expect(accessKeyIdProblem("ASIAFIXTUREFAKE00003")).toContain("temporary");
    expect(accessKeyIdProblem("akia")).toContain("20 characters");
    expect(secretProblem("fixture fake with spaces")).toBeDefined();
    expect(secretProblem("fixture-fake-secret-value")).toBeUndefined();
    expect(accessKeysProblem({ accessKeyId: "akia", secretAccessKey: "" })).toContain("20 characters");
    expect(accessKeysProblem({ accessKeyId: "AKIAFIXTUREFAKE00003", secretAccessKey: "" })).toContain("secret");
    expect(accessKeysProblem({ accessKeyId: "AKIAFIXTUREFAKE00003", secretAccessKey: "fixture-fake-secret-value" })).toBeUndefined();
    expect(mfaSerialProblem(undefined)).toBeUndefined();
    expect(mfaSerialProblem("arn:aws:iam::123456789012:mfa/jane")).toBeUndefined();
    expect(mfaSerialProblem("jane")).toContain("ARN");
    expect(passwordProblem("123")).toContain("4");
    expect(passwordProblem("1234")).toBeUndefined();
    expect(isMfaCode("123456")).toBe(true);
    expect(isMfaCode("12345a")).toBe(false);
  });
});

describe("vaultSource", () => {
  test("follows source_profile down to a vault profile", () => {
    expect(vaultSource(profiles, "dev-user")).toBe("dev-user");
    expect(vaultSource(profiles, "dev-admin")).toBe("dev-user");
    expect(vaultSource(profiles, "ci-deployer")).toBeUndefined(); // plain-text keys at the bottom
    expect(vaultSource(profiles, "prod-admin")).toBeUndefined();
  });

  test("survives loops", () => {
    const loop = parseProfiles("[profile a]\nrole_arn = arn:aws:iam::123456789012:role/A\nsource_profile = b\n[profile b]\nrole_arn = arn:aws:iam::123456789012:role/B\nsource_profile = a\n", "").profiles;
    expect(vaultSource(loop, "a")).toBeUndefined();
  });
});

describe("passwordStrength", () => {
  test("bits from length and character types", () => {
    expect(passwordStrength("").bits).toBe(0);
    expect(passwordStrength("1234").bits).toBeCloseTo(13.3, 1);
    expect(passwordStrength("abcd").bits).toBeCloseTo(4 * Math.log2(26));
    expect(passwordStrength("ABCD").bits).toBeCloseTo(4 * Math.log2(26));
    expect(passwordStrength("!!!!").bits).toBeCloseTo(4 * Math.log2(33));
    expect(passwordStrength("aB3!").bits).toBeCloseTo(4 * Math.log2(95));
    expect(passwordStrength("Abcdefgh1234").bits).toBeCloseTo(71.45, 1);
  });

  test("types: which character types the password uses", () => {
    expect(passwordStrength("").types).toEqual([false, false, false, false]);
    expect(passwordStrength("ab1!").types).toEqual([true, false, true, true]);
  });

  test("thresholds: under 40 weak, 40 to 64 fair, 65 or more strong", () => {
    expect(passwordStrength("1234")).toMatchObject({ level: "weak", label: "Quick to type, easy to guess" });
    // 12 digits = 39.9 bits, 13 digits = 43.2 bits
    expect(passwordStrength("123456789012").level).toBe("weak");
    expect(passwordStrength("1234567890123")).toMatchObject({ level: "fair", label: "Fair" });
    // 14 lowercase = 65.8 bits, 13 lowercase = 61.1 bits
    expect(passwordStrength("abcdefghijklm").level).toBe("fair");
    expect(passwordStrength("abcdefghijklmn")).toMatchObject({ level: "strong", label: "Strong" });
  });
});

describe("vault key", () => {
  test("new keys have the format and differ", () => {
    const a = newVaultKey();
    expect(a).toMatch(VAULT_KEY);
    expect(a).toHaveLength(82);
    expect(newVaultKey()).not.toBe(a);
  });

  test("parse accepts pasted keys with spaces or upper case, and rejects the rest", () => {
    const k = `mintkeep_00000001_${"1f".repeat(32)}`;
    expect(parseVaultKey(`  ${k.toUpperCase()}\n`)).toEqual({ key: k, id: "00000001", data: "1f".repeat(32) });
    expect(parseVaultKey(k.slice(0, -1))).toBeUndefined();
    expect(parseVaultKey(`mintkeep_0000000g_${"1f".repeat(32)}`)).toBeUndefined();
    expect(vaultKeyProblem("")).toBe("Paste your vault key");
    expect(vaultKeyProblem("abc")).toContain("mintkeep_");
    expect(vaultKeyProblem(k)).toBeUndefined();
  });
});

test("locksAt: only unlocked with a lock time", () => {
  expect(locksAt("unlocked", 60, 0)).toBe("1970-01-01T01:00:00.000Z");
  expect(locksAt("unlocked", 0, 0)).toBeUndefined();
  expect(locksAt("unlocked", null, 0)).toBeUndefined();
  expect(locksAt("locked", 60, 0)).toBeUndefined();
});

test("ssoTarget: a role signs in through the profile at the bottom of its chain", () => {
  const p = (name: string, kind: "sso" | "role", extra: object) => ({ name, kind, ...extra }) as unknown as Parameters<typeof ssoTarget>[0][number];
  const list = [
    p("in-session", "sso", { ssoSession: "acme" }),
    p("old-format", "sso", {}),
    p("over-session", "role", { sourceProfile: "in-session" }),
    p("over-old", "role", { sourceProfile: "old-format" }),
  ];
  expect(ssoTarget(list, "over-session")).toEqual({ session: "acme" });
  expect(ssoTarget(list, "over-old")).toEqual({ profile: "old-format" });
  expect(ssoTarget(list, "missing")).toEqual({ profile: "missing" });
});
