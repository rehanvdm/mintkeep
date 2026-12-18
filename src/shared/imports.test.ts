import { describe, expect, test } from "bun:test";
import { withImportRows } from "./imports";
import type { ProfileSummary } from "./types";

const row = (name: string, more: Partial<ProfileSummary> = {}): ProfileSummary => ({ name, kind: "iam-user", mfa: false, vault: false, canOpenConsole: false, sources: [], ...more });

describe("withImportRows", () => {
  test("a name in the AWS files and waiting in Leapp is one row: the file's, offering the import", () => {
    const rows = withImportRows([row("ops", { sources: ["credentials"] }), row("mine", { sources: ["config"] })], [row("ops", { importFrom: "leapp" }), row("new", { importFrom: "leapp" })]);
    expect(rows.map((p) => [p.name, p.sources, p.importFrom])).toEqual([
      ["ops", ["credentials"], "leapp"],
      ["mine", ["config"], undefined],
      ["new", [], "leapp"],
    ]);
  });
});
