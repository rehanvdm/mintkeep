import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProfileSummary } from "../../shared/types";
import { createSessionTracker, memoryCliCache } from "./activity";
import { cacheExpiry, cliCacheFile, createFileCliCache } from "./cliCache";
import { cliCacheKeyInput, pythonJson } from "./cliCacheKey";
import { parseIni } from "../awsConfig/ini";

const CONFIG = readFileSync(join(import.meta.dir, "../../../tests/fixtures/aws-config"), "utf8");

// Expected values come from Python: json.dumps(..., sort_keys=True[, separators=(",", ":")]) + hashlib.sha1, the
// way botocore names the AWS CLI's cache files.
describe("AWS CLI cache file names", () => {
  test("SSO profile with an sso-session", () => {
    expect(cliCacheKeyInput(parseIni(CONFIG), "prod-admin")).toBe(
      '{"accountId":"111111111111","roleName":"AdministratorAccess","sessionName":"acme","startUrl":"https://acme.awsapps.com/start"}',
    );
    expect(cliCacheFile(parseIni(CONFIG), "prod-admin")).toBe("36f7e7d76dfc944d511de2d19e7bcf8128f30e9f.json");
  });

  test("legacy SSO profile (start URL in the profile)", () => {
    expect(cliCacheFile(parseIni(CONFIG), "legacy-sso")).toBe("cd22b7f48c89d9902e858c75fe05e9fcc4718260.json");
  });

  test("assume-role profile; optional arguments, integers and non-ASCII like Python", () => {
    expect(cliCacheKeyInput(parseIni(CONFIG), "ci-deployer")).toBe('{"RoleArn": "arn:aws:iam::222222222222:role/ci-deployer"}');
    expect(cliCacheFile(parseIni(CONFIG), "ci-deployer")).toBe("aec8b3f35a2521defd6ef17269e47cf03e985ce4.json");
    const config = [
      "[profile x]",
      "role_arn = arn:aws:iam::1:role/x",
      "source_profile = y",
      "external_id = ext-é",
      "mfa_serial = arn:aws:iam::1:mfa/me",
      "duration_seconds = 3600",
      "role_session_name = me",
    ].join("\n");
    expect(cliCacheFile(parseIni(config), "x")).toBe("4ecaa8f4e698fd95a4921b87b5df55992a65f623.json");
  });

  test("profiles the CLI doesn't cache", () => {
    for (const name of ["dev-user", "tooling", "personal", "default", "missing"]) expect(cliCacheFile(parseIni(CONFIG), name)).toBeUndefined();
    expect(cliCacheKeyInput(parseIni("[profile x]\nrole_arn = arn:aws:iam::1:role/x\nduration_seconds = 1h"), "x")).toBeUndefined();
    expect(cliCacheKeyInput(parseIni("[profile x]\nsso_session = gone\nsso_account_id = 1\nsso_role_name = r"), "x")).toBeUndefined();
  });

  test("pythonJson", () => {
    expect(pythonJson({ b: 1, a: "x" }, true)).toBe('{"a":"x","b":1}');
    expect(pythonJson({ b: 1, a: "x" }, false)).toBe('{"a": "x", "b": 1}');
  });

  test("cacheExpiry reads only Credentials.Expiration", () => {
    expect(cacheExpiry('{"Credentials":{"Expiration":"2026-11-16T10:00:00+00:00"}}')).toBe("2026-11-16T10:00:00.000Z");
    expect(cacheExpiry('{"Credentials":{}}')).toBeUndefined();
    expect(cacheExpiry("not json")).toBeUndefined();
  });

  test("file cache: expiry and remove", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mk-cli-cache-"));
    const cache = createFileCliCache(dir, async () => CONFIG);
    const path = join(dir, cliCacheFile(parseIni(CONFIG), "prod-admin")!);
    expect(await cache.expiries(["prod-admin"])).toEqual(new Map());
    writeFileSync(path, JSON.stringify({ ProviderType: "sso", Credentials: { Expiration: "2026-11-16T10:00:00Z" } }));
    expect(await cache.expiries(["prod-admin", "dev-user"])).toEqual(new Map([["prod-admin", "2026-11-16T10:00:00.000Z"]]));
    expect(await cache.remove("prod-admin")).toBe(true);
    expect(existsSync(path)).toBe(false);
    expect(await cache.remove("prod-admin")).toBe(false);
    expect(await cache.remove("tooling")).toBe(false);
  });
});

describe("session tracker", () => {
  const NOW = Date.parse("2026-11-16T10:00:00Z");
  const at = (min: number) => new Date(NOW + min * 60_000).toISOString();
  const profile = (name: string, extra: Partial<ProfileSummary> = {}): ProfileSummary => ({
    name,
    kind: "sso",
    mfa: false,
    vault: false,
    canOpenConsole: true,
    sources: ["config"],
    ...extra,
  });

  function setup() {
    const cache = memoryCliCache();
    const forgotten: string[] = [];
    let vault = [{ profile: "dev-user", expiresAt: at(600) }];
    const tracker = createSessionTracker({
      cache,
      vaultSessions: () => vault,
      forgetVault: (p) => {
        forgotten.push(p);
        vault = vault.filter((s) => s.profile !== p);
      },
      now: () => NOW,
    });
    return { cache, tracker, forgotten };
  }

  test("CLI cache, then what the app saw; vault from the broker; expired and console-less profiles left out", async () => {
    const { cache, tracker } = setup();
    cache.set("sso-a", at(50));
    cache.set("sso-old", at(-5));
    tracker.observe("proc", at(30));
    tracker.observe("sso-a", at(5));
    tracker.observe("none", undefined);
    const list = await tracker.list([
      profile("sso-a"),
      profile("sso-old"),
      profile("proc", { kind: "credential-process" }),
      profile("dev-user", { kind: "iam-user", vault: true }),
      profile("keys", { kind: "iam-user", canOpenConsole: false }),
      profile("none"),
    ]);
    expect(list).toEqual([
      { profile: "proc", expiresAt: at(30) },
      { profile: "sso-a", expiresAt: at(50) },
      { profile: "dev-user", expiresAt: at(600) },
    ]);
  });

  test("stop removes the CLI's cache entry or forgets the vault session", async () => {
    const { cache, tracker, forgotten } = setup();
    cache.set("sso-a", at(50));
    tracker.observe("sso-a", at(50));
    await tracker.stop(profile("sso-a"));
    await tracker.stop(profile("dev-user", { kind: "iam-user", vault: true }));
    expect(cache.get("sso-a")).toBeUndefined();
    expect(forgotten).toEqual(["dev-user"]);
    expect(await tracker.list([profile("sso-a"), profile("dev-user", { vault: true })])).toEqual([]);
  });
});
