import { isValidRegion, nameProblem, normalizeStartUrl } from "../../../shared/sso";

export interface SessionDraft {
  startUrl: string;
  region: string;
  name: string;
}

export function sessionDraftProblems(d: SessionDraft, takenNames: string[]): Partial<Record<keyof SessionDraft, string>> {
  const out: Partial<Record<keyof SessionDraft, string>> = {};
  if (!normalizeStartUrl(d.startUrl)) out.startUrl = "Enter your AWS access portal URL, like https://my-org.awsapps.com/start";
  if (!isValidRegion(d.region)) out.region = "Enter a region, like eu-west-1";
  const n = nameProblem(d.name) ?? (takenNames.includes(d.name) ? "A session with this name already exists" : undefined);
  if (n) out.name = n;
  return out;
}
