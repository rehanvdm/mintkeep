import { expect, test } from "@playwright/test";
import { shot } from "./helpers";

test("empty state", async ({ page }, info) => {
  await page.goto("/?scenario=empty");
  await expect(page.getByTestId("empty-state")).toContainText("No AWS profiles yet");
  await shot(page, info, "empty-state");
});

test("loading state", async ({ page }, info) => {
  await page.goto("/?delay=60000");
  await expect(page.getByTestId("loading")).toBeVisible();
  await shot(page, info, "loading");
});

test("load error with retry", async ({ page }, info) => {
  await page.goto("/?scenario=load-error");
  await expect(page.getByTestId("load-error")).toContainText("EACCES");
  await shot(page, info, "load-error");
});

test("AWS CLI missing", async ({ page }, info) => {
  await page.goto("/?scenario=no-cli");
  await expect(page.getByTestId("cli-notice")).toContainText("AWS CLI v2 not found");
  await page.locator('[data-profile="tooling"] [data-testid="open-cli"]').click();
  await expect(page.getByTestId("toast-error")).toContainText("needs the AWS CLI v2");
  await shot(page, info, "cli-missing");
});

test("AWS CLI v1", async ({ page }) => {
  await page.goto("/?scenario=cli-v1");
  await expect(page.getByTestId("cli-notice")).toContainText("AWS CLI 1.29.0 is too old");
});

test("config warnings", async ({ page }, info) => {
  await page.goto("/?scenario=warnings");
  const w = page.getByTestId("warnings");
  await expect(w).toContainText("2 problems in your AWS config files");
  await w.locator("summary").click();
  await expect(w).toContainText("in the AWS config more than once");
  await shot(page, info, "warnings");
});
