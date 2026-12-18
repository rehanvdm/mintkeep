import { describe, expect, test } from "bun:test";
import { parseProfiles } from "../awsConfig/profiles";
import { hasGranted, parseLeappWorkspace, planAwsVault, planGranted, planLeapp, usesAwsVault } from "./plans";

const kinds = (config: string, credentials = "") =>
  Object.fromEntries(parseProfiles(config, credentials).profiles.map((p) => [p.name, `${p.kind}${p.ssoSession ? ` ${p.ssoSession}` : ""}`]));

describe("Granted", () => {
  const config = `[profile acme-admin]
granted_sso_start_url = https://acme.awsapps.com/start
granted_sso_region = eu-west-1
granted_sso_account_id = 111111111111
granted_sso_role_name = Admin
common_fate_generated_from = aws-sso
credential_process = granted credential-process --profile acme-admin
region = eu-west-1

[profile acme-dev]
granted_sso_start_url = https://acme.awsapps.com/start
granted_sso_region = eu-west-1
granted_sso_account_id = 222222222222
granted_sso_role_name = Dev
credential_process = granted credential-process --profile acme-dev

[profile half]
granted_sso_start_url = https://acme.awsapps.com/start

[profile ops]
region = us-east-1
mfa_serial = arn:aws:iam::333333333333:mfa/me
credential_process = /opt/homebrew/bin/granted credential-process --profile=ops

[profile mine]
region = us-east-1
`;

  test("finds Granted's profiles", () => {
    expect(hasGranted(config)).toBe(true);
    expect(hasGranted("[profile mine]\nregion = us-east-1\n")).toBe(false);
  });

  test("SSO profiles move to one [sso-session]; IAM users wait for their keys", () => {
    const p = planGranted({ configText: config, credentialsText: "" });
    expect(p.items).toEqual([
      { profile: "acme-admin", kind: "sso" },
      { profile: "acme-dev", kind: "sso" },
      { profile: "half", kind: "sso", skip: "It has no granted_sso_region" },
      { profile: "ops", kind: "keys" },
    ]);
    expect(p.keys).toEqual([{ profile: "ops", ref: "ops" }]);
    expect(p.config).not.toContain("granted_sso_region");
    expect(p.config).not.toContain("common_fate");
    expect(p.config).toContain("[sso-session acme]\nsso_start_url = https://acme.awsapps.com/start\nsso_region = eu-west-1\nsso_registration_scopes = sso:account:access\n");
    expect(p.config).toContain("[profile acme-admin]\nregion = eu-west-1\nsso_account_id = 111111111111\nsso_role_name = Admin\nsso_session = acme\n");
    expect(p.config).toContain("credential_process = /opt/homebrew/bin/granted credential-process --profile=ops");
    expect(kinds(p.config)).toMatchObject({ "acme-admin": "sso acme", "acme-dev": "sso acme", mine: "other" });
  });
  test("rows: Granted's profiles say so; one row's import leaves the others with Granted", () => {
    const rows = Object.fromEntries(parseProfiles(config, "").profiles.map((x) => [x.name, x.importFrom]));
    expect(rows).toEqual({ "acme-admin": "granted", "acme-dev": "granted", half: "granted", ops: "granted", mine: undefined });
    const p = planGranted({ configText: config, credentialsText: "" }, "ops");
    expect(p.items).toEqual([{ profile: "ops", kind: "keys" }]);
    expect(p.config).toContain("credential_process = granted credential-process --profile acme-admin");
    expect(planGranted({ configText: config, credentialsText: "" }, "acme-dev").config).toContain("granted_sso_role_name = Admin");
  });
});

describe("an import never replaces keys", () => {
  const config = `[profile mine]
credential_process = /Users/me/.mintkeep/bin/mintkeep credential-process --profile mine

[profile plain]
region = us-east-1

[profile other]
credential_process = op-helper creds

[profile granted]
credential_process = mintkeep credential-process --profile granted
`;
  const t = { configText: config, credentialsText: "[plain]\naws_access_key_id = AKIAFIXTUREPLAIN0001\naws_secret_access_key = fixture-plain\n" };

  test("aws-vault: names MintKeep, the AWS files or another command already hold are skipped", () => {
    const p = planAwsVault(t, ["mine", "plain", "other"]);
    expect(p.items.map((i) => [i.profile, i.skip])).toEqual([
      ["mine", "MintKeep already has it"],
      ["plain", "It has access keys in your AWS files"],
      ["other", "It has a credential_process that isn't aws-vault's"],
    ]);
    expect(p.keys).toEqual([]);
    expect(p.config).toBe(config);
  });

  test("our command is never another tool's, whatever the profile is called", () => {
    expect(hasGranted(config)).toBe(false);
    expect(parseProfiles(config, "").profiles.find((x) => x.name === "granted")?.importFrom).toBeUndefined();
  });
});

describe("aws-vault", () => {
  const config = `[profile ops]
region = eu-west-1
mfa_serial = arn:aws:iam::333333333333:mfa/me
credential_process = aws-vault export --format=json ops

[profile ops-admin]
source_profile = ops
role_arn = arn:aws:iam::333333333333:role/Admin
credential_process = aws-vault export --format=json ops-admin

[profile lost]
credential_process = aws-vault export --format=json lost

[sso-session acme]
sso_start_url = https://acme.awsapps.com/start
sso_region = eu-west-1

[profile acme]
sso_session = acme
sso_account_id = 111111111111
sso_role_name = Admin
credential_process = aws-vault export --format=json acme
`;

  test("keys from aws-vault, its roles and SSO profiles lose its command", () => {
    expect(usesAwsVault(config)).toBe(true);
    const p = planAwsVault({ configText: config, credentialsText: "" }, ["ops", "ci"]);
    expect(p.items).toEqual([
      { profile: "ops", kind: "keys" },
      { profile: "ci", kind: "keys" },
      { profile: "ops-admin", kind: "role" },
      { profile: "lost", kind: "keys", skip: "aws-vault has no keys for it" },
      { profile: "acme", kind: "sso" },
    ]);
    expect(p.keys).toEqual([
      { profile: "ops", ref: "ops" },
      { profile: "ci", ref: "ci" },
    ]);
    expect(p.config).toContain("[profile ops-admin]\nsource_profile = ops\nrole_arn = arn:aws:iam::333333333333:role/Admin\n\n");
    expect(p.config).toContain("[profile acme]\nsso_session = acme\nsso_account_id = 111111111111\nsso_role_name = Admin\n");
    expect(p.config).toContain("credential_process = aws-vault export --format=json lost");
  });

  test("one row: only that profile, keys or role", () => {
    expect(parseProfiles(config, "").profiles.find((x) => x.name === "ops-admin")?.importFrom).toBe("aws-vault");
    const keys = planAwsVault({ configText: config, credentialsText: "" }, ["ops", "ci"], "ci");
    expect(keys.items).toEqual([{ profile: "ci", kind: "keys" }]);
    expect(keys.keys).toEqual([{ profile: "ci", ref: "ci" }]);
    const role = planAwsVault({ configText: config, credentialsText: "" }, ["ops", "ci"], "ops-admin");
    expect(role.items).toEqual([{ profile: "ops-admin", kind: "role" }]);
    expect(role.config).toContain("credential_process = aws-vault export --format=json acme");
  });
});

describe("Leapp", () => {
  const workspace = JSON.stringify({
    _sessions: [
      { sessionId: "s1", sessionName: "Ops User", type: "awsIamUser", region: "eu-west-1", profileId: "p1", mfaDevice: "arn:aws:iam::333333333333:mfa/me" },
      { sessionId: "s2", sessionName: "Ops Admin", type: "awsIamRoleChained", region: "eu-west-1", profileId: "p2", parentSessionId: "s1", roleArn: "arn:aws:iam::444444444444:role/Admin" },
      { sessionId: "s3", sessionName: "Acme Dev", type: "awsSsoRole", region: "us-east-1", profileId: "p0", roleArn: "arn:aws:iam::111111111111/Dev", awsSsoConfigurationId: "i1" },
      { sessionId: "s4", sessionName: "Acme Prod", type: "awsSsoRole", region: "us-east-1", profileId: "p0", roleArn: "arn:aws:iam::222222222222/Dev", awsSsoConfigurationId: "i1" },
      { sessionId: "s5", sessionName: "Okta", type: "awsIamRoleFederated", profileId: "p3", roleArn: "arn:aws:iam::555555555555:role/Saml" },
      { sessionId: "s6", sessionName: "Azure", type: "azure" },
      { sessionId: "s7", sessionName: "Mine", type: "awsIamUser", profileId: "p4" },
    ],
    _profiles: [
      { id: "p0", name: "default" },
      { id: "p1", name: "ops" },
      { id: "p2", name: "ops-admin" },
      { id: "p3", name: "okta" },
      { id: "p4", name: "mine" },
    ],
    _awsSsoIntegrations: [{ id: "i1", alias: "Acme", portalUrl: "https://acme.awsapps.com/start", region: "eu-west-1" }],
  });
  const credentials = `[default]
aws_access_key_id = ASIAFIXTURELEAPP0001
aws_secret_access_key = fixture-leapp-secret
aws_session_token = fixture-leapp-token
`;

  test("each AWS session becomes a profile; shared names use the session name; a name in use is skipped", () => {
    const w = parseLeappWorkspace(workspace)!;
    const p = planLeapp({ configText: "[profile mine]\nregion = us-east-1\n", credentialsText: credentials }, w);
    expect(p.items).toEqual([
      { profile: "ops", kind: "keys" },
      { profile: "acme-dev", kind: "sso" },
      { profile: "acme-prod", kind: "sso" },
      { profile: "okta", kind: "role", skip: "MintKeep doesn't support SAML sign-in" },
      { profile: "mine", kind: "keys", skip: "A profile named mine already exists" },
      { profile: "ops-admin", kind: "role" },
    ]);
    expect(p.keys).toEqual([{ profile: "ops", ref: "s1" }]);
    expect(p.config).toContain("[profile ops]\nregion = eu-west-1\nmfa_serial = arn:aws:iam::333333333333:mfa/me\n");
    expect(p.config).toContain("[profile ops-admin]\nrole_arn = arn:aws:iam::444444444444:role/Admin\nsource_profile = ops\nregion = eu-west-1\n");
    expect(kinds(p.config, p.credentials)).toMatchObject({ "acme-dev": "sso acme", "acme-prod": "sso acme", ops: "other", "ops-admin": "role" });
    // Leapp's SSO role "ARN" has no role/ part.
    expect(p.config).toContain("sso_account_id = 111111111111\nsso_role_name = Dev\n");
    expect(p.credentials).toBe("");
  });

  test("a session whose keys can't be read is left out, with the roles on it", () => {
    const p = planLeapp({ configText: "", credentialsText: "" }, parseLeappWorkspace(workspace)!).without!(["s1"]);
    expect(p.items.find((i) => i.profile === "ops")).toBeUndefined();
    expect(p.items.find((i) => i.profile === "ops-admin")?.skip).toBe("Its parent session isn't imported");
    expect(p.config).not.toContain("[profile ops]");
    expect(p.config).not.toContain("[profile ops-admin]");
  });

  test("one session on Leapp's default uses the session name, so your own default stays", () => {
    const w = parseLeappWorkspace(JSON.stringify({ _sessions: [{ sessionId: "a", sessionName: "aaa", type: "awsIamUser", profileId: "p0" }], _profiles: [{ id: "p0", name: "default" }] }))!;
    const p = planLeapp({ configText: "[default]\nregion = us-east-1\n", credentialsText: "" }, w);
    expect(p.items).toEqual([{ profile: "aaa", kind: "keys" }]);
    expect(p.keys).toEqual([{ profile: "aaa", ref: "a" }]);
  });

  test("SSO roles in one account add the role name, then a number", () => {
    const sso = (id: string, role: string) => ({ sessionId: id, sessionName: "Acme Prod", type: "awsSsoRole", profileId: "p0", roleArn: `arn:aws:iam::111111111111/${role}`, awsSsoConfigurationId: "i1" });
    const w = parseLeappWorkspace(
      JSON.stringify({
        _sessions: [sso("a", "Admin"), sso("b", "ReadOnly"), sso("c", "ReadOnly"), { ...sso("d", "Dev"), sessionName: "Solo" }],
        _profiles: [{ id: "p0", name: "default" }],
        _awsSsoIntegrations: [{ id: "i1", portalUrl: "https://acme.awsapps.com/start", region: "eu-west-1" }],
      }),
    )!;
    expect(planLeapp({ configText: "", credentialsText: "" }, w).items.map((i) => i.profile)).toEqual(["acme-prod-admin", "acme-prod-readonly", "acme-prod-readonly-2", "solo"]);
  });

  test("one row: only that profile; a chained role brings its parent unless it was imported earlier", () => {
    const w = parseLeappWorkspace(workspace)!;
    const one = planLeapp({ configText: "", credentialsText: "" }, w, [], "acme-dev");
    expect(one.items).toEqual([{ profile: "acme-dev", kind: "sso" }]);
    expect(one.config).not.toContain("[profile ops]");
    const chained = planLeapp({ configText: "", credentialsText: "" }, w, [], "ops-admin");
    expect(chained.items).toEqual([{ profile: "ops", kind: "keys" }, { profile: "ops-admin", kind: "role" }]);
    expect(chained.without!(["s1"]).items).toEqual([{ profile: "ops-admin", kind: "role", skip: "Its parent session isn't imported" }]);
    expect(planLeapp({ configText: "[profile ops]\nregion = eu-west-1\n", credentialsText: "" }, w, [], "ops-admin").items).toEqual([{ profile: "ops-admin", kind: "role" }]);
  });

  test("one row leaves other sessions' temporary keys alone", () => {
    const credentials = "[ops-admin]\naws_access_key_id = ASIAFIXTURELEAPP0002\naws_secret_access_key = fixture\naws_session_token = fixture\n";
    const p = planLeapp({ configText: "", credentialsText: credentials }, parseLeappWorkspace(workspace)!, [], "acme-dev");
    expect(p.credentials).toBe(credentials);
  });

  test("a Leapp name the AWS CLI can't use becomes a slug", () => {
    const w = parseLeappWorkspace(JSON.stringify({ sessions: [{ sessionId: "a", sessionName: "x", type: "awsIamUser", profileId: "p" }], profiles: [{ id: "p", name: "My Company" }] }))!;
    expect(planLeapp({ configText: "", credentialsText: "" }, w).items).toEqual([{ profile: "my-company", kind: "keys" }]);
  });

  test("unreadable workspaces", () => {
    expect(parseLeappWorkspace("not json")).toBeUndefined();
    expect(parseLeappWorkspace('{"sessions":[{"type":"awsIamUser"}]}')).toEqual({ sessions: [], profiles: [], ssoIntegrations: [] });
  });
});
