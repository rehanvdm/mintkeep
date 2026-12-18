import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseProfiles } from "../core/awsConfig/profiles";
import { parseMeta } from "../core/meta";
import { paletteCommands, paletteItems, paletteSections, type PaletteItem } from "./palette";
import type { RecentVisit } from "./types";

const FIXTURES = join(import.meta.dir, "../../tests/fixtures");
const { profiles } = parseProfiles(readFileSync(join(FIXTURES, "aws-config"), "utf8"), readFileSync(join(FIXTURES, "aws-credentials"), "utf8"));
const { bookmarks } = parseMeta(readFileSync(join(FIXTURES, "meta.json"), "utf8"));

const run = (query: string, recents: RecentVisit[] = []) => paletteItems({ profiles, bookmarks, recents, query });
const show = (items: PaletteItem[]) => items.map((i) => `${i.kind}:${i.title}@${i.profile.name}`);

describe("paletteItems", () => {
  test("empty query: every profile that can sign in, nothing else", () => {
    const items = run("");
    expect(items.every((i) => i.kind === "home")).toBe(true);
    expect(items.map((i) => i.profile.name)).toEqual(profiles.filter((p) => p.canOpenConsole).map((p) => p.name));
  });

  test("empty query: recents first (at most 10), skipping profiles that are gone", () => {
    const recents = Array.from({ length: 12 }, (_, i) => ({
      profile: i === 0 ? "deleted-profile" : "prod-admin",
      url: `https://console.aws.amazon.com/lambda/home?region=eu-west-1#/functions/fn-${i}`,
      label: `fn-${i}`,
      at: new Date(1000 * (10 - i)).toISOString(),
    }));
    const items = run("", recents);
    expect(show(items.slice(0, 11))).toEqual([
      "recent:fn-1@prod-admin",
      "recent:fn-2@prod-admin",
      "recent:fn-3@prod-admin",
      "recent:fn-4@prod-admin",
      "recent:fn-5@prod-admin",
      "recent:fn-6@prod-admin",
      "recent:fn-7@prod-admin",
      "recent:fn-8@prod-admin",
      "recent:fn-9@prod-admin",
      "recent:fn-10@prod-admin",
      "home:ci-deployer@ci-deployer",
    ]);
    expect(items[0]).toMatchObject({ destination: recents[1]!.url });
  });

  test("“prod lambda”: the Lambda bookmarks for each prod profile, pinned first; no service catalogue", () => {
    expect(show(run("prod lambda"))).toEqual(["bookmark:Orders API@prod-admin", "bookmark:Lambda functions@prod-admin", "bookmark:Lambda functions@prod-readonly"]);
    expect(run("route")).toEqual([]);
  });

  test("one group order for every query: recent, console, bookmarks", () => {
    const recents: RecentVisit[] = [{ profile: "prod-admin", url: "https://console.aws.amazon.com/s3/home", label: "S3", at: "2026-11-11T10:00:00Z" }];
    expect([...new Set(run("prod", recents).map((i) => i.kind))]).toEqual(["recent", "home", "bookmark"]);
  });

  test("a row says why it matched when it doesn't show the matching text", () => {
    const meta = { "prod-admin": { note: "Break-glass only" } };
    const items = paletteItems({ profiles, bookmarks, recents: [], query: "break", profileMeta: meta });
    expect(items.find((i) => i.kind === "home")?.match).toBe("note: Break-glass only");
    const pinned = items.filter((i) => i.kind === "bookmark");
    expect(pinned.length).toBeGreaterThan(0);
    for (const i of pinned) expect(i.match).toBeUndefined();
    expect(run("prod-admin").find((i) => i.kind === "home")?.match).toBeUndefined();
    expect(run("readonly eu-west").find((i) => i.kind === "home")?.match).toBe("region: eu-west-1");
  });

  test("a profile-only query opens consoles first, then that profile's pins", () => {
    expect(show(run("prod"))).toEqual([
      "home:prod-admin@prod-admin",
      "home:prod-readonly@prod-readonly",
      "bookmark:Orders API@prod-admin",
      "bookmark:Orders logs@prod-admin",
    ]);
    expect(show(run("stag"))).toEqual(["home:staging-dev@staging-dev", "bookmark:Staging stack@staging-dev"]);
  });

  test("global bookmarks skip profiles in another partition", () => {
    expect(run("billing").filter((i) => i.kind === "bookmark").map((i) => i.profile.name)).not.toContain("gov-audit");
  });

  test("a recent hides the same bookmark below it, and recents match on their label + profile", () => {
    const recents = [{ profile: "prod-admin", url: bookmarks.find((b) => b.name === "Orders API")!.url, label: "Orders API", at: "2026-11-11T10:00:00Z" }];
    expect(show(run("orders", recents))).toEqual(["recent:Orders API@prod-admin", "bookmark:Orders logs@prod-admin"]);
    expect(show(run("staging orders", recents))).toEqual([]);
  });

  test("a recent terminal shows under Recent and keeps the profile's console item", () => {
    const recents: RecentVisit[] = [{ profile: "prod-admin", url: "", label: "Terminal", at: "2026-11-11T10:00:00Z", terminal: true }];
    const items = run("prod-admin", recents);
    expect(show(items).slice(0, 2)).toEqual(["recent:Terminal@prod-admin", "home:prod-admin@prod-admin"]);
    expect([items[0]!.terminal, items[0]!.destination]).toEqual([true, undefined]);
    expect(show(run("prod terminal", recents))).toEqual(["recent:Terminal@prod-admin"]);
  });

  test("a profile is found by its note", () => {
    const items = paletteItems({ profiles, bookmarks, recents: [], query: "break-glass", profileMeta: { "prod-admin": { note: "Break-glass only" } } });
    expect(show(items.filter((i) => i.kind === "home"))).toEqual(["home:prod-admin@prod-admin"]);
  });

  test("profiles that can't sign in never show; nothing matches → empty; limit applies", () => {
    expect(run("personal").map((i) => i.profile.name)).toEqual(["ci-deployer", "gov-audit"]);
    expect(run("zzz")).toEqual([]);
    expect(paletteItems({ profiles, bookmarks, recents: [], query: "e", limit: 7 })).toHaveLength(7);
  });

  test("paletteSections groups consecutive kinds and keeps flat indexes", () => {
    const sections = paletteSections(run("prod"));
    expect(sections.map((s) => [s.title, s.items.map((i) => i.index)])).toEqual([
      ["Open console", [0, 1]],
      ["Bookmarks", [2, 3]],
    ]);
  });
});

describe("paletteCommands", () => {
  const ids = (q: string, activeSessions = 2) => paletteCommands(q, { activeSessions }).map((c) => c.id);

  test("an empty query or a profile / service query shows no commands", () => {
    expect(ids("")).toEqual([]);
    expect(ids("prod")).toEqual([]);
    expect(ids("prod lambda")).toEqual([]);
  });

  test("word prefixes find them; Stop all only while sessions are live, with the count", () => {
    expect(ids("stop")).toEqual(["stop-all"]);
    expect(ids("stop all")).toEqual(["stop-all"]);
    expect(ids("sess")).toEqual(["stop-all"]);
    expect(ids("stop", 0)).toEqual([]);
    expect(paletteCommands("stop", { activeSessions: 3 })[0]).toEqual({ id: "stop-all", title: "Stop all sessions", hint: "3 active" });
    expect(ids("bookm")).toEqual(["bookmarks"]);
    expect(ids("manage")).toEqual(["bookmarks"]);
    expect(ids("stop bookmarks")).toEqual([]);
  });
});

describe("export names", () => {
  test("a profile shows by its export name and is found by it", () => {
    const items = paletteItems({ profiles, bookmarks, recents: [], query: "stg", profileMeta: { "staging-dev": { exportAs: "stg" } } });
    expect(show(items.filter((i) => i.kind === "home"))).toEqual(["home:stg@staging-dev"]);
  });
});
