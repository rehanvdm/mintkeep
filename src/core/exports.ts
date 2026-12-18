// A profile's temporary credentials, also written under another profile name in the AWS files, for tools that only read
// keys from the credentials file. Credentials only go into that file's text: never logged, returned or put in error
// messages. Browser-safe.
import type { EnvCredentials } from "../shared/envVars";
import type { OrganiseResult, ProfileMeta, ProfileSummary, SetExportAsRequest } from "../shared/types";
import { ConfigEditError, removeSection, upsertSection } from "./awsConfig/edit";
import { parseIni, sectionValues } from "./awsConfig/ini";
import { EXPORTED_FROM, isExportSection, LEGACY_EXPORT_MARK, LEGACY_EXPORT_SOURCE, profileSection, sectionTarget } from "./awsConfig/profiles";

/** With EXPORTED_FROM, marks a section as ours. */
export const EXPORTED_EXPIRES = "mintkeep_exported_expires";

const KEY_LINES = ["aws_access_key_id", "aws_secret_access_key", "aws_session_token"] as const;

export interface ExportedProfile {
  name: string;
  source?: string;
  /** ISO 8601. Missing once stopped or expired. */
  expiresAt?: string;
}

export function exportsIn(configText: string): ExportedProfile[] {
  const out: ExportedProfile[] = [];
  for (const section of parseIni(configText).sections) {
    const target = sectionTarget(section.name);
    if (!target || !("profile" in target)) continue;
    const v = sectionValues(section);
    if (!isExportSection(v)) continue;
    out.push({ name: target.profile, source: v[EXPORTED_FROM] ?? v[LEGACY_EXPORT_SOURCE], ...(v[EXPORTED_EXPIRES] ? { expiresAt: v[EXPORTED_EXPIRES] } : {}) });
  }
  return out;
}

/** The name belongs to a real profile, not one of our exports. */
export class ExportClashError extends Error {}

const clash = (name: string) =>
  new ExportClashError(`${name} is a profile MintKeep didn't create, so it wasn't overwritten. Choose another export name in Edit profile.`);

/** Only when neither file has it, or the config marks it as an export. */
export function canWriteExport(configText: string, credentialsText: string, name: string): boolean {
  const own = parseIni(configText).sections.filter((s) => s.name === profileSection(name));
  if (own.length) return own.every((s) => isExportSection(sectionValues(s)));
  return !parseIni(credentialsText).sections.some((s) => s.name === name);
}

/** Throws ExportClashError for a profile that isn't ours. */
export function planExportConfig(text: string, e: { name: string; source: string; region?: string; expiresAt?: string }): string {
  const section = profileSection(e.name);
  const existing = parseIni(text).sections.filter((s) => s.name === section);
  if (existing.some((s) => !isExportSection(sectionValues(s)))) throw clash(e.name);
  return upsertSection(text, section, {
    [EXPORTED_FROM]: e.source,
    [EXPORTED_EXPIRES]: e.expiresAt ?? null,
    ...(e.region ? { region: e.region } : {}),
    // The old app's markers go once we own the section.
    [LEGACY_EXPORT_MARK]: null,
    [LEGACY_EXPORT_SOURCE]: null,
    cloudglance_exported_profile_expires_at: null,
  });
}

export function planExportCredentials(text: string, name: string, creds: EnvCredentials): string {
  return upsertSection(text, name, { aws_access_key_id: creds.accessKeyId, aws_secret_access_key: creds.secretAccessKey, aws_session_token: creds.sessionToken });
}

/** The section goes if nothing else is left in it. */
export function planClearCredentials(text: string, name: string): string {
  const section = parseIni(text).sections.find((s) => s.name === name);
  if (!section) return text;
  const left = Object.keys(sectionValues(section)).filter((k) => !(KEY_LINES as readonly string[]).includes(k));
  return left.length ? upsertSection(text, name, Object.fromEntries(KEY_LINES.map((k) => [k, null]))) : removeSection(text, name);
}

/** Leaves a profile that isn't ours alone. */
export function planClearConfig(text: string, name: string, remove: boolean): string {
  const section = profileSection(name);
  const existing = parseIni(text).sections.filter((s) => s.name === section);
  if (!existing.length || existing.some((s) => !isExportSection(sectionValues(s)))) return text;
  return remove ? removeSection(text, section) : upsertSection(text, section, { [EXPORTED_EXPIRES]: null });
}

export interface ExportFiles {
  read(): Promise<{ configText: string; credentialsText: string }>;
  update(file: "config" | "credentials", edit: (text: string) => string): Promise<void>;
}

export interface ExportsDeps {
  files: ExportFiles;
  meta: {
    read(): Promise<{ profiles: Record<string, ProfileMeta> }>;
    setExportAs(req: SetExportAsRequest): Promise<OrganiseResult>;
  };
  /** Why credentials may not go to this name: an agent can edit meta.json, so the vault has the last word. */
  refusal(profile: string, name: string): Promise<string | undefined>;
  now(): number;
}

const reason = (err: unknown) =>
  err instanceof ExportClashError || err instanceof ConfigEditError ? err.message : `${(err as NodeJS.ErrnoException).code ?? (err as Error).message}`;

export function createExports(deps: ExportsDeps) {
  // One export at a time, both files: two Starts at once can't interleave their config and credentials writes.
  let queue: Promise<unknown> = Promise.resolve();
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = queue.then(fn);
    queue = run.catch(() => undefined);
    return run;
  }
  const exportName = async (profile: string) => (await deps.meta.read()).profiles[profile]?.exportAs;

  /** Only a section the config marks as ours is touched, never a real profile's keys. */
  async function clear(name: string, remove: boolean) {
    const { configText } = await deps.files.read();
    if (!exportsIn(configText).some((e) => e.name === name)) return;
    await deps.files.update("credentials", (t) => planClearCredentials(t, name));
    await deps.files.update("config", (t) => planClearConfig(t, name, remove));
  }

  return {
    async write(profile: Pick<ProfileSummary, "name" | "region">, creds: EnvCredentials): Promise<{ exportedAs?: string; exportError?: string }> {
      const name = await exportName(profile.name).catch(() => undefined);
      if (!name) return {};
      const refused = await deps.refusal(profile.name, name);
      if (refused) return { exportError: refused };
      return serial(async () => {
        try {
          const { configText, credentialsText } = await deps.files.read();
          if (!canWriteExport(configText, credentialsText, name)) throw clash(name);
          // Config first: its marker claims the name before any keys land in the credentials file.
          await deps.files.update("config", (t) => planExportConfig(t, { name, source: profile.name, region: profile.region, expiresAt: creds.expiration }));
          await deps.files.update("credentials", (t) => planExportCredentials(t, name, creds));
          return { exportedAs: name };
        } catch (err) {
          return { exportError: err instanceof ExportClashError ? err.message : `Couldn't write the credentials to ${name}: ${reason(err)}` };
        }
      });
    },
    /** The section stays, so scripts get "no credentials", not "no such profile". */
    async stop(profile: string): Promise<void> {
      const name = await exportName(profile).catch(() => undefined);
      if (name) await serial(() => clear(name, false));
    },
    async sweep(): Promise<number> {
      return serial(async () => {
        const { configText } = await deps.files.read();
        const expired = exportsIn(configText).filter((e) => e.expiresAt && !(Date.parse(e.expiresAt) > deps.now()));
        for (const e of expired) await clear(e.name, false);
        return expired.length;
      });
    },
    async setExportAs(req: SetExportAsRequest): Promise<OrganiseResult> {
      const before = await exportName(req.profile).catch(() => undefined);
      const r = await deps.meta.setExportAs(req);
      if (!r.ok || !before || before === req.name.trim()) return r;
      try {
        await serial(() => clear(before, true));
      } catch (err) {
        return { ok: false, code: "write_failed", message: `Saved, but couldn't remove the old export ${before} from the AWS files (${reason(err)}).` };
      }
      return r;
    },
    /** The source profile was renamed (its meta, with the export name, follows it): update the marker. */
    async renamed(from: string, to: string): Promise<void> {
      const name = await exportName(to).catch(() => undefined);
      if (!name) return;
      await serial(() =>
        deps.files.update("config", (t) => (exportsIn(t).some((e) => e.name === name && e.source === from) ? upsertSection(t, profileSection(name), { [EXPORTED_FROM]: to }) : t)),
      );
    },
    /** Call before the profile's meta is dropped. */
    async deleting(profile: string): Promise<void> {
      const name = await exportName(profile).catch(() => undefined);
      if (name) await serial(() => clear(name, true));
    },
  };
}

export type Exports = ReturnType<typeof createExports>;

/**
 * Vault console credentials (GetFederationToken) aren't exported: they can't call IAM or STS and carry no MFA, so they
 * would replace better ones.
 */
export function credentialsHook(
  tracker: { observe(profile: string, expiresAt: string | undefined): void },
  exports: Pick<Exports, "write">,
  profiles: Pick<ProfileSummary, "name" | "region">[],
) {
  return async (name: string, creds: EnvCredentials, federation?: boolean): Promise<{ exportedAs?: string; exportError?: string }> => {
    tracker.observe(name, creds.expiration);
    const profile = profiles.find((p) => p.name === name);
    return federation || !profile ? {} : exports.write(profile, creds);
  };
}
