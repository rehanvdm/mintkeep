import type { Page, TestInfo } from "@playwright/test";
import { join } from "node:path";
import type { MockLog } from "../../src/ui/api/mockLog";

/** Saves to test-results/screens/<light|dark>/<name>.png. */
export async function shot(page: Page, testInfo: TestInfo, name: string) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    // Let enter animations (dialogs, toasts) finish so screenshots show the settled state.
    const finite = document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity);
    await Promise.all(finite.map((a) => a.finished.catch(() => undefined)));
  });
  await page.screenshot({ path: join("test-results/screens", testInfo.project.name, `${name}.png`) });
}

export async function mockLog(page: Page): Promise<MockLog> {
  return page.evaluate(() => window.__mkMock!);
}

export const row = (page: Page, name: string) => page.locator(`[data-testid="profile-row"][data-profile="${name}"]`);

export type SettingsPageId =
  | "general"
  | "aws"
  | "sso"
  | "vault"
  | "agent-general"
  | "agent-setup"
  | "agent-permissions"
  | "agent-activity"
  | "browser"
  | "terminal"
  | "about";

export async function openSettings(page: Page, section?: SettingsPageId) {
  const dialog = page.getByTestId("settings-dialog");
  if (!(await dialog.isVisible())) await page.getByTestId("settings-button").click();
  await dialog.waitFor({ state: "visible" });
  if (section) {
    await dialog.getByTestId(`settings-nav-${section}`).click();
    await dialog.locator(`[data-testid="settings-page"][data-page="${section}"]`).waitFor();
  }
  return dialog;
}
export const openVault = (page: Page) => openSettings(page, "vault");
export const openSso = (page: Page) => openSettings(page, "sso");

/** An answer that isn't the main button: it's in the menu next to it. */
export async function allowFromMenu(page: Page, grant: "once" | "session") {
  await page.getByTestId("agent-allow-more").click();
  await page.getByTestId(`agent-allow-${grant}`).click();
}

/** The mock's vault locks again after each use, so every change asks. */
export async function unlockForChange(page: Page) {
  const d = page.getByTestId("unlock-dialog");
  await d.getByTestId("unlock-password").fill("1234");
  await d.getByTestId("unlock-submit").click();
  await d.waitFor({ state: "hidden" });
}

export async function editSession(page: Page, session: string) {
  const r = (await openSso(page)).locator(`[data-testid="sso-session"][data-session="${session}"]`);
  await r.getByTestId("session-menu").click();
  await page.getByTestId("session-menu-content").getByTestId("session-edit").click();
}

const consoleButton = (page: Page, name: string) => row(page, name).getByTestId("open-firefox").or(row(page, name).getByTestId("open-console"));

export async function bookmarkMenu(page: Page, name: string) {
  await consoleButton(page, name).click();
  await page.getByTestId("console-menu-content").waitFor();
  return page.getByTestId("console-menu-bookmark");
}

export async function rowMenuItem(page: Page, name: string, item: "signout" | "duplicate" | "copy-account" | "env") {
  await row(page, name).getByTestId("profile-menu").click();
  await page.getByTestId("profile-menu-content").getByTestId(`menu-${item}`).click();
}

/** An SSO row that isn't in the vault has no button: ⌘K opens it. */
export async function openRowConsole(page: Page, name: string) {
  await row(page, name).waitFor();
  if (await row(page, name).getByTestId("move-sso-to-vault").count()) {
    await page.getByTestId("palette-button").click();
    await page.getByTestId("palette-input").fill(name);
    return page.locator('[data-testid="palette-item"][data-kind="home"]').first().click();
  }
  const b = consoleButton(page, name);
  await b.click();
  // With bookmarks the button opens a menu: the console is its first item.
  if (await b.getAttribute("aria-haspopup")) await page.getByTestId("console-menu-console").click();
}

/** The logged link is an `ext+container:` link when Firefox opened it. */
export function signInUrl(logged: string): URL {
  if (!logged.startsWith("ext+container:")) return new URL(logged);
  return new URL(new URLSearchParams(logged.slice("ext+container:".length)).get("url")!);
}
