import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createAwsCli, type DetectedCli } from "../awsCli";
import { loadProfiles } from "../awsConfig";
import type { FetchLike } from "../http";
import { classifyExportError, consoleHomeUrl, exportCredentials, isConsoleUrl, loginUrl, openConsole, startSession } from ".";
import { stubAws } from "../../../scripts/fixtureEnv";

const ROOT = join(import.meta.dir, "../../..");
const STUB = stubAws();
const env = {
  PATH: process.env.PATH,
  AWS_CONFIG_FILE: join(ROOT, "tests/fixtures/aws-config"),
  AWS_SHARED_CREDENTIALS_FILE: join(ROOT, "tests/fixtures/aws-credentials"),
};
const { profiles } = await loadProfiles({ configFile: env.AWS_CONFIG_FILE, credentialsFile: env.AWS_SHARED_CREDENTIALS_FILE });
const ok: DetectedCli = { status: { status: "ok", version: "2.31.0", path: STUB }, cli: createAwsCli(STUB, env) };

function setup(fetchImpl?: FetchLike) {
  const fetched: string[] = [];
  const opened: string[] = [];
  const fetch: FetchLike =
    fetchImpl ??
    (async (url) => {
      fetched.push(url);
      return { ok: true, status: 200, json: async () => ({ SigninToken: "tok-123" }) };
    });
  const deps = {
    cli: ok,
    profiles,
    fetch,
    openUrl: (u: string) => (opened.push(u), true),
  };
  return { deps, fetched, opened };
}

describe("URLs", () => {
  test("console home per partition and region", () => {
    expect(consoleHomeUrl("aws", "eu-west-1")).toBe("https://console.aws.amazon.com/console/home?region=eu-west-1");
    expect(consoleHomeUrl(undefined, undefined)).toBe("https://console.aws.amazon.com/console/home");
    expect(consoleHomeUrl("aws-us-gov", "us-gov-west-1")).toBe(
      "https://console.amazonaws-us-gov.com/console/home?region=us-gov-west-1",
    );
  });

  test("isConsoleUrl only accepts the partition's console over https", () => {
    expect(isConsoleUrl("https://eu-west-1.console.aws.amazon.com/lambda/home", "aws")).toBe(true);
    expect(isConsoleUrl("https://console.aws.amazon.com/", "aws")).toBe(true);
    expect(isConsoleUrl("http://console.aws.amazon.com/", "aws")).toBe(false);
    expect(isConsoleUrl("https://evil.com/?console.aws.amazon.com", "aws")).toBe(false);
    expect(isConsoleUrl("https://notconsole.aws.amazon.com.evil.com/", "aws")).toBe(false);
    expect(isConsoleUrl("garbage", "aws")).toBe(false);
  });

  test("loginUrl encodes destination and token", () => {
    const u = new URL(loginUrl({ signinToken: "a b+c", destination: "https://console.aws.amazon.com/x?y=1&z=2", issuer: "MintKeep" }));
    expect(u.origin + u.pathname).toBe("https://signin.aws.amazon.com/federation");
    expect(u.searchParams.get("Action")).toBe("login");
    expect(u.searchParams.get("SigninToken")).toBe("a b+c");
    expect(u.searchParams.get("Destination")).toBe("https://console.aws.amazon.com/x?y=1&z=2");
    expect(u.searchParams.get("Issuer")).toBe("MintKeep");
  });
});

describe("classifyExportError", () => {
  const sso = profiles.find((p) => p.name === "prod-admin")!;
  test("expired SSO points at the sso-session", () => {
    const e = classifyExportError("Error when retrieving token from sso: Token has expired and refresh failed", sso);
    expect(e.code).toBe("sso_login_required");
    expect(e.message).toBe('Your SSO session "acme" has expired. Sign in again to continue.');
  });
  test("missing SSO token cache", () => {
    expect(classifyExportError("Error loading SSO Token: Token for acme does not exist", sso).code).toBe("sso_login_required");
  });
  test("other errors keep only the first line, trimmed", () => {
    const e = classifyExportError("\n  boom happened  \nsecond line", sso);
    expect(e).toEqual({ ok: false, code: "credentials_failed", message: "The AWS CLI couldn't get credentials: boom happened" });
  });
});

describe("openConsole", () => {
  test("SSO profile: export → getSigninToken → open login URL", async () => {
    const { deps, fetched, opened } = setup();
    expect(await openConsole({ profile: "prod-admin" }, deps)).toEqual({ ok: true });

    const tokenReq = new URL(fetched[0]!);
    expect(tokenReq.searchParams.get("Action")).toBe("getSigninToken");
    expect(JSON.parse(tokenReq.searchParams.get("Session")!)).toEqual({
      sessionId: "ASIASTUBFAKE00000001",
      sessionKey: "stub-fake-secret",
      sessionToken: "stub-fake-session-token",
    });

    const login = new URL(opened[0]!);
    expect(login.searchParams.get("SigninToken")).toBe("tok-123");
    expect(login.searchParams.get("Destination")).toBe("https://console.aws.amazon.com/console/home?region=eu-west-1");
  });

  test("GovCloud role uses the GovCloud endpoints", async () => {
    const { deps, fetched, opened } = setup();
    expect(await openConsole({ profile: "gov-audit" }, deps)).toEqual({ ok: true });
    expect(fetched[0]).toStartWith("https://signin.amazonaws-us-gov.com/federation?");
    expect(new URL(opened[0]!).searchParams.get("Destination")).toStartWith("https://console.amazonaws-us-gov.com/");
  });

  test("custom destination is passed through; foreign ones are refused before any CLI call", async () => {
    const { deps, opened } = setup();
    const dest = "https://eu-west-1.console.aws.amazon.com/lambda/home?region=eu-west-1#/functions";
    expect(await openConsole({ profile: "ci-deployer", destination: dest }, deps)).toEqual({ ok: true });
    expect(new URL(opened[0]!).searchParams.get("Destination")).toBe(dest);

    const bad = await openConsole({ profile: "ci-deployer", destination: "https://example.com" }, deps);
    expect(bad).toMatchObject({ ok: false, code: "open_failed" });
    expect(opened).toHaveLength(1);
  });

  test("expired SSO → sso_login_required, nothing opened", async () => {
    const { deps, fetched, opened } = setup();
    const r = await openConsole({ profile: "expired-sso" }, deps);
    expect(r).toMatchObject({ ok: false, code: "sso_login_required" });
    expect(fetched).toEqual([]);
    expect(opened).toEqual([]);
  });

  test("access-key profiles aren't supported yet; profiles without credentials say so", async () => {
    const { deps } = setup();
    expect(await openConsole({ profile: "personal" }, deps)).toMatchObject({
      ok: false,
      code: "unsupported_profile",
      message: expect.stringContaining("vault"),
    });
    expect(await openConsole({ profile: "default" }, deps)).toMatchObject({
      ok: false,
      code: "unsupported_profile",
      message: expect.stringContaining("no credentials"),
    });
  });

  test("an SSO profile in the vault is exported like any other: its console credentials are its role credentials", async () => {
    const { deps } = setup();
    const federation: unknown[] = [];
    const profile = { name: "v", kind: "sso" as const, vault: true, mfa: false, canOpenConsole: true, sources: ["config" as const] };
    await openConsole(
      { profile: "v" },
      {
        ...deps,
        profiles: [profile],
        vaultCredentials: async () => ({ ok: true, credentials: { Version: 1, AccessKeyId: "ASIAFIXTUREFAKE00010", SecretAccessKey: "fixture-secret", SessionToken: "fixture-token" } }),
        onCredentials: (_p, _c, f) => void federation.push(f),
      },
    );
    expect(federation).toEqual([false]);
  });

  test("unknown profile", async () => {
    const { deps } = setup();
    expect(await openConsole({ profile: "nope" }, deps)).toMatchObject({ ok: false, code: "profile_not_found" });
  });

  test("CLI missing / broken / v1", async () => {
    const { deps } = setup();
    const withCli = (cli: DetectedCli) => openConsole({ profile: "prod-admin" }, { ...deps, cli });
    expect(await withCli({ status: { status: "missing" } })).toMatchObject({ code: "cli_missing" });
    expect(await withCli({ status: { status: "error", message: "boom" } })).toMatchObject({ code: "cli_missing" });
    expect(await withCli({ status: { status: "v1", version: "1.29.0", path: STUB } })).toMatchObject({ code: "cli_v1" });
  });

  test("federation errors don't leak credentials", async () => {
    const { deps } = setup(async () => ({ ok: false, status: 400, json: async () => ({}) }));
    const r = await openConsole({ profile: "prod-admin" }, deps);
    expect(r).toMatchObject({ ok: false, code: "federation_failed" });
    expect(JSON.stringify(r)).not.toContain("stub-fake");

    const { deps: d2 } = setup(async () => {
      throw new TypeError("network down");
    });
    expect(await openConsole({ profile: "prod-admin" }, d2)).toMatchObject({ code: "federation_failed" });
  });

  test("browser failing to open is reported", async () => {
    const { deps } = setup();
    expect(await openConsole({ profile: "prod-admin" }, { ...deps, openUrl: () => false })).toMatchObject({ code: "open_failed" });
  });
});

describe("startSession", () => {
  test("a vault profile whose SSO sign-in ended says sso_login_required, so the UI can sign in", async () => {
    const vaultProfile = profiles.find((p) => p.vault)!;
    const failure = { ok: false as const, code: "sso_login_required" as const, message: "Sign in first." };
    expect(await startSession(vaultProfile.name, { cli: ok, profiles, vaultCredentials: async () => failure })).toEqual(failure);
  });
});

describe("exportCredentials", () => {
  test("long-term keys are refused (federation needs a session token)", async () => {
    const oldKeys = profiles.find((p) => p.name === "old-keys")!;
    const r = await exportCredentials(createAwsCli(STUB, env), oldKeys);
    expect(r).toMatchObject({ ok: false, code: "long_term_credentials" });
  });
});
