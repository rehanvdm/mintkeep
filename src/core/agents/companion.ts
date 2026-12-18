// Agents' companion profiles: `[profile X.agent]` with our `credential_process … --scoped`, so an agent's
// `aws --profile X.agent` (and any SDK) gets X's credentials scoped to its grant, through the app, for SSO and role
// profiles too. Hidden from the list (ParsedProfiles.hidden). Pure planning; the backend writes the file.
import { upsertSection } from "../awsConfig/edit";
import { companionName, isCompanionOf, profileSection, scopedProcessCommand, type ParsedProfiles } from "../awsConfig/profiles";

export type CompanionPlan = { ok: true; name: string; config?: string } | { ok: false; message: string };

/** No `config` when it's already right. A profile of that name that isn't ours is never touched. */
export function planCompanion(configText: string, parsed: ParsedProfiles, profile: string, program: string): CompanionPlan {
  const p = parsed.profiles.find((x) => x.name === profile);
  if (!p) return { ok: false, message: `There's no profile "${profile}".` };
  const name = companionName(profile);
  if (parsed.profiles.some((x) => x.name === name) || (Object.hasOwn(parsed.hidden, name) && !isCompanionOf(parsed, name, profile))) {
    return { ok: false, message: `A profile named "${name}" already exists and isn't MintKeep's. Rename it so agents can use ${profile} with scoped credentials.` };
  }
  const values = { credential_process: scopedProcessCommand(program, profile), region: p.region ?? null };
  const config = upsertSection(configText, profileSection(name), values);
  return config === configText ? { ok: true, name } : { ok: true, name, config };
}
