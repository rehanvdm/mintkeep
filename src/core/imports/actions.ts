// One import: read the keys, put them in the vault and write both AWS files once, then move the SSO sessions into the
// vault. The other tool's files and keychain items stay as they are.
import { parseProfiles } from "../awsConfig/profiles";
import { planKeysToVault } from "../profileEdits";
import type { AwsTexts } from "../profileEdits";
import type { VaultSecret } from "../vault/types";
import { accessKeysProblem } from "../../shared/vault";
import { IMPORT_SOURCES, importLabel, isImportSource } from "../../shared/imports";
import type { AppState, ConfigErrorCode, FailureOf, ImportPreviewResult, ImportSource, MoveSsoResult, ProfileSummary, RunImportResult } from "../../shared/types";
import type { SourcePlan } from "./plans";

export type KeyRead = VaultSecret | { problem: string };

export interface SourceReader {
  /** Cheap and without prompts. */
  found(t: AwsTexts): Promise<boolean>;
  /** Can run the tool or decrypt its file. */
  plan(t: AwsTexts, only?: string): Promise<SourcePlan | { problem: string }>;
  /** Can show the OS's prompt. */
  key(ref: string): Promise<KeyRead>;
}

export interface ImportDeps {
  readers: Record<ImportSource, SourceReader>;
  read(): Promise<AwsTexts>;
  done(): Promise<ImportSource[]>;
  markDone(source: ImportSource): Promise<void>;
  hidden(): Promise<ImportSource[]>;
  hide(source: ImportSource): Promise<void>;
  importKeys(
    reason: string,
    before: AwsTexts,
    secrets: { profile: string; secret: VaultSecret }[],
    files: (program: string) => { config: string; credentials: string },
  ): Promise<{ ok: true } | FailureOf<ConfigErrorCode | "locked" | "install_failed">>;
  moveSso(session: string): Promise<MoveSsoResult>;
  /** One hold on the vault for a whole import: "lock after each use" asks once, not again for the SSO move. */
  hold<T>(work: () => Promise<T>): Promise<T>;
}

const unknownTool = { ok: false, code: "failed", message: "Unknown tool." } as const;

export function createImportActions(deps: ImportDeps) {
  async function run({ source, profile }: { source: ImportSource; profile?: string }): Promise<RunImportResult> {
    const reader = deps.readers[source];
    const before = await deps.read();
    let p = await reader.plan(before, profile);
    if ("problem" in p) return { ok: false, code: "failed", message: p.problem };
    const secrets: { profile: string; secret: VaultSecret }[] = [];
    const unread: { ref: string; message: string }[] = [];
    for (const k of p.keys) {
      const r = await reader.key(k.ref);
      const problem = "problem" in r ? r.problem : accessKeysProblem(r);
      if (problem) unread.push({ ref: k.ref, message: `${k.profile}: ${problem}` });
      else secrets.push({ profile: k.profile, secret: r as VaultSecret });
    }
    if (unread.length) p = p.without?.(unread.map((u) => u.ref)) ?? p;
    const skipped = [...unread.map((u) => u.message), ...p.items.flatMap((i) => (i.skip ? [`${i.profile}: ${i.skip}`] : []))];
    const good = new Set(secrets.map((s) => s.profile));
    const imported = p.items.filter((i) => !i.skip && (i.kind !== "keys" || good.has(i.profile))).map((i) => i.profile);
    if (!imported.length) return { ok: false, code: "failed", message: skipped.length ? `Nothing was imported. ${skipped.join(". ")}.` : "There is nothing to import." };
    const { config, credentials } = p;
    const written = await deps.importKeys(`Importing from ${importLabel(source)}`, before, secrets, (program) =>
      planKeysToVault({ configText: config, credentialsText: credentials }, [...good], program),
    );
    if (!written.ok) return written;
    // SSO sessions go into the vault. A session already there takes the new profiles in too.
    const after = parseProfiles(config, credentials);
    const sessions = new Set(after.profiles.filter((x) => x.kind === "sso" && x.ssoSession && imported.includes(x.name)).map((x) => x.ssoSession!));
    const signIn: string[] = [];
    for (const session of sessions) {
      const m = await deps.moveSso(session);
      if (!m.ok) skipped.push(`${session}: ${m.message}`);
      else if (!m.signedIn) signIn.push(session);
    }
    // One row's import leaves the tool's notice for the rest; so do keys that couldn't be read, to try again.
    if (!profile && !unread.length) await deps.markDone(source);
    return { ok: true, profiles: imported, skipped, signIn };
  }

  return {
    /**
     * `importSources`: tools not yet imported. `imports`: those whose notice shows. Leapp's profiles aren't in the AWS
     * files, so its plan gives their rows.
     */
    async state(): Promise<Pick<AppState, "imports" | "importSources" | "importProfiles">> {
      const [t, done, hidden] = await Promise.all([deps.read(), deps.done(), deps.hidden()]);
      const found = await Promise.all(IMPORT_SOURCES.map((s) => !done.includes(s) && deps.readers[s].found(t).catch(() => false)));
      let importSources = IMPORT_SOURCES.filter((_, i) => found[i]);
      let importProfiles: ProfileSummary[] = [];
      if (importSources.includes("leapp")) {
        const p = await deps.readers.leapp.plan(t).catch((err: Error) => ({ problem: err.message }));
        if (!("problem" in p)) {
          importProfiles = p.items
            .filter((i) => !i.skip)
            .map((i) => ({ name: i.profile, kind: i.kind === "keys" ? "iam-user" : i.kind, mfa: false, vault: false, canOpenConsole: false, sources: [], importFrom: "leapp" }));
          if (!importProfiles.length) importSources = importSources.filter((s) => s !== "leapp");
        }
      }
      return { imports: importSources.filter((s) => !hidden.includes(s)), importSources, importProfiles };
    },

    async previewImport({ source, profile }: { source: ImportSource; profile?: string }): Promise<ImportPreviewResult> {
      if (!isImportSource(source)) return unknownTool;
      const p = await deps.readers[source].plan(await deps.read(), profile);
      return "problem" in p ? { ok: false, code: "failed", message: p.problem } : { ok: true, items: p.items };
    },

    runImport: (req: { source: ImportSource; profile?: string }): Promise<RunImportResult> =>
      isImportSource(req.source) ? deps.hold(() => run(req)) : Promise.resolve(unknownTool),

    async dismissImport({ source }: { source: ImportSource }): Promise<void> {
      if (isImportSource(source)) await deps.hide(source);
    },
  };
}
