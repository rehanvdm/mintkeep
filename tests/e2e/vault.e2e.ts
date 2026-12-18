import { expect, test, type Page } from "@playwright/test";
import contents from "../fixtures/vault-contents.json" with { type: "json" };
import { mockLog, openSettings, openVault, row, shot, openRowConsole } from "./helpers";

const PASSWORD = "1234";
const KEYS = { id: "AKIAFIXTUREFAKE00006", secret: "fixture-fake-secret-value-0006" };

async function load(page: Page, query = "") {
  await page.goto(`/${query}`);
  await expect(page.getByTestId("profile-row").first()).toBeVisible();
}

async function unlock(page: Page, password = PASSWORD) {
  const d = page.getByTestId("unlock-dialog");
  await d.getByTestId("unlock-password").fill(password);
  await d.getByTestId("unlock-submit").click();
}

test("vault panel, the default: asks every time, no unlock button; sessions can be forgotten", async ({ page }, info) => {
  await load(page);
  const panel = await openVault(page);
  await expect(panel.getByTestId("vault-status")).toHaveText("Asks for the password each time");
  await expect(panel.getByTestId("vault-details")).toContainText("Keys are decrypted only to make temporary credentials");
  await expect(panel.getByTestId("vault-unlock")).toHaveCount(0);
  await expect(panel.getByTestId("settings-lock")).toHaveValue("0");
  await shot(page, info, "vault-each-use");
  await page.keyboard.press("Escape");
  await page.getByTestId("vault-button").click();
  await expect(panel.getByTestId("vault-status")).toBeVisible();
  await page.keyboard.press("Escape");

  // A role on top: password, then MFA; the key is dropped, the 12-hour session stays.
  await openRowConsole(page, "dev-admin");
  await unlock(page);
  await page.getByTestId("mfa-dialog").getByTestId("mfa-code").pressSequentially("123456");
  await expect.poll(async () => (await mockLog(page)).opened).toHaveLength(1);
  await openVault(page);
  await expect(panel.getByTestId("vault-status")).toHaveText("Asks for the password each time");
  // The role's own hour and dev-user's 12-hour session (each row shows its own timer).
  await expect(panel.getByTestId("vault-details")).toContainText("2 active sessions");
  await shot(page, info, "vault-each-use-session");
  await panel.getByTestId("vault-forget").click();
  await expect(panel.getByTestId("vault-details")).toContainText("Keys are decrypted only");
  await expect(panel.getByTestId("vault-forget")).toHaveCount(0);
});

test("vault panel: locked, unlock by hand, wrong password, lock again", async ({ page }, info) => {
  await load(page, "?autolock=never");
  await expect(page.getByTestId("cli-tool-notice")).toContainText("1 vault profile");
  const panel = await openVault(page);
  await expect(panel.getByTestId("vault-status")).toHaveText("Locked");
  await expect(panel.getByTestId("vault-details")).toContainText("1 profile");
  // "When you quit" must not read as "after each use" (null isn't 0).
  await expect(panel.getByTestId("settings-lock").locator("option:checked")).toHaveText("When you quit");
  await shot(page, info, "vault-locked");

  await panel.getByTestId("vault-unlock").click();
  const d = page.getByTestId("unlock-dialog");
  await expect(d).toContainText("Enter your vault password");
  await expect(d.getByTestId("unlock-password")).toBeFocused();
  await expect(d.getByTestId("unlock-lock").locator("option:checked")).toHaveText("When you quit");
  await shot(page, info, "unlock");
  await unlock(page, "not the password");
  await expect(d.getByTestId("unlock-error")).toHaveText("That password is wrong.");
  await shot(page, info, "unlock-error");
  await unlock(page);
  await expect(d).toBeHidden();
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId("vault-status")).toHaveText("Unlocked");
  await expect(panel.getByTestId("vault-details")).toHaveText("Stays unlocked until you lock it · 1 profile");

  await panel.getByTestId("settings-lock").selectOption({ label: "After 1 hour" });
  await expect.poll(async () => (await mockLog(page)).calls).toContain("setAutoLock:60");
  await expect(panel.getByTestId("vault-locks-in")).toHaveText(/^Locks in (59m|1h) ·/);
  await openSettings(page, "aws");
  await expect(panel.getByTestId("settings-cli-tool-status")).toContainText("Not installed");
  await panel.getByTestId("settings-cli-tool-install").click();
  await expect(panel.getByTestId("settings-cli-tool-status")).toContainText("Installed");
  await expect(page.getByTestId("cli-tool-notice")).toHaveCount(0);
  await openVault(page);
  await shot(page, info, "vault-unlocked");
  await panel.getByTestId("vault-lock").click();
  await expect(panel.getByTestId("vault-status")).toHaveText("Locked");
});

test("header lock: unlocks, then locks", async ({ page }, info) => {
  await load(page, "?autolock=60");
  const lock = page.getByTestId("vault-button");
  await expect(lock).toHaveAccessibleName("Vault locked. Click to unlock.");
  await shot(page, info, "header-locked");
  await lock.click();
  await unlock(page);
  await expect(lock).toHaveAccessibleName(/^Vault unlocked, locks in (59m|1h)\. Click to lock\.$/);
  await page.getByTestId("settings-button").hover();
  await expect(page.getByTestId("tooltip")).toHaveText("Settings");
  await lock.hover();
  await expect(page.getByTestId("tooltip")).toContainText("Vault unlocked, locks in");
  await shot(page, info, "header-unlocked");
  await lock.click();
  await expect(lock).toHaveAccessibleName("Vault locked. Click to unlock.");
});

test("role on a vault profile: console asks to unlock, then for MFA, then opens", async ({ page }, info) => {
  await load(page);
  await openRowConsole(page, "dev-admin");
  const unlockDialog = page.getByTestId("unlock-dialog");
  await expect(unlockDialog).toContainText("Signing in to the console as dev-admin");
  await unlock(page);

  const mfa = page.getByTestId("mfa-dialog");
  await expect(mfa.getByTestId("mfa-device")).toHaveText("777777777777 · user-00003");
  await expect(mfa.getByTestId("mfa-code")).toBeFocused();
  await shot(page, info, "mfa-prompt");
  await mfa.getByTestId("mfa-code").pressSequentially("999999");
  await expect(mfa.getByTestId("mfa-error")).toContainText("wrong or has expired");
  await expect(mfa.getByTestId("mfa-code")).toHaveValue("");
  await shot(page, info, "mfa-error");
  await mfa.getByTestId("mfa-code").pressSequentially("123456");
  await expect(mfa).toBeHidden();
  await expect.poll(async () => (await mockLog(page)).opened).toHaveLength(1);
  await expect((await openVault(page)).getByTestId("vault-details")).toContainText("2 active sessions");
  await page.keyboard.press("Escape");

  await openRowConsole(page, "dev-admin");
  await expect.poll(async () => (await mockLog(page)).opened).toHaveLength(2);
  await expect(mfa).toBeHidden();
});

test("the IAM user's own console sign-in needs only the unlock", async ({ page }) => {
  await load(page);
  await openRowConsole(page, "dev-user");
  await expect(page.getByTestId("unlock-dialog")).toContainText("Signing in to the console as dev-user needs the vault");
  await unlock(page);
  await expect.poll(async () => (await mockLog(page)).opened).toHaveLength(1);
  await expect(page.getByTestId("mfa-dialog")).toBeHidden();
});

test("a terminal's credential_process request can be denied", async ({ page }) => {
  await load(page, "?vault=unlocked");
  await page.evaluate(() => window.__mkMock!.requestCredentials("dev-user"));
  const mfa = page.getByTestId("mfa-dialog");
  await expect(mfa).toContainText("The AWS CLI asked for the credentials of dev-user");
  await mfa.getByTestId("mfa-cancel").click();
  await expect(mfa).toBeHidden();
  await expect.poll(async () => (await mockLog(page)).cliResults).toEqual(["cancelled"]);
  await openRowConsole(page, "dev-admin");
  await page.getByTestId("mfa-cancel").click();
  await expect(row(page, "dev-admin").getByTestId("open-cli")).toBeEnabled();
  await expect(page.getByTestId("toast-error")).toHaveCount(0);
});

test("add access keys: unlock, check with AWS, pick the MFA device, save", async ({ page }, info) => {
  await load(page);
  await page.getByTestId("add-profiles").click();
  await page.getByTestId("add-menu-profiles").click();
  await page.getByTestId("method-keys").click();
  const d = page.getByTestId("keys-dialog");
  await expect(d.getByTestId("keys-vault")).toBeVisible();
  await d.getByTestId("vault-password").fill(PASSWORD);
  await d.getByTestId("keys-vault-continue").click();

  await expect(d.getByTestId("keys-form")).toBeVisible();
  await d.getByTestId("keys-check").click();
  await expect(d.getByTestId("keys-form")).toContainText("Enter the access key ID");
  await d.getByTestId("keys-id").fill("AKIAFIXTUREINVALID06");
  await d.getByTestId("keys-secret").fill(KEYS.secret);
  await d.getByTestId("keys-check").click();
  await expect(d.getByTestId("keys-error")).toContainText("AWS doesn't accept these access keys");
  await shot(page, info, "add-keys-error");
  await d.getByTestId("keys-id").fill(KEYS.id);
  await shot(page, info, "add-keys");
  await d.getByTestId("keys-check").click();

  await expect(d.getByTestId("keys-details")).toBeVisible();
  await expect(d.getByTestId("keys-identity")).toContainText("arn:aws:iam::777777777777:user/user-00006");
  await expect(d.getByTestId("keys-name")).toHaveValue("user-00006");
  await expect(d.getByTestId("keys-region")).toHaveValue("eu-west-1");
  await expect(d.getByTestId("mfa-option")).toHaveAttribute("aria-checked", "true");
  await shot(page, info, "add-keys-details");
  await d.getByTestId("keys-name").fill("ops");
  await d.getByTestId("keys-save").click();

  await expect(d).toBeHidden();
  await expect(row(page, "ops")).toContainText("Access keys (vault)");
  await expect((await openSettings(page, "aws")).getByTestId("settings-cli-tool-status")).toContainText("Installed");
  const { configText } = await mockLog(page);
  expect(configText).toContain(
    "[profile ops]\ncredential_process = /Users/you/.local/bin/mintkeep credential-process --profile ops\nregion = eu-west-1\nmfa_serial = arn:aws:iam::777777777777:mfa/user-00006\n",
  );
  expect(configText).not.toContain(KEYS.secret);
});

test("first access keys create the vault", async ({ page }, info) => {
  await page.goto("/?scenario=empty");
  await page.getByTestId("empty-add").click();
  await page.getByTestId("method-keys").click();
  const d = page.getByTestId("keys-dialog");
  await expect(d).toContainText("Create your vault");
  await d.getByTestId("vault-password").fill("1234");
  await expect(d.getByTestId("password-strength")).toHaveAttribute("data-level", "weak");
  await d.getByTestId("vault-password").fill("long enough");
  await expect(d.getByTestId("password-strength")).toHaveAttribute("data-level", "fair");
  await expect(d.getByTestId("vault-key-section")).toContainText("Save it in your password manager");
  await d.getByTestId("password-visibility").click();
  await expect(d.getByTestId("vault-password")).toHaveAttribute("type", "text");
  await d.getByTestId("keys-vault-continue").click();
  await expect(d).toContainText("Save your vault key first");
  await expect(d.getByTestId("vault-key-value")).toHaveText(/^mintkeep_[0-9a-f]{8}_[0-9a-f]{64}$/);
  await d.getByTestId("vault-key-copy").click();
  await expect(d.getByTestId("vault-key-copy")).toHaveText("Copied");
  await shot(page, info, "add-keys-vault");
  await d.getByTestId("vault-key-saved").scrollIntoViewIfNeeded();
  await shot(page, info, "add-keys-vault-key");
  await d.getByTestId("vault-key-copy").click();
  await expect.poll(async () => (await mockLog(page)).copied?.at(-1) ?? "").toMatch(/^mintkeep_/);
  await d.getByTestId("vault-key-saved").click();
  await d.getByTestId("keys-vault-continue").click();
  await d.getByTestId("keys-id").fill("AKIAFIXTURENOMFA0006");
  await d.getByTestId("keys-secret").fill(KEYS.secret);
  await d.getByTestId("keys-check").click();
  await expect(d.getByTestId("mfa-option-none")).toHaveAttribute("aria-checked", "true");
  await expect(d.getByTestId("keys-region")).toHaveValue("us-east-1");
  await d.getByTestId("keys-save").click();
  // A new vault locks after 12 hours: it stays open once the keys are saved.
  await expect((await openVault(page)).getByTestId("vault-status")).toContainText("Unlocked");
});

test("GovCloud access keys: checked in GovCloud, region and MFA device there", async ({ page }, info) => {
  await load(page, "?vault=unlocked");
  await page.getByTestId("add-profiles").click();
  await page.getByTestId("add-menu-profiles").click();
  await page.getByTestId("method-keys").click();
  const d = page.getByTestId("keys-dialog");
  await d.getByTestId("keys-id").fill("AKIAFAKEGOVCLOUD0007");
  await d.getByTestId("keys-secret").fill(KEYS.secret);
  await d.getByTestId("keys-check").click();
  await expect(d.getByTestId("keys-error")).toContainText("GovCloud or China keys? Choose that partition.");
  await d.getByTestId("keys-partition").selectOption("aws-us-gov");
  await shot(page, info, "add-keys-govcloud");
  await d.getByTestId("keys-check").click();

  await expect(d.getByTestId("keys-identity")).toContainText("arn:aws-us-gov:iam::777777777777:user/user-d0007");
  await expect(d).toContainText("AWS GovCloud (US) account 7777-7777-7777");
  await expect(d.getByTestId("keys-region")).toHaveValue("us-gov-west-1");
  await d.getByTestId("keys-region").fill("eu-west-1");
  await d.getByTestId("keys-save").click();
  await expect(d).toContainText("These are AWS GovCloud (US) keys: pick a region there, like us-gov-west-1");
  await d.getByTestId("keys-region").fill("us-gov-east-1");
  await d.getByTestId("keys-save").click();
  await expect(d).toBeHidden();
  expect((await mockLog(page)).configText).toContain(
    "[profile user-d0007]\ncredential_process = /Users/you/.local/bin/mintkeep credential-process --profile user-d0007\nregion = us-gov-east-1\nmfa_serial = arn:aws-us-gov:iam::777777777777:mfa/user-d0007\n",
  );
});

test("add a role from a switch-role link", async ({ page }, info) => {
  await load(page);
  await page.getByTestId("add-profiles").click();
  await page.getByTestId("add-menu-profiles").click();
  await page.getByTestId("method-role").click();
  const d = page.getByTestId("role-dialog");
  await expect(d.getByTestId("role-source")).toHaveValue("dev-user");
  await d.getByTestId("role-input").fill("https://signin.aws.amazon.com/switchrole?roleName=ReadOnly&account=my-alias");
  await expect(d).toContainText("The link uses an account alias");
  await d.getByTestId("role-input").fill("https://signin.aws.amazon.com/switchrole?roleName=ReadOnly&account=777777777777&displayName=Dev%20Read");
  await expect(d.getByTestId("role-parsed")).toHaveText("ReadOnly in account 7777-7777-7777");
  await expect(d.getByTestId("role-name")).toHaveValue("dev-read-read-only");
  await expect(d.getByTestId("role-region")).toHaveValue("eu-west-1");
  await expect(d).toContainText("Uses the MFA session of dev-user");
  await shot(page, info, "add-role");
  await d.getByTestId("role-create").click();
  await expect(d).toBeHidden();
  await expect(row(page, "dev-read-read-only").getByTestId("profile-details")).toContainText("ReadOnly · via dev-user");
  expect((await mockLog(page)).configText).toContain(
    "[profile dev-read-read-only]\nmintkeep_role_arn = arn:aws:iam::777777777777:role/ReadOnly\nmintkeep_source_profile = dev-user\n" +
      "credential_process = mintkeep credential-process --profile dev-read-read-only\nregion = eu-west-1\n",
  );
});

test("back from the keys and role dialogs returns to the method list", async ({ page }) => {
  await load(page, "?vault=unlocked");
  await page.getByTestId("add-profiles").click();
  await page.getByTestId("add-menu-profiles").click();
  await page.getByTestId("method-role").click();
  await page.getByTestId("role-back").click();
  await expect(page.getByTestId("add-method")).toBeVisible();
  await page.getByTestId("method-keys").click();
  await expect(page.getByTestId("keys-form")).toBeVisible();
  await page.getByTestId("keys-back").click();
  await expect(page.getByTestId("add-method")).toBeVisible();
});

const FIXTURE_VAULT_KEY = contents.vaultKey;

test("create the vault with a vault key the user already has", async ({ page }, info) => {
  await page.goto("/?scenario=empty");
  await page.getByTestId("empty-add").click();
  await page.getByTestId("method-keys").click();
  const d = page.getByTestId("keys-dialog");
  await d.getByTestId("vault-password").fill("Abcdefgh1234");
  await expect(d.getByTestId("password-strength")).toHaveAttribute("data-level", "strong");
  await d.getByTestId("vault-key-existing").click();
  await d.getByTestId("vault-key-existing-input").fill("not a key");
  await d.getByTestId("keys-vault-continue").click();
  await expect(d).toContainText("A vault key looks like mintkeep_");
  await shot(page, info, "add-keys-vault-existing-key");
  await d.getByTestId("vault-key-existing-input").fill(FIXTURE_VAULT_KEY);
  await d.getByTestId("keys-vault-continue").click();
  await expect(d.getByTestId("keys-id")).toBeVisible();
});

test("this computer doesn't have the vault key: unlock asks for it", async ({ page }, info) => {
  await load(page, "?vault=key-needed");
  await openRowConsole(page, "dev-user");
  const d = page.getByTestId("unlock-dialog");
  await expect(d.getByTestId("vault-key-input")).toBeVisible();
  await d.getByTestId("unlock-password").fill(PASSWORD);
  await expect(d.getByTestId("unlock-submit")).toBeDisabled();
  await d.getByTestId("vault-key-input").fill(`mintkeep_00000002_${"2e".repeat(32)}`);
  await d.getByTestId("unlock-submit").click();
  await expect(d.getByTestId("unlock-error")).toHaveText("This vault key belongs to a different vault.");
  await shot(page, info, "unlock-vault-key");
  await d.getByTestId("vault-key-input").fill(FIXTURE_VAULT_KEY);
  await d.getByTestId("unlock-submit").click();
  await expect.poll(async () => (await mockLog(page)).opened).toHaveLength(1);
  const panel = await openVault(page);
  await expect(panel.getByTestId("settings-vault-key")).toContainText("Set once");
});

test("Settings → Vault: show the vault key, then change it", async ({ page }, info) => {
  await load(page);
  const panel = await openVault(page);
  await shot(page, info, "vault-settings-key");
  await panel.getByTestId("vault-show-key").click();
  const k = page.getByTestId("show-key-dialog");
  await k.getByTestId("show-key-password").fill("wrong");
  await k.getByTestId("show-key-submit").click();
  await expect(k.getByTestId("show-key-error")).toContainText("wrong");
  await k.getByTestId("show-key-password").fill(PASSWORD);
  await k.getByTestId("show-key-submit").click();
  await expect(k.getByTestId("show-key-value")).toHaveText(FIXTURE_VAULT_KEY);
  await shot(page, info, "vault-show-key");
  await k.getByTestId("show-key-done").click();

  await panel.getByTestId("vault-change-key").click();
  const c = page.getByTestId("change-key-dialog");
  await c.getByTestId("change-key-password").fill(PASSWORD);
  await c.getByTestId("change-key-save").click();
  await expect(c).toContainText("Save your new vault key first");
  await c.getByTestId("vault-key-saved").click();
  await shot(page, info, "vault-change-key");
  const newKey = await c.getByTestId("vault-key-value").textContent();
  await c.getByTestId("change-key-save").click();
  await expect(c).toBeHidden();
  expect((await mockLog(page)).calls).toContain("changeVaultKey");
  await panel.getByTestId("vault-show-key").click();
  await k.getByTestId("show-key-password").fill(PASSWORD);
  await k.getByTestId("show-key-submit").click();
  await expect(k.getByTestId("show-key-value")).toHaveText(newKey!);
  await k.getByTestId("show-key-done").click();
});

test("lost the password or vault key: start a new vault from Settings → Vault", async ({ page }, info) => {
  await load(page, "?vault=key-needed");
  const panel = await openVault(page);
  await panel.getByTestId("vault-lost").click();
  const r = page.getByTestId("reset-vault-dialog");
  await expect(r.getByTestId("reset-profiles")).toContainText("dev-user");
  await expect(r.getByTestId("reset-submit")).toBeDisabled();
  await r.getByTestId("reset-understood").click();
  await shot(page, info, "vault-reset");
  await r.getByTestId("reset-submit").click();
  await expect(r).toBeHidden();
  expect((await mockLog(page)).calls).toContain("resetVault");
  await expect(panel.getByTestId("vault-status")).toHaveText("Not set up");
});

