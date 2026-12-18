import { expect, test, type Page } from "@playwright/test";
import { mockLog, openRowConsole, openSettings as open, row, shot, signInUrl, unlockForChange } from "./helpers";

async function load(page: Page, query = "") {
  await page.goto(`/${query}`);
  await expect(page.getByTestId("profile-row").first()).toBeVisible();
}

const openSettings = (page: Page) => open(page, "terminal");

test("CLI opens Terminal with only a one-time ticket; the window gets the profile's credentials", async ({ page }, info) => {
  await load(page, "?sso=vault");
  await row(page, "prod-admin").hover();
  await expect(row(page, "prod-admin").getByTestId("console-buttons").locator("button")).toHaveCount(2);
  await expect(row(page, "prod-admin").getByTestId("open-cli")).toHaveAttribute("title", "Open a terminal with prod-admin's credentials (that window only)");
  await shot(page, info, "cli-row-hover");
  await row(page, "prod-admin").getByTestId("open-cli").click();
  await expect.poll(async () => (await mockLog(page)).terminals).toHaveLength(1);
  await shot(page, info, "cli-opened");
  const log = await mockLog(page);
  expect(log.terminals).toHaveLength(1);
  expect(log.terminals[0]).toMatchObject({ terminal: "Terminal", profile: "prod-admin" });
  expect(log.terminals[0]!.command).toMatch(/^\/Users\/you\/\.local\/bin\/mintkeep shell --ticket [0-9a-f]{48}$/);
  expect(log.terminals[0]!.command).not.toContain("mock-fake");
  await expect(row(page, "prod-admin").getByTestId("session-timer")).toBeVisible();
});

test("a vault profile asks to unlock first; denying opens nothing and shows no error", async ({ page }) => {
  await load(page);
  await row(page, "dev-user").getByTestId("open-cli").click();
  await expect(page.getByTestId("unlock-dialog")).toContainText("dev-user");
  await page.getByTestId("unlock-cancel").click();
  await expect(page.getByTestId("unlock-dialog")).toBeHidden();
  await expect(row(page, "dev-user").getByTestId("open-cli")).toBeEnabled();
  await expect(page.getByTestId("toast-error")).toHaveCount(0);
  expect((await mockLog(page)).terminals).toEqual([]);
});

test("a terminal that doesn't start is reported", async ({ page }, info) => {
  await load(page, "?terminal=fail");
  await row(page, "tooling").getByTestId("open-cli").click();
  await expect(page.getByTestId("toast-error")).toContainText("Couldn't open Terminal (ENOENT).");
  await shot(page, info, "cli-error");
});

test("Settings: choose the terminal; missing ones can't be picked; a custom command needs {cmd}", async ({ page }, info) => {
  await load(page);
  await openSettings(page);
  const choice = page.getByTestId("settings-terminal-choice");
  await expect(choice).toHaveValue("auto");
  await expect(choice.locator("option", { hasText: "kitty (not installed)" })).toBeDisabled();
  await choice.selectOption("iterm");
  await expect.poll(async () => (await mockLog(page)).calls).toContain('saveSettings:{"terminal":"iterm"}');
  await page.keyboard.press("Escape");
  await row(page, "tooling").getByTestId("open-cli").click();
  await expect.poll(async () => (await mockLog(page)).terminals).toHaveLength(1);

  await openSettings(page);
  await expect(choice).toHaveValue("iterm");
  await choice.selectOption("custom");
  const command = page.getByTestId("settings-terminal-command");
  await expect(command).toBeVisible();
  expect((await mockLog(page)).calls).not.toContain('saveSettings:{"terminal":"custom"}');
  await command.fill("foot -e");
  await page.getByTestId("settings-terminal-save").click();
  await expect(page.getByTestId("settings-error")).toContainText("Put {cmd} where the terminal takes the command");
  await command.fill("foot --title aws -e {cmd}");
  await page.getByTestId("settings-terminal-save").click();
  await unlockForChange(page);
  await expect(page.getByTestId("settings-error")).toHaveCount(0);
  await expect(page.getByTestId("settings-terminal-save")).toBeDisabled();
  await shot(page, info, "settings-terminal-custom");
  await page.keyboard.press("Escape");
  await row(page, "tooling").getByTestId("open-cli").click();
  await expect.poll(async () => (await mockLog(page)).terminals).toHaveLength(2);
  const last = (await mockLog(page)).terminals.at(-1)!;
  expect(last.command).toMatch(/^foot --title aws -e \/Users\/you\/\.local\/bin\/mintkeep shell --ticket [0-9a-f]{48}$/);
});

test("one console button: Firefox when it's set up, else the default browser; nothing in ⋯", async ({ page }) => {
  await load(page);
  await expect(row(page, "tooling").getByTestId("open-console")).toHaveCount(0);
  await openRowConsole(page, "tooling");
  await expect.poll(async () => (await mockLog(page)).opened).toHaveLength(1);
  expect((await mockLog(page)).opened.at(-1)).toMatch(/^ext\+container:/);
  await row(page, "tooling").getByTestId("profile-menu").click();
  await expect(page.getByTestId("profile-menu-content")).not.toContainText("browser");

  await load(page, "?firefox=missing");
  await expect(row(page, "tooling").getByTestId("open-firefox")).toHaveCount(0);
  await openRowConsole(page, "tooling");
  await page.getByTestId("firefox-use-default").click();
  await expect.poll(async () => (await mockLog(page)).opened).toHaveLength(1);
  expect(signInUrl((await mockLog(page)).opened.at(-1)!).hostname).toBe("signin.aws.amazon.com");
  expect((await mockLog(page)).opened.at(-1)).not.toMatch(/^ext\+container:/);
});
