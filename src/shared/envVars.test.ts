import { describe, expect, test } from "bun:test";
import { defaultEnvShell, envCommands, ENV_SHELLS, isEnvShell } from "./envVars";

const creds = {
  accessKeyId: "ASIAFIXTUREFAKE00001",
  secretAccessKey: "fixture/fake+secret=",
  sessionToken: "fixture-fake-token",
  expiration: "2026-11-11T18:00:00.000Z",
};

describe("envCommands", () => {
  test("bash / zsh: clears the profile, exports keys, expiry and region", () => {
    expect(envCommands(creds, "eu-west-1", "posix")).toBe(
      [
        "unset AWS_PROFILE",
        "unset AWS_DEFAULT_PROFILE",
        "export AWS_ACCESS_KEY_ID='ASIAFIXTUREFAKE00001'",
        "export AWS_SECRET_ACCESS_KEY='fixture/fake+secret='",
        "export AWS_SESSION_TOKEN='fixture-fake-token'",
        "export AWS_CREDENTIAL_EXPIRATION='2026-11-11T18:00:00.000Z'",
        "export AWS_REGION='eu-west-1'",
        "export AWS_DEFAULT_REGION='eu-west-1'",
        "",
      ].join("\n"),
    );
  });

  test("fish, PowerShell and cmd; no region or expiry when unknown", () => {
    const { expiration: _, ...noExpiry } = creds;
    expect(envCommands(noExpiry, undefined, "fish")).toBe(
      "set -e AWS_PROFILE\nset -e AWS_DEFAULT_PROFILE\nset -gx AWS_ACCESS_KEY_ID 'ASIAFIXTUREFAKE00001'\nset -gx AWS_SECRET_ACCESS_KEY 'fixture/fake+secret='\nset -gx AWS_SESSION_TOKEN 'fixture-fake-token'\n",
    );
    const ps = envCommands(creds, "us-east-1", "powershell");
    expect(ps).toStartWith("Remove-Item Env:AWS_PROFILE -ErrorAction SilentlyContinue\n");
    expect(ps).toContain('$Env:AWS_SECRET_ACCESS_KEY = "fixture/fake+secret="\n');
    expect(ps).toContain('$Env:AWS_REGION = "us-east-1"\n');
    const cmd = envCommands(creds, undefined, "cmd");
    expect(cmd).toStartWith("set AWS_PROFILE=\nset AWS_DEFAULT_PROFILE=\n");
    expect(cmd).toContain('set "AWS_SESSION_TOKEN=fixture-fake-token"\n');
  });

  test("quotes can't break out (values never have them, but still)", () => {
    expect(envCommands({ ...creds, sessionToken: "a'b" }, undefined, "posix")).toContain("export AWS_SESSION_TOKEN='a'\\''b'");
    expect(envCommands({ ...creds, sessionToken: 'a"$b' }, undefined, "powershell")).toContain('$Env:AWS_SESSION_TOKEN = "a`"`$b"');
  });

  test("shells", () => {
    expect(ENV_SHELLS.map((s) => s.id).every(isEnvShell)).toBe(true);
    expect(isEnvShell("tcsh")).toBe(false);
    expect([defaultEnvShell("win32"), defaultEnvShell("darwin"), defaultEnvShell("linux")]).toEqual(["powershell", "posix", "posix"]);
  });
});
