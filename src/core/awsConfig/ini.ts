// Minimal INI parser matching how the AWS CLI (botocore / Python configparser) reads its config files.
// Pure: no fs, no Node imports, so the UI mock can use it in the browser.
// Keeps line numbers and the raw lines so the comment-preserving writer (./edit.ts) can patch single lines.
//
// Rules (same as botocore):
// - Full-line comments start with `#` or `;`. There are no inline comments: `a = b # c` has value `b # c`.
// - `key = value` or `key: value`; the first `=` or `:` is the delimiter. Keys are lower-cased.
// - A line indented more than its key: under an empty value it is a nested setting (`s3 =\n  max_concurrent_requests = 20`).
// - Under a key with a value it continues that value on a new line.

export interface IniEntry {
  key: string;
  value: string;
  /** 0-based. */
  line: number;
  /** Last line of nested settings or continuation lines. Equals `line` for one-liners. */
  end: number;
  children?: Record<string, string>;
}

export interface IniSection {
  name: string;
  /** 0-based. */
  line: number;
  /** Last line of the last entry (or the header when empty). Comments after it belong to whatever follows. */
  end: number;
  entries: IniEntry[];
}

export interface IniIssue {
  line: number;
  message: string;
}

export interface IniDocument {
  lines: string[];
  sections: IniSection[];
  issues: IniIssue[];
}

// As configparser: anything after the last `]` is ignored.
const HEADER = /^\[(.+)\]/;

export function parseIni(text: string): IniDocument {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const sections: IniSection[] = [];
  const issues: IniIssue[] = [];
  let section: IniSection | undefined;
  let last: IniEntry | undefined;
  /** A line continues a value only when it is indented more than that key's line. */
  let keyIndent = 0;

  lines.forEach((raw, i) => {
    const trimmed = raw.trim();
    if (trimmed === "" || trimmed.startsWith("#") || trimmed.startsWith(";")) return;

    const indent = raw.length - raw.trimStart().length;
    if (last && indent > keyIndent) {
      last.end = i;
      if (section) section.end = i;
      if (last.value === "" || last.children) {
        const kv = splitKeyValue(trimmed);
        if (kv) {
          last.children ??= {};
          last.children[kv.key] = kv.value;
        } else {
          issues.push({ line: i, message: "Can't read this nested setting" });
        }
      } else {
        last.value += "\n" + trimmed;
      }
      return;
    }

    const header = HEADER.exec(trimmed);
    if (header) {
      section = { name: header[1]!.trim(), line: i, end: i, entries: [] };
      sections.push(section);
      last = undefined;
      return;
    }

    const kv = splitKeyValue(trimmed);
    if (!kv) {
      // Never the text of the line: it can be a pasted secret.
      issues.push({ line: i, message: "Can't read this line" });
      return;
    }
    if (!section) {
      issues.push({ line: i, message: "This setting is outside any [section]" });
      return;
    }
    last = { key: kv.key, value: kv.value, line: i, end: i };
    keyIndent = indent;
    section.entries.push(last);
    section.end = i;
  });

  return { lines, sections, issues };
}

function splitKeyValue(s: string): { key: string; value: string } | undefined {
  const eq = s.indexOf("=");
  const colon = s.indexOf(":");
  const idx = eq < 0 ? colon : colon < 0 ? eq : Math.min(eq, colon);
  if (idx <= 0) return undefined;
  const key = s.slice(0, idx).trim().toLowerCase();
  if (!key) return undefined;
  return { key, value: s.slice(idx + 1).trim() };
}

/** Later keys win, like configparser. Nested blocks are skipped. */
export function sectionValues(section: IniSection): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of section.entries) {
    if (!e.children) out[e.key] = e.value;
  }
  return out;
}
