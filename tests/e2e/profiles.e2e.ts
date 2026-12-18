import { expect, test } from "@playwright/test";
import { mockLog, row, shot, openRowConsole, signInUrl } from "./helpers";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("profile-row").first()).toBeVisible();
});

test("profile list: groups, one row per one-profile account, a header for bigger ones", async ({ page }, info) => {
  await expect(page.getByTestId("group-name")).toHaveText(["Acme", "Personal", "Ungrouped"]);
  const accounts = page.getByTestId("account");
  await expect(accounts).toHaveCount(9);
  await expect(accounts.first().getByTestId("account-header")).toContainText("Production");
  await expect(accounts.first().getByTestId("account-header")).not.toContainText("1111");
  await expect(accounts.first().getByTestId("profile-row")).toHaveCount(2);
  await expect(row(page, "legacy-sso").getByTestId("row-title")).toHaveText("legacy-sso");
  await expect(row(page, "legacy-sso").getByTestId("name-account")).toBeVisible();
  await expect(row(page, "tooling").getByTestId("profile-details")).toHaveText("Process · eu-west-1");
  await expect(row(page, "prod-admin").getByTestId("profile-details")).toHaveText("1111-1111-1111 · SSO · AdministratorAccess · eu-west-1");
  await expect(row(page, "ci-deployer").getByTestId("profile-details")).toHaveText("2222-2222-2222 · Role · ci-deployer · via personal · us-east-1");
  await expect(row(page, "dev-user").getByTestId("profile-details")).toContainText("Access keys (vault)");
  await expect(page.getByTestId("status-bar")).toHaveCount(0);
  await expect(page.getByTestId("mode-label")).toHaveText("Mock data");
  await shot(page, info, "profile-list");
});

test("slash opens the palette", async ({ page }) => {
  await page.locator("body").press("/");
  await expect(page.getByTestId("palette-input")).toBeFocused();
});

test("open console for an SSO profile", async ({ page }, info) => {
  await openRowConsole(page, "prod-admin");
  await expect.poll(async () => (await mockLog(page)).opened).toHaveLength(1);
  const { opened } = await mockLog(page);
  expect(opened).toHaveLength(1);
  const url = signInUrl(opened[0]!);
  expect(url.hostname).toBe("signin.aws.amazon.com");
  expect(url.searchParams.get("SigninToken")).toBe("mock-token");
  expect(url.searchParams.get("Destination")).toBe("https://console.aws.amazon.com/console/home?region=eu-west-1");
  await shot(page, info, "console-opened");
});

test("expired SSO session: signs in by itself (no error, no extra click), then the console opens", async ({ page }) => {
  await openRowConsole(page, "expired-sso");
  await expect(page.getByTestId("toast-info").filter({ hasText: "Signing in to acme" })).toBeVisible();
  await expect.poll(async () => (await mockLog(page)).opened).toHaveLength(1);
  await expect(page.getByTestId("toast-error")).toHaveCount(0);
  const log = await mockLog(page);
  expect(log.calls.filter((c) => c.startsWith("ssoLogin:"))).toEqual(["ssoLogin:session:acme"]);
  expect(log.opened).toHaveLength(1);
});

test("expired SSO session: a failed sign-in says why and opens nothing", async ({ page }, info) => {
  await page.goto("/?login=fail");
  await openRowConsole(page, "expired-sso");
  const toast = page.getByTestId("toast-error");
  await expect(toast).toContainText("Couldn't open the console for expired-sso");
  await expect(toast).toContainText("authorization request was denied");
  expect((await mockLog(page)).opened).toEqual([]);
  await shot(page, info, "console-error");
});

test("plain-text access keys offer Move to vault; vault keys can open the console", async ({ page }) => {
  await expect(row(page, "personal").getByTestId("move-to-vault")).toBeVisible();
  await expect(row(page, "old-keys").getByTestId("open-cli")).toHaveCount(0);
  await expect(row(page, "tooling").getByTestId("open-cli")).toBeEnabled();
  await expect(row(page, "dev-user").getByTestId("open-cli")).toBeEnabled();
});
