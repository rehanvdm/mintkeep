// Fixture mode and tests never touch the real tools. Keys are returned to the import only, never logged.
import { execFile } from "node:child_process";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { AppMode, ImportSource } from "../../shared/types";
import { createAwsCli, isExecutableFile, pathDirs } from "../awsCli";
import type { Env } from "../env";
import { FIXTURE_MACHINE_ID } from "../fixtureIo";
import { parseLeappWorkspace, planAwsVault, planLeapp, usesAwsVault } from "./plans";
import type { SourceReader } from "./actions";
import { grantedReader, keysFrom, leappKey, parseJson, type AppSecrets } from "./sources";

/** On macOS, reading another app's item shows the system's Allow prompt. */
export const createOsAppSecrets = (): AppSecrets => ({ get: (service, name) => Bun.secrets.get({ service, name }) });

/** `{ service: { name: value } }`. Fake keys only. */
export const FIXTURE_APP_SECRETS = "fixture-app-secrets.json";

export function createFileAppSecrets(path: string): AppSecrets {
  return {
    async get(service, name) {
      const all = JSON.parse(await readFile(path, "utf8").catch(() => "{}")) as Record<string, Record<string, string>>;
      return all[service]?.[name] ?? null;
    },
  };
}

/** OpenSSL's EVP_BytesToKey with MD5, one round: what crypto-js does with a passphrase. */
function evpKey(passphrase: string, salt: Buffer) {
  const pass = Buffer.from(passphrase, "utf8");
  let out = Buffer.alloc(0);
  let prev = Buffer.alloc(0);
  while (out.length < 48) {
    prev = createHash("md5").update(Buffer.concat([prev, pass, salt])).digest();
    out = Buffer.concat([out, prev]);
  }
  return { key: out.subarray(0, 32), iv: out.subarray(32, 48) };
}

/** base64 of "Salted__", an 8-byte salt and AES-256-CBC. undefined = wrong key. */
export function decryptCryptoJs(text: string, passphrase: string): string | undefined {
  try {
    const raw = Buffer.from(text.trim(), "base64");
    if (raw.subarray(0, 8).toString("latin1") !== "Salted__") return undefined;
    const { key, iv } = evpKey(passphrase, raw.subarray(8, 16));
    const d = createDecipheriv("aes-256-cbc", key, iv);
    return Buffer.concat([d.update(raw.subarray(16)), d.final()]).toString("utf8");
  } catch {
    return undefined;
  }
}

/** For fixtures and tests. */
export function encryptCryptoJs(text: string, passphrase: string): string {
  const salt = randomBytes(8);
  const { key, iv } = evpKey(passphrase, salt);
  const c = createCipheriv("aes-256-cbc", key, iv);
  return Buffer.concat([Buffer.from("Salted__", "latin1"), salt, c.update(text, "utf8"), c.final()]).toString("base64");
}

/** Leapp's key for its workspace file: node-machine-id's `machineIdSync()`, the SHA-256 of the OS machine ID. */
export const leappPassphrase = (machineId: string) => createHash("sha256").update(machineId).digest("hex");

const run = (cmd: string, args: string[]) =>
  new Promise<string>((resolve) => execFile(cmd, args, { timeout: 10_000, windowsHide: true }, (err, stdout) => resolve(err ? "" : String(stdout))));

/** The OS machine ID as node-machine-id reads it: lower case, no spaces. */
export async function osMachineId(platform: NodeJS.Platform): Promise<string | undefined> {
  const clean = (s: string | undefined) => s?.replace(/[\s="]+/g, "").toLowerCase() || undefined;
  if (platform === "darwin") return clean((await run("ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"])).split("IOPlatformUUID")[1]?.split("\n")[0]);
  if (platform === "win32") return clean((await run("REG.exe", ["QUERY", "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid"])).split("REG_SZ")[1]);
  for (const f of ["/var/lib/dbus/machine-id", "/etc/machine-id"]) {
    const id = clean(await readFile(f, "utf8").catch(() => undefined));
    if (id) return id;
  }
  return clean(await run("hostname", []));
}

/** GUI apps on macOS start with a short PATH. */
export function findAwsVault(env: Env, platform: NodeJS.Platform, home: string): string | undefined {
  if (env.MINTKEEP_AWS_VAULT_BIN !== undefined) return isExecutableFile(env.MINTKEEP_AWS_VAULT_BIN) ? env.MINTKEEP_AWS_VAULT_BIN : undefined;
  const win = platform === "win32";
  const dirs = pathDirs(env, platform);
  if (!win) dirs.push("/opt/homebrew/bin", "/usr/local/bin", join(home, ".local", "bin"), join(home, "bin"));
  return dirs.map((dir) => join(dir, win ? "aws-vault.exe" : "aws-vault")).find(isExecutableFile);
}

const firstLine = (s: string) => s.trim().split("\n")[0]?.slice(0, 200) || "no output";

/** aws-vault's own commands: it unlocks its keychain itself. AWS_VAULT is removed: export refuses to run inside a subshell. */
export function awsVaultReader(path: string | undefined, env: Env): SourceReader {
  const { AWS_VAULT: _, ...clean } = env;
  const cli = path ? createAwsCli(path, clean) : undefined;
  return {
    found: async (t) => Boolean(cli) || usesAwsVault(t.configText),
    async plan(t, only) {
      if (!cli) return { problem: "MintKeep can't find aws-vault on this computer." };
      // Two minutes: macOS may ask for the aws-vault keychain password first.
      const r = await cli.run(["list", "--credentials"], { timeoutMs: 120_000 });
      if (r.code !== 0) return { problem: `aws-vault couldn't list its keys (${firstLine(r.stderr)}). If its keychain is locked, run aws-vault list in a terminal, then try again.` };
      return planAwsVault(t, r.stdout.split("\n").map((l) => l.trim()).filter(Boolean), only);
    },
    async key(profile) {
      if (!cli) return { problem: "aws-vault is missing" };
      const r = await cli.run(["export", "--no-session", "--format=json", profile], { timeoutMs: 120_000 });
      if (r.code !== 0) return { problem: `aws-vault: ${firstLine(r.stderr)}` };
      const v = parseJson(r.stdout);
      return v ? keysFrom(v.AccessKeyId, v.SecretAccessKey, v.SessionToken) : { problem: "aws-vault gave no keys" };
    },
  };
}

export const leappFile = (env: Env, home: string) => join(env.MINTKEEP_LEAPP_DIR ?? join(home, ".Leapp"), "Leapp-lock.json");

export function leappReader(file: string, machineId: () => Promise<string | undefined>, secrets: AppSecrets): SourceReader {
  return {
    found: () => access(file).then(() => true, () => false),
    async plan(t, only) {
      const text = await readFile(file, "utf8").catch(() => undefined);
      if (text === undefined) return { problem: "MintKeep can't find Leapp's workspace file." };
      const id = await machineId();
      const json = id ? decryptCryptoJs(text, leappPassphrase(id)) : undefined;
      const w = json === undefined ? undefined : parseLeappWorkspace(json);
      if (!w) return { problem: "MintKeep couldn't read Leapp's workspace file. Leapp may use a newer format." };
      return planLeapp(t, w, [], only);
    },
    key: (sessionId) => leappKey(secrets, sessionId),
  };
}

export function createImportReaders({ mode, env, platform, home, dataDir }: { mode: AppMode; env: Env; platform: NodeJS.Platform; home: string; dataDir: string }): Record<ImportSource, SourceReader> {
  const fixture = mode === "fixture";
  const appSecrets = fixture ? createFileAppSecrets(join(dataDir, FIXTURE_APP_SECRETS)) : createOsAppSecrets();
  // Kept once read: Leapp's rows read its file on every state load. A failed read is tried again.
  let machineId: string | undefined;
  return {
    "aws-vault": awsVaultReader(findAwsVault(env, platform, home), env),
    granted: grantedReader(appSecrets),
    leapp: leappReader(leappFile(env, home), async () => (fixture ? FIXTURE_MACHINE_ID : (machineId ??= await osMachineId(platform))), appSecrets),
  };
}
