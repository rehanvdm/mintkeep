import { afterAll, describe, expect, test } from "bun:test";
import { connect as tcp } from "node:net";
import { connect as tls } from "node:tls";
import type { ToolRequestEntry } from "../../shared/tools";
import { SERVICE_SPECS } from "./catalog";
import { makeCerts } from "./certs";
import { createProxy, withToken, type ProxyClient } from "./proxy";

const PLACEHOLDER = "ghp_mintkeepPLACEHOLDER0000000000000000";
const TOKEN = "ghp_REALfixture";

describe("withToken", () => {
  test("Bearer, token and Basic", () => {
    expect(withToken(`Bearer ${PLACEHOLDER}`, PLACEHOLDER, TOKEN)).toBe(`Bearer ${TOKEN}`);
    expect(withToken(`token ${PLACEHOLDER}`, PLACEHOLDER, TOKEN)).toBe(`token ${TOKEN}`);
    const basic = withToken(`Basic ${btoa(`x-access-token:${PLACEHOLDER}`)}`, PLACEHOLDER, TOKEN)!;
    expect(atob(basic.slice(6))).toBe(`x-access-token:${TOKEN}`);
  });
  test("nothing without the placeholder, and a $ in the token is only a $", () => {
    expect(withToken(null, PLACEHOLDER, TOKEN)).toBeUndefined();
    expect(withToken("Bearer other", PLACEHOLDER, TOKEN)).toBeUndefined();
    expect(withToken(`Bearer ${PLACEHOLDER}`, PLACEHOLDER, "a$&b")).toBe("Bearer a$&b");
  });
});

// Names that exist nowhere, so that a mistake in a test can't reach the real service.
const [API, OTHER] = ["api.github.test", "github.test"];
const service = { ...SERVICE_SPECS.github, swap: [API, OTHER] };
const certs = makeCerts([API, OTHER]);
const sent: { url: string; auth: string | null; body: string }[] = [];
let status = 200;
const proxy = createProxy({
  certs,
  async fetch(url, init) {
    const headers = new Headers(init.headers);
    sent.push({ url, auth: headers.get("authorization"), body: await new Response(init.body as BodyInit).text() });
    return new Response("{}", { status, headers: { "content-type": "application/json" } });
  },
});
afterAll(() => void proxy.stop());

function client(over: Partial<ProxyClient> = {}) {
  const log: ToolRequestEntry[] = [];
  const asked: string[] = [];
  let bad = 0;
  const c: ProxyClient = {
    service,
    placeholder: PLACEHOLDER,
    token: TOKEN,
    ended: false,
    ask: async (a) => (asked.push(a.what), { ok: true, asked: true }),
    log: (e) => void log.push(e),
    badLogin: () => void bad++,
    ...over,
  };
  return { c, log, asked, bad: () => bad };
}

/** As the broker does it: the connection is claimed before the first byte. By hand, because Bun's https client picks its own connection. */
async function send(c: ProxyClient | undefined, o: { claimed?: string; path?: string; method?: string; body?: string; headers?: Record<string, string> } = {}) {
  const socket = tcp(proxy.port, "127.0.0.1");
  await new Promise((r) => socket.once("connect", r));
  if (c) proxy.claim(socket.localPort!, c, o.claimed ?? API);
  const secure = tls({ socket, servername: API, ca: certs.ca });
  const headers = { host: API, connection: "close", authorization: `token ${PLACEHOLDER}`, ...(o.body ? { "content-length": String(o.body.length) } : {}), ...o.headers };
  secure.write(`${o.method ?? "GET"} ${o.path ?? "/user"} HTTP/1.1\r\n${Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join("")}\r\n${o.body ?? ""}`);
  let answer = "";
  secure.on("data", (b: Buffer) => (answer += b.toString()));
  await new Promise((resolve, reject) => secure.on("close", resolve).on("error", reject));
  const [head, body] = answer.split("\r\n\r\n") as [string, string];
  return { status: Number(head.split(" ")[1]), body, type: /^content-type: (.*)$/im.exec(head)?.[1]?.trim() };
}

describe("the proxy", () => {
  test("a read passes with the real token", async () => {
    const { c, log, asked } = client();
    expect((await send(c)).status).toBe(200);
    expect(sent.at(-1)).toMatchObject({ url: "https://api.github.test/user", auth: `token ${TOKEN}` });
    expect(asked).toEqual([]);
    expect(log).toEqual([{ what: "GET /user", host: API, status: 200, decision: "passed" }]);
  });

  test("a placeholder in the body or in another header stays one", async () => {
    const { c } = client();
    await send(c, { method: "POST", path: "/gists", body: PLACEHOLDER, headers: { "x-copy": PLACEHOLDER } });
    expect(sent.at(-1)!.body).toBe(PLACEHOLDER);
  });

  test("a no: the request does not leave, and the CLI gets an answer in the form of its service", async () => {
    const before = sent.length;
    const { c, log } = client({ ask: async () => ({ ok: false, message: "MintKeep: Denied in MintKeep." }) });
    const r = await send(c, { method: "DELETE", path: "/repos/a/b" });
    expect(r).toEqual({ status: 403, body: '{"message":"MintKeep: Denied in MintKeep."}', type: "application/json" });
    expect(sent.length).toBe(before);
    expect(log[0]).toMatchObject({ decision: "refused", what: "DELETE /repos/a/b" });
  });

  test("a read that names another method in a header counts as a change", async () => {
    const x = client();
    await send(x.c, { path: "/repos/a/b", headers: { "X-HTTP-Method-Override": "DELETE" } });
    expect(x.asked).toEqual(["GET /repos/a/b"]);
  });

  test("a connection that no command owns, or whose command ended, gets nothing", async () => {
    const before = sent.length;
    expect((await send(undefined)).status).toBe(403);
    expect((await send(client({ ended: true }).c)).status).toBe(403);
    expect(sent.length).toBe(before);
  });

  test("a request for another host than its connection is refused", async () => {
    const before = sent.length;
    expect((await send(client().c, { claimed: OTHER })).status).toBe(403);
    expect(sent.length).toBe(before);
  });

  test("a service that refuses the login says so once", async () => {
    status = 401;
    const x = client();
    expect((await send(x.c)).status).toBe(401);
    status = 200;
    expect(x.bad()).toBe(1);
  });
});
