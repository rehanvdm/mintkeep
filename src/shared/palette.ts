// "prod lambda" → the Lambda bookmarks for every profile matching "prod".
import { describeConsoleUrl } from "./consoleUrl";
import { displayName, profileHaystack } from "./profileListing";
import type { AccountMeta, Bookmark, ProfileMeta, ProfileSummary, RecentVisit } from "./types";

export type PaletteKind = "recent" | "bookmark" | "home";

export interface PaletteItem {
  key: string;
  kind: PaletteKind;
  profile: ProfileSummary;
  /** The profile name for "home". */
  title: string;
  /** undefined = console home. */
  destination?: string;
  /** Bookmarks only. */
  pinned?: boolean;
  /** Opens a terminal, not the console. */
  terminal?: boolean;
  /** Set when the row doesn't show why it matched, e.g. "note: Break-glass only…". */
  match?: string;
}

export const SECTION_TITLE: Record<PaletteKind, string> = {
  recent: "Recent",
  bookmark: "Bookmarks",
  home: "Open console",
};

export const MAX_RECENT_ITEMS = 10;

export interface PaletteInput {
  profiles: ProfileSummary[];
  bookmarks: Bookmark[];
  recents: RecentVisit[];
  query: string;
  limit?: number;
  accounts?: Record<string, AccountMeta>;
  profileMeta?: Record<string, Pick<ProfileMeta, "exportAs" | "note">>;
}

export function paletteItems({ profiles, bookmarks, recents, query, limit = 50, accounts = {}, profileMeta = {} }: PaletteInput): PaletteItem[] {
  const usable = profiles.filter((p) => p.canOpenConsole);
  const byName = new Map(usable.map((p) => [p.name, p]));
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const hay = new Map(usable.map((p) => [p.name, profileHaystack(p, [p.accountId ? accounts[p.accountId]?.name : undefined, profileMeta[p.name]?.exportAs, profileMeta[p.name]?.note])]));
  const inProfile = (p: ProfileSummary, t: string) => hay.get(p.name)!.includes(t);
  const covers = (p: ProfileSummary, pageHay: string) => terms.every((t) => inProfile(p, t) || pageHay.includes(t));

  const recentItems: PaletteItem[] = [];
  for (const v of recents) {
    const p = byName.get(v.profile);
    if (!p || !covers(p, v.label.toLowerCase())) continue;
    recentItems.push(
      v.terminal
        ? { key: `recent:${v.profile}:terminal`, kind: "recent", profile: p, title: v.label, terminal: true }
        : { key: `recent:${v.profile}:${v.url}`, kind: "recent", profile: p, title: v.label, destination: v.url },
    );
    if (recentItems.length >= MAX_RECENT_ITEMS) break;
  }

  const homeItems: PaletteItem[] = usable
    .filter((p) => terms.every((t) => inProfile(p, t)))
    .map((p) => ({ key: `home:${p.name}`, kind: "home", profile: p, title: displayName({ profileMeta }, p) }));
  if (terms.length === 0) return dedupe([...recentItems, ...homeItems]).slice(0, limit);

  // Pins show for their profile even when only the profile matched ("prod" → prod's bookmarks); global bookmarks
  // need a term of their own, or every profile would list every bookmark.
  const bookmarkItems: PaletteItem[] = [];
  for (const b of bookmarks) {
    const info = describeConsoleUrl(b.url);
    const bHay = [b.name, info.service?.name, info.region, "bookmark"].filter(Boolean).join(" ").toLowerCase();
    const own = terms.some((t) => bHay.includes(t));
    const targets = b.profile ? [byName.get(b.profile)].filter((p): p is ProfileSummary => Boolean(p)) : own ? usable : [];
    for (const p of targets) {
      if ((p.partition ?? "aws") !== info.partition || !covers(p, bHay)) continue;
      bookmarkItems.push({
        key: `bookmark:${b.id}:${p.name}`,
        kind: "bookmark",
        profile: p,
        title: b.name,
        destination: b.url,
        pinned: Boolean(b.profile),
      });
    }
  }
  bookmarkItems.sort((a, b) => Number(b.pinned) - Number(a.pinned));

  // One order for every query, so groups don't move while typing.
  const ordered = [...recentItems, ...homeItems, ...bookmarkItems];
  for (const i of ordered) i.match = matchReason(i, terms, accounts, profileMeta);
  return dedupe(ordered).slice(0, limit);
}

function matchReason(item: PaletteItem, terms: string[], accounts: Record<string, AccountMeta>, profileMeta: PaletteInput["profileMeta"] = {}): string | undefined {
  const p = item.profile;
  const shown = `${displayName({ profileMeta }, p)} ${item.title}`.toLowerCase();
  const fields: [string, string | undefined][] = [
    ["account", p.accountId ? accounts[p.accountId]?.name : undefined],
    // Bookmark rows are full already: a note only shows on the profile's own rows.
    ["note", item.kind === "bookmark" ? undefined : profileMeta[p.name]?.note],
    ["profile", p.name],
    ["role", p.roleName],
    ["SSO", p.ssoSession],
    ["source", p.sourceProfile],
    ["region", p.region],
  ];
  for (const t of terms) {
    if (shown.includes(t)) continue;
    const hit = fields.find(([, v]) => v?.toLowerCase().includes(t));
    if (hit) return `${hit[0]}: ${hit[1]}`;
  }
  return undefined;
}

/** A recent hides the bookmark it came from. */
function dedupe(items: PaletteItem[]): PaletteItem[] {
  const seen = new Set<string>();
  return items.filter((i) => {
    const k = `${i.profile.name}|${i.terminal ? "terminal" : (i.destination ?? "home")}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Keeps the flat index for keyboard navigation. */
export function paletteSections(items: PaletteItem[]): { title: string; items: { item: PaletteItem; index: number }[] }[] {
  const out: { title: string; items: { item: PaletteItem; index: number }[] }[] = [];
  items.forEach((item, index) => {
    const title = SECTION_TITLE[item.kind];
    const last = out[out.length - 1];
    if (last?.title === title) last.items.push({ item, index });
    else out.push({ title, items: [{ item, index }] });
  });
  return out;
}

export type PaletteCommandId = "bookmarks" | "stop-all" | "tools";

export interface PaletteCommand {
  id: PaletteCommandId;
  title: string;
  /** e.g. "3 active". */
  hint?: string;
}

const COMMANDS: { id: PaletteCommandId; title: string; words: string }[] = [
  { id: "stop-all", title: "Stop all sessions", words: "stop all sessions active credentials end" },
  { id: "bookmarks", title: "Manage bookmarks…", words: "manage bookmarks edit delete" },
  { id: "tools", title: "CLI tools", words: "cli tools gh git github doppler depot sandbox login" },
];

/** None for an empty query: the palette is for profiles. */
export function paletteCommands(query: string, { activeSessions }: { activeSessions: number }): PaletteCommand[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  return COMMANDS.filter((c) => c.id !== "stop-all" || activeSessions > 0)
    .filter((c) => terms.every((t) => c.words.split(" ").some((w) => w.startsWith(t))))
    .map((c) => ({ id: c.id, title: c.title, hint: c.id === "stop-all" ? `${activeSessions} active` : undefined }));
}
