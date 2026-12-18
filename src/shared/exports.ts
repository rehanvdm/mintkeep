import { nameProblem } from "./sso";
import type { HiddenProfile, ProfileMeta, ProfileSummary } from "./types";

/** A rename of the source profile may take this name. */
export const oldExportOf = (hidden: Record<string, HiddenProfile>, name: string) =>
  hidden[name]?.kind === "old-export" ? hidden[name].source : undefined;

/** undefined when no hidden section uses the name. */
export function hiddenNameProblem(hidden: Record<string, HiddenProfile>, name: string): string | undefined {
  if (!Object.hasOwn(hidden, name)) return undefined;
  const { kind, source } = hidden[name]!;
  if (kind === "companion") return `${name} is the profile MintKeep made for agents to use ${source} with scoped credentials. Pick another name`;
  if (kind === "export" && source) return `${name} is where ${source}'s temporary credentials are exported. Change or clear "Export as" in ${source}'s Edit profile first`;
  const from = source ? ` from ${source}` : "";
  return `${name} holds temporary credentials the old CloudGlance app exported${from}. Remove [profile ${name}] from your AWS files first`;
}

/** `profiles` is the list the app shows: exported sections are hidden from it. */
export function exportNameProblem(
  name: string,
  profile: string,
  profiles: Pick<ProfileSummary, "name">[],
  meta: Record<string, Pick<ProfileMeta, "exportAs">>,
): string | undefined {
  const problem = nameProblem(name);
  if (problem) return problem;
  if (name === profile) return "Use another name than the profile's own";
  if (profiles.some((p) => p.name === name)) return `A profile called ${name} already exists. Saving would overwrite its settings`;
  const other = Object.entries(meta).find(([p, m]) => p !== profile && m.exportAs === name);
  if (other) return `${other[0]} already exports to ${name}`;
  return undefined;
}
