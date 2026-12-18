import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { findSecrets } from "./checkSecrets";
import { ROOT } from "./fixtureEnv";

// Built by concatenation so this file never contains a real-looking credential itself.
const realKeyId = "AKIA" + "Q7XW".repeat(4);
const realSecret = "wJal" + "rXUtnFEMIK7MDENGbPxRfiCY".padEnd(36, "z");

describe("findSecrets", () => {
  test("flags real-looking key IDs and secrets, redacted", () => {
    const text = ["[prod]", `aws_access_key_id = ${realKeyId}`, `aws_secret_access_key = ${realSecret}`].join("\n");
    expect(findSecrets(text)).toEqual([
      { line: 2, preview: "AKIA…" },
      { line: 3, preview: "<secret value>" },
    ]);
    expect(JSON.stringify(findSecrets(text))).not.toContain(realSecret.slice(4));
  });

  test("flags JSON credentials (export-credentials output)", () => {
    expect(findSecrets(`{"AccessKeyId": "x", "SecretAccessKey": "${realSecret}"}`)).toHaveLength(1);
  });

  test("ignores marked fakes, short values and prose", () => {
    expect(findSecrets("AKIAIOSFODNN7EXAMPLE and AKIASTUBFAKE00000001")).toEqual([]);
    expect(findSecrets(`aws_secret_access_key = fixture-${"x".repeat(30)}`)).toEqual([]);
    expect(findSecrets('SecretAccessKey: "mock"')).toEqual([]);
    expect(findSecrets("the aws_secret_access_key setting")).toEqual([]);
    expect(findSecrets(`cloudglance_encrypted_aws_secret_access_key = ${realSecret}`)).toEqual([]);
  });

  test("flags a real-looking vault key, redacted; ids starting with 0000 are fakes", () => {
    const real = `mintkeep_1a2b3c4d_${"ab".repeat(32)}`;
    expect(findSecrets(`key: ${real}`)).toEqual([{ line: 1, preview: "mintkeep_1a2b3c4d_…" }]);
    expect(findSecrets(`mintkeep_0000f1c7_${"ab".repeat(32)}`)).toEqual([]);
  });

  test("the committed fixtures and stub pass", () => {
    for (const f of [
      "tests/fixtures/aws-credentials",
      "tests/fixtures/aws-config",
      "tests/fixtures/vault-contents.json",
      "tests/fixtures/vault.json",
      "tests/fixtures/legacy/aws-config",
      "tests/stubs/aws.ts",
      "src/ui/api/mock.ts",
      "src/core/sts/fixtureSts.ts",
    ]) {
      expect(findSecrets(readFileSync(join(ROOT, f), "utf8"))).toEqual([]);
    }
  });
});
