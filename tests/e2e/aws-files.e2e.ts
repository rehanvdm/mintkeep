import { expect, test, type Locator } from "@playwright/test";
import { mockLog, openSettings, row, shot } from "./helpers";

/** Waits until the file is in use, unless it's meant to be refused. */
async function change(d: Locator, id: "aws-config" | "aws-credentials", path: string, refused = false) {
  if (!(await d.getByTestId(`${id}-path`).isVisible())) await d.getByTestId(`${id}-change`).click();
  await d.getByTestId(`${id}-path`).fill(path);
  await d.getByTestId(`${id}-apply`).click();
  if (refused) await expect(d.getByTestId(`${id}-error`)).toBeVisible();
  else await expect(d.getByTestId(`${id}-saved`)).toHaveText(path);
}

test("other AWS files: shown, errors per field, never blank, a new file shows the empty list, switching back", async ({ page }, info) => {
  await page.goto("/");
  await expect(row(page, "staging-dev")).toBeVisible();

  const d = await openSettings(page, "aws");
  const section = d.getByTestId("settings-aws-files");
  await expect(section.getByTestId("aws-config-saved")).toHaveText("~/aws-fixtures/config");
  await expect(section.getByTestId("aws-credentials-saved")).toHaveText("~/aws-fixtures/credentials");
  await expect(section.getByTestId("aws-files-default")).toHaveCount(0);
  await expect(d.getByTestId("settings-aws-cli")).toContainText("Version 2.31.0");
  await expect(d.getByTestId("aws-cli-saved")).toHaveText("/opt/homebrew/bin/aws");
  await shot(page, info, "settings-aws-files");

  await section.getByTestId("aws-config-change").click();
  const config = section.getByTestId("aws-config-path");
  await expect(config).toHaveValue("~/aws-fixtures/config");
  await expect(config).not.toHaveAttribute("placeholder");
  await expect(section.getByTestId("aws-config-apply")).toBeDisabled();
  await config.fill("");
  await expect(section.getByTestId("aws-config-apply")).toBeDisabled();
  await change(section, "aws-config", "~/missing/config", true);
  await expect(section.getByTestId("aws-config-error")).toHaveText("The folder ~/missing doesn't exist.");
  await expect(config).toHaveAttribute("aria-invalid", "true");
  await change(section, "aws-config", "~/aws-test/config");
  await expect(section.getByTestId("aws-config-saved")).toHaveText("~/aws-test/config");
  await change(section, "aws-credentials", "relative/credentials", true);
  await expect(section.getByTestId("aws-credentials-error")).toHaveText("Use a full path, e.g. ~/aws-test/config.");
  await shot(page, info, "settings-aws-files-error");

  await change(section, "aws-credentials", "~/aws-test/credentials");
  await expect(section.getByTestId("aws-credentials-saved")).toHaveText("~/aws-test/credentials");
  expect((await mockLog(page)).calls).toContain('setAwsFiles:{"configFile":"~/aws-test/config","credentialsFile":"~/aws-test/credentials"}');
  await shot(page, info, "settings-aws-files-custom");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("empty-state")).toContainText("~/aws-test/config");

  await page.getByTestId("settings-button").click();
  await expect(section.getByTestId("aws-config-saved")).toHaveText("~/aws-test/config");
  await change(section, "aws-config", "~/aws-fixtures/config");
  await change(section, "aws-credentials", "~/aws-fixtures/credentials");
  await expect(section.getByTestId("aws-credentials-saved")).toHaveText("~/aws-fixtures/credentials");
  await page.keyboard.press("Escape");
  await expect(row(page, "staging-dev")).toBeVisible();
});
