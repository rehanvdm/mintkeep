// The fixture files are copied into the data dir on every call, so app writes never change the checked-in ones.
import { spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Env } from "../src/core/env";
import { FIXTURE_KEY_STORE, FIXTURE_MACHINE_ID } from "../src/core/fixtureIo";
import { encryptCryptoJs, FIXTURE_APP_SECRETS, leappPassphrase } from "../src/core/imports/readers";
import { parseVaultKey } from "../src/shared/vault";

export const ROOT = resolve(import.meta.dir, "..");
const FIXTURES = join(ROOT, "tests/fixtures");

/** Env vars that could make the AWS CLI or our code pick up real credentials or real files. */
const STRIP = [
  "AWS_PROFILE",
  "AWS_DEFAULT_PROFILE",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_CONFIG_FILE",
  "AWS_SHARED_CREDENTIALS_FILE",
  "MINTKEEP_AWS_BIN",
  "MINTKEEP_BIN_DIR",
  "MINTKEEP_CLI_CACHE_DIR",
  "MINTKEEP_SSO_CACHE_DIR",
  "MINTKEEP_LEGACY_DIR",
  "MINTKEEP_AWS_VAULT_BIN",
  "MINTKEEP_LEAPP_DIR",
];

type FixtureKey =
  | "MINTKEEP_MODE"
  | "AWS_CONFIG_FILE"
  | "AWS_SHARED_CREDENTIALS_FILE"
  | "MINTKEEP_AWS_BIN"
  | "MINTKEEP_AWS_VAULT_BIN"
  | "MINTKEEP_BIN_DIR"
  | "MINTKEEP_CLI_CACHE_DIR"
  | "MINTKEEP_DATA_DIR"
  | "MINTKEEP_LEAPP_DIR"
  | "MINTKEEP_LEGACY_DIR"
  | "MINTKEEP_OPEN_LOG"
  | "MINTKEEP_SSO_CACHE_DIR"
  | "MINTKEEP_SSO_PORTAL_FILE";

/**
 * A stub (`aws`, `aws-vault`), as a program to spawn. It's a Bun script with a shebang, which Windows can't run, and
 * a `.cmd` wrapper can't be spawned without a shell (we never use one), so on Windows it's compiled into a real .exe.
 * shortcut: recompiled only when the .ts is newer, delete tests/fixtures/stub-bin after changing what it imports.
 */
export function stubAws(name: "aws" | "aws-vault" = "aws"): string {
  if (process.platform !== "win32") return join(ROOT, `tests/stubs/${name}`);
  const source = join(ROOT, `tests/stubs/${name}.ts`);
  const dir = join(ROOT, "tests/fixtures/stub-bin");
  const exe = join(dir, `${name}.exe`);
  if (!existsSync(exe) || statSync(exe).mtimeMs < statSync(source).mtimeMs) {
    mkdirSync(dir, { recursive: true });
    // cwd: Bun writes its temp file there, and Windows can't move it to another drive (EXDEV).
    const r = spawnSync(process.execPath, ["build", "--compile", source, "--outfile", exe], { cwd: dir, stdio: "inherit" });
    if (r.status !== 0) throw new Error(`Couldn't compile the stub ${name} for Windows`);
  }
  return exe;
}

export function fixtureEnv(base: Env = process.env, dataDir = join(ROOT, "tests/fixtures/app-data")): Env & Record<FixtureKey, string> {
  const awsDir = join(dataDir, "aws");
  mkdirSync(awsDir, { recursive: true });
  copyFileSync(join(FIXTURES, "aws-config"), join(awsDir, "config"));
  copyFileSync(join(FIXTURES, "aws-credentials"), join(awsDir, "credentials"));
  // MINTKEEP_FIXTURE_NO_VAULT_KEY=1: the stand-in for the OS vault doesn't have the vault key.
  copyFileSync(join(FIXTURES, "vault.json"), join(dataDir, "vault.json"));
  const { vaultKey } = JSON.parse(readFileSync(join(FIXTURES, "vault-contents.json"), "utf8")) as { vaultKey: string };
  writeFileSync(join(dataDir, FIXTURE_KEY_STORE), base.MINTKEEP_FIXTURE_NO_VAULT_KEY === "1" ? "{}\n" : JSON.stringify({ [parseVaultKey(vaultKey)!.id]: vaultKey }) + "\n");
  copyFileSync(join(FIXTURES, "meta.json"), join(dataDir, "meta.json"));
  rmSync(join(dataDir, "cli-cache"), { recursive: true, force: true });
  // Only with MINTKEEP_FIXTURE_LEGACY=1. The old password is "old-fixture-pw".
  const legacyDir = join(dataDir, "old-cloudglance");
  rmSync(legacyDir, { recursive: true, force: true });
  if (base.MINTKEEP_FIXTURE_LEGACY === "1") {
    appendFileSync(join(awsDir, "config"), "\n" + readFileSync(join(FIXTURES, "legacy/aws-config"), "utf8"));
    cpSync(join(FIXTURES, "legacy/cloudglance"), legacyDir, { recursive: true });
  }
  // Only with MINTKEEP_FIXTURE_IMPORTS=1.
  const leappDir = join(dataDir, "leapp");
  rmSync(leappDir, { recursive: true, force: true });
  rmSync(join(dataDir, FIXTURE_APP_SECRETS), { force: true });
  const imports = base.MINTKEEP_FIXTURE_IMPORTS === "1";
  if (imports) {
    appendFileSync(join(awsDir, "config"), readFileSync(join(FIXTURES, "imports/aws-config"), "utf8"));
    copyFileSync(join(FIXTURES, "imports/app-secrets.json"), join(dataDir, FIXTURE_APP_SECRETS));
    mkdirSync(leappDir, { recursive: true });
    const workspace = readFileSync(join(FIXTURES, "imports/leapp-workspace.json"), "utf8");
    writeFileSync(join(leappDir, "Leapp-lock.json"), encryptCryptoJs(workspace, leappPassphrase(FIXTURE_MACHINE_ID)));
  }
  const env: Env = { ...base };
  for (const k of STRIP) delete env[k];
  return {
    ...env,
    MINTKEEP_MODE: "fixture",
    AWS_CONFIG_FILE: join(awsDir, "config"),
    AWS_SHARED_CREDENTIALS_FILE: join(awsDir, "credentials"),
    MINTKEEP_AWS_BIN: stubAws(),
    // A path that doesn't exist when imports are off: the real aws-vault is never run.
    MINTKEEP_AWS_VAULT_BIN: imports ? stubAws("aws-vault") : join(dataDir, "no-aws-vault"),
    MINTKEEP_LEAPP_DIR: leappDir,
    MINTKEEP_BIN_DIR: join(dataDir, "bin"),
    MINTKEEP_CLI_CACHE_DIR: join(dataDir, "cli-cache"),
    MINTKEEP_DATA_DIR: dataDir,
    MINTKEEP_LEGACY_DIR: legacyDir,
    MINTKEEP_OPEN_LOG: join(dataDir, "opened-urls.log"),
    MINTKEEP_SSO_CACHE_DIR: join(dataDir, "sso-cache"),
    MINTKEEP_SSO_PORTAL_FILE: join(FIXTURES, "sso-portal.json"),
  };
}

export function realEnv(base: Env = process.env): Env {
  const env: Env = { ...base, MINTKEEP_MODE: "real" };
  delete env.MINTKEEP_AWS_BIN;
  delete env.MINTKEEP_BIN_DIR;
  delete env.MINTKEEP_SSO_CACHE_DIR;
  delete env.MINTKEEP_CLI_CACHE_DIR;
  delete env.MINTKEEP_LEGACY_DIR;
  delete env.MINTKEEP_AWS_VAULT_BIN;
  delete env.MINTKEEP_LEAPP_DIR;
  return env;
}
