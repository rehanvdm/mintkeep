import { describe, expect, test } from "bun:test";
import { checkPolicy, MAX_POLICY_CHARS, mergePolicies, mutatingVerb, patternCovers, policyCovers, type AgentPolicy } from "./agentPolicy";

const allow = (Action: unknown, Resource: unknown, extra: Record<string, unknown> = {}) => ({ Effect: "Allow", Action, Resource, ...extra });
const doc = (...Statement: unknown[]) => ({ Version: "2012-10-17", Statement });

function policy(input: unknown): AgentPolicy {
  const r = checkPolicy(input);
  if (!r.ok) throw new Error(r.message);
  return r.policy;
}
function problem(input: unknown): string {
  const r = checkPolicy(input);
  if (r.ok) throw new Error("expected a refusal");
  return r.message;
}

describe("checkPolicy", () => {
  test("a string or an object; minified, Version filled in; statements for the prompt", () => {
    const pretty = JSON.stringify({ Statement: allow(["s3:ListBucket"], "arn:aws:s3:::logs") }, null, 2);
    const p = policy(pretty);
    expect(p.text).toBe('{"Statement":{"Effect":"Allow","Action":["s3:ListBucket"],"Resource":"arn:aws:s3:::logs"},"Version":"2012-10-17"}');
    expect(p.statements).toEqual([{ effect: "Allow", actions: ["s3:ListBucket"], resources: ["arn:aws:s3:::logs"] }]);
    expect(policy(doc(allow("s3:GetObject", "arn:aws:s3:::logs/*", { Sid: "Read" }))).statements[0]).toMatchObject({ sid: "Read" });
  });

  test("wildcards: actions and resources of Allow statements; Deny statements may use any", () => {
    const p = policy(
      doc(
        allow(["s3:Get*", "s3:ListBucket", "*"], ["arn:aws:s3:::logs", "arn:aws:s3:::logs/*"]),
        allow("ec2:DescribeInstances", "*"),
        { Effect: "Deny", Action: "s3:*", Resource: "*" },
        { Effect: "Deny", NotAction: "s3:GetObject", NotResource: "arn:aws:s3:::logs/*" },
      ),
    );
    expect(p.wildcardActions).toEqual(["s3:Get*", "*"]);
    expect(p.wildcardResources).toEqual(["arn:aws:s3:::logs/*", "*"]);
    expect(p.statements[3]).toMatchObject({ effect: "Deny", notAction: true, notResource: true });
  });

  test("refusals say what to change", () => {
    expect(problem("{nope")).toContain("isn't valid JSON");
    expect(problem([])).toContain("must be a JSON object");
    expect(problem({ Version: "2008-10-17", Statement: [allow("s3:GetObject", "*")] })).toContain('"Version" must be "2012-10-17"');
    expect(problem({ Statement: [], Foo: 1 })).toContain('"Foo"');
    expect(problem({ Version: "2012-10-17" })).toContain('no "Statement"');
    expect(problem(doc("x"))).toBe("Statement 1 must be an object.");
    expect(problem(doc(allow("s3:GetObject", "*", { Principal: "*" })))).toContain("can't have one, so remove it");
    expect(problem(doc(allow("s3:GetObject", "*", { Effect: "allow" })))).toContain('"Effect" must be');
    expect(problem(doc({ Effect: "Allow", NotAction: "iam:*", Resource: "*" }))).toContain("allows everything else");
    expect(problem(doc({ Effect: "Allow", Action: "s3:GetObject", NotResource: "arn:aws:s3:::x" }))).toContain("allows everything else");
    expect(problem(doc({ Effect: "Allow", Action: "s3:GetObject", NotAction: "s3:Put*", Resource: "*" }))).toContain("both");
    expect(problem(doc({ Effect: "Allow", Resource: "*" }))).toContain('needs "Action"');
    expect(problem(doc(allow([], "*")))).toContain('needs "Action"');
    expect(problem(doc(allow("s3GetObject", "*", { Sid: "Read" })))).toBe('Statement 1 ("Read"): "s3GetObject" isn\'t an action. Write service:Action, e.g. "s3:GetObject".');
    expect(problem(doc(allow("s3:GetObject", undefined)))).toContain('needs "Resource"');
    expect(problem(doc(allow("s3:GetObject", "my-bucket")))).toContain("isn't a resource");
    expect(problem(doc(allow("s3:GetObject", "*", { Condition: { StringEquals: "x" } })))).toContain('"Condition" must look like');
    expect(problem(doc(allow("s3:GetObject", "*", { Extra: 1 })))).toContain('"Extra"');
    expect(problem(doc({ Effect: "Deny", Action: "s3:*", Resource: "*" }))).toContain("allows nothing");
  });

  test("characters STS doesn't take, or that would disguise the prompt, are refused", () => {
    for (const c of ["\u202e", "\u200b", "\u00ad", "\u0085", "\u0430"]) {
      expect(problem(doc(allow("s3:GetObject", `arn:aws:s3:::lo${c}gs`)))).toContain("characters AWS doesn't take");
    }
    expect(policy(doc(allow("s3:GetObject", "arn:aws:s3:::logs/caf\u00e9"))).statements).toHaveLength(1);
  });

  test("at most 2048 characters once minified; pretty-printed input may be longer", () => {
    const fits = (n: number) => doc(allow("s3:GetObject", `arn:aws:s3:::${"b".repeat(n)}`));
    const base = JSON.stringify({ ...fits(0), Version: "2012-10-17" }).length;
    expect(policy(fits(MAX_POLICY_CHARS - base)).text.length).toBe(MAX_POLICY_CHARS);
    expect(problem(fits(MAX_POLICY_CHARS - base + 1))).toContain(`2049 characters once minified. The limit is ${MAX_POLICY_CHARS}`);
    expect(policy(JSON.stringify(fits(1500), null, 8)).text.length).toBeLessThan(MAX_POLICY_CHARS);
    expect(problem("x".repeat(9000))).toContain("Send at most 8192");
  });
});

describe("patternCovers", () => {
  const cases: [string, string, boolean][] = [
    ["s3:GetObject", "s3:GetObject", true],
    ["s3:*", "s3:GetObject", true],
    ["s3:Get*", "s3:Get*", true],
    ["s3:*", "s3:Get*", true],
    ["s3:Get*", "s3:*", false],
    ["s3:Ge?Object", "s3:GetObject", true],
    ["s3:Get?bject", "s3:Get*", false],
    ["s3:Get?bject", "s3:Get?bject", true],
    ["s3:Get*", "s3:Put*", false],
    ["*", "anything:At*All", true],
    ["arn:aws:s3:::logs/*", "arn:aws:s3:::logs/2026/*", true],
    ["arn:aws:s3:::logs/2026/*", "arn:aws:s3:::logs/*", false],
    ["arn:aws:s3:::logs", "arn:aws:s3:::logs/*", false],
  ];
  for (const [p, w, out] of cases) test(`${p} ⊇ ${w}: ${out}`, () => expect(patternCovers(p, w)).toBe(out));
  test("actions ignore case, resources don't", () => {
    expect(patternCovers("s3:getobject", "S3:GetObject", true)).toBe(true);
    expect(patternCovers("arn:aws:s3:::Logs", "arn:aws:s3:::logs")).toBe(false);
  });
});

describe("policyCovers / mergePolicies", () => {
  const read = policy(doc(allow(["s3:ListBucket"], "arn:aws:s3:::logs"), allow(["s3:GetObject"], "arn:aws:s3:::logs/*")));

  test("the same or less is covered, more isn't", () => {
    expect(policyCovers(read, read)).toBe(true);
    expect(policyCovers(read, policy(doc(allow("s3:getobject", "arn:aws:s3:::logs/2026/*"))))).toBe(true);
    // Pairs may come from different granted statements.
    expect(policyCovers(policy(doc(allow("s3:GetObject", "arn:aws:s3:::a/*"), allow("s3:GetObject", "arn:aws:s3:::b/*"))), policy(doc(allow("s3:GetObject", ["arn:aws:s3:::a/x", "arn:aws:s3:::b/y"]))))).toBe(true);
    expect(policyCovers(read, policy(doc(allow("s3:PutObject", "arn:aws:s3:::logs/*"))))).toBe(false);
    expect(policyCovers(read, policy(doc(allow("s3:GetObject", "arn:aws:s3:::other/*"))))).toBe(false);
    expect(policyCovers(read, policy(doc(allow(["s3:ListBucket", "s3:GetObject"], "arn:aws:s3:::logs"))))).toBe(false);
    // New Deny statements only take away.
    expect(policyCovers(read, policy(doc(allow("s3:GetObject", "arn:aws:s3:::logs/*"), { Effect: "Deny", Action: "s3:*", Resource: "arn:aws:s3:::logs/secret/*" })))).toBe(true);
  });

  test("conditions: a granted one must be the same; none granted covers any", () => {
    const region = { Condition: { StringEquals: { "aws:RequestedRegion": "eu-west-1" } } };
    const inRegion = policy(doc(allow("ec2:DescribeInstances", "*", region)));
    expect(policyCovers(inRegion, policy(doc(allow("ec2:DescribeInstances", "*", { Condition: { StringEquals: { "aws:RequestedRegion": "eu-west-1" } } }))))).toBe(true);
    expect(policyCovers(inRegion, policy(doc(allow("ec2:DescribeInstances", "*"))))).toBe(false);
    expect(policyCovers(inRegion, policy(doc(allow("ec2:DescribeInstances", "*", { Condition: { StringEquals: { "aws:RequestedRegion": "us-east-1" } } }))))).toBe(false);
    expect(policyCovers(policy(doc(allow("ec2:DescribeInstances", "*"))), inRegion)).toBe(true);
  });

  test("a granted policy with a Deny only covers an identical one", () => {
    const withDeny = policy(doc(allow("s3:*", "*"), { Effect: "Deny", Action: "s3:DeleteObject", Resource: "*" }));
    expect(policyCovers(withDeny, policy(doc(allow("s3:*", "*"), { Effect: "Deny", Resource: "*", Action: "s3:DeleteObject" })))).toBe(true);
    expect(policyCovers(withDeny, policy(doc(allow("s3:GetObject", "*"))))).toBe(false);
  });

  test("merge: statements of both, repeats once, Sids kept unique; a Deny or too long → undefined", () => {
    const more = policy(doc(allow(["s3:GetObject"], "arn:aws:s3:::logs/*"), allow("logs:GetLogEvents", "arn:aws:logs:eu-west-1:111122223333:log-group:app:*", { Sid: "Read" })));
    const merged = mergePolicies(policy(doc(allow("s3:ListBucket", "arn:aws:s3:::logs", { Sid: "Read" }), allow(["s3:GetObject"], "arn:aws:s3:::logs/*"))), more)!;
    expect(merged.statements.map((s) => s.actions[0])).toEqual(["s3:ListBucket", "s3:GetObject", "logs:GetLogEvents"]);
    expect(merged.statements.map((s) => s.sid)).toEqual(["Read", undefined, undefined]);
    expect(policyCovers(merged, more)).toBe(true);
    expect(policyCovers(merged, read)).toBe(true);
    expect(mergePolicies(read, policy(doc(allow("s3:GetObject", "*"), { Effect: "Deny", Action: "s3:GetObject", Resource: "arn:aws:s3:::x/*" })))).toBeUndefined();
    const big = (c: string) => policy(doc(allow("s3:GetObject", `arn:aws:s3:::${c.repeat(1200)}`)));
    expect(mergePolicies(big("a"), big("b"))).toBeUndefined();
  });
});

test("mutatingVerb: the verb of an action that can change something; empty when it only reads", () => {
  const verbs = (xs: string[]) => xs.map(mutatingVerb);
  expect(verbs(["s3:DeleteObject", "s3:PutObject", "dynamodb:BatchWriteItem", "cognito-idp:AdminDeleteUser", "dynamodb:PartiQLDelete", "apigateway:DELETE"])).toEqual([
    "Delete",
    "Put",
    "BatchWrite",
    "AdminDelete",
    "PartiQLDelete",
    "DELETE",
  ]);
  // Verbs it doesn't know, or that only start like a read, are marked. IAM ignores case.
  expect(verbs(["sts:AssumeRole", "license-manager:CheckoutLicense", "s3:deleteobject"])).toEqual(["Assume", "Checkout", "deleteobject"]);
  // These sound like reads, but change something.
  expect(verbs(["elasticache:TestFailover", "ses:VerifyEmailIdentity", "license-manager:CheckInLicense"])).toEqual(["Test", "Verify", "Check"]);
  expect(verbs(["s3:GetObject", "s3:ListBucket", "ec2:DescribeInstances", "dynamodb:BatchGetItem", "logs:FilterLogEvents", "kms:Decrypt", "apigateway:GET"]).join("")).toBe("");
});
