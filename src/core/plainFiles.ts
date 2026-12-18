// Both AWS files as the AWS CLI reads them without MintKeep. The vault's access keys go into the credentials file in
// plain text. Pure and browser-safe.
import { removeSection, renameKeys, upsertSection } from "./awsConfig/edit";
import { parseIni, sectionValues } from "./awsConfig/ini";
import { isExportSection, parseProfiles, parseVaultCommand } from "./awsConfig/profiles";
import { stripKeys, type AwsTexts } from "./profileEdits";
import type { Prompts } from "./sessions/prompts";
import type { Vault, VaultSecret } from "./vault/types";
import type { ExportPlainResult } from "../shared/types";
import { APP_ROLE_KEYS, hasVaultKeys, VAULT_SSO_KEYS } from "../shared/vault";

const AWS_NAME: Record<string, string> = Object.fromEntries(Object.entries({ ...VAULT_SSO_KEYS, ...APP_ROLE_KEYS }).map(([aws, ours]) => [ours, aws]));

/** The values of `secrets` end up in the credentials text. */
export function planPlainFiles(t: AwsTexts, secrets: Record<string, VaultSecret>): { config: string; credentials: string } {
  let config = t.configText;
  for (const s of parseIni(t.configText).sections) {
    const v = sectionValues(s);
    const ours = v.credential_process ? parseVaultCommand(v.credential_process) : undefined;
    // Exports and agents' companions only work with MintKeep.
    if (isExportSection(v) || ours?.scoped) {
      config = removeSection(config, s.name);
      continue;
    }
    config = renameKeys(config, s.name, AWS_NAME);
    const drop = [...Object.keys(v).filter((k) => k.startsWith("mintkeep_") && !AWS_NAME[k]), ...(ours ? ["credential_process"] : [])];
    if (drop.length) config = upsertSection(config, s.name, Object.fromEntries(drop.map((k) => [k, null])));
  }
  let credentials = t.credentialsText;
  for (const s of parseIni(t.credentialsText).sections) if (isExportSection(sectionValues(s))) credentials = removeSection(credentials, s.name);
  for (const [profile, k] of Object.entries(secrets)) {
    credentials = upsertSection(stripKeys(credentials, profile), profile, { aws_access_key_id: k.accessKeyId, aws_secret_access_key: k.secretAccessKey });
  }
  return { config, credentials };
}

export interface ExportPlainDeps {
  read(): Promise<AwsTexts>;
  vault: Pick<Vault, "status" | "get">;
  prompts: Pick<Prompts, "ask">;
  write(plain: { config: string; credentials: string }): Promise<string[]>;
}

/** A profile whose keys aren't in the vault is not in `keys`. */
export async function exportPlainFiles(deps: ExportPlainDeps): Promise<ExportPlainResult> {
  const t = await deps.read();
  const names = parseProfiles(t.configText, t.credentialsText).profiles.filter(hasVaultKeys).map((p) => p.name);
  if (names.length && (await deps.vault.status()) === "locked") {
    const r = await deps.prompts.ask({ kind: "unlock", profile: names[0]!, requestedBy: "app", reason: "Exporting plain AWS files" });
    if (!r.ok) return { ok: false, code: "locked", message: "Unlock cancelled." };
  }
  const secrets: Record<string, VaultSecret> = {};
  try {
    // A read that fails stops the export: files without those keys would look complete.
    for (const name of names) {
      const k = await deps.vault.get(name);
      if (k) secrets[name] = k;
    }
    const files = await deps.write(planPlainFiles(t, secrets));
    return { ok: true, files, keys: Object.keys(secrets) };
  } catch (err) {
    return { ok: false, code: "write_failed", message: `Couldn't export your AWS files (${(err as NodeJS.ErrnoException).code ?? (err as Error).message}).` };
  }
}
