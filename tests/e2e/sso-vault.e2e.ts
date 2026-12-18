import { expect, test, type Page } from "@playwright/test";
import { mockLog, openSso, row, shot } from "./helpers";

const config = async (page: Page) => (await mockLog(page)).configText;
const session = (page: Page, name: string) => page.locator(`[data-testid="sso-session"][data-session="${name}"]`);

test("an SSO profile moves its session to the vault and writes the SSO cache", async ({ page }, info) => {
  await page.goto("/?vault=unlocked");
  const r = row(page, "prod-admin");
  await expect(r.getByTestId("session-start")).toHaveCount(0);
  await expect(r.getByTestId("console-buttons")).toHaveCount(0);
  await r.getByTestId("move-sso-to-vault").click();

  const d = page.getByTestId("move-sso-dialog");
  await expect(d).toContainText("Move the acme SSO session to the vault?");
  await expect(d.getByTestId("move-sso-together")).toContainText("prod-admin uses the acme SSO session. Its 4 profiles share one sign-in, so they move together.");
  await expect(d).toContainText("Your AWS config changes like this for prod-admin.");
  await expect(d.getByTestId("move-sso-reason")).toContainText("The AWS CLI keeps your sign-in to acme in a plain-text file.");
  await expect(d.getByTestId("move-sso-targets")).toContainText("prod-admin");
  await expect(d.getByTestId("move-sso-delete-checkbox")).toHaveAttribute("data-state", "checked");
  await expect(d.locator('[data-testid="preview-line"][data-change="removed"]').first()).toContainText("sso_session");
  await shot(page, info, "move-sso-dialog");
  await d.getByRole("button", { name: "Cancel" }).click();
  expect(await config(page)).not.toContain("mintkeep_sso_session");

  await r.getByTestId("move-sso-to-vault").click();
  await d.getByTestId("move-sso-move").click();
  await expect(d).toBeHidden();
  await expect(page.getByTestId("toast-info").first()).toContainText("acme is in the vault");
  const text = await config(page);
  expect(text).toContain("mintkeep_in_vault = true");
  expect(text).toContain("[profile prod-admin]\nmintkeep_sso_session = acme\n");
  await expect(r.getByTestId("move-sso-to-vault")).toHaveCount(0);
  await expect(r.getByTestId("session-start")).toBeVisible();
  await expect(r.getByTestId("open-cli")).toBeEnabled();

  await openSso(page);
  const s = session(page, "acme");
  await expect(s.getByTestId("sso-session-vault")).toBeVisible();
  await s.getByTestId("session-menu").click();
  const menu = page.getByTestId("session-menu-content");
  await expect(s.getByTestId("session-move-vault")).toHaveCount(0);
  await expect(menu.getByTestId("session-move-out")).toHaveCount(0);
  await shot(page, info, "sso-session-vault-menu");
  await menu.getByTestId("session-write-cache").click();
  await expect.poll(() => config(page)).toContain("mintkeep_write_cache = true");
});

test("an old-format SSO profile switches to an sso-session first, then moves to the vault", async ({ page }) => {
  await page.goto("/?vault=unlocked");
  await row(page, "legacy-sso").getByTestId("move-sso-to-vault").click();
  const sw = page.getByTestId("sso-switch-dialog");
  await expect(sw.getByTestId("switch-cancel")).toBeVisible();
  await sw.getByTestId("switch-cancel").click();
  expect(await config(page)).not.toContain("[sso-session legacy]");

  await row(page, "legacy-sso").getByTestId("move-sso-to-vault").click();
  await sw.getByTestId("backup-checkbox").click();
  await sw.getByTestId("switch-submit").click();
  const d = page.getByTestId("move-sso-dialog");
  await expect(d).toContainText("Move the legacy SSO session to the vault?");
  await expect(d.getByTestId("move-sso-targets")).toContainText("legacy-sso");
  await expect(d.getByTestId("backup-existing")).toContainText("Copies you have (2)");
  await d.getByTestId("move-sso-move").click();
  await expect(d).toBeHidden();
  const text = await config(page);
  expect(text).toContain("[sso-session legacy]");
  expect(text).toContain("mintkeep_sso_session = legacy");
  const log = await mockLog(page);
  expect(log.calls).not.toContain("ssoLogin:session:legacy");
  expect(Object.values(log.backups).some((t) => t.includes("[profile legacy-sso]\nsso_start_url"))).toBe(true);
});

test("moving with the vault locked asks to unlock it first", async ({ page }, info) => {
  await page.goto("/");
  await row(page, "prod-admin").getByTestId("move-sso-to-vault").click();
  const d = page.getByTestId("move-sso-dialog");
  await d.getByTestId("move-sso-move").click();
  await expect(d).toContainText("Unlock the vault");
  await shot(page, info, "move-sso-unlock");
});
