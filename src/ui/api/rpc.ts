import { Electroview } from "electrobun/view";
import type { Api, ChangeEvent } from "../../shared/api";
import { RPC_TIMEOUT_MS, type AppRPCSchema } from "../../shared/rpcSchema";

export function createRpcApi(): Api {
  const listeners = new Set<(e: ChangeEvent) => void>();
  // `ssoLogin` waits for the user to finish in the browser (CLI gives up after ~10 min), so allow longer.
  const rpc = Electroview.defineRPC<AppRPCSchema>({
    maxRequestTime: RPC_TIMEOUT_MS,
    handlers: { requests: {}, messages: { changed: (e) => listeners.forEach((l) => l(e)) } },
  });
  new Electroview({ rpc });
  const request = rpc.request as unknown as Record<string, (req: unknown) => unknown>;
  const own = {
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as Pick<Api, "onChange"> as Api;
  // Every other method is the request of the same name. `then` stays undefined, or awaiting createApi() would treat
  // this as a thenable and send a "then" request. So do symbols and `__` keys, which Vue probes.
  return new Proxy(own, {
    get: (target, key) => {
      if (typeof key !== "string" || key === "then" || key.startsWith("__")) return undefined;
      return key === "onChange" ? target.onChange : (req: unknown) => request[key]!(req);
    },
  });
}
