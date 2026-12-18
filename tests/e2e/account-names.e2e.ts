import { expect, test, type Page } from "@playwright/test";
import { mockLog, openRowConsole, row, shot, unlockForChange } from "./helpers";

async function load(page: Page, query = "") {
  await page.goto(`/${query}`);
  await expect(page.getByTestId("profile-row").first()).toBeVisible();
}
const meta = async (page: Page) => JSON.parse((await mockLog(page)).metaText);
/** Pick a submenu item with the keyboard (a diagonal pointer path can close a submenu). */
async function choose(page: Page, testId: string) {
  await page.getByTestId(testId).first().focus();
  await page.keyboard.press("Enter");
}
const NUMBER = /\d{4}-\d{4}-\d{4}|\d{12}/;

test("no names yet: rows lead with the profile, never the account number; unnamed accounts ask once", async ({ page }, info) => {
  await load(page, "?groups=none");
  await expect(page.getByTestId("account-header")).toHaveCount(0);
  const shown = await page.locator('[data-testid="row-title"], [data-testid="row-profile"]').allTextContents();
  expect(shown.filter((t) => NUMBER.test(t))).toEqual([]);
  // One ask per account: prod-admin and prod-readonly share 1111…, so only the first row asks.
  await expect(row(page, "prod-admin").getByTestId("name-account")).toBeVisible();
  await expect(row(page, "prod-readonly").getByTestId("name-account")).toHaveCount(0);
  await expect(row(page, "tooling").getByTestId("name-account")).toHaveCount(0);
  await page.mouse.move(0, 0);
  await shot(page, info, "unnamed-accounts");
});

test("Name account → Look up fills the name from AWS; saving names every row of the account", async ({ page }, info) => {
  await load(page, "?groups=none");
  await row(page, "legacy-sso").getByTestId("name-account").click();
  const d = page.getByTestId("account-name-dialog");
  await expect(d).toContainText("Account 3333-3333-3333");
  await shot(page, info, "account-name-dialog");
  await d.getByTestId("account-name-lookup").click();
  await expect(d.getByTestId("account-name-input")).toHaveValue("shared-services");
  expect((await mockLog(page)).calls).toContain("lookupAccountName:legacy-sso");
  await shot(page, info, "account-name-looked-up");
  await d.getByTestId("account-name-save").click();
  await expect(d).toBeHidden();
  await expect(row(page, "legacy-sso").getByTestId("row-title")).toHaveText("shared-services");
  await expect(row(page, "legacy-sso").getByTestId("row-profile")).toHaveText("legacy-sso");
  await expect(row(page, "legacy-sso").getByTestId("name-account")).toHaveCount(0);
  expect((await meta(page)).accounts["333333333333"]).toEqual({ name: "shared-services" });
});

test("a bigger account named from its first row gets a header", async ({ page }) => {
  await load(page, "?groups=none");
  await row(page, "prod-admin").getByTestId("name-account").click();
  const d = page.getByTestId("account-name-dialog");
  await expect(d).toContainText("Shown for its 2 profiles: prod-admin, prod-readonly.");
  await d.getByTestId("account-name-input").fill("Production");
  await d.getByTestId("account-name-input").press("Enter");
  await expect(d).toBeHidden();
  const account = page.locator('[data-testid="account"][data-account="111111111111"]');
  await expect(account.getByTestId("account-title")).toHaveText("Production");
  await expect(account.getByTestId("row-title")).toHaveText(["prod-admin", "prod-readonly"]);
});

test("Look up denied says what's missing; a typed name still saves; Don't ask again stops asking", async ({ page }, info) => {
  await load(page, "?groups=none&account=deny");
  await row(page, "legacy-sso").getByTestId("name-account").click();
  const d = page.getByTestId("account-name-dialog");
  await d.getByTestId("account-name-lookup").click();
  await expect(d.getByTestId("field-error")).toContainText("account:GetAccountInformation");
  await shot(page, info, "account-name-denied");
  await d.getByTestId("account-name-save").click();
  await expect(d.getByTestId("account-name-error")).toHaveText("Type a name, or use Look up.");
  await d.getByTestId("account-name-input").fill("Legacy");
  await d.getByTestId("account-name-save").click();
  await expect(row(page, "legacy-sso").getByTestId("row-title")).toHaveText("Legacy");

  await row(page, "gov-audit").getByTestId("name-account").click();
  await d.getByTestId("account-name-skip").click();
  await expect(d).toBeHidden();
  await expect(row(page, "gov-audit").getByTestId("name-account")).toHaveCount(0);
  await expect(row(page, "gov-audit").getByTestId("row-title")).toHaveText("gov-audit");
  expect((await meta(page)).accounts["444444444444"]).toEqual({ name: "" });
});

test("Edit profile → Look up fills the account name", async ({ page }) => {
  await load(page, "?groups=none");
  await row(page, "legacy-sso").getByTestId("profile-menu").click();
  await page.getByTestId("menu-edit").click();
  const d = page.getByTestId("profile-edit-dialog");
  await d.getByTestId("details-account-lookup").click();
  await expect(d.getByTestId("details-account-name")).toHaveValue("shared-services");
});

test("⋯ → Copy …: profile name, export name and account ID go onto the clipboard", async ({ page }, info) => {
  await load(page);
  await row(page, "prod-admin").getByTestId("profile-menu").click();
  const items = page.getByTestId("profile-menu-content").getByRole("menuitem", { name: /^Copy/ });
  await expect(items).toHaveText([/Copy profile name\s*prod-admin/, /Copy account ID\s*111111111111/, "Copy env vars"]);
  await shot(page, info, "row-copy-menu");
  await choose(page, "menu-copy-account");
  await expect.poll(async () => (await mockLog(page)).copied.at(-1)).toBe("111111111111");
});

test("renaming to its own export name: the export field says so; clearing it lets the rename through", async ({ page }) => {
  await load(page);
  const openEdit = async () => {
    await row(page, "staging-dev").getByTestId("profile-menu").click();
    await page.getByTestId("menu-edit").click();
    return page.getByTestId("profile-edit-dialog");
  };
  let d = await openEdit();
  await d.getByTestId("advanced").locator("summary").click();
  await d.getByTestId("edit-export-as").fill("staging-tmp");
  await d.getByTestId("edit-save").click();
  await unlockForChange(page);
  await expect(d).toBeHidden();
  await openRowConsole(page, "staging-dev");
  await expect(row(page, "staging-dev").getByTestId("session-timer")).toBeVisible();
  await row(page, "staging-dev").getByTestId("profile-menu").click();
  await expect(page.getByTestId("menu-copy-export")).toContainText("Copy export name");
  await expect(page.getByTestId("menu-copy-export")).toContainText("staging-tmp");
  await page.keyboard.press("Escape");

  d = await openEdit();
  await d.getByTestId("edit-name").fill("staging-tmp");
  await expect(d.getByTestId("field-error").first()).toHaveText(
    "This profile's credentials are exported under that name. Change or clear the export name below first",
  );
  await expect(d.getByTestId("advanced-summary")).toHaveText("· exported as staging-tmp");
  await expect(d.getByTestId("edit-export-as")).toBeVisible();
  await d.getByTestId("edit-export-as").fill("");
  await expect(d.getByTestId("field-error")).toHaveCount(0);
  await d.getByTestId("edit-save").click();
  await unlockForChange(page);
  await expect(d).toBeHidden();
  await expect(row(page, "staging-tmp").getByTestId("row-title")).toHaveText("staging-tmp");
  const log = await mockLog(page);
  expect(log.configText).toContain("[profile staging-tmp]\nsso_session = acme");
  expect(log.configText).not.toContain("mintkeep_exported_from = staging-dev");
});
