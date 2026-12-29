// The only place where a request gets the real token. The CLI's own TLS connection ends here (the VM trusts a certificate
// made for this start), so MintKeep sees every request, can hold it for the user's answer, and can refuse it.
import type { ToolRequestEntry } from "../../shared/tools";
import type { ServiceSpec, ToolRequest } from "./catalog";
import type { ProxyCerts } from "./certs";

/** The running command that a connection belongs to. */
export interface ProxyClient {
  service: ServiceSpec;
  /** What the CLI has in the place of the token. */
  placeholder: string;
  token?: string;
  ended: boolean;
  /** Waits for the user when the rule says so. A text = refused, and why. */
  ask(asks: { kind: "change" | "secret"; what: string }): Promise<{ ok: true; asked: boolean } | { ok: false; message: string }>;
  log(entry: ToolRequestEntry): void;
  /** The service did not accept the token. */
  badLogin(): void;
}

export type UpstreamFetch = (url: string, init: RequestInit & { decompress?: boolean; duplex?: "half" }) => Promise<Response>;

/** For the one kind of request that must be read to know what it does. Larger = it counts as a change. */
const MAX_READ = 4 << 20;
/** With one of these, a GET can be a DELETE for the service. */
const OTHER_METHOD = ["x-http-method-override", "x-http-method", "x-method-override"];
/** They belong to one connection, so they are not passed on. */
const HOP = ["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"];

/** Only in the login header: a placeholder anywhere else stays one. */
export function withToken(header: string | null, placeholder: string, token: string): string | undefined {
  if (!header) return undefined;
  const basic = /^Basic\s+(\S+)$/i.exec(header);
  if (basic) {
    const text = Buffer.from(basic[1]!, "base64").toString("latin1");
    return text.includes(placeholder) ? `Basic ${Buffer.from(text.replace(placeholder, () => token), "latin1").toString("base64")}` : undefined;
  }
  return header.includes(placeholder) ? header.replace(placeholder, () => token) : undefined;
}

export function createProxy(d: { certs: ProxyCerts; fetch: UpstreamFetch }) {
  /** The port of our own side of each connection → whose it is. No other program on this computer is in it. */
  const owners = new Map<number, { client: ProxyClient; host: string }>();

  async function handle(req: Request, port: number | undefined): Promise<Response> {
    const owner = port === undefined ? undefined : owners.get(port);
    if (!owner || owner.client.ended) return new Response("Not a command of MintKeep.\n", { status: 403 });
    const { client, host } = owner;
    const { service } = client;
    const url = new URL(req.url);
    const refuse = (message: string, what: string, status = 403) => {
      client.log({ what, host, status, decision: "refused" });
      // Without a charset, which depot does not take.
      return new Response(JSON.stringify(service.refusal(message)), { status, headers: { "content-type": "application/json" } });
    };
    const asked: ToolRequest = { method: req.method, host, path: url.pathname, query: url.searchParams };
    const line = `${req.method} ${url.pathname}`;
    // The certificate is for every host with a token, so a CLI could name another one here.
    if (url.hostname !== host) return refuse("MintKeep: the request is for another host than the connection.", line);

    let body: BodyInit | null = req.body;
    if (req.body && service.readsBody?.(asked)) {
      const size = Number(req.headers.get("content-length") ?? Infinity);
      if (size <= MAX_READ) {
        const bytes = await req.arrayBuffer();
        body = bytes;
        if (!req.headers.has("content-encoding")) asked.body = new TextDecoder().decode(bytes);
      }
    }
    const asks = service.asks(asked) ?? (OTHER_METHOD.some((h) => req.headers.has(h)) ? { kind: "change" as const, what: line } : undefined);
    let decision: ToolRequestEntry["decision"] = "passed";
    if (asks) {
      const r = await client.ask(asks);
      if (!r.ok) return refuse(r.message, asks.what);
      if (client.ended) return refuse("MintKeep: the command ended.", asks.what);
      if (r.asked) decision = "asked";
    }

    const headers = new Headers(req.headers);
    for (const h of [...HOP, "host"]) headers.delete(h);
    const login = client.token && service.swap.includes(host) ? withToken(headers.get("authorization"), client.placeholder, client.token) : undefined;
    if (login) headers.set("authorization", login);
    const what = asks?.what ?? line;
    let res: Response;
    try {
      res = await d.fetch(`https://${host}${url.pathname}${url.search}`, { method: req.method, headers, body, redirect: "manual", decompress: false, duplex: "half", signal: req.signal });
    } catch (err) {
      if (req.signal.aborted) return new Response(null, { status: 499 });
      return refuse(`MintKeep can't reach ${host} (${(err as NodeJS.ErrnoException).code ?? (err as Error).message}).`, what, 502);
    }
    client.log({ what, host, status: res.status, decision });
    if (login && res.status === 401) client.badLogin();
    const back = new Headers(res.headers);
    for (const h of HOP) back.delete(h);
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers: back });
  }

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    tls: { key: d.certs.key, cert: d.certs.cert },
    // A request can wait minutes for the user's answer.
    idleTimeout: 0,
    maxRequestBodySize: Number.MAX_SAFE_INTEGER,
    fetch: (req, srv) => handle(req, srv.requestIP(req)?.port),
    error: () => new Response("MintKeep: something went wrong.\n", { status: 502 }),
  });

  return {
    port: server.port!,
    claim: (localPort: number, client: ProxyClient, host: string) => void owners.set(localPort, { client, host }),
    release: (localPort: number) => void owners.delete(localPort),
    stop: () => server.stop(true),
  };
}

export type Proxy = ReturnType<typeof createProxy>;
