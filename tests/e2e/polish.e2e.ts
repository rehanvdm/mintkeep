import { expect, test, type Page } from "@playwright/test";
import { mockLog, openSettings, row, shot } from "./helpers";

async function start(page: Page, query = "") {
  await page.goto(`/${query}`);
  await expect(page.getByTestId("profile-row").first()).toBeVisible();
}

test("copy env vars: credentials go to the clipboard only, without a popup", async ({ page }, info) => {
  await start(page);
  await row(page, "staging-dev").getByTestId("profile-menu").click();
  await expect(page.getByTestId("menu-env")).toBeVisible();
  await shot(page, info, "profile-menu-env");
  await page.getByTestId("menu-env").click();
  await expect.poll(async () => (await mockLog(page)).copied).toHaveLength(1);
  await shot(page, info, "env-copied");
  const [text] = (await mockLog(page)).copied;
  expect(text).toContain("export AWS_ACCESS_KEY_ID='ASIAMOCKFAKE00000001'");
  expect(text).toContain("export AWS_REGION='us-east-1'");
  expect(await page.content()).not.toContain("mock-fake-secret");

  await page.keyboard.press("Escape");
  await row(page, "old-keys").getByTestId("profile-menu").click();
  await expect(page.getByTestId("menu-edit")).toBeVisible();
  await expect(page.getByTestId("menu-env")).toHaveCount(0);
});

test("copy env vars for a vault user asks to unlock and for MFA, then copies a session", async ({ page }) => {
  await start(page, "?shell=powershell");
  await row(page, "dev-user").getByTestId("profile-menu").click();
  await page.getByTestId("menu-env").click();
  const unlock = page.getByTestId("unlock-dialog");
  await unlock.getByTestId("unlock-password").fill("1234");
  await unlock.getByTestId("unlock-submit").click();
  await page.getByTestId("mfa-dialog").getByTestId("mfa-code").pressSequentially("123456");
  await expect.poll(async () => (await mockLog(page)).copied).toHaveLength(1);
  const [text] = (await mockLog(page)).copied;
  expect(text).toContain('$Env:AWS_ACCESS_KEY_ID = "ASIASESSFAKE0000001"');
  expect(text).not.toContain("AKIA");
});

test("copy env vars: an expired SSO session signs in first, then copies", async ({ page }) => {
  await start(page);
  await row(page, "expired-sso").getByTestId("profile-menu").click();
  await page.getByTestId("menu-env").click();
  await expect(page.getByTestId("toast-info").filter({ hasText: "Signing in to" })).toBeVisible();
  await expect.poll(async () => (await mockLog(page)).copied).toHaveLength(1);
  await expect(page.getByTestId("toast-error")).toHaveCount(0);
});

test("settings: env-vars format, global shortcut, updates", async ({ page }, info) => {
  await start(page, "?hotkey=on");
  const d = await openSettings(page, "terminal");
  await d.getByTestId("settings-env-shell").selectOption("fish");
  await expect.poll(async () => (await mockLog(page)).calls).toContain('saveSettings:{"envShell":"fish"}');

  await openSettings(page, "general");
  const hotkey = d.getByTestId("hotkey-input");
  await expect(hotkey).toContainText("Space");
  await hotkey.click();
  await expect(hotkey).toHaveText("Press a shortcut…");
  await page.keyboard.press("Shift+KeyK");
  await expect(d.getByTestId("hotkey-hint")).toBeVisible();
  await page.keyboard.press("Alt+KeyK");
  await expect.poll(async () => (await mockLog(page)).calls).toContain('saveSettings:{"hotkey":"Alt+K"}');
  await expect(hotkey).toContainText("K");
  await shot(page, info, "settings-shortcuts");
  await d.getByTestId("hotkey-off").click();
  await expect(hotkey).toHaveText("Off");

  await openSettings(page, "about");
  await expect(d.getByTestId("update-status")).toHaveText("Version 0.1.0.");
  await d.getByTestId("update-check").click();
  await expect(d.getByTestId("update-status")).toContainText("Version 0.1.0 is the latest. Checked at");
});

test("a hotkey another app has: reported, and a new one is refused too", async ({ page }, info) => {
  await start(page, "?hotkey=taken");
  const d = await openSettings(page);
  await expect(d.getByTestId("settings-nav-general").getByTestId("settings-nav-attention")).toBeVisible();
  await expect(d.getByTestId("hotkey-problem")).toContainText("Another app already uses this shortcut");
  await expect(d.getByTestId("hotkey-input")).toContainText("Space");
  await d.getByTestId("hotkey-input").click();
  await page.keyboard.press("Control+Alt+KeyJ");
  await expect(d.getByTestId("settings-error")).toContainText("Another app already uses that shortcut");
  await shot(page, info, "settings-hotkey-taken");
});

test("updates: found, downloaded, restart from the header pill", async ({ page }, info) => {
  await start(page, "?update=available");
  await expect(page.getByTestId("update-ready")).toHaveCount(0);
  const d = await openSettings(page, "about");
  await d.getByTestId("update-check").click();
  await expect(d.getByTestId("update-status")).toHaveText(/Checking for updates…|Downloading version 0\.2\.0…/);
  await expect(d.getByTestId("update-status")).toHaveText("Version 0.2.0 is ready. Restarting locks the vault.");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("update-ready")).toHaveText("Version 0.2.0 ready");
  await shot(page, info, "update-ready");
  await openSettings(page, "general");
  await page.keyboard.press("Escape");
  await page.getByTestId("update-ready").click();
  await expect(d.getByTestId("settings-page-title")).toHaveText("About");
  await expect(d.getByTestId("settings-nav-about").getByTestId("settings-nav-attention")).toBeVisible();
  await d.getByTestId("update-install").click();
  await expect.poll(async () => (await mockLog(page)).installs).toBe(1);
});

test("updates: a failed check and an unsupported build", async ({ page }, info) => {
  await start(page, "?update=error");
  await openSettings(page, "about");
  await page.getByTestId("update-check").click();
  await expect(page.getByTestId("update-status")).toHaveText("Couldn't check for updates: The update server didn't answer (HTTP 503).");
  await shot(page, info, "settings-update-error");

  await start(page, "?update=none");
  await openSettings(page, "about");
  await expect(page.getByTestId("update-status")).toHaveText("Version 0.1.0. This build doesn't update itself.");
  await expect(page.getByTestId("update-check")).toHaveCount(0);
});

test("import from the old CloudGlance: unlock, old password, keys into the vault and bookmarks into ours", async ({ page }, info) => {
  await start(page, "?legacy=1");
  const notice = page.getByTestId("legacy-notice");
  await expect(notice).toContainText("2 profiles with encrypted keys and 8 bookmarks");
  await expect(row(page, "old-ops").getByTestId("legacy-row-import")).toBeVisible();
  await expect(row(page, "old-ops").getByTestId("open-cli")).toHaveCount(0);
  await shot(page, info, "legacy-notice");
  await row(page, "old-ops").scrollIntoViewIfNeeded();
  await shot(page, info, "legacy-rows");
  await page.evaluate(() => document.querySelector("main")!.scrollTo(0, 0));

  await notice.getByTestId("legacy-import").click();
  const d = page.getByTestId("legacy-dialog");
  await expect(d).toContainText("Unlock the vault");
  await d.getByTestId("vault-password").fill("1234");
  await d.getByTestId("legacy-vault-continue").click();
  await expect(d.getByTestId("legacy-profiles")).toContainText("old-ops, old-ci");
  await expect(d.getByTestId("legacy-password")).toBeFocused();
  await d.getByTestId("legacy-submit").click();
  await expect(d).toContainText("Enter the old app's master password");
  await d.getByTestId("legacy-password").fill("not it");
  await d.getByTestId("legacy-submit").click();
  await expect(d.getByTestId("legacy-error")).toHaveText("That isn't the old app's master password.");
  await shot(page, info, "legacy-import-error");
  await d.getByTestId("legacy-password").fill("old-fixture-pw");
  await shot(page, info, "legacy-import");
  await d.getByTestId("legacy-submit").click();

  await expect(d).toBeHidden();
  await expect(notice).toHaveCount(0);
  await expect(row(page, "old-ops")).toContainText("Access keys (vault)");
  await expect(row(page, "old-ops").getByTestId("open-firefox").or(row(page, "old-ops").getByTestId("open-console"))).toHaveAttribute("aria-haspopup", "menu");
  const { configText } = await mockLog(page);
  expect(configText).not.toContain("cloudglance_encrypted");
  expect(configText).toContain("[profile old-ci]\nregion = us-east-1\ncredential_process = /Users/you/.local/bin/mintkeep credential-process --profile old-ci\n");
});

test("old app's notice can be dismissed; encrypted rows keep their Move to vault button", async ({ page }) => {
  await start(page, "?legacy=1");
  await page.getByTestId("legacy-dismiss").click();
  await expect(page.getByTestId("import-hide-dialog")).toContainText("Hide the CloudGlance notice?");
  await page.getByTestId("import-hide-confirm").click();
  await expect(page.getByTestId("legacy-notice")).toHaveCount(0);
  const settings = await openSettings(page, "general");
  await settings.getByTestId("settings-import-legacy-open").click();
  const dialog = page.getByTestId("legacy-dialog");
  await expect(dialog).toContainText("Unlock the vault");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();
  await row(page, "old-ci").getByTestId("legacy-row-import").click();
  await expect(page.getByTestId("legacy-dialog")).toContainText("Unlock the vault");
});
