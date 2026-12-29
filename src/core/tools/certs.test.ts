import { expect, test } from "bun:test";
import { X509Certificate } from "node:crypto";
import { connect } from "node:tls";
import { makeCerts } from "./certs";

test("the certificate is for the given hosts and signed by the authority", () => {
  const c = makeCerts(["api.github.com", "github.com"]);
  const [ca, leaf] = [new X509Certificate(c.ca), new X509Certificate(c.cert)];
  expect(ca.ca).toBe(true);
  expect(ca.verify(ca.publicKey)).toBe(true);
  expect(leaf.verify(ca.publicKey)).toBe(true);
  expect(leaf.ca).toBe(false);
  expect(leaf.checkHost("api.github.com")).toBe("api.github.com");
  expect(leaf.checkHost("example.com")).toBeUndefined();
});

test("two starts of the app share nothing", () => {
  const [a, b] = [makeCerts(["a.test"]), makeCerts(["a.test"])];
  expect(new X509Certificate(a.cert).verify(new X509Certificate(b.ca).publicKey)).toBe(false);
});

test("a TLS client that trusts the authority accepts it", async () => {
  const c = makeCerts(["api.github.com"]);
  const srv = Bun.serve({ port: 0, hostname: "127.0.0.1", tls: { key: c.key, cert: c.cert }, fetch: () => new Response("ok") });
  const accepted = (servername: string) =>
    new Promise((done) => {
      const s = connect({ port: srv.port!, host: "127.0.0.1", servername, ca: c.ca }, () => (done(s.authorized), s.destroy()));
      s.on("error", () => done(false));
    });
  expect(await accepted("api.github.com")).toBe(true);
  expect(await accepted("example.com")).toBe(false);
  await srv.stop(true);
});
