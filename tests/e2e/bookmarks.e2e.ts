import { expect, test, type Page } from "@playwright/test";
import { bookmarkMenu, mockLog, openRowConsole, openSettings, row, shot, rowMenuItem, signInUrl } from "./helpers";

const LAMBDA_LINK = "https://eu-west-1.console.aws.amazon.com/lambda/home?region=eu-west-1#/functions/payments-worker?tab=code";
const LAMBDA_NORMAL = "https://console.aws.amazon.com/lambda/home?region=eu-west-1#/functions/payments-worker?tab=code";

async function start(page: Page, query = "") {
  await page.goto(`/${query}`);
  await expect(page.getByTestId("profile-row").first()).toBeVisible();
}

/** A paste, as ⌘V would send it: on the page (no text field focused) or into the focused element. */
async function pasteOnPage(page: Page, text: string, into: "body" | "focused" = "body") {
  await page.evaluate(
    ([t, where]) => {
      const data = new DataTransfer();
      data.setData("text/plain", t);
      const target = where === "focused" ? document.activeElement! : document.body;
      target.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    },
    [text, into] as const,
  );
}

const meta = async (page: Page) => JSON.parse((await mockLog(page)).metaText) as { bookmarks: { name: string; url: string; profile?: string }[]; recents: unknown[] };

test("the console button lists a row's bookmarks after the console; ⋯ has bookmark, sign-out and the copy items", async ({ page }, info) => {
  await start(page, "?sso=vault");
  await expect(await bookmarkMenu(page, "prod-admin")).toHaveText(["Orders API", "Orders logs"]);
  await expect(page.getByTestId("console-menu-content").getByRole("menuitem")).toHaveText(["AWS console", "Orders API", "Orders logs", "Add bookmark", "Manage bookmarks"]);
  await shot(page, info, "console-menu");
  await page.keyboard.press("Escape");
  await row(page, "prod-admin").getByTestId("profile-menu").click();
  const menu = page.getByTestId("profile-menu-content");
  await expect(menu.getByRole("menuitem")).toHaveText([
    "Edit profile",
    "Move to group",
    "Colour",
    "Add bookmark",
    "Sign out of the console",
    /Copy profile name\s*prod-admin/,
    /Copy account ID\s*111111111111/,
    "Copy env vars",
    "Duplicate",
    "Delete",
  ]);
  const right = (b: { x: number; width: number } | null) => Math.round(b!.x + b!.width);
  const box = (await row(page, "prod-admin").boundingBox())!;
  expect(right(await menu.boundingBox())).toBe(right(box));
  const gap = (await menu.boundingBox())!.y - (box.y + box.height);
  expect(gap).toBeGreaterThanOrEqual(5);
  expect(gap).toBeLessThanOrEqual(8);
  const items = await menu.getByRole("menuitem").allTextContents();
  await shot(page, info, "row-menu");
  await page.keyboard.press("Escape");

  await row(page, "prod-admin").getByTestId("row-title").click({ button: "right" });
  const context = page.getByTestId("profile-context-content");
  await expect(context.getByRole("menuitem")).toHaveText(items);
  await expect(row(page, "prod-admin")).toHaveAttribute("data-state", "open");
  await shot(page, info, "row-context-menu");
  await context.getByTestId("menu-copy-profile").click();
  await expect(context).toHaveCount(0);
  await expect.poll(async () => (await mockLog(page)).copied.at(-1)).toBe("prod-admin");

  // A row near the window's bottom: the list scrolls so ⋯ still opens downward, Edit next to the pointer.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: size.width, height: 480 });
  await row(page, "staging-dev").getByTestId("profile-menu").click();
  await expect(menu).toHaveAttribute("data-side", "bottom");
  expect((await menu.boundingBox())!.y).toBeGreaterThan((await row(page, "staging-dev").boundingBox())!.y);
  await shot(page, info, "row-menu-low");
  await page.keyboard.press("Escape");
  await page.setViewportSize(size);

  await (await bookmarkMenu(page, "prod-admin")).first().click();
  await expect.poll(async () => (await mockLog(page)).opened).toHaveLength(1);
  const { opened } = await mockLog(page);
  expect(signInUrl(opened[0]!).searchParams.get("Destination")).toBe("https://console.aws.amazon.com/lambda/home?region=eu-west-1#/functions/orders-api");
  await expect.poll(async () => (await meta(page)).recents).toHaveLength(1);
});

test("recents stay in the palette, not on the row", async ({ page }) => {
  await start(page, "?sso=vault");
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByTestId("palette-input").fill("staging-dev");
  // Enter acts on the first result: wait for it, as a busy machine filters later.
  await expect(page.getByTestId("palette-item").first()).toBeVisible();
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await mockLog(page)).opened).toHaveLength(1);

  await expect(await bookmarkMenu(page, "staging-dev")).toHaveText(["Staging stack"]);
});

test("with Firefox, everything opens in the profile's container: button, bookmarks, palette, sign-out", async ({ page }) => {
  await start(page, "?sso=vault");
  const firefoxLinks = async () => (await mockLog(page)).opened.filter((l) => l.startsWith("ext+container:"));
  await openRowConsole(page, "staging-dev");
  await expect.poll(firefoxLinks).toHaveLength(1);
  // A second open of the same profile is ignored until the first has ended.
  await expect(row(page, "staging-dev").getByTestId("session-busy")).toHaveCount(0);

  await page.keyboard.press("ControlOrMeta+k");
  await page.getByTestId("palette-input").fill("staging-dev");
  // Enter acts on the first result: wait for it, as a busy machine filters later.
  await expect(page.getByTestId("palette-item").first()).toBeVisible();
  await page.keyboard.press("Enter");
  await expect.poll(firefoxLinks).toHaveLength(2);

  await (await bookmarkMenu(page, "prod-admin")).first().click();
  await expect.poll(async () => (await firefoxLinks()).length).toBe(3);
  await rowMenuItem(page, "prod-admin", "signout");
  await expect.poll(async () => (await firefoxLinks()).at(-1)).toContain(encodeURIComponent("oauth?Action=logout"));
  expect((await mockLog(page)).opened).toEqual(await firefoxLinks());
});

test("the Firefox setup dialog asks before the first console; the default browser is a saved choice", async ({ page }, info) => {
  await start(page, "?firefox=missing");
  await expect(page.getByTestId("open-firefox")).toHaveCount(0);
  await openRowConsole(page, "staging-dev");
  const setup = page.getByTestId("firefox-setup-dialog");
  await expect(setup).toContainText("Firefox is the recommended browser");
  await expect(setup.getByTestId("firefox-current-browser")).toContainText("holds one AWS console sign-in at a time");
  await expect(setup.getByTestId("firefox-open-console")).toBeDisabled();
  await shot(page, info, "firefox-setup");
  expect((await mockLog(page)).opened).toEqual([]);
  await setup.getByTestId("firefox-use-default").click();
  await expect(setup).toHaveCount(0);
  await expect.poll(async () => (await mockLog(page)).opened).toHaveLength(1);
  await rowMenuItem(page, "staging-dev", "signout");
  await expect.poll(async () => (await mockLog(page)).opened.map((l) => new URL(l).pathname)).toEqual(["/federation", "/oauth"]);
});

test("the container add-on is checked once, then the console opens in Firefox", async ({ page }, info) => {
  await start(page, "?firefox=unchecked");
  await openRowConsole(page, "staging-dev");
  const setup = page.getByTestId("firefox-setup-dialog");
  await page.mouse.click(5, 5);
  await setup.getByTestId("firefox-check").click();
  await expect(setup.getByTestId("firefox-check-status")).toContainText("Ready");
  await shot(page, info, "firefox-setup-ready");
  await setup.getByTestId("firefox-open-console").click();
  await expect.poll(async () => (await mockLog(page)).opened.filter((l) => l.startsWith("ext+container:"))).toHaveLength(1);
  await openRowConsole(page, "staging-dev");
  await expect(setup).toHaveCount(0);
});

test("a failed add-on check doesn't block: Firefox without containers", async ({ page }, info) => {
  await start(page, "?firefox=no-addon");
  await openRowConsole(page, "staging-dev");
  const setup = page.getByTestId("firefox-setup-dialog");
  await expect(setup.getByTestId("firefox-plain")).toHaveCount(0);
  await setup.getByTestId("firefox-check").click();
  await expect(setup.getByTestId("firefox-check-failed")).toContainText("did not respond");
  await shot(page, info, "firefox-setup-failed");
  await setup.getByTestId("firefox-plain").click();
  await expect(setup).toHaveCount(0);
  await expect.poll(async () => (await mockLog(page)).opened.map((l) => new URL(l).pathname)).toEqual(["/federation"]);
});

test("paste a console link anywhere → add it as a bookmark pinned to a profile", async ({ page }, info) => {
  await start(page, "?sso=vault");
  await pasteOnPage(page, LAMBDA_LINK);
  const dialog = page.getByTestId("bookmark-dialog");
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId("bookmark-url")).toHaveValue(LAMBDA_NORMAL);
  await expect(page.getByTestId("bookmark-name")).toHaveValue("Lambda · payments-worker");
  await expect(page.getByTestId("bookmark-preview")).toContainText("Lambda");
  await expect(page.getByTestId("bookmark-preview")).toContainText("eu-west-1");
  await page.getByTestId("bookmark-profile").selectOption("prod-readonly");
  await shot(page, info, "bookmark-add");

  await page.getByTestId("bookmark-name").fill("Payments worker");
  await page.getByTestId("bookmark-save").click();
  await expect(dialog).toBeHidden();
  await expect(await bookmarkMenu(page, "prod-readonly")).toHaveText(["Payments worker"]);
  await page.keyboard.press("Escape");
  expect((await meta(page)).bookmarks.at(-1)).toMatchObject({ name: "Payments worker", url: LAMBDA_NORMAL, profile: "prod-readonly" });
});

test("pasting into a text field or pasting other text doesn't open the dialog", async ({ page }) => {
  await start(page);
  await pasteOnPage(page, "just some notes");
  await page.getByTestId("palette-button").click();
  await page.getByTestId("palette-input").focus();
  await pasteOnPage(page, LAMBDA_LINK, "focused");
  await expect(page.getByTestId("bookmark-dialog")).toBeHidden();
});

test("add bookmark: bad links and a link for another partition are refused", async ({ page }, info) => {
  await start(page);
  await row(page, "prod-admin").getByTestId("profile-menu").click();
  await page.getByTestId("menu-bookmark").click();
  await expect(page.getByTestId("bookmark-profile")).toHaveValue("prod-admin");
  await page.getByTestId("bookmark-url").fill("https://example.com/lambda");
  await page.getByTestId("bookmark-save").click();
  await expect(page.getByTestId("bookmark-url-error")).toHaveText("That isn't an AWS console link.");

  await page.getByTestId("bookmark-url").fill("https://us-gov-west-1.console.amazonaws-us-gov.com/ec2/home#Instances:");
  await expect(page.getByTestId("bookmark-name")).toHaveValue("EC2");
  await page.getByTestId("bookmark-save").click();
  await expect(page.getByTestId("bookmark-error")).toContainText("This is an AWS GovCloud (US) console link; prod-admin signs in to AWS.");
  await shot(page, info, "bookmark-add-error");
});

test("Settings → Bookmarks: edit and delete", async ({ page }, info) => {
  await start(page);
  const dialog = await manageBookmarks(page);
  await expect(dialog.getByTestId("bookmark-group")).toHaveCount(3);
  await expect(dialog.getByTestId("bookmark-row")).toHaveCount(5);
  await shot(page, info, "bookmarks");

  await dialog.locator('[data-testid="bookmark-row"][data-name="Billing"]').getByTestId("bookmark-edit").click();
  await expect(page.getByTestId("bookmark-name")).toHaveValue("Billing");
  await page.getByTestId("bookmark-name").fill("Bills");
  await page.getByTestId("bookmark-save").click();
  await expect(page.getByTestId("bookmark-dialog")).toBeHidden();
  await expect(dialog.locator('[data-testid="bookmark-row"][data-name="Bills"]')).toBeVisible();

  await dialog.locator('[data-testid="bookmark-row"][data-name="Orders logs"]').getByTestId("bookmark-delete").click();
  await expect(dialog.getByTestId("bookmark-row")).toHaveCount(4);
  await expect(page.getByTestId("toast-info")).toHaveCount(0);
  expect((await meta(page)).bookmarks.find((b) => b.name === "Orders logs")).toBeUndefined();
});

test("Settings → Bookmarks: sections follow the list's groups; the console menu opens the page", async ({ page }) => {
  await start(page, "?sso=vault");
  const dialog = await manageBookmarks(page);
  await expect(dialog.getByTestId("bookmark-section")).toHaveCount(2);
  await expect(dialog.getByTestId("bookmark-section").nth(1)).toHaveAttribute("data-label", "Acme");
  await page.getByTestId("modal-close").click();

  await bookmarkMenu(page, "prod-admin");
  await page.getByTestId("console-menu-manage").click();
  await expect(page.getByTestId("bookmarks-page")).toBeVisible();
});

test("Settings → Bookmarks: copy a bookmark to other profiles", async ({ page }, info) => {
  await start(page);
  const dialog = await manageBookmarks(page);
  await dialog.locator('[data-testid="bookmark-row"][data-name="Orders API"]').getByTestId("bookmark-copy").click();
  const copy = page.getByTestId("copy-bookmark-dialog");
  await expect(copy.locator('[data-testid="copy-bookmark-profile"][data-profile="prod-admin"]')).toContainText("Has it");
  await copy.locator('[data-testid="copy-bookmark-profile"][data-profile="staging-dev"]').click();
  await copy.locator('[data-testid="copy-bookmark-profile"][data-profile="dev-admin"]').click();
  await shot(page, info, "bookmarks-copy");
  await page.getByTestId("copy-bookmark-save").click();
  await expect(copy).toBeHidden();
  const pins = (await meta(page)).bookmarks.filter((b) => b.name === "Orders API").map((b) => b.profile);
  expect(pins.sort()).toEqual(["dev-admin", "prod-admin", "staging-dev"]);
});

test("Settings → Bookmarks: empty state", async ({ page }, info) => {
  await start(page, "?bookmarks=none");
  await manageBookmarks(page);
  await expect(page.getByTestId("bookmarks-empty")).toBeVisible();
  await shot(page, info, "bookmarks-empty");
  await page.getByTestId("bookmarks-add").click();
  await expect(page.getByTestId("bookmark-dialog")).toBeVisible();
  await expect(page.getByTestId("bookmark-url")).toBeFocused();
});

test("a console link on the clipboard is offered once; saving it hides the offer", async ({ page }, info) => {
  await start(page, `?clipboard=${encodeURIComponent(LAMBDA_LINK)}`);
  const notice = page.getByTestId("clipboard-notice");
  await expect(notice).toBeVisible();
  await expect(page.getByTestId("clipboard-name")).toHaveText("Lambda · payments-worker");
  await shot(page, info, "clipboard-notice");

  await page.getByTestId("clipboard-save").click();
  await expect(page.getByTestId("bookmark-url")).toHaveValue(LAMBDA_NORMAL);
  await page.getByTestId("bookmark-save").click();
  await expect(notice).toBeHidden();
});

test("a link copied while away is offered when the native window comes back to the front", async ({ page }) => {
  await start(page);
  await expect(page.getByTestId("clipboard-notice")).toBeHidden();
  // Copied in the browser (S3 bucket list, empty fragment), then back to the app: only the shell's event arrives.
  await page.evaluate(() => (window.__mkMock!.clipboard = "https://eu-west-1.console.aws.amazon.com/s3/buckets?region=eu-west-1#"));
  await page.evaluate(() => window.__mkMock!.focusWindow());
  await expect(page.getByTestId("clipboard-notice")).toBeVisible();
  await expect(page.getByTestId("clipboard-name")).toHaveText("S3");
  await page.getByTestId("clipboard-save").click();
  await expect(page.getByTestId("bookmark-url")).toHaveValue("https://console.aws.amazon.com/s3/buckets?region=eu-west-1");
});

test("clipboard offer: dismiss sticks; other clipboard text is never offered; the setting turns it off", async ({ page }) => {
  await start(page, `?clipboard=${encodeURIComponent(LAMBDA_LINK)}`);
  await page.getByTestId("clipboard-dismiss").click();
  await expect(page.getByTestId("clipboard-notice")).toBeHidden();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(async () => (await mockLog(page)).calls.filter((c) => c === "readClipboardLink").length).toBeGreaterThan(1);
  await expect(page.getByTestId("clipboard-notice")).toBeHidden();

  await page.evaluate(() => (window.__mkMock!.clipboard = "password123"));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByTestId("clipboard-notice")).toBeHidden();

  await page.getByTestId("settings-button").click();
  await page.getByTestId("settings-clipboard").click();
  await expect(page.getByTestId("settings-clipboard")).toHaveAttribute("data-state", "unchecked");
  await page.keyboard.press("Escape");
  const reads = async () => (await mockLog(page)).calls.filter((c) => c === "readClipboardLink").length;
  const before = await reads();
  await page.evaluate(() => (window.__mkMock!.clipboard = "https://console.aws.amazon.com/s3/home"));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(reads).toBeGreaterThan(before);
  await expect(page.getByTestId("clipboard-notice")).toBeHidden();
});

test("settings: says where the console opens (Firefox found)", async ({ page }, info) => {
  await start(page);
  await openSettings(page, "browser");
  await expect(page.getByTestId("console-browser")).toContainText("Firefox, one container per profile");
  await expect(page.getByTestId("firefox-saved")).toHaveText("/Applications/Firefox.app");
  await expect(page.getByTestId("firefox-addons")).toContainText("Open external links in a container");
  await expect(page.getByRole("radio")).toHaveCount(0);
  await shot(page, info, "settings");
});

test("settings: Firefox missing", async ({ page }, info) => {
  await start(page, "?firefox=missing");
  await openSettings(page, "browser");
  await expect(page.getByTestId("firefox-status")).toContainText("Not chosen yet");
  await page.getByTestId("use-default-browser").click();
  await expect(page.getByTestId("firefox-status")).toContainText("Your default browser. It holds one AWS console sign-in at a time");
  await expect(page.getByTestId("firefox-path")).toHaveValue("");
  await expect(page.getByTestId("firefox-addons")).toContainText("Install Firefox");
  await shot(page, info, "settings-no-firefox");
});

test("deleting a profile keeps its bookmarks, for any profile; renaming moves them", async ({ page }) => {
  await start(page);
  await row(page, "staging-dev").getByTestId("profile-menu").click();
  await page.getByTestId("menu-edit").click();
  const d = page.getByTestId("profile-edit-dialog");
  await d.getByTestId("edit-name").fill("staging");
  await d.getByTestId("edit-save").click();
  await expect.poll(async () => (await meta(page)).bookmarks.find((b) => b.name === "Staging stack")?.profile).toBe("staging");

  await row(page, "staging").getByTestId("profile-menu").click();
  await page.getByTestId("menu-delete").click();
  const del = page.getByTestId("profile-delete-dialog");
  await expect(del.getByTestId("delete-effects")).toContainText("Its bookmark stays, for any profile.");
  await del.getByTestId("delete-submit").click();
  await expect(row(page, "staging")).toHaveCount(0);
  expect((await meta(page)).bookmarks.find((b) => b.name === "Staging stack")).not.toHaveProperty("profile");
});

async function manageBookmarks(page: Page) {
  await page.getByTestId("add-profiles").click();
  await page.getByTestId("add-menu-manage-bookmarks").click();
  const p = page.getByTestId("bookmarks-page");
  await expect(p).toBeVisible();
  return p;
}
