import { describe, expect, it, vi } from "vitest";
import { createMockApi } from "../api/mock";
import { useAppState } from "./useAppState";

describe("useAppState Api actions", () => {
  it("a successful write reloads the state", async () => {
    const store = useAppState(createMockApi());
    await store.refresh();
    expect(store.state.value?.ssoSessions.map((s) => s.name)).toEqual(["acme"]);
    const r = await store.saveSsoSession({ name: "beta", startUrl: "https://beta.awsapps.com/start", region: "us-east-1", create: true });
    expect(r).toEqual({ ok: true });
    expect(store.state.value?.ssoSessions.map((s) => s.name)).toEqual(["acme", "beta"]);
  });

  it("a thrown error (e.g. RPC failure) comes back as a failure result", async () => {
    const api = createMockApi();
    api.createSsoProfiles = async () => {
      throw new Error("RPC timed out");
    };
    api.listSsoAccounts = async () => {
      throw new Error("RPC timed out");
    };
    const store = useAppState(api);
    expect(await store.createSsoProfiles({ session: "acme", region: "eu-west-1", profiles: [] })).toEqual({
      ok: false,
      code: "write_failed",
      message: "Error: RPC timed out",
    });
    expect(await store.listSsoAccounts("acme")).toMatchObject({ ok: false, code: "portal_failed" });
  });
});

describe("useAppState: an expired SSO sign-in", () => {
  it("a role over SSO signs in to its source's session, then runs again", async () => {
    const api = createMockApi();
    const state = await api.getState();
    const source = state.profiles.find((p) => p.ssoSession === "acme")!;
    state.profiles.push({ ...source, name: "over-sso", kind: "role", ssoSession: undefined, sourceProfile: source.name, vault: false });
    api.getState = async () => state;
    const login = vi.spyOn(api, "ssoLogin").mockResolvedValue({ ok: true });
    const start = vi
      .spyOn(api, "startSession")
      .mockResolvedValueOnce({ ok: false, code: "sso_login_required", message: "Expired." })
      .mockResolvedValue({ ok: true, expiresAt: new Date().toISOString() });
    const store = useAppState(api);
    await store.refresh();
    await store.startSession("over-sso");
    expect(login).toHaveBeenCalledWith({ session: "acme" });
    expect(start).toHaveBeenCalledTimes(2);
  });
});

describe("useAppState: switching old-format SSO profiles", () => {
  it("a second question cancels the first, so both actions end", async () => {
    const store = useAppState(createMockApi({ ssoSignedOut: true }));
    await store.refresh();
    const group = store.state.value!.legacySso[0]!;
    const first = store.legacySsoAction(group, true);
    const second = store.legacySsoAction(group, true);
    await first;
    store.ssoSwitch.value!.answer("cancel");
    await second;
    expect(store.ssoSwitch.value).toBeUndefined();
  });
});

describe("useAppState: the Firefox setup dialog", () => {
  it("asks before the first console; the saved choice opens it and stops the question", async () => {
    const api = createMockApi({ firefox: "missing" });
    const open = vi.spyOn(api, "openConsole");
    const store = useAppState(api);
    await store.refresh();
    await store.openConsole("staging-dev");
    expect(store.firefoxSetup.value).toBeDefined();
    expect(open).not.toHaveBeenCalled();

    expect(await store.saveSettings({ consoleBrowser: "default" })).toEqual({ ok: true });
    const pending = store.firefoxSetup.value!;
    store.firefoxSetup.value = undefined;
    await pending();
    expect(open).toHaveBeenCalledWith({ profile: "staging-dev", destination: undefined, label: undefined });
    expect(store.firefoxSetup.value).toBeUndefined();
  });

  it("a passed check switches to Firefox; a failed one says why", async () => {
    const store = useAppState(createMockApi({ firefox: "unchecked" }));
    await store.refresh();
    await store.checkFirefox();
    expect(store.state.value?.settings.consoleBrowser).toBe("firefox");
    expect(store.firefoxCheck.value).toEqual({ checking: false });

    const broken = useAppState(createMockApi({ firefox: "no-addon" }));
    await broken.refresh();
    await broken.checkFirefox();
    expect(broken.state.value?.settings.consoleBrowser).toBe("ask");
    expect(broken.firefoxCheck.value).toMatchObject({ checking: false, failed: { code: "firefox_no_answer" } });
  });

  it("shows again with the reason when a sign-in gets no answer from the add-on", async () => {
    const api = createMockApi();
    const store = useAppState(api);
    await store.refresh();
    await store.openConsole("staging-dev");
    expect(store.firefoxSetup.value).toBeUndefined();

    api.openConsole = async () => ({ ok: false, code: "firefox_no_answer", message: "No answer." });
    await store.openConsole("staging-dev");
    expect(store.firefoxSetup.value).toBeDefined();
    expect(store.firefoxCheck.value.failed?.message).toBe("No answer.");
  });
});
