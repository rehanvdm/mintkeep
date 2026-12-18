import { expect, test, type Page } from "@playwright/test";
import { bookmarkMenu, mockLog, openSettings, openSso, openVault, row, shot, openRowConsole, rowMenuItem, signInUrl } from "./helpers";

async function load(page: Page, query = "") {
  await page.goto(`/${query}`);
  await expect(page.getByTestId("profile-row").first()).toBeVisible();
}
const meta = async (page: Page) => JSON.parse((await mockLog(page)).metaText);
/** Pick a submenu item with the keyboard (a diagonal pointer path can close a submenu, as it would for a person). */
async function choose(page: Page, testId: string) {
  await page.getByTestId(testId).first().focus();
  await page.keyboard.press("Enter");
}
const group = (page: Page, name: string) => page.getByTestId("group").filter({ has: page.getByTestId("group-name").getByText(name, { exact: true }) });

test("organised list: groups, account names instead of numbers, notes, timers", async ({ page }, info) => {
  await load(page, "?sessions=1");
  await expect(page.getByTestId("group-name")).toHaveText(["Acme", "Personal", "Ungrouped"]);
  await expect(group(page, "Acme").getByTestId("group-active")).toHaveText("· 2 active");
  await expect(group(page, "Personal").getByTestId("group-active")).toHaveCount(0);
  await expect(row(page, "staging-dev").getByTestId("session-timer")).toHaveAttribute("data-soon", "true");
  await expect(row(page, "prod-admin").getByTestId("session-timer")).toHaveText(/^5[12]m$/);
  await expect(row(page, "prod-admin").getByTestId("row-note")).toContainText("Break-glass only");
  await expect(row(page, "personal").getByTestId("row-title")).toHaveText("Personal");
  await expect(row(page, "personal").getByTestId("profile-details")).toContainText("5555-5555-5555");
  await expect(row(page, "prod-admin").getByTestId("session-stop")).toBeVisible();
  await expect(row(page, "prod-readonly").getByTestId("move-sso-to-vault")).toBeVisible();
  await expect(row(page, "dev-user").getByTestId("session-start")).toBeVisible();
  await shot(page, info, "organised-list");

  await expect(row(page, "prod-admin").getByTestId("session-timer")).toHaveAttribute("title", /AWS session: 5\dm left[\s\S]*SSO sign-in “acme”: /);
});

test("the palette finds account names and notes", async ({ page }) => {
  await load(page);
  await page.getByTestId("palette-button").click();
  const home = page.locator('[data-testid="palette-item"][data-kind="home"]');
  await page.getByTestId("palette-input").fill("break-glass");
  await expect(home).toHaveCount(1);
  await page.getByTestId("palette-input").fill("sandbox");
  await expect(home).toHaveCount(2);
});

test("edit details: account name, a new group and a note", async ({ page }, info) => {
  await load(page, "?groups=none");
  await row(page, "legacy-sso").getByTestId("profile-menu").click();
  await page.getByTestId("menu-edit").click();
  const d = page.getByTestId("profile-edit-dialog");
  await expect(d.getByTestId("edit-name")).toBeFocused();
  await d.getByTestId("details-account-name").fill("Legacy tools");
  await d.getByTestId("details-group").selectOption({ label: "New group…" });
  const g = page.getByTestId("group-dialog");
  await expect(g.getByTestId("group-name-input")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(g).toBeHidden();
  await expect(d).toBeVisible();
  await expect(d.getByTestId("details-group")).toHaveValue("");
  await d.getByTestId("details-group").selectOption({ label: "New group…" });
  await g.getByTestId("group-name-input").fill("Client B");
  await g.getByTestId("group-submit").click();
  await expect(g).toBeHidden();
  await expect(d.getByTestId("details-group").locator("option:checked")).toHaveText("Client B");
  await d.getByTestId("details-group").selectOption({ label: "New group…" });
  await page.keyboard.press("Escape");
  await expect(g).toBeHidden();
  await expect(d.getByTestId("details-group").locator("option:checked")).toHaveText("Client B");
  await d.getByTestId("details-add-note").click();
  await d.getByTestId("details-note").fill("Ask Sam before touching the Developer role.");
  await shot(page, info, "details-dialog");
  await d.getByTestId("edit-save").click();
  await expect(d).toBeHidden();

  await expect(page.getByTestId("group-name")).toHaveText(["Client B", "Ungrouped"]);
  await expect(group(page, "Client B").getByTestId("profile-row")).toHaveCount(1);
  await expect(row(page, "legacy-sso").getByTestId("row-title")).toHaveText("Legacy tools");
  await expect(row(page, "legacy-sso").getByTestId("row-note")).toHaveText("Ask Sam before touching the Developer role.");
  const m = await meta(page);
  expect(m.groups).toMatchObject([{ id: expect.any(String), name: "Client B" }]);
  expect(m.accounts["333333333333"]).toEqual({ name: "Legacy tools" });
  expect(m.profiles["legacy-sso"].group).toBe(m.groups[0].id);

  await row(page, "prod-readonly").getByTestId("profile-menu").click();
  await page.getByTestId("menu-edit").click();
  await expect(d).toContainText("For all 2 profiles in this account.");
  await d.getByTestId("details-group").selectOption({ label: "Client B" });
  await d.getByTestId("edit-save").click();
  await expect(group(page, "Client B").getByTestId("profile-row")).toHaveCount(2);
  await expect(group(page, "Ungrouped").locator('[data-profile="prod-admin"]')).toBeVisible();
});

test("New group button, then Move to group from a row's menu", async ({ page }, info) => {
  await load(page, "?groups=none");
  await shot(page, info, "list-no-groups");
  await page.getByTestId("new-group").click();
  const d = page.getByTestId("group-dialog");
  await expect(d.getByTestId("group-name-input")).toHaveAttribute("placeholder", "Group name, e.g. Personal, Work or Client A");
  await shot(page, info, "group-new");
  await d.getByTestId("group-name-input").fill("Client A");
  await d.getByTestId("group-submit").click();
  await expect(page.getByTestId("group-name")).toHaveText(["Client A", "Ungrouped"]);
  await expect(page.getByTestId("group-empty")).toContainText("Move to group");
  await shot(page, info, "group-new-empty");

  await row(page, "legacy-sso").getByTestId("profile-menu").click();
  await page.getByTestId("menu-move").click();
  await expect(page.getByTestId("menu-move-group")).toHaveText(["Client A"]);
  await shot(page, info, "move-to-group");
  await choose(page, "menu-move-group");
  await expect(group(page, "Client A").getByTestId("profile-row")).toHaveCount(1);

  await row(page, "gov-audit").getByTestId("profile-menu").click();
  await page.getByTestId("menu-move").click();
  await choose(page, "menu-move-new");
  await expect(d.getByTestId("group-name-input")).toBeFocused();
  await d.getByTestId("group-name-input").fill("Gov");
  await d.getByTestId("group-submit").click();
  await expect(page.getByTestId("group-name")).toHaveText(["Client A", "Gov", "Ungrouped"]);
  await expect(group(page, "Gov").locator('[data-profile="gov-audit"]')).toBeVisible();

  await row(page, "legacy-sso").getByTestId("profile-menu").click();
  await page.getByTestId("menu-move").click();
  await choose(page, "menu-move-none");
  await expect(group(page, "Client A").getByTestId("group-empty")).toBeVisible();
});

test("drag a row onto another group: only that profile moves; dropping on Ungrouped takes it out", async ({ page }, info) => {
  await load(page);
  const target = group(page, "Personal");
  // Mouse steps, so the drag shows mid-way in the screenshot.
  const from = (await row(page, "prod-admin").getByTestId("row-title").boundingBox())!;
  const to = (await target.getByTestId("profile-row").first().boundingBox())!;
  await page.mouse.move(from.x + 10, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + 40, to.y + to.height / 2, { steps: 10 });
  await page.mouse.move(to.x + 60, to.y + to.height / 2, { steps: 5 });
  await expect(target).toHaveClass(/ring-2/);
  await shot(page, info, "drag-to-group");
  await page.mouse.up();
  await expect(target.locator('[data-profile="prod-admin"]')).toBeVisible();
  await expect(group(page, "Acme").locator('[data-profile="prod-readonly"]')).toBeVisible();
  expect((await meta(page)).profiles["prod-admin"].group).toBe("fixture-personal");
  await shot(page, info, "drag-moved");

  // Tall enough that the row and Ungrouped both show: a test drag doesn't scroll the list.
  await page.setViewportSize({ width: page.viewportSize()!.width, height: 1600 });
  await row(page, "prod-admin").dragTo(group(page, "Ungrouped").getByTestId("group-name"));
  await expect(group(page, "Ungrouped").locator('[data-profile="prod-admin"]')).toBeVisible();
});

test("a row click does the chosen action: set in Settings → General, nothing by default", async ({ page }, info) => {
  // No mock delay: the row click must see the saved setting at once.
  await load(page, "?delay=0");
  await row(page, "tooling").getByTestId("row-title").click();
  expect((await mockLog(page)).opened).toEqual([]);
  const d = await openSettings(page, "general");
  await expect(d.getByTestId("settings-row-click-choice")).toHaveValue("none");
  await shot(page, info, "settings-row-click");
  await d.getByTestId("settings-row-click-choice").selectOption("console");
  await expect.poll(async () => (await mockLog(page)).calls).toContain('saveSettings:{"rowClick":"console"}');
  await page.keyboard.press("Escape");
  await expect(d).toBeHidden();
  await row(page, "tooling").getByTestId("row-title").click();
  await expect.poll(async () => (await mockLog(page)).opened.length).toBe(1);
});

test("Add → Group… adds an empty group below the others", async ({ page }, info) => {
  await load(page);
  await page.getByTestId("add-profiles").click();
  await shot(page, info, "add-menu");
  await page.getByTestId("add-menu-group").click();
  const d = page.getByTestId("group-dialog");
  await d.getByTestId("group-name-input").fill("Client C");
  await d.getByTestId("group-submit").click();
  await expect(page.getByTestId("group-name")).toHaveText(["Acme", "Personal", "Client C", "Ungrouped"]);
  await expect(group(page, "Client C").getByTestId("group-empty")).toBeVisible();
  await expect(page.getByTestId("new-group")).toHaveText("New group");
});

test("groups: fold, rename, move, fold rows, delete", async ({ page }, info) => {
  await load(page);
  await group(page, "Acme").getByTestId("group-toggle").click();
  await expect(row(page, "prod-admin")).toHaveCount(0);
  await expect(group(page, "Acme")).toHaveAttribute("data-folded", "true");
  await shot(page, info, "group-folded");
  await expect.poll(async () => (await meta(page)).groups[0]).toMatchObject({ name: "Acme", collapsed: true });
  await group(page, "Acme").getByTestId("group-toggle").click();
  await expect(row(page, "prod-admin")).toBeVisible();

  await group(page, "Acme").getByTestId("group-menu").click();
  await shot(page, info, "group-menu");
  await page.getByTestId("group-rename").click();
  const d = page.getByTestId("group-dialog");
  await d.getByTestId("group-name-input").fill("personal");
  await d.getByTestId("group-submit").click();
  await expect(d.getByTestId("group-error")).toContainText("already a group");
  await d.getByTestId("group-name-input").fill("Acme Corp");
  await d.getByTestId("group-submit").click();
  await expect(page.getByTestId("group-name")).toHaveText(["Acme Corp", "Personal", "Ungrouped"]);

  await group(page, "Personal").getByTestId("group-name").click({ button: "right" });
  const context = page.getByTestId("group-context-content");
  await expect(context.getByRole("menuitem")).toHaveText(["Edit group…", "Move up", "Move down", "Delete group"]);
  await shot(page, info, "group-context-menu");
  await context.getByTestId("group-up").click();
  await expect(page.getByTestId("group-name")).toHaveText(["Personal", "Acme Corp", "Ungrouped"]);
  await group(page, "Ungrouped").getByTestId("group-name").click({ button: "right" });
  await expect(page.getByTestId("group-context-content")).toHaveCount(0);

  await group(page, "Acme Corp").getByTestId("group-menu").click();
  await page.getByTestId("group-delete").click();
  await expect(d).toContainText("2 accounts move to Ungrouped");
  await d.getByTestId("group-submit").click();
  await expect(page.getByTestId("group-name")).toHaveText(["Personal", "Ungrouped"]);
  await expect(row(page, "prod-admin").getByTestId("row-title")).toHaveText("prod-admin");
  expect((await meta(page)).accounts["111111111111"]).toEqual({ name: "Production" });
});

test("a row is quiet at rest; hovering shows its details and actions", async ({ page }, info) => {
  await load(page, "?sessions=1");
  const actions = row(page, "tooling").getByTestId("console-buttons");
  await page.mouse.move(0, 0);
  await expect(actions).toHaveCSS("opacity", "0");
  await expect(row(page, "tooling").getByTestId("profile-details")).toHaveCSS("opacity", "0");
  await expect(row(page, "dev-user").getByTestId("session-start")).toHaveCSS("opacity", "1");
  await expect(row(page, "prod-admin").getByTestId("session-stop")).toBeVisible();
  await row(page, "tooling").hover();
  await expect(actions).toHaveCSS("opacity", "1");
  await expect(row(page, "tooling").getByTestId("profile-details")).toHaveText("Process · eu-west-1");
  await shot(page, info, "row-hover");
  await page.mouse.move(0, 0);
  await row(page, "dev-user").getByTestId("open-cli").focus();
  await expect(row(page, "dev-user").getByTestId("console-buttons")).toHaveCSS("opacity", "1");
});

test("a bookmark in the console menu signs in and opens that page", async ({ page }) => {
  await load(page, "?sso=vault");
  await (await bookmarkMenu(page, "staging-dev")).first().click();
  await expect.poll(async () => (await mockLog(page)).opened).toHaveLength(1);
  const { opened } = await mockLog(page);
  expect(signInUrl(opened[0]!).searchParams.get("Destination")).toBe("https://console.aws.amazon.com/cloudformation/home?region=us-east-1#/stacks");
  await expect(row(page, "staging-dev").getByTestId("session-timer")).toBeVisible();
});

test("start a session without the browser; stop it; sign out from the row menu", async ({ page }, info) => {
  await load(page, "?vault=unlocked");
  await expect(page.getByTestId("group-active")).toHaveCount(0);
  // A plain SSO profile has no buttons until it's moved to the vault: ⌘K starts its session.
  await openRowConsole(page, "prod-readonly");
  await expect(row(page, "prod-readonly").getByTestId("session-timer")).toHaveText(/^(59m|1h)$/);
  await expect(group(page, "Acme").getByTestId("group-active")).toHaveText("· 1 active");
  await row(page, "dev-user").getByTestId("session-start").click();
  await page.getByTestId("mfa-code").pressSequentially("123456");
  await expect(row(page, "dev-user").getByTestId("session-timer")).toHaveText(/^1[12]h/);
  expect((await mockLog(page)).opened).toHaveLength(1);

  await row(page, "prod-readonly").getByTestId("session-stop").hover();
  await shot(page, info, "session-active");
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 480, height: size.height });
  await page.mouse.move(0, 0);
  const title = row(page, "prod-readonly").getByTestId("row-title");
  expect(await title.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
  await shot(page, info, "session-active-narrow");
  // Just wide enough for the hover details: they truncate, the name and timer don't move or overlap them.
  await page.setViewportSize({ width: 640, height: size.height });
  await title.hover();
  const details = row(page, "prod-readonly").getByTestId("profile-details");
  await expect(details).toBeVisible();
  expect(await title.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
  const timer = (await row(page, "prod-readonly").getByTestId("session-timer").boundingBox())!;
  expect(timer.x + timer.width).toBeLessThanOrEqual((await details.boundingBox())!.x);
  await shot(page, info, "session-active-hover-640");
  await page.setViewportSize(size);
  await row(page, "prod-readonly").getByTestId("session-stop").click();
  await expect(row(page, "prod-readonly").getByTestId("session-timer")).toHaveCount(0);
  await shot(page, info, "session-stopped");
  await rowMenuItem(page, "prod-readonly", "signout");
  // After the console it opened above.
  await expect.poll(async () => (await mockLog(page)).opened.slice(1).map((l) => signInUrl(l).href)).toEqual(["https://signin.aws.amazon.com/oauth?Action=logout"]);
});

test("Console starts the session too; an expired SSO sign-in signs in by itself, then starts", async ({ page }, info) => {
  await load(page);
  await openRowConsole(page, "prod-readonly");
  await expect(row(page, "prod-readonly").getByTestId("session-timer")).toBeVisible();
  await openRowConsole(page, "expired-sso");
  const waiting = page.getByTestId("toast-info").filter({ hasText: "Signing in to" });
  await expect(waiting).toContainText("Continue in your browser to finish");
  await shot(page, info, "sso-auto-sign-in");
  await expect(row(page, "expired-sso").getByTestId("session-timer")).toBeVisible();
  await expect(waiting).toHaveCount(0);
  await expect(page.getByTestId("toast-error")).toHaveCount(0);
  expect((await mockLog(page)).calls.filter((c) => c.startsWith("ssoLogin:"))).toHaveLength(1);
});

test("expired SSO: cancelling the automatic sign-in stops quietly", async ({ page }) => {
  await load(page, "?login=pending");
  await openRowConsole(page, "expired-sso");
  await page.getByTestId("toast-info").filter({ hasText: "Signing in to" }).getByTestId("toast-action").click();
  await expect.poll(async () => (await mockLog(page)).calls.some((c) => c.startsWith("cancelSsoLogin:"))).toBe(true);
  await expect(page.getByTestId("toast-info")).toHaveCount(0);
  await expect(page.getByTestId("toast-error")).toHaveCount(0);
  await expect(row(page, "expired-sso").getByTestId("session-timer")).toHaveCount(0);
});

test("expired SSO: a failed automatic sign-in says why", async ({ page }) => {
  await load(page, "?login=fail");
  await openRowConsole(page, "expired-sso");
  const toast = page.getByTestId("toast-error");
  await expect(toast).toContainText("Couldn't open the console for expired-sso");
  await expect(toast).toContainText("authorization request was denied");
});

test("vault profile: start asks to unlock and for MFA, then shows the 12-hour session", async ({ page }) => {
  await load(page);
  await row(page, "dev-user").getByTestId("session-start").click();
  await page.getByTestId("unlock-password").fill("1234");
  await page.getByTestId("unlock-submit").click();
  await page.getByTestId("mfa-code").pressSequentially("123456");
  await expect(row(page, "dev-user").getByTestId("session-timer")).toHaveText(/^1[12]h/);
  await row(page, "dev-user").getByTestId("session-stop").click();
  await expect(row(page, "dev-user").getByTestId("session-timer")).toHaveCount(0);
});

test("⌘K: Stop all sessions, only while some are live", async ({ page }, info) => {
  await load(page, "?sessions=1");
  await page.getByTestId("palette-button").click();
  await page.getByTestId("palette-input").fill("stop");
  const command = page.getByTestId("palette-command");
  await expect(command).toHaveCount(1);
  await expect(command).toContainText("Stop all sessions");
  await expect(command).toContainText("2 active");
  await expect(command).toHaveAttribute("data-active", "true");
  await shot(page, info, "palette-stop-all");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("palette")).toBeHidden();
  await expect(page.getByTestId("session-timer")).toHaveCount(0);
  await expect(page.getByTestId("group-active")).toHaveCount(0);

  await page.getByTestId("palette-button").click();
  await page.getByTestId("palette-input").fill("stop");
  await expect(page.getByTestId("palette-command")).toHaveCount(0);
});

test("Settings holds the SSO sessions and the vault; the header has no status pill", async ({ page }, info) => {
  await load(page);
  await expect(page.getByTestId("status-control")).toHaveCount(0);
  const d = await openSso(page);
  await expect(d.getByTestId("sso-session")).toHaveCount(1);
  await expect(d.getByTestId("settings-page-title")).toHaveText("SSO sessions");
  await shot(page, info, "settings-sso-vault");
  await openVault(page);
  await expect(d.getByTestId("settings-vault")).toBeVisible();
});

test("palette finds accounts by their name", async ({ page }) => {
  await load(page);
  await page.getByTestId("palette-button").click();
  await page.getByTestId("palette-input").fill("production lambda");
  await expect(page.getByTestId("palette-profile").first()).toHaveText(/prod-(admin|readonly)/);
});
