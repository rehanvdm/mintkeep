import { describe, expect, test } from "bun:test";
import { createMemoryVault } from "./memoryVault";
import { createVaultUse } from "./use";

const PASSWORD = "correct horse battery";
const tick = () => new Promise((r) => setTimeout(r, 0));

function setup(lockAfter: number | null = 0, handoffMs = 50) {
  const vault = createMemoryVault({ password: PASSWORD, keys: { dev: { accessKeyId: "AKIAFAKE", secretAccessKey: "fake" } } });
  let locks = 0;
  const setting = { lockAfter };
  const use = createVaultUse({ vault, lockAfter: () => setting.lockAfter, onLock: () => locks++, handoffMs });
  return { vault, use, setting, locks: () => locks };
}

describe("lock after each use", () => {
  test("the vault locks when the work that used it ends", async () => {
    const { vault, use, locks } = setup();
    const keys = await use.use(async () => {
      await vault.unlock(PASSWORD);
      return vault.get("dev");
    });
    expect(keys?.accessKeyId).toBe("AKIAFAKE");
    await tick();
    expect(await vault.status()).toBe("locked");
    expect(locks()).toBe(1);
  });

  test("work sharing one unlock all gets the key before it is dropped", async () => {
    const { vault, use } = setup();
    let open!: () => void;
    const unlocked = new Promise<void>((r) => (open = r));
    const reads = ["dev", "dev", "dev"].map((p) =>
      use.use(async () => {
        await unlocked;
        return vault.get(p);
      }),
    );
    await vault.unlock(PASSWORD);
    use.unlocked();
    open();
    expect((await Promise.all(reads)).every((k) => k?.accessKeyId === "AKIAFAKE")).toBe(true);
    await tick();
    expect(await vault.status()).toBe("locked");
  });

  test("an unlock nothing waits on is kept for the next call, then locks after it", async () => {
    const { vault, use } = setup();
    await vault.unlock(PASSWORD);
    use.unlocked();
    expect(await vault.status()).toBe("unlocked");
    await use.use(() => use.vault.get("dev"));
    await tick();
    expect(await vault.status()).toBe("locked");
  });

  test("a dialog's call that failed before reading the keys keeps the unlock for the retry", async () => {
    const { vault, use } = setup();
    await vault.unlock(PASSWORD);
    use.unlocked();
    await use.use(async () => "wrong old password");
    await tick();
    expect(await vault.status()).toBe("unlocked");
    await use.use(() => use.vault.get("dev"));
    await tick();
    expect(await vault.status()).toBe("locked");
  });

  test("an unlock nothing uses locks after the hand-off time", async () => {
    const { vault, use } = setup(0, 10);
    await vault.unlock(PASSWORD);
    use.unlocked();
    await new Promise((r) => setTimeout(r, 30));
    expect(await vault.status()).toBe("locked");
  });

  test("a failed piece of work still releases the key", async () => {
    const { vault, use } = setup();
    await vault.unlock(PASSWORD);
    await expect(use.use(async () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    await tick();
    expect(await vault.status()).toBe("locked");
  });

  test("idle and never modes leave the vault open", async () => {
    for (const lockAfter of [15, null]) {
      const { vault, use } = setup(lockAfter);
      await vault.unlock(PASSWORD);
      use.unlocked();
      await use.use(() => vault.get("dev"));
      await tick();
      expect(await vault.status()).toBe("unlocked");
    }
  });

  test("switching to each use locks an open, idle vault", async () => {
    const { vault, use, setting } = setup(15);
    await vault.unlock(PASSWORD);
    setting.lockAfter = 0;
    use.settingChanged();
    await tick();
    expect(await vault.status()).toBe("locked");
  });
});
