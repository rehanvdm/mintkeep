import { expect, test, type Page } from "@playwright/test";
import { mockLog, openRowConsole, row, shot, unlockForChange } from "./helpers";

async function edit(page: Page, profile: string, query = "") {
  await page.goto(`/${query}`);
  await expect(page.getByTestId("profile-row").first()).toBeVisible();
  await row(page, profile).getByTestId("profile-menu").click();
  await page.getByTestId("menu-edit").click();
  const d = page.getByTestId("profile-edit-dialog");
  await expect(d.getByTestId("edit-name")).toBeVisible();
  return d;
}
const config = async (page: Page) => (await mockLog(page)).configText;

test("SSO profile: session settings, suggestions from IAM Identity Center, only the changed lines are written", async ({ page }, info) => {
  const d = await edit(page, "staging-dev", "?sessions=1");
  await expect(d.getByTestId("set-sso_session")).toHaveCount(0);
  const session = d.getByTestId("sso-session-fields");
  await expect(session).toContainText("SSO session acme");
  await expect(session.getByTestId("session-start-url")).toHaveValue("https://acme.awsapps.com/start");
  await expect(session.getByTestId("session-region")).toHaveValue("eu-west-1");
  await expect(session.getByTestId("session-summary")).toHaveText("· acme.awsapps.com/start · eu-west-1");
  await expect(session.getByTestId("session-start-url")).toBeHidden();
  await expect(d.getByTestId("set-sso_account_id")).toHaveValue("222222222222");
  await expect(d.getByTestId("accounts-hint")).toHaveCount(0);
  await expect(d.getByTestId("advanced-summary")).toHaveText("· export, agents");
  await expect(d.getByTestId("edit-name")).toBeFocused();
  await shot(page, info, "edit-sso-top");
  await session.locator("summary").click();
  await expect(session.getByTestId("session-shared")).toHaveText("Also used by expired-sso, prod-admin and prod-readonly: changes apply to them too.");
  await expect(d.locator('datalist option[value="ReadOnlyAccess"]')).toHaveCount(1);
  await expect(d.locator('datalist option[value="999999999999"]')).toHaveText("Data Platform");
  await d.getByTestId("set-sso_role_name").fill("ReadOnlyAccess");
  await d.getByTestId("set-region").fill("us-east-2");
  await expect(d.getByTestId("edit-effects")).toHaveText("Its active session stops: its credentials belong to the old settings.");
  await expect(d.getByTestId("edit-dirty")).toBeVisible();
  await shot(page, info, "edit-sso");
  const before = await config(page);
  await d.getByTestId("edit-save").click();
  await expect(d).toBeHidden();
  expect(await config(page)).toBe(before.replace("sso_role_name = PowerUserAccess\nregion = us-east-1", "sso_role_name = ReadOnlyAccess\nregion = us-east-2"));
  await expect(row(page, "staging-dev").getByTestId("session-timer")).toHaveCount(0);
});

test("the SSO session's start URL and region are saved to its own block; a new start URL means signing in again", async ({ page }, info) => {
  const d = await edit(page, "prod-admin");
  const session = d.getByTestId("sso-session-fields");
  await session.locator("summary").click();
  await session.getByTestId("session-start-url").fill("");
  await d.getByTestId("edit-save").click();
  await expect(session.getByTestId("field-error")).toHaveText("Required");
  await expect(d.getByTestId("edit-invalid")).toHaveText("Fix 1 setting above first.");
  await session.getByTestId("session-start-url").fill("acme-new.awsapps.com/start/#/");
  await session.getByTestId("session-region").fill("eu-central-1");
  await expect(d.getByTestId("edit-effects")).toHaveText("You'll need to sign in to acme again: the start URL changes.");
  await d.getByTestId("all-settings").locator("summary").click();
  await expect(d.getByTestId("preview-changed")).toBeVisible();
  await expect(d.getByTestId("preview-header")).toHaveText(["[profile prod-admin]", "[sso-session acme]"]);
  await expect(d.locator('[data-testid="preview-line"][data-change="changed"]')).toHaveText([
    /sso_start_url\s*https:\/\/acme-new\.awsapps\.com\/start/,
    /sso_region\s*eu-central-1/,
  ]);
  await d.getByTestId("all-settings").scrollIntoViewIfNeeded();
  await shot(page, info, "edit-sso-session");
  const before = await config(page);
  await d.getByTestId("edit-save").click();
  await expect(d).toBeHidden();
  expect(await config(page)).toBe(
    before.replace(
      "sso_start_url = https://acme.awsapps.com/start\nsso_region = eu-west-1",
      "sso_start_url = https://acme-new.awsapps.com/start\nsso_region = eu-central-1",
    ),
  );
  expect((await mockLog(page)).calls.filter((c) => c.startsWith("updateProfile"))).toEqual([]);
});

test("SSO profile without a session block edits its start URL; bad values block the save", async ({ page }) => {
  const d = await edit(page, "legacy-sso");
  await expect(d.getByTestId("set-sso_session")).toHaveCount(0);
  await expect(d.getByTestId("set-sso_start_url")).toHaveValue("https://legacy.awsapps.com/start");
  await d.getByTestId("set-sso_account_id").fill("3333");
  await d.getByTestId("set-sso_start_url").fill("legacy2.awsapps.com/start/");
  await d.getByTestId("edit-save").click();
  await expect(d.getByTestId("field-error")).toHaveText("An account ID has 12 digits");
  await expect(d.getByTestId("edit-invalid")).toHaveText("Fix 1 setting above first.");
  await d.getByTestId("set-sso_account_id").fill("333333333333");
  await d.getByTestId("edit-save").click();
  await expect(d).toBeHidden();
  expect(await config(page)).toContain("[profile legacy-sso]\nsso_start_url = https://legacy2.awsapps.com/start\n");
});

test("role profile: switch-role link, source without loops, advanced settings", async ({ page }, info) => {
  const d = await edit(page, "ci-deployer");
  const sources = await d.getByTestId("set-source_profile").locator("option").allTextContents();
  expect(sources.map((s) => s.split(" · ")[0])).not.toContain("ci-deployer");
  expect(sources.map((s) => s.split(" · ")[0])).not.toContain("default");
  await d.getByTestId("set-role_arn").fill("https://signin.aws.amazon.com/switchrole?roleName=Deployer&account=222222222222");
  await expect(d.getByTestId("role-parsed")).toHaveText("Deployer in account 2222-2222-2222");
  await d.getByTestId("set-role_arn").blur();
  await expect(d.getByTestId("set-role_arn")).toHaveValue("arn:aws:iam::222222222222:role/Deployer");
  await d.getByTestId("set-source_profile").selectOption("dev-user");
  await expect(d.getByTestId("advanced-summary")).toHaveText("· MFA, session length, external ID, export, agents");
  await d.getByTestId("advanced").locator("summary").click();
  await d.getByTestId("set-duration").selectOption("custom");
  await d.getByTestId("set-duration_seconds").fill("60");
  await d.getByTestId("set-external_id").fill("acme-ci");
  await d.getByTestId("edit-save").click();
  await expect(d.getByTestId("field-error")).toHaveText("Between 900 (15 min) and 43200 (12 h) seconds");
  await d.getByTestId("set-duration").selectOption("3600");
  await expect(d.getByTestId("set-duration_seconds")).toHaveCount(0);
  await expect(d.getByTestId("advanced-summary")).toHaveText("· 1 h session · external ID");
  await shot(page, info, "edit-role");
  await d.getByTestId("edit-save").click();
  await expect(d).toBeHidden();
  const text = await config(page);
  // dev-user keeps its keys in the vault, so the role moves there too.
  expect(text).toContain(
    "[profile ci-deployer]\nregion = us-east-1\ns3 =\n  max_concurrent_requests = 20\nduration_seconds = 3600\nexternal_id = acme-ci\n" +
      "mintkeep_role_arn = arn:aws:iam::222222222222:role/Deployer\nmintkeep_source_profile = dev-user\ncredential_process = mintkeep credential-process --profile ci-deployer\n",
  );
  await expect(row(page, "ci-deployer").getByTestId("profile-details")).toContainText("via dev-user");
});

test("a plain role on a vault profile: Move to vault on the row shows the file change first", async ({ page }, info) => {
  await page.goto("/?plainrole=1&vault=unlocked");
  const r = row(page, "dev-admin");
  await expect(r.getByTestId("session-start")).toHaveCount(0);
  await r.getByTestId("move-role-to-vault").click();
  const d = page.getByTestId("move-role-dialog");
  await expect(d).toContainText("Move dev-admin to the vault?");
  const why = d.getByTestId("move-role-reason");
  await expect(why).toContainText("The IAM user (dev-user) is in the vault, so the AWS CLI only gets temporary keys for it.");
  await expect(why).toContainText("AWS treats a role assumed with temporary keys as role chaining, and limits it to 1 hour.");
  await expect(why).toContainText("To assume this role for its full duration, MintKeep must use the access keys from the vault directly.");
  await expect(d.locator('[data-testid="preview-line"][data-change="removed"]')).toHaveText([/role_arn/, /source_profile/]);
  await expect(d.getByTestId("all-settings")).toContainText("credential-process --profile dev-admin");
  await shot(page, info, "move-role-dialog");
  await d.getByRole("button", { name: "Cancel" }).click();
  expect(await config(page)).not.toContain("mintkeep_role_arn");

  await r.getByTestId("move-role-to-vault").click();
  await d.getByTestId("move-role-submit").click();
  await expect(d).toBeHidden();
  expect(await config(page)).toContain(
    "[profile dev-admin]\nregion = eu-west-1\nmintkeep_role_arn = arn:aws:iam::777777777777:role/Admin\nmintkeep_source_profile = dev-user\ncredential_process = mintkeep credential-process --profile dev-admin\n",
  );
  await expect(r.getByTestId("move-role-to-vault")).toHaveCount(0);
  await expect(r.getByTestId("session-start")).toBeVisible();
  await expect(r.getByTestId("profile-details")).toContainText("via dev-user");
});

test("a role on an IAM user with plain keys: the IAM user moves first, then the role", async ({ page }, info) => {
  await page.goto("/?vault=unlocked");
  const r = row(page, "ci-deployer");
  await expect(r.getByTestId("session-start")).toHaveCount(0);
  await r.getByTestId("move-role-to-vault").click();
  const d = page.getByTestId("move-role-dialog");
  await expect(d).toContainText("Move personal to the vault first");
  await expect(d.getByTestId("move-role-source-first")).toHaveText(
    "This role depends on the IAM user (personal). The IAM user must move into the vault first, before this role can move.",
  );
  await shot(page, info, "move-role-source-first");
  await d.getByTestId("move-role-source").click();

  const im = page.getByTestId("import-dialog");
  await expect(im).toContainText("Move personal to the vault?");
  await im.getByTestId("import-move").click();
  await expect(im).toBeHidden();
  await expect(d).toContainText("Move ci-deployer to the vault?");
  await expect(d.getByTestId("move-role-reason")).toContainText("The IAM user (personal) is in the vault");
  await d.getByTestId("move-role-submit").click();
  await expect(d).toBeHidden();
  expect(await config(page)).toContain("mintkeep_source_profile = personal\ncredential_process = /Users/you/.local/bin/mintkeep credential-process --profile ci-deployer\n");
  await expect(r.getByTestId("session-start")).toBeVisible();
});

test("a role in the vault: edited as a role; 12 hours stays in the vault; a source outside the vault takes it out", async ({ page }, info) => {
  const d = await edit(page, "dev-admin", "?plainrole=1");
  await expect(d.getByTestId("edit-effects")).toContainText("It moves to the vault with its source");
  await d.getByTestId("advanced").locator("summary").click();
  await d.getByTestId("set-duration").selectOption("43200");
  await d.getByTestId("edit-effects").scrollIntoViewIfNeeded();
  await shot(page, info, "edit-role-app-assumed");
  await d.getByTestId("edit-save").click();
  await expect(d).toBeHidden();
  expect(await config(page)).toContain("duration_seconds = 43200\nmintkeep_role_arn = arn:aws:iam::777777777777:role/Admin\nmintkeep_source_profile = dev-user\n");

  // Open it again without a reload (that would reset the mock's files).
  await row(page, "dev-admin").getByTestId("profile-menu").click();
  await page.getByTestId("menu-edit").click();
  const again = page.getByTestId("profile-edit-dialog");
  await expect(again.getByTestId("set-role_arn")).toHaveValue("arn:aws:iam::777777777777:role/Admin");
  await expect(again.getByTestId("edit-effects")).toHaveCount(0);
  await again.getByTestId("set-source_profile").selectOption("personal");
  await expect(again.getByTestId("edit-effects")).toContainText("It leaves the vault");
  await again.getByTestId("edit-save").click();
  await expect(again).toBeHidden();
  const text = await config(page);
  expect(text).toContain("source_profile = personal\nrole_arn = arn:aws:iam::777777777777:role/Admin\n");
  expect(text).not.toContain("mintkeep_role_arn");
});

test("a GovCloud role keeps a GovCloud region", async ({ page }) => {
  const d = await edit(page, "gov-audit");
  await d.getByTestId("set-region").fill("eu-west-1");
  await d.getByTestId("edit-save").click();
  await expect(d.getByTestId("field-error")).toContainText("Pick a region in AWS GovCloud");
});

test("access keys: MFA device and region; the file preview hides the keys and follows the edits live", async ({ page }, info) => {
  const d = await edit(page, "personal");
  await d.getByTestId("all-settings").locator("summary").click();
  await expect(d.getByTestId("lines-config")).toContainText("mfa_serial");
  await expect(d.getByTestId("lines-credentials").getByTestId("line-secret")).toHaveCount(2);
  await expect(d.getByTestId("preview-changed")).toHaveCount(0);
  expect(await page.content()).not.toMatch(/AKIAFIXTURE|fixture-fake-secret/);
  await d.getByTestId("set-mfa_serial").fill("");
  await d.getByTestId("set-region").fill("eu-west-2");
  await d.getByTestId("edit-name").fill("jane");
  await expect(d.getByTestId("preview-header")).toHaveText(["[profile jane]", "[jane]"]);
  await expect(d.locator('[data-testid="preview-line"][data-change="changed"]')).toHaveText([/region\s*eu-west-2/]);
  await expect(d.locator('[data-testid="preview-line"][data-change="removed"]')).toHaveText([/mfa_serial/]);
  await d.getByTestId("all-settings").scrollIntoViewIfNeeded();
  await shot(page, info, "edit-all-settings");
  await d.getByTestId("edit-name").fill("personal");
  await d.getByTestId("set-region").fill("eu-central-1");
  await shot(page, info, "edit-keys");
  await d.getByTestId("edit-save").click();
  await expect(d).toBeHidden();
  const text = await config(page);
  expect(text).toContain("[profile personal]\nregion = eu-central-1\n\n");
});

test("another tool's credential_process is shown, not edited; nothing changed just closes", async ({ page }, info) => {
  const d = await edit(page, "tooling");
  await expect(d.getByTestId("credential-command")).toHaveValue("/usr/local/bin/get-creds --account tooling");
  await shot(page, info, "edit-command");
  await expect(d.getByTestId("credential-command")).toBeDisabled();
  await expect(d.getByTestId("edit-dirty")).toHaveCount(0);
  await d.getByTestId("edit-save").click();
  await expect(d).toBeHidden();
  expect((await mockLog(page)).calls.filter((c) => c.startsWith("updateProfile") || c.startsWith("saveProfileDetails"))).toEqual([]);
});

test("rename and edit settings in one save; the role on top follows", async ({ page }, info) => {
  const d = await edit(page, "dev-user", "?vault=unlocked");
  await shot(page, info, "edit-vault-user");
  await d.getByTestId("edit-name").fill("jane");
  await d.getByTestId("set-region").fill("eu-west-2");
  await d.getByTestId("details-add-note").click();
  await expect(d.getByTestId("details-note")).toBeFocused();
  await d.getByTestId("details-note").fill("Jane's keys");
  await d.getByTestId("edit-save").click();
  await expect(d).toBeHidden();
  await expect(row(page, "jane").getByTestId("row-note")).toHaveText("Jane's keys");
  const text = await config(page);
  expect(text).toContain("[profile jane]\ncredential_process = mintkeep credential-process --profile jane\n");
  expect(text).toContain("region = eu-west-2");
  expect(text).toContain("source_profile = jane");
});

test("export: set a name, Start writes the copy, the list hides it, Stop takes the keys out", async ({ page }, info) => {
  const d = await edit(page, "staging-dev");
  await d.getByTestId("advanced").locator("summary").click();
  const field = d.getByTestId("edit-export-as");
  await field.fill("staging-dev");
  await expect(d.getByTestId("field-error")).toHaveText("Use another name than the profile's own");
  await field.fill("prod-admin");
  await expect(d.getByTestId("field-error")).toHaveText("A profile called prod-admin already exists. Saving would overwrite its settings");
  await field.fill("staging-tmp");
  await expect(d.getByTestId("field-error")).toHaveCount(0);
  await expect(d.getByTestId("edit-effects")).toHaveText("staging-tmp is written the next time the app gets credentials for this profile, e.g. on Start.");
  await shot(page, info, "edit-export");
  await d.getByTestId("edit-save").click();
  await unlockForChange(page);
  await expect(d).toBeHidden();
  expect((await mockLog(page)).metaText).toContain('"exportAs": "staging-tmp"');

  await expect(row(page, "staging-dev").getByTestId("row-title")).toHaveText("staging-tmp");
  await row(page, "staging-dev").hover();
  await expect(row(page, "staging-dev").getByTestId("profile-details")).toContainText("profile staging-dev · 2222-2222-2222");
  await shot(page, info, "export-row");
  await openRowConsole(page, "staging-dev");
  await expect(row(page, "staging-dev").getByTestId("session-timer")).toBeVisible();
  await shot(page, info, "export-started");
  const log = await mockLog(page);
  expect(log.credentialsText).toMatch(/\[staging-tmp\]\naws_access_key_id = \S+\naws_secret_access_key = \S+\naws_session_token = \S+\n/);
  expect(log.configText).toContain("[profile staging-tmp]\nmintkeep_exported_from = staging-dev\nmintkeep_exported_expires = ");
  await expect(row(page, "staging-tmp")).toHaveCount(0);

  await row(page, "staging-dev").getByTestId("session-stop").click();
  await expect(row(page, "staging-dev").getByTestId("session-timer")).toHaveCount(0);
  expect((await mockLog(page)).credentialsText).not.toContain("[staging-tmp]");
});

test("export: a profile that took the name meanwhile isn't overwritten; the error says so", async ({ page }, info) => {
  const d = await edit(page, "staging-dev");
  await d.getByTestId("advanced").locator("summary").click();
  await d.getByTestId("edit-export-as").fill("staging-tmp");
  await d.getByTestId("edit-save").click();
  await unlockForChange(page);
  await expect(d).toBeHidden();
  // Someone adds a real [profile staging-tmp] by hand.
  await page.evaluate(() => (window.__mkMock!.configText += "\n[profile staging-tmp]\nregion = eu-west-1\n"));
  await openRowConsole(page, "staging-dev");
  await expect(page.getByTestId("toast-error").filter({ hasText: "Couldn't update the exported profile" })).toContainText(
    "staging-tmp is a profile MintKeep didn't create",
  );
  await shot(page, info, "export-error");
  expect((await mockLog(page)).configText).toContain("\n[profile staging-tmp]\nregion = eu-west-1\n");
  expect((await mockLog(page)).credentialsText).not.toContain("[staging-tmp]");
});

async function duplicate(page: Page, profile: string) {
  await row(page, profile).getByTestId("profile-menu").click();
  await page.getByTestId("menu-duplicate").click();
  const d = page.getByTestId("profile-edit-dialog");
  await expect(d.getByTestId("edit-name")).toBeVisible();
  return d;
}

test("Duplicate: a new profile with the same settings, changed before it's created; the source stays", async ({ page }, info) => {
  await page.goto("/");
  await expect(page.getByTestId("profile-row").first()).toBeVisible();
  let d = await duplicate(page, "staging-dev");
  await expect(d.getByRole("heading", { name: "Duplicate staging-dev" })).toBeVisible();
  await expect(d.getByTestId("edit-name")).toHaveValue("staging-dev-copy");
  await expect(d.getByTestId("edit-name")).toBeFocused();
  await expect(d.getByTestId("set-sso_account_id")).toHaveValue("222222222222");
  await expect(d.getByTestId("edit-export-as")).toHaveCount(0);
  await expect(d.getByTestId("edit-dirty")).toHaveCount(0);
  await d.getByTestId("edit-name").fill("staging-readonly");
  await d.getByTestId("set-sso_role_name").fill("ReadOnlyAccess");
  await d.getByTestId("details-add-note").click();
  await d.getByTestId("details-note").fill("Read-only twin");
  await shot(page, info, "duplicate");
  await expect(d.getByTestId("edit-save")).toHaveText("Create profile");
  await d.getByTestId("edit-save").click();
  await expect(d).toBeHidden();
  await expect(row(page, "staging-readonly").getByTestId("row-note")).toHaveText("Read-only twin");
  const text = await config(page);
  expect(text).toContain("[profile staging-readonly]\nsso_session = acme\nsso_account_id = 222222222222\nsso_role_name = ReadOnlyAccess\nregion = us-east-1\n");
  expect(text).toContain("[profile staging-dev]\nsso_session = acme\nsso_account_id = 222222222222\nsso_role_name = PowerUserAccess\n");

  d = await duplicate(page, "staging-dev");
  await expect(d.getByTestId("edit-name")).toHaveValue("staging-dev-copy");
  await d.getByTestId("edit-name").fill("staging-readonly");
  await expect(d.getByTestId("field-error").first()).toHaveText("A profile with this name already exists");
  await page.keyboard.press("Escape");
  await expect(d).toBeHidden();
});

test("Duplicate a vault IAM user: asks to unlock and copies its keys; plain-text keys can't be duplicated", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("profile-row").first()).toBeVisible();
  const d = await duplicate(page, "dev-user");
  await expect(d.getByTestId("edit-effects")).toHaveText("Its access keys are copied in the vault under the new name.");
  await d.getByTestId("edit-save").click();
  const unlock = page.getByTestId("unlock-dialog");
  await unlock.getByTestId("unlock-password").fill("1234");
  await unlock.getByTestId("unlock-submit").click();
  await expect(row(page, "dev-user-copy")).toBeVisible();
  expect(await config(page)).toContain("[profile dev-user-copy]\ncredential_process = mintkeep credential-process --profile dev-user-copy\n");

  await row(page, "personal").getByTestId("profile-menu").click();
  await expect(page.getByTestId("profile-menu-content")).toBeVisible();
  await expect(page.getByTestId("menu-duplicate")).toHaveCount(0);
});

test("Add profiles → Duplicate a profile: choose the source, then the same form; Back returns to Add", async ({ page }, info) => {
  await page.goto("/");
  await expect(page.getByTestId("profile-row").first()).toBeVisible();
  await page.getByTestId("add-profiles").click();
  await page.getByTestId("add-menu-profiles").click();
  await page.getByTestId("method-duplicate").click();
  const d = page.getByTestId("profile-edit-dialog");
  await expect(d.getByRole("heading", { name: "Duplicate a profile" })).toBeVisible();
  const select = d.getByTestId("duplicate-source");
  await expect(select).toBeFocused();
  await expect(select.locator('option[value="personal"]')).toHaveCount(0);
  await expect(d.getByTestId("edit-name")).toHaveCount(0);
  await shot(page, info, "duplicate-pick");

  await d.getByTestId("duplicate-back").click();
  await expect(page.getByTestId("add-method")).toBeVisible();
  await page.getByTestId("method-duplicate").click();
  await select.selectOption("ci-deployer");
  await expect(d.getByRole("heading", { name: "Duplicate ci-deployer" })).toBeVisible();
  await expect(d.getByTestId("edit-name")).toHaveValue("ci-deployer-copy");
  await d.getByTestId("set-role_arn").fill("arn:aws:iam::999999999999:role/ci-deployer");
  await shot(page, info, "duplicate-picked");
  await d.getByTestId("edit-save").click();
  await expect(d).toBeHidden();
  expect(await config(page)).toContain("[profile ci-deployer-copy]\nrole_arn = arn:aws:iam::999999999999:role/ci-deployer\nsource_profile = personal\n");
});

test("a vault IAM user's keys: the eye unlocks and shows them, and Save replaces them", async ({ page }, info) => {
  const d = await edit(page, "dev-user");
  await d.getByTestId("edit-keys-id-eye").click();
  await unlockForChange(page);
  await expect(d.getByTestId("edit-keys-id")).toHaveValue("AKIAFIXTUREFAKE00003");
  await expect(d.getByTestId("edit-dirty")).toBeHidden();
  await d.getByTestId("edit-keys-id").fill("AKIAFIXTUREROTATE001");
  await expect(d.getByTestId("edit-dirty")).toBeVisible();
  await expect(d.getByTestId("edit-effects")).toContainText("checked with AWS");
  await shot(page, info, "edit-keys-rotate");
  await d.getByTestId("edit-save").click();
  // Each use locks the vault again, so the save asks once more.
  await unlockForChange(page);
  await expect(d).toBeHidden();
  expect((await mockLog(page)).calls).toContain("replaceAccessKeys:dev-user");
});
