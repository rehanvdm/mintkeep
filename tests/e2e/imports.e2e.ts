import { expect, test } from "@playwright/test";
import { mockLog, openSettings, row, shot } from "./helpers";

test("one notice per tool; Granted: see what comes in, unlock, import; SSO asks for one sign-in", async ({ page }, info) => {
  await page.goto("/?imports=1");
  const notices = page.getByTestId("import-notice");
  await expect(notices).toHaveCount(3);
  await expect(notices.nth(1)).toContainText("From Granted:");
  await shot(page, info, "import-notices");

  await notices.nth(1).getByTestId("import-open").click();
  const d = page.getByTestId("import-dialog");
  await expect(d).toContainText("Import from Granted");
  await expect(d.getByTestId("import-item")).toHaveText([/gr-dev\s*SSO/, /gr-prod\s*SSO/, /gr-ops\s*Access keys into the vault/]);
  await expect(d.getByTestId("import-prompts")).toContainText("allow MintKeep to read 1 key from the keychain");
  await shot(page, info, "import-dialog");

  await d.getByTestId("import-submit").click();
  await expect(d).toContainText("Unlock the vault");
  await d.getByTestId("vault-password").fill("1234");
  await shot(page, info, "import-vault");
  await d.getByTestId("import-vault-continue").click();
  await expect(d).toBeHidden();
  await expect(page.getByTestId("toast-info").first()).toContainText("Imported 3 profiles from Granted");
  await expect(page.getByTestId("toast-info").first()).toContainText("Sign in to granted-co");
  await shot(page, info, "import-done");
  await expect(notices).toHaveCount(2);
  await expect(row(page, "gr-ops")).toContainText("Access keys (vault)");
  const { configText } = await mockLog(page);
  expect(configText).not.toContain("granted_sso");
  expect(configText).toContain("mintkeep_sso_session = granted-co");
});

test("Leapp: a SAML session stays with Leapp, with the reason; dismiss hides a notice, the import stays in Settings", async ({ page }, info) => {
  await page.goto("/?imports=1&vault=unlocked");
  const leapp = page.locator('[data-testid="import-notice"][data-source="leapp"]');
  await leapp.getByTestId("import-open").click();
  const d = page.getByTestId("import-dialog");
  await expect(d.getByTestId("import-skipped")).toContainText("lp-okta: MintKeep doesn't support SAML sign-in");
  await d.getByTestId("import-submit").click();
  await expect(d).toBeHidden();
  await expect(page.getByTestId("toast-error").first()).toContainText("Imported 4 profiles from Leapp");
  await page.locator('[data-testid="import-notice"][data-source="aws-vault"]').getByTestId("import-dismiss").click();
  const hide = page.getByTestId("import-hide-dialog");
  await expect(hide).toContainText("Hide the aws-vault notice?");
  await expect(hide).toContainText("Settings → General");
  await shot(page, info, "import-hide");
  await hide.getByTestId("import-hide-confirm").click();
  await expect(page.getByTestId("import-notice")).toHaveCount(1);
  const s = await openSettings(page, "general");
  await expect(s.getByTestId("settings-import")).toHaveCount(2);
  await shot(page, info, "settings-import");
  await s.locator('[data-testid="settings-import"][data-source="aws-vault"]').getByTestId("settings-import-open").click();
  await expect(d).toContainText("Import from aws-vault");
});

test("Export plain AWS files: warns, unlocks, writes both files, and the reminder lists them", async ({ page }, info) => {
  await page.goto("/");
  const s = await openSettings(page, "general");
  await expect(s.getByTestId("settings-imports")).toHaveCount(0);
  await s.getByTestId("export-plain-open").click();
  const d = page.getByTestId("export-plain-dialog");
  await expect(d.getByTestId("export-plain-keys")).toContainText("dev-user");
  await expect(d.getByTestId("export-plain-warning")).toContainText("Security risk");
  await shot(page, info, "export-plain");
  await d.getByTestId("export-plain-confirm").click();
  await expect(d).toContainText("Unlock the vault");
  await d.getByTestId("vault-password").fill("1234");
  await d.getByTestId("export-plain-unlock").click();
  await expect(d.getByTestId("export-plain-done")).toBeVisible();
  await expect(d.getByTestId("export-plain-files")).toContainText(".export");
  await shot(page, info, "export-plain-done");
  await d.getByTestId("export-plain-close").click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("backups-notice")).toContainText("2 copies");
  await shot(page, info, "export-plain-notice");
  const { backups } = await mockLog(page);
  const credentials = Object.entries(backups).find(([p]) => p.includes("credentials"))![1];
  expect(credentials).toContain("[dev-user]");
});

test("a row's Import from X imports just that profile; Leapp's profiles are rows too", async ({ page }, info) => {
  await page.goto("/?imports=1&vault=unlocked");
  await expect(row(page, "gr-ops").getByTestId("import-tool-row")).toHaveText("Import from Granted");
  await expect(row(page, "lp-user").getByTestId("import-tool-row")).toHaveText("Import from Leapp");
  await expect(row(page, "lp-user").getByTestId("profile-menu")).toHaveCount(0);
  await row(page, "lp-user").scrollIntoViewIfNeeded();
  await shot(page, info, "import-rows");
  await row(page, "gr-ops").getByTestId("import-tool-row").click();
  const d = page.getByTestId("import-dialog");
  await expect(d).toContainText("Import gr-ops from Granted");
  await expect(d.getByTestId("import-item")).toHaveText([/gr-ops/]);
  await d.getByTestId("import-submit").click();
  await expect(row(page, "gr-ops")).toContainText("Access keys (vault)");
  await expect(row(page, "gr-dev").getByTestId("import-tool-row")).toBeVisible();
  await expect(page.getByTestId("import-notice")).toHaveCount(3);
});
