import { describe, expect, test } from "bun:test";
import type { ImportSource } from "../../shared/types";
import { createImportActions, type SourceReader } from "./actions";
import { keysFrom } from "./sources";

describe("imports", () => {
  test("temporary keys are refused", () => {
    expect(keysFrom("AKIAFIXTUREFAKE00001", "fixture-secret-value", "fixture-token")).toEqual({ problem: "These are temporary keys, not the stored ones" });
  });

  test("keys that can't be read keep the tool's notice, so the user can try again", async () => {
    const done: ImportSource[] = [];
    const reader: SourceReader = {
      found: async () => true,
      plan: async (t) => ({
        items: [
          { profile: "a", kind: "keys" },
          { profile: "b", kind: "keys" },
        ],
        keys: [
          { profile: "a", ref: "a" },
          { profile: "b", ref: "b" },
        ],
        config: t.configText,
        credentials: t.credentialsText,
      }),
      key: async (ref) => (ref === "a" ? { accessKeyId: "AKIAFIXTUREFAKE00001", secretAccessKey: "fixture-fake-secret-value-0001" } : { problem: "Denied" }),
    };
    const actions = createImportActions({
      readers: { "aws-vault": reader, granted: reader, leapp: reader },
      read: async () => ({ configText: "", credentialsText: "" }),
      done: async () => done,
      markDone: async (s) => void done.push(s),
      hidden: async () => [],
      hide: async () => undefined,
      importKeys: async () => ({ ok: true }),
      moveSso: async () => ({ ok: false, code: "not_found", message: "no session" }),
      hold: (work) => work(),
    });
    expect(await actions.runImport({ source: "granted" })).toEqual({ ok: true, profiles: ["a"], skipped: ["b: Denied"], signIn: [] });
    expect(done).toEqual([]);
  });
});
