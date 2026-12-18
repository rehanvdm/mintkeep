import { describe, expect, test } from "bun:test";
import { checkPolicy } from "./agentPolicy";
import { applyChange, DEFAULT_PROTECTED, DEFAULT_SECURITY, groupDeleted, profileRenamed, readSecurity, rememberedFor, rememberedGaps, REVIEW_REMEMBERED_MS, reviewDue, ruleFor, splitSettings, type AgentSecurity, type SecurityChange } from "./agentSecurity";

const policy = (...Statement: object[]) => JSON.stringify({ Version: "2012-10-17", Statement });
const LIST = policy({ Effect: "Allow", Action: "s3:ListBucket", Resource: "arn:aws:s3:::logs" });
const BUCKETS = policy({ Effect: "Allow", Action: "s3:ListAllMyBuckets", Resource: "*" });
const ctx = { now: Date.parse("2026-12-09T10:00:00Z"), id: () => "m1" };
const change = (s: AgentSecurity, c: SecurityChange) => applyChange(s, c, ctx);
const sec = (o: Partial<AgentSecurity> = {}): AgentSecurity => ({ ...DEFAULT_SECURITY, ...o });

describe("applyChange", () => {
  const next = (s: AgentSecurity, c: SecurityChange) => {
    const x = change(s, c);
    if (!x.ok) throw new Error(x.message);
    return x.next;
  };

  test("rules: set, taken away, the default stays out at Ask", () => {
    expect(next(sec(), { kind: "rule", target: { scope: "profile", name: "dev" }, rule: "allow" }).profiles).toEqual({ dev: "allow" });
    expect(next(sec({ profiles: { dev: "deny" } }), { kind: "rule", target: { scope: "profile", name: "dev" }, rule: null }).profiles).toEqual({});
    expect(next(sec(), { kind: "rule", target: { scope: "group", id: "g1" }, rule: "allow" }).groups).toEqual({ g1: "allow" });
    expect(next(sec({ defaultRule: "deny" }), { kind: "rule", target: { scope: "default" }, rule: "ask" }).defaultRule).toBeUndefined();
    expect(change(sec(), { kind: "rule", target: { scope: "default" }, rule: null })).toMatchObject({ ok: false });
  });

  test("switches; Remember replaces the same policy; Forget", () => {
    expect(next(sec(), { kind: "scopedOnly", on: false }).scopedOnly).toBe(false);
    expect(next(sec(), { kind: "perChat", on: false }).perChat).toBe(false);
    const remember = { kind: "remember", profile: "prod-admin", caller: "Claude Code", policy: LIST } as const;
    const kept = next(sec(), remember);
    expect(kept.remembered).toEqual([{ id: "m1", profile: "prod-admin", caller: "Claude Code", policy: JSON.stringify(JSON.parse(LIST)), at: "2026-12-09T10:00:00.000Z" }]);
    expect(next(kept, remember).remembered).toHaveLength(1);
    expect(next(kept, { kind: "forget", id: "m1" }).remembered).toEqual([]);
  });

  test("app settings: only the ones given change; an export name is set and cleared", () => {
    expect(next(sec(), { kind: "settings", set: { guardHook: false } }).settings).toEqual({ ...DEFAULT_PROTECTED, guardHook: false });
    const out = next(sec({ exports: { a: "a-tmp" } }), { kind: "export", profile: "b", name: "b-tmp" });
    expect(out.exports).toEqual({ a: "a-tmp", b: "b-tmp" });
    expect(next(out, { kind: "export", profile: "a", name: "" }).exports).toEqual({ b: "b-tmp" });
  });

  test("splitSettings: the vault's part and settings.json's", () => {
    expect(splitSettings({ guardHook: false, terminal: "custom", terminalCommand: "x {cmd}" })).toEqual({ set: { guardHook: false, terminalCommand: "x {cmd}" }, rest: { terminal: "custom" } });
    expect(splitSettings({ autoUpdate: false })).toEqual({ set: undefined, rest: { autoUpdate: false } });
  });

  test("wildcard actions can't be remembered; a wildcard resource can", () => {
    expect(change(sec(), { kind: "remember", profile: "p", caller: "c", policy: policy({ Effect: "Allow", Action: "s3:List*", Resource: "*" }) })).toMatchObject({
      ok: false,
      message: expect.stringContaining("wildcard actions"),
    });
    expect(change(sec(), { kind: "remember", profile: "p", caller: "c", policy: BUCKETS })).toMatchObject({ ok: true });
    expect(change(sec(), { kind: "remember", profile: "p", caller: "c", policy: "{" })).toMatchObject({ ok: false });
  });
});

describe("rememberedFor", () => {
  const mem = (p: string, caller = "Claude Code", profile = "prod-admin", id = "m1") => ({ id, profile, caller, policy: p, at: "2026-12-01T00:00:00Z" });
  const wanted = (p: string) => {
    const c = checkPolicy(p);
    if (!c.ok) throw new Error(c.message);
    return c.policy;
  };

  test("same profile and agent only; covered alone or together", () => {
    const s = sec({ remembered: [mem(LIST), mem(BUCKETS, "Claude Code", "prod-admin", "m2")] });
    expect(rememberedFor(s, "prod-admin", "Claude Code", wanted(LIST))?.id).toBe("m1");
    expect(rememberedFor(s, "prod-admin", "Codex", wanted(LIST))).toBeUndefined();
    expect(rememberedFor(s, "staging", "Claude Code", wanted(LIST))).toBeUndefined();
    const both = policy({ Effect: "Allow", Action: "s3:ListBucket", Resource: "arn:aws:s3:::logs" }, { Effect: "Allow", Action: "s3:ListAllMyBuckets", Resource: "*" });
    expect(rememberedFor(s, "prod-admin", "Claude Code", wanted(both))?.id).toBe("m1");
    const more = policy({ Effect: "Allow", Action: "s3:GetObject", Resource: "arn:aws:s3:::logs/*" });
    expect(rememberedFor(s, "prod-admin", "Claude Code", wanted(more))).toBeUndefined();
  });

  test("what a request asks for beyond them: the action, the resources, and where it is remembered", () => {
    const logs = policy({ Effect: "Allow", Action: "s3:GetObject", Resource: "arn:aws:s3:::logs/*", Condition: { StringEquals: { "aws:RequestedRegion": "eu-west-1" } } });
    const s = sec({ remembered: [mem(LIST), mem(logs, "Claude Code", "prod-admin", "m2")] });
    const gaps = (p: string, caller = "Claude Code") => rememberedGaps(s, "prod-admin", caller, wanted(p));
    expect(gaps(LIST)).toEqual([]);
    expect(gaps(policy({ Effect: "Allow", Action: ["s3:ListBucket", "ec2:DescribeInstances"], Resource: "*" }))).toEqual([
      { action: "s3:ListBucket", resources: ["*"], allowedOn: ["arn:aws:s3:::logs"] },
      { action: "ec2:DescribeInstances", resources: ["*"], allowedOn: [] },
    ]);
    expect(gaps(policy({ Effect: "Allow", Action: "s3:GetObject", Resource: "arn:aws:s3:::logs/a" }))).toEqual([
      { action: "s3:GetObject", resources: ["arn:aws:s3:::logs/a"], allowedOn: ['arn:aws:s3:::logs/* with the condition {"StringEquals":{"aws:RequestedRegion":"eu-west-1"}}'] },
    ]);
    expect(gaps(LIST, "Codex")).toBeUndefined();
  });

  test("a request with wildcard actions is never covered", () => {
    const s = sec({ remembered: [mem(policy({ Effect: "Allow", Action: "s3:ListBucket", Resource: "*" }))] });
    expect(rememberedFor(s, "prod-admin", "Claude Code", wanted(policy({ Effect: "Allow", Action: "s3:List*", Resource: "*" })))).toBeUndefined();
  });
});

describe("readSecurity, renames, review", () => {
  test("junk falls back to the strict defaults", () => {
    expect(readSecurity(undefined)).toEqual(DEFAULT_SECURITY);
    expect(readSecurity({ defaultRule: "sometimes", scopedOnly: "no", perChat: 0, profiles: { a: "allow", b: 1 }, remembered: [{ id: "x" }] })).toEqual({ ...DEFAULT_SECURITY, profiles: { a: "allow" } });
    expect(
      readSecurity({
        settings: { guardHook: "no", agentDefaultGrant: "week", autoLockMinutes: -3, awsCli: 4, firefox: "", terminalCommand: "foot" },
        exports: { a: "x", b: 1 },
        reviewedAt: "x",
      }),
    ).toEqual({ ...DEFAULT_SECURITY, exports: { a: "x" } });
    const settings = { guardHook: false, agentDefaultGrant: "session", autoLockMinutes: null, awsCli: "/a", firefox: "/f", terminalCommand: "foot -e {cmd}" } as const;
    expect(readSecurity({ settings, reviewedAt: 5 })).toEqual({ ...DEFAULT_SECURITY, settings, reviewedAt: 5 });
    expect(readSecurity({ scopedOnly: false, perChat: false, defaultRule: "deny" })).toEqual({ ...DEFAULT_SECURITY, scopedOnly: false, perChat: false, defaultRule: "deny" });
  });

  test("a rename moves the rule and remembered policies; a delete drops them; a group delete drops its rule", () => {
    const s = sec({ groups: { g1: "deny" }, profiles: { a: "allow" }, remembered: [{ id: "m1", profile: "a", caller: "c", policy: LIST, at: "x" }] });
    expect(profileRenamed(s, "a", "b")).toMatchObject({ profiles: { b: "allow" }, remembered: [{ profile: "b" }] });
    expect(profileRenamed(s, "a", undefined)).toMatchObject({ profiles: {}, remembered: [] });
    expect(groupDeleted(s, "g1").groups).toEqual({});
    expect(ruleFor(s, "x", "g1")).toBe("deny");
  });

  test("the review is due 30 days after the oldest one or the last review", () => {
    const at = Date.parse("2026-11-01T00:00:00Z");
    const s = sec({ remembered: [{ id: "m1", profile: "a", caller: "c", policy: LIST, at: new Date(at).toISOString() }] });
    expect(reviewDue(s, at + REVIEW_REMEMBERED_MS - 1)).toBe(false);
    expect(reviewDue(s, at + REVIEW_REMEMBERED_MS)).toBe(true);
    expect(reviewDue({ ...s, reviewedAt: at + REVIEW_REMEMBERED_MS }, at + REVIEW_REMEMBERED_MS + 1)).toBe(false);
    expect(reviewDue(sec(), at * 2)).toBe(false);
    expect(reviewDue(undefined, at * 2)).toBe(false);
  });
});
