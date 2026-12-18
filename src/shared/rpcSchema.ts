import type { RPCSchema } from "electrobun/view";
import type { ApiRequests, ChangeEvent } from "./api";

export type AppRPCSchema = {
  bun: RPCSchema<{ requests: ApiRequests }>;
  webview: RPCSchema<{ messages: { changed: ChangeEvent } }>;
};

/**
 * Longest any request may take: `ssoLogin` waits for the browser sign-in (the CLI's own limit is 10 minutes),
 * and console sign-in can wait for an unlock / MFA prompt.
 */
export const RPC_TIMEOUT_MS = 11 * 60_000;
