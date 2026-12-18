// Stored in meta.json. Nothing secret goes here. Browser-safe: the backend passes a file store, the UI mock an
// in-memory one.
import { describeConsoleUrl, normaliseConsoleUrl, partitionName, suggestBookmarkName } from "../../shared/consoleUrl";
import { groupImageProblem, isColour, type ColourId } from "../../shared/colours";
import { exportNameProblem } from "../../shared/exports";
import { nameProblem } from "../../shared/sso";
import { profileGroup } from "../../shared/profileListing";
import type {
  AccountGroup,
  AccountMeta,
  Bookmark,
  DeleteBookmarkResult,
  FailureOf,
  OrganiseResult,
  ProfileMeta,
  ProfileSummary,
  RecentVisit,
  SaveBookmarkRequest,
  SaveBookmarkResult,
  SaveGroupRequest,
  SaveGroupResult,
  SaveProfileDetailsRequest,
  SaveProfileDetailsResult,
  SetCollapsedRequest,
  SetAccountNameRequest,
  SetExportAsRequest,
} from "../../shared/types";

export interface AppMeta {
  version: 1;
  bookmarks: Bookmark[];
  /** Newest first. */
  recents: RecentVisit[];
  /** Display order. */
  groups: AccountGroup[];
  ungroupedCollapsed?: true;
  /** By account ID. */
  accounts: Record<string, AccountMeta>;
  /** By profile name. */
  profiles: Record<string, ProfileMeta>;
}

export const emptyMeta = (): AppMeta => ({ version: 1, bookmarks: [], recents: [], groups: [], accounts: {}, profiles: {} });

export const MAX_RECENTS = 30;
export const MAX_BOOKMARK_NAME = 80;
export const MAX_ACCOUNT_NAME = 60;
export const MAX_GROUP_NAME = 40;
export const MAX_NOTE = 500;

const str = (v: unknown): v is string => typeof v === "string" && v.length > 0;

/** Tolerant: a hand-edited or newer file loses only the entries it can't read. */
export function parseMeta(text: string | undefined): AppMeta {
  if (!text) return emptyMeta();
  let data: { bookmarks?: unknown; recents?: unknown; groups?: unknown; ungroupedCollapsed?: unknown; accounts?: unknown; profiles?: unknown } | null;
  try {
    data = JSON.parse(text);
  } catch {
    return emptyMeta();
  }
  if (!data || typeof data !== "object") return emptyMeta();
  const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object") : []);
  const bookmarks = list(data.bookmarks).flatMap(({ id, name, url, profile }): Bookmark[] =>
    str(id) && str(name) && str(url) && (profile === undefined || str(profile)) ? [{ id, name, url, ...(profile ? { profile } : {}) }] : [],
  );
  const recents = list(data.recents)
    .flatMap(({ profile, url, label, at, terminal }): RecentVisit[] => {
      if (!str(profile) || !str(label) || !str(at)) return [];
      if (terminal === true) return [{ profile, url: "", label, at, terminal }];
      return str(url) ? [{ profile, url, label, at }] : [];
    })
    .slice(0, MAX_RECENTS);
  const seen = new Set<string>();
  const groups = list(data.groups).flatMap(({ id, name, collapsed, colour, image }): AccountGroup[] => {
    if (!str(id) || !str(name) || seen.has(id)) return [];
    seen.add(id);
    return [
      {
        id,
        name,
        ...(collapsed === true ? { collapsed } : {}),
        ...(isColour(colour) ? { colour } : {}),
        ...(str(image) && !groupImageProblem(image) ? { image } : {}),
      },
    ];
  });
  const record = (v: unknown): [string, Record<string, unknown>][] =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.entries(v).filter((e): e is [string, Record<string, unknown>] => Boolean(e[1]) && typeof e[1] === "object") : [];
  const group = (g: unknown) => (str(g) && seen.has(g) ? { group: g } : {});
  const accounts = Object.fromEntries(
    record(data.accounts).map(([id, { name, group: g }]): [string, AccountMeta] => [id, { ...(typeof name === "string" ? { name } : {}), ...group(g) }]),
  );
  const profiles = Object.fromEntries(
    record(data.profiles).map(([name, { note, group: g, colour, exportAs }]): [string, ProfileMeta] => [
      name,
      {
        ...(str(note) ? { note } : {}),
        ...group(g),
        ...(isColour(colour) ? { colour } : {}),
        ...(str(exportAs) && !nameProblem(exportAs) ? { exportAs } : {}),
      },
    ]),
  );
  return {
    version: 1,
    bookmarks,
    recents,
    groups,
    ...(data.ungroupedCollapsed === true ? { ungroupedCollapsed: true as const } : {}),
    accounts: prune(accounts),
    profiles: prune(profiles),
  };
}

function prune<T extends object>(map: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(map).filter(([, v]) => Object.keys(v).length > 0));
}

export const profileColours = (meta: Pick<AppMeta, "profiles">): Record<string, ColourId> =>
  Object.fromEntries(Object.entries(meta.profiles).flatMap(([name, m]) => (m.colour ? [[name, m.colour]] : [])));

export const serializeMeta = (meta: AppMeta) => JSON.stringify(meta, null, 2) + "\n";

/** Text that is there but isn't a JSON object: a write would replace the user's bookmarks with nothing. */
function isDamaged(text: string | undefined): boolean {
  if (!text) return false;
  try {
    const data: unknown = JSON.parse(text);
    return !data || typeof data !== "object" || Array.isArray(data);
  } catch {
    return true;
  }
}

/** `update` calls are serialised so two quick edits can't lose one. */
export interface MetaStore {
  read(): Promise<AppMeta>;
  update<R>(fn: (meta: AppMeta) => { meta: AppMeta; result: R }): Promise<R>;
}

export function createMetaStore(io: { read(): Promise<string | undefined>; write(text: string): Promise<void> }): MetaStore {
  let queue: Promise<unknown> = Promise.resolve();
  return {
    async read() {
      await queue.catch(() => undefined);
      return parseMeta(await io.read());
    },
    update(fn) {
      const next = queue.catch(() => undefined).then(async () => {
        const text = await io.read();
        if (isDamaged(text)) throw new Error("meta.json is damaged, fix or remove it");
        const before = parseMeta(text);
        const { meta, result } = fn(before);
        if (meta !== before) await io.write(serializeMeta(meta));
        return result;
      });
      queue = next;
      return next;
    },
  };
}

const fail = <C extends string>(code: C, message: string): FailureOf<C> => ({ ok: false, code, message });

export function planSaveBookmark(
  meta: AppMeta,
  req: SaveBookmarkRequest,
  profiles: ProfileSummary[],
  newId: () => string,
): { meta: AppMeta; result: SaveBookmarkResult } {
  const unchanged = (result: SaveBookmarkResult) => ({ meta, result });
  const name = req.name.trim();
  if (!name) return unchanged(fail("invalid", "Give the bookmark a name."));
  if (name.length > MAX_BOOKMARK_NAME) return unchanged(fail("invalid", `Keep the name under ${MAX_BOOKMARK_NAME} characters.`));
  const link = normaliseConsoleUrl(req.url);
  if (!link.ok) return unchanged(fail("invalid", link.message));
  if (req.profile) {
    const p = profiles.find((x) => x.name === req.profile);
    if (!p) return unchanged(fail("not_found", `Profile "${req.profile}" isn't in your AWS config.`));
    const partition = p.partition ?? "aws";
    if (partition !== link.partition) {
      return unchanged(
        fail("invalid", `This is an ${partitionName(link.partition)} console link; ${p.name} signs in to ${partitionName(partition)}.`),
      );
    }
  }
  const existing = req.id ? meta.bookmarks.find((b) => b.id === req.id) : undefined;
  if (req.id && !existing) return unchanged(fail("not_found", "That bookmark no longer exists."));
  const twin = meta.bookmarks.find((b) => b.id !== req.id && b.url === link.url && b.profile === req.profile);
  if (twin) return unchanged(fail("exists", `Already saved as “${twin.name}”.`));

  const bookmark: Bookmark = { id: existing?.id ?? newId(), name, url: link.url, ...(req.profile ? { profile: req.profile } : {}) };
  const bookmarks = existing ? meta.bookmarks.map((b) => (b.id === existing.id ? bookmark : b)) : [...meta.bookmarks, bookmark];
  return { meta: { ...meta, bookmarks }, result: { ok: true, bookmark } };
}

/**
 * Pinned ones stay pinned when the profile exists and signs in to the link's partition, else they become global. Links
 * that aren't console links or are already saved are skipped.
 */
export function planImportBookmarks(
  meta: AppMeta,
  items: { name: string; url: string; profile?: string }[],
  profiles: ProfileSummary[],
  newId: () => string,
): { meta: AppMeta; result: { added: number; skipped: number } } {
  const bookmarks = [...meta.bookmarks];
  let skipped = 0;
  for (const item of items) {
    const link = normaliseConsoleUrl(item.url);
    const name = item.name.trim().slice(0, MAX_BOOKMARK_NAME);
    if (!link.ok || !name) {
      skipped++;
      continue;
    }
    const p = item.profile ? profiles.find((x) => x.name === item.profile) : undefined;
    const profile = p && (p.partition ?? "aws") === link.partition ? p.name : undefined;
    if (bookmarks.some((b) => b.url === link.url && (b.profile === profile || !b.profile))) {
      skipped++;
      continue;
    }
    bookmarks.push({ id: newId(), name, url: link.url, ...(profile ? { profile } : {}) });
  }
  const added = bookmarks.length - meta.bookmarks.length;
  return { meta: added ? { ...meta, bookmarks } : meta, result: { added, skipped } };
}

export function planDeleteBookmark(meta: AppMeta, id: string): { meta: AppMeta; result: DeleteBookmarkResult } {
  if (!meta.bookmarks.some((b) => b.id === id)) return { meta, result: fail("not_found", "That bookmark no longer exists.") };
  return { meta: { ...meta, bookmarks: meta.bookmarks.filter((b) => b.id !== id) }, result: { ok: true } };
}

export function addRecent(meta: AppMeta, visit: RecentVisit): AppMeta {
  const recents = [visit, ...meta.recents.filter((r) => !(r.profile === visit.profile && r.url === visit.url))].slice(0, MAX_RECENTS);
  return { ...meta, recents };
}

export function renameProfileMeta(meta: AppMeta, from: string, to: string): AppMeta {
  const { [from]: own, ...profiles } = meta.profiles;
  return {
    ...meta,
    bookmarks: meta.bookmarks.map((b) => (b.profile === from ? { ...b, profile: to } : b)),
    recents: meta.recents.map((r) => (r.profile === from ? { ...r, profile: to } : r)),
    profiles: own ? { ...profiles, [to]: own } : profiles,
  };
}

/** Its pins become global bookmarks, so nothing saved is lost. Account names stay. */
export function deleteProfileMeta(meta: AppMeta, name: string): AppMeta {
  const { [name]: _, ...profiles } = meta.profiles;
  return {
    ...meta,
    bookmarks: meta.bookmarks.map((b) => (b.profile === name ? { id: b.id, name: b.name, url: b.url } : b)),
    recents: meta.recents.filter((r) => r.profile !== name),
    profiles,
  };
}

export const groupOf = (meta: Pick<AppMeta, "accounts" | "profiles">, p: Pick<ProfileSummary, "name" | "accountId">): string | undefined =>
  profileGroup({ accounts: meta.accounts, profileMeta: meta.profiles }, p);

export function planSaveProfileDetails(
  meta: AppMeta,
  req: SaveProfileDetailsRequest,
  profiles: ProfileSummary[],
  newId: () => string,
): { meta: AppMeta; result: SaveProfileDetailsResult } {
  const unchanged = (result: SaveProfileDetailsResult) => ({ meta, result });
  const p = profiles.find((x) => x.name === req.profile);
  if (!p) return unchanged(fail("not_found", `Profile "${req.profile}" isn't in your AWS config.`));
  const accountName = req.accountName.trim();
  if (accountName.length > MAX_ACCOUNT_NAME) return unchanged(fail("invalid", `Keep the account name under ${MAX_ACCOUNT_NAME} characters.`));
  const note = req.note.trim();
  if (note.length > MAX_NOTE) return unchanged(fail("invalid", `Keep the note under ${MAX_NOTE} characters.`));

  let groups = meta.groups;
  let group = req.group ?? undefined;
  if (req.newGroup !== undefined) {
    const made = planSaveGroup(meta, { name: req.newGroup }, newId);
    if (!made.result.ok) return unchanged(made.result);
    groups = made.meta.groups;
    group = made.result.group.id;
  } else if (group && !groups.some((g) => g.id === group)) {
    return unchanged(fail("not_found", "That group no longer exists."));
  }

  const accounts = { ...meta.accounts };
  const profileMetas = { ...meta.profiles };
  const own: ProfileMeta = { ...meta.profiles[p.name] };
  if (req.colour !== undefined && req.colour !== null && !isColour(req.colour)) return unchanged(fail("invalid", "Pick one of the colours."));
  if (note) own.note = note;
  else delete own.note;
  if (req.colour) own.colour = req.colour;
  else if (req.colour === null) delete own.colour;
  if (p.accountId) {
    const before = accounts[p.accountId] ?? {};
    // A name that was there and is now cleared stays "" so SSO doesn't fill it in again.
    const name = accountName || (before.name !== undefined ? "" : undefined);
    accounts[p.accountId] = { ...(name !== undefined ? { name } : {}), ...(before.group ? { group: before.group } : {}) };
  }
  // Other edits (name, note, colour) send the group unchanged: leave where it is stored alone.
  if (group !== groupOf(meta, p)) {
    const id = p.accountId;
    const account = id ? accounts[id] : undefined;
    if (id && account?.group) {
      const accountGroup = account.group;
      // Groups were saved per account before: the account's other profiles keep that group as their own.
      for (const x of profiles) {
        if (x.accountId === p.accountId && x.name !== p.name && !profileMetas[x.name]?.group) profileMetas[x.name] = { ...profileMetas[x.name], group: accountGroup };
      }
      const { group: _, ...rest } = account;
      accounts[id] = rest;
    }
    if (group) own.group = group;
    else delete own.group;
  }
  const next = { ...meta, groups, accounts: prune(accounts), profiles: prune({ ...profileMetas, [p.name]: own }) };
  return { meta: next, result: { ok: true } };
}

/** "" = none. */
export function planSetExportAs(meta: AppMeta, req: SetExportAsRequest, profiles: ProfileSummary[]): { meta: AppMeta; result: OrganiseResult } {
  const unchanged = (result: OrganiseResult) => ({ meta, result });
  if (!profiles.some((p) => p.name === req.profile)) return unchanged(fail("not_found", `Profile "${req.profile}" isn't in your AWS config.`));
  const name = req.name.trim();
  const own: ProfileMeta = { ...meta.profiles[req.profile] };
  if (name) {
    const problem = exportNameProblem(name, req.profile, profiles, meta.profiles);
    if (problem) return unchanged(fail("invalid", `${problem}.`));
    own.exportAs = name;
  } else delete own.exportAs;
  return { meta: { ...meta, profiles: prune({ ...meta.profiles, [req.profile]: own }) }, result: { ok: true } };
}

/** Names are unique, ignoring case. */
export function planSaveGroup(meta: AppMeta, req: SaveGroupRequest, newId: () => string): { meta: AppMeta; result: SaveGroupResult } {
  const unchanged = (result: SaveGroupResult) => ({ meta, result });
  const name = req.name.trim();
  if (!name) return unchanged(fail("invalid", "Give the group a name."));
  if (name.length > MAX_GROUP_NAME) return unchanged(fail("invalid", `Keep the group name under ${MAX_GROUP_NAME} characters.`));
  if (meta.groups.some((g) => g.id !== req.id && g.name.toLowerCase() === name.toLowerCase())) {
    return unchanged(fail("invalid", `There's already a group called “${name}”.`));
  }
  if (req.colour != null && !isColour(req.colour)) return unchanged(fail("invalid", "Pick one of the colours."));
  const imageProblem = req.image != null ? groupImageProblem(req.image) : undefined;
  if (imageProblem) return unchanged(fail("invalid", imageProblem));
  const look = (g: AccountGroup): AccountGroup => {
    const { colour, image, ...rest } = g;
    const c = req.colour === undefined ? colour : (req.colour ?? undefined);
    const i = req.image === undefined ? image : (req.image ?? undefined);
    return { ...rest, ...(c ? { colour: c } : {}), ...(i ? { image: i } : {}) };
  };
  if (req.id) {
    const existing = meta.groups.find((g) => g.id === req.id);
    if (!existing) return unchanged(fail("not_found", "That group no longer exists."));
    const group = look({ ...existing, name });
    return { meta: { ...meta, groups: meta.groups.map((g) => (g.id === req.id ? group : g)) }, result: { ok: true, group } };
  }
  const group = look({ id: newId(), name });
  return { meta: { ...meta, groups: [...meta.groups, group] }, result: { ok: true, group } };
}

export function planDeleteGroup(meta: AppMeta, id: string): { meta: AppMeta; result: OrganiseResult } {
  if (!meta.groups.some((g) => g.id === id)) return { meta, result: fail("not_found", "That group no longer exists.") };
  const ungroup = <T extends { group?: string }>(map: Record<string, T>) =>
    prune(Object.fromEntries(Object.entries(map).map(([k, v]) => [k, v.group === id ? (({ group: _, ...rest }) => rest)(v) : v])));
  return {
    meta: { ...meta, groups: meta.groups.filter((g) => g.id !== id), accounts: ungroup(meta.accounts), profiles: ungroup(meta.profiles) },
    result: { ok: true },
  };
}

export function planMoveGroup(meta: AppMeta, id: string, by: -1 | 1): { meta: AppMeta; result: OrganiseResult } {
  const i = meta.groups.findIndex((g) => g.id === id);
  if (i < 0) return { meta, result: fail("not_found", "That group no longer exists.") };
  const j = i + by;
  if (j < 0 || j >= meta.groups.length) return { meta, result: { ok: true } };
  const groups = [...meta.groups];
  [groups[i], groups[j]] = [groups[j]!, groups[i]!];
  return { meta: { ...meta, groups }, result: { ok: true } };
}

export function planSetCollapsed(meta: AppMeta, req: SetCollapsedRequest): AppMeta {
  const flag = (collapsed: boolean) => (collapsed ? { collapsed: true as const } : {});
  const groups = meta.groups.map((g) => {
    const c = req.groups?.[g.id];
    if (c === undefined) return g;
    const { collapsed: _, ...rest } = g;
    return { ...rest, ...flag(c) };
  });
  if (req.ungrouped === undefined) return { ...meta, groups };
  const { ungroupedCollapsed: _, ...rest } = meta;
  return { ...rest, groups, ...(req.ungrouped ? { ungroupedCollapsed: true as const } : {}) };
}

/** "" = don't name it: stored as cleared, so the list stops asking and SSO doesn't fill it in. */
export function planSetAccountName(meta: AppMeta, req: SetAccountNameRequest, profiles: ProfileSummary[]): { meta: AppMeta; result: OrganiseResult } {
  const unchanged = (result: OrganiseResult) => ({ meta, result });
  if (!/^\d{12}$/.test(req.accountId) || !profiles.some((p) => p.accountId === req.accountId)) {
    return unchanged(fail("not_found", "No profile uses that account any more."));
  }
  const name = req.name.trim();
  if (name.length > MAX_ACCOUNT_NAME) return unchanged(fail("invalid", `Keep the account name under ${MAX_ACCOUNT_NAME} characters.`));
  const accounts = { ...meta.accounts, [req.accountId]: { ...meta.accounts[req.accountId], name } };
  return { meta: { ...meta, accounts }, result: { ok: true } };
}

/** A cleared name stays cleared. */
export function fillAccountNames(meta: AppMeta, accounts: { accountId: string; accountName: string }[]): AppMeta {
  let changed = false;
  const next = { ...meta.accounts };
  for (const { accountId, accountName } of accounts) {
    const name = accountName.trim().slice(0, MAX_ACCOUNT_NAME);
    if (!name || next[accountId]?.name !== undefined) continue;
    next[accountId] = { ...next[accountId], name };
    changed = true;
  }
  return changed ? { ...meta, accounts: next } : meta;
}

const MAX_LABEL = 100;

export function visitLabel(url: string, label: string | undefined): string {
  const l = label?.trim();
  if (l) return l.slice(0, MAX_LABEL);
  return describeConsoleUrl(url).service ? suggestBookmarkName(url) : "Console home";
}

export interface MetaActionsDeps {
  store: MetaStore;
  profiles(): Promise<ProfileSummary[]>;
  newId?(): string;
  now?(): number;
}

export function createMetaActions(deps: MetaActionsDeps) {
  const newId = deps.newId ?? (() => crypto.randomUUID());
  const now = deps.now ?? Date.now;
  const saveFailed = (what: string) => (err: unknown) =>
    fail("write_failed" as const, `Couldn't save ${what} (${(err as NodeJS.ErrnoException).code ?? (err as Error).message}).`);
  const writeFailed = saveFailed("your bookmarks");
  const organiseFailed = saveFailed("your changes");

  return {
    read: () => deps.store.read(),
    async saveBookmark(req: SaveBookmarkRequest): Promise<SaveBookmarkResult> {
      const profiles = await deps.profiles();
      return deps.store.update((m) => planSaveBookmark(m, req, profiles, newId)).catch(writeFailed);
    },
    async deleteBookmark({ id }: { id: string }): Promise<DeleteBookmarkResult> {
      return deps.store.update((m) => planDeleteBookmark(m, id)).catch(writeFailed);
    },
    /** Never fails the sign-in: a write error only loses the recent entry. */
    async recordVisit(profile: string, url: string, label: string | undefined) {
      const visit = { profile, url, label: visitLabel(url, label), at: new Date(now()).toISOString() };
      await deps.store.update((m) => ({ meta: addRecent(m, visit), result: undefined })).catch(() => undefined);
    },
    async recordTerminal(profile: string) {
      const visit: RecentVisit = { profile, url: "", label: "Terminal", at: new Date(now()).toISOString(), terminal: true };
      await deps.store.update((m) => ({ meta: addRecent(m, visit), result: undefined })).catch(() => undefined);
    },
    async saveProfileDetails(req: SaveProfileDetailsRequest): Promise<SaveProfileDetailsResult> {
      const profiles = await deps.profiles();
      return deps.store.update((m) => planSaveProfileDetails(m, req, profiles, newId)).catch(organiseFailed);
    },
    async setAccountName(req: SetAccountNameRequest): Promise<OrganiseResult> {
      const profiles = await deps.profiles();
      return deps.store.update((m) => planSetAccountName(m, req, profiles)).catch(organiseFailed);
    },
    async setExportAs(req: SetExportAsRequest): Promise<OrganiseResult> {
      const profiles = await deps.profiles();
      return deps.store.update((m) => planSetExportAs(m, req, profiles)).catch(organiseFailed);
    },
    async saveGroup(req: SaveGroupRequest): Promise<SaveGroupResult> {
      return deps.store.update((m) => planSaveGroup(m, req, newId)).catch(organiseFailed);
    },
    async deleteGroup({ id }: { id: string }): Promise<OrganiseResult> {
      return deps.store.update((m) => planDeleteGroup(m, id)).catch(organiseFailed);
    },
    async moveGroup({ id, by }: { id: string; by: -1 | 1 }): Promise<OrganiseResult> {
      return deps.store.update((m) => planMoveGroup(m, id, by)).catch(organiseFailed);
    },
    async setCollapsed(req: SetCollapsedRequest): Promise<OrganiseResult> {
      return deps.store.update((m) => ({ meta: planSetCollapsed(m, req), result: { ok: true as const } })).catch(organiseFailed);
    },
    /** Never fails the listing. */
    async fillAccountNames(accounts: { accountId: string; accountName: string }[]) {
      await deps.store.update((m) => ({ meta: fillAccountNames(m, accounts), result: undefined })).catch(() => undefined);
    },
    async importBookmarks(items: { name: string; url: string; profile?: string }[]) {
      const profiles = await deps.profiles();
      return deps.store.update((m) => planImportBookmarks(m, items, profiles, newId));
    },
    async profileRenamed(from: string, to: string) {
      await deps.store.update((m) => ({ meta: renameProfileMeta(m, from, to), result: undefined })).catch(() => undefined);
    },
    async profileDeleted(name: string) {
      await deps.store.update((m) => ({ meta: deleteProfileMeta(m, name), result: undefined })).catch(() => undefined);
    },
  };
}

export type MetaActions = ReturnType<typeof createMetaActions>;
