// The demo story, shared by the launch video (capture.ts) and the website's live demo (website/src/components/LiveApp.vue).
export const CLIPBOARD = "https://eu-west-1.console.aws.amazon.com/lambda/home?region=eu-west-1#/functions/payments-worker?tab=code";
export const CHAT = "7f3c91d2-4b18";
export const AGENT_REASON = "Read the logs to find why the orders deploy failed";
export const AGENT_TITLE = "Fix the orders deploy";
export const AGENT_POLICY = {
  Version: "2012-10-17",
  Statement: [
    { Effect: "Allow", Action: "logs:FilterLogEvents", Resource: "arn:aws:logs:eu-west-1:111111111111:log-group:/aws/lambda/orders:*" },
    { Effect: "Allow", Action: "lambda:GetFunctionConfiguration", Resource: "arn:aws:lambda:eu-west-1:111111111111:function:orders" },
  ],
};
export const OTHER_CHATS = [
  { caller: "Codex", chat: "0199a4c2-7e1b", title: "Clean up old reports", reason: "List the old reports", policy: { Version: "2012-10-17", Statement: [{ Effect: "Allow", Action: "s3:ListBucket", Resource: "arn:aws:s3:::acme-reports" }] } },
  { caller: "Cursor", chat: "c41d09b7-52aa", title: "Check the queue alarms", reason: "Read the queue alarms", policy: { Version: "2012-10-17", Statement: [{ Effect: "Allow", Action: "cloudwatch:DescribeAlarms", Resource: "*" }] } },
];
export const REMEMBERED = {
  title: "Nightly cost report",
  reason: "Read yesterday's costs for the nightly report",
  policy: { Version: "2012-10-17", Statement: [{ Effect: "Allow", Action: "ce:GetCostAndUsage", Resource: "*" }] },
};
