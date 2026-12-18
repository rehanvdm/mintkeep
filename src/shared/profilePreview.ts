// The sections as they'd be after saving the edit dialog.
import type { ProfileSettingLine } from "./types";

export interface PreviewLine {
  key: string;
  value?: string;
  secret?: true;
  change?: "changed" | "added" | "removed";
  /** Set on a changed line. */
  was?: string;
}
export interface PreviewSection {
  file: ProfileSettingLine["file"];
  section: string;
  renamed?: boolean;
  lines: PreviewLine[];
}
export interface PreviewFile {
  file: ProfileSettingLine["file"];
  path?: string;
  sections: PreviewSection[];
}
export interface PreviewInput {
  profile: string;
  lines: ProfileSettingLine[];
  /** `null` removes a key. */
  changes: Record<string, string | null>;
  /** Set when its start URL or region changed. */
  session?: { name: string; startUrl: string; region: string };
  rename?: string;
  /** Keys that leave both files, e.g. the access keys on a move to the vault. */
  drop?: string[];
  paths: Record<ProfileSettingLine["file"], string | undefined>;
}

const sectionOf = (name: string) => (name === "default" ? "default" : `profile ${name}`);

export function previewFiles(input: PreviewInput): PreviewFile[] {
  const sections: PreviewSection[] = [];
  const section = (file: PreviewSection["file"], name: string) => {
    let s = sections.find((x) => x.file === file && x.section === name);
    if (!s) sections.push((s = { file, section: name, lines: [] }));
    return s;
  };
  for (const l of input.lines) section(l.file, l.section).lines.push({ key: l.key, value: l.value, secret: l.secret });
  const apply = (s: PreviewSection, key: string, value: string | null) => {
    const line = s.lines.find((l) => l.key === key);
    if (line) {
      if (value === null) line.change = "removed";
      else if (line.value !== value) Object.assign(line, { was: line.value, value, change: "changed" });
    } else if (value !== null) s.lines.push({ key, value, change: "added" });
  };
  const own = section("config", sectionOf(input.profile));
  for (const [k, v] of Object.entries(input.changes)) apply(own, k, v ?? null);
  for (const s of sections) for (const l of s.lines) if (input.drop?.includes(l.key)) l.change = "removed";
  if (input.session) {
    const s = section("config", `sso-session ${input.session.name}`);
    apply(s, "sso_start_url", input.session.startUrl || null);
    apply(s, "sso_region", input.session.region || null);
  }
  if (input.rename !== undefined) {
    for (const s of sections) {
      if (s.file === "config" && s.section === sectionOf(input.profile)) Object.assign(s, { section: sectionOf(input.rename), renamed: true });
      if (s.file === "credentials" && s.section === input.profile) Object.assign(s, { section: input.rename, renamed: true });
    }
  }
  return (["config", "credentials"] as const)
    .map((file) => ({ file, path: input.paths[file], sections: sections.filter((s) => s.file === file && s.lines.length) }))
    .filter((f) => f.sections.length);
}

export const previewChanged = (files: PreviewFile[]) => files.some((f) => f.sections.some((s) => s.renamed || s.lines.some((l) => l.change)));
