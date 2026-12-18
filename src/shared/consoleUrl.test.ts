import { describe, expect, test } from "bun:test";
import { CONSOLE_SERVICES, serviceById, serviceForPath } from "./consoleServices";
import { consolePartition, describeConsoleUrl, normaliseConsoleUrl, partitionName, serviceUrl, suggestBookmarkName, withRegion } from "./consoleUrl";

const ok = (input: string) => {
  const r = normaliseConsoleUrl(input);
  if (!r.ok) throw new Error(r.message);
  return r;
};

describe("service catalogue", () => {
  test("ids are unique and every entry has a usable path", () => {
    expect(new Set(CONSOLE_SERVICES.map((s) => s.id)).size).toBe(CONSOLE_SERVICES.length);
    for (const s of CONSOLE_SERVICES) {
      expect(s.path).not.toMatch(/^\/|\?|#/);
      expect(() => new URL(serviceUrl(s, "aws", "eu-west-1"))).not.toThrow();
    }
  });

  test("every service is found again from its own landing page", () => {
    for (const s of CONSOLE_SERVICES) {
      const u = new URL(serviceUrl(s, "aws", "eu-west-1"));
      expect(serviceForPath(u.pathname, u.hash)?.id).toBe(s.id);
    }
  });

  test("pages inside a service win only when their path or hash matches", () => {
    expect(serviceForPath("/ec2/home", "#Instances:")?.id).toBe("ec2");
    expect(serviceForPath("/ec2/home", "#LoadBalancers:sort=name")?.id).toBe("elb");
    expect(serviceForPath("/cloudwatch/home", "#logsV2:log-groups/log-group/x")?.id).toBe("logs");
    expect(serviceForPath("/systems-manager/parameters/foo/description")?.id).toBe("parameters");
    expect(serviceForPath("/systems-manager/session-manager")?.id).toBe("ssm");
    expect(serviceForPath("/dynamodb/home")?.id).toBe("dynamodb");
    expect(serviceForPath("/nope/home")).toBeUndefined();
  });

  test("service URLs: regional get ?region=, global don't, partitions pick the host", () => {
    expect(serviceUrl(serviceById("lambda")!, "aws", "eu-west-1")).toBe("https://console.aws.amazon.com/lambda/home?region=eu-west-1#/functions");
    expect(serviceUrl(serviceById("iam")!, "aws", "eu-west-1")).toBe("https://console.aws.amazon.com/iam/home#/home");
    expect(serviceUrl(serviceById("s3")!, "aws-us-gov", "us-gov-west-1")).toBe("https://console.amazonaws-us-gov.com/s3/home?region=us-gov-west-1");
    expect(serviceUrl(serviceById("ec2")!, undefined, undefined)).toBe("https://console.aws.amazon.com/ec2/home#Home:");
  });
});

describe("normaliseConsoleUrl", () => {
  test("regional sub-domain → main host with ?region=, path and fragment kept", () => {
    const r = ok("https://eu-west-1.console.aws.amazon.com/lambda/home?region=eu-west-1#/functions/orders-api?tab=code");
    expect(r.url).toBe("https://console.aws.amazon.com/lambda/home?region=eu-west-1#/functions/orders-api?tab=code");
    expect(r).toMatchObject({ partition: "aws", region: "eu-west-1" });
    expect(r.service?.id).toBe("lambda");
  });

  test("region only in the host is moved into the query", () => {
    expect(ok("https://us-east-2.console.aws.amazon.com/cloudformation/home#/stacks").url).toBe(
      "https://console.aws.amazon.com/cloudformation/home?region=us-east-2#/stacks",
    );
  });

  test("multi-session sub-domains (one browser sign-in) are dropped", () => {
    const r = ok("https://111122223333-ab12cd34.eu-central-1.console.aws.amazon.com/ecs/v2/clusters?region=eu-central-1");
    expect(r.url).toBe("https://console.aws.amazon.com/ecs/v2/clusters?region=eu-central-1");
  });

  test("global services don't get a region from the host", () => {
    expect(ok("https://us-east-1.console.aws.amazon.com/iam/home#/roles").url).toBe("https://console.aws.amazon.com/iam/home#/roles");
  });

  test("s3 sub-domain, no scheme, http and a bare host", () => {
    expect(ok("s3.console.aws.amazon.com/s3/buckets/my-bucket?region=eu-west-1").url).toBe(
      "https://console.aws.amazon.com/s3/buckets/my-bucket?region=eu-west-1",
    );
    expect(ok("http://console.aws.amazon.com/rds/home").url).toBe("https://console.aws.amazon.com/rds/home");
    expect(ok("https://console.aws.amazon.com").url).toBe("https://console.aws.amazon.com/console/home");
  });

  test("GovCloud and China consoles", () => {
    expect(ok("https://us-gov-west-1.console.amazonaws-us-gov.com/ec2/home#Instances:")).toMatchObject({
      url: "https://console.amazonaws-us-gov.com/ec2/home?region=us-gov-west-1#Instances:",
      partition: "aws-us-gov",
      region: "us-gov-west-1",
    });
    expect(ok("https://cn-north-1.console.amazonaws.cn/lambda/home").partition).toBe("aws-cn");
  });

  test("federation sign-in links become their destination (token dropped)", () => {
    const fed = `https://signin.aws.amazon.com/federation?Action=login&SigninToken=FAKE-TOKEN&Destination=${encodeURIComponent(
      "https://eu-west-1.console.aws.amazon.com/sqs/v3/home?region=eu-west-1#/queues",
    )}`;
    const r = ok(fed);
    expect(r.url).toBe("https://console.aws.amazon.com/sqs/v3/home?region=eu-west-1#/queues");
    expect(r.url).not.toContain("FAKE-TOKEN");
  });

  test("rejects anything that isn't a console link", () => {
    for (const bad of [
      "",
      "   ",
      "lambda",
      "https://example.com/lambda/home",
      "https://console.aws.amazon.com.evil.example/lambda",
      "https://evilconsole.aws.amazon.com/",
      "javascript:alert(1)",
      "ftp://console.aws.amazon.com/",
      "https://docs.aws.amazon.com/lambda/latest/dg/welcome.html",
      "https://signin.aws.amazon.com/federation?Action=login",
    ]) {
      expect(normaliseConsoleUrl(bad).ok).toBe(false);
    }
  });

  test("consolePartition", () => {
    expect(consolePartition("console.aws.amazon.com")).toBe("aws");
    expect(consolePartition("EU-WEST-1.CONSOLE.AWS.AMAZON.COM")).toBe("aws");
    expect(consolePartition("aws.amazon.com")).toBeUndefined();
  });
});

describe("describing console URLs", () => {
  test("suggested names", () => {
    expect(suggestBookmarkName("https://console.aws.amazon.com/lambda/home?region=eu-west-1#/functions/orders-api?tab=code")).toBe("Lambda · orders-api");
    expect(suggestBookmarkName("https://console.aws.amazon.com/s3/buckets/my-bucket?region=eu-west-1")).toBe("S3 · my-bucket");
    expect(suggestBookmarkName("https://console.aws.amazon.com/ec2/home?region=eu-west-1#InstanceDetails:instanceId=i-0abc123")).toBe("EC2 · i-0abc123");
    expect(
      suggestBookmarkName("https://console.aws.amazon.com/cloudwatch/home?region=eu-west-1#logsV2:log-groups/log-group/$252Faws$252Flambda$252Forders"),
    ).toBe("CloudWatch Logs · /aws/lambda/orders");
    expect(
      suggestBookmarkName(
        `https://console.aws.amazon.com/cloudformation/home?region=eu-west-1#/stacks/stackinfo?stackId=${encodeURIComponent("arn:aws:cloudformation:eu-west-1:111122223333:stack/orders-prod/abc-123")}`,
      ),
    ).toBe("CloudFormation · orders-prod");
    expect(suggestBookmarkName("https://console.aws.amazon.com/ecs/v2/clusters?region=eu-west-1")).toBe("ECS");
    expect(suggestBookmarkName("https://console.aws.amazon.com/something-new/home")).toBe("Console");
  });

  test("describeConsoleUrl", () => {
    expect(describeConsoleUrl("https://console.aws.amazon.com/rds/home?region=ap-southeast-2#databases:")).toMatchObject({
      partition: "aws",
      region: "ap-southeast-2",
      service: { id: "rds" },
      detail: undefined,
    });
    expect(describeConsoleUrl("https://console.amazonaws.cn/lambda/home").partition).toBe("aws-cn");
    expect(describeConsoleUrl("https://example.com/lambda/home").partition).toBeUndefined();
    expect(describeConsoleUrl("not a url")).toEqual({});
  });

  test("partitionName", () => {
    expect(partitionName("aws-us-gov")).toBe("AWS GovCloud (US)");
    expect(partitionName("aws-iso")).toBe("aws-iso");
  });

  test("withRegion adds the profile's region only to regional links without one", () => {
    expect(withRegion("https://console.aws.amazon.com/lambda/home#/functions", "eu-west-1")).toBe(
      "https://console.aws.amazon.com/lambda/home?region=eu-west-1#/functions",
    );
    expect(withRegion("https://console.aws.amazon.com/lambda/home?region=us-east-1", "eu-west-1")).toBe(
      "https://console.aws.amazon.com/lambda/home?region=us-east-1",
    );
    expect(withRegion("https://console.aws.amazon.com/iam/home#/roles", "eu-west-1")).toBe("https://console.aws.amazon.com/iam/home#/roles");
    expect(withRegion("https://console.aws.amazon.com/lambda/home", undefined)).toBe("https://console.aws.amazon.com/lambda/home");
  });
});
