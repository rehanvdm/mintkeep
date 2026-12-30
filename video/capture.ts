// Takes the launch video's app footage: one screenshot per state of the real UI (mock Api, demo data), and where each
// clicked thing is. Run `bunx vite --config video/vite.config.ts --port 5199` first. Output: video/.out/app/.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Locator, type Page } from "@playwright/test";
import { openSettings, row } from "../tests/e2e/helpers";
import { AGENT_POLICY, AGENT_REASON, AGENT_TITLE, CHAT, CLIPBOARD, OTHER_CHATS, REMEMBERED } from "./demo";

// SOCIAL=1: a narrow window, for the portrait clips (social.js).
const SOCIAL = !!process.env.SOCIAL;
const OUT = join(import.meta.dir, SOCIAL ? ".out/social/" : ".out/app/");
mkdirSync(OUT, { recursive: true });
const VIEW = SOCIAL ? { width: 640, height: 700 } : { width: 1040, height: 690 };

const browser = await chromium.launch();
const badges: [number, string][] = [];
const boxes: Record<string, { x: number; y: number; w: number; h: number }> = {};

async function open(query: string): Promise<Page> {
  const page = await browser.newPage({ viewport: VIEW, deviceScaleFactor: 2, colorScheme: "dark", locale: "en-GB" });
  await page.clock.install({ time: new Date("2026-12-10T10:24:00") });
  await page.goto(`http://localhost:5199/?delay=0&${query}`);
  await page.addStyleTag({ content: `[data-testid=mode-label]{display:none} *{caret-color:transparent!important}` });
  await page.getByTestId("profile-row").first().waitFor();
  return page;
}

async function shot(page: Page, name: string) {
  await page.waitForTimeout(120);
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));
  await page.screenshot({ path: `${OUT}${name}.png` });
  console.log(name);
}

async function mark(name: string, l: Locator) {
  const b = (await l.boundingBox())!;
  boxes[name] = { x: b.x, y: b.y, w: b.width, h: b.height };
}

/** The caller then clicks it. */
async function hover(page: Page, name: string, l: Locator) {
  await mark(name, l);
  await l.hover();
  await shot(page, `${name}-hover`);
}

const away = (page: Page) => page.mouse.move(1, 400);

async function dismissToasts(page: Page) {
  for (const x of await page.locator("[data-toaster] button[aria-label=Dismiss]").all()) await x.click();
  await page.waitForTimeout(300);
}

async function installCli(page: Page) {
  const b = page.getByTestId("cli-tool-notice-install");
  if (await b.count()) await b.click();
  await b.waitFor({ state: "detached" });
  await dismissToasts(page);
}

async function humans() {
  const page = await open("sso=vault&vault=unlocked");
  await installCli(page);
  await away(page);
  await shot(page, "list");

  await page.keyboard.press("Meta+k");
  await page.getByTestId("palette-input").waitFor();
  await shot(page, "k00");
  const text = "prod admin";
  for (let i = 0; i < text.length; i++) {
    await page.keyboard.type(text[i]!);
    await shot(page, `k${String(i + 1).padStart(2, "0")}`);
  }
  await page.keyboard.press("Enter");
  await page.getByTestId("palette").waitFor({ state: "detached" });
  await page.waitForTimeout(1500);
  await shot(page, "k-opened");

  // No bookmarks here, so its button opens the console at once.
  const second = row(page, "data-engineer").getByTestId("open-firefox");
  await row(page, "data-engineer").hover();
  await hover(page, "second", second);
  await second.click();
  await page.waitForTimeout(1500);
  await shot(page, "second-opened");
  await dismissToasts(page);
  await away(page);
  await shot(page, "bm-start");

  await page.evaluate((link) => {
    window.__mkMock!.clipboard = link;
    window.__mkMock!.focusWindow();
  }, CLIPBOARD);
  await page.getByTestId("clipboard-save").waitFor();
  await shot(page, "clip");
  await mark("clip-save", page.getByTestId("clipboard-save"));
  await page.getByTestId("clipboard-save").hover();
  await shot(page, "clip-hover");
  await page.getByTestId("clipboard-save").click();
  await page.getByTestId("bookmark-dialog").waitFor();
  await page.getByTestId("bookmark-profile").selectOption("prod-admin");
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await away(page);
  await shot(page, "bm-dialog");
  await mark("bm-save", page.getByTestId("bookmark-save"));
  await page.getByTestId("bookmark-save").hover();
  await shot(page, "bm-dialog-hover");
  await page.getByTestId("bookmark-save").click();
  await page.getByTestId("bookmark-dialog").waitFor({ state: "detached" });
  await away(page);
  await shot(page, "bm-saved");
  const fox = row(page, "prod-admin").getByTestId("open-firefox");
  await row(page, "prod-admin").hover();
  await mark("fox", fox);
  await fox.hover();
  await shot(page, "bm-row-hover");
  await fox.click();
  await page.getByTestId("console-menu-content").waitFor();
  await shot(page, "bm-menu");
  const item = page.getByTestId("console-menu-bookmark").last();
  await mark("bm-item", item);
  await item.hover();
  await shot(page, "bm-menu-hover");
  await page.close();
}

async function vault() {
  const page = await open("");
  await away(page);
  await shot(page, "mv-list");
  const b = row(page, "prod-admin").getByTestId("move-sso-to-vault");
  await mark("mv-button", b);
  await b.hover();
  await shot(page, "mv-hover");
  await b.click();
  const d = page.getByTestId("move-sso-dialog");
  await d.getByTestId("move-sso-targets").waitFor();
  await page.waitForTimeout(300);
  await away(page);
  await shot(page, "mv-dialog");
  await mark("mv-move", d.getByTestId("move-sso-move"));
  await d.getByTestId("move-sso-move").hover();
  await shot(page, "mv-dialog-hover");
  await d.getByTestId("move-sso-move").click();
  await d.getByText("Unlock the vault").waitFor();
  await shot(page, "mv-unlock");
  await mark("mv-unlock", d);
  const input = d.locator("input").first();
  await input.focus();
  for (let i = 0; i < 12; i++) {
    await page.keyboard.type("x");
    await shot(page, `mv-pw${String(i + 1).padStart(2, "0")}`);
  }
  await input.fill("1234"); // the fixture vault's own password: too short to show
  await page.keyboard.press("Enter");
  await d.waitFor({ state: "detached" });
  await page.waitForTimeout(400);
  await away(page);
  await shot(page, "mv-done");
  await page.close();
}

async function moving() {
  const page = await open("sso=vault&vault=unlocked&imports=1");
  await installCli(page);
  await away(page);
  await shot(page, "im-list");
  const b = page.locator('[data-testid="import-notice"][data-source="granted"]').getByTestId("import-open");
  await hover(page, "im-open", b);
  await b.click();
  const d = page.getByTestId("import-dialog");
  await d.getByTestId("import-items").waitFor();
  await page.waitForTimeout(300);
  await away(page);
  await shot(page, "im-dialog");
  await hover(page, "im-submit", d.getByTestId("import-submit"));
  await d.getByTestId("import-submit").click();
  await d.waitFor({ state: "detached" });
  await away(page);
  await page.waitForTimeout(400);
  await shot(page, "im-done");

  await dismissToasts(page);
  const s = await openSettings(page, "general");
  const e = s.getByTestId("export-plain-open");
  await e.scrollIntoViewIfNeeded();
  await away(page);
  await shot(page, "ex-settings");
  await hover(page, "ex-open", e);
  await e.click();
  const x = page.getByTestId("export-plain-dialog");
  await x.waitFor();
  await away(page);
  await shot(page, "ex-dialog");
  await hover(page, "ex-confirm", x.getByTestId("export-plain-confirm"));
  await x.getByTestId("export-plain-confirm").click();
  await x.getByTestId("export-plain-done").waitFor();
  await away(page);
  await shot(page, "ex-done");
  await page.close();
}

async function connect() {
  const page = await open("sso=vault&vault=unlocked");
  await installCli(page);
  const s = await openSettings(page, "agent-setup");
  await away(page);
  await shot(page, "setup");
  for (const way of ["mcp", "skill", "md"]) await mark(`setup-${way}`, s.getByTestId(`agent-setup-${way}`));
  const copy = s.getByTestId("agent-setup-mcp").getByTestId("agent-setup-copy");
  await hover(page, "setup-copy", copy);
  await copy.click();
  await page.waitForTimeout(300);
  await shot(page, "setup-copied");
  await page.close();
}

type Ask = { caller: string; chat: string; title: string; reason: string; policy: object };
const request = (page: Page, a: Ask) =>
  page.evaluate((r) => window.__mkMock!.requestAgentAccess("prod-admin", r.reason, r.caller, r.policy, r.chat, r.title), a);

async function agents() {
  const page = await open("sso=vault&vault=unlocked");
  await installCli(page);
  const d = page.getByTestId("agent-dialog");
  const badge = row(page, "prod-admin").getByTestId("agent-grants-badge");
  // Two other chats got 10 minutes before: 4 and 7 of them are left when this one asks.
  for (const other of OTHER_CHATS) {
    await request(page, other);
    await d.waitFor();
    await d.getByTestId("agent-allow-more").click();
    await page.getByTestId("agent-allow-once").click();
    await d.waitFor({ state: "detached" });
    await page.clock.fastForward("03:00");
  }
  await badge.waitFor();
  if ((await badge.getAttribute("aria-expanded")) === "false") await badge.click();
  await away(page);
  await shot(page, "ag-list");
  await page.evaluate(() => window.__mkMock!.guardBlocked({ kind: "path", caller: "Claude Code", tool: "Read", what: "/Users/jane/.aws/credentials", folder: "orders", agentSession: "7f3c91d2-4b18" }));
  await request(page, { caller: "Claude Code", chat: CHAT, title: AGENT_TITLE, reason: AGENT_REASON, policy: AGENT_POLICY });
  await d.waitFor();
  await page.waitForTimeout(300);
  await shot(page, "ask");
  await mark("ask-more", d.getByTestId("agent-allow-more"));
  await d.getByTestId("agent-allow-more").click();
  await shot(page, "ask-menu");
  const once = page.getByTestId("agent-allow-once");
  await mark("ask-allow", once);
  await once.hover();
  await shot(page, "ask-hover");
  await once.click();
  await d.waitFor({ state: "detached" });
  await away(page);
  await shot(page, "grant-10");
  for (let m = 9; m >= 1; m--) {
    // The first minute is shorter, so the rest of them don't fall just past the minute.
    await page.clock.fastForward(m === 9 ? "00:50" : "01:00");
    await shot(page, `grant-${String(m).padStart(2, "0")}`);
    badges.push([Number(await page.getByTestId("agent-grants-count").textContent()), (await page.getByTestId("agent-grants-left").textContent())!.trim()]);
  }
  await page.clock.fastForward("01:20");
  await shot(page, "grant-00");

  const nightly = { caller: "Claude Code", chat: "a7730e15-9c02", ...REMEMBERED };
  await request(page, nightly);
  await d.waitFor();
  await page.waitForTimeout(300);
  await away(page);
  await shot(page, "re-ask");
  await hover(page, "re-box", d.getByTestId("agent-remember"));
  await d.getByTestId("agent-remember").click();
  await shot(page, "re-ticked");
  await hover(page, "re-allow", d.getByTestId("agent-allow-hour"));
  await d.getByTestId("agent-allow-hour").click();
  await d.waitFor({ state: "detached" });
  await page.clock.fastForward("02:00:00");
  await request(page, { ...nightly, chat: "e05b6f48-11d7" });
  await page.waitForTimeout(300);
  const s = await openSettings(page, "agent-permissions");
  await s.getByTestId("agents-remembered-toggle").click();
  await s.getByTestId("agents-remembered").scrollIntoViewIfNeeded();
  await away(page);
  await shot(page, "re-list");
  await page.keyboard.press("Escape");

  await page.evaluate(() => window.__mkMock!.guardBlocked({ kind: "env", caller: "Codex", tool: "shell", what: "printenv", folder: "billing", agentSession: "0199a4c2-7e1b" }));
  await request(page, { caller: "Codex", chat: "0199a4c2-7e1b", title: "Clean up old reports", reason: "Delete the old buckets", policy: { Version: "2012-10-17", Statement: [{ Effect: "Allow", Action: "s3:DeleteBucket", Resource: "arn:aws:s3:::acme-old-reports" }] } });
  await d.waitFor();
  await page.waitForTimeout(300);
  await away(page);
  await shot(page, "deny-ask");
  await hover(page, "deny", d.getByTestId("agent-deny"));
  await d.getByTestId("agent-deny").click();
  await d.waitFor({ state: "detached" });
  await openSettings(page, "agent-activity");
  await s.getByTestId("agents-group").first().waitFor();
  for (const g of await s.getByTestId("agents-group").all()) {
    const t = g.getByTestId("agents-group-toggle");
    if ((await t.getAttribute("aria-expanded")) === "false") await t.click();
  }
  await s.getByTestId("agents-group").first().scrollIntoViewIfNeeded();
  await away(page);
  await shot(page, "activity");
  await page.close();
}

await humans();
await moving();
await connect();
await vault();
await agents();
writeFileSync(`${OUT}boxes.json`, JSON.stringify({ ...boxes, badges }, null, 1));
await browser.close();
