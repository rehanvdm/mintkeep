// The old CloudGlance app's key encryption, for the one-time import. Decrypt only (encrypt exists for test
// fixtures). WebCrypto, so it runs in Bun and in the browser mock alike.
//
// Old scheme (boundaries-private src/main/encryption.ts): key = the master password padded with "=" to 32 bytes;
// base64( iv[16] | HMAC-SHA256(key, ciphertext)[32] | AES-256-CBC(key, iv, plaintext) ).
// Weak by today's standards, which is why the keys move into the new vault.

const KEY_BYTES = 32;

/** The old app refused passwords over 32 characters. */
function legacyKey(password: string): Uint8Array<ArrayBuffer> | undefined {
  const bytes = new TextEncoder().encode(password.padEnd(KEY_BYTES, "="));
  return bytes.length === KEY_BYTES ? bytes : undefined;
}

const fromBase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const toBase64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));

async function keys(raw: Uint8Array<ArrayBuffer>) {
  const subtle = globalThis.crypto.subtle;
  return {
    hmac: await subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]),
    aes: await subtle.importKey("raw", raw, { name: "AES-CBC" }, false, ["encrypt", "decrypt"]),
  };
}

/** undefined = wrong password (HMAC mismatch) or a damaged value. */
export async function decryptLegacy(value: string, password: string): Promise<string | undefined> {
  const raw = legacyKey(password);
  if (!raw) return undefined;
  let data: Uint8Array<ArrayBuffer>;
  try {
    data = fromBase64(value.trim());
  } catch {
    return undefined;
  }
  if (data.length < 16 + 32 + 16) return undefined;
  const iv = data.slice(0, 16);
  const mac = data.slice(16, 48);
  const ciphertext = data.slice(48);
  const k = await keys(raw);
  // Verify first (constant time); a wrong password never reaches the cipher.
  if (!(await globalThis.crypto.subtle.verify("HMAC", k.hmac, mac, ciphertext))) return undefined;
  try {
    return new TextDecoder().decode(await globalThis.crypto.subtle.decrypt({ name: "AES-CBC", iv }, k.aes, ciphertext));
  } catch {
    return undefined;
  }
}

/** Only for building fixtures and tests. */
export async function encryptLegacy(plaintext: string, password: string): Promise<string> {
  const raw = legacyKey(password);
  if (!raw) throw new Error("The old app's passwords were at most 32 characters");
  const k = await keys(raw);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const ciphertext = new Uint8Array(await globalThis.crypto.subtle.encrypt({ name: "AES-CBC", iv }, k.aes, new TextEncoder().encode(plaintext)));
  const mac = new Uint8Array(await globalThis.crypto.subtle.sign("HMAC", k.hmac, ciphertext));
  return toBase64(new Uint8Array([...iv, ...mac, ...ciphertext]));
}
