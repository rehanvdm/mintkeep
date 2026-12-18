/** The slice of `fetch` core needs; the shell passes the real one, fixture mode and the mock a canned one. */
export interface FetchResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export type FetchLike = (
  url: string,
  init?: { signal?: AbortSignal; headers?: Record<string, string>; method?: "GET" | "POST"; body?: string },
) => Promise<FetchResponse>;
