import { describe, expect, test } from "bun:test";
import { parseProfiles } from "./awsConfig/profiles";
import { exportPlainFiles, planPlainFiles } from "./plainFiles";

const program = "/Users/me/.mintkeep/bin/mintkeep";
const config = `# my config
[default]
region = eu-west-1

[sso-session acme]
sso_start_url = https://acme.awsapps.com/start
sso_region = eu-west-1
mintkeep_in_vault = true
mintkeep_write_cache = true

[profile prod-admin]
# the main one
mintkeep_sso_session = acme
mintkeep_sso_account_id = 111111111111
mintkeep_sso_role_name = Admin
region = eu-west-1
credential_process = ${program} credential-process --profile prod-admin

[profile dev-user]
region = us-east-1
mfa_serial = arn:aws:iam::222222222222:mfa/me
credential_process = ${program} credential-process --profile dev-user

[profile dev-admin]
mintkeep_role_arn = arn:aws:iam::222222222222:role/Admin
mintkeep_source_profile = prod-admin
credential_process = ${program} credential-process --profile dev-admin

[profile dev-user.agent]
credential_process = ${program} credential-process --profile dev-user --scoped

[profile other]
credential_process = /usr/local/bin/other-tool creds
`;
const credentials = `[personal]
aws_access_key_id = AKIAFIXTUREPERSONAL1
aws_secret_access_key = fixture-personal-secret

[prod-admin-export]
aws_access_key_id = ASIAFIXTUREEXPORT001
aws_secret_access_key = fixture-export-secret
aws_session_token = fixture-export-token
mintkeep_exported_from = prod-admin
`;

describe("Export plain AWS files", () => {
  const out = planPlainFiles({ configText: config, credentialsText: credentials }, { "dev-user": { accessKeyId: "AKIAFIXTUREDEVUSER01", secretAccessKey: "fixture-dev-secret" } });

  test("the config has the AWS names, no MintKeep keys, commands or sections, and keeps the rest", () => {
    expect(out.config).not.toContain("mintkeep");
    expect(out.config).toContain("# my config\n[default]\nregion = eu-west-1\n");
    expect(out.config).toContain("[sso-session acme]\nsso_start_url = https://acme.awsapps.com/start\nsso_region = eu-west-1\n");
    expect(out.config).toContain("[profile prod-admin]\n# the main one\nsso_session = acme\nsso_account_id = 111111111111\nsso_role_name = Admin\nregion = eu-west-1\n");
    expect(out.config).toContain("[profile dev-admin]\nrole_arn = arn:aws:iam::222222222222:role/Admin\nsource_profile = prod-admin\n");
    expect(out.config).toContain("[profile dev-user]\nregion = us-east-1\nmfa_serial = arn:aws:iam::222222222222:mfa/me\n");
    expect(out.config).not.toContain("dev-user.agent");
    expect(out.config).toContain("[profile other]\ncredential_process = /usr/local/bin/other-tool creds\n");
  });

  test("the credentials file gets the vault's keys and loses MintKeep's exports", () => {
    expect(out.credentials).toContain("[personal]\naws_access_key_id = AKIAFIXTUREPERSONAL1\n");
    expect(out.credentials).toContain("[dev-user]\naws_access_key_id = AKIAFIXTUREDEVUSER01\naws_secret_access_key = fixture-dev-secret\n");
    expect(out.credentials).not.toContain("prod-admin-export");
  });

  test("the AWS CLI sees every profile without MintKeep", () => {
    const parsed = parseProfiles(out.config, out.credentials);
    const kinds = Object.fromEntries(parsed.profiles.map((p) => [p.name, `${p.kind}${p.vault ? " vault" : ""}`]));
    expect(kinds).toMatchObject({ "prod-admin": "sso", "dev-user": "iam-user", "dev-admin": "role", personal: "iam-user" });
    expect(parsed.ssoSessions).toEqual([{ name: "acme", startUrl: "https://acme.awsapps.com/start", region: "eu-west-1" }]);
  });
});

describe("Export plain AWS files: a vault that can't be read", () => {
  test("writes nothing", async () => {
    let written = false;
    const r = await exportPlainFiles({
      read: async () => ({ configText: config, credentialsText: "" }),
      vault: {
        status: async () => "unlocked",
        get: async () => {
          throw new Error("The vault file is damaged");
        },
      },
      prompts: { ask: async () => ({ ok: true }) },
      write: async () => {
        written = true;
        return [];
      },
    });
    expect(r).toMatchObject({ ok: false, code: "write_failed" });
    expect(written).toBe(false);
  });
});
