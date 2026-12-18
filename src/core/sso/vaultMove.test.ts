import { describe, expect, test } from "bun:test";
import { parseProfiles } from "../awsConfig/profiles";
import { planRenameProfile, planUpdateProfile } from "../profileEdits";
import { planCreateProfiles, planSaveSession } from "./configEdits";
import { planMoveSsoOut, planMoveSsoSession, planSsoWriteCache, ssoMoveTargets } from "./vaultMove";

const TOOL = "/Users/you/.local/bin/mintkeep";
const CONFIG = `[sso-session acme]
sso_start_url = https://acme.awsapps.com/start
sso_region = eu-west-1
sso_registration_scopes = sso:account:access

[profile prod-admin]
sso_session = acme
sso_account_id = 111111111111
sso_role_name = AdministratorAccess
region = eu-west-1

[profile deploy]
role_arn = arn:aws:iam::222222222222:role/deploy
source_profile = prod-admin
duration_seconds = 3600

[profile deploy-sub]
role_arn = arn:aws:iam::333333333333:role/sub
source_profile = deploy

[sso-session other]
sso_start_url = https://other.awsapps.com/start
sso_region = us-east-1

[profile other-dev]
sso_session = other
sso_account_id = 444444444444
sso_role_name = Dev
`;

const move = (text = CONFIG) => planMoveSsoSession(text, parseProfiles(text, ""), "acme", TOOL);

describe("Move an SSO session to the vault", () => {
  test("the session is marked, its profiles run our command with mintkeep_sso_* keys, the roles on them follow", () => {
    expect(ssoMoveTargets(parseProfiles(CONFIG, "").profiles, "acme")).toEqual({ profiles: ["prod-admin"], roles: ["deploy", "deploy-sub"] });
    const { text, result } = move();
    expect(result).toEqual({ ok: true, profiles: ["prod-admin"], roles: ["deploy", "deploy-sub"] });
    expect(text).toContain("sso_registration_scopes = sso:account:access\nmintkeep_in_vault = true\n");
    expect(text).toContain(
      `[profile prod-admin]\nmintkeep_sso_session = acme\nmintkeep_sso_account_id = 111111111111\nmintkeep_sso_role_name = AdministratorAccess\nregion = eu-west-1\ncredential_process = ${TOOL} credential-process --profile prod-admin\n`,
    );
    expect(text).toContain(`[profile deploy]\nmintkeep_role_arn = arn:aws:iam::222222222222:role/deploy\nmintkeep_source_profile = prod-admin\nduration_seconds = 3600\ncredential_process = ${TOOL} credential-process --profile deploy\n`);
    expect(text).toContain("[profile other-dev]\nsso_session = other\n");

    const parsed = parseProfiles(text, "");
    expect(parsed.ssoSessions.find((s) => s.name === "acme")).toMatchObject({ vault: true });
    expect(parsed.profiles.find((p) => p.name === "prod-admin")).toMatchObject({
      kind: "sso",
      vault: true,
      ssoSession: "acme",
      accountId: "111111111111",
      roleName: "AdministratorAccess",
      ssoStartUrl: "https://acme.awsapps.com/start",
      canOpenConsole: true,
    });
    expect(parsed.profiles.find((p) => p.name === "deploy")).toMatchObject({ kind: "role", appRole: true, sourceProfile: "prod-admin" });
    expect(parsed.appRoles["deploy-sub"]).toEqual({ roleArn: "arn:aws:iam::333333333333:role/sub", sourceProfile: "deploy" });
  });

  test("again: only profiles added since move; a plain role on it is flagged until then", () => {
    const moved = move().text;
    const added = moved + "\n[profile prod-ro]\nsso_session = acme\nsso_account_id = 111111111111\nsso_role_name = ReadOnly\n\n[profile late]\nrole_arn = arn:aws:iam::1:role/x\nsource_profile = prod-admin\n";
    const parsed = parseProfiles(added, "");
    expect(parsed.profiles.find((p) => p.name === "prod-ro")).toMatchObject({ kind: "sso", vault: false });
    expect(parsed.profiles.find((p) => p.name === "late")).toMatchObject({ plainRole: true });
    expect(move(added).result).toEqual({ ok: true, profiles: ["prod-ro"], roles: ["late"] });
    expect(move(move(added).text).result).toEqual({ ok: true, profiles: [], roles: [] });
  });

  test("a role added on a role that already moved is flagged and moves too", () => {
    const added = move().text + "\n[profile deploy-new]\nrole_arn = arn:aws:iam::1:role/new\nsource_profile = deploy\n";
    expect(parseProfiles(added, "").profiles.find((p) => p.name === "deploy-new")).toMatchObject({ plainRole: true });
    expect(move(added).result).toEqual({ ok: true, profiles: [], roles: ["deploy-new"] });
  });

  test("Stop using the vault gives back the config as it was", () => {
    const moved = move().text;
    const back = planMoveSsoOut(moved, parseProfiles(moved, ""), "acme");
    expect(back.result).toEqual({ ok: true, profiles: ["prod-admin"], roles: ["deploy", "deploy-sub"] });
    expect(back.text).toBe(CONFIG);
    expect(planMoveSsoOut(CONFIG, parseProfiles(CONFIG, ""), "acme").result).toMatchObject({ ok: false, code: "not_found" });
  });

  test("Write the SSO cache only for a session in the vault", () => {
    const moved = move().text;
    const on = planSsoWriteCache(moved, parseProfiles(moved, ""), "acme", true);
    expect(on.text).toContain("mintkeep_in_vault = true\nmintkeep_write_cache = true\n");
    expect(parseProfiles(on.text, "").ssoSessions[0]).toMatchObject({ vault: true, writeCache: true });
    expect(planSsoWriteCache(on.text, parseProfiles(on.text, ""), "acme", false).text).toBe(moved);
    expect(planSsoWriteCache(CONFIG, parseProfiles(CONFIG, ""), "acme", true).result).toMatchObject({ ok: false });
  });

  test("a session without a region can't move", () => {
    const text = "[sso-session x]\nsso_start_url = https://x.awsapps.com/start\n";
    expect(planMoveSsoSession(text, parseProfiles(text, ""), "x", TOOL).result).toMatchObject({ ok: false, code: "invalid" });
  });
});

describe("profiles of a session in the vault", () => {
  const moved = move().text;
  const texts = { configText: moved, credentialsText: "" };

  test("Edit profile reads and writes the sso_* settings under mintkeep_sso_*", () => {
    const r = planUpdateProfile(texts, parseProfiles(moved, ""), { profile: "prod-admin", set: { sso_role_name: "ReadOnlyAccess", region: "us-east-1" } });
    expect(r.result).toMatchObject({ ok: true });
    expect(r.config).toContain("mintkeep_sso_role_name = ReadOnlyAccess\nregion = us-east-1\n");
    expect(r.config.split("[profile deploy]")[0]).not.toMatch(/^sso_role_name/m);
    expect(parseProfiles(r.config, "").profiles.find((p) => p.name === "prod-admin")).toMatchObject({ vault: true, roleName: "ReadOnlyAccess" });
    const other = planUpdateProfile(texts, parseProfiles(moved, ""), { profile: "prod-admin", set: { sso_session: "other" } });
    expect(other.result).toMatchObject({ ok: false, code: "invalid", message: expect.stringContaining("move other to the vault first") });
  });

  test("a rename points our command at the new name", () => {
    const r = planRenameProfile(texts, parseProfiles(moved, ""), "prod-admin", "prod");
    expect(r.config).toContain(`[profile prod]\nmintkeep_sso_session = acme\n`);
    expect(r.config).toContain(`credential_process = ${TOOL} credential-process --profile prod\n`);
    expect(r.config).toContain("mintkeep_source_profile = prod\n");
    expect(parseProfiles(r.config, "").profiles.find((p) => p.name === "prod")).toMatchObject({ kind: "sso", vault: true });
  });

  test("new profiles in a session in the vault are in the vault; new sessions go there when asked", () => {
    const r = planCreateProfiles(moved, parseProfiles(moved, ""), { session: "acme", region: "eu-west-1", profiles: [{ name: "sandbox", accountId: "666666666666", roleName: "Admin" }] }, TOOL);
    expect(r.text).toContain(`[profile sandbox]\nmintkeep_sso_session = acme\nmintkeep_sso_account_id = 666666666666\nmintkeep_sso_role_name = Admin\nregion = eu-west-1\ncredential_process = ${TOOL} credential-process --profile sandbox\n`);
    const plain = planCreateProfiles(moved, parseProfiles(moved, ""), { session: "other", region: "us-east-1", profiles: [{ name: "o2", accountId: "444444444444", roleName: "Admin" }] }, TOOL);
    expect(plain.text).toContain("[profile o2]\nsso_session = other\n");
    const req = { name: "beta", startUrl: "https://beta.awsapps.com/start", region: "us-east-1", create: true };
    expect(planSaveSession("", parseProfiles("", ""), req, true).text).toContain("mintkeep_in_vault = true\n");
    expect(planSaveSession("", parseProfiles("", ""), req).text).not.toContain("mintkeep_in_vault");
  });
});
