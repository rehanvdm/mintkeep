import { describe, expect, test } from "bun:test";
import { isValidRegion, loginKey, nameProblem, newProfileProblems, normalizeStartUrl, slug, suggestProfileName, suggestSessionName } from "./sso";

describe("normalizeStartUrl", () => {
  test("cleans pasted portal URLs", () => {
    expect(normalizeStartUrl(" https://acme.awsapps.com/start/#/ ")).toBe("https://acme.awsapps.com/start");
    expect(normalizeStartUrl("acme.awsapps.com/start")).toBe("https://acme.awsapps.com/start");
    expect(normalizeStartUrl("https://start.us-gov-home.awsapps.com/directory/d-123?x=1")).toBe(
      "https://start.us-gov-home.awsapps.com/directory/d-123",
    );
  });

  test("rejects non-https and junk", () => {
    expect(normalizeStartUrl("http://acme.awsapps.com/start")).toBeUndefined();
    expect(normalizeStartUrl("")).toBeUndefined();
    expect(normalizeStartUrl("not a url")).toBeUndefined();
    expect(normalizeStartUrl("https://localhost/start")).toBeUndefined();
    expect(normalizeStartUrl("https://user:pw@acme.awsapps.com/start")).toBeUndefined();
  });
});

describe("names", () => {
  test("session name from the start URL", () => {
    expect(suggestSessionName("https://acme.awsapps.com/start")).toBe("acme");
    expect(suggestSessionName("https://d-90670ab12c.awsapps.com/start/#/")).toBe("d-90670ab12c");
    expect(suggestSessionName("nope nope")).toBe("");
  });

  test("slug splits camel case and drops punctuation", () => {
    expect(slug("PowerUserAccess")).toBe("power-user-access");
    expect(slug("AWSAdministratorAccess")).toBe("aws-administrator-access");
    expect(slug("Data Platform (EU)")).toBe("data-platform-eu");
  });

  test("profile names are unique against taken names", () => {
    expect(suggestProfileName("production", "AdministratorAccess", new Set())).toBe("production-administrator-access");
    const taken = new Set(["sandbox-admin", "sandbox-admin-2"]);
    expect(suggestProfileName("sandbox", "Admin", taken)).toBe("sandbox-admin-3");
  });

  test("name and region checks", () => {
    expect(nameProblem("")).toBe("Enter a name");
    expect(nameProblem("has space")).toContain("no spaces");
    expect(nameProblem("ok.name-1@x+y_z")).toBeUndefined();
    expect(nameProblem("x".repeat(65))).toContain("64");
    expect(isValidRegion("eu-west-1")).toBe(true);
    expect(isValidRegion("us-gov-west-1")).toBe(true);
    expect(isValidRegion("eu-west")).toBe(false);
  });

  test("newProfileProblems flags clashes, duplicates and bad names", () => {
    const p = (name: string) => ({ name, accountId: "111111111111", roleName: "Admin" });
    const problems = newProfileProblems(
      [p("ok"), p("prod-admin"), p("dup"), p("dup"), p("bad name"), { ...p("x"), accountId: "1" }],
      new Set(["prod-admin"]),
    );
    expect([...problems]).toEqual([
      [1, "A profile with this name already exists"],
      [2, "Used twice in this list"],
      [3, "Used twice in this list"],
      [4, "Use letters, digits and - _ . @ + (no spaces)"],
      [5, "Unknown account or role"],
    ]);
  });

  test("loginKey", () => {
    expect(loginKey({ session: "acme" })).toBe("session:acme");
    expect(loginKey({ profile: "acme" })).toBe("profile:acme");
  });
});
