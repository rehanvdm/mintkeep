import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import {
  awsFileProblem,
  awsPathsEnv,
  credentialProcessCommand,
  expandHome,
  isInside,
  loadProfiles,
  parseIni,
  parseProfiles,
  parseRoleArn,
  resolveAwsPaths,
  sectionValues,
  tildeHome,
  vaultProfileOf,
} from ".";

const FIXTURES = join(import.meta.dir, "../../../tests/fixtures");
const fixturePaths = {
  configFile: join(FIXTURES, "aws-config"),
  credentialsFile: join(FIXTURES, "aws-credentials"),
};

describe("parseIni", () => {
  test("sections, comments, both delimiters, lower-cased keys", () => {
    const doc = parseIni("# top\n[a]\nKey = 1\n; note\nother: x=y\n\n[ b ]\nurl = https://x:1/y\n");
    expect(doc.sections.map((s) => s.name)).toEqual(["a", "b"]);
    expect(sectionValues(doc.sections[0]!)).toEqual({ key: "1", other: "x=y" });
    expect(sectionValues(doc.sections[1]!)).toEqual({ url: "https://x:1/y" });
    expect(doc.issues).toEqual([]);
  });

  test("no inline comments (botocore keeps them in the value)", () => {
    const doc = parseIni("[a]\nregion = eu-west-1 # ireland\n");
    expect(sectionValues(doc.sections[0]!).region).toBe("eu-west-1 # ireland");
  });

  test("nested blocks and continuation lines", () => {
    const doc = parseIni("[p]\ns3 =\n  max_concurrent_requests = 20\n  addressing_style = path\nnote = one\n  two\n");
    const [s3, note] = doc.sections[0]!.entries;
    expect(s3!.children).toEqual({ max_concurrent_requests: "20", addressing_style: "path" });
    expect(note!.value).toBe("one\ntwo");
    expect(sectionValues(doc.sections[0]!)).toEqual({ note: "one\ntwo" });
  });

  test("keeps raw lines and line numbers, handles CRLF and BOM", () => {
    const text = "\uFEFF[a]\r\n# c\r\nx = 1\r\n";
    const doc = parseIni(text);
    expect(doc.lines).toEqual(["[a]", "# c", "x = 1", ""]);
    expect(doc.sections[0]!.line).toBe(0);
    expect(doc.sections[0]!.entries[0]!.line).toBe(2);
  });

  test("reports junk and settings outside sections", () => {
    const doc = parseIni("x = 1\n[a]\nnot a setting\n");
    expect(doc.issues.map((i) => i.line)).toEqual([0, 2]);
    expect(doc.sections[0]!.entries).toEqual([]);
  });
});

describe("parseRoleArn", () => {
  test("plain, with path, other partitions, invalid", () => {
    expect(parseRoleArn("arn:aws:iam::123456789012:role/Admin")).toEqual({
      partition: "aws",
      accountId: "123456789012",
      roleName: "Admin",
    });
    expect(parseRoleArn("arn:aws-us-gov:iam::123456789012:role/team/sub/Dev")?.roleName).toBe("Dev");
    expect(parseRoleArn("arn:aws:iam::123:role/x")).toBeUndefined();
    expect(parseRoleArn("nope")).toBeUndefined();
  });
});

describe("parseProfiles on the fixture files", () => {
  test("finds every profile from both files, sorted, with kinds", async () => {
    const { profiles, ssoSessions, warnings } = await loadProfiles(fixturePaths);
    expect(warnings).toEqual([]);
    expect(ssoSessions).toEqual([
      { name: "acme", startUrl: "https://acme.awsapps.com/start", region: "eu-west-1" },
    ]);
    expect(profiles.map((p) => [p.name, p.kind])).toEqual([
      ["ci-deployer", "role"],
      ["default", "other"],
      ["dev-admin", "role"],
      ["dev-user", "iam-user"],
      ["expired-sso", "sso"],
      ["gov-audit", "role"],
      ["legacy-sso", "sso"],
      ["old-keys", "iam-user"],
      ["personal", "iam-user"],
      ["prod-admin", "sso"],
      ["prod-readonly", "sso"],
      ["staging-dev", "sso"],
      ["tooling", "credential-process"],
    ]);
  });

  test("SSO profile details come from the sso-session", async () => {
    const { profiles } = await loadProfiles(fixturePaths);
    expect(profiles.find((p) => p.name === "prod-admin")).toEqual({
      name: "prod-admin",
      kind: "sso",
      accountId: "111111111111",
      partition: "aws",
      roleName: "AdministratorAccess",
      region: "eu-west-1",
      ssoSession: "acme",
      ssoStartUrl: "https://acme.awsapps.com/start",
      ssoRegion: "eu-west-1",
      sourceProfile: undefined,
      mfa: false,
      mfaSerial: undefined,
      vault: false,
      canOpenConsole: true,
      sources: ["config"],
    });
    expect(profiles.find((p) => p.name === "legacy-sso")).toMatchObject({ ssoStartUrl: "https://legacy.awsapps.com/start", ssoRegion: "us-west-2" });
  });

  test("role, IAM user and process profiles", async () => {
    const { profiles } = await loadProfiles(fixturePaths);
    const byName = Object.fromEntries(profiles.map((p) => [p.name, p]));
    expect(byName["ci-deployer"]).toMatchObject({
      accountId: "222222222222",
      roleName: "ci-deployer",
      sourceProfile: "personal",
      canOpenConsole: true,
    });
    expect(byName["gov-audit"]).toMatchObject({ partition: "aws-us-gov", accountId: "444444444444" });
    expect(byName["personal"]).toMatchObject({
      kind: "iam-user",
      accountId: "555555555555",
      mfa: true,
      vault: false,
      canOpenConsole: false,
      sources: ["config", "credentials"],
    });
    expect(byName["dev-user"]).toMatchObject({
      kind: "iam-user",
      vault: true,
      accountId: "777777777777",
      partition: "aws",
      mfaSerial: "arn:aws:iam::777777777777:mfa/user-00003",
      canOpenConsole: true,
    });
    expect(byName["old-keys"]).toMatchObject({ sources: ["credentials"], region: undefined });
    expect(byName["tooling"]).toMatchObject({ kind: "credential-process", canOpenConsole: true });
  });

  test("vault profiles: our credential_process for the same profile name", () => {
    const parse = (cmd: string) => parseProfiles(`[profile a]\ncredential_process = ${cmd}\n`, "").profiles[0]!;
    expect(parse("mintkeep credential-process --profile a")).toMatchObject({ kind: "iam-user", vault: true });
    expect(parse('"/Users/x y/.local/bin/mintkeep" credential-process --profile a')).toMatchObject({ vault: true });
    expect(parse("C:\\Users\\x\\mintkeep.cmd credential-process --profile a")).toMatchObject({ vault: true });
    expect(parse("mintkeep credential-process --profile b")).toMatchObject({ kind: "credential-process", vault: false });
    expect(parse("/usr/bin/notmintkeep credential-process --profile a")).toMatchObject({ vault: false });
    expect(parse("mintkeep credential-process --profile a --extra")).toMatchObject({ vault: false });
  });

  test("credentialProcessCommand quotes only when needed and round-trips", () => {
    expect(credentialProcessCommand("/home/u/.local/bin/mintkeep", "dev")).toBe("/home/u/.local/bin/mintkeep credential-process --profile dev");
    const spaced = credentialProcessCommand("/Users/x y/bin/mintkeep", "dev");
    expect(spaced).toBe('"/Users/x y/bin/mintkeep" credential-process --profile dev');
    expect(vaultProfileOf(spaced)).toBe("dev");
  });

  test("summaries never carry secret values", async () => {
    const { profiles } = await loadProfiles(fixturePaths);
    const json = JSON.stringify(profiles);
    expect(json).not.toContain("AKIA");
    expect(json).not.toContain("fixture-fake-secret");
  });

  test("[profile default] and [default] both mean default; duplicates warn", () => {
    const { profiles, warnings } = parseProfiles("[default]\nregion = a\n[profile default]\noutput = json\n", "");
    expect(profiles).toHaveLength(1);
    expect(profiles[0]).toMatchObject({ name: "default", region: "a" });
    expect(warnings[0]).toContain("more than once");
  });

  test("empty files give no profiles", () => {
    expect(parseProfiles("", "").profiles).toEqual([]);
  });
});

describe("tildeHome", () => {
  test("shortens paths in the home folder only", () => {
    expect(tildeHome("/home/me/aws-test/config", "/home/me", "/")).toBe("~/aws-test/config");
    expect(tildeHome("/home/me", "/home/me", "/")).toBe("~");
    expect(tildeHome("/home/meet/config", "/home/me", "/")).toBe("/home/meet/config");
    expect(tildeHome("/opt/homebrew/bin/aws", "/home/me", "/")).toBe("/opt/homebrew/bin/aws");
    expect(tildeHome("C:\\Users\\me\\aws\\config", "C:\\Users\\me", "\\")).toBe("~\\aws\\config");
    // expandHome joins with this OS's separator.
    if (!(process.platform === "win32")) expect(expandHome(tildeHome("/home/me/x/y", "/home/me", "/"), "/home/me")).toBe("/home/me/x/y");
  });
});

describe("resolveAwsPaths / loadProfiles", () => {
  test("env vars win, with ~ expanded", () => {
    expect(resolveAwsPaths({ AWS_CONFIG_FILE: "~/c", AWS_SHARED_CREDENTIALS_FILE: "/x/creds" }, "/home/u")).toEqual({
      configFile: join("/home/u", "c"),
      credentialsFile: "/x/creds",
    });
  });

  test("defaults to the folder in home", () => {
    const p = resolveAwsPaths({}, "/home/u");
    expect(p.configFile).toBe(join("/home/u", ".aws", "config"));
    expect(p.credentialsFile).toBe(join("/home/u", ".aws", "credentials"));
  });

  test("files chosen in Settings win over the env vars, one by one", () => {
    const env = { AWS_CONFIG_FILE: "/env/config", AWS_SHARED_CREDENTIALS_FILE: "/env/creds" };
    expect(resolveAwsPaths(env, "/home/u", { configFile: "~/test/config", credentialsFile: null })).toEqual({
      configFile: join("/home/u", "test", "config"),
      credentialsFile: "/env/creds",
    });
    expect(resolveAwsPaths({}, "/home/u", { credentialsFile: "/t/creds" }).configFile).toBe(join("/home/u", ".aws", "config"));
    expect(awsPathsEnv({ configFile: "/a", credentialsFile: "/b" })).toEqual({ AWS_CONFIG_FILE: "/a", AWS_SHARED_CREDENTIALS_FILE: "/b" });
  });

  test("awsFileProblem: full path to a file (or a new one in an existing folder), inside the fixture dir", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mk-"));
    await writeFile(join(dir, "config"), "");
    expect(await awsFileProblem(join(dir, "config"), "/home/u")).toBeUndefined();
    expect(await awsFileProblem(join(dir, "new-file"), "/home/u")).toBeUndefined();
    expect(await awsFileProblem("~/x", dir)).toBeUndefined();
    expect(await awsFileProblem("relative/config", "/home/u")).toMatch(/full path/);
    expect(await awsFileProblem(dir, "/home/u")).toMatch(/folder/);
    expect(await awsFileProblem(join(dir, "nope", "config"), "/home/u")).toMatch(/doesn't exist/);
    expect(await awsFileProblem(join(dir, "config", "x"), "/home/u")).toMatch(/doesn't exist/);
    expect(await awsFileProblem("/elsewhere/config", "/home/u", dir)).toMatch(/Fixture mode/);
    expect(await awsFileProblem(join(dir, "config"), "/home/u", dir)).toBeUndefined();
    expect(isInside(join(dir, "..", "x"), dir)).toBe(false);
  });

  test("missing files are fine (empty state), not warnings", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mk-"));
    const r = await loadProfiles({ configFile: join(dir, "nope"), credentialsFile: join(dir, "nope2") });
    expect(r).toEqual({ profiles: [], ssoSessions: [], warnings: [], hidden: {}, appRoles: {} });
  });

  test("plainRole: a role on an IAM user (vault or plain keys) that the AWS CLI still assumes, any session length", () => {
    const vault = "credential_process = mintkeep credential-process --profile";
    const r = parseProfiles(
      `[profile v]\n${vault} v\n[profile k]\nregion = x\n` +
        `[profile long]\nrole_arn = arn:aws:iam::123456789012:role/A\nsource_profile = v\nduration_seconds = 43200\n` +
        `[profile hour]\nrole_arn = arn:aws:iam::123456789012:role/A\nsource_profile = v\n` +
        `[profile keys]\nrole_arn = arn:aws:iam::123456789012:role/A\nsource_profile = k\nduration_seconds = 43200\n` +
        `[profile app]\nmintkeep_role_arn = arn:aws:iam::123456789012:role/A\nmintkeep_source_profile = v\nduration_seconds = 43200\n${vault} app\n` +
        `[profile chain]\nrole_arn = arn:aws:iam::123456789012:role/B\nsource_profile = long\n`,
      "[k]\naws_access_key_id = AKIAEXAMPLEEXAMPLE00\n",
    );
    const plain = Object.fromEntries(r.profiles.map((p) => [p.name, p.plainRole]));
    expect(plain).toEqual({ v: undefined, k: undefined, long: true, hour: true, keys: true, app: undefined, chain: undefined });
  });

  test("parse issues surface as warnings with 1-based line numbers", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mk-"));
    const configFile = join(dir, "config");
    await writeFile(configFile, "[profile a]\nregion = x\ngarbage\n");
    const r = await loadProfiles({ configFile, credentialsFile: join(dir, "none") });
    expect(r.profiles.map((p) => p.name)).toEqual(["a"]);
    expect(r.warnings).toEqual(['AWS config line 3: Can\'t read this line']);
  });
});
