import { describe, expect, test } from "bun:test";
import type { AwsCli, DetectedCli } from "../awsCli";
import type { Env } from "../env";
import { fixtureStsRun } from "../sts/fixtureSts";
import { createMemoryVault } from "../vault/memoryVault";
import { createCredentialBroker, type VaultProfileConfig } from "./broker";
import { createPrompts, promptTimeoutMs } from "./prompts";

const KEYS = { accessKeyId: "AKIAFIXTUREFAKE00003", secretAccessKey: "fixture-fake-vault-secret-not-real" };
const SERIAL = "arn:aws:iam::777777777777:mfa/user-00003";
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("prompts", () => {
  test("an MFA code gets 5 minutes, every other question 1", () => {
    expect([promptTimeoutMs("mfa"), promptTimeoutMs("unlock"), promptTimeoutMs("agent")]).toEqual([300_000, 60_000, 300_000]);
  });

  test("concurrent asks for the same thing share one prompt", async () => {
    const changes: boolean[] = [];
    const prompts = createPrompts({ onChange: (a) => changes.push(a) });
    const a = prompts.ask({ kind: "unlock", profile: "x", requestedBy: "cli" });
    const b = prompts.ask({ kind: "unlock", profile: "y", requestedBy: "app" });
    expect(prompts.list()).toHaveLength(1);
    expect(prompts.list()[0]).toMatchObject({ kind: "unlock", profile: "x", requestedBy: "cli" });
    prompts.resolveKind("unlock");
    expect(await a).toEqual({ ok: true });
    expect(await b).toEqual({ ok: true });
    expect(prompts.list()).toEqual([]);
    expect(changes).toEqual([true, false]);
  });

  test("every command of a CLI tool gets its own prompt, and one answer can cover more", async () => {
    const prompts = createPrompts({ onChange: () => {} });
    const ask = (run: string, service: "github" | "depot") =>
      prompts.ask({ kind: "tool", profile: "", requestedBy: "cli", caller: "Claude Code", tool: { run, service, tool: "gh", kind: "run", command: "gh-mk x", folder: "/" } });
    const [a, b, c] = [ask("1", "github"), ask("2", "github"), ask("3", "depot")];
    expect(prompts.list()).toHaveLength(3);
    prompts.resolveWhere((p) => p.tool?.service === "github");
    expect(await Promise.all([a, b])).toEqual([{ ok: true }, { ok: true }]);
    expect(prompts.list().map((p) => p.tool?.run)).toEqual(["3"]);
    prompts.cancel(prompts.list()[0]!.id);
    expect(await c).toMatchObject({ ok: false });
  });

  test("a failed answer keeps the prompt; cancel and timeout settle it", async () => {
    const prompts = createPrompts({ onChange: () => {}, timeoutMs: 30 });
    let tries = 0;
    const asked = prompts.ask({ kind: "mfa", profile: "dev", requestedBy: "cli" }, async (code) => {
      tries++;
      return code === "123456" ? { ok: true } : { ok: false, code: "invalid_code", message: "wrong" };
    });
    const id = prompts.list()[0]!.id;
    expect(await prompts.answer(id, "000000")).toMatchObject({ ok: false, code: "invalid_code" });
    expect(prompts.list()).toHaveLength(1);
    expect(await prompts.answer(id, "123456")).toEqual({ ok: true });
    expect(await asked).toEqual({ ok: true });
    expect(tries).toBe(2);
    expect(await prompts.answer(id, "123456")).toMatchObject({ ok: false, code: "not_found" });

    const c = prompts.ask({ kind: "mfa", profile: "dev", requestedBy: "cli" });
    prompts.cancel(prompts.list()[0]!.id);
    expect(await c).toMatchObject({ ok: false, code: "cancelled" });
    expect(await prompts.ask({ kind: "unlock", profile: "dev", requestedBy: "cli" })).toMatchObject({ ok: false, code: "timeout" });
  });
});

function setup(opts: { vault?: "none" | "locked" | "unlocked"; mfa?: boolean; federation?: "fail" | "hold"; beforeCli?: Promise<void> } = {}) {
  const vault = opts.vault === "none" ? createMemoryVault() : createMemoryVault({ password: "pw-pw-pw-pw", keys: { dev: KEYS } });
  if (opts.vault === "unlocked") void vault.unlock("pw-pw-pw-pw");
  const calls: { args: string[]; env: Env }[] = [];
  /** With `federation: "hold"`, get-federation-token waits until this is called. */
  let releaseFederation = () => {};
  const held = new Promise<void>((r) => (releaseFederation = r));
  const cli: AwsCli = {
    path: "/fake/aws",
    async run(args, o) {
      calls.push({ args, env: o?.env ?? {} });
      if (args[1] === "get-federation-token" && opts.federation === "fail") return { code: 254, stdout: "", stderr: "An error occurred (AccessDenied)" };
      if (args[1] === "get-federation-token" && opts.federation === "hold") await held;
      return fixtureStsRun(args, o?.env ?? {}, Date.now()) ?? { code: 1, stdout: "", stderr: "no" };
    },
  };
  const detected: DetectedCli = { status: { status: "ok", version: "2.31.0", path: cli.path }, cli };
  const prompts = createPrompts({ onChange: () => {} });
  const profiles: Record<string, VaultProfileConfig> = {
    dev: { vault: true, mfaSerial: opts.mfa === false ? undefined : SERIAL, region: "eu-west-1", partition: "aws" },
    plain: { vault: false },
    short: { vault: false, role: { roleArn: "arn:aws:iam::777777777777:role/Admin", sourceProfile: "dev" } },
    long: { vault: false, role: { roleArn: "arn:aws:iam::777777777777:role/Admin", sourceProfile: "dev", durationSeconds: 43200, externalId: "ext-1" } },
    chained: { vault: false, role: { roleArn: "arn:aws:iam::888888888888:role/Sub", sourceProfile: "short", durationSeconds: 43200 } },
    loop: { vault: false, role: { roleArn: "arn:aws:iam::888888888888:role/Loop", sourceProfile: "loop" } },
  };
  const started: string[] = [];
  const broker = createCredentialBroker({
    vault,
    prompts,
    getCli: async () => (await opts.beforeCli, detected),
    profileConfig: async (n) => profiles[n],
    now: Date.now,
    vaultUse: { use: (work) => work() },
    onSession: (p) => started.push(p),
  });
  const waitFor = async (kind: "unlock" | "mfa") => {
    for (let i = 0; i < 50 && !prompts.list().some((p) => p.kind === kind); i++) await tick();
    const p = prompts.list().find((x) => x.kind === kind);
    if (!p) throw new Error(`no ${kind} prompt`);
    return p;
  };
  return { vault, prompts, broker, calls, waitFor, started, releaseFederation };
}

describe("credential broker", () => {
  test("a role the app assumes itself: AssumeRole with the vault keys, MFA of the source, 12 hours, cached", async () => {
    const { broker, prompts, calls, waitFor } = setup({ vault: "unlocked" });
    const pending = broker.sessionCredentials("long", "cli");
    const prompt = await waitFor("mfa");
    expect(prompt).toMatchObject({ profile: "long", mfaSerial: SERIAL });
    expect(await prompts.answer(prompt.id, "999999")).toMatchObject({ code: "invalid_code" });
    expect(await prompts.answer(prompt.id, "123456")).toEqual({ ok: true });
    const r = await pending;
    if (!r.ok) throw new Error(r.message);
    expect(Date.parse(r.credentials.Expiration!) - Date.now()).toBeGreaterThan(11 * 3600_000);

    // The long-term keys go to AssumeRole itself (not chained), only in the env; no GetSessionToken first.
    const assume = calls.filter((c) => c.args[1] === "assume-role");
    expect(assume[1]!.args).toEqual(
      expect.arrayContaining(["--role-arn", "arn:aws:iam::777777777777:role/Admin", "--duration-seconds", "43200", "--external-id", "ext-1", "--serial-number", SERIAL, "--token-code", "123456"]),
    );
    expect(assume[1]!.env).toMatchObject({ AWS_ACCESS_KEY_ID: KEYS.accessKeyId, AWS_SESSION_TOKEN: undefined });
    expect(calls.some((c) => c.args[1] === "get-session-token")).toBe(false);

    expect(await broker.federationCredentials("long")).toEqual(r);
    expect(await broker.sessionCredentials("long", "app")).toEqual(r);
    expect(calls.filter((c) => c.args[1] === "assume-role")).toHaveLength(2);
    expect(broker.sessions()).toEqual([{ profile: "long", expiresAt: r.credentials.Expiration! }]);
    broker.forget("long");
    expect(broker.sessions()).toEqual([]);
  });

  test("a role in the vault for 1 hour: assumed with the source's session, so the day's one MFA code covers it", async () => {
    const { broker, prompts, calls, waitFor } = setup({ vault: "unlocked" });
    const first = broker.sessionCredentials("short", "cli");
    const prompt = await waitFor("mfa");
    expect(prompt).toMatchObject({ profile: "dev", mfaSerial: SERIAL });
    await prompts.answer(prompt.id, "123456");
    const r = await first;
    if (!r.ok) throw new Error(r.message);
    const assume = calls.find((c) => c.args[1] === "assume-role")!;
    expect(assume.args).not.toContain("--serial-number");
    expect(assume.env.AWS_SESSION_TOKEN).toBeTruthy();
    broker.forget("short");
    expect(await broker.sessionCredentials("short", "cli")).toMatchObject({ ok: true });
    expect(prompts.list()).toEqual([]);
  });

  test("a role the app assumes itself on a source without MFA: no prompt", async () => {
    const { broker, prompts } = setup({ vault: "unlocked", mfa: false });
    expect(await broker.sessionCredentials("long", "cli")).toMatchObject({ ok: true, credentials: { AccessKeyId: expect.stringMatching(/^ASIAROLE/) } });
    expect(prompts.list()).toEqual([]);
  });

  test("MFA profile: prompt, wrong code, right code, then cached for the day", async () => {
    const { broker, prompts, calls, waitFor } = setup({ vault: "unlocked" });
    const pending = broker.sessionCredentials("dev", "cli");
    const prompt = await waitFor("mfa");
    expect(prompt).toMatchObject({ profile: "dev", requestedBy: "cli", mfaSerial: SERIAL });
    expect(await prompts.answer(prompt.id, "12345")).toMatchObject({ code: "invalid_code" });
    expect(await prompts.answer(prompt.id, "999999")).toMatchObject({ code: "invalid_code" });
    expect(await prompts.answer(prompt.id, "123456")).toEqual({ ok: true });
    const r = await pending;
    if (!r.ok) throw new Error(r.message);
    expect(r.credentials).toMatchObject({ Version: 1, AccessKeyId: expect.stringMatching(/^ASIA/), SessionToken: expect.any(String) });
    expect(Date.parse(r.credentials.Expiration!) - Date.now()).toBeGreaterThan(11 * 3600_000);

    const sts = calls.filter((c) => c.args[1] === "get-session-token");
    expect(sts).toHaveLength(2);
    expect(sts[1]!.args).toEqual(expect.arrayContaining(["--duration-seconds", "43200", "--serial-number", SERIAL, "--token-code", "123456", "--region", "eu-west-1"]));
    expect(sts[1]!.args.join(" ")).not.toContain(KEYS.secretAccessKey);
    expect(sts[1]!.env).toMatchObject({ AWS_ACCESS_KEY_ID: KEYS.accessKeyId, AWS_SECRET_ACCESS_KEY: KEYS.secretAccessKey, AWS_PROFILE: undefined });

    expect(await broker.sessionCredentials("dev", "cli")).toEqual(r);
    expect(prompts.list()).toEqual([]);
    expect(broker.sessions()).toEqual([{ profile: "dev", expiresAt: r.credentials.Expiration! }]);
    broker.clear();
    expect(broker.sessions()).toEqual([]);
  });

  test("a new session is announced once (the row shows it now); a cached one isn't", async () => {
    const mfa = setup({ vault: "unlocked" });
    const pending = mfa.broker.sessionCredentials("dev", "cli");
    await mfa.prompts.answer((await mfa.waitFor("mfa")).id, "123456");
    await pending;
    await mfa.broker.sessionCredentials("dev", "cli");
    expect(mfa.started).toEqual(["dev"]);
    const plain = setup({ vault: "unlocked", mfa: false });
    await plain.broker.sessionCredentials("dev", "cli");
    await plain.broker.sessionCredentials("dev", "cli");
    expect(plain.started).toEqual(["dev"]);
  });

  test("concurrent requests share one prompt and one STS call", async () => {
    const { broker, prompts, calls, waitFor } = setup({ vault: "unlocked" });
    const a = broker.sessionCredentials("dev", "cli");
    const b = broker.sessionCredentials("dev", "cli");
    await prompts.answer((await waitFor("mfa")).id, "123456");
    expect((await a).ok && (await b).ok).toBe(true);
    expect(calls.filter((c) => c.args[1] === "get-session-token")).toHaveLength(1);
  });

  test("forgetting another profile during the STS call doesn't lose this session", async () => {
    const { broker, prompts, waitFor } = setup({ vault: "unlocked" });
    const pending = broker.sessionCredentials("dev", "cli");
    const answered = prompts.answer((await waitFor("mfa")).id, "123456");
    broker.forget("other");
    await answered;
    expect(await pending).toMatchObject({ ok: true });
    expect(broker.sessions()).toHaveLength(1);
  });

  test("locked while the CLI is looked up: no MFA prompt, nothing cached", async () => {
    let release = () => {};
    const { broker, prompts } = setup({ vault: "unlocked", beforeCli: new Promise<void>((r) => (release = r)) });
    const pending = broker.sessionCredentials("dev", "cli");
    await tick();
    broker.clear();
    release();
    expect(await pending).toMatchObject({ ok: false, code: "cancelled" });
    expect(prompts.list()).toEqual([]);
    expect(broker.sessions()).toEqual([]);
  });

  test("a role on a role the app assumes: chained for 1 hour; a loop of source profiles fails", async () => {
    const { broker, prompts, calls, waitFor } = setup({ vault: "unlocked" });
    const pending = broker.sessionCredentials("chained", "cli");
    await prompts.answer((await waitFor("mfa")).id, "123456");
    expect(await pending).toMatchObject({ ok: true });
    expect(calls.filter((c) => c.args[1] === "assume-role").at(-1)!.args).toEqual(expect.arrayContaining(["--duration-seconds", "3600"]));
    expect(await broker.sessionCredentials("loop", "cli")).toMatchObject({ ok: false, message: expect.stringContaining("loop") });
  });

  test("a locked vault asks to unlock first", async () => {
    const { broker, prompts, vault, waitFor } = setup({ vault: "locked", mfa: false });
    const pending = broker.sessionCredentials("dev", "cli");
    expect(await waitFor("unlock")).toMatchObject({ profile: "dev" });
    await vault.unlock("pw-pw-pw-pw");
    prompts.resolveKind("unlock");
    const r = await pending;
    expect(r).toMatchObject({ ok: true, credentials: { SessionToken: expect.any(String) } });
    expect(r.ok && r.credentials.AccessKeyId).not.toBe(KEYS.accessKeyId);
  });

  test("cancelling the unlock or MFA prompt fails the request", async () => {
    const { broker, prompts, waitFor } = setup({ vault: "locked" });
    const pending = broker.sessionCredentials("dev", "cli");
    prompts.cancel((await waitFor("unlock")).id);
    expect(await pending).toMatchObject({ ok: false, code: "cancelled", message: "Unlock cancelled." });
  });

  test("no vault, not a vault profile, unknown keys", async () => {
    expect(await setup({ vault: "none" }).broker.sessionCredentials("dev", "cli")).toMatchObject({ code: "no_vault" });
    const { broker, vault } = setup({ vault: "unlocked" });
    expect(await broker.sessionCredentials("plain", "cli")).toMatchObject({ code: "not_in_vault" });
    expect(await broker.sessionCredentials("nope", "cli")).toMatchObject({ code: "not_in_vault" });
    await vault.remove("dev");
    expect(await broker.sessionCredentials("dev", "cli")).toMatchObject({ code: "not_in_vault", message: expect.stringContaining("no access keys") });
  });

  test("federation credentials for console sign-in need no MFA and are cached", async () => {
    const { broker, calls } = setup({ vault: "unlocked" });
    const r = await broker.federationCredentials("dev");
    if (!r.ok) throw new Error(r.message);
    expect(r.credentials.SessionToken).toBeTruthy();
    const call = calls.find((c) => c.args[1] === "get-federation-token")!;
    expect(call.args).toEqual(expect.arrayContaining(["--name", "dev", "--policy-arns", "arn=arn:aws:iam::aws:policy/AdministratorAccess"]));
    await broker.federationCredentials("dev");
    expect(calls.filter((c) => c.args[1] === "get-federation-token")).toHaveLength(1);
  });

  describe("console credentials come with the session", () => {
    const federationCalls = (calls: { args: string[] }[]) => calls.filter((c) => c.args[1] === "get-federation-token");

    test("MFA session: the console needs no second unlock", async () => {
      const { broker, prompts, vault, calls, waitFor } = setup({ vault: "locked" });
      const pending = broker.sessionCredentials("dev", "app");
      await waitFor("unlock");
      await vault.unlock("pw-pw-pw-pw");
      prompts.resolveKind("unlock");
      await prompts.answer((await waitFor("mfa")).id, "123456");
      expect((await pending).ok).toBe(true);
      vault.lock(); // lock after each use

      const r = await broker.federationCredentials("dev");
      expect(r).toMatchObject({ ok: true, credentials: { SessionToken: expect.any(String) } });
      expect(prompts.list()).toEqual([]);
      expect(federationCalls(calls)).toHaveLength(1);
      expect(federationCalls(calls)[0]!.args).toEqual(expect.arrayContaining(["--name", "dev", "--policy-arns", "arn=arn:aws:iam::aws:policy/AdministratorAccess"]));
    });

    test("session without MFA: the same", async () => {
      const { broker, prompts, vault, calls, waitFor } = setup({ vault: "locked", mfa: false });
      const pending = broker.sessionCredentials("dev", "cli");
      await waitFor("unlock");
      await vault.unlock("pw-pw-pw-pw");
      prompts.resolveKind("unlock");
      expect((await pending).ok).toBe(true);
      vault.lock();
      expect((await broker.federationCredentials("dev")).ok).toBe(true);
      expect(prompts.list()).toEqual([]);
      expect(federationCalls(calls)).toHaveLength(1);
    });

    test("a cached session doesn't open the keys again", async () => {
      const { broker, prompts, calls, waitFor } = setup({ vault: "unlocked" });
      const first = broker.sessionCredentials("dev", "app");
      await prompts.answer((await waitFor("mfa")).id, "123456");
      await first;
      await broker.federationCredentials("dev");
      await broker.sessionCredentials("dev", "app");
      expect(federationCalls(calls)).toHaveLength(1);
      expect(calls.filter((c) => c.args[1] === "get-session-token")).toHaveLength(1);
    });

    test("a failed GetFederationToken doesn't fail the session; the console asks as before", async () => {
      const { broker, prompts, vault, calls, waitFor } = setup({ vault: "locked", mfa: false, federation: "fail" });
      const pending = broker.sessionCredentials("dev", "cli");
      await waitFor("unlock");
      await vault.unlock("pw-pw-pw-pw");
      prompts.resolveKind("unlock");
      expect((await pending).ok).toBe(true);
      await tick();
      vault.lock();
      const console = broker.federationCredentials("dev");
      expect(await waitFor("unlock")).toMatchObject({ profile: "dev", reason: "Signing in to the console as dev" });
      await vault.unlock("pw-pw-pw-pw");
      prompts.resolveKind("unlock");
      expect(await console).toMatchObject({ ok: false, code: "access_denied" });
      expect(federationCalls(calls)).toHaveLength(2);
    });

    test("a console click while the prefetch runs shares it", async () => {
      const { broker, prompts, calls, waitFor, releaseFederation } = setup({ vault: "unlocked", federation: "hold" });
      const first = broker.sessionCredentials("dev", "app");
      await prompts.answer((await waitFor("mfa")).id, "123456");
      await first;
      const console = broker.federationCredentials("dev");
      releaseFederation();
      expect((await console).ok).toBe(true);
      expect(federationCalls(calls)).toHaveLength(1);
    });

    test("locking while the prefetch runs: nothing is kept", async () => {
      const { broker, prompts, vault, calls, waitFor, releaseFederation } = setup({ vault: "unlocked", mfa: false, federation: "hold" });
      expect((await broker.sessionCredentials("dev", "app")).ok).toBe(true);
      expect(federationCalls(calls)).toHaveLength(1);
      broker.clear();
      vault.lock();
      releaseFederation();
      await tick();
      expect(broker.activeSessions()).toEqual([]);
      const console = broker.federationCredentials("dev");
      expect(await waitFor("unlock")).toMatchObject({ profile: "dev" });
      prompts.cancel(prompts.list()[0]!.id);
      expect(await console).toMatchObject({ ok: false, code: "cancelled" });
    });
  });
});

describe("credential broker: SSO profiles in the vault", () => {
  function ssoSetup(fail?: "sso_login_required") {
    const calls: { args: string[]; env: Env }[] = [];
    const cli: AwsCli = {
      path: "/fake/aws",
      async run(args, o) {
        calls.push({ args, env: o?.env ?? {} });
        return fixtureStsRun(args, o?.env ?? {}, Date.now()) ?? { code: 1, stdout: "", stderr: "no" };
      },
    };
    const asked: string[] = [];
    const expiration = new Date(Date.now() + 3600_000).toISOString();
    const prompts = createPrompts({ onChange: () => {} });
    const broker = createCredentialBroker({
      vault: createMemoryVault(),
      prompts,
      vaultUse: { use: (work) => work() },
      getCli: async () => ({ status: { status: "ok", version: "2.31.0", path: cli.path }, cli }),
      profileConfig: async (n) =>
        ({
          prod: { vault: true, kind: "sso", ssoSession: "acme", accountId: "111111111111", roleName: "Admin", region: "eu-west-1", partition: "aws" },
          deploy: { vault: false, role: { roleArn: "arn:aws:iam::222222222222:role/deploy", sourceProfile: "prod", durationSeconds: 43200 } },
        })[n],
      now: Date.now,
      async ssoCredentials(profile, sso) {
        asked.push(`${profile}:${sso.session}:${sso.accountId}:${sso.roleName}`);
        if (fail) return { ok: false, code: fail, message: "Sign in again." };
        return { ok: true, credentials: { Version: 1, AccessKeyId: "ASIAFIXTUREFAKE00010", SecretAccessKey: "fixture-sso-secret", SessionToken: "fixture-sso-token", Expiration: expiration } };
      },
    });
    return { broker, asked, calls };
  }

  test("GetRoleCredentials once, then from memory; console sign-in uses the same credentials", async () => {
    const { broker, asked, calls } = ssoSetup();
    const r = await broker.sessionCredentials("prod", "cli");
    expect(r).toMatchObject({ ok: true, credentials: { AccessKeyId: "ASIAFIXTUREFAKE00010" } });
    expect(await broker.federationCredentials("prod")).toEqual(r);
    expect(asked).toEqual(["prod:acme:111111111111:Admin"]);
    expect(calls).toEqual([]);
    expect(broker.sessions().map((s) => s.profile)).toEqual(["prod"]);
    broker.forget("prod");
    await broker.sessionCredentials("prod", "cli");
    expect(asked).toHaveLength(2);
  });

  test("a role on it: AssumeRole with the SSO role's credentials, cut to 1 hour (role chaining)", async () => {
    const { broker, calls } = ssoSetup();
    const r = await broker.sessionCredentials("deploy", "cli");
    if (!r.ok) throw new Error(r.message);
    const assume = calls.find((c) => c.args[1] === "assume-role")!;
    expect(assume.args).toContain("3600");
    expect(assume.env.AWS_SESSION_TOKEN).toBe("fixture-sso-token");
  });

  test("a sign-in that ended comes back as sso_login_required", async () => {
    expect(await ssoSetup("sso_login_required").broker.sessionCredentials("prod", "cli")).toMatchObject({ ok: false, code: "sso_login_required" });
  });
});
