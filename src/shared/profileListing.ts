import { importLabel } from "./imports";
import type { AccountGroup, AccountMeta, Bookmark, ProfileKind, ProfileMeta, ProfileSummary } from "./types";

export const KIND_LABEL: Record<ProfileKind, string> = {
  sso: "SSO",
  role: "Role",
  "iam-user": "Access keys",
  "credential-process": "Process",
  other: "Other",
};

/** e.g. "SSO" or "Access keys (vault)". */
export function kindText(p: ProfileSummary): string {
  if (p.kind !== "iam-user") return KIND_LABEL[p.kind];
  if (p.vault) return "Access keys (vault)";
  if (p.importFrom) return `Access keys (${importLabel(p.importFrom)})`;
  return p.legacy ? "Access keys (old app)" : "Access keys (plain text)";
}

export function consoleUnavailableReason(p: ProfileSummary): string | undefined {
  if (p.canOpenConsole) return undefined;
  if (p.legacy) return "Its keys are still encrypted by the old CloudGlance app: use Import";
  return p.kind === "iam-user"
    ? "Console sign-in needs the keys in the vault: use Move to vault"
    : "This profile has no credentials of its own";
}

/** `extra`: app metadata (account name, note). */
export function profileHaystack(p: ProfileSummary, extra: (string | undefined)[] = []): string {
  return [p.name, p.accountId, p.roleName, p.region, KIND_LABEL[p.kind], p.kind, p.ssoSession, p.sourceProfile, p.vault && "vault", ...extra]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

export function filterProfiles(profiles: ProfileSummary[], query: string, extra?: (p: ProfileSummary) => (string | undefined)[]): ProfileSummary[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return profiles;
  return profiles.filter((p) => {
    const h = profileHaystack(p, extra?.(p));
    return terms.every((t) => h.includes(t));
  });
}

export const NO_ORGANISATION: Organisation = { groups: [], accounts: {}, profileMeta: {} };

/** `AppState` has these fields, so it can be passed as is. */
export interface Organisation {
  groups: AccountGroup[];
  ungroupedCollapsed?: boolean;
  accounts: Record<string, AccountMeta>;
  profileMeta: Record<string, ProfileMeta>;
}

/** Its export name when it has one (what the user types in a terminal), else its own name. */
export const displayName = (org: Pick<Organisation, "profileMeta">, p: Pick<ProfileSummary, "name">): string => org.profileMeta[p.name]?.exportAs || p.name;

/**
 * Never the account number. A row that is its account's only profile leads with the account's name. `profileName` is
 * set when the display name hides the real one.
 */
export function rowLabel(
  org: Pick<Organisation, "accounts" | "profileMeta">,
  p: Pick<ProfileSummary, "name" | "accountId">,
  standsForAccount: boolean,
): { title: string; sub?: string; profileName?: string } {
  const shown = displayName(org, p);
  const named = standsForAccount ? accountName(org, p.accountId) : undefined;
  // An account named like its profile shows the name once.
  return { ...(named && named !== shown ? { title: named, sub: shown } : { title: shown }), ...(shown !== p.name ? { profileName: p.name } : {}) };
}

/** "" = cleared on purpose. */
export const needsAccountName = (org: Pick<Organisation, "accounts">, accountId: string | undefined): boolean =>
  Boolean(accountId) && org.accounts[accountId!]?.name === undefined;

/** Its own, else its account's: groups were saved per account before. */
export const profileGroup = (org: Pick<Organisation, "accounts" | "profileMeta">, p: Pick<ProfileSummary, "name" | "accountId">): string | undefined =>
  org.profileMeta[p.name]?.group ?? (p.accountId ? org.accounts[p.accountId]?.group : undefined);

export const accountName = (org: Pick<Organisation, "accounts">, accountId: string | undefined): string | undefined =>
  (accountId && org.accounts[accountId]?.name) || undefined;

export interface ListedAccount {
  /** Account ID, or `profile:<name>` for a profile without one. */
  key: string;
  accountId?: string;
  name?: string;
  profiles: ProfileSummary[];
}

export interface ListedGroup {
  /** undefined = not in any group. */
  id?: string;
  name?: string;
  collapsed: boolean;
  accounts: ListedAccount[];
}


/** Named accounts A–Z, then everything else A–Z by the first profile's display name. */
function accountOrder(org: Pick<Organisation, "profileMeta">) {
  return (a: ListedAccount, b: ListedAccount): number => {
    const rank = (x: ListedAccount) => (x.name ? 0 : 1);
    const label = (x: ListedAccount) => x.name ?? (x.profiles[0] ? displayName(org, x.profiles[0]) : "");
    return rank(a) - rank(b) || label(a).localeCompare(label(b), undefined, { sensitivity: "base" }) || a.key.localeCompare(b.key);
  };
}

/** Groups in the user's order, then everything ungrouped. Empty groups show too. */
export function buildListing(profiles: ProfileSummary[], org: Organisation): ListedGroup[] {
  const byName = (a: ProfileSummary, b: ProfileSummary) => displayName(org, a).localeCompare(displayName(org, b));
  const known = new Set(org.groups.map((g) => g.id));
  const groupOfProfile = (p: ProfileSummary) => {
    const g = profileGroup(org, p);
    return g && known.has(g) ? g : undefined;
  };
  const accounts = new Map<string, { group?: string; account: ListedAccount }>();
  for (const p of profiles) {
    const key = p.accountId ?? `profile:${p.name}`;
    const group = groupOfProfile(p);
    // An account's profiles can sit in different groups: it is listed once in each.
    const at = `${group ?? ""}\n${key}`;
    const entry = accounts.get(at) ?? { group, account: { key, accountId: p.accountId, name: accountName(org, p.accountId), profiles: [] } };
    entry.account.profiles.push(p);
    accounts.set(at, entry);
  }
  const inGroup = (id: string | undefined) =>
    [...accounts.values()]
      .filter((e) => e.group === id)
      .map((e) => ({ ...e.account, profiles: [...e.account.profiles].sort(byName) }))
      .sort(accountOrder(org));
  const groups: ListedGroup[] = org.groups.map((g) => ({ id: g.id, name: g.name, collapsed: Boolean(g.collapsed), accounts: inGroup(g.id) }));
  const rest = inGroup(undefined);
  if (rest.length) groups.push({ collapsed: Boolean(org.ungroupedCollapsed), accounts: rest });
  return groups;
}

/**
 * Profiles with live credentials, the last 5 opened, then the list's groups. Each profile shows once. `active` and
 * `recent` are names, newest first.
 */
export function pickerGroups(profiles: ProfileSummary[], org: Organisation, active: string[], recent: string[]): { label: string; profiles: ProfileSummary[] }[] {
  const byName = new Map(profiles.map((p) => [p.name, p]));
  const seen = new Set<string>();
  const take = (ps: (ProfileSummary | undefined)[], max = Infinity) => {
    const out: ProfileSummary[] = [];
    for (const p of ps) {
      if (!p || out.length >= max || seen.has(p.name)) continue;
      seen.add(p.name);
      out.push(p);
    }
    return out;
  };
  const out = [
    { label: "Active", profiles: take(active.map((n) => byName.get(n))) },
    { label: "Recent", profiles: take(recent.map((n) => byName.get(n)), 5) },
  ];
  for (const g of buildListing(profiles, org)) {
    const label = g.name ?? (out.some((x) => x.profiles.length) ? "Other" : "Profiles");
    out.push({ label, profiles: take(g.accounts.flatMap((a) => a.profiles)) });
  }
  return out.filter((g) => g.profiles.length);
}

export interface BookmarkSection {
  label: string;
  /** The "Any profile" section. */
  global?: boolean;
  entries: { profile?: string; title?: string; account?: string; bookmarks: Bookmark[] }[];
}

/** Pins for profiles that are no longer in the AWS files come last, so they can be found and deleted. */
export function bookmarkSections(bookmarks: Bookmark[], profiles: ProfileSummary[], org: Organisation): BookmarkSection[] {
  const pinned = new Map<string, Bookmark[]>();
  const global: Bookmark[] = [];
  for (const b of bookmarks) {
    if (b.profile) pinned.set(b.profile, [...(pinned.get(b.profile) ?? []), b]);
    else global.push(b);
  }
  const out: BookmarkSection[] = global.length ? [{ label: "Any profile", global: true, entries: [{ bookmarks: global }] }] : [];
  const listed = new Set<string>();
  for (const g of buildListing(profiles, org)) {
    const ps = g.accounts.flatMap((a) => a.profiles).filter((p) => pinned.has(p.name) && !listed.has(p.name));
    for (const p of ps) listed.add(p.name);
    if (ps.length)
      out.push({
        label: g.name ?? (org.groups.length ? "Not in a group" : "Pinned to a profile"),
        entries: ps.map((p) => ({ profile: p.name, title: displayName(org, p), account: accountName(org, p.accountId), bookmarks: pinned.get(p.name)! })),
      });
  }
  const missing = [...pinned.keys()].filter((n) => !listed.has(n)).sort();
  if (missing.length) out.push({ label: "Profiles not in your AWS files", entries: missing.map((n) => ({ profile: n, title: n, bookmarks: pinned.get(n)! })) });
  return out;
}

/** Not plain-text keys (never copied to disk) or the old app's encrypted ones. */
export const canDuplicate = (p: ProfileSummary) => !p.legacy && !(p.kind === "iam-user" && !p.vault);

/** `name-copy`, then `name-copy-2`, … */
export function duplicateName(name: string, taken: (candidate: string) => boolean): string {
  for (let i = 1; ; i++) {
    const candidate = i === 1 ? `${name}-copy` : `${name}-copy-${i}`;
    if (!taken(candidate)) return candidate;
  }
}
