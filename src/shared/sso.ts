import type { NewSsoProfile, SsoLoginTarget } from "./types";

/** Safe in an INI header, a shell and a file name. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.@+-]{0,63}$/;
const REGION = /^[a-z]{2}(-[a-z]+)+-\d{1,2}$/;

export const isValidName = (name: string) => NAME.test(name);
export const isValidRegion = (region: string) => REGION.test(region);

export function nameProblem(name: string): string | undefined {
  if (!name) return "Enter a name";
  if (name.length > 64) return "Use at most 64 characters";
  if (!isValidName(name)) return "Use letters, digits and - _ . @ + (no spaces)";
  return undefined;
}

/** Drops the `#/…` fragment the portal adds. undefined unless it's an https URL with a host. */
export function normalizeStartUrl(input: string): string | undefined {
  let s = input.trim();
  if (!s) return undefined;
  if (!/^[a-z]+:\/\//i.test(s)) s = `https://${s}`;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return undefined;
  }
  if (u.protocol !== "https:" || !u.hostname.includes(".") || u.username || u.password) return undefined;
  u.hash = "";
  u.search = "";
  return u.toString().replace(/\/+$/, "");
}

/** https://acme.awsapps.com/start → "acme", https://d-90670ab12c.awsapps.com/start → "d-90670ab12c". */
export function suggestSessionName(startUrl: string): string {
  const url = normalizeStartUrl(startUrl);
  if (!url) return "";
  return slug(new URL(url).hostname.split(".")[0]!) || "sso";
}

/** "Production EU" → "production-eu"; "PowerUserAccess" → "power-user-access". */
export function slug(s: string): string {
  return s
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** `<account>-<role>`, made unique against `taken`. */
export function suggestProfileName(accountName: string, roleName: string, taken: ReadonlySet<string>): string {
  const base = [slug(accountName), slug(roleName)].filter(Boolean).join("-").slice(0, 60).replace(/-+$/, "") || "profile";
  return uniqueName(base, taken);
}

/** `base`, else `base-2`, `base-3`, … */
export function uniqueName(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
}

/** As the AWS CLI writes them. The scope enables refresh tokens. */
export function ssoSessionValues(startUrl: string, region: string) {
  return { sso_start_url: startUrl, sso_region: region, sso_registration_scopes: "sso:account:access" };
}

/** Keyed by index. */
export function newProfileProblems(profiles: NewSsoProfile[], existingNames: ReadonlySet<string>): Map<number, string> {
  const problems = new Map<number, string>();
  const counts = new Map<string, number>();
  for (const p of profiles) counts.set(p.name, (counts.get(p.name) ?? 0) + 1);
  profiles.forEach((p, i) => {
    const problem =
      nameProblem(p.name) ??
      (existingNames.has(p.name) ? "A profile with this name already exists" : undefined) ??
      ((counts.get(p.name) ?? 0) > 1 ? "Used twice in this list" : undefined) ??
      (/^\d{12}$/.test(p.accountId) && p.roleName ? undefined : "Unknown account or role");
    if (problem) problems.set(i, problem);
  });
  return problems;
}

export const loginKey = (t: SsoLoginTarget) => ("session" in t ? `session:${t.session}` : `profile:${t.profile}`);

/** For the pickers: any valid region can be typed. */
export const COMMON_REGIONS = [
  "us-east-1",
  "us-east-2",
  "us-west-1",
  "us-west-2",
  "ca-central-1",
  "eu-west-1",
  "eu-west-2",
  "eu-west-3",
  "eu-central-1",
  "eu-central-2",
  "eu-north-1",
  "eu-south-1",
  "ap-southeast-1",
  "ap-southeast-2",
  "ap-northeast-1",
  "ap-northeast-2",
  "ap-south-1",
  "sa-east-1",
  "af-south-1",
  "me-south-1",
  "us-gov-west-1",
  "us-gov-east-1",
  "cn-north-1",
  "cn-northwest-1",
];
