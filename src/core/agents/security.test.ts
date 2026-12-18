import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_SECURITY } from "../../shared/agentSecurity";
import { createPrompts } from "../sessions/prompts";
import { createFileVault } from "../vault/fileVault";
import type { KdfParams } from "../vault/crypto";
import { createMemoryKeyStore } from "../vault/keyStore";
import { createVaultUse } from "../vault/use";
import { createSecurity, exportRefusal, unlockAndSet, type Security } from "./security";

const KDF: KdfParams = { name: "scrypt", N: 2 ** 10, r: 8, p: 1 };
const VKEY = `mintkeep_00000001_${"1f".repeat(32)}`;
const PW = "correct horse battery";

async function setup(o: { create?: boolean } = {}) {
  const path = join(await mkdtemp(join(tmpdir(), "mk-sec-")), "vault.json");
  const file = createFileVault({ path, keyStore: createMemoryKeyStore(), kdf: KDF });
  if (o.create !== false) await file.create(PW, VKEY);
  file.lock();
  const prompts = createPrompts({ onChange: () => undefined, timeoutMs: 2000 });
  const start = () => {
    const vaultUse = createVaultUse({ vault: file, lockAfter: () => security.now().settings.autoLockMinutes, onUnlock: () => security.opened() });
    const security: Security = createSecurity({ vault: vaultUse.vault, prompts, use: (work) => vaultUse.use(work), now: () => Date.parse("2026-12-09T10:00:00Z"), onChange: () => undefined });
    const unlock = async () => {
      const r = await vaultUse.vault.unlock(PW);
      if (r.ok) {
        vaultUse.unlocked();
        prompts.resolveKind("unlock");
      }
      return r;
    };
    return { vaultUse, security, unlock };
  };
  const app = start();
  const lockEachUse = async () => {
    await app.unlock();
    expect(await app.security.change({ kind: "settings", set: { autoLockMinutes: 0 } })).toEqual({ ok: true });
    await Bun.sleep(1);
    expect(await file.status()).toBe("locked");
  };
  return { path, file, prompts, start, lockEachUse, ...app };
}

const deny = { kind: "rule", target: { scope: "profile", name: "dev" }, rule: "deny" } as const;
const allow = { kind: "rule", target: { scope: "profile", name: "dev" }, rule: "allow" } as const;

describe("createSecurity", () => {
  test("unlocked: a change asks nothing, also for more access; it's in the encrypted file", async () => {
    const h = await setup();
    await h.unlock();
    expect(await h.security.change(allow)).toEqual({ ok: true });
    expect((await h.security.get())?.profiles).toEqual({ dev: "allow" });
    await h.unlock();
    expect(await h.file.getAgents()).toMatchObject({ profiles: { dev: "allow" } });
    const text = await readFile(h.path, "utf8");
    expect(text).not.toContain("allow");
    expect(text).not.toContain("profiles");
  });

  test("locked: a change asks to unlock, saves, and the vault locks again; cancelling changes nothing", async () => {
    const h = await setup();
    await h.lockEachUse();
    const saving = h.security.change(deny);
    await Bun.sleep(5);
    expect(h.prompts.list()).toMatchObject([{ kind: "unlock", requestedBy: "app", reason: "Changing this setting" }]);
    await h.unlock();
    expect(await saving).toEqual({ ok: true });
    await Bun.sleep(1);
    expect(await h.file.status()).toBe("locked");
    expect((await h.security.get())?.profiles).toEqual({ dev: "deny" });

    const again = h.security.change(allow);
    await Bun.sleep(5);
    h.prompts.cancelKind("unlock");
    expect(await again).toMatchObject({ ok: false, code: "cancelled" });
    expect((await h.security.get())?.profiles).toEqual({ dev: "deny" });
  });

  test("no vault: the strict defaults, and nothing can change", async () => {
    const h = await setup({ create: false });
    expect(await h.security.get()).toEqual(DEFAULT_SECURITY);
    expect(await h.security.change({ kind: "scopedOnly", on: false })).toMatchObject({ ok: false, code: "no_vault" });
    expect(h.prompts.list()).toEqual([]);
  });

  test("a fresh app: defaults until the first unlock, then what the vault has", async () => {
    const h = await setup();
    await h.unlock();
    expect(await h.security.change({ kind: "settings", set: { guardHook: false, autoLockMinutes: 0, awsCli: "/opt/aws" } })).toEqual({ ok: true });
    h.file.lock();
    const again = h.start();
    expect(await again.security.get()).toBeUndefined();
    expect(again.security.now()).toEqual(DEFAULT_SECURITY);
    await again.unlock();
    expect(again.security.now().settings).toMatchObject({ guardHook: false, autoLockMinutes: 0, awsCli: "/opt/aws" });
    // "After each use" was known in time: the default (12 hours) would keep it open here.
    await again.vaultUse.use(() => again.vaultUse.vault.get("dev"));
    await Bun.sleep(1);
    expect(await h.file.status()).toBe("locked");
  });

  test("the unlock dialog's lock setting is saved before the vault locks again", async () => {
    const h = await setup();
    await h.lockEachUse();
    const r = await unlockAndSet(
      (work) => h.vaultUse.use(work),
      h.unlock,
      ({ minutes }) => h.security.change({ kind: "settings", set: { autoLockMinutes: minutes } }),
      60,
    );
    expect(r).toEqual({ ok: true });
    await Bun.sleep(1);
    expect(await h.file.status()).toBe("unlocked");
    expect((await h.file.getAgents())?.settings.autoLockMinutes).toBe(60);
  });

  test("ensure: unknown while locked; unattended fails at once, else the unlock prompt shows", async () => {
    const h = await setup();
    expect(await h.security.ensure({ wait: false, profile: "dev" })).toMatchObject({ ok: false, code: "unlock_needed" });
    const waiting = h.security.ensure({ wait: true, profile: "dev" });
    await Bun.sleep(5);
    expect(h.prompts.list()).toMatchObject([{ kind: "unlock", profile: "dev" }]);
    await h.unlock();
    expect(await waiting).toMatchObject({ ok: true, security: DEFAULT_SECURITY });
  });

  test("a rename while locked is kept and written at the next unlock", async () => {
    const h = await setup();
    await h.unlock();
    await h.security.change(deny);
    await h.unlock();
    await h.security.change({ kind: "export", profile: "dev", name: "dev-tmp" });
    h.file.lock();
    await h.security.profileRenamed("dev", "b");
    expect(await h.security.get()).toMatchObject({ profiles: { b: "deny" }, exports: { b: "dev-tmp" } });
    await h.unlock();
    expect(await h.file.getAgents()).toMatchObject({ profiles: { b: "deny" }, exports: { b: "dev-tmp" } });
  });

  test("a vault password change keeps the settings", async () => {
    const h = await setup();
    await h.unlock();
    await h.security.change(deny);
    expect(await h.file.changePassword(PW, "another good password")).toEqual({ ok: true });
    expect(await h.file.getAgents()).toMatchObject({ profiles: { dev: "deny" } });
  });

  test("an export name only counts when the vault has it", async () => {
    const h = await setup();
    await h.unlock();
    await h.security.change({ kind: "export", profile: "dev", name: "dev-tmp" });
    expect(await exportRefusal(h.security, "dev", "dev-tmp")).toBeUndefined();
    expect(await exportRefusal(h.security, "dev", "other")).toContain("Edit profile");
    expect(await exportRefusal(h.security, "prod", "dev-tmp")).toContain("Edit profile");
    h.file.lock();
    const refused = exportRefusal(h.start().security, "dev", "dev-tmp");
    await Bun.sleep(5);
    h.prompts.cancelKind("unlock");
    expect(await refused).toContain("vault is locked");
  });
});
