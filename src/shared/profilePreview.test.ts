import { describe, expect, test } from "bun:test";
import { previewChanged, previewFiles, type PreviewInput } from "./profilePreview";

const base: PreviewInput = {
  profile: "prod",
  lines: [
    { file: "config", section: "profile prod", key: "region", value: "us-east-1" },
    { file: "config", section: "profile prod", key: "sso_session", value: "acme" },
    { file: "credentials", section: "prod", key: "aws_secret_access_key", secret: true },
  ],
  changes: {},
  paths: { config: "/c", credentials: "/k" },
};

describe("previewFiles", () => {
  test("nothing changed: both files, no marks", () => {
    const files = previewFiles(base);
    expect(files.map((f) => [f.file, f.path])).toEqual([["config", "/c"], ["credentials", "/k"]]);
    expect(previewChanged(files)).toBe(false);
  });

  test("changed, added and removed lines are marked", () => {
    const [config] = previewFiles({ ...base, changes: { region: "eu-west-1", sso_session: null, mfa_serial: "arn:aws:iam::1:mfa/me" } });
    const lines = Object.fromEntries(config!.sections[0]!.lines.map((l) => [l.key, [l.value, l.change]]));
    expect(lines).toEqual({ region: ["eu-west-1", "changed"], sso_session: ["acme", "removed"], mfa_serial: ["arn:aws:iam::1:mfa/me", "added"] });
  });

  test("a rename gives both files' sections the new name; `default` has no prefix", () => {
    const files = previewFiles({ ...base, rename: "live" });
    expect(files.flatMap((f) => f.sections.map((s) => s.section))).toEqual(["profile live", "live"]);
    expect(previewChanged(files)).toBe(true);
    expect(previewFiles({ ...base, profile: "default", lines: [{ file: "config", section: "default", key: "region", value: "x" }] })[0]!.sections[0]!.section).toBe("default");
  });

  test("a changed SSO session adds its own block", () => {
    const files = previewFiles({ ...base, session: { name: "acme", startUrl: "https://acme.awsapps.com/start", region: "us-east-1" } });
    const block = files[0]!.sections.find((s) => s.section === "sso-session acme");
    expect(block?.lines.map((l) => [l.key, l.change])).toEqual([["sso_start_url", "added"], ["sso_region", "added"]]);
  });
});
