import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { DetectedCli } from "./awsCli";
import { createProfileActions, type AwsFileStore } from "./profileActions";
import { createCredentialBroker } from "./sessions/broker";
import { createPrompts } from "./sessions/prompts";
import { createMemoryVault } from "./vault/memoryVault";

const F = join(import.meta.dir, "../../tests/fixtures");
const TEXTS = { configText: readFileSync(join(F, "aws-config"), "utf8"), credentialsText: readFileSync(join(F, "aws-credentials"), "utf8") };
const KEYS = { accessKeyId: "AKIAFIXTUREFAKE00005", secretAccessKey: "fixture-fake-secret-value-0005" };
const PASSWORD = "1234";

function setup({ writeFails = false } = {}) {
  const files = { ...TEXTS };
  const store: AwsFileStore = {
    read: async () => ({ ...files }),
    async write(_before, after) {
      if (writeFails) return { ok: false, code: "write_failed", message: "disk full" };
      files.configText = after.config;
      files.credentialsText = after.credentials;
      return undefined;
    },
  };
  const vault = createMemoryVault({ password: PASSWORD, keys: {} });
  const prompts = createPrompts({ onChange: () => undefined, timeoutMs: 1000 });
  const getCli = async (): Promise<DetectedCli> => ({ status: { status: "missing" } });
  const broker = createCredentialBroker({ vault, prompts, getCli, profileConfig: async () => undefined, now: Date.now, vaultUse: { use: (work) => work() } });
  const events: string[] = [];
  const actions = createProfileActions({
    files: store,
    vault,
    prompts,
    broker,
    getCli,
    vaultUse: { use: (work) => work(), unlocked: () => undefined, settle: () => undefined },
    ensureCliTool: async () => ({ ok: true, path: "/home/u/.local/bin/mintkeep" }),
    touch: () => events.push("touch"),
    notify: () => events.push("notify"),
    stopSession: async (p) => (events.push(`stop:${p.name}`), true),
    afterRename: async (from, to) => void events.push(`renamed:${from}>${to}`),
  });
  return { actions, vault, prompts, files, events };
}

describe("createProfileActions", () => {
  test("saveAccessKeys: locked first, then vault + config", async () => {
    const { actions, vault, files } = setup();
    expect(await actions.saveAccessKeys({ name: "ops", region: "eu-west-1", ...KEYS })).toMatchObject({ code: "locked" });
    await actions.unlockVault({ password: PASSWORD });
    expect(await actions.saveAccessKeys({ name: "ops", region: "eu-west-1", ...KEYS })).toEqual({ ok: true, name: "ops" });
    expect(await vault.get("ops")).toEqual(KEYS);
    expect(files.configText).toContain("[profile ops]\ncredential_process = /home/u/.local/bin/mintkeep credential-process --profile ops\n");
    expect(files.credentialsText).toBe(TEXTS.credentialsText);
    expect(await actions.saveAccessKeys({ name: "bad", region: "eu-west-1", ...KEYS, mfaSerial: "jane" })).toMatchObject({ code: "invalid" });
  });

  test("a failed file write takes the keys out of the vault again", async () => {
    const { actions, vault } = setup({ writeFails: true });
    await actions.unlockVault({ password: PASSWORD });
    expect(await actions.saveAccessKeys({ name: "ops", region: "eu-west-1", ...KEYS })).toMatchObject({ code: "write_failed" });
    expect(await vault.get("ops")).toBeUndefined();
    expect(await actions.importAccessKeys({ profile: "personal" })).toMatchObject({ code: "write_failed" });
    expect(await vault.get("personal")).toBeUndefined();
  });

  test("unlocking answers waiting unlock prompts; locking cancels MFA prompts and notifies", async () => {
    const { actions, vault, prompts, events } = setup();
    const waiting = prompts.ask({ kind: "unlock", profile: "dev-user", requestedBy: "cli" });
    expect(await actions.unlockVault({ password: "wrong-password" })).toMatchObject({ code: "wrong_password" });
    expect(prompts.list()).toHaveLength(1);
    expect(await actions.unlockVault({ password: PASSWORD })).toEqual({ ok: true });
    expect(await waiting).toEqual({ ok: true });
    const mfa = prompts.ask({ kind: "mfa", profile: "dev-user", requestedBy: "cli" });
    await actions.lockVault();
    expect(await mfa).toMatchObject({ ok: false, code: "cancelled" });
    expect(await vault.status()).toBe("locked");
    expect(events).toEqual(["touch", "notify"]);
  });

  test("updateProfile: new credential settings stop the live session, a new region doesn't", async () => {
    const { actions, files, events } = setup();
    expect(await actions.updateProfile({ profile: "ci-deployer", set: { region: "eu-west-2" } })).toEqual({ ok: true, name: "ci-deployer", stoppedSession: false });
    expect(events).toEqual([]);
    expect(await actions.updateProfile({ profile: "ci-deployer", set: { role_arn: "arn:aws:iam::222222222222:role/Deployer" } })).toEqual({
      ok: true,
      name: "ci-deployer",
      stoppedSession: true,
    });
    expect(events).toEqual(["stop:ci-deployer"]);
    expect(files.configText).toContain("role_arn = arn:aws:iam::222222222222:role/Deployer\n");
    expect(await actions.profileSettings({ profile: "ci-deployer" })).toMatchObject({ ok: true, lines: expect.arrayContaining([{ file: "config", section: "profile ci-deployer", key: "region", value: "eu-west-2" }]) });
    expect(await actions.profileSettings({ profile: "nope" })).toMatchObject({ code: "not_found" });
  });

  test("duplicateProfile: a vault IAM user's keys are copied under the new name after unlocking; the source keeps its own", async () => {
    const { actions, vault, prompts, files } = setup();
    await actions.unlockVault({ password: PASSWORD });
    await vault.set("dev-user", KEYS);
    vault.lock();
    const pending = actions.duplicateProfile({ from: "dev-user", name: "dev-user-2", set: { region: "us-east-2" } });
    await Bun.sleep(5);
    expect(prompts.list()).toMatchObject([{ kind: "unlock", reason: "Duplicating dev-user" }]);
    await actions.unlockVault({ password: PASSWORD });
    expect(await pending).toEqual({ ok: true, name: "dev-user-2" });
    expect(await vault.get("dev-user-2")).toEqual(KEYS);
    expect(await vault.get("dev-user")).toEqual(KEYS);
    expect(files.configText).toContain("[profile dev-user-2]\ncredential_process = mintkeep credential-process --profile dev-user-2\n");
    expect(files.configText).toContain("[profile dev-user]\ncredential_process = mintkeep credential-process --profile dev-user\n");
  });

  test("duplicateProfile: a failed file write takes the copied keys out again", async () => {
    const { actions, vault } = setup({ writeFails: true });
    await actions.unlockVault({ password: PASSWORD });
    await vault.set("dev-user", KEYS);
    expect(await actions.duplicateProfile({ from: "dev-user", name: "dev-user-2", set: {} })).toMatchObject({ code: "write_failed" });
    expect(await vault.get("dev-user-2")).toBeUndefined();
  });

  test("updateProfile renames a vault profile: asks to unlock, the keys move, metadata follows", async () => {
    const { actions, vault, prompts, events } = setup();
    await actions.unlockVault({ password: PASSWORD });
    await vault.set("dev-user", KEYS);
    vault.lock();
    const pending = actions.updateProfile({ profile: "dev-user", name: "jane", set: { region: "eu-west-2" } });
    await Bun.sleep(5);
    expect(prompts.list()).toMatchObject([{ kind: "unlock", reason: "Renaming dev-user" }]);
    await actions.unlockVault({ password: PASSWORD });
    expect(await pending).toEqual({ ok: true, name: "jane", stoppedSession: false });
    expect(await vault.get("jane")).toEqual(KEYS);
    expect(await vault.get("dev-user")).toBeUndefined();
    expect(events).toContain("renamed:dev-user>jane");
    expect(await actions.renameProfile({ from: "jane", to: "jane" })).toMatchObject({ code: "invalid" });
  });

  test("rename: a vault that can't be read fails, so the keys never stay under the old name", async () => {
    const { actions, vault, files, events } = setup();
    await actions.unlockVault({ password: PASSWORD });
    await vault.set("dev-user", KEYS);
    vault.get = async () => {
      throw new Error("The vault file changed or is damaged.");
    };
    expect(await actions.renameProfile({ from: "dev-user", to: "jane" })).toMatchObject({ ok: false, code: "write_failed" });
    expect(files.configText).toBe(TEXTS.configText);
    expect(events).not.toContain("renamed:dev-user>jane");
  });
});
