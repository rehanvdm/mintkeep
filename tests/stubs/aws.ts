// Stub AWS CLI for tests and fixture mode. Never talks to AWS; returns canned JSON per subcommand.
//
// Env knobs:
//   AWS_STUB_LOG       append one JSON line per call ({ argv }) to this file
//   AWS_STUB_VERSION   version to report for `--version` (default 2.31.0; "1.x" mimics CLI v1 on stderr)
//   AWS_STUB_FAIL      if set, every command fails with exit code 1
//   AWS_STUB_LOGIN_MS  how long `sso login` "waits for the browser" (default 0)
// `sso login --sso-session S | --profile P` writes a fake token into MINTKEEP_SSO_CACHE_DIR (same file names
// as the real CLI) and refuses to run without it, so it can never touch the real token cache. A session or
// profile name containing "fail" -> login error (exit 1).
// Profile conventions for `configure export-credentials`:
//   name contains "expired"            -> SSO token expired error (exit 255)
//   profile not in the fixture files   -> "config profile could not be found" (exit 255)
//   profile with static keys in the credentials fixture -> long-term creds (no SessionToken)
//   `credential_process = mintkeep credential-process --profile P [--scoped]` -> really runs it, like the CLI
//      would: the absolute path as written, or a bare `mintkeep` from MINTKEEP_BIN_DIR (the fixture-mode
//      install); `--scoped` is an agent's companion profile
//   role_arn + source_profile          -> gets the source's credentials first (so a vault source really prompts);
//      duration_seconds over 3600 on a source with temporary keys -> the role-chaining ValidationError
//   anything else                      -> temporary creds
// SSO and role profiles cache their temporary credentials in MINTKEEP_CLI_CACHE_DIR, with the real CLI's file
// names, and reuse them while fresh; without that variable nothing is cached.
// `sts …` / `iam …` with keys in the env: see src/core/sts/fixtureSts.ts (shared with the UI mock).
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { parseIni, sectionValues } from "../../src/core/awsConfig/ini.ts";
import { parseVaultCommand, profileSection, sessionSection, vaultProfileOf } from "../../src/core/awsConfig/profiles.ts";
import { cacheFileName } from "../../src/core/sso/tokenCache.ts";
import { cacheExpiry, cliCacheFile } from "../../src/core/sessions/cliCache.ts";
import { fixtureStsRun } from "../../src/core/sts/fixtureSts.ts";

const argv = process.argv.slice(2);
const env = process.env;

if (env.AWS_STUB_LOG) {
  appendFileSync(env.AWS_STUB_LOG, JSON.stringify({ argv }) + "\n");
}

function out(obj: unknown): never {
  process.stdout.write(JSON.stringify(obj, null, 4) + "\n");
  process.exit(0);
}

function fail(code: number, message: string): never {
  process.stderr.write(message + "\n");
  process.exit(code);
}

function flag(name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

function fileHasSection(path: string | undefined, names: string[]): boolean {
  if (!path || !existsSync(path)) return false;
  const text = readFileSync(path, "utf8");
  return names.some((n) => text.split(/\r?\n/).some((l) => l.trim() === `[${n}]`));
}

if (env.AWS_STUB_FAIL) fail(1, "stub: forced failure");

if (argv[0] === "--version") {
  const v = env.AWS_STUB_VERSION ?? "2.31.0";
  const line = `aws-cli/${v} Python/3.13.7 Darwin/25.0.0 exe/arm64`;
  if (v.startsWith("1.")) {
    process.stderr.write(line + " botocore/1.31.0\n");
    process.exit(0);
  }
  process.stdout.write(line + "\n");
  process.exit(0);
}

const cmd = argv.filter((a) => !a.startsWith("--")).slice(0, 2).join(" ");
const profile = flag("--profile") ?? env.AWS_PROFILE ?? "default";

const sts = fixtureStsRun(argv, env, Date.now());
if (sts) {
  process.stdout.write(sts.stdout);
  process.stderr.write(sts.stderr);
  process.exit(sts.code);
}

function configValues(name: string): Record<string, string> | undefined {
  const text = env.AWS_CONFIG_FILE && existsSync(env.AWS_CONFIG_FILE) ? readFileSync(env.AWS_CONFIG_FILE, "utf8") : "";
  const s = parseIni(text).sections.find((x) => x.name === profileSection(name));
  return s ? sectionValues(s) : undefined;
}

/** Run our credential_process like botocore does (no shell); its stderr becomes the CLI's error. */
function runCredentialProcess(command: string): string {
  const parts = command.match(/"[^"]*"|'[^']*'|\S+/g)!.map((p) => p.replace(/^["']|["']$/g, ""));
  const program = isAbsolute(parts[0]!) ? parts[0]! : join(env.MINTKEEP_BIN_DIR ?? "/nonexistent", parts[0]!);
  const r = spawnSync(program, parts.slice(1), { encoding: "utf8", env });
  if (r.status !== 0) fail(255, `\nError when retrieving credentials from custom-process: ${(r.stderr || r.error?.message || "").trim()}`);
  return r.stdout;
}

/** Fail unless the profile's own source of credentials works (for role chains). */
function resolve(name: string, depth = 0): void {
  if (depth > 5) fail(255, "\nInfinite loop in credential configuration detected");
  const c = configValues(name);
  if (c?.role_arn && c.source_profile) {
    resolve(c.source_profile, depth + 1);
    // A source with temporary keys (ours, SSO, another role) makes AssumeRole role chaining: 1 hour at most.
    const src = configValues(c.source_profile);
    if (Number(c.duration_seconds) > 3600 && (src?.credential_process || src?.role_arn || src?.sso_session || src?.sso_start_url)) {
      fail(255, "\naws: [ERROR]: An error occurred (ValidationError) when calling the AssumeRole operation: The requested DurationSeconds exceeds the 1 hour session limit for roles assumed by role chaining.");
    }
    return;
  }
  if (c?.credential_process && vaultProfileOf(c.credential_process)) runCredentialProcess(c.credential_process);
}

if (cmd === "configure export-credentials") {
  if (profile.includes("expired")) {
    fail(
      255,
      `\nError when retrieving token from sso: Token has expired and refresh failed`,
    );
  }
  const inConfig = fileHasSection(env.AWS_CONFIG_FILE, [`profile ${profile}`, profile === "default" ? "default" : ""]);
  const inCreds = fileHasSection(env.AWS_SHARED_CREDENTIALS_FILE, [profile]);
  if (!inConfig && !inCreds) fail(255, `\nThe config profile (${profile}) could not be found`);
  const expiration = new Date(Date.now() + 3600_000).toISOString().replace(/\.\d+Z$/, "+00:00");
  if (inCreds) {
    out({ Version: 1, AccessKeyId: "AKIASTUBFAKE00000001", SecretAccessKey: "stub-fake-secret" });
  }
  const own = configValues(profile);
  if (own?.credential_process && parseVaultCommand(own.credential_process)) out(JSON.parse(runCredentialProcess(own.credential_process)));
  // Like the CLI: cached SSO / role credentials are reused while they have more than 15 minutes left.
  const configText = env.AWS_CONFIG_FILE && existsSync(env.AWS_CONFIG_FILE) ? readFileSync(env.AWS_CONFIG_FILE, "utf8") : "";
  const cacheName = env.MINTKEEP_CLI_CACHE_DIR ? cliCacheFile(parseIni(configText), profile) : undefined;
  const cachePath = cacheName ? join(env.MINTKEEP_CLI_CACHE_DIR!, cacheName) : undefined;
  const cached = cachePath && existsSync(cachePath) ? cacheExpiry(readFileSync(cachePath, "utf8")) : undefined;
  if (cached && Date.parse(cached) - Date.now() > 15 * 60_000) {
    out({ Version: 1, AccessKeyId: "ASIASTUBFAKE00000001", SecretAccessKey: "stub-fake-secret", SessionToken: "stub-fake-session-token", Expiration: cached });
  }
  resolve(profile);
  if (cachePath) {
    mkdirSync(env.MINTKEEP_CLI_CACHE_DIR!, { recursive: true });
    const credentials = { AccessKeyId: "ASIASTUBFAKE00000001", SecretAccessKey: "stub-fake-secret", SessionToken: "stub-fake-session-token", Expiration: expiration };
    writeFileSync(cachePath, JSON.stringify({ ProviderType: own?.role_arn ? "assume-role" : "sso", Credentials: credentials }), { mode: 0o600 });
  }
  out({
    Version: 1,
    AccessKeyId: "ASIASTUBFAKE00000001",
    SecretAccessKey: "stub-fake-secret",
    SessionToken: "stub-fake-session-token",
    Expiration: expiration,
  });
}

if (cmd === "sso login") {
  const cacheDir = env.MINTKEEP_SSO_CACHE_DIR;
  if (!cacheDir) fail(2, "stub: MINTKEEP_SSO_CACHE_DIR must be set");
  const doc = parseIni(env.AWS_CONFIG_FILE && existsSync(env.AWS_CONFIG_FILE) ? readFileSync(env.AWS_CONFIG_FILE, "utf8") : "");
  const values = (name: string) => {
    const s = doc.sections.find((x) => x.name === name);
    return s ? sectionValues(s) : undefined;
  };
  const sessionFlag = flag("--sso-session");
  const profileFlag = flag("--profile");
  let session = sessionFlag;
  let startUrl: string | undefined;
  let region: string | undefined;
  if (profileFlag) {
    const p = values(profileSection(profileFlag));
    if (!p) fail(255, `\nThe config profile (${profileFlag}) could not be found`);
    session = p.sso_session;
    startUrl = p.sso_start_url;
    region = p.sso_region;
  }
  if (session) {
    const s = values(sessionSection(session));
    if (!s) fail(255, `\nThe specified sso-session does not exist: "${session}"`);
    startUrl = s.sso_start_url;
    region = s.sso_region;
  }
  if (!startUrl) fail(255, "\nMissing the following required SSO configuration values: sso_start_url");
  if ((sessionFlag ?? profileFlag ?? "").includes("fail")) fail(1, "\nError: authorization request was denied by the user");
  if (env.AWS_STUB_LOGIN_MS) await Bun.sleep(Number(env.AWS_STUB_LOGIN_MS));
  mkdirSync(cacheDir, { recursive: true });
  const expiresAt = new Date(Date.now() + 8 * 3600_000).toISOString().replace(/\.\d+Z$/, "Z");
  writeFileSync(
    join(cacheDir, cacheFileName(session ? { session } : { startUrl })),
    JSON.stringify({ startUrl, region, accessToken: "stub-fake-sso-token", expiresAt }),
  );
  process.stdout.write(`Attempting to open your default browser.\nSuccessfully logged into Start URL: ${startUrl}\n`);
  process.exit(0);
}

fail(252, `aws: [ERROR]: stub has no canned response for: ${argv.join(" ")}`);
