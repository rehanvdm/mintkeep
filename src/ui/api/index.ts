import type { InjectionKey } from "vue";
import { inject } from "vue";
import type { Api } from "../../shared/api";

export const ApiKey: InjectionKey<Api> = Symbol("api");

export function useApi(): Api {
  const api = inject(ApiKey);
  if (!api) throw new Error("Api not provided");
  return api;
}

/** Only the Electrobun window (`vite build --mode app`) uses RPC. */
export async function createApi(): Promise<Api> {
  if (import.meta.env.MODE === "app") {
    const { createRpcApi } = await import("./rpc");
    return createRpcApi();
  }
  const [{ createMockApi }, { scenarioFromUrl }] = await Promise.all([import("./mock"), import("./mockScenario")]);
  return createMockApi(scenarioFromUrl(window.location.search));
}
