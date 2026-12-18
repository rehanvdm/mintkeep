import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseProfiles } from "./awsConfig/profiles";
import { planDuplicateProfile, planDeleteProfile, planImportKeys, planRenameProfile, planUpdateProfile, plainKeys, profileSettingLines } from "./profileEdits";

const F = join(import.meta.dir, "../../tests/fixtures");
const t = { configText: readFileSync(join(F, "aws-config"), "utf8"), credentialsText: readFileSync(join(F, "aws-credentials"), "utf8") };
const parsed = parseProfiles(t.configText, t.credentialsText);
const TOOL = "/home/u/.local/bin/mintkeep";
const after = (p: { config: string; credentials: string }) => parseProfiles(p.config, p.credentials).profiles;

describe("planImportKeys", () => {
  test("credentials-file keys move out; the config gets our credential_process and keeps the MFA device", () => {
    const plan = planImportKeys(t, parsed, { profile: "personal" }, TOOL);
    expect(plan.result).toEqual({ ok: true, name: "personal" });
    expect(plan.ok && plan.secret).toEqual({ accessKeyId: "AKIAFIXTUREFAKE00001", secretAccessKey: "fixture-fake-secret-not-real" });
    expect(plan.credentials).toBe("# Fixture shared credentials file. Values are obviously fake.\n\n[old-keys]\naws_access_key_id = AKIAFIXTUREFAKE00002\naws_secret_access_key = fixture-fake-secret-not-real\n");
    expect(plan.config).toContain(
      "[profile personal]\nregion = eu-central-1\nmfa_serial = arn:aws:iam::555555555555:mfa/jane\ncredential_process = /home/u/.local/bin/mintkeep credential-process --profile personal\n",
    );
    expect(after(plan).find((p) => p.name === "personal")).toMatchObject({ kind: "iam-user", vault: true, mfa: true, sources: ["config"] });
    expect(plainKeys({ configText: plan.config, credentialsText: plan.credentials }, "personal")).toBeUndefined();
    expect(after(plan).find((p) => p.name === "ci-deployer")).toMatchObject({ kind: "role", plainRole: true, sourceProfile: "personal" });
    expect(plan.config).toContain("role_arn = arn:aws:iam::222222222222:role/ci-deployer\nsource_profile = personal\n");
  });

  test("a credentials-only profile gets a config section", () => {
    const plan = planImportKeys(t, parsed, { profile: "old-keys" }, TOOL);
    expect(plan.config).toEndWith("\n[profile old-keys]\ncredential_process = /home/u/.local/bin/mintkeep credential-process --profile old-keys\n");
    expect(plan.credentials).not.toContain("old-keys");
  });

  test("keys in the config file itself, temporary keys, and wrong profiles", () => {
    const c = { configText: "[profile cfg]\naws_access_key_id = AKIAFIXTUREFAKE00009\naws_secret_access_key = fixture-fake-secret-value\nregion = eu-west-1\n", credentialsText: "" };
    const plan = planImportKeys(c, parseProfiles(c.configText, ""), { profile: "cfg" }, TOOL);
    expect(plan.config).toBe("[profile cfg]\nregion = eu-west-1\ncredential_process = /home/u/.local/bin/mintkeep credential-process --profile cfg\n");

    const tmp = { configText: "", credentialsText: "[tmp]\naws_access_key_id = AKIAFIXTUREFAKE00009\naws_secret_access_key = fixture-fake-secret-value\naws_session_token = fixture\n" };
    expect(planImportKeys(tmp, parseProfiles("", tmp.credentialsText), { profile: "tmp" }, TOOL).result).toMatchObject({ code: "invalid", message: expect.stringContaining("temporary") });
    expect(planImportKeys(t, parsed, { profile: "dev-user" }, TOOL).result).toMatchObject({ code: "invalid" });
    expect(planImportKeys(t, parsed, { profile: "nope" }, TOOL).result).toMatchObject({ code: "not_found" });
  });
});

describe("planDeleteProfile", () => {
  test("removes the profile from both files", () => {
    const plan = planDeleteProfile(t, parsed, "old-keys");
    expect(plan.result).toEqual({ ok: true });
    expect(plan.config).toBe(t.configText);
    expect(plan.credentials).not.toContain("old-keys");
    expect(planDeleteProfile(t, parsed, "legacy-sso").config).not.toContain("Legacy SSO profile");
  });

  test("refused while roles use it", () => {
    expect(planDeleteProfile(t, parsed, "personal").result).toEqual({
      ok: false,
      code: "in_use",
      message: 'ci-deployer, gov-audit use "personal" as source profile. Delete or change them first.',
    });
    expect(planDeleteProfile(t, parsed, "dev-admin").result).toEqual({ ok: true });
  });
});

describe("agents' companion profiles follow their profile", () => {
  const companion = `[profile personal.agent]\ncredential_process = ${TOOL} credential-process --profile personal --scoped\n`;
  const withIt = { ...t, configText: `[profile solo]\nregion = eu-west-1\n\n[profile solo.agent]\ncredential_process = ${TOOL} credential-process --profile solo --scoped\n` };
  const p2 = parseProfiles(withIt.configText, "");

  test("rename moves and repoints it; delete removes it", () => {
    const renamed = planRenameProfile({ ...withIt, credentialsText: "" }, p2, "solo", "duo");
    expect(renamed.config).toContain(`[profile duo.agent]\ncredential_process = ${TOOL} credential-process --profile duo --scoped\nregion = eu-west-1\n`);
    expect(renamed.config).not.toContain("solo");
    expect(planDeleteProfile({ ...withIt, credentialsText: "" }, p2, "solo").config).not.toContain("solo");
  });

  test("a profile of that name that isn't ours stays", () => {
    const theirs = { ...t, configText: `${t.configText}\n[profile old-keys.agent]\nregion = eu-west-1\n` };
    expect(planDeleteProfile(theirs, parseProfiles(theirs.configText, theirs.credentialsText), "old-keys").config).toContain("[profile old-keys.agent]");
    expect(parseProfiles(companion, "").hidden).toEqual({ "personal.agent": { kind: "companion", source: "personal" } });
  });
});

describe("planRenameProfile", () => {
  test("vault profile: header, its credential_process and the roles that use it all follow", () => {
    const plan = planRenameProfile(t, parsed, "dev-user", "jane");
    expect(plan.result).toEqual({ ok: true, name: "jane" });
    expect(plan.config).toContain("[profile jane]\ncredential_process = mintkeep credential-process --profile jane\n");
    expect(plan.config).toContain("[profile dev-admin]\nrole_arn = arn:aws:iam::777777777777:role/Admin\nsource_profile = jane\n");
    expect(plan.config).not.toContain("dev-user");
    expect(after(plan).find((p) => p.name === "jane")).toMatchObject({ vault: true });
  });

  test("a profile in both files is renamed in both", () => {
    const plan = planRenameProfile(t, parsed, "personal", "jane");
    expect(plan.credentials).toContain("[jane]\naws_access_key_id");
    expect(plan.config).toContain("[profile jane]\nregion = eu-central-1");
    expect(plan.config.match(/source_profile = jane/g)).toHaveLength(2);
  });

  test("bad, same or taken names", () => {
    expect(planRenameProfile(t, parsed, "personal", "has space").result).toMatchObject({ code: "invalid" });
    expect(planRenameProfile(t, parsed, "personal", "personal").result).toMatchObject({ code: "invalid" });
    expect(planRenameProfile(t, parsed, "personal", "old-keys").result).toMatchObject({ code: "exists" });
    expect(planRenameProfile(t, parsed, "nope", "x").result).toMatchObject({ code: "not_found" });
  });

  test("an export's name (hidden from the list) is refused with whose export it is", () => {
    const withExport = { ...t, configText: `${t.configText}\n[profile prod]\nmintkeep_exported_from = prod-admin\nregion = eu-west-1\n` };
    const p2 = parseProfiles(withExport.configText, withExport.credentialsText);
    const r = planRenameProfile(withExport, p2, "prod-admin", "prod").result;
    expect(r).toMatchObject({ ok: false, code: "exists" });
    expect(!r.ok && r.message).toContain("prod is where prod-admin's temporary credentials are exported");
  });

  test("the old CloudGlance app's export of the profile gives way: its sections go in both files; another profile is refused", () => {
    const old = "[profile prod]\ncloudglance_exported_profile = true\ncloudglance_exported_profile_source = prod-admin\nregion = eu-west-1\n";
    const withOld = {
      configText: `${t.configText}\n${old}`,
      credentialsText: `${t.credentialsText}\n[prod]\naws_access_key_id = ASIAFIXTUREFAKE00009\naws_secret_access_key = fixture-fake\naws_session_token = fixture-fake\n`,
    };
    const p2 = parseProfiles(withOld.configText, withOld.credentialsText);
    expect(p2.hidden.prod).toEqual({ kind: "old-export", source: "prod-admin" });
    const plan = planRenameProfile(withOld, p2, "prod-admin", "prod");
    expect(plan.result).toEqual({ ok: true, name: "prod" });
    expect(plan.config).not.toContain("cloudglance_exported_profile");
    expect(plan.credentials).toBe(t.credentialsText);
    expect(after(plan).find((p) => p.name === "prod")).toMatchObject({ kind: "sso", sources: ["config"] });
    const r = planRenameProfile(withOld, p2, "prod-readonly", "prod").result;
    expect(!r.ok && r.message).toBe("prod holds temporary credentials the old CloudGlance app exported from prod-admin. Remove [profile prod] from your AWS files first.");
  });
});

describe("planDuplicateProfile", () => {
  test("a new section with the source's settings, nested blocks too, and the changes applied; the source stays", () => {
    const plan = planDuplicateProfile(t, parsed, { from: "ci-deployer", name: "ci-prod", set: { role_arn: "arn:aws:iam::999999999999:role/ci-deployer" } });
    expect(plan.result).toEqual({ ok: true, name: "ci-prod" });
    expect(plan.config).toEndWith(
      "\n[profile ci-prod]\nrole_arn = arn:aws:iam::999999999999:role/ci-deployer\nsource_profile = personal\nregion = us-east-1\ns3 =\n  max_concurrent_requests = 20\n",
    );
    expect(plan.config.startsWith(t.configText.trimEnd())).toBe(true);
    expect(plan.credentials).toBe(t.credentialsText);
    expect(after(plan).find((p) => p.name === "ci-prod")).toMatchObject({ kind: "role", accountId: "999999999999", sourceProfile: "personal" });
  });

  test("a vault IAM user's copy runs credential_process for itself; the caller copies the keys", () => {
    const plan = planDuplicateProfile(t, parsed, { from: "dev-user", name: "dev-user-copy", set: {} });
    expect(plan.ok && plan.profile).toMatchObject({ name: "dev-user", vault: true });
    expect(plan.config).toEndWith("[profile dev-user-copy]\ncredential_process = mintkeep credential-process --profile dev-user-copy\nmfa_serial = arn:aws:iam::777777777777:mfa/user-00003\nregion = eu-west-1\n");
  });

  test("refused: plain-text keys, taken or bad names, unknown profiles, invalid changes", () => {
    expect(planDuplicateProfile(t, parsed, { from: "personal", name: "p2", set: {} }).result).toMatchObject({ code: "invalid", message: expect.stringContaining("into the vault first") });
    expect(planDuplicateProfile(t, parsed, { from: "ci-deployer", name: "personal", set: {} }).result).toMatchObject({ code: "exists" });
    expect(planDuplicateProfile(t, parsed, { from: "ci-deployer", name: "has space", set: {} }).result).toMatchObject({ code: "invalid" });
    expect(planDuplicateProfile(t, parsed, { from: "nope", name: "x", set: {} }).result).toMatchObject({ code: "not_found" });
    const bad = planDuplicateProfile(t, parsed, { from: "ci-deployer", name: "ci-2", set: { role_arn: "not-an-arn" } });
    expect(bad.result).toMatchObject({ code: "invalid" });
    expect(bad.config).toBe(t.configText);
  });
});

describe("planUpdateProfile", () => {
  const update = (profile: string, set: Record<string, string | null>, name?: string) => planUpdateProfile(t, parsed, { profile, set, name });

  test("SSO: only the changed lines are rewritten; comments and other profiles stay", () => {
    const plan = update("prod-admin", { sso_role_name: "PowerUserAccess", region: "eu-west-1", sso_account_id: "111111111111" });
    expect(plan.result).toEqual({ ok: true, name: "prod-admin", stoppedSession: false });
    expect(plan.ok && plan.credentialsChanged).toBe(true);
    expect(plan.config).toBe(t.configText.replace("sso_role_name = AdministratorAccess", "sso_role_name = PowerUserAccess"));
    expect(plan.credentials).toBe(t.credentialsText);
  });

  test("only the region: credentials stay valid; nothing at all changes nothing", () => {
    const plan = update("ci-deployer", { region: "eu-west-2" });
    expect(plan.ok && plan.credentialsChanged).toBe(false);
    expect(plan.config).toContain("[profile ci-deployer]\nrole_arn = arn:aws:iam::222222222222:role/ci-deployer\nsource_profile = personal\nregion = eu-west-2\ns3 =\n  max_concurrent_requests = 20\n");
    expect(update("ci-deployer", { region: "us-east-1" }).config).toBe(t.configText);
  });

  test("role on a vault profile: in the vault (mintkeep_* keys + our credential_process); a source outside the vault takes it out", () => {
    const vaultT = { ...t, configText: t.configText.replace("credential_process = mintkeep credential-process --profile dev-user", `credential_process = ${TOOL} credential-process --profile dev-user`) };
    const vaultParsed = parseProfiles(vaultT.configText, t.credentialsText);
    const plan = planUpdateProfile(vaultT, vaultParsed, { profile: "dev-admin", set: { duration_seconds: "43200" } });
    expect(plan.ok && plan.credentialsChanged).toBe(true);
    expect(plan.config).toContain(
      `[profile dev-admin]\nregion = eu-west-1\nduration_seconds = 43200\nmintkeep_role_arn = arn:aws:iam::777777777777:role/Admin\nmintkeep_source_profile = dev-user\ncredential_process = ${TOOL} credential-process --profile dev-admin\n`,
    );
    const next = parseProfiles(plan.config, plan.credentials);
    expect(next.profiles.find((p) => p.name === "dev-admin")).toMatchObject({ kind: "role", appRole: true, vault: false, sourceProfile: "dev-user", accountId: "777777777777", roleName: "Admin" });
    expect(next.appRoles["dev-admin"]).toEqual({ roleArn: "arn:aws:iam::777777777777:role/Admin", sourceProfile: "dev-user", durationSeconds: 43200 });

    const nextT = { configText: plan.config, credentialsText: plan.credentials };
    const region = planUpdateProfile(nextT, next, { profile: "dev-admin", set: { region: "eu-west-2" } });
    expect(region.ok && region.credentialsChanged).toBe(false);
    expect(parseProfiles(region.config, "").appRoles["dev-admin"]).toBeDefined();
    expect(planRenameProfile(nextT, next, "dev-user", "jane").config).toContain("mintkeep_source_profile = jane\n");

    // 1 hour stays in the vault; a source with plain-text keys takes it out: the AWS CLI assumes it again.
    expect(planUpdateProfile(nextT, next, { profile: "dev-admin", set: { duration_seconds: "3600" } }).config).toContain("mintkeep_role_arn");
    const back = planUpdateProfile(nextT, next, { profile: "dev-admin", set: { source_profile: "personal" } });
    expect(back.ok && back.credentialsChanged).toBe(true);
    expect(back.config).toContain("[profile dev-admin]\nregion = eu-west-1\nduration_seconds = 43200\nsource_profile = personal\nrole_arn = arn:aws:iam::777777777777:role/Admin\n");
    expect(back.config).not.toContain("credential-process --profile dev-admin");
    expect(parseProfiles(back.config, "").profiles.find((p) => p.name === "dev-admin")?.appRole).toBeUndefined();
  });

  test("a plain role on a vault profile moves to the vault on a save without changes", () => {
    const plan = planUpdateProfile(t, parsed, { profile: "dev-admin", set: {} });
    expect(plan.config).toContain("mintkeep_role_arn = arn:aws:iam::777777777777:role/Admin\nmintkeep_source_profile = dev-user\n");
  });

  test("over 1 hour on an SSO source is refused: AWS chains it", () => {
    const sso = { ...t, configText: t.configText.replace("source_profile = personal\nregion = us-east-1", "source_profile = prod-admin\nregion = us-east-1") };
    const plan = planUpdateProfile(sso, parseProfiles(sso.configText, t.credentialsText), { profile: "ci-deployer", set: { duration_seconds: "7200" } });
    expect(plan.result).toMatchObject({ ok: false, code: "invalid", message: expect.stringContaining("at most 1 hour") });
    // A plain-keys source (personal) isn't chained: 12 hours stays plain AWS config.
    expect(update("ci-deployer", { duration_seconds: "43200" }).config).toContain("role_arn = arn:aws:iam::222222222222:role/ci-deployer\n");
  });

  test("role: a switch-role link is saved as the ARN; advanced keys are added and cleared", () => {
    const link = "https://signin.aws.amazon.com/switchrole?roleName=Deployer&account=222222222222";
    const plan = update("ci-deployer", { role_arn: link, duration_seconds: "3600", external_id: "acme-ci" });
    expect(plan.config).toContain("role_arn = arn:aws:iam::222222222222:role/Deployer\n");
    expect(plan.config).toContain("  max_concurrent_requests = 20\nduration_seconds = 3600\nexternal_id = acme-ci\n");
    const t2 = { configText: plan.config, credentialsText: t.credentialsText };
    const cleared = planUpdateProfile(t2, parseProfiles(t2.configText, t2.credentialsText), { profile: "ci-deployer", set: { external_id: null, duration_seconds: "" } });
    expect(cleared.config).not.toContain("external_id");
    expect(cleared.config).not.toContain("duration_seconds");
  });

  test("refused: required keys removed, loops, wrong keys for the type, bad values, legacy profiles", () => {
    expect(update("prod-admin", { sso_role_name: null }).result).toMatchObject({ code: "invalid", message: "Role: required." });
    expect(update("dev-user", { region: "Ireland" }).result).toMatchObject({ code: "invalid" });
    expect(update("ci-deployer", { source_profile: "ci-deployer" }).result).toMatchObject({ code: "invalid" });
    expect(update("ci-deployer", { source_profile: "nope" }).result).toMatchObject({ code: "invalid" });
    expect(update("prod-admin", { role_arn: "arn:aws:iam::111111111111:role/X" }).result).toMatchObject({ code: "invalid", message: "Role ARN can't be changed for this profile." });
    expect(update("prod-admin", { sso_start_url: "https://x.awsapps.com/start" }).result).toMatchObject({ code: "invalid" });
    expect(update("legacy-sso", { sso_session: "acme" }).result).toMatchObject({ code: "invalid" });
    expect(update("gov-audit", { region: "eu-west-1" }).result).toMatchObject({ code: "invalid", message: expect.stringContaining("GovCloud") });
    expect(update("nope", {}).result).toMatchObject({ code: "not_found" });
    const failed = update("ci-deployer", { source_profile: "ci-deployer" });
    expect(failed.config).toBe(t.configText);
  });

  test("a hand-written value that isn't touched doesn't block other changes", () => {
    const configText = t.configText.replace("[profile tooling]\ncredential_process", "[profile tooling]\nregion = moon-1\ncredential_process");
    const t2 = { configText, credentialsText: t.credentialsText };
    const p2 = parseProfiles(configText, t.credentialsText);
    expect(planUpdateProfile(t2, p2, { profile: "tooling", set: {}, name: "tools" }).result).toMatchObject({ ok: true, name: "tools" });
  });

  test("legacy SSO profiles edit their start URL; a credentials-only profile gets a config section for its region", () => {
    expect(update("legacy-sso", { sso_start_url: "legacy.awsapps.com/start/" }).config).toContain("sso_start_url = https://legacy.awsapps.com/start\n");
    const plan = update("old-keys", { region: "eu-west-1" });
    expect(plan.config).toEndWith("[profile old-keys]\nregion = eu-west-1\n");
  });

  test("settings and a new name in one go: roles that use it follow", () => {
    const plan = update("personal", { mfa_serial: "arn:aws:iam::555555555555:mfa/jane-2" }, "jane");
    expect(plan.result).toEqual({ ok: true, name: "jane", stoppedSession: false });
    expect(plan.config).toContain("[profile jane]\nregion = eu-central-1\nmfa_serial = arn:aws:iam::555555555555:mfa/jane-2\n");
    expect(plan.config.match(/source_profile = jane/g)).toHaveLength(2);
    expect(plan.credentials).toContain("[jane]");
    expect(update("personal", {}, "old-keys").result).toMatchObject({ code: "exists" });
  });
});

describe("profileSettingLines", () => {
  test("both files' lines; secret values left out; nested settings flattened", () => {
    expect(profileSettingLines(t, "personal")).toEqual([
      { file: "config", section: "profile personal", key: "region", value: "eu-central-1" },
      { file: "config", section: "profile personal", key: "mfa_serial", value: "arn:aws:iam::555555555555:mfa/jane" },
      { file: "credentials", section: "personal", key: "aws_access_key_id", secret: true },
      { file: "credentials", section: "personal", key: "aws_secret_access_key", secret: true },
    ]);
    expect(profileSettingLines(t, "ci-deployer")).toContainEqual({ file: "config", section: "profile ci-deployer", key: "s3.max_concurrent_requests", value: "20" });
    expect(profileSettingLines(t, "prod-admin")?.filter((l) => l.section === "sso-session acme")).toEqual([
      { file: "config", section: "sso-session acme", key: "sso_start_url", value: "https://acme.awsapps.com/start" },
      { file: "config", section: "sso-session acme", key: "sso_region", value: "eu-west-1" },
      { file: "config", section: "sso-session acme", key: "sso_registration_scopes", value: "sso:account:access" },
    ]);
    expect(profileSettingLines(t, "nope")).toBeUndefined();
    expect(JSON.stringify(profileSettingLines(t, "old-keys"))).not.toMatch(/AKIA|secret-value/);
  });
});
