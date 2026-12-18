// Firefox gets a one-time `http://127.0.0.1:<port>/<random>` link: without the container add-on, Firefox sends the link
// to a search engine, and this one has no AWS token. The request coming back proves that the add-on works. Why:
// docs/architectural-design-records/0005-firefox-sign-in-through-a-local-link.md
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export type LocalLinkResult = "opened" | "not_opened" | "no_answer";

/** How long to wait for the browser: a cold Firefox on a slow computer needs a while. */
export const ANSWER_WAIT_MS = 30_000;
/** After "no_answer" the link still works this long, so a slow start ends well. */
const LATE_MS = 90_000;

export async function localLink(
  answer: { location: string } | { html: string },
  open: (url: string) => boolean | Promise<boolean>,
  o: { waitMs?: number; onLate?: () => void } = {},
): Promise<LocalLinkResult> {
  const path = `/${randomBytes(24).toString("hex")}`;
  let used = false;
  let arrived!: (v: true) => void;
  const request = new Promise<true>((resolve) => (arrived = resolve));
  const server = createServer((req, res) => {
    const headers = { connection: "close", "cache-control": "no-store", "referrer-policy": "no-referrer" };
    if (used || req.method !== "GET" || req.url !== path) return void res.writeHead(404, headers).end();
    used = true;
    if ("location" in answer) res.writeHead(302, { ...headers, location: answer.location }).end();
    else res.writeHead(200, { ...headers, "content-type": "text/html; charset=utf-8" }).end(answer.html);
    server.close();
    arrived(true);
  });
  try {
    await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  } catch {
    return "not_opened";
  }
  if (!(await open(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`))) {
    server.close();
    return "not_opened";
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const inTime = await Promise.race([request, new Promise<false>((resolve) => (timer = setTimeout(() => resolve(false), o.waitMs ?? ANSWER_WAIT_MS)))]);
  clearTimeout(timer);
  if (inTime) return "opened";
  const stop = setTimeout(() => server.close(), LATE_MS);
  stop.unref();
  void request.then(() => {
    clearTimeout(stop);
    o.onLate?.();
  });
  return "no_answer";
}
