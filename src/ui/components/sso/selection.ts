// "accountId:roleName" → new profile name.
import { newProfileProblems } from "../../../shared/sso";
import type { NewSsoProfile } from "../../../shared/types";

export type Selection = Record<string, string>;

export const selectionKey = (accountId: string, role: string) => `${accountId}:${role}`;

export function selectionToProfiles(selection: Selection): NewSsoProfile[] {
  return Object.entries(selection).map(([key, name]) => {
    const i = key.indexOf(":");
    return { name, accountId: key.slice(0, i), roleName: key.slice(i + 1) };
  });
}

/** The same checks the backend runs before writing. */
export function selectionProblems(selection: Selection, profileNames: Iterable<string>): Map<string, string> {
  const keys = Object.keys(selection);
  const byIndex = newProfileProblems(selectionToProfiles(selection), new Set(profileNames));
  return new Map([...byIndex].map(([i, msg]) => [keys[i]!, msg]));
}
