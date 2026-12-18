import { describe, expect, test } from "bun:test";
import { actionSchema, AGENT_ACTIONS, agentAction, checkArgs } from "./agentActions";

describe("agent actions", () => {
  test("every edit says what it changed and takes user_request; reads don't", () => {
    for (const a of AGENT_ACTIONS) {
      const s = actionSchema(a);
      expect(Object.hasOwn(s.properties, "user_request")).toBe(a.edit);
      if (a.edit) expect("what" in a).toBe(true);
    }
  });

  test("checkArgs: nested paths, null where allowed, patterns, booleans, integers", () => {
    const sso = actionSchema(agentAction("create_sso_profiles")!);
    const base = { session: "acme", region: "eu-west-1", user_request: "x" };
    expect(checkArgs(sso, { ...base, profiles: [{ name: "a", account_id: "123456789012", role_name: "R" }] })).toBeUndefined();
    expect(checkArgs(sso, { ...base, profiles: [{ name: "a", account_id: "12", role_name: "R" }] })).toBe("profiles[0].account_id isn't valid.");
    expect(checkArgs(sso, { ...base, profiles: "a" })).toBe("profiles must be a list.");
    const edit = actionSchema(agentAction("update_profile")!);
    expect(checkArgs(edit, { profile: "p", set: { mfa_serial: null }, user_request: "x" })).toBeUndefined();
    expect(checkArgs(edit, { profile: "p", set: { credential_process: "sh -c x" }, user_request: "x" })).toBe('Unknown argument "credential_process" in set.');
    expect(checkArgs(edit, { profile: null, set: {}, user_request: "x" })).toBe("profile must be text.");
    expect(checkArgs(edit, { profile: "p", set: {}, user_request: "" })).toBe("user_request can't be empty.");
    expect(checkArgs(actionSchema(agentAction("save_sso_session")!), { name: "a", start_url: "u", region: "r", create: "yes", user_request: "x" })).toBe("create must be true or false.");
    expect(checkArgs(actionSchema(agentAction("move_group")!), { id: "g", by: 2, user_request: "x" })).toBe("by must be one of -1, 1.");
    expect(checkArgs(actionSchema(agentAction("save_group")!), { name: "g", colour: "beige", user_request: "x" })).toContain("colour must be one of blue");
  });
});
