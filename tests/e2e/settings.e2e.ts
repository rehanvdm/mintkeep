// Settings: the sidebar of pages, the data folder, the AWS CLI and Firefox by path, open at login,
// help links and the vault lock.
import { expect, test } from "@playwright/test";
import { mockLog, openSettings as open, shot, unlockForChange, type SettingsPageId } from "./helpers";

async function openSettings(page: import("@playwright/test").Page, query = "", section?: SettingsPageId) {
  await page.goto(`/${query}`);
  await expect(page.getByTestId("profile-row").first()).toBeVisible();
  return open(page, section);
}

test("a sidebar of pages; General first; open at login; About shows the data folder; the vault locks after each use", async ({ page }, info) => {
  const d = await openSettings(page);
  await expect(d.getByTestId("settings-nav").locator("button")).toHaveText([
    "General",
    "CLI & files",
    "SSO sessions",
    "Vault",
    "Bookmarks",
    "General",
    "Setup",
    "Permissions",
    "Activity",
    "Browser",
    "Terminal",
    "About",
  ]);
  await expect(d.getByTestId("settings-page-title")).toHaveText("General");
  await expect(d.locator("h3")).toHaveText(["Startup", "Profiles", "Bookmarks"]);
  await shot(page, info, "settings-general");

  await d.getByTestId("open-at-login").click();
  await expect.poll(async () => (await mockLog(page)).calls).toContain("setOpenAtLogin:true");
  await expect(d.getByTestId("open-at-login")).toHaveAttribute("data-state", "checked");

  await open(page, "about");
  await expect(d.getByTestId("data-dir-path")).toHaveText("~/Library/Application Support/MintKeep");
  await expect(d.getByTestId("data-dir-custom")).toHaveCount(0);
  await expect(d.getByTestId("settings-data-dir").getByTestId("settings-info")).toHaveAttribute("aria-label", /MINTKEEP_DATA_DIR/);
  await expect(page.getByTestId("data-dir-badge")).toHaveCount(0);
  await d.getByTestId("data-dir-open").click();
  await expect.poll(async () => (await mockLog(page)).opened).toContain("folder:/Users/you/Library/Application Support/MintKeep");
  await d.getByTestId("open-docs").click();
  await expect.poll(async () => (await mockLog(page)).opened).toContain("https://mintkeep.dev/docs/");
  await d.getByTestId("submit-issue").click();
  await expect.poll(async () => (await mockLog(page)).opened).toContain("https://github.com/rehanvdm/mintkeep/issues/new");
  await shot(page, info, "settings-about");

  // The page is kept between openings.
  await page.keyboard.press("Escape");
  await page.getByTestId("settings-button").click();
  await expect(d.getByTestId("settings-page-title")).toHaveText("About");

  await open(page, "vault");
  const lock = d.getByTestId("settings-lock");
  await expect(lock).toHaveValue("0");
  await expect(d.getByTestId("settings-vault-lock-help")).toHaveText("Locks right after the access keys are used.");
  await shot(page, info, "settings-security");
  await lock.selectOption({ label: "After 1 hour" });
  await unlockForChange(page);
  await expect.poll(async () => (await mockLog(page)).calls).toContain("setAutoLock:60");
  await expect(d.getByTestId("settings-vault-lock-help")).toHaveText("Locks at this time after you unlock it, also while in use.");
});

test("another data folder: badge in the header, marked in Settings; dev builds have no open at login", async ({ page }, info) => {
  const d = await openSettings(page, "?datadir=custom&startup=unsupported");
  await expect(page.getByTestId("data-dir-badge")).toHaveText("mintkeep-test");
  await expect(d.getByTestId("settings-open-at-login")).toHaveCount(0);
  await open(page, "about");
  await expect(d.getByTestId("data-dir-path")).toHaveText("~/mintkeep-test");
  await expect(d.getByTestId("data-dir-custom")).toHaveText("Set by MINTKEEP_DATA_DIR.");
  await shot(page, info, "settings-custom-data-dir");
});

test("AWS CLI by path: shown, Change…, refused and blank paths, Choose…, Cancel", async ({ page }, info) => {
  const d = await openSettings(page, "", "aws");
  await expect(d.getByTestId("aws-cli-saved")).toHaveText("/opt/homebrew/bin/aws");
  await expect(d.getByTestId("settings-cli-status")).toContainText("Version 2.31.0");
  await expect(d.getByTestId("aws-cli-path")).toHaveCount(0);
  await d.getByTestId("aws-cli-change").click();
  const path = d.getByTestId("aws-cli-path");
  await expect(path).toHaveValue("/opt/homebrew/bin/aws");
  await expect(d.getByTestId("aws-cli-apply")).toBeDisabled();
  await path.fill("");
  await expect(d.getByTestId("aws-cli-apply")).toBeDisabled();
  await path.fill("~/missing/aws");
  await d.getByTestId("aws-cli-apply").click();
  await expect(d.getByTestId("aws-cli-error")).toHaveText("There's no program there, or it can't be run.");
  await path.fill("/usr/local/bin/aws1");
  await path.press("Enter");
  await expect(d.getByTestId("aws-cli-error")).toHaveText("That's AWS CLI 1.29.0. MintKeep needs version 2.");
  await shot(page, info, "settings-aws-cli-error");

  await d.getByTestId("aws-cli-cancel").click();
  await expect(d.getByTestId("aws-cli-saved")).toHaveText("/opt/homebrew/bin/aws");
  await d.getByTestId("aws-cli-change").click();
  await d.getByTestId("choose-aws-cli").click();
  await expect(path).toHaveValue("/usr/local/aws-cli/aws");
  await d.getByTestId("aws-cli-apply").click();
  await unlockForChange(page);
  await expect(d.getByTestId("aws-cli-path")).toHaveCount(0);
  await expect(d.getByTestId("aws-cli-saved")).toHaveText("/usr/local/aws-cli/aws");
  await expect.poll(async () => (await mockLog(page)).calls).toContain('setTools:{"awsCli":"/usr/local/aws-cli/aws"}');
});

test("AWS CLI missing: a warning, a dot in the sidebar and the install page", async ({ page }, info) => {
  const d = await openSettings(page, "?scenario=no-cli", "aws");
  await expect(d.getByTestId("settings-nav-aws").getByTestId("settings-nav-attention")).toBeVisible();
  await expect(d.getByTestId("settings-cli-status")).toContainText("Not found");
  // No path to show: the field is open already.
  await expect(d.getByTestId("aws-cli-path")).toBeVisible();
  await d.getByTestId("cli-install-link").click();
  await expect.poll(async () => (await mockLog(page)).opened).toContain("https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html");
  await shot(page, info, "settings-aws-cli-missing");
});

test("Firefox by path and the add-on links", async ({ page }, info) => {
  const d = await openSettings(page, "?firefox=missing", "browser");
  await expect(d.getByTestId("firefox-status")).toContainText("Not chosen yet");
  // None found: an empty field, open, with no "Automatic: not found" hint.
  await expect(d.getByTestId("firefox-path")).toHaveValue("");
  await expect(d.getByTestId("firefox-path")).not.toHaveAttribute("placeholder");
  await expect(d.getByTestId("firefox-cancel")).toHaveCount(0);
  await d.getByTestId("choose-firefox").click();
  await expect(d.getByTestId("firefox-path")).toHaveValue("/Applications/Firefox Developer Edition.app");
  await d.getByTestId("firefox-apply").click();
  await unlockForChange(page);
  await expect(d.getByTestId("firefox-step-install")).toContainText("Firefox is installed");
  await d.getByTestId("addon-container-link").click();
  await d.getByTestId("addon-containers-link").click();
  await expect.poll(async () => (await mockLog(page)).opened).toEqual([
    "https://addons.mozilla.org/firefox/addon/open-url-in-container/",
    "https://addons.mozilla.org/firefox/addon/multi-account-containers/",
  ]);
  await d.getByTestId("firefox-check").click();
  await expect(d.getByTestId("firefox-status")).toContainText("Firefox, one container per profile");
  // Both ways: to the default browser, and back with a new check.
  await d.getByTestId("use-default-browser").click();
  await expect(d.getByTestId("firefox-status")).toContainText("Your default browser");
  await d.getByTestId("use-firefox").click();
  await expect(d.getByTestId("firefox-status")).toContainText("Firefox, one container per profile");
  await shot(page, info, "settings-browser");
});

test("the command-line tool can be installed from Settings", async ({ page }) => {
  const d = await openSettings(page, "", "aws");
  await expect(d.getByTestId("settings-cli-tool-status")).toContainText("Not installed");
  await d.getByTestId("settings-cli-tool-install").click();
  await expect(d.getByTestId("settings-cli-tool-status")).toContainText("Installed");
  await expect(d.getByTestId("settings-cli-tool-install")).toHaveCount(0);
});

test("narrow window: the sidebar shrinks to icons", async ({ page }, info) => {
  await page.setViewportSize({ width: 560, height: 720 });
  const d = await openSettings(page, "", "aws");
  // The title is empty while the pointer is on it (TitleTooltips).
  await page.mouse.move(0, 0);
  await expect(d.getByTestId("settings-nav-aws")).toHaveAttribute("title", "CLI & files");
  await expect(d.getByTestId("settings-nav-aws").locator("span").first()).toBeHidden();
  await shot(page, info, "settings-narrow");
});
