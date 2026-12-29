import { expect, test, type Page } from "@playwright/test";
import contents from "../fixtures/vault-contents.json" with { type: "json" };
import type { MockToolRun } from "../../src/ui/api/mockLog";
import { mockLog, shot } from "./helpers";

async function open(page: Page, query = "") {
  await page.goto(`/?${query}`);
  await page.getByTestId("view-tools").click();
}
const run = (page: Page, r: MockToolRun) => page.evaluate((x) => window.__mkMock!.runTool(x), r);

test("set up, connect with the login of gh, and what to do next", async ({ page }, info) => {
  await open(page, "tools=none&vault=unlocked");
  await shot(page, info, "tools-setup");
  await page.getByTestId("tools-setup-button").click();
  await expect(page.getByTestId("tools-setup-progress")).toBeVisible();
  await expect(page.getByTestId("tool-connect")).toHaveCount(3);
  await page.getByTestId("tool-connect").first().click();
  await shot(page, info, "tools-connect");
  await page.getByTestId("tool-connect-move-button").click();
  await expect(page.getByTestId("tool-connect-dialog")).toContainText("Commands run as octocat");
  await shot(page, info, "tools-connected");
  await page.getByTestId("tool-connect-native").getByTestId("copy-line-button").click();
  expect((await mockLog(page)).copied).toEqual(["gh auth logout --hostname github.com"]);
  await page.getByTestId("tool-connect-close").click();
  await expect(page.locator('[data-service="github"]')).toHaveAttribute("data-connected", "true");
});

test("a locked vault asks for the password on top of the connect dialog", async ({ page }) => {
  await open(page, "tools=new");
  await page.getByTestId("tool-connect").nth(1).click();
  await page.getByTestId("tool-token").fill("dp.pt.made-up");
  await page.keyboard.press("Enter");
  await page.getByTestId("unlock-password").fill(contents.password);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("tool-connect-done")).toBeVisible();
});

test("without a vault, connect makes one first", async ({ page }) => {
  await open(page, "tools=new&vault=none");
  await page.getByTestId("tool-connect").first().click();
  await page.getByTestId("tool-connect-move-button").click();
  const d = page.getByTestId("vault-setup-dialog");
  await d.getByRole("checkbox").click();
  await d.getByTestId("vault-password").fill("made-up password 1");
  await d.getByTestId("vault-setup-create").click();
  await expect(page.getByTestId("tool-connect-done")).toBeVisible();
});

test("an agent's change asks: once, then an hour, and the hour can end", async ({ page }, info) => {
  await open(page, "vault=unlocked");
  await shot(page, info, "tools");
  const change: MockToolRun = { tool: "gh", args: ["pr", "merge", "4"], caller: "Claude Code", kind: "change", what: "GraphQL PullRequestMerge" };
  await run(page, change);
  const d = page.getByTestId("tool-dialog");
  await expect(d).toContainText("Allow Claude Code to make this change in GitHub?");
  await expect(d.getByTestId("tool-allow-once")).toBeFocused();
  await shot(page, info, "tools-prompt");
  await page.keyboard.press("Enter");
  await expect(d).toBeHidden();
  await run(page, change);
  await d.getByTestId("tool-allow-hour").click();
  await run(page, change);
  await expect.poll(async () => (await mockLog(page)).toolResults).toEqual(["done", "done", "done"]);
  await page.getByTestId("tool-grant-end").click();
  await expect(page.getByTestId("tool-grant")).toHaveCount(0);
  await run(page, change);
  await d.getByTestId("tool-deny").click();
  await expect(page.getByTestId("tool-run").first()).toContainText("Refused");
});

test("a command of the user without a login opens the connect dialog", async ({ page }) => {
  await page.goto("/?tools=new");
  await expect(page.getByTestId("view-tools")).toBeVisible();
  await run(page, { tool: "depot", args: ["projects", "list"] });
  await expect(page.getByTestId("tool-connect-dialog")).toContainText("Connect Depot");
});

test("failed download, refused login and an old Mac", async ({ page }, info) => {
  await open(page, "tools=failed");
  await page.getByTestId("tools-setup-button").click();
  await expect(page.getByTestId("tools-setup-error")).toBeVisible();
  await shot(page, info, "tools-setup-failed");
  await open(page, "tools=refused");
  await expect(page.getByTestId("view-tools-attention")).toBeVisible();
  await expect(page.getByTestId("tool-refused")).toContainText("GitHub no longer accepts this login");
  await shot(page, info, "tools-refused");
});

test("the palette opens the view", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("palette-button").click();
  await page.keyboard.type("cli tools");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("tools-view")).toBeVisible();
});
