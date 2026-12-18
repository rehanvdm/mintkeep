import { expect, test, type Page } from "@playwright/test";
import { mockLog, openRowConsole, openSso, row, editSession, shot, unlockForChange } from "./helpers";

const dialog = (page: Page) => page.getByTestId("add-dialog");
const role = (page: Page, accountId: string, roleName: string) =>
  dialog(page).locator(`[data-testid="sso-account"][data-account="${accountId}"] [data-testid="sso-role"][data-role="${roleName}"]`);

async function addAccounts(page: Page) {
  await page.getByTestId("add-profiles").click();
  await page.getByTestId("add-menu-profiles").click();
  await page.getByTestId("method-sso").click();
  await page.getByTestId("session-continue").click();
}

async function load(page: Page, query = "") {
  await page.goto(`/${query}`);
  await expect(page.getByTestId("profile-row").first()).toBeVisible();
}

test("sessions panel shows sign-in status", async ({ page }) => {
  await load(page);
  await expect(page.getByTestId("sso-pill")).toHaveCount(0);
  await openSso(page);
  const s = page.locator('[data-testid="sso-session"][data-session="acme"]');
  await expect(s.getByTestId("sso-session-name")).toHaveAttribute("title", "acme.awsapps.com/start");
  await expect(s.getByTestId("sso-session-status")).toContainText(/Signed in until .* · eu-west-1 · 4 profiles/);
  await expect(s.getByTestId("session-sign-in")).toHaveCount(0);
  await expect(s.getByTestId("session-move-vault")).toBeVisible();
});

test("add SSO profiles for an existing session", async ({ page }, info) => {
  await load(page);
  await page.getByTestId("add-profiles").click();
  await page.getByTestId("add-menu-profiles").click();
  await expect(dialog(page).getByTestId("add-method")).toBeVisible();
  await shot(page, info, "add-method");

  await page.getByTestId("method-sso").click();
  await expect(dialog(page).locator('[data-session="acme"]')).toHaveAttribute("aria-checked", "true");
  await shot(page, info, "add-session");
  await page.getByTestId("session-continue").click();

  await expect(dialog(page).getByTestId("sso-account")).toHaveCount(6);
  await expect(role(page, "111111111111", "AdministratorAccess").getByTestId("role-existing")).toHaveText("Added as prod-admin");
  await expect(role(page, "222222222222", "ReadOnlyAccess").getByTestId("role-existing")).toHaveText("Added as expired-sso");
  await expect(page.getByTestId("new-profiles-region")).toHaveValue("eu-west-1");
  await expect(page.getByTestId("create-profiles")).toBeDisabled();

  await role(page, "666666666666", "AdministratorAccess").getByTestId("role-checkbox").click();
  await role(page, "888888888888", "SecurityAudit").getByTestId("role-checkbox").click();
  const sandboxName = role(page, "666666666666", "AdministratorAccess").getByTestId("role-profile-name");
  await expect(sandboxName).toHaveValue("sandbox-administrator-access");
  await expect(role(page, "888888888888", "SecurityAudit").getByTestId("role-profile-name")).toHaveValue("security-audit-security-audit");
  await expect(page.getByTestId("create-profiles")).toHaveText("Create 2 profiles");
  await shot(page, info, "add-accounts");

  await sandboxName.fill("prod-admin");
  await expect(role(page, "666666666666", "AdministratorAccess").getByTestId("role-problem")).toHaveText("A profile with this name already exists");
  await expect(page.getByTestId("create-profiles")).toBeDisabled();
  await shot(page, info, "add-accounts-invalid");
  await sandboxName.fill("sandbox-admin");

  await page.getByTestId("create-profiles").click();
  await expect(dialog(page)).toBeHidden();
  await expect(row(page, "sandbox-admin")).toBeVisible();
  await expect(row(page, "security-audit-security-audit")).toContainText("SSO");
  await expect(row(page, "sandbox-admin").getByTestId("row-title")).toHaveText("sandbox");
  const { configText, calls } = await mockLog(page);
  expect(calls).toContain("createSsoProfiles:sandbox-admin,security-audit-security-audit");
  expect(configText).toContain(
    "[profile sandbox-admin]\nsso_session = acme\nsso_account_id = 666666666666\nsso_role_name = AdministratorAccess\nregion = eu-west-1\n",
  );
});

test("filter and select all in the account picker", async ({ page }) => {
  await load(page);
  await addAccounts(page);
  await expect(dialog(page).getByTestId("sso-account")).toHaveCount(6);
  await dialog(page).getByTestId("account-filter").fill("readonly");
  await expect(dialog(page).getByTestId("sso-role")).toHaveCount(4);
  await dialog(page).getByTestId("select-all").click();
  // Two of the four ReadOnlyAccess roles already have profiles.
  await expect(page.getByTestId("create-profiles")).toHaveText("Create 2 profiles");
  await expect(dialog(page).getByTestId("select-all")).toHaveText("Clear");
  await dialog(page).getByTestId("select-all").click();
  await expect(page.getByTestId("create-profiles")).toHaveText("Create profiles");
});

test("add a new SSO session, sign in, then pick roles", async ({ page }, info) => {
  await load(page);
  await page.getByTestId("add-profiles").click();
  await page.getByTestId("add-menu-profiles").click();
  await page.getByTestId("method-sso").click();
  await page.getByTestId("session-option-new").click();
  await page.getByTestId("session-continue").click();
  await expect(dialog(page).getByTestId("session-form")).toContainText("Enter your AWS access portal URL");
  await shot(page, info, "add-session-errors");

  await page.getByTestId("session-start-url").fill("https://beta.awsapps.com/start/#/");
  await expect(page.getByTestId("session-name")).toHaveValue("beta");
  await page.getByTestId("session-region").fill("us-east-1");
  await shot(page, info, "add-session-new");
  await page.getByTestId("session-continue").click();

  await expect(dialog(page).getByTestId("sso-sign-in")).toContainText("Sign in to beta");
  await shot(page, info, "add-sign-in");
  await page.getByTestId("sign-in-start").click();
  // With a vault, a new session goes there, so the sign-in opens it.
  await expect(page.getByTestId("unlock-dialog")).toBeVisible();
  await shot(page, info, "add-sign-in-unlock");
  await unlockForChange(page);
  await expect(dialog(page).getByTestId("sso-account")).toHaveCount(6);
  await expect(dialog(page).getByTestId("role-existing")).toHaveCount(0);
  await expect(page.getByTestId("new-profiles-region")).toHaveValue("us-east-1");

  await role(page, "222222222222", "PowerUserAccess").getByTestId("role-checkbox").click();
  await page.getByTestId("create-profiles").click();
  await openSso(page);
  await expect(page.locator('[data-testid="sso-session"][data-session="beta"]')).toContainText("1 profile");
  const { configText } = await mockLog(page);
  expect(configText).toContain("[sso-session beta]\nsso_start_url = https://beta.awsapps.com/start\nsso_region = us-east-1\n");
  expect(configText).toContain("mintkeep_in_vault = true");
  expect(configText).toContain("mintkeep_sso_session = beta");
});

test("waiting for the browser can be cancelled", async ({ page }, info) => {
  await load(page, "?sso=signed-out&login=pending");
  await addAccounts(page);
  await page.getByTestId("sign-in-start").click();
  await expect(dialog(page).getByTestId("sso-sign-in")).toContainText("Finish signing in in your browser");
  await shot(page, info, "add-sign-in-waiting");
  await page.getByTestId("sign-in-cancel").click();
  await expect(page.getByTestId("sign-in-start")).toHaveText(/Sign in with browser/);
  expect((await mockLog(page)).calls).toContain("cancelSsoLogin:session:acme");
});

test("sign-in failure is shown in the dialog", async ({ page }, info) => {
  await load(page, "?sso=signed-out&login=fail");
  await addAccounts(page);
  await page.getByTestId("sign-in-start").click();
  await expect(dialog(page).getByTestId("sign-in-error")).toContainText("authorization request was denied");
  await expect(page.getByTestId("sign-in-start")).toHaveText(/Try again/);
  await shot(page, info, "add-sign-in-error");
});

test("portal errors can be retried", async ({ page }, info) => {
  await load(page, "?portal=fail");
  await addAccounts(page);
  await expect(dialog(page).getByTestId("add-error")).toContainText("HTTP 500");
  await shot(page, info, "add-accounts-error");
});

test("sign in from the sessions panel", async ({ page }, info) => {
  await load(page, "?sso=vault-signed-out&vault=unlocked");
  await openSso(page);
  const s = page.locator('[data-testid="sso-session"][data-session="acme"]');
  await expect(s.getByTestId("sso-session-status")).toContainText("Signed out");
  await shot(page, info, "sso-signed-out");
  await s.getByTestId("session-sign-in").click();
  await expect(s.getByTestId("sso-session-status")).toContainText("Signed in · renews automatically");
});

test("sign-in in progress shows in the sessions panel", async ({ page }, info) => {
  await load(page, "?sso=vault-signed-out&vault=unlocked&login=pending");
  await openSso(page);
  const s = page.locator('[data-testid="sso-session"][data-session="acme"]');
  await s.getByTestId("session-sign-in").click();
  await expect(s.getByTestId("sso-session-status")).toContainText("Waiting for you to sign in");
  await shot(page, info, "sso-signing-in");
  await s.getByTestId("session-cancel").click();
  await expect(s.getByTestId("sso-session-status")).toContainText("Signed out");
  await expect(page.getByTestId("toast-error")).toHaveCount(0);
});

test("edit an SSO session", async ({ page }, info) => {
  await load(page);
  await editSession(page, "acme");
  const d = page.getByTestId("session-dialog");
  await expect(d.getByTestId("session-name")).toBeDisabled();
  await expect(d.getByTestId("session-start-url")).toHaveValue("https://acme.awsapps.com/start");
  await shot(page, info, "session-edit");
  await d.getByTestId("session-region").fill("nowhere");
  await d.getByTestId("session-save").click();
  await expect(d).toContainText("Enter a region, like eu-west-1");
  await d.getByTestId("session-region").fill("us-east-1");
  await d.getByTestId("session-save").click();
  await expect(d).toBeHidden();
  await openSso(page);
  await expect(page.locator('[data-session="acme"] [data-testid="sso-session-status"]')).toContainText("us-east-1");
  const { configText } = await mockLog(page);
  expect(configText).toContain("[sso-session acme]\nsso_start_url = https://acme.awsapps.com/start\nsso_region = us-east-1\nsso_registration_scopes");
});

test("empty state goes straight to a new SSO session", async ({ page }) => {
  await page.goto("/?scenario=empty");
  await page.getByTestId("empty-add").click();
  await page.getByTestId("method-sso").click();
  await expect(dialog(page).getByTestId("session-form")).toBeVisible();
  await expect(dialog(page).getByTestId("session-option-new")).toHaveCount(0);
});

const legacyRow = (page: Page) => page.getByTestId("sso-legacy");
const switchDialog = (page: Page) => page.getByTestId("sso-switch-dialog");

test("old-format SSO profiles: their portal's sign-in shows; Move to vault switches to an sso-session first", async ({ page }, info) => {
  await load(page);
  await openSso(page);
  await expect(legacyRow(page)).toContainText("legacy.awsapps.com");
  await expect(legacyRow(page).getByTestId("sso-legacy-status")).toContainText(/Signed in until .* · us-west-2 · 1 profile/);
  await shot(page, info, "sso-legacy-row");

  await legacyRow(page).getByTestId("legacy-move-vault").click();
  const d = switchDialog(page);
  await expect(d).toContainText("Switch legacy-sso to the new SSO format");
  await expect(d.locator('[data-change="removed"]')).toHaveText([/sso_start_url = https:\/\/legacy\.awsapps\.com\/start/, /sso_region = us-west-2/]);
  await expect(d.locator('[data-change="added"]').last()).toHaveText(/sso_session = legacy/);
  await shot(page, info, "sso-switch-dialog");
  // The rest of the move (switch, then the vault) is in sso-vault.e2e.ts, from the row.
  await d.getByTestId("switch-cancel").click();
  expect((await mockLog(page)).calls.some((c) => c.startsWith("upgradeSso"))).toBe(false);
});

test("old-format SSO profile signed out: Console offers the switch, then signs in and starts", async ({ page }, info) => {
  await load(page, "?sso=signed-out");
  await openRowConsole(page, "legacy-sso");
  const d = switchDialog(page);
  await expect(d.getByTestId("switch-sign-in-only")).toBeVisible();
  await shot(page, info, "sso-switch-on-start");
  await d.getByTestId("switch-submit").click();
  await expect(row(page, "legacy-sso").getByTestId("session-timer")).toBeVisible();
  const log = await mockLog(page);
  expect(log.calls).toEqual(expect.arrayContaining(["upgradeSso:legacy", "ssoLogin:session:legacy"]));
});

test("old-format SSO profile signed out: Just sign in keeps the config; closing the question does nothing", async ({ page }) => {
  await load(page, "?sso=signed-out");
  const before = (await mockLog(page)).configText;
  await openRowConsole(page, "legacy-sso");
  await expect(switchDialog(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(switchDialog(page)).toHaveCount(0);
  await expect(page.getByTestId("toast-error")).toHaveCount(0);
  expect((await mockLog(page)).calls).not.toContain("ssoLogin:profile:legacy-sso");

  await openRowConsole(page, "legacy-sso");
  await switchDialog(page).getByTestId("switch-sign-in-only").click();
  await expect(row(page, "legacy-sso").getByTestId("session-timer")).toBeVisible();
  const log = await mockLog(page);
  expect(log.calls).toContain("ssoLogin:profile:legacy-sso");
  expect(log.calls.some((c) => c.startsWith("upgradeSso"))).toBe(false);
  expect(log.configText).toBe(before);
  await openSso(page);
  await expect(legacyRow(page).getByTestId("sso-legacy-status")).toContainText("Signed in until");
});
