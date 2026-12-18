import { expect, test } from "@playwright/test";
import { mockLog, shot, signInUrl } from "./helpers";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("profile-row").first()).toBeVisible();
});

test("⌘K opens the palette; Enter opens the console", async ({ page }, info) => {
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByTestId("palette");
  await expect(palette).toBeVisible();
  await expect(page.getByTestId("palette-input")).toBeFocused();
  // only profiles that can sign in (5 SSO + 3 role + 1 process + 1 vault); plain-text keys and [default] are left out
  await expect(page.getByTestId("palette-item")).toHaveCount(10);
  await shot(page, info, "palette");

  await page.getByTestId("palette-input").fill("stag dev");
  // staging-dev's console, then its pinned bookmark ("stag" alone also finds the account named Staging)
  await expect(page.getByTestId("palette-item")).toHaveCount(2);
  await shot(page, info, "palette-filtered");
  await page.keyboard.press("Enter");
  await expect(palette).toBeHidden();
  await expect.poll(async () => (await mockLog(page)).opened).toHaveLength(1);
  const { opened } = await mockLog(page);
  expect(signInUrl(opened[0]!).searchParams.get("Destination")).toContain("region=us-east-1");
});

test("arrow keys move the selection", async ({ page }) => {
  await page.getByTestId("palette-button").click();
  await page.getByTestId("palette-input").fill("prod");
  await page.keyboard.press("ArrowDown");
  await expect(page.locator('[data-testid="palette-item"][data-active="true"]')).toContainText("prod-readonly");
  await page.keyboard.press("ArrowDown");
  await expect(page.locator('[data-testid="palette-item"][data-active="true"]')).toContainText("prod-admin");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await mockLog(page)).opened).toHaveLength(1);
});

test("no results and Escape closes", async ({ page }, info) => {
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByTestId("palette-input").fill("zzz");
  await expect(page.getByTestId("palette-empty")).toBeVisible();
  await shot(page, info, "palette-empty");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("palette")).toBeHidden();
  expect((await mockLog(page)).opened).toEqual([]);
});

test("“bookm” offers Manage bookmarks… first; Enter opens Settings → Bookmarks", async ({ page }) => {
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByTestId("palette-input").fill("bookm");
  await expect(page.locator('[data-testid="palette-command"][data-active="true"]')).toHaveText("Manage bookmarks…");
  await expect(page.getByTestId("palette-item").first()).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("bookmarks-page")).toBeVisible();
  expect((await mockLog(page)).opened).toEqual([]);
});

test("“prod lambda” signs in to a prod profile and opens its Lambda bookmark; it's then a recent", async ({ page }, info) => {
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByTestId("palette-input").fill("prod lambda");
  const items = page.getByTestId("palette-item");
  await expect(items).toHaveCount(3);
  await expect(items.first()).toContainText("Orders API");
  await shot(page, info, "palette-bookmarks");
  await items.filter({ hasText: "prod-readonly" }).click();
  await expect.poll(async () => (await mockLog(page)).opened).toHaveLength(1);
  const { opened } = await mockLog(page);
  expect(signInUrl(opened[0]!).searchParams.get("Destination")).toContain("console.aws.amazon.com/lambda/home");

  await page.keyboard.press("ControlOrMeta+k");
  await expect(items.first()).toHaveAttribute("data-kind", "recent");
  await expect(items.first()).toContainText("Lambda");
  await expect(items.first()).toContainText("prod-readonly");
  await shot(page, info, "palette-recent");
});
