// A certificate authority for one start of the app. Only the VM trusts it, and its key never leaves this process, so it is
// no use to anyone else. Written here because Bun can't make certificates, and openssl would need the key in a file.
import { createPrivateKey, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";

const der = (tag: number, ...parts: Uint8Array[]): Buffer => {
  const body = Buffer.concat(parts);
  const n = body.length;
  const size = n < 0x80 ? [n] : n < 0x100 ? [0x81, n] : [0x82, n >> 8, n & 0xff];
  return Buffer.concat([Buffer.from([tag, ...size]), body]);
};
const seq = (...p: Uint8Array[]) => der(0x30, ...p);
const oid = (hex: string) => der(6, Buffer.from(hex, "hex"));
const octets = (b: Uint8Array) => der(4, b);
const bits = (b: Uint8Array) => der(3, Buffer.from([0]), b);
const time = (ms: number) => der(0x17, Buffer.from(`${new Date(ms).toISOString().replace(/[-:T]/g, "").slice(2, 14)}Z`));
const name = (cn: string) => seq(der(0x31, seq(oid("550403"), der(0x0c, Buffer.from(cn)))));

const ECDSA_SHA256 = seq(oid("2a8648ce3d040302"));
const TRUE = der(1, Buffer.from([0xff]));
const extension = (id: string, value: Uint8Array, critical = false) => seq(oid(id), ...(critical ? [TRUE] : []), octets(value));
const pem = (b: Buffer) => `-----BEGIN CERTIFICATE-----\n${b.toString("base64").replace(/.{64}/g, "$&\n").trimEnd()}\n-----END CERTIFICATE-----\n`;

const DAY = 24 * 3600_000;
/** The app can run for months, and the VM can ask it at any time. */
const LIFETIME = 3650 * DAY;

function certificate(o: { subject: string; issuer: string; publicKey: KeyObject; signer: KeyObject; now: number; extensions: Uint8Array[] }): string {
  const serial = randomBytes(16);
  serial[0] = (serial[0]! & 0x7f) | 0x40;
  const body = seq(
    der(0xa0, der(2, Buffer.from([2]))),
    der(2, serial),
    ECDSA_SHA256,
    name(o.issuer),
    // The clock of the VM can be a little behind.
    seq(time(o.now - DAY), time(o.now + LIFETIME)),
    name(o.subject),
    o.publicKey.export({ type: "spki", format: "der" }),
    der(0xa3, seq(...o.extensions)),
  );
  return pem(seq(body, ECDSA_SHA256, bits(sign("sha256", body, o.signer))));
}

export interface ProxyCerts {
  ca: string;
  key: string;
  cert: string;
}

export function makeCerts(hosts: string[], now = Date.now()): ProxyCerts {
  const pair = () => generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const [ca, leaf] = [pair(), pair()];
  const names = seq(...hosts.map((h) => der(0x82, Buffer.from(h))));
  return {
    ca: certificate({
      subject: "MintKeep VM",
      issuer: "MintKeep VM",
      publicKey: ca.publicKey,
      signer: ca.privateKey,
      now,
      extensions: [extension("551d13", seq(TRUE), true), extension("551d0f", der(3, Buffer.from([1, 0x06])), true)],
    }),
    cert: certificate({
      subject: "MintKeep proxy",
      issuer: "MintKeep VM",
      publicKey: leaf.publicKey,
      signer: ca.privateKey,
      now,
      extensions: [extension("551d13", seq(), true), extension("551d11", names), extension("551d25", seq(oid("2b06010505070301")))],
    }),
    key: createPrivateKey({ key: leaf.privateKey.export({ type: "pkcs8", format: "der" }), format: "der", type: "pkcs8" }).export({ type: "pkcs8", format: "pem" }) as string,
  };
}
