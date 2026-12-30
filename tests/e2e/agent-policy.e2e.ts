import { expect, test, type Page } from "@playwright/test";
import { allowFromMenu, mockLog, openSettings, shot, unlockForChange } from "./helpers";

const PASSWORD = "1234";

async function load(page: Page, query = "") {
  await page.goto(`/${query}`);
  await expect(page.getByTestId("profile-row").first()).toBeVisible();
}

const ask = (page: Page, profile: string, reason: string | undefined, policy: object, caller = "Claude Code") =>
  page.evaluate(([p, r, c, s]) => window.__mkMock!.requestAgentAccess(p!, r, c, s), [profile, reason, caller, policy] as const);

const LOGS = "arn:aws:s3:::acme-prod-logs";
const doc = (...Statement: object[]) => ({ Version: "2012-10-17", Statement });
const READ = doc(
  { Sid: "ListTheBucket", Effect: "Allow", Action: "s3:ListBucket", Resource: LOGS, Condition: { StringLike: { "s3:prefix": "app/2026-11/*" } } },
  { Sid: "ReadObjects", Effect: "Allow", Action: "s3:GetObject", Resource: `${LOGS}/app/2026-11/*` },
);

test("the prompt shows the policy; JSON and Copy; a request it covers is reused without asking", async ({ page }, info) => {
  await load(page);
  await ask(page, "prod-admin", "Read last month's app logs to find the failed deploy", READ);
  const d = page.getByTestId("agent-dialog");
  await expect(d.getByTestId("agent-reason")).toHaveText("Read last month's app logs to find the failed deploy");
  await expect(d.getByTestId("agent-policy-section")).toContainText("Permissions");
  await expect(d.getByTestId("agent-policy-statement")).toHaveCount(2);
  await expect(d.getByTestId("agent-policy-action")).toHaveText(["s3:ListBucket", "s3:GetObject"]);
  await expect(d.getByTestId("agent-policy-resource").nth(1)).toHaveAttribute("data-wildcard", "true");
  await expect(d.getByTestId("agent-policy-statement").first()).toContainText("StringLike s3:prefix = app/2026-11/*");
  await expect(d.getByTestId("agent-wildcards")).toHaveCount(0);
  await expect(d.getByTestId("agent-allow-hour")).toBeEnabled();
  await shot(page, info, "agent-prompt-policy");

  await d.getByTestId("agent-policy-json-toggle").click();
  await expect(d.getByTestId("agent-policy-json")).toContainText('"Sid": "ReadObjects"');
  await expect(d.getByTestId("agent-policy-statement")).toHaveCount(0);
  await d.getByTestId("agent-policy-copy").click();
  await expect.poll(async () => (await mockLog(page)).copied.at(-1)).toBe(JSON.stringify(READ, null, 2));
  await shot(page, info, "agent-prompt-policy-json");

  await allowFromMenu(page, "once");
  await expect(d).toBeHidden();
  await expect.poll(async () => (await mockLog(page)).agentResults).toEqual(["ready"]);
  await ask(page, "prod-admin", "Read one log file", doc({ Effect: "Allow", Action: "s3:GetObject", Resource: `${LOGS}/app/2026-11/12/deploy.log` }));
  await expect.poll(async () => (await mockLog(page)).agentResults).toEqual(["ready", "reused"]);
  await expect(d).toBeHidden();
});

test("wildcard actions: marked with a note; Allow lets them through; Deny tells the agent to name each action", async ({ page }, info) => {
  await load(page);
  await ask(page, "staging-dev", "Look around the staging bucket", doc({ Effect: "Allow", Action: ["s3:Get*", "s3:List*"], Resource: ["arn:aws:s3:::acme-staging", "arn:aws:s3:::acme-staging/*"] }));
  const d = page.getByTestId("agent-dialog");
  await expect(d.getByTestId("agent-wildcards")).toContainText("Deny tells Claude Code to name each action");
  await expect(d.locator('[data-testid="agent-policy-action"][data-wildcard]')).toHaveCount(2);
  await expect(d.getByTestId("agent-allow-hour")).toBeEnabled();
  await shot(page, info, "agent-prompt-wildcards");
  await allowFromMenu(page, "once");
  await expect.poll(async () => (await mockLog(page)).agentResults).toEqual(["ready"]);
  expect((await mockLog(page)).calls).toContain("answerAgentPrompt:once");

  await ask(page, "prod-admin", undefined, doc({ Effect: "Allow", Action: "ec2:*", Resource: "*" }), "Codex");
  await expect(d.locator('[data-testid="agent-policy-action"][data-wildcard]')).toHaveText(["ec2:*"]);
  await expect(d.getByTestId("agent-policy-resource")).toHaveAttribute("data-wildcard", "true");
  await d.getByTestId("agent-deny").click();
  await expect.poll(async () => (await mockLog(page)).agentResults).toEqual(["ready", "bad_policy"]);
});

test("actions that can change something have their verb marked; a denied one doesn't", async ({ page }, info) => {
  await load(page);
  await ask(
    page,
    "prod-admin",
    "Replace the broken config file and clear the old lock",
    doc(
      { Effect: "Allow", Action: ["s3:GetObject", "s3:PutObject", "s3:DeleteObject", "kms:Decrypt", "dynamodb:BatchWriteItem"], Resource: `${LOGS}/app/config.json` },
      { Effect: "Deny", Action: "s3:DeleteObject", Resource: `${LOGS}/audit/*` },
    ),
  );
  const d = page.getByTestId("agent-dialog");
  await expect(d.getByTestId("agent-policy-verb")).toHaveText(["Put", "Delete", "BatchWrite"]);
  await shot(page, info, "agent-prompt-mutating");
});

test("asking for more: what's new first, what it has folded; a yes covers both", async ({ page }, info) => {
  await load(page);
  await ask(page, "prod-admin", "Read last month's app logs", READ);
  const d = page.getByTestId("agent-dialog");
  await d.getByTestId("agent-allow-hour").click();
  await expect.poll(async () => (await mockLog(page)).agentResults).toEqual(["ready"]);

  const more = doc({ Effect: "Allow", Action: ["logs:FilterLogEvents", "logs:GetLogEvents"], Resource: "arn:aws:logs:eu-west-1:111111111111:log-group:/acme/app:*" });
  await ask(page, "prod-admin", "Match the S3 logs with CloudWatch", more);
  await expect(d.getByTestId("agent-policy-section")).toContainText("New permissions");
  await expect(d.getByTestId("agent-policy-action")).toHaveText(["logs:FilterLogEvents", "logs:GetLogEvents"]);
  await d.getByTestId("agent-policy-granted-toggle").click();
  await expect(d.getByTestId("agent-policy")).toHaveCount(2);
  await expect(d.getByTestId("agent-policy").nth(1)).toContainText("s3:ListBucket");
  await shot(page, info, "agent-prompt-widen");
  await allowFromMenu(page, "once");
  await expect.poll(async () => (await mockLog(page)).agentResults).toEqual(["ready", "ready"]);
  await ask(page, "prod-admin", undefined, doc({ Effect: "Allow", Action: "s3:GetObject", Resource: `${LOGS}/app/2026-11/a.log` }));
  await expect.poll(async () => (await mockLog(page)).agentResults).toEqual(["ready", "ready", "reused"]);
});

test("a long policy scrolls with the prompt; the buttons stay in view", async ({ page }, info) => {
  await load(page);
  const statements = ["s3", "logs", "ec2", "lambda", "dynamodb", "sqs", "sns", "cloudwatch"].map((svc, i) => ({
    Sid: `Read${svc}`,
    Effect: "Allow",
    Action: [`${svc}:Describe${i}Things`, `${svc}:Get${i}Thing`],
    Resource: `arn:aws:${svc}:eu-west-1:111111111111:thing/acme-${svc}-${"x".repeat(20)}`,
  }));
  await ask(page, "prod-admin", "Inventory everything the app uses", doc(...statements));
  const d = page.getByTestId("agent-dialog");
  await expect(d.getByTestId("agent-policy-statement")).toHaveCount(8);
  await expect(d.getByTestId("agent-allow-hour")).toBeInViewport();
  await shot(page, info, "agent-prompt-long-policy");
});

test("Requests: a line with a policy says so, and opens to it with Copy", async ({ page }, info) => {
  await load(page);
  await ask(page, "prod-admin", "Read last month's app logs", READ);
  await allowFromMenu(page, "once");
  await expect.poll(async () => (await mockLog(page)).agentResults).toEqual(["ready"]);
  const d = await openSettings(page, "agent-activity");
  const line = d.getByTestId("agents-request").first();
  await expect(line.getByTestId("agents-request-what")).toContainText("with a policy");
  await line.getByTestId("agents-request-toggle").click();
  const policy = line.getByTestId("agents-request-policy");
  await expect(policy.getByTestId("agent-policy-statement")).toHaveCount(2);
  await policy.getByTestId("agent-policy-copy").click();
  await expect.poll(async () => (await mockLog(page)).copied.at(-1)).toBe(JSON.stringify(READ, null, 2));
  // Its AWS CLI fetching the scoped credentials (twice, as botocore does near expiry): no new lines, "Last used".
  for (let i = 0; i < 2; i++) await page.evaluate(() => window.__mkMock!.requestCredentials("prod-admin", "Claude Code", true));
  await expect.poll(async () => (await mockLog(page)).cliResults).toEqual(["ok", "ok"]);
  await expect(d.getByTestId("agents-request")).toHaveCount(1);
  await expect(line.getByTestId("agents-request-time")).toContainText(" · last used ");
  await shot(page, info, "agents-request-policy");
});

test("scoped only: no policy is refused without a prompt; an agent's own-credentials call is refused", async ({ page }) => {
  await load(page);
  await page.evaluate(() => window.__mkMock!.requestAgentAccess("prod-admin", "List buckets", "Claude Code"));
  await expect.poll(async () => (await mockLog(page)).agentResults).toEqual(["bad_policy"]);
  await page.evaluate(() => window.__mkMock!.requestCredentials("dev-user", "Claude Code"));
  await expect.poll(async () => (await mockLog(page)).cliResults).toEqual(["agent_denied"]);
  await expect(page.getByTestId("agent-dialog")).toBeHidden();
});

test("Agents → General: the scoped switch, the IAM policy (Show / Copy)", async ({ page }, info) => {
  await load(page);
  await ask(page, "prod-admin", "Read last month's app logs", READ);
  await allowFromMenu(page, "once");
  await expect.poll(async () => (await mockLog(page)).agentResults).toEqual(["ready"]);
  expect((await mockLog(page)).configText).toContain("[profile prod-admin.agent]");
  await expect(page.locator('[data-testid="profile-row"][data-profile="prod-admin.agent"]')).toHaveCount(0);

  const d = await openSettings(page, "agent-general");
  await expect(d.getByTestId("agents-scoped-switch")).toHaveAttribute("data-state", "checked");
  await shot(page, info, "agents-general-scoped");

  const policy = { Version: "2012-10-17", Statement: [{ Effect: "Allow", Action: "sts:GetScopedCredentials", Resource: "*" }] };
  await expect(d.getByTestId("agents-scoped-iam-policy")).toHaveCount(0);
  await d.getByTestId("agents-scoped-iam-show").click();
  await expect(d.getByTestId("agents-scoped-iam-policy")).toHaveText(JSON.stringify(policy, null, 2));
  await shot(page, info, "agents-general-iam");
  await d.getByTestId("agents-scoped-iam-copy").click();
  await expect.poll(async () => (await mockLog(page)).copied.at(-1)).toBe(JSON.stringify(policy));
  await d.getByTestId("agents-scoped-iam-show").click();
  await expect(d.getByTestId("agents-scoped-iam-policy")).toHaveCount(0);
  await expect(d.getByTestId("agents-wildcards-row")).toHaveCount(0);

  await d.getByTestId("agents-scoped-switch").click();
  await unlockForChange(page);
  await expect(d.getByTestId("agents-scoped-off")).toBeVisible();
  await expect.poll(async () => (await mockLog(page)).calls).toContain('changeAgentSecurity:{"kind":"scopedOnly","on":false}');
  await shot(page, info, "agents-general-scoped-off");
});

test("a role without sts:GetScopedCredentials: nobody is asked; Activity says why", async ({ page }, info) => {
  await load(page, "?scope=denied");
  await ask(page, "prod-admin", "Read last month's app logs", READ);
  await expect.poll(async () => (await mockLog(page)).agentResults).toEqual(["failed"]);
  await expect(page.getByTestId("agent-dialog")).toBeHidden();
  const d = await openSettings(page, "agent-activity");
  await d.getByTestId("agents-group-toggle").click();
  const line = d.getByTestId("agents-request").first();
  await expect(line.getByTestId("agents-request-decision")).toHaveText("Couldn't scope");
  await line.getByTestId("agents-request-toggle").click();
  await expect(line.getByTestId("agents-request-note")).toContainText("sts:GetScopedCredentials");
  await shot(page, info, "agents-scoped-denied");
});

test("Remember: the box and its password; the next request from that agent needs no prompt", async ({ page }, info) => {
  await load(page);
  await ask(page, "prod-admin", "Read last month's app logs", READ);
  const d = page.getByTestId("agent-dialog");
  await d.getByTestId("agent-remember").click();
  await expect(d.getByTestId("agent-password")).toBeFocused();
  await shot(page, info, "agent-remember");
  await d.getByTestId("agent-password").fill(PASSWORD);
  await d.getByTestId("agent-allow-hour").click();
  await expect(d).toBeHidden();
  await expect.poll(async () => (await mockLog(page)).agentResults).toEqual(["ready"]);
  expect((await mockLog(page)).calls).toContain("answerAgentPrompt:hour:remember");
  await page.evaluate(() => window.__mkMock!.requestAgentAccess("prod-admin", "Again", "Claude Code", undefined, "chat-2"));
  const s = await openSettings(page, "agent-permissions");
  await expect(s.getByTestId("agents-remembered")).toHaveCount(1);
  await s.getByTestId("agents-remembered-toggle").click();
  await shot(page, info, "agents-remembered");
});

test("a wildcard policy can't be remembered", async ({ page }) => {
  await load(page);
  await ask(page, "prod-admin", "Everything in S3", { Version: "2012-10-17", Statement: [{ Effect: "Allow", Action: "s3:*", Resource: "*" }] });
  await expect(page.getByTestId("agent-dialog")).toBeVisible();
  await expect(page.getByTestId("agent-remember")).toHaveCount(0);
});

test("unattended: no prompt; Activity offers Approve and remember", async ({ page }, info) => {
  await load(page);
  await page.evaluate((p) => window.__mkMock!.requestAgentAccess("prod-admin", "Nightly report", "Claude Code", p, "run-1", "Nightly report", false), READ);
  await expect.poll(async () => (await mockLog(page)).agentResults).toEqual(["needs_approval"]);
  await expect(page.getByTestId("agent-dialog")).toHaveCount(0);
  const s = await openSettings(page, "agent-activity");
  await s.getByTestId("agents-group-toggle").click();
  await s.getByTestId("agents-request-toggle").first().click();
  await expect(s.getByTestId("agents-request-decision").first()).toHaveText("Unattended");
  await shot(page, info, "agents-activity-unattended");
  await s.getByTestId("agents-request-remember-button").click();
  await unlockForChange(page);
  await expect(s.getByTestId("agents-request-remember")).toContainText("Remembered");
});

test("a blocked unattended run: the banner, then what goes beyond the remembered policy", async ({ page }, info) => {
  await load(page, "?remembered=due");
  const run = (chat: string) =>
    page.evaluate(
      ([p, id]) => window.__mkMock!.requestAgentAccess("prod-admin", "Nightly report", "Claude Code", p as object, id as string, "Nightly report", false),
      [{ Version: "2012-10-17", Statement: [{ Effect: "Allow", Action: "s3:ListBucket", Resource: "*" }] }, chat] as const,
    );
  await run("run-1");
  await run("run-2");
  const banner = page.getByTestId("agent-blocked-notice");
  await expect(banner).toContainText("Claude Code was blocked on prod-admin");
  await expect(banner).toContainText("1 more blocked");
  await shot(page, info, "agent-blocked-notice");
  await banner.getByTestId("agent-blocked-review").click();
  await expect(page.getByTestId("settings-page-title")).toHaveText("Activity");
  await expect(page.getByTestId("agents-request-gaps")).toContainText("s3:ListBucket");
  await shot(page, info, "agents-request-gaps");
  await page.keyboard.press("Escape");
  await expect(banner).not.toContainText("more blocked");
  await banner.getByTestId("agent-blocked-dismiss").click();
  await expect(banner).toHaveCount(0);
});

test("the review banner after 30 days: Still needed hides it, Review opens the list", async ({ page }, info) => {
  await load(page, "?remembered=due");
  const banner = page.getByTestId("remembered-notice");
  await expect(banner).toContainText("1 remembered policy for 1 agent");
  await shot(page, info, "remembered-notice");
  await banner.getByTestId("remembered-review").click();
  await expect(page.getByTestId("settings-page-title")).toHaveText("Permissions");
  await expect(page.getByTestId("agents-remembered")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await banner.getByTestId("remembered-keep").click();
  await expect(banner).toHaveCount(0);
});
