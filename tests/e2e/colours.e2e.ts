import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { mockLog, openRowConsole, row, shot } from "./helpers";

const PICTURE = join(import.meta.dirname, "../fixtures/group-picture.png");

async function load(page: Page, query = "") {
  await page.goto(`/${query}`);
  await expect(page.getByTestId("profile-row").first()).toBeVisible();
}
const meta = async (page: Page) => JSON.parse((await mockLog(page)).metaText);
const group = (page: Page, name: string) => page.getByTestId("group").filter({ has: page.getByTestId("group-name").getByText(name, { exact: true }) });
async function choose(page: Page, locator: ReturnType<Page["locator"]>) {
  await locator.focus();
  await page.keyboard.press("Enter");
}

test("groups: boxed, with a picture or initials on their colour; rows show their colour", async ({ page }, info) => {
  await load(page);
  const acme = group(page, "Acme").getByTestId("group-avatar");
  await expect(acme).toHaveAttribute("data-kind", "initials");
  await expect(acme).toHaveAttribute("data-colour", "blue");
  await expect(acme).toHaveText("A");
  await expect(group(page, "Personal").getByTestId("group-avatar")).toHaveAttribute("data-kind", "image");
  await expect(group(page, "Ungrouped").getByTestId("group-avatar")).toHaveCount(0);

  await expect(row(page, "prod-admin")).toHaveAttribute("data-colour", "red");
  await expect(row(page, "prod-admin").getByTestId("row-colour")).toBeVisible();
  await expect(row(page, "ci-deployer").getByTestId("row-colour")).toHaveCount(0);

  await group(page, "Personal").getByTestId("group-toggle").click();
  await expect(group(page, "Personal").getByTestId("group-count")).toHaveText("· 3 accounts");
  await shot(page, info, "group-boxes");
});

test("edit a group: choose a picture and a colour, then remove the picture", async ({ page }, info) => {
  await load(page);
  await group(page, "Acme").getByTestId("group-menu").click();
  await expect(page.getByTestId("group-rename")).toHaveText("Edit group…");
  await page.getByTestId("group-rename").click();
  const d = page.getByTestId("group-dialog");
  await expect(d.getByRole("radio", { name: "Blue" })).toHaveAttribute("aria-checked", "true");

  await d.getByTestId("group-picture-input").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hi") });
  await expect(d.getByTestId("group-picture-error")).toContainText("Use a PNG, JPEG, WebP or GIF picture.");

  await d.getByTestId("group-picture-input").setInputFiles(PICTURE);
  await expect(d.getByTestId("group-picture-preview").getByTestId("group-avatar")).toHaveAttribute("data-kind", "image");
  await expect(d.getByTestId("group-picture-error")).toHaveCount(0);
  await d.getByRole("radio", { name: "Green" }).click();
  await shot(page, info, "group-edit-picture");
  await d.getByTestId("group-submit").click();
  await expect(d).toBeHidden();
  await expect(group(page, "Acme").getByTestId("group-avatar")).toHaveAttribute("data-kind", "image");
  await expect(group(page, "Acme").getByTestId("group-avatar")).toHaveAttribute("data-colour", "green");
  await shot(page, info, "group-picture-ring");
  const saved = (await meta(page)).groups[0];
  expect(saved).toMatchObject({ id: "fixture-acme", name: "Acme", colour: "green" });
  expect(saved.image).toMatch(/^data:image\/png;base64,/);
  const size = await page.evaluate(async (src) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    return [img.naturalWidth, img.naturalHeight];
  }, saved.image);
  expect(size).toEqual([96, 96]);

  await group(page, "Acme").getByTestId("group-menu").click();
  await page.getByTestId("group-rename").click();
  await d.getByTestId("group-picture-remove").click();
  await expect(d.getByTestId("group-picture-preview").getByTestId("group-avatar")).toHaveAttribute("data-colour", "green");
  await d.getByTestId("group-submit").click();
  await expect(group(page, "Acme").getByTestId("group-avatar")).toHaveAttribute("data-kind", "initials");
  expect((await meta(page)).groups[0]).toEqual({ id: "fixture-acme", name: "Acme", colour: "green" });
});

test("a new group previews its initials; the colour picked is kept", async ({ page }, info) => {
  await load(page, "?groups=none");
  await page.getByTestId("new-group").click();
  const d = page.getByTestId("group-dialog");
  await d.getByTestId("group-name-input").fill("Client A");
  const preview = d.getByTestId("group-picture-preview").getByTestId("group-avatar");
  await expect(preview).toHaveText("CA");
  await d.getByRole("radio", { name: "Purple" }).click();
  await expect(preview).toHaveAttribute("data-colour", "purple");
  await shot(page, info, "group-new-colour");
  await d.getByTestId("group-submit").click();
  const avatar = group(page, "Client A").getByTestId("group-avatar");
  await expect(avatar).toHaveText("CA");
  await expect(avatar).toHaveAttribute("data-colour", "purple");

  await page.getByTestId("new-group").click();
  await d.getByTestId("group-name-input").fill("Work");
  const shown = await preview.getAttribute("data-colour");
  await d.getByTestId("group-submit").click();
  await expect(group(page, "Work").getByTestId("group-avatar")).toHaveAttribute("data-colour", shown!);
  expect((await meta(page)).groups[1]).toMatchObject({ name: "Work", colour: shown });
});

test("profile colour: ⋯ → Colour, Edit profile, the palette's dot and the Firefox container", async ({ page }, info) => {
  await load(page);
  await row(page, "ci-deployer").getByTestId("profile-menu").click();
  await page.getByTestId("menu-colour").click();
  await expect(page.getByTestId("menu-colour-item")).toHaveCount(8);
  await expect(page.getByTestId("menu-colour-none")).toHaveCount(0);
  await shot(page, info, "row-colour-menu");
  await choose(page, page.locator('[data-testid="menu-colour-item"][data-colour="pink"]'));
  await expect(row(page, "ci-deployer")).toHaveAttribute("data-colour", "pink");
  await expect.poll(async () => (await meta(page)).profiles["ci-deployer"]).toEqual({ colour: "pink" });
  await expect(group(page, "Acme").locator('[data-profile="ci-deployer"]')).toHaveCount(1);

  await row(page, "ci-deployer").getByTestId("profile-menu").click();
  await page.getByTestId("menu-edit").click();
  const d = page.getByTestId("profile-edit-dialog");
  const swatches = d.getByTestId("details-colour");
  await expect(swatches.getByRole("radio", { name: "Pink" })).toHaveAttribute("aria-checked", "true");
  await swatches.getByRole("radio", { name: "Pink" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(swatches.getByRole("radio", { name: "Purple" })).toHaveAttribute("aria-checked", "true");
  await swatches.getByRole("radio", { name: "Purple" }).scrollIntoViewIfNeeded();
  await shot(page, info, "details-colour");
  await swatches.getByRole("radio", { name: "No colour" }).click();
  await d.getByTestId("edit-save").click();
  await expect(d).toBeHidden();
  await expect(row(page, "ci-deployer").getByTestId("row-colour")).toHaveCount(0);
  await expect.poll(async () => (await meta(page)).profiles["ci-deployer"]).toBeUndefined();

  await page.keyboard.press("ControlOrMeta+k");
  await page.getByTestId("palette-input").fill("prod-admin");
  await expect(page.getByTestId("palette-colour").first()).toBeVisible();
  await page.keyboard.press("Escape");

  await openRowConsole(page, "prod-admin");
  await expect.poll(async () => (await mockLog(page)).opened.at(-1) ?? "").toContain("ext+container:");
  const link = (await mockLog(page)).opened.at(-1)!;
  expect(new URLSearchParams(link.slice("ext+container:".length)).get("color")).toBe("red");
});
