import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseProfiles } from "../core/awsConfig";
import { bookmarkSections, buildListing, consoleUnavailableReason, filterProfiles, kindText, needsAccountName, pickerGroups, rowLabel, duplicateName, type Organisation } from "./profileListing";

const F = join(import.meta.dir, "../../tests/fixtures");
const { profiles } = parseProfiles(readFileSync(join(F, "aws-config"), "utf8"), readFileSync(join(F, "aws-credentials"), "utf8"));
const names = (ps: { name: string }[]) => ps.map((p) => p.name);

describe("filterProfiles", () => {
  test("blank query returns everything", () => {
    expect(filterProfiles(profiles, "   ")).toHaveLength(profiles.length);
  });
  test("matches name, account, role, region, kind; all terms must match", () => {
    expect(names(filterProfiles(profiles, "prod"))).toEqual(["prod-admin", "prod-readonly"]);
    expect(names(filterProfiles(profiles, "2222"))).toEqual(["ci-deployer", "expired-sso", "staging-dev"]);
    expect(names(filterProfiles(profiles, "readonly"))).toEqual(["expired-sso", "prod-readonly"]);
    expect(names(filterProfiles(profiles, "role us-east-1"))).toEqual(["ci-deployer"]);
    expect(names(filterProfiles(profiles, "ACCESS keys"))).toEqual(["dev-user", "old-keys", "personal"]);
    expect(names(filterProfiles(profiles, "vault"))).toEqual(["dev-user"]);
    expect(filterProfiles(profiles, "prod zzz")).toEqual([]);
  });
});

test("a Leapp IAM user's keys are named after Leapp, not as plain text", () => {
  const user = { ...profiles.find((p) => p.name === "personal")!, importFrom: "leapp" as const };
  expect(kindText(user)).toBe("Access keys (Leapp)");
});

describe("consoleUnavailableReason", () => {
  const byName = (n: string) => profiles.find((p) => p.name === n)!;
  test("undefined for profiles that can sign in; a reason for the rest", () => {
    expect(consoleUnavailableReason(byName("prod-admin"))).toBeUndefined();
    expect(consoleUnavailableReason(byName("tooling"))).toBeUndefined();
    expect(consoleUnavailableReason(byName("dev-user"))).toBeUndefined();
    expect(consoleUnavailableReason(byName("personal"))).toContain("vault");
    expect(consoleUnavailableReason(byName("default"))).toContain("no credentials");
  });
});

describe("buildListing", () => {
  const prods = profiles.filter((p) => p.name.startsWith("prod"));
  const none: Organisation = { groups: [], accounts: {}, profileMeta: {} };
  const org: Organisation = {
    groups: [
      { id: "acme", name: "Acme" },
      { id: "empty", name: "Empty", collapsed: true },
    ],
    accounts: { "222222222222": { name: "Staging", group: "acme" }, "111111111111": { name: "Production", group: "acme" }, "555555555555": { name: "Zed" } },
    profileMeta: { tooling: { group: "acme", note: "build boxes" }, "prod-admin": { note: "break glass" } },
  };
  const shape = (gs: ReturnType<typeof buildListing>) => gs.map((g) => [g.name ?? "-", g.accounts.map((a) => `${a.name ?? a.accountId ?? "none"}:${names(a.profiles)}`)]);

  test("without groups: one unnamed section, named accounts first, then the rest A–Z by profile name", () => {
    const gs = buildListing(profiles, { ...none, accounts: { "555555555555": { name: "Zed" } } });
    expect(gs).toHaveLength(1);
    expect(gs[0]!.id).toBeUndefined();
    expect(gs[0]!.accounts.map((a) => a.name ?? a.accountId ?? a.key)).toEqual([
      "Zed",
      "222222222222", // ci-deployer
      "profile:default",
      "777777777777", // dev-admin
      "444444444444", // gov-audit
      "333333333333", // legacy-sso
      "profile:old-keys",
      "111111111111", // prod-admin
      "profile:tooling",
    ]);
  });

  test("export names sort like the profile's own name", () => {
    const withExport = { ...none, profileMeta: { "prod-admin": { exportAs: "aaa-prod" } } };
    const gs = buildListing(profiles, withExport);
    expect(gs[0]!.accounts[0]!.accountId).toBe("111111111111");
    expect(gs[0]!.accounts[0]!.profiles.map((p) => p.name)).toEqual(["prod-admin", "prod-readonly"]);
  });

  test("groups in order with accounts A–Z; empty groups show; the rest is ungrouped", () => {
    const gs = buildListing(profiles, org);
    expect(gs.map((g) => [g.id, g.collapsed])).toEqual([
      ["acme", false],
      ["empty", true],
      [undefined, false],
    ]);
    expect(shape(gs)[0]).toEqual(["Acme", ["Production:prod-admin,prod-readonly", "Staging:ci-deployer,expired-sso,staging-dev", "none:tooling"]]);
    expect(gs[2]!.accounts[0]!.name).toBe("Zed");
  });

  test("a group that no longer exists counts as ungrouped", () => {
    const gs = buildListing(prods, { ...none, accounts: { "111111111111": { group: "gone" } } });
    expect(gs.map((g) => g.id)).toEqual([undefined]);
  });

  test("a profile's own group wins over its account's; the account is listed in each group it has profiles in", () => {
    const org = { ...none, groups: [{ id: "a", name: "A" }, { id: "b", name: "B" }], accounts: { "111111111111": { name: "Prod", group: "a" } }, profileMeta: { "prod-admin": { group: "b" } } };
    const gs = buildListing(prods, org);
    expect(gs.map((g) => [g.id, g.accounts.map((x) => [x.key, names(x.profiles)])])).toEqual([
      ["a", [["111111111111", ["prod-readonly"]]]],
      ["b", [["111111111111", ["prod-admin"]]]],
    ]);
  });
});

describe("pickerGroups", () => {
  const org: Organisation = { groups: [{ id: "acme", name: "Acme" }], accounts: { "111111111111": { group: "acme" } }, profileMeta: {} };
  const shape = (gs: ReturnType<typeof pickerGroups>) => gs.map((g) => `${g.label}:${names(g.profiles)}`);

  test("Active, Recent (max 5), then groups; each profile once, unknown names skipped", () => {
    const recent = ["prod-admin", "dev-admin", "dev-admin", "gone", "personal", "default", "tooling", "dev-user"];
    const gs = shape(pickerGroups(profiles, org, ["prod-admin"], recent));
    expect(gs.slice(0, 3)).toEqual(["Active:prod-admin", "Recent:dev-admin,personal,default,tooling,dev-user", "Acme:prod-readonly"]);
    expect(gs[3]).toStartWith("Other:");
    expect(gs.join()).not.toContain("gone");
    expect(gs.flatMap((g) => g.split(":")[1]!.split(",")).length).toBe(profiles.length);
  });

  test("no activity and no groups: one Profiles group", () => {
    expect(shape(pickerGroups(profiles, { groups: [], accounts: {}, profileMeta: {} }, [], []))).toEqual([`Profiles:${names(buildListing(profiles, { groups: [], accounts: {}, profileMeta: {} }).flatMap((g) => g.accounts.flatMap((a) => a.profiles)))}`]);
  });
});

describe("rowLabel / needsAccountName", () => {
  const org = (accounts: Organisation["accounts"], profileMeta: Organisation["profileMeta"] = {}) => ({ accounts, profileMeta });
  const p = { name: "resend-tools-src", accountId: "537124944128" };

  test("never the account number", () => {
    expect(rowLabel(org({}), p, true)).toEqual({ title: "resend-tools-src" });
    expect(rowLabel(org({ "537124944128": { name: "" } }), p, true)).toEqual({ title: "resend-tools-src" });
  });

  test("a named account leads, the profile second; only rows that stand for their account", () => {
    const o = org({ "537124944128": { name: "Resend" } });
    expect(rowLabel(o, p, true)).toEqual({ title: "Resend", sub: "resend-tools-src" });
    expect(rowLabel(o, p, false)).toEqual({ title: "resend-tools-src" });
  });

  test("an account named like its profile shows the name once", () => {
    expect(rowLabel(org({ "537124944128": { name: "resend-tools-src" } }), p, true)).toEqual({ title: "resend-tools-src" });
  });

  test("the export name stands in for the profile's, which moves to the details", () => {
    const o = org({ "537124944128": { name: "Resend" } }, { "resend-tools-src": { exportAs: "resend-tools" } });
    expect(rowLabel(o, p, true)).toEqual({ title: "Resend", sub: "resend-tools", profileName: "resend-tools-src" });
    expect(rowLabel(org({}, o.profileMeta), p, true)).toEqual({ title: "resend-tools", profileName: "resend-tools-src" });
  });

  test("asks for a name until there is one or the user said no", () => {
    expect(needsAccountName(org({}), "537124944128")).toBe(true);
    expect(needsAccountName(org({ "537124944128": { group: "g" } }), "537124944128")).toBe(true);
    expect(needsAccountName(org({ "537124944128": { name: "" } }), "537124944128")).toBe(false);
    expect(needsAccountName(org({ "537124944128": { name: "Resend" } }), "537124944128")).toBe(false);
    expect(needsAccountName(org({}), undefined)).toBe(false);
  });
});

describe("duplicateName", () => {
  test("adds -copy, then counts up past taken names", () => {
    expect(duplicateName("prod", () => false)).toBe("prod-copy");
    const taken = new Set(["prod-copy", "prod-copy-2"]);
    expect(duplicateName("prod", (n) => taken.has(n))).toBe("prod-copy-3");
  });
});

describe("bookmarkSections", () => {
  const org: Organisation = { groups: [{ id: "acme", name: "Acme" }], accounts: { "111111111111": { name: "Production", group: "acme" } }, profileMeta: {} };
  const bm = (id: string, profile?: string) => ({ id, name: id, url: "https://console.aws.amazon.com/", profile });

  test("global first, then pins in the list's groups, then pins for profiles that are gone", () => {
    const bookmarks = [bm("gone-1", "gone"), bm("dev"), bm("p1", "prod-admin"), bm("d1", "dev-admin"), bm("p2", "prod-admin")];
    const s = bookmarkSections(bookmarks, profiles, org);
    expect(s.map((x) => x.label)).toEqual(["Any profile", "Acme", "Not in a group", "Profiles not in your AWS files"]);
    expect(s[0]!.entries).toEqual([{ bookmarks: [bm("dev")] }]);
    expect(s[1]!.entries).toEqual([{ profile: "prod-admin", title: "prod-admin", account: "Production", bookmarks: [bm("p1", "prod-admin"), bm("p2", "prod-admin")] }]);
    expect(s[2]!.entries.map((e) => e.profile)).toEqual(["dev-admin"]);
    expect(s[3]!.entries.map((e) => e.profile)).toEqual(["gone"]);
  });

  test("no groups and no globals: one section", () => {
    const s = bookmarkSections([bm("p1", "prod-admin")], profiles, { groups: [], accounts: {}, profileMeta: {} });
    expect(s.map((x) => x.label)).toEqual(["Pinned to a profile"]);
  });
});
