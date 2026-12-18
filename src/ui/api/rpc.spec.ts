import { describe, expect, it, vi } from "vitest";
import { createRpcApi } from "./rpc";

vi.mock("electrobun/view", () => ({
  Electroview: class {
    static defineRPC() {
      // Like Electrobun's: answers every property.
      return { request: new Proxy({}, { get: (_, name) => async (req: unknown) => [name, req] }) };
    }
  },
}));

describe("createRpcApi", () => {
  it("forwards each method as the request of that name, and is not a thenable", async () => {
    const api = createRpcApi();
    expect(await api.stopSession({ profile: "a" })).toEqual(["stopSession", { profile: "a" }]);
    expect(await api.getState()).toEqual(["getState", undefined]);
    expect((api as { then?: unknown }).then).toBeUndefined();
    expect(api.onChange(() => {})).toBeInstanceOf(Function);
    expect(await Promise.resolve(api)).toBe(api);
  });
});
