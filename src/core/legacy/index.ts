// One-time import from the old CloudGlance app. Browser-safe: ./files.ts reads the old files.
import { parseIni, sectionValues } from "../awsConfig/ini";
import { isLegacySection, sectionTarget } from "../awsConfig/profiles";
import type { VaultSecret } from "../vault/types";
import { accessKeysProblem } from "../../shared/vault";
import { decryptLegacy } from "./crypto";

export interface LegacyEntry {
  profile: string;
  /** Still encrypted with the old master password. */
  accessKeyId: string;
  secretAccessKey: string;
}

export function legacyEntries(configText: string): LegacyEntry[] {
  return parseIni(configText).sections.flatMap((s): LegacyEntry[] => {
    const target = sectionTarget(s.name);
    const v = sectionValues(s);
    if (!target || !("profile" in target) || !isLegacySection(v)) return [];
    return [{ profile: target.profile, accessKeyId: v.cloudglance_encrypted_aws_access_key_id!, secretAccessKey: v.cloudglance_encrypted_aws_secret_access_key! }];
  });
}

export type DecryptedLegacy = { profile: string; secret: VaultSecret } | { profile: string; problem: string };

/**
 * undefined = wrong password (the old app used one password for all). An entry that isn't an access key is reported,
 * not imported.
 */
export async function decryptLegacyEntries(entries: LegacyEntry[], password: string): Promise<DecryptedLegacy[] | undefined> {
  const out: DecryptedLegacy[] = [];
  for (const e of entries) {
    const [accessKeyId, secretAccessKey] = await Promise.all([decryptLegacy(e.accessKeyId, password), decryptLegacy(e.secretAccessKey, password)]);
    if (accessKeyId === undefined || secretAccessKey === undefined) return undefined;
    const secret = { accessKeyId: accessKeyId.trim(), secretAccessKey: secretAccessKey.trim() };
    const problem = accessKeysProblem(secret);
    out.push(problem ? { profile: e.profile, problem } : { profile: e.profile, secret });
  }
  return out;
}

/** Pinned to a profile (`aws[].bookmarks`) or global (`bookmarks[]`). */
export interface LegacyBookmark {
  name: string;
  url: string;
  profile?: string;
}

const obj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** Tolerant: anything unreadable is skipped. Format: boundaries-private src/main/ipc/types/Config.ts. */
export function parseLegacyBookmarks(files: string[]): LegacyBookmark[] {
  const out: LegacyBookmark[] = [];
  for (const file of files) {
    let data: unknown;
    try {
      data = JSON.parse(file);
    } catch {
      continue;
    }
    if (!obj(data)) continue;
    for (const configs of Object.values(data)) {
      for (const c of arr(configs).filter(obj)) {
        for (const p of arr(c.aws).filter(obj)) {
          const profile = text(p.profileName);
          for (const b of arr(p.bookmarks).filter(obj)) {
            if (text(b.name) && text(b.url)) out.push({ name: text(b.name), url: text(b.url), ...(profile ? { profile } : {}) });
          }
        }
        for (const group of arr(c.bookmarks).filter(obj)) {
          for (const b of arr(group.items).filter(obj)) {
            if (text(b.name) && text(b.url)) out.push({ name: text(b.name), url: text(b.url) });
          }
        }
      }
    }
  }
  return out;
}
