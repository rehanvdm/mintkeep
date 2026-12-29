// The fixture files are copied into the data dir on every call, so app writes never change the checked-in ones.
import { spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Env } from "../src/core/env";
import { FIXTURE_KEY_STORE, FIXTURE_MACHINE_ID } from "../src/core/fixtureIo";
import { FIXTURE_TOKENS } from "../src/core/tools/fixtureServices";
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
  "MINTKEEP_TOOLS_HOME",
  "MINTKEEP_TOOLS_PATH",
  "MINTKEEP_SANDBOX_DIR",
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
  | "MINTKEEP_SANDBOX_DIR"
  | "MINTKEEP_SSO_CACHE_DIR"
  | "MINTKEEP_SSO_PORTAL_FILE"
  | "MINTKEEP_TOOLS_HOME"
  | "MINTKEEP_TOOLS_PATH";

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

/** The files of the VM for the CLI tools: `bun run sandbox:build` makes them. */
export const SANDBOX_DIST = join(ROOT, ".sandbox/dist");

/** The home folder of the CLIs "on this computer", with made-up logins. The tokens of gh are in the OS vault, so not in the file. */
function toolsHome(dir: string): string {
  const files = {
    ".config/gh/hosts.yml": "github.com:\n    git_protocol: https\n    users:\n        octocat:\n    user: octocat\n",
    ".doppler/.doppler.yaml": `scoped:\n    /:\n        token: ${FIXTURE_TOKENS.doppler}\n`,
    "Library/Application Support/depot/depot.yaml": `api_token: ${FIXTURE_TOKENS.depot}\n`,
  };
  rmSync(dir, { recursive: true, force: true });
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

/** The vault is new at every start, so the logins that the settings file shows are gone. */
function forgetToolLogins(dataDir: string) {
  rmSync(join(dataDir, "tool-homes"), { recursive: true, force: true });
  const path = join(dataDir, "settings.json");
  if (existsSync(path)) writeFileSync(path, JSON.stringify({ ...(JSON.parse(readFileSync(path, "utf8")) as object), toolLogins: {} }));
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
  forgetToolLogins(dataDir);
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
    MINTKEEP_SANDBOX_DIR: SANDBOX_DIST,
    MINTKEEP_TOOLS_HOME: toolsHome(join(dataDir, "tools-home")),
    MINTKEEP_TOOLS_PATH: join(ROOT, "tests/stubs/cli"),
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
  delete env.MINTKEEP_TOOLS_HOME;
  delete env.MINTKEEP_TOOLS_PATH;
  // The files that you built, so a version that is not published yet can run. MintKeep checks them the same way.
  if (existsSync(SANDBOX_DIST)) env.MINTKEEP_SANDBOX_DIR = SANDBOX_DIST;
  return env;
}
