import { describe, expect, test } from "bun:test";
import type { ProfileSummary } from "./types";
import {
  blockingProblems,
  changesCredentials,
  editableKeys,
  makesLoop,
  normalizeSetting,
  settingsProblems,
  sourceCandidates,
  valueProblem,
} from "./profileSettings";

const profile = (name: string, extra: Partial<ProfileSummary> = {}): ProfileSummary => ({
  name,
  kind: "role",
  mfa: false,
  vault: false,
  canOpenConsole: true,
  sources: ["config"],
  ...extra,
});
const user = profile("user", { kind: "iam-user", partition: "aws" });
const a = profile("a", { sourceProfile: "b" });
const b = profile("b", { sourceProfile: "user" });
const other = profile("bare", { kind: "other" });
const profiles = [user, a, b, other];

describe("profile settings", () => {
  test("editable keys per type", () => {
    expect(editableKeys("sso", { ssoSession: true })).toEqual(["sso_session", "sso_account_id", "sso_role_name", "region"]);
    expect(editableKeys("sso")).toContain("sso_start_url");
    expect(editableKeys("role")).toContain("source_profile");
    expect(editableKeys("role", { credentialSource: true })).not.toContain("source_profile");
    expect(editableKeys("iam-user")).toEqual(["region", "mfa_serial"]);
    expect(editableKeys("credential-process")).toEqual(["region"]);
  });

  test("values on their own", () => {
    expect(valueProblem("region", "eu-west-1")).toBeUndefined();
    expect(valueProblem("region", "Ireland")).toBeDefined();
    expect(valueProblem("sso_account_id", "12345")).toBeDefined();
    expect(valueProblem("sso_role_name", "Admin Access")).toBeDefined();
    expect(valueProblem("role_arn", "arn:aws:iam::123456789012:role/Admin")).toBeUndefined();
    expect(valueProblem("role_arn", "Admin")).toBeDefined();
    expect(valueProblem("duration_seconds", "3600")).toBeUndefined();
    expect(valueProblem("duration_seconds", "60")).toBeDefined();
    expect(valueProblem("duration_seconds", "1h")).toBeDefined();
    expect(valueProblem("external_id", "x")).toBeDefined();
    expect(valueProblem("role_session_name", "jane@acme")).toBeUndefined();
    expect(valueProblem("sso_start_url", "https://acme.awsapps.com/start")).toBeUndefined();
    expect(valueProblem("sso_start_url", "acme.awsapps.com/start/")).toBeDefined();
  });

  test("normalising: switch-role links become the ARN, start URLs are cleaned up", () => {
    expect(normalizeSetting("role_arn", " https://signin.aws.amazon.com/switchrole?roleName=Admin&account=123456789012 ")).toBe(
      "arn:aws:iam::123456789012:role/Admin",
    );
    expect(normalizeSetting("sso_start_url", "acme.awsapps.com/start/#/")).toBe("https://acme.awsapps.com/start");
    expect(normalizeSetting("region", "  eu-west-1 ")).toBe("eu-west-1");
  });

  test("source profiles: no loops, no self, something with credentials", () => {
    expect(makesLoop(profiles, "user", "a")).toBe(true); // a → b → user
    expect(makesLoop(profiles, "a", "user")).toBe(false);
    expect(sourceCandidates(profiles, "b").map((p) => p.name)).toEqual(["user"]);
    const ctx = { profile: b, profiles, ssoSessions: [] };
    const keys = editableKeys("role");
    const arn = "arn:aws:iam::123456789012:role/Admin";
    expect(settingsProblems(keys, { role_arn: arn, source_profile: "a" }, ctx).source_profile).toContain("already depends on b");
    expect(settingsProblems(keys, { role_arn: arn, source_profile: "b" }, ctx).source_profile).toBeDefined();
    expect(settingsProblems(keys, { role_arn: arn, source_profile: "bare" }, ctx).source_profile).toContain("no credentials");
    expect(settingsProblems(keys, { role_arn: arn, source_profile: "nope" }, ctx).source_profile).toContain("no profile");
    expect(settingsProblems(keys, { role_arn: arn, source_profile: "user" }, ctx)).toEqual({});
  });

  test("required keys, unknown SSO sessions, partitions", () => {
    const sso = profile("s", { kind: "sso", ssoSession: "acme" });
    const ctx = { profile: sso, profiles: [sso], ssoSessions: [{ name: "acme" }] };
    const keys = editableKeys("sso", { ssoSession: true });
    expect(settingsProblems(keys, { sso_session: "acme", sso_account_id: "111111111111" }, ctx)).toEqual({ sso_role_name: "Required" });
    expect(settingsProblems(keys, { sso_session: "nope", sso_account_id: "111111111111", sso_role_name: "R" }, ctx).sso_session).toContain("no SSO session");

    const roleCtx = { profile: b, profiles, ssoSessions: [] };
    const gov = { role_arn: "arn:aws-us-gov:iam::123456789012:role/Admin", source_profile: "user" };
    expect(settingsProblems(editableKeys("role"), { ...gov, region: "eu-west-1" }, roleCtx).region).toContain("GovCloud");
    expect(settingsProblems(editableKeys("role"), { ...gov, region: "us-gov-west-1", mfa_serial: "arn:aws:iam::123456789012:mfa/x" }, roleCtx).mfa_serial).toBeDefined();
    // An IAM user's partition comes from its MFA device.
    const userCtx = { profile: user, profiles, ssoSessions: [] };
    expect(settingsProblems(editableKeys("iam-user"), { region: "cn-north-1", mfa_serial: "arn:aws:iam::123456789012:mfa/x" }, userCtx).region).toBeDefined();
    expect(settingsProblems(editableKeys("iam-user"), { region: "cn-north-1" }, userCtx)).toEqual({});
  });

  test("only problems of what changes block a save", () => {
    const problems = { region: "Enter a region", external_id: "too short" } as const;
    expect(blockingProblems(problems, ["external_id"])).toEqual([["external_id", "too short"]]);
    expect(blockingProblems(problems, ["role_arn"])).toEqual([["region", "Enter a region"]]);
    expect(blockingProblems(problems, [])).toEqual([]);
    expect(changesCredentials({ region: "eu-west-1" })).toBe(false);
    expect(changesCredentials({ region: "eu-west-1", sso_role_name: "X" })).toBe(true);
  });
});
