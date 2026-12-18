// The planners plus the vault, in an order that never leaves a profile pointing at missing keys. Browser-safe: the
// backend passes real files, the UI mock in-memory ones.
import type { DetectedCli } from "./awsCli";
import { checkAccessKeys } from "./sts";
import { parseProfiles } from "./awsConfig/profiles";
import type { CredentialBroker } from "./sessions/broker";
import type { Prompts } from "./sessions/prompts";
import { hasVaultKeys } from "../shared/vault";
import { planAddAccessKeys } from "./vault/configEdits";
import type { Vault, VaultSecret } from "./vault/types";
import { ensureUnlocked as openVault, type VaultUse } from "./vault/use";
import { planDuplicateProfile, planDeleteProfile, planImportKeys, planKeysToVault, planUpdateProfile, profileSettingLines, type AwsTexts } from "./profileEdits";
import { decryptLegacyEntries, legacyEntries } from "./legacy";
import type {
  ConfigErrorCode,
  DuplicateProfileRequest,
  DuplicateProfileResult,
  DeleteProfileResult,
  FailureOf,
  ImportAccessKeysRequest,
  ImportAccessKeysResult,
  ProfileEditErrorCode,
  ProfileSettingsResult,
  ProfileSummary,
  RenameProfileResult,
  SaveAccessKeysRequest,
  SaveAccessKeysResult,
  ShowAccessKeysResult,
  ReplaceAccessKeysRequest,
  ReplaceAccessKeysResult,
  UpdateProfileRequest,
  UpdateProfileResult,
  VaultResult,
} from "../shared/types";

/** `write` puts the config first and restores it if the credentials file then fails. */
export interface AwsFileStore {
  read(): Promise<AwsTexts>;
  write(before: AwsTexts, after: { config: string; credentials: string }): Promise<FailureOf<ConfigErrorCode> | undefined>;
}

export interface ProfileActionDeps {
  files: AwsFileStore;
  vault: Vault;
  prompts: Prompts;
  broker: CredentialBroker;
  getCli(): Promise<DetectedCli>;
  ensureCliTool(): Promise<{ ok: true; path: string } | { ok: false; message: string }>;
  /** The auto-lock time counts from here. */
  touch?(): void;
  notify?(): void;
  afterRename?(from: string, to: string): Promise<void>;
  afterDelete?(name: string): Promise<void>;
  /** true = it had one. */
  stopSession?(profile: ProfileSummary): Promise<boolean>;
  vaultUse: Pick<VaultUse, "use" | "unlocked" | "settle">;
}

const fail = <C extends string>(code: C, message: string): FailureOf<C> => ({ ok: false, code, message });

export function createProfileActions(deps: ProfileActionDeps) {
  const { vault, prompts, files, vaultUse: lease } = deps;

  /** No vault at all is fine. */
  async function ensureUnlocked(profile: string, reason: string): Promise<FailureOf<ProfileEditErrorCode> | undefined> {
    const open = await openVault(vault, prompts, { profile, requestedBy: "app", reason });
    return open === "ok" || open === "no_vault" ? undefined : fail("cancelled", "Unlock cancelled.");
  }

  async function read() {
    const t = await files.read();
    return { t, parsed: parseProfiles(t.configText, t.credentialsText) };
  }

  async function toolForNewKeys(profile: string, reason: string): Promise<{ ok: true; path: string } | FailureOf<"locked" | "install_failed">> {
    const open = await openVault(vault, prompts, { profile, requestedBy: "app", reason });
    if (open !== "ok") return fail("locked", open === "no_vault" ? "Create the vault first." : "Unlock cancelled.");
    const tool = await deps.ensureCliTool();
    return tool.ok ? tool : fail("install_failed", tool.message);
  }

  /** A failed vault or file write takes all the keys out again. */
  async function storeThenWrite(secrets: { profile: string; secret: VaultSecret }[], before: AwsTexts, after: { config: string; credentials: string }) {
    const stored: string[] = [];
    const takeBack = () => Promise.all(stored.map((p) => vault.remove(p).catch(() => undefined)));
    try {
      for (const { profile, secret } of secrets) {
        await vault.set(profile, secret);
        stored.push(profile);
      }
    } catch (err) {
      await takeBack();
      return fail("write_failed", (err as Error).message);
    }
    const failed = await files.write(before, after);
    if (failed) await takeBack();
    return failed;
  }

  /** false = there was none to copy. */
  async function copyKeys(from: string, to: string): Promise<boolean | FailureOf<"write_failed">> {
    try {
      if ((await vault.status()) === "none") return false;
      const keys = await vault.get(from);
      if (keys) await vault.set(to, keys);
      return Boolean(keys);
    } catch (err) {
      return fail("write_failed", (err as Error).message);
    }
  }

  function unlocked(r: VaultResult): VaultResult {
    if (r.ok) {
      deps.touch?.();
      prompts.resolveKind("unlock");
      lease.unlocked();
    }
    return r;
  }

  /** Encrypting the vault again leaves it open, so waiting "unlock" prompts are answered. */
  function resealed(r: VaultResult): VaultResult {
    if (r.ok) {
      deps.touch?.();
      prompts.resolveKind("unlock");
      lease.settle();
    }
    return r;
  }

  /**
   * A rename copies the vault entry first, so the renamed profile finds its keys the moment the files change. New
   * credential settings stop the live session first: its cached credentials belong to the old ones.
   */
  function updateProfile(req: UpdateProfileRequest): Promise<UpdateProfileResult> {
    return lease.use(() => updateProfileNow(req));
  }

  async function updateProfileNow(req: UpdateProfileRequest): Promise<UpdateProfileResult> {
    const { t, parsed } = await read();
    const plan = planUpdateProfile(t, parsed, req);
    if (!plan.ok) return plan.result;
    const from = plan.profile.name;
    const to = plan.result.name;
    let copied = false;
    if (from !== to && hasVaultKeys(plan.profile)) {
      const locked = await ensureUnlocked(from, `Renaming ${from}`);
      if (locked) return locked;
      const done = await copyKeys(from, to);
      if (typeof done !== "boolean") return done;
      copied = done;
    }
    const stoppedSession = plan.credentialsChanged ? ((await deps.stopSession?.(plan.profile).catch(() => false)) ?? false) : false;
    const failed = await files.write(t, plan);
    if (failed) {
      if (copied) await vault.remove(to).catch(() => undefined);
      return failed;
    }
    if (copied) await vault.remove(from).catch(() => undefined);
    if (from !== to || plan.credentialsChanged) deps.broker.forget(from);
    if (from !== to) await deps.afterRename?.(from, to);
    return { ...plan.result, stoppedSession };
  }

  /** The vault entry first, then the files. A failed write takes the entry out again. */
  async function duplicateProfileNow(req: DuplicateProfileRequest): Promise<DuplicateProfileResult> {
    const { t, parsed } = await read();
    const plan = planDuplicateProfile(t, parsed, req);
    if (!plan.ok) return plan.result;
    const to = plan.result.name;
    let copied = false;
    if (hasVaultKeys(plan.profile)) {
      const locked = await ensureUnlocked(plan.profile.name, `Duplicating ${plan.profile.name}`);
      if (locked) return locked;
      const done = await copyKeys(plan.profile.name, to);
      if (typeof done !== "boolean") return done;
      if (!done) return fail("not_found", `The vault has no keys for "${plan.profile.name}".`);
      copied = true;
    }
    const failed = await files.write(t, plan);
    if (failed) {
      if (copied) await vault.remove(to).catch(() => undefined);
      return failed;
    }
    return plan.result;
  }

  return {
    duplicateProfile(req: DuplicateProfileRequest): Promise<DuplicateProfileResult> {
      return lease.use(() => duplicateProfileNow(req));
    },
    async createVault({ password, vaultKey }: { password: string; vaultKey: string }) {
      return unlocked(await vault.create(password, vaultKey));
    },
    async unlockVault({ password, vaultKey }: { password: string; vaultKey?: string }) {
      return unlocked(await vault.unlock(password, vaultKey));
    },
    showVaultKey: ({ password }: { password: string }) => vault.showKey(password),
    showAccessKeys({ profile }: { profile: string }): Promise<ShowAccessKeysResult> {
      return lease.use(async () => {
        const locked = await ensureUnlocked(profile, `Showing the access keys of ${profile}`);
        if (locked) return locked;
        const keys = await vault.get(profile);
        return keys ? { ok: true, ...keys } : fail("not_found", `The vault has no keys for "${profile}".`);
      });
    },
    async resetVault() {
      const r = await vault.reset();
      deps.broker.clear();
      prompts.cancelKind("unlock");
      prompts.cancelKind("mfa");
      deps.notify?.();
      return r;
    },
    async changeVaultPassword({ current, next }: { current: string; next: string }) {
      return resealed(await vault.changePassword(current, next));
    },
    async changeVaultKey({ password, vaultKey }: { password: string; vaultKey: string }) {
      return resealed(await vault.changeKey(password, vaultKey));
    },
    /** Also stops MFA prompts, which still hold keys. */
    async lockVault() {
      vault.lock();
      deps.broker.clear();
      prompts.cancelKind("mfa");
      deps.notify?.();
    },

    saveAccessKeys: (req: SaveAccessKeysRequest): Promise<SaveAccessKeysResult> => lease.use(async () => {
      const tool = await toolForNewKeys(req.name, `Saving the keys of ${req.name}`);
      if (!tool.ok) return tool;
      const { t, parsed } = await read();
      const edit = planAddAccessKeys(t.configText, parsed, req, tool.path);
      if (!edit.result.ok) return edit.result;
      const secret = { accessKeyId: req.accessKeyId, secretAccessKey: req.secretAccessKey };
      return (await storeThenWrite([{ profile: req.name, secret }], t, { config: edit.text, credentials: t.credentialsText })) ?? edit.result;
    }),

    replaceAccessKeys: (req: ReplaceAccessKeysRequest): Promise<ReplaceAccessKeysResult> => lease.use(async () => {
      const profile = (await read()).parsed.profiles.find((x) => x.name === req.profile);
      if (!profile || !hasVaultKeys(profile)) return fail("not_found", `"${req.profile}" has no access keys in the vault.`);
      const locked = await ensureUnlocked(req.profile, `Saving new access keys for ${req.profile}`);
      if (locked) return locked;
      const checked = await checkAccessKeys(await deps.getCli(), { accessKeyId: req.accessKeyId, secretAccessKey: req.secretAccessKey, partition: profile.partition });
      if (!checked.ok) return checked;
      try {
        await vault.set(req.profile, { accessKeyId: req.accessKeyId, secretAccessKey: req.secretAccessKey });
      } catch (err) {
        return fail("write_failed", (err as Error).message);
      }
      const stoppedSession = (await deps.stopSession?.(profile).catch(() => false)) ?? false;
      deps.broker.forget(req.profile);
      return { ok: true, stoppedSession };
    }),

    importAccessKeys: (req: ImportAccessKeysRequest): Promise<ImportAccessKeysResult> => lease.use(async () => {
      const tool = await toolForNewKeys(req.profile, `Moving the keys of ${req.profile} into the vault`);
      if (!tool.ok) return tool;
      const { t, parsed } = await read();
      const plan = planImportKeys(t, parsed, req, tool.path);
      if (!plan.ok) return plan.result;
      return (await storeThenWrite([{ profile: req.profile, secret: plan.secret }], t, { config: plan.config, credentials: plan.credentials })) ?? plan.result;
    }),

    /** A failed write takes the keys out of the vault again. Keys that don't decrypt to an access key are skipped. */
    importLegacyKeys: (
      password: string | undefined,
    ): Promise<{ ok: true; profiles: string[]; skipped: string[] } | FailureOf<ConfigErrorCode | "wrong_password" | "locked" | "install_failed">> => lease.use(async () => {
      const { t } = await read();
      const entries = legacyEntries(t.configText);
      if (!entries.length) return { ok: true, profiles: [], skipped: [] };
      if (!password) return fail("wrong_password", "Enter the old app's master password.");
      const decrypted = await decryptLegacyEntries(entries, password);
      if (!decrypted) return fail("wrong_password", "That isn't the old app's master password.");
      const tool = await toolForNewKeys(entries[0]!.profile, "Importing the old app's keys");
      if (!tool.ok) return tool;
      const good = decrypted.flatMap((d) => ("secret" in d ? [d] : []));
      const skipped = decrypted.flatMap((d) => ("problem" in d ? [`${d.profile}: ${d.problem}`] : []));
      const profiles = good.map((d) => d.profile);
      return (await storeThenWrite(good, t, planKeysToVault(t, profiles, tool.path))) ?? { ok: true, profiles, skipped };
    }),

    /** The write fails if the files changed since `before`. A failed write takes the keys out again. */
    importKeysWith: (
      reason: string,
      before: AwsTexts,
      secrets: { profile: string; secret: VaultSecret }[],
      files: (program: string) => { config: string; credentials: string },
    ): Promise<{ ok: true } | FailureOf<ConfigErrorCode | "locked" | "install_failed">> => lease.use(async () => {
      const tool = await toolForNewKeys(secrets[0]?.profile ?? "", reason);
      if (!tool.ok) return tool;
      return (await storeThenWrite(secrets, before, files(tool.path))) ?? { ok: true };
    }),

    deleteProfile: ({ name }: { name: string }): Promise<DeleteProfileResult> => lease.use(async () => {
      const { t, parsed } = await read();
      const plan = planDeleteProfile(t, parsed, name);
      if (!plan.ok) return plan.result;
      const inVault = hasVaultKeys(plan.profile);
      if (inVault) {
        const locked = await ensureUnlocked(name, `Deleting ${name}`);
        if (locked) return locked;
      }
      const failed = await files.write(t, plan);
      if (failed) return failed;
      if (inVault && (await vault.status()) === "unlocked") await vault.remove(name).catch(() => undefined);
      deps.broker.forget(name);
      await deps.afterDelete?.(name);
      return { ok: true };
    }),

    async renameProfile({ from, to }: { from: string; to: string }): Promise<RenameProfileResult> {
      if (from === to) return fail("invalid", "That's the same name.");
      const r = await updateProfile({ profile: from, name: to, set: {} });
      return r.ok ? { ok: true, name: r.name } : r;
    },

    /** Secret values are left out. */
    async profileSettings({ profile }: { profile: string }): Promise<ProfileSettingsResult> {
      const lines = profileSettingLines(await files.read(), profile);
      return lines ? { ok: true, lines } : fail("not_found", `There's no profile "${profile}".`);
    },

    updateProfile,
  };
}
