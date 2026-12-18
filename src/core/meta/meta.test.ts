import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseProfiles } from "../awsConfig/profiles";
import {
  groupOf,
  MAX_RECENTS,
  addRecent,
  createMetaActions,
  createMetaStore,
  deleteProfileMeta,
  emptyMeta,
  fillAccountNames,
  parseMeta,
  planDeleteGroup,
  planMoveGroup,
  planSaveBookmark,
  planSaveGroup,
  planSaveProfileDetails,
  planSetAccountName,
  planSetCollapsed,
  profileColours,
  renameProfileMeta,
  serializeMeta,
  visitLabel,
  type AppMeta,
} from ".";

const FIXTURES = join(import.meta.dir, "../../../tests/fixtures");
const { profiles } = parseProfiles(readFileSync(join(FIXTURES, "aws-config"), "utf8"), readFileSync(join(FIXTURES, "aws-credentials"), "utf8"));
const LAMBDA = "https://eu-west-1.console.aws.amazon.com/lambda/home?region=eu-west-1#/functions/orders-api";
const LAMBDA_NORMAL = "https://console.aws.amazon.com/lambda/home?region=eu-west-1#/functions/orders-api";

let n = 0;
const ids = () => `id-${++n}`;

function memoryStore(initial?: string) {
  const io = { text: initial, writes: 0 };
  const store = createMetaStore({
    read: async () => io.text,
    write: async (t) => {
      io.writes++;
      io.text = t;
    },
  });
  return { io, store };
}

describe("parseMeta", () => {
  test("missing, broken or empty files give empty metadata", () => {
    expect(parseMeta(undefined)).toEqual(emptyMeta());
    expect(parseMeta("{nope")).toEqual(emptyMeta());
    expect(parseMeta("null")).toEqual(emptyMeta());
  });

  test("keeps the entries it can read and drops the rest", () => {
    const text = JSON.stringify({
      version: 1,
      bookmarks: [
        { id: "a", name: "A", url: "https://console.aws.amazon.com/s3/home" },
        { id: "b", name: "", url: "x" },
        { id: "c", name: "C", url: "https://console.aws.amazon.com/rds/home", profile: "prod-admin", extra: true },
        "junk",
      ],
      recents: [
        { profile: "p", url: "u", label: "l", at: "2026-11-11T10:00:00Z" },
        { profile: "p" },
        { profile: "p", label: "Terminal", at: "2026-11-11T10:00:00Z", terminal: true },
        { profile: "p", label: "No url", at: "2026-11-11T10:00:00Z", terminal: "yes" },
      ],
    });
    expect(parseMeta(text)).toEqual({
      version: 1,
      bookmarks: [
        { id: "a", name: "A", url: "https://console.aws.amazon.com/s3/home" },
        { id: "c", name: "C", url: "https://console.aws.amazon.com/rds/home", profile: "prod-admin" },
      ],
      recents: [
        { profile: "p", url: "u", label: "l", at: "2026-11-11T10:00:00Z" },
        { profile: "p", url: "", label: "Terminal", at: "2026-11-11T10:00:00Z", terminal: true },
      ],
      groups: [],
      accounts: {},
      profiles: {},
    });
  });

  test("round-trips the fixture", () => {
    const text = readFileSync(join(FIXTURES, "meta.json"), "utf8");
    const meta = parseMeta(text);
    expect(meta.bookmarks.length).toBeGreaterThan(0);
    expect(parseMeta(serializeMeta(meta))).toEqual(meta);
  });
});

describe("planSaveBookmark", () => {
  test("adds a normalised bookmark", () => {
    const { meta, result } = planSaveBookmark(emptyMeta(), { name: "  Orders API ", url: LAMBDA, profile: "prod-admin" }, profiles, () => "new");
    expect(result).toEqual({ ok: true, bookmark: { id: "new", name: "Orders API", url: LAMBDA_NORMAL, profile: "prod-admin" } });
    expect(meta.bookmarks).toEqual([{ id: "new", name: "Orders API", url: LAMBDA_NORMAL, profile: "prod-admin" }]);
  });

  test("global bookmarks have no profile key", () => {
    const { result } = planSaveBookmark(emptyMeta(), { name: "Billing", url: "https://console.aws.amazon.com/billing/home" }, profiles, ids);
    expect(result.ok && Object.keys(result.bookmark)).toEqual(["id", "name", "url"]);
  });

  test("edits in place, and can unpin", () => {
    const start = planSaveBookmark(emptyMeta(), { name: "A", url: LAMBDA, profile: "prod-admin" }, profiles, () => "x").meta;
    const { meta, result } = planSaveBookmark(start, { id: "x", name: "B", url: LAMBDA }, profiles, ids);
    expect(result.ok).toBe(true);
    expect(meta.bookmarks).toEqual([{ id: "x", name: "B", url: LAMBDA_NORMAL }]);
  });

  test("refuses bad input without changing anything", () => {
    const start = planSaveBookmark(emptyMeta(), { name: "A", url: LAMBDA, profile: "prod-admin" }, profiles, () => "x").meta;
    const cases: [Parameters<typeof planSaveBookmark>[1], string, RegExp][] = [
      [{ name: " ", url: LAMBDA }, "invalid", /name/],
      [{ name: "x".repeat(81), url: LAMBDA }, "invalid", /80/],
      [{ name: "A", url: "https://example.com" }, "invalid", /isn't an AWS console link/],
      [{ name: "A", url: LAMBDA, profile: "nope" }, "not_found", /nope/],
      [{ name: "A", url: LAMBDA, profile: "gov-audit" }, "invalid", /AWS console link; gov-audit signs in to AWS GovCloud/],
      [{ id: "gone", name: "A", url: LAMBDA }, "not_found", /no longer exists/],
      [{ name: "Again", url: LAMBDA, profile: "prod-admin" }, "exists", /Already saved as “A”/],
    ];
    for (const [req, code, message] of cases) {
      const { meta, result } = planSaveBookmark(start, req, profiles, ids);
      expect(meta).toBe(start);
      expect(result).toMatchObject({ ok: false, code });
      expect(!result.ok && result.message).toMatch(message);
    }
  });

  test("the same link may be saved globally and pinned", () => {
    const start = planSaveBookmark(emptyMeta(), { name: "A", url: LAMBDA, profile: "prod-admin" }, profiles, ids).meta;
    expect(planSaveBookmark(start, { name: "A", url: LAMBDA }, profiles, ids).result.ok).toBe(true);
  });
});

describe("recents and profile edits", () => {
  const visit = (profile: string, url: string, i: number) => ({ profile, url, label: "L", at: new Date(i * 1000).toISOString() });

  test("newest first, deduplicated per profile + page, capped", () => {
    let m: AppMeta = emptyMeta();
    m = addRecent(m, visit("a", "u1", 1));
    m = addRecent(m, visit("b", "u1", 2));
    m = addRecent(m, visit("a", "u1", 3));
    expect(m.recents.map((r) => `${r.profile}:${r.at.slice(17, 19)}`)).toEqual(["a:03", "b:02"]);
    for (let i = 0; i < 50; i++) m = addRecent(m, visit("c", `x${i}`, 10 + i));
    expect(m.recents).toHaveLength(MAX_RECENTS);
    expect(m.recents[0]!.url).toBe("x49");
  });

  test("rename moves pins and recents; delete unpins and forgets recents", () => {
    const m: AppMeta = {
      version: 1,
      bookmarks: [
        { id: "1", name: "P", url: "u", profile: "old" },
        { id: "2", name: "G", url: "u" },
        { id: "3", name: "O", url: "u", profile: "other" },
      ],
      recents: [visit("old", "u", 1), visit("other", "u", 2)],
      groups: [],
      accounts: {},
      profiles: { old: { note: "keep me" } },
    };
    const renamed = renameProfileMeta(m, "old", "new");
    expect(renamed.bookmarks.map((b) => b.profile)).toEqual(["new", undefined, "other"]);
    expect(renamed.recents.map((r) => r.profile)).toEqual(["new", "other"]);
    expect(renamed.profiles).toEqual({ new: { note: "keep me" } });
    const deleted = deleteProfileMeta(m, "old");
    expect(deleted.bookmarks[0]).toEqual({ id: "1", name: "P", url: "u" });
    expect(deleted.recents.map((r) => r.profile)).toEqual(["other"]);
    expect(deleted.profiles).toEqual({});
  });

  test("visit labels", () => {
    expect(visitLabel(LAMBDA_NORMAL, "  Orders API ")).toBe("Orders API");
    expect(visitLabel(LAMBDA_NORMAL, undefined)).toBe("Lambda · orders-api");
    expect(visitLabel("https://console.aws.amazon.com/console/home?region=eu-west-1", undefined)).toBe("Console home");
    expect(visitLabel("https://console.aws.amazon.com/new-thing/home", "")).toBe("Console home");
    expect(visitLabel(LAMBDA_NORMAL, "x".repeat(300))).toHaveLength(100);
  });
});

describe("createMetaStore + createMetaActions", () => {
  test("concurrent updates are serialised (none lost)", async () => {
    const { io, store } = memoryStore();
    const actions = createMetaActions({ store, profiles: async () => profiles, newId: ids });
    await Promise.all([
      actions.saveBookmark({ name: "One", url: "https://console.aws.amazon.com/s3/home" }),
      actions.saveBookmark({ name: "Two", url: "https://console.aws.amazon.com/rds/home" }),
      actions.recordVisit("prod-admin", LAMBDA_NORMAL, "Orders"),
    ]);
    const meta = parseMeta(io.text);
    expect(meta.bookmarks.map((b) => b.name)).toEqual(["One", "Two"]);
    expect(meta.recents.map((r) => r.label)).toEqual(["Orders"]);
  });

  test("a damaged file is never written over, so a hand edit's typo loses nothing", async () => {
    let writes = 0;
    const store = createMetaStore({ read: async () => '{"version":1,"bookmarks":[],}', write: async () => void writes++ });
    const actions = createMetaActions({ store, profiles: async () => profiles });
    expect(await actions.saveBookmark({ name: "S3", url: "https://console.aws.amazon.com/s3/home" })).toMatchObject({ ok: false, code: "write_failed", message: expect.stringContaining("damaged") });
    await actions.recordVisit("prod-admin", LAMBDA_NORMAL, undefined);
    expect(writes).toBe(0);
  });

  test("a failed validation doesn't write", async () => {
    const { io, store } = memoryStore();
    const actions = createMetaActions({ store, profiles: async () => profiles });
    expect((await actions.saveBookmark({ name: "", url: LAMBDA })).ok).toBe(false);
    expect(io.writes).toBe(0);
  });

  test("write errors become write_failed; recording a visit never throws", async () => {
    const store = createMetaStore({
      read: async () => undefined,
      write: async () => {
        throw Object.assign(new Error("nope"), { code: "EACCES" });
      },
    });
    const actions = createMetaActions({ store, profiles: async () => profiles });
    expect(await actions.saveBookmark({ name: "S3", url: "https://console.aws.amazon.com/s3/home" })).toEqual({
      ok: false,
      code: "write_failed",
      message: "Couldn't save your bookmarks (EACCES).",
    });
    await actions.recordVisit("prod-admin", LAMBDA_NORMAL, undefined);
    expect((await actions.deleteBookmark({ id: "nope" })).ok).toBe(false);
  });
});

describe("organising", () => {
  const details = (meta: AppMeta, req: Partial<Parameters<typeof planSaveProfileDetails>[1]> & { profile: string }) =>
    planSaveProfileDetails(meta, { accountName: "", group: null, note: "", ...req }, profiles, ids);

  test("parse keeps known groups, drops dangling group refs and empty entries", () => {
    const m = parseMeta(
      JSON.stringify({
        groups: [{ id: "g", name: "Acme", collapsed: true }, { id: "g", name: "dup" }, { name: "no id" }],
        accounts: { "111": { name: "Prod", group: "g" }, "222": { group: "gone" }, "333": { name: "" }, junk: 5 },
        profiles: { a: { note: "hi", expanded: true, group: "g" }, b: { note: 3 }, c: { collapsed: true } },
      }),
    );
    expect(m.groups).toEqual([{ id: "g", name: "Acme", collapsed: true }]);
    expect(m.accounts).toEqual({ "111": { name: "Prod", group: "g" }, "333": { name: "" } });
    // `expanded` (bookmark chips, since removed) is dropped.
    expect(m.profiles).toEqual({ a: { note: "hi", group: "g" } });
  });

  test("the account name goes on the account; group and note on the profile alone", () => {
    const r = details(emptyMeta(), { profile: "prod-admin", accountName: " Production ", newGroup: "Acme", note: " break glass " });
    expect(r.result).toEqual({ ok: true });
    const g = r.meta.groups[0]!;
    expect(g.name).toBe("Acme");
    expect(r.meta.accounts).toEqual({ "111111111111": { name: "Production" } });
    expect(r.meta.profiles).toEqual({ "prod-admin": { note: "break glass", group: g.id } });
    expect(groupOf(r.meta, { name: "prod-readonly", accountId: "111111111111" })).toBeUndefined();
    // Clearing the name keeps "" so SSO won't fill it in again; the other profile's move leaves prod-admin alone.
    const r2 = details(r.meta, { profile: "prod-readonly" });
    expect(r2.meta.accounts["111111111111"]).toEqual({ name: "" });
    expect(r2.meta.profiles["prod-admin"]).toEqual({ note: "break glass", group: g.id });
  });

  test("a group saved on the account (before groups were per profile) passes to its other profiles on a move", () => {
    const m: AppMeta = { ...emptyMeta(), groups: [{ id: "a", name: "A" }, { id: "b", name: "B" }], accounts: { "111111111111": { name: "Prod", group: "a" } } };
    expect(groupOf(m, { name: "prod-readonly", accountId: "111111111111" })).toBe("a");
    expect(details(m, { profile: "prod-admin", accountName: "Prod", group: "a", note: "hi" }).meta.accounts).toEqual(m.accounts);
    const r = details(m, { profile: "prod-admin", accountName: "Prod", group: "b" });
    expect(r.meta.accounts).toEqual({ "111111111111": { name: "Prod" } });
    expect(r.meta.profiles).toEqual({ "prod-admin": { group: "b" }, "prod-readonly": { group: "a" } });
    expect(groupOf(details(r.meta, { profile: "prod-admin", accountName: "Prod" }).meta, { name: "prod-admin", accountId: "111111111111" })).toBeUndefined();
  });

  test("a profile without an account keeps its own group", () => {
    const { meta: m } = planSaveGroup(emptyMeta(), { name: "Tools" }, () => "g1");
    const r = details(m, { profile: "tooling", accountName: "ignored", group: "g1" });
    expect(r.meta.profiles).toEqual({ tooling: { group: "g1" } });
    expect(r.meta.accounts).toEqual({});
    expect(details(r.meta, { profile: "tooling" }).meta.profiles).toEqual({});
  });

  test("validation", () => {
    const m = emptyMeta();
    expect(details(m, { profile: "nope" }).result).toMatchObject({ ok: false, code: "not_found" });
    expect(details(m, { profile: "prod-admin", group: "gone" }).result).toMatchObject({ ok: false, code: "not_found" });
    expect(details(m, { profile: "prod-admin", note: "x".repeat(501) }).result).toMatchObject({ ok: false, code: "invalid" });
    expect(details(m, { profile: "prod-admin", accountName: "x".repeat(61) }).result).toMatchObject({ ok: false, code: "invalid" });
    expect(details(m, { profile: "prod-admin", newGroup: "  " }).result).toMatchObject({ ok: false, code: "invalid" });
  });

  test("groups: add, rename, unique names, move, delete ungroups", () => {
    let m = planSaveGroup(emptyMeta(), { name: "A" }, () => "a").meta;
    m = planSaveGroup(m, { name: "B" }, () => "b").meta;
    expect(planSaveGroup(m, { name: "b" }, () => "c").result).toMatchObject({ ok: false, code: "invalid" });
    m = planSaveGroup(m, { id: "a", name: "Alpha" }, ids).meta;
    expect(m.groups.map((g) => g.name)).toEqual(["Alpha", "B"]);
    m = planMoveGroup(m, "b", -1).meta;
    expect(m.groups.map((g) => g.id)).toEqual(["b", "a"]);
    expect(planMoveGroup(m, "b", -1).meta).toBe(m);
    m = details(m, { profile: "prod-admin", accountName: "Prod", group: "a" }).meta;
    m = planDeleteGroup(m, "a").meta;
    expect(m.groups.map((g) => g.id)).toEqual(["b"]);
    expect(m.accounts).toEqual({ "111111111111": { name: "Prod" } });
    expect(planDeleteGroup(m, "a").result).toMatchObject({ ok: false, code: "not_found" });
  });

  test("fold state for groups", () => {
    let m = planSaveGroup(emptyMeta(), { name: "A" }, () => "a").meta;
    m = planSetCollapsed(m, { groups: { a: true, gone: true } });
    expect(m.groups).toEqual([{ id: "a", name: "A", collapsed: true }]);
    m = planSetCollapsed(m, { groups: { a: false } });
    expect(m.groups).toEqual([{ id: "a", name: "A" }]);
    m = planSetCollapsed(m, { ungrouped: true });
    expect(m.ungroupedCollapsed).toBe(true);
    expect(parseMeta(serializeMeta(m)).ungroupedCollapsed).toBe(true);
    m = planSetCollapsed(m, { ungrouped: false });
    expect("ungroupedCollapsed" in m).toBe(false);
  });

  test("SSO account names fill only accounts without a name", () => {
    let m = details(emptyMeta(), { profile: "prod-admin", accountName: "Mine" }).meta;
    m = details(m, { profile: "staging-dev", accountName: "x" }).meta;
    m = details(m, { profile: "staging-dev", accountName: "" }).meta;
    const filled = fillAccountNames(m, [
      { accountId: "111111111111", accountName: "production" },
      { accountId: "222222222222", accountName: "staging" },
      { accountId: "666666666666", accountName: " sandbox " },
    ]);
    expect(filled.accounts).toEqual({ "111111111111": { name: "Mine" }, "222222222222": { name: "" }, "666666666666": { name: "sandbox" } });
    expect(fillAccountNames(filled, [{ accountId: "666666666666", accountName: "other" }])).toBe(filled);
  });
});

describe("planSetAccountName", () => {
  test("names an account the AWS files use, keeping its group", () => {
    const m: AppMeta = { ...emptyMeta(), accounts: { "111111111111": { group: "g" } } };
    const r = planSetAccountName(m, { accountId: "111111111111", name: "  Production " }, profiles);
    expect(r.result).toEqual({ ok: true });
    expect(r.meta.accounts["111111111111"]).toEqual({ group: "g", name: "Production" });
  });

  test('"" stores a cleared name, so the row stops asking and SSO leaves it alone', () => {
    const r = planSetAccountName(emptyMeta(), { accountId: "222222222222", name: "" }, profiles);
    expect(r.meta.accounts["222222222222"]).toEqual({ name: "" });
    expect(fillAccountNames(r.meta, [{ accountId: "222222222222", accountName: "staging" }]).accounts["222222222222"]).toEqual({ name: "" });
  });

  test("unknown accounts and long names are refused", () => {
    const m = emptyMeta();
    expect(planSetAccountName(m, { accountId: "000000000000", name: "x" }, profiles)).toEqual({ meta: m, result: expect.objectContaining({ code: "not_found" }) });
    expect(planSetAccountName(m, { accountId: "nope", name: "x" }, profiles).result).toMatchObject({ code: "not_found" });
    expect(planSetAccountName(m, { accountId: "111111111111", name: "x".repeat(61) }, profiles).result).toMatchObject({ code: "invalid" });
  });
});

describe("colours and group pictures", () => {
  const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
  const details = (meta: AppMeta, req: Partial<Parameters<typeof planSaveProfileDetails>[1]> & { profile: string }) =>
    planSaveProfileDetails(meta, { accountName: "", group: null, note: "", ...req }, profiles, ids);

  test("parse keeps known colours and safe pictures, drops the rest", () => {
    const m = parseMeta(
      JSON.stringify({
        groups: [
          { id: "a", name: "A", colour: "pink", image: PNG },
          { id: "b", name: "B", colour: "mauve", image: "data:image/svg+xml;base64,PHN2Zz4=" },
          { id: "c", name: "C", image: "https://example.com/x.png" },
        ],
        profiles: { p: { colour: "green" }, q: { colour: "#ff0000" } },
      }),
    );
    expect(m.groups).toEqual([{ id: "a", name: "A", colour: "pink", image: PNG }, { id: "b", name: "B" }, { id: "c", name: "C" }]);
    expect(m.profiles).toEqual({ p: { colour: "green" } });
    expect(profileColours(m)).toEqual({ p: "green" });
  });

  test("saveGroup sets, keeps and removes the colour and picture", () => {
    const made = planSaveGroup(emptyMeta(), { name: "Acme", colour: "blue", image: PNG }, () => "g1");
    expect(made.result).toEqual({ ok: true, group: { id: "g1", name: "Acme", colour: "blue", image: PNG } });
    const renamed = planSaveGroup(made.meta, { id: "g1", name: "Acme Corp" }, ids);
    expect(renamed.meta.groups).toEqual([{ id: "g1", name: "Acme Corp", colour: "blue", image: PNG }]);
    const cleared = planSaveGroup(renamed.meta, { id: "g1", name: "Acme Corp", colour: null, image: null }, ids);
    expect(cleared.meta.groups).toEqual([{ id: "g1", name: "Acme Corp" }]);
  });

  test("saveGroup refuses unknown colours and unsafe or huge pictures", () => {
    const bad = (req: Parameters<typeof planSaveGroup>[1]) => planSaveGroup(emptyMeta(), req, ids).result;
    expect(bad({ name: "A", colour: "mauve" as never })).toMatchObject({ ok: false, code: "invalid" });
    expect(bad({ name: "A", image: "data:image/svg+xml;base64,PHN2Zz4=" })).toMatchObject({ ok: false, message: "Use a PNG, JPEG or WebP picture." });
    expect(bad({ name: "A", image: `data:image/png;base64,${"A".repeat(250_000)}` })).toMatchObject({ ok: false, message: "That picture is too big." });
  });

  test("a profile's colour is set, kept by other edits and moves, carried by a rename, removed with null", () => {
    const set = details(emptyMeta(), { profile: "prod-admin", colour: "red" }).meta;
    expect(set.profiles["prod-admin"]).toEqual({ colour: "red" });
    const kept = details(set, { profile: "prod-admin", note: "hi" }).meta;
    expect(kept.profiles["prod-admin"]).toEqual({ note: "hi", colour: "red" });
    expect(renameProfileMeta(kept, "prod-admin", "prod").profiles.prod).toEqual({ note: "hi", colour: "red" });
    expect(details(kept, { profile: "prod-admin", note: "hi", colour: null }).meta.profiles["prod-admin"]).toEqual({ note: "hi" });
    expect(details(set, { profile: "prod-admin", colour: "mauve" as never }).result).toMatchObject({ ok: false, code: "invalid" });
  });
});
