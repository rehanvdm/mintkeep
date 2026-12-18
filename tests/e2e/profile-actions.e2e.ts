import { expect, test, type Page } from "@playwright/test";
import { mockLog, row, shot, openVault, openRowConsole } from "./helpers";

const PASSWORD = "1234";

async function load(page: Page, query = "") {
  await page.goto(`/${query}`);
  await expect(page.getByTestId("profile-row").first()).toBeVisible();
}

async function menu(page: Page, profile: string, item: "menu-import" | "menu-edit" | "menu-delete") {
  await row(page, profile).getByTestId("profile-menu").click();
  await page.getByTestId(item).click();
}

test("move plain-text keys into the vault: why and the file change first, then unlock; MFA and roles stay", async ({ page }, info) => {
  await load(page);
  await row(page, "personal").getByTestId("move-to-vault").click();
  const d = page.getByTestId("import-dialog");
  await expect(d).toContainText("Move personal to the vault?");
  await expect(d.getByTestId("import-reason")).toContainText("This IAM user's access keys are in plain text in your credentials file.");
  await expect(d.locator('[data-testid="preview-line"][data-change="removed"]')).toHaveText([/aws_access_key_id/, /aws_secret_access_key/]);
  await expect(d.locator('[data-testid="preview-line"][data-change="added"]')).toHaveText([/credential_process.*--profile personal/]);
  await expect(d.getByTestId("mfa-option-other")).toHaveCount(0);
  await expect(d.getByTestId("backup-warning")).toHaveCount(0);
  await d.getByTestId("backup-checkbox").click();
  await expect(d.getByTestId("backup-warning")).toContainText("Security risk: the copies can hold access keys in plain text.");
  await shot(page, info, "import-keys");

  await d.getByTestId("import-move").click();
  await expect(d).toContainText("Unlock the vault");
  await d.getByTestId("vault-password").fill(PASSWORD);
  await d.getByTestId("import-vault-continue").click();
  await expect(d).toBeHidden();

  await expect(row(page, "personal").getByTestId("profile-details")).toContainText("Access keys (vault)");
  const log = await mockLog(page);
  expect(log.credentialsText).not.toContain("[personal]");
  expect(log.configText).toContain("mfa_serial = arn:aws:iam::555555555555:mfa/jane\ncredential_process = /Users/you/.local/bin/mintkeep credential-process --profile personal");
  expect(log.configText).toContain("role_arn = arn:aws:iam::222222222222:role/ci-deployer\nsource_profile = personal");
  await expect(row(page, "ci-deployer").getByTestId("move-role-to-vault")).toBeVisible();
  expect(Object.values(log.backups).some((t) => t.includes("[personal]"))).toBe(true);

  const notice = page.getByTestId("backups-notice");
  await expect(notice).toContainText("Security risk: 2 copies of your AWS files can hold access keys in plain text");
  await expect(notice.getByTestId("backups-files")).toHaveText(/^config\.\d{4}-\d\d-\d\d\.bak, credentials\.\d{4}-\d\d-\d\d\.bak in /);
  await shot(page, info, "backups-notice");
  await notice.getByTestId("backups-snooze").click();
  await expect(notice).toBeHidden();

  await row(page, "ci-deployer").getByTestId("move-role-to-vault").click();
  const role = page.getByTestId("move-role-dialog");
  await expect(role.getByTestId("backup-existing")).toContainText("Copies you have (2)");
  await role.getByTestId("backup-existing").locator("summary").click();
  await expect(role.getByTestId("backup-existing-list").locator("li")).toHaveText([/^config\.\d{4}-\d\d-\d\d\.bak$/, /^credentials\.\d{4}-\d\d-\d\d\.bak$/]);
  await shot(page, info, "backup-existing");
  await expect(role.getByTestId("backup-checkbox")).toBeEnabled();
  await role.getByRole("button", { name: "Cancel" }).click();

  // Lock after each use: moving the keys dropped the key, so the console asks for the password again.
  await openRowConsole(page, "personal");
  await page.getByTestId("unlock-dialog").getByTestId("unlock-password").fill(PASSWORD);
  await page.getByTestId("unlock-dialog").getByTestId("unlock-submit").click();
  await expect.poll(async () => (await mockLog(page)).opened.length).toBeGreaterThan(0);
});

test("the reminder to delete the dated copies: Delete copies shows the folder, then removes exactly those", async ({ page }, info) => {
  await load(page, "?backups=1");
  const notice = page.getByTestId("backups-notice");
  await expect(notice.getByTestId("backups-files")).toContainText("credentials.");
  await notice.getByTestId("backups-delete").click();
  const d = page.getByTestId("backups-delete-dialog");
  const day = String.raw`\d{4}-\d\d-\d\d`;
  await expect(d.getByTestId("backups-folder-entry")).toHaveText([
    /^cli\/Stays$/,
    /^configStays$/,
    new RegExp(`^config\\.${day}\\.bakDelete$`),
    /^credentialsStays$/,
    new RegExp(`^credentials\\.${day}\\.bakDelete$`),
    /^sso\/Stays$/,
  ]);
  await shot(page, info, "backups-delete");
  await d.getByTestId("backups-delete-confirm").click();
  await expect(d).toBeHidden();
  await expect(notice).toBeHidden();
  expect((await mockLog(page)).backups).toEqual({});
  expect((await mockLog(page)).calls).toContain("deleteAwsBackups:2");
});

test("rename a vault profile: asks to unlock, the role follows", async ({ page }, info) => {
  await load(page);
  await row(page, "dev-user").getByTestId("profile-menu").click();
  await expect(page.getByTestId("profile-menu-content")).toBeVisible();
  await shot(page, info, "profile-menu");
  await page.getByTestId("menu-edit").click();
  const d = page.getByTestId("profile-edit-dialog");
  await expect(d.getByTestId("edit-name")).toBeFocused();
  await d.getByTestId("edit-name").fill("dev-admin");
  await d.getByTestId("edit-save").click();
  await expect(d).toContainText("A profile with this name already exists");
  await d.getByTestId("edit-name").fill("jane");
  await shot(page, info, "rename-profile");
  await d.getByTestId("edit-save").click();

  const unlock = page.getByTestId("unlock-dialog");
  await expect(unlock).toContainText("Renaming dev-user needs the vault");
  await unlock.getByTestId("unlock-password").fill(PASSWORD);
  await unlock.getByTestId("unlock-submit").click();
  await expect(row(page, "jane").getByTestId("profile-details")).toContainText("Access keys (vault)");
  await expect(row(page, "dev-admin").getByTestId("profile-details")).toContainText("via jane");
  expect(await page.evaluate(() => window.__mkMock!.configText)).not.toContain("dev-user");
});

test("delete: blocked while a role uses it; deleting plain keys warns first", async ({ page }, info) => {
  await load(page);
  await menu(page, "personal", "menu-delete");
  const d = page.getByTestId("profile-delete-dialog");
  await expect(d.getByTestId("delete-blocked")).toContainText("ci-deployer, gov-audit use personal as source profile");
  await expect(d.getByTestId("delete-submit")).toBeDisabled();
  await shot(page, info, "delete-blocked");
  await page.keyboard.press("Escape");

  await menu(page, "old-keys", "menu-delete");
  await expect(d.getByTestId("delete-effects")).toContainText("deleted from the credentials file");
  await shot(page, info, "delete-profile");
  await d.getByTestId("delete-submit").click();
  await expect(row(page, "old-keys")).toHaveCount(0);
  expect((await mockLog(page)).credentialsText).not.toContain("old-keys");
});

test("change the vault password", async ({ page }, info) => {
  await load(page, "?autolock=never");
  await (await openVault(page)).getByTestId("vault-change-password").click();
  const d = page.getByTestId("password-dialog");
  await d.getByTestId("password-current").fill("not it");
  await d.getByTestId("password-next").fill("a brand new one");
  await expect(d.getByTestId("password-strength-label")).toHaveText("Strong");
  await d.getByTestId("password-save").click();
  await expect(d.getByTestId("password-error")).toHaveText("The current password is wrong.");
  await shot(page, info, "change-password");
  await d.getByTestId("password-current").fill(PASSWORD);
  await d.getByTestId("password-save").click();
  await expect(d).toBeHidden();
  await expect((await openVault(page)).getByTestId("vault-status")).toHaveText("Unlocked");

  await (await openVault(page)).getByTestId("vault-lock").click();
  await (await openVault(page)).getByTestId("vault-unlock").click();
  await page.getByTestId("unlock-password").fill(PASSWORD);
  await page.getByTestId("unlock-submit").click();
  await expect(page.getByTestId("unlock-error")).toBeVisible();
  await page.getByTestId("unlock-password").fill("a brand new one");
  await page.getByTestId("unlock-submit").click();
  await expect((await openVault(page)).getByTestId("vault-status")).toHaveText("Unlocked");
});
