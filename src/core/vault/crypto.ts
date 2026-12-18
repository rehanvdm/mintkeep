// Vault file crypto: scrypt(vault password, salt), then HKDF-SHA512 over that and the vault key → the
// 256-bit encryption key → AES-256-GCM over the JSON contents. A copy of the file is useless without the vault key,
// at any password length. No password hash is stored: a wrong password or vault key simply fails GCM authentication.
// The header (version, vault key id, KDF parameters, salt) is authenticated as associated data, so tampering with any
// part of the file is detected. Why: docs/architectural-design-records/0001-vault-password-and-vault-key.md
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, scrypt } from "node:crypto";

export interface KdfParams {
  name: "scrypt";
  /** CPU/memory cost (power of two). Memory use is 128 · N · r bytes. */
  N: number;
  r: number;
  p: number;
}

/** ~128 MB and a few hundred ms per guess: costly on GPUs, fine once per unlock. */
export const DEFAULT_KDF: KdfParams = { name: "scrypt", N: 2 ** 17, r: 8, p: 1 };

export interface VaultFile {
  version: 1;
  /** Not secret. */
  keyId: string;
  kdf: KdfParams;
  /** base64 */
  salt: string;
  /** base64, 12 bytes, fresh for every write */
  nonce: string;
  /** base64: AES-GCM ciphertext followed by the 16-byte tag */
  ciphertext: string;
}

export class VaultFormatError extends Error {}
export class VaultAuthError extends Error {}

const KEY_LENGTH = 32;
const TAG_LENGTH = 16;

/** Refuse parameters a damaged or hostile file could use to make unlocking hang or eat all memory. */
function checkKdf(kdf: unknown): asserts kdf is KdfParams {
  const k = kdf as Partial<KdfParams> | undefined;
  const ok =
    k?.name === "scrypt" &&
    Number.isInteger(k.N) &&
    k.N! >= 2 ** 10 &&
    k.N! <= 2 ** 20 &&
    (k.N! & (k.N! - 1)) === 0 &&
    Number.isInteger(k.r) &&
    k.r! >= 1 &&
    k.r! <= 32 &&
    Number.isInteger(k.p) &&
    k.p! >= 1 &&
    k.p! <= 16;
  if (!ok) throw new VaultFormatError("Unsupported key derivation settings");
}

export interface VaultHeader {
  keyId: string;
  salt: Buffer;
  kdf: KdfParams;
}

/** `vaultKey`: the 32 secret bytes of the vault key. */
export async function deriveKey(password: string, vaultKey: Buffer, { salt, kdf }: Pick<VaultHeader, "salt" | "kdf">): Promise<Buffer> {
  checkKdf(kdf);
  if (vaultKey.length !== KEY_LENGTH) throw new Error("A vault key has 32 bytes");
  const stretched = await new Promise<Buffer>((resolve, reject) =>
    scrypt(password.normalize("NFC"), salt, KEY_LENGTH, { N: kdf.N, r: kdf.r, p: kdf.p, maxmem: 256 * kdf.N * kdf.r }, (err, key) =>
      err ? reject(err) : resolve(key),
    ),
  );
  const ikm = Buffer.concat([stretched, vaultKey]);
  try {
    return Buffer.from(hkdfSync("sha512", ikm, Buffer.alloc(0), "mintkeep vault", KEY_LENGTH));
  } finally {
    stretched.fill(0);
    ikm.fill(0);
  }
}

export const newSalt = () => randomBytes(16);

/** Associated data: everything in the file except the nonce and ciphertext. */
function aad(keyId: string, kdf: KdfParams, salt: string): Buffer {
  return Buffer.from(JSON.stringify({ version: 1, keyId, kdf: { name: kdf.name, N: kdf.N, r: kdf.r, p: kdf.p }, salt }), "utf8");
}

export function sealVault(key: Buffer, { keyId, salt, kdf }: VaultHeader, plaintext: string): VaultFile {
  const nonce = randomBytes(12);
  const saltB64 = salt.toString("base64");
  const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: TAG_LENGTH });
  cipher.setAAD(aad(keyId, kdf, saltB64));
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final(), cipher.getAuthTag()]);
  return { version: 1, keyId, kdf: { ...kdf }, salt: saltB64, nonce: nonce.toString("base64"), ciphertext: body.toString("base64") };
}

/** Throws VaultAuthError for a wrong key or any change to the file. */
export function openVault(key: Buffer, file: VaultFile): string {
  const nonce = Buffer.from(file.nonce, "base64");
  const body = Buffer.from(file.ciphertext, "base64");
  if (nonce.length !== 12 || body.length < TAG_LENGTH) throw new VaultAuthError("Vault data is damaged");
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, nonce, { authTagLength: TAG_LENGTH });
    decipher.setAAD(aad(file.keyId, file.kdf, file.salt));
    decipher.setAuthTag(body.subarray(body.length - TAG_LENGTH));
    return Buffer.concat([decipher.update(body.subarray(0, body.length - TAG_LENGTH)), decipher.final()]).toString("utf8");
  } catch {
    throw new VaultAuthError("Wrong password, wrong vault key or damaged vault");
  }
}

export function parseVaultFile(text: string): VaultFile {
  let f: Partial<VaultFile>;
  try {
    f = JSON.parse(text);
  } catch {
    throw new VaultFormatError("The vault file isn't valid JSON");
  }
  if (f?.version !== 1) throw new VaultFormatError("Unknown vault file version");
  // Vaults from before the vault key have no keyId: MintKeep wasn't released, so they are reset, not converted.
  if (typeof f.keyId !== "string" || !/^[0-9a-f]{8}$/.test(f.keyId)) throw new VaultFormatError("The vault file has no vault key id");
  checkKdf(f.kdf);
  for (const k of ["salt", "nonce", "ciphertext"] as const) {
    if (typeof f[k] !== "string" || !f[k]) throw new VaultFormatError(`The vault file has no ${k}`);
  }
  return f as VaultFile;
}
