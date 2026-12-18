import type { ImportLegacyRequest, ImportLegacyResult, LegacyState } from "../../shared/types";
import { legacyEntries, type LegacyBookmark } from ".";
import type { createProfileActions } from "../profileActions";
import type { MetaActions } from "../meta";

export interface LegacyDeps {
  configText(): Promise<string>;
  bookmarks(): Promise<LegacyBookmark[]>;
  done(): Promise<boolean>;
  markDone(): Promise<void>;
  hidden(): Promise<boolean>;
  hide(): Promise<void>;
  importKeys: ReturnType<typeof createProfileActions>["importLegacyKeys"];
  importBookmarks: MetaActions["importBookmarks"];
}

export function createLegacyActions(deps: LegacyDeps) {
  return {
    async state(): Promise<LegacyState> {
      const [text, done, hidden] = await Promise.all([deps.configText(), deps.done(), deps.hidden()]);
      return {
        profiles: legacyEntries(text).map((e) => e.profile),
        bookmarks: done ? 0 : (await deps.bookmarks()).length,
        dismissed: done || hidden,
      };
    },
    /** Keys first (they may need the password and the vault); bookmarks only once the keys are in. */
    async importLegacy(req: ImportLegacyRequest): Promise<ImportLegacyResult> {
      const keys = await deps.importKeys(req.password);
      if (!keys.ok) return keys;
      let bookmarks = 0;
      if (!(await deps.done())) {
        try {
          bookmarks = (await deps.importBookmarks(await deps.bookmarks())).added;
        } catch (err) {
          return { ok: false, code: "write_failed", message: `Your keys are in the vault, but the bookmarks couldn't be saved (${(err as Error).message}).` };
        }
        await deps.markDone();
      }
      return { ok: true, profiles: keys.profiles, bookmarks, skipped: keys.skipped };
    },
    dismissLegacy: () => deps.hide(),
  };
}
