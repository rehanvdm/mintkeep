import { expect, test, type Page } from "@playwright/test";
import contents from "../fixtures/vault-contents.json" with { type: "json" };
import { allowFromMenu, mockLog, openSettings, row, shot, unlockForChange } from "./helpers";

/** These tests are from before scoped credentials only, so it's off; agent-policy.e2e.ts covers it on. */
async function load(page: Page, query = "") {
  const q = query.includes("scoped=") ? query : query ? `${query}&scoped=off` : "?scoped=off";
  await page.goto(`/${q}`);
  await expect(page.getByTestId("profile-row").first()).toBeVisible();
}

const changed = async (page: Page, change: object) =>
  expect.poll(async () => (await mockLog(page)).calls).toContain(`changeAgentSecurity:${JSON.stringify(change)}`);

const ask = (page: Page, profile: string, reason?: string, caller?: string) =>
  page.evaluate(([p, r, c]) => window.__mkMock!.requestAgentAccess(p!, r, c), [profile, reason, caller] as const);

test("an agent's request: who, which profile, why; Enter allows 1 hour (the default answer), then no second prompt", async ({ page }, info) => {
  await load(page);
  await ask(page, "prod-admin", "List the S3 buckets in production to find the old backups");
  const d = page.getByTestId("agent-dialog");
  await expect(d).toContainText("Claude Code wants to use prod-admin");
  await expect(d.getByTestId("agent-reason")).toHaveText("List the S3 buckets in production to find the old backups");
  await expect(d.getByTestId("kind-badge")).toBeVisible();
  await shot(page, info, "agent-prompt");
  await expect(d.getByTestId("agent-allow-hour")).toBeFocused();
  // Enter still gives the primary answer when no button has focus (the Mac app's WebKit can leave it unfocused).
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Enter");
  await expect(d).toBeHidden();
  await expect.poll(async () => (await mockLog(page)).agentResults).toEqual(["ready"]);
  expect((await mockLog(page)).calls).toContain("answerAgentPrompt:hour");

  await ask(page, "prod-admin");
  await expect.poll(async () => (await mockLog(page)).agentResults).toEqual(["ready", "reused"]);
  await expect(d).toBeHidden();
});

test("Until session ends: offered for SSO and vault profiles only, and logged as such", async ({ page }, info) => {
  await load(page);
  await ask(page, "tooling");
  const d = page.getByTestId("agent-dialog");
  await expect(d.getByTestId("agent-allow-hour")).toBeVisible();
  await page.getByTestId("agent-allow-more").click();
  await expect(page.getByTestId("agent-allow-once")).toBeVisible();
  await expect(page.getByTestId("agent-allow-session")).toHaveCount(0);
  await shot(page, info, "agent-prompt-menu");
  await page.keyboard.press("Escape");
  await d.getByTestId("agent-deny").click();
  await expect(d).toBeHidden();

  await ask(page, "prod-admin", "Tail the deploy logs");
  await allowFromMenu(page, "session");
  await expect(d).toBeHidden();
  await expect.poll(async () => (await mockLog(page)).agentResults).toEqual(["agent_denied", "ready"]);
  expect((await mockLog(page)).calls).toContain("answerAgentPrompt:session");
});

test("Deny, and a request without a reason", async ({ page }, info) => {
  await load(page);
  await ask(page, "staging-dev", undefined, "Codex");
  const d = page.getByTestId("agent-dialog");
  await expect(d).toContainText("Codex wants to use staging-dev");
  await expect(d.getByTestId("agent-reason")).toHaveText("Codex didn't say why.");
  await shot(page, info, "agent-prompt-no-reason");
  await page.mouse.click(5, 5);
  await expect(d).toBeVisible();
  await d.getByTestId("agent-deny").click();
  await expect(d).toBeHidden();
  await expect.poll(async () => (await mockLog(page)).agentResults).toEqual(["agent_denied"]);
  await expect(page.getByTestId("toast-error")).toHaveCount(0);
});

test("allowed, then the expired SSO sign-in happens by itself", async ({ page }) => {
  await load(page);
  await ask(page, "expired-sso", "Read the CloudWatch alarms");
  await page.getByTestId("agent-dialog").getByTestId("agent-allow-hour").click();
  await expect.poll(async () => (await mockLog(page)).agentResults).toEqual(["ready"]);
  expect((await mockLog(page)).calls).toContain("answerAgentPrompt:hour");
  expect((await mockLog(page)).calls).toContain("ssoLogin:session:acme");
});

test("an agent's AWS CLI asking for a locked vault profile: one dialog asks for the password too", async ({ page }, info) => {
  await load(page);
  await page.evaluate(() => window.__mkMock!.requestCredentials("dev-user", "Claude Code"));
  const d = page.getByTestId("agent-dialog");
  await expect(d).toContainText("Claude Code wants to use dev-user");
  await expect(d.getByTestId("agent-allow-hour")).toBeDisabled();
  await expect(d.getByTestId("agent-password")).toBeFocused();
  await shot(page, info, "agent-then-unlock");

  await d.getByTestId("agent-password").fill("wrong");
  await allowFromMenu(page, "once");
  await expect(d.getByTestId("agent-error")).toBeVisible();
  await shot(page, info, "agent-unlock-wrong");
  expect((await mockLog(page)).calls).not.toContain("answerAgentPrompt:once");
  expect((await mockLog(page)).calls).not.toContain("answerAgentPrompt:hour");

  await d.getByTestId("agent-password").fill("1234");
  await d.getByTestId("agent-password").press("Enter");
  await expect(d).toBeHidden();
  await expect(page.getByTestId("unlock-dialog")).toBeHidden();
  // dev-user has an MFA device: its code is still asked for (a code can't be checked before the yes).
  await page.getByTestId("mfa-dialog").getByTestId("mfa-code").pressSequentially("123456");
  await expect.poll(async () => (await mockLog(page)).cliResults).toEqual(["ok"]);
  expect((await mockLog(page)).calls).toContain("answerAgentPrompt:hour");
});

test("an agent's request on a computer without the vault key: the dialog asks for it too", async ({ page }, info) => {
  await load(page, "?vault=key-needed");
  await page.evaluate(() => window.__mkMock!.requestCredentials("dev-user", "Claude Code"));
  const d = page.getByTestId("agent-dialog");
  await d.getByTestId("agent-password").fill("1234");
  await d.getByTestId("vault-key-input").fill("not a key");
  await expect(d).toContainText("A vault key looks like mintkeep_");
  await expect(d.getByTestId("agent-allow-hour")).toBeDisabled();
  await d.getByTestId("vault-key-input").fill(contents.vaultKey);
  await shot(page, info, "agent-vault-key");
  await allowFromMenu(page, "once");
  await page.getByTestId("mfa-dialog").getByTestId("mfa-code").pressSequentially("123456");
  await expect.poll(async () => (await mockLog(page)).cliResults).toEqual(["ok"]);
});

test("the vault already unlocked: no password field in the agent dialog", async ({ page }) => {
  await load(page);
  await page.evaluate(() => window.__mkMock!.requestCredentials("dev-user", "Claude Code"));
  const d = page.getByTestId("agent-dialog");
  await d.getByTestId("agent-password").fill("1234");
  await allowFromMenu(page, "once");
  await page.getByTestId("mfa-dialog").getByTestId("mfa-code").pressSequentially("123456");
  await expect.poll(async () => (await mockLog(page)).cliResults).toEqual(["ok"]);
  await page.evaluate(() => window.__mkMock!.requestCredentials("dev-user", "Codex"));
  await expect(d).toContainText("Codex wants to use dev-user");
  await expect(d.getByTestId("agent-password")).toHaveCount(0);
  await expect(d.getByTestId("agent-allow-hour")).toBeEnabled();
});

const meta = async (page: Page) => JSON.parse((await mockLog(page)).metaText);

test("Settings → Agents → Permissions (was Access): the default, groups folded with their rule, profiles under them", async ({ page }, info) => {
  await load(page);
  const d = await openSettings(page, "agent-permissions");
  await expect(d.getByTestId("settings-page-title")).toHaveText("Permissions");
  await expect(d.locator("header")).toContainText("Agents");
  await expect(d.getByTestId("agents-default-rule")).toHaveValue("ask");
  await expect(d.getByTestId("agents-default").getByTestId("settings-info")).toHaveAttribute("aria-label", /IAM/);
  const acme = d.locator('[data-testid="agents-group"]').filter({ has: page.getByTestId("agents-group-name").getByText("Acme", { exact: true }) });
  await expect(d.getByTestId("agents-profile")).toHaveCount(0);
  await expect(d.getByTestId("agents-group-name").last()).toHaveText("Ungrouped");
  await shot(page, info, "agents-permissions");

  // Default Deny, the Acme group Allow, prod-admin (in Acme) Deny of its own.
  // The rules live in the vault: with it locked, every change asks to unlock it.
  await d.getByTestId("agents-default-rule").selectOption("deny");
  await expect(page.getByTestId("unlock-dialog")).toContainText("Changing this setting needs the vault");
  await shot(page, info, "agents-rule-unlock");
  await unlockForChange(page);
  await changed(page, { kind: "rule", target: { scope: "default" }, rule: "deny" });
  await expect(acme.getByTestId("agents-group-rule").locator("option").first()).toHaveText("Default (Deny)");
  await acme.getByTestId("agents-group-rule").selectOption("allow");
  await unlockForChange(page);
  await expect(acme.getByTestId("agents-group-rule")).toHaveValue("allow");
  await acme.getByTestId("agents-group-toggle").click();
  const prod = acme.getByTestId("agents-profile").filter({ hasText: "prod-admin" });
  await expect(prod.getByTestId("agents-profile-rule").locator("option").first()).toHaveText("Acme (Allow)");
  await prod.getByTestId("agents-profile-rule").selectOption("deny");
  await unlockForChange(page);
  await changed(page, { kind: "rule", target: { scope: "profile", name: "prod-admin" }, rule: "deny" });
  await expect(acme.getByTestId("agents-group-toggle")).toContainText("1 with their own rule");
  await shot(page, info, "agents-permissions-rules");

  await prod.getByTestId("agents-profile-rule").selectOption("");
  await unlockForChange(page);
  await changed(page, { kind: "rule", target: { scope: "profile", name: "prod-admin" }, rule: null });
  expect(JSON.stringify(await meta(page))).not.toContain('"agent');

  await d.getByTestId("agents-default-rule").selectOption("allow");
  await page.getByTestId("unlock-cancel").click();
  await expect(d.getByTestId("agents-default-rule")).toHaveValue("deny");
  await expect(d.getByTestId("settings-error")).toHaveCount(0);
});

const LONG_REASON =
  "List the S3 buckets in production to find the old backups, then read the lifecycle rules on each one so I can tell which backups expire before the migration finishes next week.";

test("Settings → Agents → Activity: requests live; who, which profile, why, what happened", async ({ page }, info) => {
  await load(page);
  const d = await openSettings(page, "agent-activity");
  await expect(d.getByTestId("agents-requests-empty")).toBeVisible();
  await ask(page, "prod-admin", LONG_REASON);
  await allowFromMenu(page, "once");
  await expect.poll(async () => (await mockLog(page)).agentResults).toEqual(["ready"]);
  await ask(page, "staging-dev", undefined, "Codex");
  await page.getByTestId("agent-dialog").getByTestId("agent-deny").click();
  await expect.poll(async () => (await mockLog(page)).agentResults).toEqual(["ready", "agent_denied"]);
  await page.evaluate(() => window.__mkMock!.requestCredentials("prod-admin", "Claude Code"));
  await page.evaluate(() => window.__mkMock!.requestCredentials("prod-admin", "Claude Code"));
  // (The mock's broker only serves vault profiles: "not_in_vault" is past the agent check.)
  await expect.poll(async () => (await mockLog(page)).cliResults).toEqual(["not_in_vault", "not_in_vault"]);
  const rows = d.getByTestId("agents-request");
  await expect(rows).toHaveCount(2);
  await expect(d.getByTestId("agents-group")).toHaveCount(2);
  await expect(d.getByTestId("agents-group").nth(0)).toContainText("Codex");
  await expect(rows.nth(0)).toContainText("staging-dev");
  await expect(rows.nth(0).getByTestId("agents-request-decision")).toHaveText("Denied");
  await expect(rows.nth(0).getByTestId("agents-request-decision")).toHaveAttribute("title", "You clicked Deny");
  await expect(rows.nth(0).getByTestId("agents-request-time")).toHaveCount(0);
  await expect(rows.nth(1).getByTestId("agents-request-what")).toHaveText(`“${LONG_REASON}”`);
  await expect(rows.nth(1).getByTestId("agents-request-decision")).toHaveText(/^(9|10)m left$/);
  await expect(rows.nth(1).getByTestId("agents-request-decision")).toHaveAttribute("data-live", "true");
  await expect(rows.nth(0).getByTestId("agents-request-decision")).toHaveAttribute("data-live", "false");
  await expect(d.getByTestId("agents-request-full")).toHaveCount(0);
  await shot(page, info, "agents-requests");

  await expect(rows.nth(0).getByTestId("agents-request-toggle")).toBeDisabled();

  await rows.nth(1).getByTestId("agents-request-toggle").click();
  await expect(rows.nth(1).getByTestId("agents-request-time")).toHaveText(/^Ends .* · last used /);
  await expect(rows.nth(1).getByTestId("agents-request-reason")).toHaveText(LONG_REASON);
  await expect(rows.nth(1).getByTestId("agents-request-what")).toHaveCount(0);
  await shot(page, info, "agents-request-open");
  await rows.nth(1).getByTestId("agents-request-toggle").click();
  await expect(rows.nth(1).getByTestId("agents-request-full")).toHaveCount(0);
});

test("stopping the profile's session ends the agents' grants on it", async ({ page }) => {
  await load(page, "?sessions=1");
  await ask(page, "prod-admin", "List the buckets");
  await allowFromMenu(page, "once");
  const badge = row(page, "prod-admin").getByTestId("agent-grants-badge");
  await expect(badge).toBeVisible();
  await row(page, "prod-admin").getByTestId("session-stop").click();
  await expect(badge).toHaveCount(0);
});

test("agent grants on the row: a badge per profile, a line per agent shown by default, End; Requests says live / ended", async ({ page }, info) => {
  await page.clock.install();
  await load(page, "?sessions=1");
  await ask(page, "prod-admin", "List the S3 buckets in production to find the old backups");
  await allowFromMenu(page, "once");
  await expect.poll(async () => (await mockLog(page)).agentResults).toEqual(["ready"]);
  await ask(page, "prod-admin", undefined, "Codex");
  await expect(page.getByTestId("agent-dialog")).toContainText("Codex wants to use prod-admin");
  await page.getByTestId("agent-dialog").getByTestId("agent-allow-hour").click();
  await expect.poll(async () => (await mockLog(page)).agentResults).toEqual(["ready", "ready"]);

  const prod = row(page, "prod-admin");
  const badge = prod.getByTestId("agent-grants-badge");
  await expect(badge).toBeVisible();
  await expect(badge.getByTestId("agent-grants-count")).toHaveText("2");
  await expect(badge.getByTestId("agent-grants-left")).toHaveText(/^(59m|1h)$/);
  await expect(badge).toHaveAttribute("title", /2 agents can use this profile without asking · longest until/);
  await expect(row(page, "staging-dev").getByTestId("agent-grants-badge")).toHaveCount(0);
  await expect(prod.getByTestId("session-timer")).toHaveAttribute("title", /^AWS session: /);
  await shot(page, info, "agent-grants-badge");

  const lines = prod.getByTestId("agent-grant");
  await expect(lines).toHaveCount(2);
  await expect(lines.nth(0)).toHaveText(/^Codex\s*didn't say why\s*(59m|1h) left$/);
  await expect(lines.nth(1).getByTestId("agent-grant-details")).toHaveText(/^Claude Code\s*“List the S3 buckets in production to find the old backups”$/);
  await expect(lines.nth(1).getByTestId("agent-grant-left")).toHaveText(/^(9|10)m left$/);
  await expect(lines.nth(1)).not.toContainText("Allowed for");
  await shot(page, info, "agent-grants-open");

  // Near the end the 10-minute one turns amber; once it runs out it stays as "ended" while the list is open.
  await page.clock.fastForward("08:30");
  await expect(lines.nth(1).getByTestId("agent-grant-left")).toHaveText("1m left");
  await page.clock.fastForward("02:00");
  await expect(lines).toHaveCount(2);
  await expect(lines.nth(1)).toHaveAttribute("data-ended", "true");
  await expect(lines.nth(1).getByTestId("agent-grant-left")).toHaveText("ended");
  await expect(lines.nth(1).getByTestId("agent-grant-end")).toHaveCount(0);
  await expect(badge.getByTestId("agent-grants-count")).toHaveText("1");
  await shot(page, info, "agent-grants-ended");
  await badge.click();
  await expect(prod.getByTestId("agent-grants")).toHaveCount(0);
  await badge.click();
  await expect(lines).toHaveCount(1);

  await lines.first().getByTestId("agent-grant-details").click();
  const d = page.getByTestId("settings-dialog");
  await expect(d.locator('[data-testid="settings-page"][data-page="agent-activity"]')).toBeVisible();
  const focused = d.locator('[data-testid="agents-request"][data-focused]');
  await expect(focused).toContainText("prod-admin");
  await expect(focused.getByTestId("agents-request-decision")).toHaveText("49m left");
  await expect(focused.getByTestId("agents-request-time")).toHaveText(/^Ends /);
  await shot(page, info, "agents-requests-focus");
  await page.keyboard.press("Escape");
  await expect(d).toBeHidden();

  await lines.first().getByTestId("agent-grant-end").click();
  await expect.poll(async () => (await mockLog(page)).calls).toContain("endAgentGrant:prod-admin:Codex");
  await expect(prod.getByTestId("agent-grants")).toHaveCount(0);
  await expect(badge).toHaveCount(0);

  await openSettings(page, "agent-activity");
  const rows = d.getByTestId("agents-request");
  await expect(d.getByTestId("agents-group")).toHaveCount(2);
  await expect(rows).toHaveCount(0);
  for (const i of [0, 1]) await d.getByTestId("agents-group-toggle").nth(i).click();
  await expect(rows.nth(0).getByTestId("agents-request-decision")).toHaveText("Allowed for 1 h");
  await expect(rows.nth(1).getByTestId("agents-request-decision")).toHaveText("Allowed for 10 min");
  await expect(rows.nth(1).getByTestId("agents-request-decision")).toHaveAttribute("data-live", "false");
  for (const i of [0, 1]) await rows.nth(i).getByTestId("agents-request-toggle").click();
  await expect(rows.nth(0).getByTestId("agents-request-time")).toHaveText("Ended early");
  await expect(rows.nth(1).getByTestId("agents-request-time")).toHaveText(/^Ended \d/);
  await shot(page, info, "agents-requests-ended");
});

test("Settings → Agents → Activity: what the guard hook blocked, under the requests", async ({ page }, info) => {
  await load(page);
  const d = await openSettings(page, "agent-activity");
  await expect(d.getByTestId("settings-page-title")).toHaveText("Activity");
  await expect(d.locator("h3")).toHaveText(["Agent sessions"]);
  await expect(d.getByTestId("agents-requests-empty")).toBeVisible();
  await shot(page, info, "agents-activity-empty");
  await page.evaluate(() => {
    const m = window.__mkMock!;
    m.guardBlocked({ kind: "path", caller: "Claude Code", tool: "Read", what: "/Users/sam/.aws/credentials", folder: "shop-api" });
    m.guardBlocked({ kind: "print", caller: "Codex", tool: "shell", what: "AWS_SESSION_TOKEN=abc123 aws sts get-session-token --profile prod-admin", agentSession: "0199a4c2-7e1b-7c30-9f4e-2b8d5a61c0e3" });
    m.guardBlocked({ kind: "env", caller: "Claude Code", tool: "Bash", what: "env | grep AWS", folder: "shop-api" });
    m.guardBlocked({ kind: "env", caller: "Claude Code", tool: "Bash", what: "env | grep AWS", folder: "shop-api" });
  });
  // Grouped by chat: Claude Code gave no session ID (one group for the agent), Codex did (its own group).
  const groups = d.getByTestId("agents-group");
  await expect(groups).toHaveCount(2);
  await expect(groups.nth(0).getByTestId("agents-group-title")).toHaveText("no session ID");
  await expect(groups.nth(0).getByTestId("agents-group-summary")).toHaveText("2 blocked");
  await expect(groups.nth(0).getByTestId("agents-group-session")).toHaveCount(0);
  await expect(groups.nth(1).getByTestId("agents-group-title")).toHaveText("0199a4c2");
  const rows = d.getByTestId("agents-blocked");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText("Bash · in shop-api · 2×");
  await expect(rows.nth(0).getByTestId("agents-blocked-kind")).toHaveText("Secret env vars");
  await expect(rows.nth(1).getByTestId("agents-blocked-kind")).toHaveText("AWS files");
  await expect(rows.nth(2).getByTestId("agents-blocked-what")).toHaveText("AWS_SESSION_TOKEN=… aws sts get-session-token --profile prod-admin");
  await expect(rows.nth(2).getByTestId("agents-blocked-kind")).toHaveText("Prints credentials");
  await expect(groups.nth(1).getByTestId("agents-session")).toHaveText("0199a4c2-7e1b-7c30-9f4e-2b8d5a61c0e3");
  await groups.nth(1).getByTestId("agents-session-copy").click();
  await expect.poll(async () => (await mockLog(page)).copied.at(-1)).toBe("0199a4c2-7e1b-7c30-9f4e-2b8d5a61c0e3");
  await rows.nth(0).scrollIntoViewIfNeeded();
  await shot(page, info, "agents-blocked");
  await groups.nth(1).getByTestId("agents-group-toggle").click();
  await expect(groups.nth(1).getByTestId("agents-blocked")).toHaveCount(0);
  await groups.nth(1).getByTestId("agents-group-toggle").click();

  const long = "cd services/billing &&\nAWS_SESSION_TOKEN=abc aws --profile prod-admin --region eu-west-1 configure export-credentials --format env-no-export > /tmp/creds.env && source /tmp/creds.env && terraform plan -var-file=prod.tfvars";
  await page.evaluate((what) => window.__mkMock!.guardBlocked({ kind: "print", caller: "Claude Code", tool: "Bash", what, folder: "infra" }), long);
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(0).getByTestId("agents-blocked-what")).toHaveText("cd services/billing && …");
  await expect(rows.nth(0).getByTestId("agents-blocked-full")).toHaveCount(0);
  await rows.nth(0).getByTestId("agents-blocked-toggle").click();
  await expect(rows.nth(0).getByTestId("agents-blocked-command")).toHaveText(long.replace("TOKEN=abc", "TOKEN=…"));
  await expect(rows.nth(0).getByTestId("agents-blocked-what")).toHaveCount(0);
  await shot(page, info, "agents-blocked-open");
  await rows.nth(0).getByTestId("agents-blocked-copy").click();
  await expect.poll(async () => (await mockLog(page)).copied.at(-1)).toBe(long.replace("TOKEN=abc", "TOKEN=…"));
  await rows.nth(0).getByTestId("agents-blocked-toggle").click();
  await expect(rows.nth(0).getByTestId("agents-blocked-full")).toHaveCount(0);
});

test("Settings → Agents → Activity: a chat's title names its group, the prompt and the grant", async ({ page }, info) => {
  await load(page);
  await page.evaluate(() => {
    const m = window.__mkMock!;
    m.guardBlocked({ kind: "env", caller: "Claude Code", tool: "Bash", what: "env | grep AWS", agentSession: "chat-1" });
    m.requestAgentAccess("prod-admin", "List the buckets", "Claude Code", undefined, "chat-1", "S3 bucket audit");
  });
  const prompt = page.getByTestId("agent-dialog");
  await expect(prompt.getByTestId("agent-session-name")).toHaveText("S3 bucket audit");
  await allowFromMenu(page, "once");
  await expect.poll(async () => (await mockLog(page)).agentResults).toEqual(["ready"]);
  await page.evaluate(() => window.__mkMock!.requestAgentAccess("staging-dev", "Check the deploy", "Codex", undefined, undefined, "Fix the deploy"));
  await page.getByTestId("agent-dialog").getByTestId("agent-deny").click();
  await expect.poll(async () => (await mockLog(page)).agentResults).toEqual(["ready", "agent_denied"]);
  const d = await openSettings(page, "agent-activity");
  const groups = d.getByTestId("agents-group");
  await expect(groups).toHaveCount(2);
  await expect(groups.nth(0).getByTestId("agents-group-title")).toHaveText("Fix the deploy");
  await expect(groups.nth(0).getByTestId("agents-group-session")).toHaveCount(0);
  await expect(groups.nth(1).getByTestId("agents-group-title")).toHaveText("S3 bucket audit");
  await expect(groups.nth(1).getByTestId("agents-group-summary")).toHaveText("1 request · 1 blocked · prod-admin");
  await expect(groups.nth(1).getByTestId("agents-session")).toHaveText("chat-1");
  // Only the group with a running grant starts open. Open, the line shows the time left; folded, the header does.
  await expect(groups.nth(0).getByTestId("agents-group-toggle")).toHaveAttribute("aria-expanded", "false");
  await expect(groups.nth(1).getByTestId("agents-group-toggle")).toHaveAttribute("aria-expanded", "true");
  await expect(groups.nth(1).getByTestId("agents-group-live")).toHaveCount(0);
  await groups.nth(1).getByTestId("agents-group-toggle").click();
  await expect(groups.nth(1).getByTestId("agents-group-live")).toHaveText(/^(9|10)m left$/);
  await groups.nth(1).getByTestId("agents-group-toggle").click();
  await shot(page, info, "agents-groups");
});

test("Settings → Agents → General: switch the guard off and on; installing is left to the install prompts", async ({ page }, info) => {
  await load(page);
  const d = await openSettings(page, "agent-general");
  await expect(d.getByTestId("settings-page-title")).toHaveText("General");
  await expect(d.getByTestId("guard-switch")).toHaveAttribute("data-state", "checked");
  await expect(d.getByTestId("guard-off")).toHaveCount(0);
  await expect(d.getByTestId("settings-nav-agent-general").getByTestId("settings-nav-attention")).toHaveCount(0);
  await expect(d.getByTestId("guard-switch-row")).toContainText("pause the hook");
  await expect(d.getByTestId("agent-text-guard-hook")).toHaveCount(0);

  await d.getByTestId("guard-switch").click();
  await unlockForChange(page);
  await expect.poll(async () => (await mockLog(page)).calls).toContain('saveSettings:{"guardHook":false}');
  await expect(d.getByTestId("guard-off")).toContainText("lets every tool call through");
  await expect(d.getByTestId("settings-nav-agent-general").getByTestId("settings-nav-attention")).toBeVisible();
  await shot(page, info, "agents-general-guard-off");
  await d.getByTestId("guard-switch").click();
  await unlockForChange(page);
  await expect.poll(async () => (await mockLog(page)).calls).toContain('saveSettings:{"guardHook":true}');
  await expect(d.getByTestId("guard-off")).toHaveCount(0);
  await expect(d.getByTestId("settings-nav-agent-general").getByTestId("settings-nav-attention")).toHaveCount(0);
});

const PLAN_FIRST = "Don't make any change until I explicitly say yes.";

test("Settings → Agents → Setup: a row per way in; Copy install prompt; Show opens the prompt and what it installs", async ({ page }, info) => {
  await load(page);
  const d = await openSettings(page, "agent-setup");
  const mcp = d.getByTestId("agent-setup-mcp");
  const skill = d.getByTestId("agent-setup-skill");
  const md = d.getByTestId("agent-setup-md");
  await expect(mcp.getByTestId("agent-setup-recommended")).toHaveText("Recommended");
  await expect(d.getByTestId("agent-setup-recommended")).toHaveCount(1);
  await expect(skill.getByTestId("settings-info")).toHaveAttribute("aria-label", /outdated/);
  await expect(md.getByTestId("settings-info")).toHaveAttribute("aria-label", /outdated/);
  await expect(d.getByTestId("agent-text-body")).toHaveCount(0);
  await shot(page, info, "agents-setup");
  await d.getByTestId("agent-prompt-guard").getByTestId("settings-info").hover();
  await expect(page.getByTestId("info-tip")).toContainText("goes through MintKeep");
  await shot(page, info, "settings-info-tip");
  await page.mouse.move(0, 0);
  await expect(page.getByTestId("info-tip")).toHaveCount(0);

  await skill.getByTestId("agent-setup-copy").click();
  await expect.poll(async () => (await mockLog(page)).calls).toContain("copyAgentText:skill-prompt");
  const copiedPrompt = (await mockLog(page)).copied.at(-1)!;
  expect(copiedPrompt).toContain("setup guard-hook");
  expect(copiedPrompt.trim().endsWith(PLAN_FIRST)).toBe(true);

  await skill.getByTestId("agent-setup-show").click();
  const prompt = skill.getByTestId("agent-text-skill-prompt");
  await expect(prompt.getByTestId("agent-text-body")).toContainText("Run `/Users/you/.local/bin/mintkeep setup skill`");
  await expect(prompt.getByTestId("agent-text-body")).toContainText("If you support hooks");
  await expect(prompt.getByTestId("agent-text-body")).toContainText(PLAN_FIRST);
  const text = skill.getByTestId("agent-text-skill");
  await expect(text.getByTestId("agent-text-body")).toContainText("name: mintkeep");
  await expect(text.getByTestId("agent-text-body")).toContainText("`/Users/you/.local/bin/mintkeep`");
  await shot(page, info, "agents-setup-skill");
  await text.getByTestId("agent-text-copy-skill").click();
  await expect.poll(async () => (await mockLog(page)).copied.at(-1)).toContain("name: mintkeep");

  await d.getByTestId("agent-prompt-guard-switch").click();
  await expect(prompt.getByTestId("agent-text-body")).not.toContainText("guard");
  await expect(prompt.getByTestId("agent-text-body")).toContainText(PLAN_FIRST);
  await mcp.getByTestId("agent-setup-copy").click();
  await expect.poll(async () => (await mockLog(page)).calls).toContain("copyAgentText:mcp-prompt:no-guard");
  expect((await mockLog(page)).copied.at(-1)).not.toContain("guard");
  await openSettings(page, "agent-permissions");
  await openSettings(page, "agent-setup");
  await expect(d.getByTestId("agent-prompt-guard-switch")).toHaveAttribute("data-state", "unchecked");
  await d.getByTestId("agent-prompt-guard-switch").click();
  await expect(skill.getByTestId("agent-text-body")).toHaveCount(0);

  await mcp.getByTestId("agent-setup-show").click();
  await expect(mcp.getByTestId("agent-text-mcp-prompt").getByTestId("agent-text-body")).toContainText(
    "claude mcp add --scope user mintkeep -- /Users/you/.local/bin/mintkeep mcp",
  );
  await expect(mcp.getByTestId("mcp-tool")).toHaveCount(4);
  await mcp.getByTestId("agent-text-copy-mcp-config").click();
  await expect.poll(async () => (await mockLog(page)).calls.some((c) => c.startsWith("copyAgentText:mcp-config"))).toBe(true);
  expect(JSON.parse((await mockLog(page)).copied.at(-1)!)).toEqual({ mcpServers: { mintkeep: { command: "/Users/you/.local/bin/mintkeep", args: ["mcp"] } } });
  await mcp.getByTestId("agent-text-mcp-config").scrollIntoViewIfNeeded();
  await shot(page, info, "agents-setup-mcp");

  await md.getByTestId("agent-setup-show").click();
  await expect(md.getByTestId("agent-text-agents-md-prompt").getByTestId("agent-text-body")).toContainText("setup agents-md");
  await expect(md.getByTestId("agent-text-agents-md").getByTestId("agent-text-body")).toContainText("mintkeep profiles --json");
  await md.getByTestId("agent-text-copy-agents-md").click();
  await expect.poll(async () => (await mockLog(page)).copied.at(-1)).toContain("`/Users/you/.local/bin/mintkeep`");
});

test("Edit profile → Advanced: the profile's own agent rule", async ({ page }, info) => {
  await load(page);
  await row(page, "staging-dev").getByTestId("profile-menu").click();
  await page.getByTestId("menu-edit").click();
  const d = page.getByTestId("profile-edit-dialog");
  await d.getByTestId("advanced").locator("summary").click();
  const rule = d.getByTestId("edit-agent-rule");
  await expect(rule.locator("option").first()).toHaveText("Default (Ask)");
  await rule.selectOption("allow");
  await expect(d.getByTestId("advanced-summary")).toHaveText("· agents: Allow");
  await expect(d.getByTestId("edit-dirty")).toBeVisible();
  await shot(page, info, "edit-agent-rule");
  await d.getByTestId("edit-save").click();
  await unlockForChange(page);
  await expect(d).toBeHidden();
  await changed(page, { kind: "rule", target: { scope: "profile", name: "staging-dev" }, rule: "allow" });
});
